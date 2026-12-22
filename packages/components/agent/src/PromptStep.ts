import type {
  DebugFrame,
  IDebugger,
  IExecutionContext,
  IResolver,
  LogLevelName,
  Schema,
  SchemaFormats,
  SourceLocation,
} from '@tessere/core';
import { debugName, NOOP_DEBUGGER, SENSITIVE_MASK } from '@tessere/core';
import { redact, toJsonSchema } from '@tessere/schema';
import type { JsonSchema } from '@tessere/schema';
import { AbstractStep, assertSchema } from '@tessere/workflow';
import type { IStepRunner, StepContext, StepOutcome, StepResultSpec } from '@tessere/workflow';
import { checkStop, readAnswer, repairText } from './Answer';
import { replyValue, requestValue } from './Debug';
import { AgentError } from './Errors';
import type { IModel, ModelMessage, ModelReply, ModelRequest, ShownMessages } from './Model';
import { RUN_SIGNAL, TOKEN_BUDGET, tokensOf } from './Run';
import { parseJson } from './Schemas';

export const TYPE = 'PromptStep';

/**
 * Asks a model once, inside a workflow, and stores its answer under the
 * step's id (AGT-030): the text, or the value its `Result` schema describes.
 * An answer that does not have that shape gets one more turn, with what is
 * wrong with it.
 *
 * Inside an agent's run, such as in a workflow that is one of its tools, it
 * spends from the run's budget (AGT-012), and stops when the run does
 * (AGT-006).
 *
 * In debug mode, the model's calls run in a frame of their own, named after
 * the model, such as `AnthropicModel(@claude)`, at the step, with a point
 * before each call, exposing the `request`, and one after it, exposing the
 * `reply`, or the `error` of a call that failed, as a connector step's call
 * has (AGT-030, DBG-011). The model's span, which the model starts, is the
 * child of the step's (OBS-011), and shows the step's answers, while it
 * captures `prompts`, masked by its `Result` (OBS-015).
 */
export class PromptStep extends AbstractStep {
  private readonly output: Schema | undefined;
  // The shape of the answer, as the model is asked for it.
  private readonly format: JsonSchema | undefined;
  // How the model's span shows the answers, the same for every call: the
  // JSON of an answer masked by the Result. Undefined for an answer in text,
  // which no schema describes.
  private readonly shown: ShownMessages | undefined;
  private frame: DebugFrame | undefined;

  /**
   * @param instructions The system prompt. Undefined for none.
   * @param prompt Produces the message, from `config`, `params` and `state`.
   * @param result The shape of the answer, which the model is asked for, and
   *   which the runner checks too. Undefined for an answer in text.
   * @param formats The formats of the distribution, `$formats` (SCH-021).
   * @param execution The execution context, in which the step finds the
   *   budget and the signal of an agent's run around it. Undefined for a
   *   step that never runs inside one.
   * @param traced Its `Telemetry`: values, by name, that the step's span
   *   records once it is done (OBS-013), which the workflow's runner evaluates, with the step's
   *   value under its id, as the steps after it read it. Undefined for none.
   * @throws Error if the Result schema is not valid.
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly model: IModel,
    private readonly instructions: string | undefined,
    private readonly prompt: IResolver,
    result: StepResultSpec | undefined,
    condition?: IResolver,
    logLevel?: LogLevelName,
    private readonly formats?: SchemaFormats,
    private readonly execution?: IExecutionContext,
    source?: SourceLocation,
    traced?: Readonly<Record<string, IResolver>>,
  ) {
    super(id, TYPE, { description, result, condition, traced, logLevel, source });
    if (result !== undefined) {
      assertSchema(result.schema, `The Result schema of step '${id}'`, formats);
    }
    const output = result?.schema;
    this.output = output;
    this.format = result === undefined ? undefined : toJsonSchema(result.schema, formats);
    this.shown =
      output === undefined
        ? undefined
        : {
            text: (message) => {
              const answer = message.role === 'assistant' ? parseJson(message.text) : undefined;
              return answer === undefined
                ? message.text
                : JSON.stringify(redact(output, answer, { mask: SENSITIVE_MASK, strict: true }));
            },
          };
  }

  /** @param runner Gives the workflow's debugger handle. Without one, the calls report nothing. */
  async run(context: StepContext, runner?: IStepRunner): Promise<StepOutcome> {
    const prompt = String(await this.prompt.resolve(context));
    const debug = runner?.debug ?? NOOP_DEBUGGER;
    // Named after the model as the step reaches it, through a reference, such
    // as `AnthropicModel(@claude)`, as its span is.
    this.frame ??= {
      name: debugName(this.model.getType?.() ?? 'Model', this.model.getId(), { reference: true }),
      source: this.getSource(),
    };
    return debug.frame(this.frame, () => this.ask(prompt, debug));
  }

  private async ask(prompt: string, debug: IDebugger): Promise<StepOutcome> {
    const who = `step '${this.id}'`;
    const budget = this.execution?.get(TOKEN_BUDGET);
    const signal = this.execution?.get(RUN_SIGNAL);
    const messages: ModelMessage[] = [{ role: 'user', text: prompt }];
    for (let attempt = 1; ; attempt += 1) {
      if (budget !== undefined && budget.remaining() <= 0) {
        throw new AgentError('AGENT_BUDGET', `The token budget of the run around ${who} is used up`);
      }
      const request: ModelRequest = {
        instructions: this.instructions ?? '',
        messages,
        tools: [],
        output: this.format,
        signal,
        shown: this.shown,
      };
      if (debug.enabled) {
        await debug.point({ name: 'call', values: { request: requestValue(request) } });
      }
      let reply: ModelReply;
      try {
        reply = await this.model.generate(request);
      } catch (error) {
        const failure =
          signal?.aborted === true
            ? new AgentError('AGENT_CANCELLED', `The ${who} was cancelled, since the run around it ended`, {
                cause: error,
              })
            : error;
        if (debug.enabled) {
          await debug.point({ name: 'reply', values: {}, error: failure });
        }
        throw failure;
      }
      if (debug.enabled) {
        await debug.point({ name: 'reply', values: { reply: replyValue(reply) } });
      }
      budget?.spend(tokensOf(reply.usage));
      checkStop(reply, who);
      const answer = readAnswer(reply.message.text, this.output, this.formats);
      if (answer.ok) {
        return { kind: 'value', value: answer.value };
      }
      if (attempt === 2) {
        const problems = answer.problems.map(({ message }) => message).join('; ');
        throw new Error(`The answer to ${who} does not have the shape of its Result: ${problems}`);
      }
      messages.push(reply.message, { role: 'user', text: repairText(answer.problems) });
    }
  }
}
