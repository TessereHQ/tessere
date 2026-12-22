import type { IResolver, IWorkflow, Schema, WorkflowSignature } from '@tessere/core';
import { SENSITIVE_MASK } from '@tessere/core';
import { calledMask, callees, holdsSensitive } from './Called';

const PAYMENT: Schema = {
  type: 'object',
  properties: [
    { name: 'id', schema: { type: 'string' } },
    { name: 'card', schema: { type: 'string', sensitive: true } },
    { name: 'details', schema: { type: 'any' } },
  ],
};

function reading(reads: readonly string[] | undefined, readsComplete = true): IResolver {
  return { resolve: () => Promise.resolve(undefined), reads, readsComplete };
}

function workflow(signature: Omit<WorkflowSignature, 'id'>): IWorkflow {
  return {
    getId: () => 'w',
    getDescription: () => undefined,
    getSignature: () => ({ id: 'w', ...signature }),
    run: () => Promise.resolve(undefined),
  };
}

describe('holdsSensitive', () => {
  it('is what the signature says, or else whether its Params or Result mark anything sensitive', () => {
    expect(holdsSensitive({ id: 'w', holdsSensitive: true })).toBe(true);
    expect(holdsSensitive({ id: 'w', result: PAYMENT, holdsSensitive: false })).toBe(false);
    expect(holdsSensitive({ id: 'w', result: PAYMENT })).toBe(true);
    expect(holdsSensitive({ id: 'w', params: { type: 'string', sensitive: true } })).toBe(true);
    expect(holdsSensitive({ id: 'w', params: { type: 'string' } })).toBe(false);
  });
});

describe('callees', () => {
  it("groups the signatures of the calls' targets by the name their results are kept as, skipping calls without one", () => {
    const pay = workflow({ result: PAYMENT });
    const ask = workflow({});
    expect(
      callees([
        { kind: 'workflow', getTarget: () => pay },
        undefined,
        { kind: 'workflow', getTarget: () => undefined },
        { kind: 'agent', getTarget: () => ask },
      ]),
    ).toEqual({ workflow: [pay.getSignature()], agent: [ask.getSignature()] });
  });
});

describe('calledMask', () => {
  const called = { workflow: [{ id: 'pay', result: PAYMENT }] };

  it('masks a path the Result marks sensitive, or holds one, and nothing else', () => {
    expect(calledMask(reading(['workflow.card']), called)).toBe(SENSITIVE_MASK);
    expect(calledMask(reading(['workflow']), called)).toBe(SENSITIVE_MASK);
    expect(calledMask(reading(['workflow.id', 'request.path']), called)).toBeUndefined();
    expect(calledMask(reading(['agent.card']), called)).toBeUndefined();
    expect(calledMask(reading(['toString']), called)).toBeUndefined();
  });

  it('masks what no schema describes, an any part or no Result, when the callee holds anything sensitive', () => {
    expect(calledMask(reading(['workflow.details.note']), called)).toBe(SENSITIVE_MASK);
    const plain = { workflow: [{ id: 'find', result: { type: 'any' } as Schema, holdsSensitive: false }] };
    expect(calledMask(reading(['workflow.details']), plain)).toBeUndefined();
    expect(calledMask(reading(['agent.text']), { agent: [{ id: 'ask', holdsSensitive: true }] })).toBe(SENSITIVE_MASK);
    expect(calledMask(reading(['agent.text']), { agent: [{ id: 'ask' }] })).toBeUndefined();
  });

  it("masks an expression that can't tell what it reads when a callee holds anything sensitive", () => {
    expect(calledMask(reading(undefined), called)).toBe(SENSITIVE_MASK);
    expect(calledMask(reading(['workflow.id'], false), called)).toBe(SENSITIVE_MASK);
    expect(calledMask(reading(undefined), { workflow: [{ id: 'find' }] })).toBeUndefined();
    expect(calledMask(reading(undefined), {})).toBeUndefined();
  });
});
