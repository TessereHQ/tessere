import { describe, expect, it } from '@jest/globals';
import type { Execution, ExecutionValues, IResolver } from '@tessere/core';
import { ScopeKey } from '@tessere/core';
import { ExecutionContextStore } from './ExecutionContextStore';

const LEVEL = new ScopeKey<number>('level');

const mapping = (fn: (values: ExecutionValues) => unknown): IResolver => ({
  resolve: (values) => Promise.resolve(fn(values)),
});

// Runs `fn` in a new execution of `store`, with the input given.
function run<T>(
  store: ExecutionContextStore,
  fn: (execution: Execution) => T,
  input: Parameters<ExecutionContextStore['execute']>[0] = {},
): Promise<T> {
  return store.execute(input, (execution) => Promise.resolve(fn(execution)));
}

describe('ExecutionContextStore', () => {
  it('has no session, scope or keyed values outside an execution, and only the config', () => {
    const store = new ExecutionContextStore();
    expect(store.session()).toBeUndefined();
    expect(store.scope()).toEqual({});
    expect(store.get(LEVEL)).toBeUndefined();
    expect(store.values()).toEqual({ config: {} });
    store.configure({ key: 'value' });
    expect(store.values()).toEqual({ config: { key: 'value' } });
  });

  it('starts each execution with the config, the values given, a session with a new id, no workflow or agent, and empty vars', async () => {
    const store = new ExecutionContextStore();
    store.configure({ key: 'value' });
    const first = await run(store, (execution) => execution.values(), { values: { request: { path: '/' } } });
    const second = await run(store, () => store.values());
    expect(first).toEqual({
      config: { key: 'value' },
      request: { path: '/' },
      session: { id: expect.any(String) },
      workflow: undefined,
      agent: undefined,
      vars: {},
    });
    expect(Object.keys(first)).toContain('workflow');
    expect((second.session as { id: string }).id).not.toBe((first.session as { id: string }).id);
    expect(Object.isFrozen(first)).toBe(true);
    expect(store.session()).toBeUndefined();
  });

  it('refuses an event value named as a value every execution has', async () => {
    const store = new ExecutionContextStore();
    for (const name of ['config', 'session', 'workflow', 'agent', 'vars']) {
      await expect(run(store, () => 'ran', { values: { [name]: 1 } })).rejects.toThrow(
        `An event cannot give '${name}', which every execution has`,
      );
    }
  });

  it('gives the session the attributes the mapping gives, beside its id, leaving out undefined ones', async () => {
    const store = new ExecutionContextStore();
    store.configure({ region: 'eu' });
    const session = mapping((values) => ({
      tenant: (values.request as { tenant: string }).tenant,
      region: (values.config as { region: string }).region,
      missing: undefined,
    }));
    const execution = await run(store, (each) => each, { values: { request: { tenant: 'acme' } }, session });
    expect(execution.session).toEqual({ id: expect.any(String), tenant: 'acme', region: 'eu' });
    expect(Object.keys(execution.session)).toEqual(['id', 'tenant', 'region']);
    expect(execution.sessionError).toBeUndefined();
    expect(execution.values().session).toBe(execution.session);
    expect(Object.isFrozen(execution.session)).toBe(true);
  });

  it('evaluates the mapping inside the execution', async () => {
    const store = new ExecutionContextStore();
    let seen: unknown;
    const session = mapping(() => {
      seen = store.session();
      return {};
    });
    const execution = await run(store, (each) => each, { session });
    expect(seen).toEqual({ id: execution.session.id });
  });

  it.each([
    ['throws', mapping(() => Promise.reject(new Error('boom'))), 'boom'],
    ['gives a string', mapping(() => 'acme'), 'The session mapping gave a string, not an object'],
    ['gives a list', mapping(() => []), 'The session mapping gave a list, not an object'],
    ['gives null', mapping(() => null), 'The session mapping gave null, not an object'],
  ])('starts the session with only its id when the mapping %s', async (_, session, error) => {
    const store = new ExecutionContextStore();
    const execution = await run(store, (each) => each, { session });
    expect(execution.session).toEqual({ id: expect.any(String) });
    expect(execution.sessionError).toBe(error);
  });

  it("leaves out an attribute 'id', which is the runtime's, and says so", async () => {
    const store = new ExecutionContextStore();
    const execution = await run(store, (each) => each, { session: mapping(() => ({ id: 'mine', tenant: 'acme' })) });
    expect(execution.session).toEqual({ id: expect.any(String), tenant: 'acme' });
    expect(execution.session.id).not.toBe('mine');
    expect(execution.sessionError).toBe(
      "The session mapping gave 'id', which only the runtime sets, so it was left out",
    );
  });

  it('sets values for everything that runs after, keeping snapshots taken before', async () => {
    const store = new ExecutionContextStore();
    await run(store, async (execution) => {
      const before = store.values();
      store.within({ workflowId: 'w' }, () => {
        execution.set('workflow', { status: 'ok' });
      });
      // Set in a nested frame, and seen after it returns.
      expect(store.values().workflow).toEqual({ status: 'ok' });
      expect(execution.values().workflow).toEqual({ status: 'ok' });
      expect(before.workflow).toBeUndefined();
      await Promise.resolve();
      expect(store.values().workflow).toEqual({ status: 'ok' });
      expect(Object.isFrozen(store.values())).toBe(true);
    });
  });

  it('refuses to let a listener set the config or the session', async () => {
    const store = new ExecutionContextStore();
    await run(store, (execution) => {
      expect(() => {
        execution.set('config', {});
      }).toThrow("Only the runtime sets 'config'");
      expect(() => {
        execution.set('session', {});
      }).toThrow("Only the runtime sets 'session'");
    });
  });

  it('keeps the execution across asynchronous calls, apart for concurrent executions', async () => {
    const store = new ExecutionContextStore();
    const later = (): Promise<string | undefined> =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve(store.session()?.id);
        }, 5);
      });
    // The id when the execution starts, and after a timer, with a value set in
    // between that the other execution must not see.
    const ids = (mark: string): Promise<unknown[]> =>
      store.execute({}, async (execution) => {
        execution.set('vars', { mark });
        return [store.session()?.id, await later(), store.values().vars];
      });
    const [a, b] = await Promise.all([ids('a'), ids('b')]);
    expect(a[1]).toBe(a[0]);
    expect(b[1]).toBe(b[0]);
    expect(a[0]).not.toBe(b[0]);
    expect([a[2], b[2]]).toEqual([{ mark: 'a' }, { mark: 'b' }]);
  });

  it('adds to the scope and the keyed values for the code it runs, in the same execution', async () => {
    const store = new ExecutionContextStore();
    await run(store, () => {
      const id = store.session()?.id;
      store.within({ workflowId: 'w' }, () => {
        store.withValue(LEVEL, 1, () => {
          store.within({ stepId: 'a' }, () => {
            expect(store.session()?.id).toBe(id);
            expect(store.scope()).toEqual({ workflowId: 'w', stepId: 'a' });
            expect(store.get(LEVEL)).toBe(1);
            store.withValue(LEVEL, 2, () => {
              expect(store.get(LEVEL)).toBe(2);
            });
            expect(store.get(LEVEL)).toBe(1);
          });
          expect(store.scope()).toEqual({ workflowId: 'w' });
        });
        expect(store.get(LEVEL)).toBeUndefined();
      });
      expect(store.scope()).toEqual({});
    });
  });

  it('starts an execution inside another outside any workflow, without its values', async () => {
    const store = new ExecutionContextStore();
    await run(store, async (outer) => {
      outer.set('vars', { outer: true });
      await store.within({ workflowId: 'w', stepId: 'a' }, () =>
        store.withValue(LEVEL, 1, () =>
          run(store, () => {
            expect(store.session()?.id).not.toBe(outer.session.id);
            expect(store.values().vars).toEqual({});
            expect(store.scope()).toEqual({});
            expect(store.get(LEVEL)).toBeUndefined();
          }),
        ),
      );
    });
  });

  it('carries the values of the keys that say so into the executions started inside, as a test does its frame', async () => {
    const store = new ExecutionContextStore();
    const FRAME = new ScopeKey<string>('frame', true);
    await store.withValue(FRAME, 'Test(rounds)', () =>
      store.withValue(LEVEL, 1, () =>
        run(store, async () => {
          expect(store.get(FRAME)).toBe('Test(rounds)');
          expect(store.get(LEVEL)).toBeUndefined();
          await store.withValue(FRAME, 'Workflow(quote)', () =>
            run(store, () => {
              expect(store.get(FRAME)).toBe('Workflow(quote)');
            }),
          );
        }),
      ),
    );
  });

  it('scopes code that runs outside an execution', () => {
    const store = new ExecutionContextStore();
    store.within({ workflowId: 'w' }, () => {
      expect(store.session()).toBeUndefined();
      expect(store.scope()).toEqual({ workflowId: 'w' });
    });
  });
});
