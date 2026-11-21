import { describe, expect, it } from '@jest/globals';
import type { Schema } from '@tessere/core';
import { AgentError } from './Errors';
import type { IModel, ModelReply, ModelRequest } from './Model';
import { PromptStep } from './PromptStep';

// A model that gives these replies in turn, and keeps what it was asked.
// Each is a reply's text, or a stop reason, 'refusal' or 'max_tokens'.
function scripted(...texts: string[]): IModel & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    requests,
    getId: () => 'model',
    generate(request) {
      requests.push({ ...request, messages: [...request.messages] });
      const next = texts.shift() ?? '';
      const stop: ModelReply['stop'] = next === 'refusal' || next === 'max_tokens' ? next : 'end';
      return Promise.resolve({
        message: { role: 'assistant', text: stop === 'end' ? next : '', calls: [] },
        stop,
        usage: { input: 1, output: 1, cached: 0 },
      });
    },
  };
}

const context = { config: {}, params: { text: 'My parcel is late' }, state: {} };
const prompt = { resolve: () => Promise.resolve(`Which team? ${context.params.text}`) };
const output: { schema: Schema } = {
  schema: {
    type: 'object',
    properties: [{ name: 'team', schema: { type: 'string', enum: ['orders', 'returns'] }, required: true }],
  },
};

describe('PromptStep', () => {
  it('asks once, and stores the text without a Result schema', async () => {
    const model = scripted('Orders');
    const step = new PromptStep('triage', undefined, model, 'Be brief', prompt, undefined);
    expect(await step.run(context)).toEqual({ kind: 'value', value: 'Orders' });
    expect(model.requests).toEqual([
      { instructions: 'Be brief', messages: [{ role: 'user', text: 'Which team? My parcel is late' }], tools: [] },
    ]);
    expect(step.getType()).toBe('PromptStep');
  });

  it('asks for its Result, and stores the value', async () => {
    const model = scripted('{"team":"orders"}');
    const step = new PromptStep('triage', undefined, model, undefined, prompt, output, undefined, 'debug');
    expect(await step.run(context)).toEqual({ kind: 'value', value: { team: 'orders' } });
    // The model is asked for the answer's shape in JSON Schema.
    expect(model.requests[0]?.output).toEqual({
      type: 'object',
      properties: { team: { type: 'string', enum: ['orders', 'returns'] } },
      required: ['team'],
      additionalProperties: false,
    });
    expect(model.requests[0]?.instructions).toBe('');
  });

  it('asks once more when the answer does not have the shape, then fails', async () => {
    const repaired = scripted('{"team":"sales"}', '{"team":"returns"}');
    const step = new PromptStep('triage', undefined, repaired, undefined, prompt, output);
    expect(await step.run(context)).toEqual({ kind: 'value', value: { team: 'returns' } });
    expect(repaired.requests[1]?.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);

    const wrong = new PromptStep('triage', undefined, scripted('nope', 'still nope'), undefined, prompt, output);
    await expect(wrong.run(context)).rejects.toThrow(
      "The answer to step 'triage' does not have the shape of its Result: The answer is not JSON",
    );
  });

  it('fails when the model declines, or is cut off', async () => {
    const refused = new PromptStep('triage', undefined, scripted('refusal'), undefined, prompt, undefined);
    await expect(refused.run(context)).rejects.toBeInstanceOf(AgentError);
    const truncated = new PromptStep('triage', undefined, scripted('max_tokens'), undefined, prompt, undefined);
    await expect(truncated.run(context)).rejects.toMatchObject({ code: 'MODEL_TRUNCATED' });
  });

  it('refuses a Result schema that is not valid', () => {
    expect(
      () =>
        new PromptStep('triage', undefined, scripted(), undefined, prompt, {
          schema: { type: 'nonsense' } as unknown as Schema,
        }),
    ).toThrow("The Result schema of step 'triage' is not valid");
  });
});
