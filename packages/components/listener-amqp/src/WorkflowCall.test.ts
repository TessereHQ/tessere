import { describe, expect, it } from '@jest/globals';
import type { IResolver } from '@tessere/core';
import { AgentCall, WorkflowCall } from './WorkflowCall';

describe('WorkflowCall', () => {
  it('names what it calls, and maps its parameters from the execution', async () => {
    const params: IResolver = {
      resolve: (context) => Promise.resolve({ orderId: (context.message as { key: string }).key }),
    };
    const call = new WorkflowCall('fulfil-order', params);
    expect(call.kind).toBe('workflow');
    expect(call.getWorkflowId()).toBe('fulfil-order');
    await expect(call.getParams({ message: { key: 'o-1' } })).resolves.toEqual({ orderId: 'o-1' });
  });

  it('gives no parameters without params', async () => {
    await expect(new WorkflowCall('heartbeat', undefined).getParams({})).resolves.toBeUndefined();
  });

  it("keeps an agent's result as agent", () => {
    expect(new AgentCall('returns-clerk', undefined).kind).toBe('agent');
  });
});
