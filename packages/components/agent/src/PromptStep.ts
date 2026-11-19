import type { IResolver, LogLevelName, Schema, SchemaFormats } from '@tessere/core';
import { toJsonSchema } from '@tessere/schema';
import type { JsonSchema } from '@tessere/schema';
import { AbstractStep, assertSchema } from '@tessere/workflow';
import type { StepContext, StepOutcome } from '@tessere/workflow';
import { checkStop, readAnswer, repairText } from './Answer';
import type { IModel, ModelMessage } from './Model';

export const TYPE = 'PromptStep';

/** A prompt step's `Output` block: the shape of the value the model gives. */
export type PromptOutput = { schema: Schema };

/**
 * Asks a model once, inside a workflow, and stores its answer under the
 * step's id (AGT-030): the text, or the value its `Output` schema describes.
 * An answer that does not have that shape gets one more turn, with what is
 * wrong with it.
 */
export class PromptStep extends AbstractStep {
  private readonly output: Schema | undefined;
  // The shape of the answer, as the model is asked for it.
  private readonly format: JsonSchema | undefined;

  /**
   * @param instructions The system prompt. Undefined for none.
   * @param prompt Produces the message, from `config`, `params` and `state`.
   * @param output Undefined for an answer in text.
   * @param formats The formats of the distribution, `$formats` (SCH-021).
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
    private readonly formats?: SchemaFormats,
  ) {
    super(id, TYPE, description, logLevel);
    if (output !== undefined) {
      assertSchema(output.schema, `The Output schema of step '${id}'`, formats);
    }
    this.output = output?.schema;
    this.format = output === undefined ? undefined : toJsonSchema(output.schema, formats);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const who = `step '${this.id}'`;
    const messages: ModelMessage[] = [{ role: 'user', text: String(await this.prompt.resolve(context)) }];
    for (let attempt = 1; ; attempt += 1) {
      const reply = await this.model.generate({
        instructions: this.instructions ?? '',
        messages,
        tools: [],
        output: this.format,
      });
      checkStop(reply, who);
      const answer = readAnswer(reply.message.text, this.output, this.formats);
      if (answer.ok) {
        return { kind: 'value', value: answer.value };
      }
      if (attempt === 2) {
        const problems = answer.problems.map(({ message }) => message).join('; ');
        throw new Error(`The answer to ${who} does not have the shape of its Output: ${problems}`);
      }
      messages.push(reply.message, { role: 'user', text: repairText(answer.problems) });
    }
  }
}
