import type { Problem, Schema, SchemaFormats } from '@tessere/core';
import { checkValue } from '@tessere/schema';
import type { SchemaCheck } from '@tessere/schema';
import { AgentError } from './Errors';
import type { ModelReply } from './Model';
import { parseJson } from './Schemas';

/**
 * Fails a reply the model could not finish: one it declined to give, or one
 * cut off at its maximum number of tokens.
 *
 * @param who What asked, for the error, such as `agent 'assistant'`.
 * @throws AgentError with the code `MODEL_REFUSED` or `MODEL_TRUNCATED`.
 */
export function checkStop(reply: ModelReply, who: string): void {
  if (reply.stop === 'refusal') {
    throw new AgentError('MODEL_REFUSED', `The model declined to answer ${who}`);
  }
  if (reply.stop === 'max_tokens') {
    throw new AgentError('MODEL_TRUNCATED', `The model's reply to ${who} was cut off at its maximum number of tokens`);
  }
}

/**
 * The value of a final answer: the text, without a schema, or the JSON it
 * holds, checked against the schema, with the schema's defaults applied.
 */
export function readAnswer(text: string, schema: Schema | undefined, formats?: SchemaFormats): SchemaCheck {
  if (schema === undefined) {
    return { ok: true, value: text };
  }
  const value = parseJson(text);
  if (value === undefined) {
    return { ok: false, problems: [{ path: '', code: 'type', message: 'The answer is not JSON' }] };
  }
  return checkValue(schema, value, { formats, what: 'The answer' });
}

/** What the model is told when its answer does not have the shape asked for, so that it answers again. */
export function repairText(problems: readonly Problem[]): string {
  const sentences = problems.map(({ message }) => message).join('; ');
  return `Your answer does not have the shape asked for: ${sentences}. Answer again, as JSON that has it.`;
}
