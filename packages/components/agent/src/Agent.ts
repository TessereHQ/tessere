import type {
  Config,
  IEventEmitter,
  IExecutionContext,
  IHistogram,
  IProgress,
  IResolver,
  ISpan,
  ITelemetry,
  IWorkflow,
  LogLevel,
  LogLevelName,
  ProgressRun,
  Schema,
  SchemaFormats,
  WorkflowRequest,
  WorkflowResult,
  WorkflowSignature,
} from '@tessere/core';
import {
  APP_LOG_LEVEL,
  errorType,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  parseLogLevel,
  PROGRESS,
  WorkflowParamsError,
} from '@tessere/core';
import { redact, toJsonSchema } from '@tessere/schema';
import type { JsonSchema } from '@tessere/schema';
import { assertSchema, ParamsChecker, WorkflowResultError } from '@tessere/workflow';
import type { WorkflowParams } from '@tessere/workflow';
import { checkStop, readAnswer, repairText } from './Answer';
import { AgentError } from './Errors';
import type { IModel, ModelMessage, ModelReply, ToolCallPart, ToolDefinition, ToolResultPart } from './Model';
import { parsePartial } from './Partial';
import { ConnectorTools } from './ConnectorTools';
import { RUN_SIGNAL, TOKEN_BUDGET, TokenBudget, tokensOf } from './Run';
import type { ToolCall } from './ToolCall';

/** The events an agent emits (AGT-008). */
export type AgentEvent =
  | 'agent.started'
  | 'agent.completed'
  | 'agent.failed'
  | 'agent.cancelled'
  | 'turn.completed'
  | 'tool.started'
  | 'tool.completed'
  | 'tool.failed'
  | 'message.generated';

/** An agent's `Params` block (WF-002, WF-045): what its parameters must match, and the rules they must meet. */
export type AgentParams = WorkflowParams;

/** An agent's `Result` block: the shape of its answer (WF-008). */
export type AgentResult = { schema?: Schema | undefined };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// An error as event data: its code, for one that has one (CORE-004), and its
// message.
function errorData(error: unknown): { code?: string; message: string } {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? { code, message: messageOf(error) } : { message: messageOf(error) };
}

// What a run passes the text of a turn to, for its progress channel, and
// what it calls when the turn's reply is complete.
type TextSink = { onText: (delta: string) => void; end: () => void };

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// The earlier turns of a conversation a script gives, as `messages`: a list
// of user and assistant texts.
function historyOf(value: unknown, id: string): ModelMessage[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`The messages of agent '${id}' must give a list`);
  }
  return value.map((entry, index): ModelMessage => {
    const { role, text } = isRecord(entry) ? entry : {};
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string') {
      throw new Error(`Message ${index + 1} of agent '${id}' needs a role, user or assistant, and a text`);
    }
    return role === 'user' ? { role, text } : { role, text, calls: [] };
  });
}

// One tool, as a run uses it, with what the model sees: the call of a
// workflow or an agent, with the parameters it binds, or a tool of a
// connector, with its name there.
type Tool =
  | { kind: 'workflow'; call: ToolCall; bound: Readonly<Record<string, unknown>>; definition: ToolDefinition }
  | { kind: 'connector'; tools: ConnectorTools; remote: string; definition: ToolDefinition };

/** One entry of an agent's `Tools`: `Workflow(@id)`, `Agent(@id)` or `Connector(@id)`. */
export type AgentTool = ToolCall | ConnectorTools;

/**
 * An agent (AGT-001): a workflow whose steps a model chooses at run time. It
 * gives the model its instructions, the prompt and its tools, which are
 * workflows, other agents and the tools of connectors, runs the tools the
 * model asks for, and returns
 * the model's answer, checked against its `Result`. To the runtime it is a
 * workflow, which listeners start by id (CORE-009).
 *
 * It runs in the scope of its execution with its id (EXC-005), as a workflow
 * does, and each tool's workflow in its own.
 */
export class Agent implements IWorkflow {
  private readonly params: ParamsChecker;
  private readonly result: Schema | undefined;
  // The shape of the answer, as the model is asked for it (SCH-040).
  private readonly format: JsonSchema | undefined;
  private readonly signature: WorkflowSignature;
  private readonly logLevel: LogLevel | undefined;
  private readonly tools: readonly AgentTool[];
  private readonly durations: IHistogram;

  /**
   * @param instructions The system prompt, the same on every run.
   * @param prompt Produces the message the model answers, from `config` and
   *   `params`. Undefined for the parameters as JSON.
   * @param messages Produces earlier turns of a conversation, as a list of
   *   `{ role, text }`. Undefined for none.
   * @param params Undefined for an agent without parameters.
   * @param result Undefined, or without a schema, for an answer in text.
   * @param tools Undefined for none.
   * @param maxTurns The most turns one run may take. 10 if not given.
   * @param timeout Milliseconds one run may take, with its tools. 120000 if not given.
   * @param tokenBudget The most tokens one run may spend, with the agents it
   *   calls. Undefined for no limit of its own.
   * @param parallelTools Whether the model may call several tools in one
   *   turn. True if not given.
   * @param context The execution context, in which the agent sets its scope.
   * @param formats The formats of the distribution, `$formats` (SCH-021).
   * @throws Error if a schema is not valid, or `logLevel` is not a level.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly model: IModel,
    private readonly instructions: string,
    private readonly prompt: IResolver | undefined,
    private readonly messages: IResolver | undefined,
    params: AgentParams | undefined,
    result: AgentResult | undefined,
    tools: readonly AgentTool[] | undefined,
    private readonly maxTurns: number | undefined,
    private readonly timeout: number | undefined,
    private readonly tokenBudget: number | undefined,
    private readonly parallelTools: boolean | undefined,
    private readonly context: IExecutionContext,
    private readonly events: IEventEmitter<AgentEvent>,
    logLevel?: LogLevelName,
    private readonly formats?: SchemaFormats,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
  ) {
    this.durations = telemetry.histogram('tessere.agent.duration', {
      description: 'How long the runs of an agent take',
      duration: true,
    });
    this.params = new ParamsChecker(id, `agent '${id}'`, params, formats);
    if (result?.schema !== undefined) {
      assertSchema(result.schema, `The Result schema of agent '${id}'`, formats);
    }
    this.result = result?.schema;
    this.format = result?.schema === undefined ? undefined : toJsonSchema(result.schema, formats);
    this.signature = Object.freeze({ id, description, params: params?.schema, result: result?.schema, formats });
    this.tools = tools ?? [];
    this.logLevel = logLevel === undefined ? undefined : parseLogLevel(logLevel);
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSignature(): WorkflowSignature {
    return this.signature;
  }

  getTools(): readonly AgentTool[] {
    return this.tools;
  }

  async run(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowResult> {
    // Checked before the run starts, so that a listener reports parameters
    // that aren't valid as its script's mistake (LSN-009). The agent has not
    // started, so it emits nothing.
    const params = await this.params.check(request, config);

    // The run is in a span, `invoke_agent support`, in which its turns and
    // tools run, and its events are emitted (OBS-003).
    const scoped = () =>
      this.context.within({ workflowId: this.id, stepId: undefined }, () => {
        // While telemetry is off, nothing is built for it (OBS-006).
        const on = this.telemetry.enabled;
        const span = on
          ? this.telemetry.startSpan(`invoke_agent ${this.id}`, {
              attributes: {
                'gen_ai.operation.name': 'invoke_agent',
                'gen_ai.agent.name': this.id,
                'tessere.session.id': this.context.session()?.id,
              },
            })
          : NOOP_SPAN;
        return span.run(async () => {
          const start = performance.now();
          // A client following the run sees it start once its parameters are
          // accepted, and gets its text through the channel.
          const progress = this.context.get(PROGRESS);
          const run = progress?.started(this.id);
          // Values the schemas mark sensitive are left out of the events (WF-024).
          this.events.emit('agent.started', () => ({ params: redact(this.params.getSchema(), params) }));
          try {
            const { result, turns } = await this.converse(params, config, progress, run);
            const duration = since(start);
            this.events.emit('agent.completed', () => ({ result: redact(this.result, result), turns, duration }));
            if (on) {
              span.setAttributes({ 'tessere.outcome': 'completed', 'tessere.agent.turns': turns });
              this.durations.record(duration, { 'gen_ai.agent.name': this.id, 'tessere.outcome': 'completed' });
            }
            return result;
          } catch (error) {
            const duration = since(start);
            const outcome = error instanceof AgentError && error.code === 'AGENT_CANCELLED' ? 'cancelled' : 'failed';
            if (outcome === 'cancelled') {
              this.events.emit('agent.cancelled', () => ({ duration }));
            } else {
              this.events.emit('agent.failed', () => ({ error: errorData(error), duration }));
            }
            if (on) {
              span.fail(error);
              span.setAttributes({ 'tessere.outcome': outcome });
              this.durations.record(duration, {
                'gen_ai.agent.name': this.id,
                'tessere.outcome': outcome,
                'error.type': errorType(error),
              });
            }
            throw error;
          } finally {
            span.end();
          }
        });
      });
    return this.logLevel === undefined ? scoped() : this.context.withValue(APP_LOG_LEVEL, this.logLevel, scoped);
  }

  // The conversation of one run: the model's turns, and the tools it asks
  // for, until it answers, within the agent's limits.
  private async converse(
    params: WorkflowRequest,
    config: Config,
    progress: IProgress | undefined,
    run: ProgressRun | undefined,
  ): Promise<{ result: unknown; turns: number }> {
    const who = `agent '${this.id}'`;
    const context = { config, params };
    // The run ends when it is out of time, when nobody follows it any more,
    // or when the run of the agent that called it ends, which no longer
    // waits for it.
    const timeout = AbortSignal.timeout(this.timeout ?? 120_000);
    const outer = this.context.get(RUN_SIGNAL);
    const signal = AbortSignal.any(
      [timeout, progress?.signal, outer].filter((each): each is AbortSignal => each !== undefined),
    );
    const stopped = (): AgentError => {
      if (progress?.signal.aborted === true) {
        return new AgentError('AGENT_CANCELLED', `The ${who} was cancelled, since nobody follows its run any more`);
      }
      if (outer?.aborted === true && !timeout.aborted) {
        return new AgentError('AGENT_CANCELLED', `The ${who} was cancelled, since the run that called it ended`);
      }
      return new AgentError('AGENT_TIMEOUT', `The ${who} took longer than ${this.timeout ?? 120_000} ms`);
    };
    const budget =
      this.tokenBudget === undefined
        ? this.context.get(TOKEN_BUDGET)
        : new TokenBudget(this.tokenBudget, this.context.get(TOKEN_BUDGET));

    const tools = await this.toolsFor(context, signal, stopped);
    const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
    const prompt = this.prompt === undefined ? JSON.stringify(params) : String(await this.prompt.resolve(context));
    const messages: ModelMessage[] = [
      ...historyOf(await this.messages?.resolve(context), this.id),
      { role: 'user', text: prompt },
    ];
    const maxTurns = this.maxTurns ?? 10;
    let repaired = false;

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      if (budget !== undefined && budget.remaining() <= 0) {
        throw new AgentError('AGENT_BUDGET', `The ${who} used up its token budget`);
      }
      const start = performance.now();
      const text = this.textSink(progress, run);
      const reply = await this.inTime(
        this.model.generate({
          instructions: this.instructions,
          messages,
          tools: tools.map(({ definition }) => definition),
          output: this.format,
          parallelTools: this.parallelTools ?? true,
          signal,
          onText: text?.onText,
        }),
        signal,
        stopped,
      );
      text?.end();
      budget?.spend(tokensOf(reply.usage));
      messages.push(reply.message);
      this.report(turn, reply, start);
      checkStop(reply, who);

      const { calls } = reply.message;
      if (calls.length > 0) {
        const results = await this.inTime(
          this.withRun(budget, signal, () => this.callTools(calls, byName, turn, config, signal)),
          signal,
          stopped,
        );
        messages.push({ role: 'tool', results });
        continue;
      }

      const answer = readAnswer(reply.message.text, this.result, this.formats);
      if (answer.ok) {
        return { result: answer.value, turns: turn };
      }
      if (repaired) {
        throw new WorkflowResultError(this.id, answer.problems);
      }
      repaired = true;
      // What a client was shown of the answer is not the answer.
      if (run !== undefined) {
        progress?.retry(run);
      }
      messages.push({ role: 'user', text: repairText(answer.problems) });
    }
    throw new AgentError('AGENT_TURN_LIMIT', `The ${who} did not answer within ${maxTurns} turns`);
  }

  // Where the text of a turn goes: to the progress channel, as text, or for
  // an agent with a `Result`, as the answer parsed so far, at most every 50
  // ms and always the last, so that a fast model does not flood the client.
  private textSink(progress: IProgress | undefined, run: ProgressRun | undefined): TextSink | undefined {
    if (progress === undefined || run === undefined) {
      return undefined;
    }
    if (this.signature.result === undefined) {
      return {
        onText: (delta) => {
          progress.text(run, delta);
        },
        end: () => undefined,
      };
    }
    let text = '';
    let sent: string | undefined;
    let last = Number.NEGATIVE_INFINITY;
    let pending = false;
    const send = (): void => {
      const value = parsePartial(text);
      const json = value === undefined ? undefined : JSON.stringify(value);
      if (json !== undefined && json !== sent) {
        sent = json;
        progress.partial(run, value);
      }
      last = performance.now();
      pending = false;
    };
    return {
      onText: (delta) => {
        text += delta;
        if (performance.now() - last >= 50) {
          send();
        } else {
          pending = true;
        }
      },
      end: () => {
        if (pending) {
          send();
        }
      },
    };
  }

  // The tools of one run: each workflow's and agent's, with the parameters
  // it binds from the agent's, and the tools each connector lists. A
  // connector whose tools can't be had ends the run, as do two tools of the
  // same name, since a model without the tools it was meant to have answers
  // wrongly.
  private async toolsFor(
    context: Record<string, unknown>,
    signal: AbortSignal,
    stopped: () => AgentError,
  ): Promise<Tool[]> {
    const who = `agent '${this.id}'`;
    const tools: Tool[] = [];
    for (const entry of this.tools) {
      if (entry instanceof ConnectorTools) {
        let listed;
        try {
          listed = await entry.tools(signal);
        } catch (error) {
          if (signal.aborted) {
            throw stopped();
          }
          throw new AgentError(
            'AGENT_TOOLS_UNAVAILABLE',
            `The tools of the connector '${entry.getId()}' are not available to the ${who}: ${messageOf(error)}`,
            { cause: error },
          );
        }
        tools.push(
          ...listed.map(({ remote, definition }) => ({ kind: 'connector' as const, tools: entry, remote, definition })),
        );
      } else {
        const bound = await entry.getBound(context);
        tools.push({ kind: 'workflow', call: entry, bound, definition: entry.definition(bound) });
      }
    }
    const seen = new Set<string>();
    for (const { definition } of tools) {
      if (seen.has(definition.name)) {
        throw new AgentError(
          'AGENT_TOOL_CONFLICT',
          `The ${who} has two tools named '${definition.name}'; give a connector's tools a prefix`,
        );
      }
      seen.add(definition.name);
    }
    return tools;
  }

  // Reports a turn: what it stopped for, and at trace, what the model said.
  private report(turn: number, reply: ModelReply, start: number): void {
    const { message, stop } = reply;
    this.events.emit('turn.completed', () => ({
      turn,
      stop,
      tools: message.calls.map(({ name }) => name),
      duration: since(start),
    }));
    this.events.emit('message.generated', () => ({
      turn,
      text: message.text,
      calls: message.calls.map(({ name, input }) => ({ name, input })),
    }));
  }

  // Runs the tools of one turn, all at once unless the agent turns that off.
  private async callTools(
    calls: readonly ToolCallPart[],
    byName: ReadonlyMap<string, Tool>,
    turn: number,
    config: Config,
    signal: AbortSignal,
  ): Promise<ToolResultPart[]> {
    if (this.parallelTools === false) {
      const results: ToolResultPart[] = [];
      for (const call of calls) {
        results.push(await this.callTool(call, byName, turn, config, signal));
      }
      return results;
    }
    return Promise.all(calls.map((call) => this.callTool(call, byName, turn, config, signal)));
  }

  // Runs one tool: a workflow with the model's arguments and the parameters
  // the script binds, which win, or a connector's tool with the model's
  // arguments, which stops when the run does. A failure goes back to the
  // model, which can recover: the problems of arguments the workflow
  // rejects, so that it can correct them; what a connector's tool says of
  // the failure it reports, which is meant for the model; and for any other
  // failure, no details (RSP-002).
  //
  // Each call is in a span of its own, `execute_tool find-order`, in which
  // the tool's workflow runs (OBS-003). A tool that fails fails the span,
  // though the model is told and the run goes on.
  private async callTool(
    call: ToolCallPart,
    byName: ReadonlyMap<string, Tool>,
    turn: number,
    config: Config,
    signal: AbortSignal,
  ): Promise<ToolResultPart> {
    // While telemetry is off, nothing is built for it (OBS-006).
    const span = this.telemetry.enabled
      ? this.telemetry.startSpan(`execute_tool ${call.name}`, {
          attributes: {
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.tool.name': call.name,
            'gen_ai.tool.call.id': call.id,
          },
        })
      : NOOP_SPAN;
    try {
      return await span.run(() => this.runTool(call, byName, turn, config, signal, span));
    } finally {
      span.end();
    }
  }

  private async runTool(
    call: ToolCallPart,
    byName: ReadonlyMap<string, Tool>,
    turn: number,
    config: Config,
    signal: AbortSignal,
    span: ISpan,
  ): Promise<ToolResultPart> {
    const start = performance.now();
    const tool = byName.get(call.name);
    const failed = (output: Record<string, unknown>, error: string, cause: unknown): ToolResultPart => {
      this.events.emit('tool.failed', { tool: call.name, turn, error, duration: since(start) });
      span.fail(cause);
      return { id: call.id, output: JSON.stringify(output), isError: true };
    };
    if (tool === undefined) {
      return failed({ error: `There is no tool '${call.name}'` }, `There is no tool '${call.name}'`, 'unknown_tool');
    }
    const args = isRecord(call.input) ? call.input : {};
    this.events.emit('tool.started', { tool: call.name, turn });
    if (tool.kind === 'connector') {
      return this.callConnectorTool(tool, call, args, turn, signal, start, span, failed);
    }
    try {
      const params = tool.call.paramsFor(args, tool.bound) as WorkflowRequest;
      const value = await tool.call.getTarget().run(params, config);
      this.events.emit('tool.completed', { tool: call.name, turn, duration: since(start) });
      // JSON.stringify gives undefined for undefined, which the model reads as null.
      return { id: call.id, output: value === undefined ? 'null' : JSON.stringify(value), isError: false };
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        return failed({ error: 'The arguments are not valid', problems: error.problems }, messageOf(error), error);
      }
      return failed({ error: 'The tool failed' }, messageOf(error), error);
    }
  }

  private async callConnectorTool(
    tool: Extract<Tool, { kind: 'connector' }>,
    call: ToolCallPart,
    args: Readonly<Record<string, unknown>>,
    turn: number,
    signal: AbortSignal,
    start: number,
    span: ISpan,
    failed: (output: Record<string, unknown>, error: string, cause: unknown) => ToolResultPart,
  ): Promise<ToolResultPart> {
    try {
      const result = await tool.tools.call(tool.remote, args, signal);
      if (result.isError) {
        this.events.emit('tool.failed', {
          tool: call.name,
          turn,
          error: 'The tool reported a failure',
          duration: since(start),
        });
        span.fail('tool_error');
        return { id: call.id, output: result.output, isError: true };
      }
      this.events.emit('tool.completed', { tool: call.name, turn, duration: since(start) });
      return { id: call.id, output: result.output, isError: false };
    } catch (error) {
      return failed({ error: 'The tool failed' }, messageOf(error), error);
    }
  }

  // Runs `fn`, the tools of a turn, with what this run shares with the code
  // they run: its signal, which stops the agents and prompt steps among it
  // when the run stops, and its budget, which they draw on.
  private withRun<T>(budget: TokenBudget | undefined, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    const signalled = () => this.context.withValue(RUN_SIGNAL, signal, fn);
    return budget === undefined ? signalled() : this.context.withValue(TOKEN_BUDGET, budget, signalled);
  }

  // Waits for `promise`, unless the run is stopped first: out of time, or
  // cancelled. A tool's workflow cannot be cancelled yet (WF-007), so it
  // finishes on its own, apart from the agents and prompt steps in it, which
  // the run's signal stops.
  private inTime<T>(promise: Promise<T>, signal: AbortSignal, stopped: () => AgentError): Promise<T> {
    if (signal.aborted) {
      // What the promise gives no longer matters, but its failure must not
      // go unhandled.
      promise.catch(() => undefined);
      return Promise.reject(stopped());
    }
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        reject(stopped());
      };
      signal.addEventListener('abort', abort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', abort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', abort);
          reject(signal.aborted ? stopped() : (error as Error));
        },
      );
    });
  }
}
