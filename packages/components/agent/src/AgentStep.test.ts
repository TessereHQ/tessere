import { describe, expect, it } from '@jest/globals';
import type { IWorkflow, WorkflowRequest } from '@tessere/core';
import { AgentStep } from './AgentStep';

describe('AgentStep', () => {
  it('runs its agent with the parameters it maps, and gives its result as the step value', async () => {
    const seen: WorkflowRequest[] = [];
    const agent: IWorkflow = {
      getId: () => 'assistant',
      getDescription: () => undefined,
      getSignature: () => ({ id: 'assistant' }),
      run: (params) => {
        seen.push(params);
        return Promise.resolve({ answer: 'yes' });
      },
    };
    const step = new AgentStep('reply', undefined, agent, {
      resolve: (context) => Promise.resolve({ question: (context.params as { text: string }).text }),
    });
    expect(step.getType()).toBe('AgentStep');
    expect(await step.run({ config: {}, params: { text: 'Hi?' }, state: {} })).toEqual({
      kind: 'value',
      value: { answer: 'yes' },
    });
    const bare = new AgentStep('reply', undefined, agent, undefined, undefined, undefined, 'debug');
    await bare.run({ config: {}, params: {}, state: {} });
    expect(seen).toEqual([{ question: 'Hi?' }, {}]);
  });
});
