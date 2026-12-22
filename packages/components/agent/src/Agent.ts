import type {
  BlockSpan,
  Config,
  DebugFrame,
  IDebugger,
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
  ProvidedToolResult,
  Schema,
  SchemaFormats,
  SourceLocation,
  TelemetryAttributes,
  WorkflowRequest,
  WorkflowResult,
  WorkflowSignature,
} from '@tessere/core';
import {
  APP_LOG_LEVEL,
  blockSpan,
  capture,
  captures,
  debugName,
  errorType,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  parseLogLevel,
  PROGRESS,
  SENSITIVE_MASK,
  TOOL_CALL,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { hasSensitive, holdsSensitive, readsSensitive, redact, toJsonSchema } from '@tessere/schema';
import type { JsonSchema } from '@tessere/schema';
import { assertSchema, ParamsChecker, WorkflowResultError } from '@tessere/workflow';
import type { WorkflowParams } from '@tessere/workflow';
import { checkStop, readAnswer, repairText } from './Answer';
import { replyValue, requestValue } from './Debug';
import { AgentError } from './Errors';
import type {
  IModel,
  ModelMessage,
  ModelReply,
  ModelRequest,
  ShownMessages,
  TextMessage,
  ToolCallPart,
  ToolDefinition,
  ToolResultPart,
} from './Model';
import { parsePartial } from './Partial';
import { outputValue } from './Prompts';
import { parseJson } from './Schemas';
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
  | 'message.generated'
  | 'telemetry.failed';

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
type Tool = { frames: ToolFrames } & (
  | { kind: 'workflow'; call: ToolCall; bound: Readonly<Record<string, unknown>>; definition: ToolDefinition }
  | { kind: 'connector'; tools: ConnectorTools; remote: string; definition: ToolDefinition }
);

// The debug frames of a tool's calls, named after its entry in the agent's
// Tools as the script writes it, through a reference, such as
// `Workflow(@find-order)`, at the entry: one on the run's thread, and one on
// a thread of its own, for a call that runs beside others (DBG-011).
type ToolFrames = { readonly alone: DebugFrame; readonly parallel: DebugFrame };

// The attributes of a tool's call, which its span carries (OBS-011, CORE-054):
// `gen_ai.operation.name`, `execute_tool` as OpenTelemetry's conventions for
// generative AI give it, the tool's name, as the system that runs it names
// it, and the call's id. Where that name isn't the one the model used, such
// as a connector's tool with a `prefix`, the model's is `tessere.tool.name`.
function toolCallAttributes(call: ToolCallPart, name: string): TelemetryAttributes {
  return {
    'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': name,
    'gen_ai.tool.call.id': call.id,
    ...(name === call.name ? {} : { 'tessere.tool.name': call.name }),
  };
}

// How far a run got, for its end's debug point: the turns it took.
type RunCount = { turns: number };

// What a run's span captures when it ends, if it qualifies (OBS-014): the
// answer as the model last gave it, checked against the `Result` once it is
// accepted, or as it was refused, and whether the run completed, so that a
// tool call's result is the answer of one that did.
type RunValues = { answer?: { value: unknown }; completed: boolean };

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
  // Built the first time it is asked for, once its tools, whose signatures
  // say whether they hold anything sensitive, are all built.
  private signature: WorkflowSignature | undefined;
  // Whether its schemas, or what its tools call, mark anything sensitive,
  // once known, and whether that is being worked out, so that a call back
  // into this agent while it is, which a cycle of calls would make, counts
  // as holding something.
  private holds: boolean | undefined;
  private working = false;
  // The tools that call a workflow or an agent, by the name the model calls
  // them by, whose schemas mask what a model's span shows of their calls.
  private readonly toolCalls: ReadonlyMap<string, ToolCall>;
  // How a model's span shows the messages of its runs (OBS-015), the same
  // for every run.
  private readonly shown: ShownMessages;
  // The prompts that are a run's parameters as JSON, for an agent without a
  // `prompt`, with those parameters, which its `Params` mask in what a
  // model's span shows of them.
  private readonly paramsPrompts = new WeakMap<ModelMessage, unknown>();
  // Evaluates its Telemetry (OBS-013).
  private readonly tracedMaps: TracedMaps;
  private readonly logLevel: LogLevel | undefined;
  private readonly tools: readonly AgentTool[];
  private readonly toolFrames: ReadonlyMap<AgentTool, ToolFrames>;
  private readonly durations: IHistogram;
  private readonly frame: DebugFrame;
  // The name and attributes of its runs' span, built the first time it runs
  // while telemetry is on (OBS-006, OBS-011).
  private named: BlockSpan | undefined;
  // The name and attributes of the span of each of its tools' call blocks,
  // for a call that fails before its run or call starts, built the first
  // time one does while telemetry is on.
  private readonly toolSpans = new Map<AgentTool, BlockSpan>();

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
   * @param source Where the agent is written, which its debug points are at
   *   (`$source`).
   * @param debug Its debugger handle, `$debug`: in debug mode, each run is a
   *   frame, with points at its start, each turn and reply, each tool and
   *   its end, and its end, and its timeout leaves out the time it spends
   *   paused (DBG-011, DBG-016).
   * @param traced Its `Telemetry`: values, by name, that the span of each
   *   run records once it is done (OBS-013), resolved with `config`, `params`
   *   and `result`, the answer, undefined for a run that failed. Undefined for
   *   none.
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
    private readonly source?: SourceLocation,
    private readonly debug: IDebugger = NOOP_DEBUGGER,
    private readonly traced?: Readonly<Record<string, IResolver>>,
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
    this.tools = tools ?? [];
    this.toolCalls = new Map(
      this.tools.flatMap((entry) => (entry instanceof ConnectorTools ? [] : [[entry.getId(), entry] as const])),
    );
    this.shown = {
      text: (message) => this.shownText(message),
      arguments: (call) => this.toolCalls.get(call.name)?.capturedArguments(call.input) ?? call.input,
      result: (result, call) => {
        const tool = call === undefined ? undefined : this.toolCalls.get(call.name);
        const value = outputValue(result.output);
        return tool === undefined || result.isError ? value : tool.capturedResult(value);
      },
    };
    this.tracedMaps = new TracedMaps(telemetry, {
      failed: (data) => {
        events.emit('telemetry.failed', data);
      },
      mask: (resolver) => (this.isMasked(resolver) ? SENSITIVE_MASK : undefined),
    });
    this.toolFrames = new Map(this.tools.map((entry) => [entry, this.framesOf(entry)]));
    this.logLevel = logLevel === undefined ? undefined : parseLogLevel(logLevel);
    // An agent is only ever reached through a reference, such as a handler's
    // `Agent(@support)`, so its frame and its span are named so.
    this.frame = { name: debugName('Agent', id, { reference: true }), source };
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSignature(): WorkflowSignature {
    if (this.signature !== undefined) {
      return this.signature;
    }
    const signature: WorkflowSignature = Object.freeze({
      id: this.id,
      description: this.description,
      params: this.params.getSchema(),
      result: this.result,
      formats: this.formats,
      holdsSensitive: this.holdsSensitive(),
    });
    // One asked for while it is being worked out, through a cycle of calls,
    // isn't kept.
    if (!this.working) {
      this.signature = signature;
    }
    return signature;
  }

  /**
   * Whether the agent's `Params` or `Result`, or anything a workflow or an
   * agent among its tools holds, as its signature says, at any depth, marks
   * anything `sensitive`: what its answer may repeat, since the model reads
   * its parameters and its tools' results, and what an expression that
   * reads all its scope may read. Its signature says so to its callers,
   * such as a listener's route or a workflow's step, whose `Telemetry`
   * reads its answer (OBS-013). The tools of a connector say nothing of what
   * they give, so they count as holding nothing.
   */
  holdsSensitive(): boolean {
    if (this.holds !== undefined) {
      return this.holds;
    }
    if (this.working) {
      return true;
    }
    this.working = true;
    try {
      this.holds =
        [this.params.getSchema(), this.result].some((schema) => schema !== undefined && hasSensitive(schema)) ||
        [...this.toolCalls.values()].some((tool) => holdsSensitive(tool.getTarget().getSignature()));
    } finally {
      this.working = false;
    }
    return this.holds;
  }

  getTools(): readonly AgentTool[] {
    return this.tools;
  }

  async run(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowResult> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.start(request, config, NOOP_SPAN, false);
    }
    // The run is in a span, `Agent(@support)`, in which its turns and tools
    // run, and its events are emitted (OBS-003, OBS-011). It starts before
    // the parameters are checked, so that a run whose parameters are refused
    // is a call that failed. An agent that runs it as a tool gives it the
    // tool call's attributes, beneath its own, and what the run runs gets
    // none of them (CORE-054).
    this.named ??= this.spanOf();
    const given = this.context.get(TOOL_CALL);
    const toolCall = given !== undefined && Object.keys(given).length > 0 ? given : undefined;
    const span = this.telemetry.startSpan(this.named.name, {
      attributes: { ...toolCall, ...this.named.attributes, 'tessere.session.id': this.context.session()?.id },
    });
    const traced = () => span.run(() => this.start(request, config, span, true, toolCall !== undefined));
    return toolCall === undefined ? traced() : this.context.withValue(TOOL_CALL, {}, traced);
  }

  // The name and attributes of the span of its runs (OBS-011), with those of
  // OpenTelemetry's conventions for an agent's run.
  private spanOf(): BlockSpan {
    const { name, attributes } = blockSpan('Agent', this.id, { reference: true, source: this.source });
    return Object.freeze({
      name,
      attributes: Object.freeze({
        ...attributes,
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.agent.name': this.id,
      }),
    });
  }

  // Checks the parameters, in the run's span, and runs the agent with them.
  // `tool` says whether an agent runs it as its tool.
  private async start(
    request: WorkflowRequest | undefined,
    config: Config,
    span: ISpan,
    on: boolean,
    tool = false,
  ): Promise<WorkflowResult> {
    // What the span captures when it ends, if the operator captures it and
    // it qualifies (OBS-014): the parameters, as the run was given them,
    // until they are accepted, then as checked, also those that were
    // refused, whose parts of another shape than Params expects are masked
    // whole where it marks a part of them sensitive (OBS-015); and, for a
    // run an agent started as its tool, the tool call's arguments, as given,
    // and its result, the answer of a run that completed, as the workflow's
    // run does.
    const given: { params: unknown } = { params: request };
    const values: RunValues = { completed: false };
    if (on && captures(this.telemetry, 'params') && span.isRecording()) {
      capture(span, 'params', () => ({
        'tessere.params': redact(this.params.getSchema(), given.params, { mask: SENSITIVE_MASK, strict: true }),
      }));
    }
    if (on && tool && captures(this.telemetry, 'prompts') && span.isRecording()) {
      capture(span, 'prompts', () => ({
        'gen_ai.tool.call.arguments': redact(this.params.getSchema(), request, { mask: SENSITIVE_MASK, strict: true }),
        'gen_ai.tool.call.result':
          values.completed && values.answer !== undefined
            ? redact(this.result, values.answer.value, { mask: SENSITIVE_MASK, strict: true })
            : undefined,
      }));
    }
    // Checked before the run starts, so that a listener reports parameters
    // that aren't valid as its script's mistake (LSN-009). The agent has not
    // started, so it emits nothing, and its span, which fails as a call that
    // failed, holds nothing but what it captures (OBS-011).
    let params: WorkflowRequest;
    try {
      params = await this.params.check(request, config);
      given.params = params;
    } catch (error) {
      if (on) {
        span.fail(error);
        span.setAttributes({ 'tessere.outcome': 'failed' });
      }
      span.end();
      throw error;
    }

    // The run has a debug frame, in which its turns and tools report their
    // points (DBG-011).
    const scoped = () =>
      this.context.within({ workflowId: this.id, stepId: undefined, index: undefined }, () =>
        this.debug.frame(this.frame, () => this.runChecked(params, config, span, on, values)),
      );
    return this.logLevel === undefined ? scoped() : this.context.withValue(APP_LOG_LEVEL, this.logLevel, scoped);
  }

  // Runs the agent with parameters it has checked, in its scope, its frame
  // and its span, which it ends.
  private async runChecked(
    params: WorkflowRequest,
    config: Config,
    span: ISpan,
    on: boolean,
    values: RunValues,
  ): Promise<WorkflowResult> {
    const start = performance.now();
    // The answer, as the model gave it, which the span captures when it
    // ends, if the operator captures results and it qualifies (OBS-014):
    // also one its Result refused, whose parts of another shape than it
    // expects are masked whole (OBS-015).
    if (on && captures(this.telemetry, 'results') && span.isRecording()) {
      capture(span, 'results', () => ({
        'tessere.result':
          values.answer === undefined
            ? undefined
            : redact(this.result, values.answer.value, { mask: SENSITIVE_MASK, strict: true }),
      }));
    }
    // A client following the run sees it start once its parameters are
    // accepted, and gets its text through the channel.
    const progress = this.context.get(PROGRESS);
    const run = progress?.started(this.id);
    // Values the schemas mark sensitive are left out of the events, and
    // masked in what the debug points show (WF-024).
    this.events.emit('agent.started', () => ({ params: redact(this.params.getSchema(), params) }));
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'start',
        source: this.source,
        values: { params: redact(this.params.getSchema(), params, { mask: SENSITIVE_MASK }) },
      });
    }
    const count: RunCount = { turns: 0 };
    try {
      const result = await this.converse(params, config, progress, run, count, values);
      values.completed = true;
      const { turns } = count;
      const duration = since(start);
      this.events.emit('agent.completed', () => ({ result: redact(this.result, result), turns, duration }));
      if (this.debug.enabled) {
        await this.debug.point({
          name: 'end',
          values: { result: redact(this.result, result, { mask: SENSITIVE_MASK }), turns },
        });
      }
      if (on) {
        span.setAttributes({ 'tessere.outcome': 'completed', 'tessere.agent.turns': turns });
        this.durations.record(duration, { 'gen_ai.agent.name': this.id, 'tessere.outcome': 'completed' });
      }
      return result;
    } catch (error) {
      const duration = since(start);
      // The end of a run that failed reports its failure, first here unless
      // a tool's workflow reported it before (DBG-011).
      if (this.debug.enabled) {
        await this.debug.point({ name: 'end', values: { turns: count.turns }, error });
      }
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
      // The run's Telemetry values, once it is done, also when it failed, with
      // its answer if it has one (OBS-013).
      if (on && this.traced !== undefined) {
        this.named ??= this.spanOf();
        await this.tracedMaps.record(
          span,
          { key: this, type: 'Agent', id: this.id, name: this.named.name, traced: this.traced },
          { config, params, result: values.completed ? values.answer?.value : undefined },
        );
      }
      span.end();
    }
  }

  // Whether a value of the agent's Telemetry is recorded as ‹sensitive›:
  // its expression reads a path of `params` that its `Params` mark
  // sensitive, or of `result` that its `Result` marks sensitive, or, where
  // the Result doesn't say what the answer holds, none at all or `any`,
  // whenever the agent holds anything sensitive, which the model may repeat
  // in it. An expression that can't tell all it reads counts as reading
  // everything. Core's TracedMaps asks once for each expression.
  private isMasked(resolver: IResolver): boolean {
    const { reads } = resolver;
    if (reads === undefined || resolver.readsComplete === false) {
      return this.holdsSensitive();
    }
    return reads.some((read) => {
      const [root = '', ...path] = read.split('.');
      switch (root) {
        case 'params':
          return readsSensitive(this.params.getSchema(), path);
        case 'result': {
          const any = this.holdsSensitive();
          return this.result === undefined ? any : readsSensitive(this.result, path, { any });
        }
        default:
          return false;
      }
    });
  }

  // The text of a message, as a model's span shows it (OBS-015): a prompt
  // that is a run's parameters as JSON, masked by `Params`, and an answer,
  // the JSON an assistant's message holds, masked by `Result`, for an agent
  // with one. Any other text, such as a prompt the script writes, which no
  // schema describes, as it is.
  private shownText(message: TextMessage): string {
    if (message.role === 'user') {
      return this.paramsPrompts.has(message)
        ? JSON.stringify(
            redact(this.params.getSchema(), this.paramsPrompts.get(message), { mask: SENSITIVE_MASK, strict: true }),
          )
        : message.text;
    }
    if (this.result === undefined) {
      return message.text;
    }
    const answer = parseJson(message.text);
    return answer === undefined
      ? message.text
      : JSON.stringify(redact(this.result, answer, { mask: SENSITIVE_MASK, strict: true }));
  }

  // The debug frames of the calls of one of the agent's tools.
  private framesOf(entry: AgentTool): ToolFrames {
    const type =
      entry instanceof ConnectorTools ? 'Connector' : entry.getTarget() instanceof Agent ? 'Agent' : 'Workflow';
    const alone: DebugFrame = { name: debugName(type, entry.getId(), { reference: true }), source: entry.getSource() };
    return { alone, parallel: { ...alone, concurrent: true } };
  }

  // The conversation of one run: the model's turns, and the tools it asks
  // for, until it answers, within the agent's limits.
  private async converse(
    params: WorkflowRequest,
    config: Config,
    progress: IProgress | undefined,
    run: ProgressRun | undefined,
    count: RunCount,
    values: RunValues,
  ): Promise<unknown> {
    const who = `agent '${this.id}'`;
    const context = { config, params };
    // The run ends when it is out of time, when nobody follows it any more,
    // or when the run of the agent that called it ends, which no longer
    // waits for it. Its time leaves out the time it spends paused in a
    // debugger (DBG-016).
    const timeout = this.debug.timeout(this.timeout ?? 120_000);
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
    const asked: ModelMessage = { role: 'user', text: prompt };
    if (this.prompt === undefined) {
      this.paramsPrompts.set(asked, params);
    }
    const messages: ModelMessage[] = [...historyOf(await this.messages?.resolve(context), this.id), asked];
    const maxTurns = this.maxTurns ?? 10;
    let repaired = false;

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      if (budget !== undefined && budget.remaining() <= 0) {
        throw new AgentError('AGENT_BUDGET', `The ${who} used up its token budget`);
      }
      count.turns = turn;
      const text = this.textSink(progress, run);
      const request: ModelRequest = {
        instructions: this.instructions,
        messages,
        tools: tools.map(({ definition }) => definition),
        output: this.format,
        parallelTools: this.parallelTools ?? true,
        signal,
        onText: text?.onText,
        shown: this.shown,
      };
      if (this.debug.enabled) {
        await this.debug.point({ name: 'turn', values: { turn, request: requestValue(request) } });
      }
      const start = performance.now();
      const reply = await this.inTime(this.model.generate(request), signal, stopped);
      text?.end();
      budget?.spend(tokensOf(reply.usage));
      messages.push(reply.message);
      this.report(turn, reply, start);
      if (this.debug.enabled) {
        await this.debug.point({ name: 'reply', values: { turn, reply: replyValue(reply) } });
      }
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
      values.answer = {
        value: answer.ok ? answer.value : (parseJson(reply.message.text) ?? reply.message.text),
      };
      if (answer.ok) {
        return answer.value;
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
    if (this.result === undefined) {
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
        const frames = this.toolFrames.get(entry) ?? this.framesOf(entry);
        tools.push(
          ...listed.map(({ remote, definition }) => ({
            kind: 'connector' as const,
            tools: entry,
            remote,
            definition,
            frames,
          })),
        );
      } else {
        const bound = await entry.getBound(context);
        const frames = this.toolFrames.get(entry) ?? this.framesOf(entry);
        tools.push({ kind: 'workflow', call: entry, bound, definition: entry.definition(bound), frames });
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
  // In debug mode, tools that run at once each run on a thread of their own.
  private async callTools(
    calls: readonly ToolCallPart[],
    byName: ReadonlyMap<string, Tool>,
    turn: number,
    config: Config,
    signal: AbortSignal,
  ): Promise<ToolResultPart[]> {
    if (this.parallelTools === false || calls.length === 1) {
      const results: ToolResultPart[] = [];
      for (const call of calls) {
        results.push(await this.callTool(call, byName, turn, config, signal, false));
      }
      return results;
    }
    return Promise.all(calls.map((call) => this.callTool(call, byName, turn, config, signal, true)));
  }

  // Runs one tool: a workflow with the model's arguments and the parameters
  // the script binds, which win, or a connector's tool with the model's
  // arguments, which stops when the run does. A failure goes back to the
  // model, which can recover: the problems of arguments the workflow
  // rejects, so that it can correct them; what a connector's tool says of
  // the failure it reports, which is meant for the model; and for any other
  // failure, no details (RSP-002).
  //
  // A call has no span of the agent's: the tool's span is that of the run or
  // the call it starts, such as `Workflow(@find-order)` or
  // `McpConnector(@github)`, which its component starts, and to which the
  // agent gives the tool call's attributes (OBS-011, CORE-054). Only for a
  // call that fails before that starts does the agent record it (`refused`).
  // A tool the model names but the agent doesn't have has no block, and so
  // no span: its `tool.failed`, in the run's span, names it.
  //
  // In debug mode, each call of a tool of the agent's is a frame, at the
  // tool's entry in its Tools, in which its workflow or agent runs, or its
  // connector is called (DBG-011). A tool the model names but the agent
  // doesn't have has no place, and so no frame.
  private callTool(
    call: ToolCallPart,
    byName: ReadonlyMap<string, Tool>,
    turn: number,
    config: Config,
    signal: AbortSignal,
    parallel: boolean,
  ): Promise<ToolResultPart> {
    const tool = byName.get(call.name);
    if (tool === undefined) {
      return this.runTool(call, undefined, turn, config, signal);
    }
    return this.debug.frame(parallel ? tool.frames.parallel : tool.frames.alone, () =>
      this.runTool(call, tool, turn, config, signal),
    );
  }

  // Runs a tool: in debug mode, with a point before it, exposing the model's
  // arguments and the parameters the tool receives, and one at its end,
  // exposing its result or its failure (DBG-011).
  private async runTool(
    call: ToolCallPart,
    tool: Tool | undefined,
    turn: number,
    config: Config,
    signal: AbortSignal,
  ): Promise<ToolResultPart> {
    const start = performance.now();
    const failed = async (output: Record<string, unknown>, error: string, cause: unknown): Promise<ToolResultPart> => {
      this.events.emit('tool.failed', { tool: call.name, turn, error, duration: since(start) });
      if (this.debug.enabled && tool !== undefined) {
        await this.debug.point({ name: 'end', values: {}, error: cause });
      }
      return { id: call.id, output: JSON.stringify(output), isError: true };
    };
    if (tool === undefined) {
      return failed({ error: `There is no tool '${call.name}'` }, `There is no tool '${call.name}'`, undefined);
    }
    const args = isRecord(call.input) ? call.input : {};
    this.events.emit('tool.started', { tool: call.name, turn });
    if (tool.kind === 'connector') {
      return this.callConnectorTool(tool, call, args, turn, signal, start, failed);
    }
    let params: { readonly value: unknown } | undefined;
    let unbound: unknown;
    try {
      params = { value: tool.call.paramsFor(args, tool.bound) };
    } catch (error) {
      unbound = error;
    }
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'tool',
        source: tool.call.getSource(),
        values: { tool: call.name, ...tool.call.shownCall(args, params) },
      });
    }
    if (params === undefined) {
      this.refused(tool.call, call, call.name, unbound);
      return failed({ error: 'The tool failed' }, messageOf(unbound), unbound);
    }
    try {
      const target = tool.call.getTarget();
      const value = await this.asTool(call, call.name, () => target.run(params.value as WorkflowRequest, config));
      this.events.emit('tool.completed', { tool: call.name, turn, duration: since(start) });
      if (this.debug.enabled) {
        await this.debug.point({ name: 'end', values: { result: tool.call.shownResult(value) } });
      }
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
    failed: (output: Record<string, unknown>, error: string, cause: unknown) => Promise<ToolResultPart>,
  ): Promise<ToolResultPart> {
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'tool',
        source: tool.tools.getSource(),
        values: { tool: call.name, args, params: args },
      });
    }
    let result: ProvidedToolResult;
    try {
      result = await this.debug.frame(tool.tools.callFrame(), () => this.callConnector(tool, call, args, signal));
    } catch (error) {
      return failed({ error: 'The tool failed' }, messageOf(error), error);
    }
    if (result.isError) {
      this.events.emit('tool.failed', {
        tool: call.name,
        turn,
        error: 'The tool reported a failure',
        duration: since(start),
      });
      // What the tool says of the failure it reports is its failure.
      if (this.debug.enabled) {
        await this.debug.point({ name: 'end', values: { result: result.output }, error: result.output });
      }
      return { id: call.id, output: result.output, isError: true };
    }
    this.events.emit('tool.completed', { tool: call.name, turn, duration: since(start) });
    if (this.debug.enabled) {
      await this.debug.point({ name: 'end', values: { result: result.output } });
    }
    return { id: call.id, output: result.output, isError: false };
  }

  // Calls a connector's tool: in debug mode, in the call's frame, with a
  // point before the call, exposing the request, and one after it, exposing
  // the response or the error, as a connector step's call has (DBG-011).
  private async callConnector(
    tool: Extract<Tool, { kind: 'connector' }>,
    call: ToolCallPart,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<ProvidedToolResult> {
    if (this.debug.enabled) {
      await this.debug.point({ name: 'call', values: { request: { tool: tool.remote, args } } });
    }
    // A connector that refuses the call before it goes out, by throwing
    // rather than giving a promise, starts no span of its own.
    let pending: Promise<ProvidedToolResult>;
    try {
      pending = this.asTool(call, tool.remote, () => tool.tools.call(tool.remote, args, signal));
    } catch (error) {
      this.refused(tool.tools, call, tool.remote, error);
      pending = Promise.reject(error as Error);
    }
    let result: ProvidedToolResult;
    try {
      result = await pending;
    } catch (error) {
      if (this.debug.enabled) {
        await this.debug.point({ name: 'response', values: {}, error });
      }
      throw error;
    }
    if (this.debug.enabled) {
      await this.debug.point({ name: 'response', values: { response: result } });
    }
    return result;
  }

  // Runs `fn`, the run or the call that a tool starts, with the tool call's
  // attributes under `TOOL_CALL`, which its component puts on its span, the
  // tool's (OBS-011, CORE-054). While telemetry is off, nothing is given
  // (OBS-006).
  private asTool<T>(call: ToolCallPart, name: string, fn: () => Promise<T>): Promise<T> {
    if (!this.telemetry.enabled) {
      return fn();
    }
    return this.context.withValue(TOOL_CALL, toolCallAttributes(call, name), fn);
  }

  // Records the span of a tool's call block, whose call failed before its run
  // or call started, and so before that started a span, the tool's: a
  // bound parameter without a value (AGT-011), or a connector that refused
  // the call before it went out. An error is recorded on the span of the
  // block where it occurred (OBS-011): named as the tool's span is, such as
  // `Workflow(@find-order)` or `McpConnector(@github)`, internal, since no
  // call went out, at the entry in the agent's `Tools`, with the tool call's
  // attributes, failed, and ended at once, with the model's arguments, which
  // it captures under `prompts`. While telemetry is off, nothing is recorded
  // (OBS-006).
  private refused(entry: AgentTool, call: ToolCallPart, name: string, error: unknown): void {
    if (!this.telemetry.enabled) {
      return;
    }
    let named = this.toolSpans.get(entry);
    if (named === undefined) {
      const type =
        entry instanceof ConnectorTools
          ? entry.getConnectorType()
          : entry.getTarget() instanceof Agent
            ? 'Agent'
            : 'Workflow';
      named = blockSpan(type, entry.getId(), { reference: true, source: entry.getSource() });
      this.toolSpans.set(entry, named);
    }
    const span = this.telemetry.startSpan(named.name, {
      attributes: { ...toolCallAttributes(call, name), ...named.attributes },
    });
    // The model's arguments, which the span captures, since it fails, if the
    // operator captures prompts (OBS-014): masked by the Params of what the
    // tool calls; a connector's tools have none.
    if (captures(this.telemetry, 'prompts') && span.isRecording()) {
      capture(span, 'prompts', () => ({
        'gen_ai.tool.call.arguments':
          entry instanceof ConnectorTools ? call.input : entry.capturedArguments(call.input),
      }));
    }
    span.fail(error);
    span.end();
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
