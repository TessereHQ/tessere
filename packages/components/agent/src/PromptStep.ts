import type { IResolver, JsonSchema, LogLevelName } from '@tessere/core';
import { AbstractStep, compileSchema } from '@tessere/workflow';
import type { StepContext, StepOutcome } from '@tessere/workflow';
import type { ValidateFunction } from 'ajv';
import { checkStop, readAnswer, repairText } from './Answer';
import type { IModel, ModelMessage } from './Model';

export const TYPE = 'PromptStep';

/** A prompt step's `Output` block: the shape of the value the model gives. */
export type PromptOutput = { schema: JsonSchema };

/**
 * Asks a model once, inside a workflow, and stores its answer under the
 * step's id (AGT-030): the text, or the value its `Output` schema describes.
 * An answer that does not have that shape gets one more turn, with what is
 * wrong with it.
 */
export class PromptStep extends AbstractStep {
  private readonly output: JsonSchema | undefined;
  private readonly validate: ValidateFunction | undefined;

  /**
   * @param instructions The system prompt. Undefined for none.
   * @param prompt Produces the message, from `config`, `params` and `state`.
   * @param output Undefined for an answer in text.
   * @throws Error if the Output schema is not valid.
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly model: IModel,
    private readonly instructions: string | undefined,
    private readonly prompt: IResolver,
    output: PromptOutput | undefined,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, description, logLevel);
    this.output = output?.schema;
    this.validate =
      output === undefined ? undefined : compileSchema(output.schema, `The Output schema of step '${id}'`);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const who = `step '${this.id}'`;
    const messages: ModelMessage[] = [{ role: 'user', text: String(await this.prompt.resolve(context)) }];
    for (let attempt = 1; ; attempt += 1) {
      const reply = await this.model.generate({
        instructions: this.instructions ?? '',
        messages,
        tools: [],
        output: this.output,
      });
      checkStop(reply, who);
      const answer = readAnswer(reply.message.text, this.validate);
      if (answer.ok) {
        return { kind: 'value', value: answer.value };
      }
      if (attempt === 2) {
        throw new Error(`The answer to ${who} does not have the shape of its Output: ${answer.problems.join('; ')}`);
      }
      messages.push(reply.message, { role: 'user', text: repairText(answer.problems) });
    }
  }
}
