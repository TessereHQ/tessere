import { checkValue } from '@tessere/workflow';
import type { SchemaCheck } from '@tessere/workflow';
import type { ValidateFunction } from 'ajv';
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
export function readAnswer(text: string, validate: ValidateFunction | undefined): SchemaCheck {
  if (validate === undefined) {
    return { ok: true, value: text };
  }
  const value = parseJson(text);
  if (value === undefined) {
    return { ok: false, problems: ['The answer is not JSON'] };
  }
  return checkValue(validate, value, 'The answer');
}

/** What the model is told when its answer does not have the shape asked for, so that it answers again. */
export function repairText(problems: readonly string[]): string {
  return `Your answer does not have the shape asked for: ${problems.join('; ')}. Answer again, as JSON that has it.`;
}
