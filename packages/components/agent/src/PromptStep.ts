import type { IExecutionContext, IResolver, LogLevelName, Schema, SchemaFormats, SourceLocation } from '@tessere/core';
import { toJsonSchema } from '@tessere/schema';
import type { JsonSchema } from '@tessere/schema';
import { AbstractStep, assertSchema } from '@tessere/workflow';
import type { StepContext, StepOutcome, StepResultSpec } from '@tessere/workflow';
import { checkStop, readAnswer, repairText } from './Answer';
import { AgentError } from './Errors';
import type { IModel, ModelMessage, ModelReply } from './Model';
import { RUN_SIGNAL, TOKEN_BUDGET, tokensOf } from './Run';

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
 */
export class PromptStep extends AbstractStep {
  private readonly output: Schema | undefined;
  // The shape of the answer, as the model is asked for it.
  private readonly format: JsonSchema | undefined;

  /**
   * @param instructions The system prompt. Undefined for none.
   * @param prompt Produces the message, from `config`, `params` and `state`.
   * @param result The shape of the answer, which the model is asked for, and
   *   which the runner checks too. Undefined for an answer in text.
   * @param formats The formats of the distribution, `$formats` (SCH-021).
   * @param execution The execution context, in which the step finds the
   *   budget and the signal of an agent's run around it. Undefined for a
   *   step that never runs inside one.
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
  ) {
    super(id, TYPE, { description, result, condition, logLevel, source });
    if (result !== undefined) {
      assertSchema(result.schema, `The Result schema of step '${id}'`, formats);
    }
    this.output = result?.schema;
    this.format = result === undefined ? undefined : toJsonSchema(result.schema, formats);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const who = `step '${this.id}'`;
    const budget = this.execution?.get(TOKEN_BUDGET);
    const signal = this.execution?.get(RUN_SIGNAL);
    const messages: ModelMessage[] = [{ role: 'user', text: String(await this.prompt.resolve(context)) }];
    for (let attempt = 1; ; attempt += 1) {
      if (budget !== undefined && budget.remaining() <= 0) {
        throw new AgentError('AGENT_BUDGET', `The token budget of the run around ${who} is used up`);
      }
      let reply: ModelReply;
      try {
        reply = await this.model.generate({
          instructions: this.instructions ?? '',
          messages,
          tools: [],
          output: this.format,
          signal,
        });
      } catch (error) {
        if (signal?.aborted === true) {
          throw new AgentError('AGENT_CANCELLED', `The ${who} was cancelled, since the run around it ended`, {
            cause: error,
          });
        }
        throw error;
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
