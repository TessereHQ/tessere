import { describe, expect, it } from '@jest/globals';
import type { IExecutionContext, Schema, ScopeKey } from '@tessere/core';
import { AgentError } from './Errors';
import type { IModel, ModelReply, ModelRequest } from './Model';
import { PromptStep } from './PromptStep';
import { RUN_SIGNAL, TOKEN_BUDGET, TokenBudget } from './Run';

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

// An execution context inside an agent's run, with the budget and the signal
// the agent keeps for the code it runs.
function inRun(budget: TokenBudget | undefined, signal?: AbortSignal): IExecutionContext {
  const kept = new Map<ScopeKey<unknown>, unknown>([
    [TOKEN_BUDGET, budget],
    [RUN_SIGNAL, signal],
  ]);
  return { get: (key: ScopeKey<unknown>) => kept.get(key) } as unknown as IExecutionContext;
}

function stepIn(execution: IExecutionContext, model: IModel, result?: { schema: Schema }): PromptStep {
  return new PromptStep(
    'triage',
    undefined,
    model,
    undefined,
    prompt,
    result,
    undefined,
    undefined,
    undefined,
    execution,
  );
}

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

  it("spends from the budget of an agent's run around it, and fails when nothing is left", async () => {
    // Each call of the scripted model counts for 2 tokens: one read, one written.
    const budget = new TokenBudget(3, undefined);
    const repaired = scripted('{"team":"sales"}', '{"team":"returns"}');
    expect(await stepIn(inRun(budget), repaired, output).run(context)).toEqual({
      kind: 'value',
      value: { team: 'returns' },
    });
    // Both calls were paid for. The second started with a token left, and
    // what it used beyond that is not known until it has answered.
    expect(budget.remaining()).toBe(-1);

    const unasked = scripted('{"team":"orders"}');
    await expect(stepIn(inRun(budget), unasked, output).run(context)).rejects.toEqual(
      new AgentError('AGENT_BUDGET', "The token budget of the run around step 'triage' is used up"),
    );
    expect(unasked.requests).toEqual([]);
  });

  it('stops with the run of an agent around it, and fails as before for a call that fails', async () => {
    const controller = new AbortController();
    const waiting: IModel = {
      getId: () => 'model',
      generate: (request) =>
        new Promise((_, reject) => {
          request.signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('The request was aborted'));
            },
            { once: true },
          );
          controller.abort();
        }),
    };
    await expect(stepIn(inRun(undefined, controller.signal), waiting).run(context)).rejects.toMatchObject({
      code: 'AGENT_CANCELLED',
      message: "The step 'triage' was cancelled, since the run around it ended",
    });

    const failing: IModel = { getId: () => 'model', generate: () => Promise.reject(new Error('rate limited')) };
    await expect(stepIn(inRun(undefined, new AbortController().signal), failing).run(context)).rejects.toThrow(
      'rate limited',
    );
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
