import { describe, expect, it } from '@jest/globals';
import type { ExpressionContext, IResolver } from '@tessere/core';
import { AgentCall, WorkflowCall } from './WorkflowCall';

// Gives the schedule's day as the parameter `day`.
const byDay: IResolver = {
  resolve: (context: ExpressionContext) => Promise.resolve({ day: (context.schedule as { date: string }).date }),
};

describe('WorkflowCall', () => {
  it('maps its parameters from the execution', async () => {
    const call = new WorkflowCall('send-report', byDay);
    expect(call.getWorkflowId()).toBe('send-report');
    expect(call.kind).toBe('workflow');
    await expect(call.getParams({ config: {}, schedule: { date: '2026-11-23' } })).resolves.toEqual({
      day: '2026-11-23',
    });
  });

  it('gives no parameters without a mapping', async () => {
    await expect(new WorkflowCall('heartbeat', undefined).getParams({ config: {} })).resolves.toBeUndefined();
  });
});

describe('AgentCall', () => {
  it('is the call of an agent, whose result is kept as agent', () => {
    expect(new AgentCall('digest-writer', undefined).kind).toBe('agent');
  });
});
