import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from '@jest/globals';
import type {
  ExpressionContext,
  IEventEmitter,
  ILogContextStore,
  IResolver,
  LogContext,
  LogInput,
  LogLevelName,
} from '@tessere/core';
import { LogLevel, WorkflowParamsError } from '@tessere/core';
import type { FieldType, IStep } from '.';
import { DataStep, Field, HaltStep, LogStep, Workflow, WorkflowResultError, WorkflowStep } from '.';

// A log context store as the logger's: on AsyncLocalStorage.
class ContextStore implements ILogContextStore {
  private readonly storage = new AsyncLocalStorage<LogContext>();

  get(): LogContext {
    return this.storage.getStore() ?? {};
  }

  run<T>(context: LogContext, fn: () => T): T {
    return this.storage.run({ ...this.get(), ...context }, fn);
  }
}

type Emitted = { name: string; data: unknown; context: LogContext };

// Records what is emitted, with its data built and the log context of the
// moment, as a subscriber sees them.
class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  constructor(private readonly store: ILogContextStore) {}

  emit(name: string, data?: LogInput): void {
    const built: unknown = typeof data === 'function' ? (data as () => unknown)() : data;
    this.emitted.push({ name, data: built, context: this.store.get() });
  }

  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }
}

function resolver(read: (context: ExpressionContext) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

function field(id: string, type: FieldType, options: { required?: boolean; default?: unknown } = {}): Field {
  return new Field(id, type, undefined, options.required, options.default);
}

const store = new ContextStore();

function workflow(
  steps: IStep[],
  options: { params?: Field[]; result?: Field[]; events?: Events; logLevel?: LogLevelName } = {},
): Workflow {
  const events = options.events ?? new Events(store);
  return new Workflow('greet', undefined, options.params, options.result, steps, store, events, options.logLevel);
}

describe('Workflow', () => {
  it('returns the value of the last step', async () => {
    const greet = workflow(
      [
        new DataStep(
          'greeting',
          resolver(({ config }) => (config as { word: string }).word),
        ),
        new DataStep(
          'message',
          resolver(({ params, state }) => ({
            message: `${(state as { greeting: string }).greeting}, ${(params as { name: string }).name}!`,
          })),
        ),
      ],
      { params: [field('name', 'string')] },
    );
    expect(await greet.run({ name: 'Ada' }, { word: 'Hello' })).toEqual({
      message: 'Hello, Ada!',
    });
  });

  it('gives each step config, params and state, and nothing else', async () => {
    const seen: unknown[] = [];
    const record = (id: string) =>
      new DataStep(
        id,
        resolver((context) => {
          seen.push(structuredClone(context));
          return id;
        }),
      );
    await workflow([record('a'), record('b')]).run({}, { c: 1 });
    expect(seen).toEqual([
      { config: { c: 1 }, params: {}, state: {} },
      { config: { c: 1 }, params: {}, state: { a: 'a' } },
    ]);
  });

  it('applies defaults to parameters', async () => {
    const echo = workflow(
      [
        new DataStep(
          'out',
          resolver(({ params }) => params),
        ),
      ],
      {
        params: [
          field('name', 'string'),
          field('tone', 'string', { default: 'friendly' }),
          field('note', 'string', { required: false }),
        ],
      },
    );
    expect(await echo.run({ name: 'Ada' }, {})).toEqual({
      name: 'Ada',
      tone: 'friendly',
    });
  });

  it('rejects invalid parameters with every problem', async () => {
    const greet = workflow(
      [
        new DataStep(
          'out',
          resolver(() => 1),
        ),
      ],
      {
        params: [field('name', 'string'), field('age', 'integer'), field('email', 'email')],
      },
    );
    const run = greet.run({ age: 1.5, email: 'nope', extra: true }, {});
    await expect(run).rejects.toBeInstanceOf(WorkflowParamsError);
    await expect(run).rejects.toMatchObject({
      problems: [
        "'extra' is not declared",
        "'name' is required",
        "'age' must be an integer",
        "'email' must be an email",
      ],
    });
  });

  it('rejects parameters that are not an object', async () => {
    await expect(
      workflow([
        new DataStep(
          'out',
          resolver(() => 1),
        ),
      ]).run('x', {}),
    ).rejects.toThrow("The parameters of workflow 'greet' are not valid: The parameters must be an object");
  });

  it('ends early with the result of a halt step whose condition holds', async () => {
    const later: string[] = [];
    const halted = workflow([
      new HaltStep(
        'check',
        resolver(() => true),
        resolver(() => ({ status: 'error' })),
      ),
      new DataStep(
        'never',
        resolver(() => {
          later.push('ran');
          return 1;
        }),
      ),
    ]);
    expect(await halted.run({}, {})).toEqual({ status: 'error' });
    expect(later).toEqual([]);
  });

  it('goes on after a halt step whose condition does not hold', async () => {
    const steps = workflow([
      new HaltStep(
        'check',
        resolver(() => false),
        undefined,
      ),
      new DataStep(
        'next',
        resolver(({ state }) => state),
      ),
    ]);
    expect(await steps.run({}, {})).toEqual({ check: false });
  });

  it('checks the result against its declared fields', async () => {
    const bad = workflow(
      [
        new DataStep(
          'out',
          resolver(() => ({ message: 1 })),
        ),
      ],
      {
        result: [field('message', 'string')],
      },
    );
    await expect(bad.run({}, {})).rejects.toBeInstanceOf(WorkflowResultError);
  });

  describe('events', () => {
    it('emits the events of the workflow and of each step, in their log contexts', async () => {
      const events = new Events(store);
      await store.run({ sessionId: 's1' }, () =>
        workflow(
          [
            new DataStep(
              'a',
              resolver(() => 1),
            ),
            new HaltStep(
              'stop',
              resolver(() => true),
              resolver(() => 'done'),
            ),
          ],
          { events },
        ).run({}, {}),
      );
      expect(events.names()).toEqual([
        'workflow.started',
        'step.started',
        'step.completed',
        'step.started',
        'step.completed',
        'workflow.completed',
      ]);
      const [started, stepStarted, aCompleted, , stopCompleted, completed] = events.emitted;
      expect(started).toEqual({
        name: 'workflow.started',
        data: { params: {} },
        context: { sessionId: 's1', workflowId: 'greet' },
      });
      expect(stepStarted).toMatchObject({ data: { type: 'DataStep' }, context: { workflowId: 'greet', stepId: 'a' } });
      expect(aCompleted?.data).toMatchObject({ output: 1, duration: expect.any(Number) });
      expect(stopCompleted?.data).toMatchObject({ output: 'done', halted: true });
      expect(completed?.data).toMatchObject({ result: 'done' });
      expect(completed?.context).toEqual({ sessionId: 's1', workflowId: 'greet' });
    });

    it("gives a workflow that a step runs its own steps' ids, not the caller's", async () => {
      const events = new Events(store);
      const inner = new Workflow(
        'inner',
        undefined,
        undefined,
        undefined,
        [
          new DataStep(
            'b',
            resolver(() => 2),
          ),
        ],
        store,
        events,
      );
      await workflow([new WorkflowStep('call', undefined, inner, undefined)], { events }).run({}, {});
      expect(events.emitted.map(({ name, context }) => [name, context.workflowId, context.stepId])).toEqual([
        ['workflow.started', 'greet', undefined],
        ['step.started', 'greet', 'call'],
        ['workflow.started', 'inner', undefined],
        ['step.started', 'inner', 'b'],
        ['step.completed', 'inner', 'b'],
        ['workflow.completed', 'inner', undefined],
        ['step.completed', 'greet', 'call'],
        ['workflow.completed', 'greet', undefined],
      ]);
    });

    it('emits that a step failed, then that the workflow did, and rethrows the error', async () => {
      const events = new Events(store);
      const failing = workflow(
        [
          new DataStep(
            'boom',
            resolver(() => {
              throw new Error('broken');
            }),
          ),
        ],
        { events },
      );
      await expect(failing.run({}, {})).rejects.toThrow('broken');
      expect(events.names()).toEqual(['workflow.started', 'step.started', 'step.failed', 'workflow.failed']);
      expect(events.emitted[2]?.data).toMatchObject({ error: { message: 'broken' } });
      expect(events.emitted[3]?.data).toMatchObject({ step: 'boom', error: { message: 'broken' } });
    });

    it('emits that the workflow failed for a result that does not match, with its code', async () => {
      const events = new Events(store);
      const bad = workflow(
        [
          new DataStep(
            'out',
            resolver(() => ({})),
          ),
        ],
        { events, result: [field('message', 'string')] },
      );
      await expect(bad.run({}, {})).rejects.toBeInstanceOf(WorkflowResultError);
      const failed = events.emitted.at(-1);
      expect(failed?.name).toBe('workflow.failed');
      expect(failed?.data).toMatchObject({ error: { code: 'WORKFLOW_INVALID_RESULT' } });
      expect(failed?.data).not.toHaveProperty('step');
    });

    it('emits nothing for parameters that are not valid, since the workflow does not start', async () => {
      const events = new Events(store);
      const greet = workflow(
        [
          new DataStep(
            'out',
            resolver(() => 1),
          ),
        ],
        { events, params: [field('name', 'string')] },
      );
      await expect(greet.run({}, {})).rejects.toBeInstanceOf(WorkflowParamsError);
      expect(events.emitted).toEqual([]);
    });
  });

  describe('logLevel', () => {
    it("sets the app log's level in the log context, the innermost one winning", async () => {
      const levels: (LogLevel | undefined)[] = [];
      const seen = () => resolver(() => levels.push(store.get().logLevel));
      await workflow([new DataStep('inherits', seen()), new DataStep('own', seen(), 'trace')], {
        logLevel: 'debug',
      }).run({}, {});
      await workflow([new DataStep('none', seen())]).run({}, {});
      expect(levels).toEqual([LogLevel.DEBUG, LogLevel.TRACE, undefined]);
    });

    it('keeps an enclosing level for a step that sets none', async () => {
      const events = new Events(store);
      await store.run({ logLevel: LogLevel.WARN }, () =>
        workflow(
          [
            new DataStep(
              'a',
              resolver(() => 1),
            ),
          ],
          { events },
        ).run({}, {}),
      );
      expect(events.emitted.map(({ context }) => context.logLevel)).toEqual(Array(4).fill(LogLevel.WARN));
    });

    it('rejects a level that is not one', () => {
      expect(() => workflow([], { logLevel: 'loud' as LogLevelName })).toThrow("'loud' is not a log level");
      expect(
        () =>
          new DataStep(
            'a',
            resolver(() => 1),
            'loud' as LogLevelName,
          ),
      ).toThrow("'loud' is not a log level");
    });
  });
});

describe('LogStep', () => {
  it('emits its data when its condition holds, and leaves the state and the result alone', async () => {
    const events = new Events(store);
    const step = new LogStep(
      'note',
      undefined,
      resolver(({ state }) => (state as { a: number }).a > 0),
      resolver(({ state }) => ({ a: (state as { a: number }).a })),
      events,
    );
    const result = await workflow([
      new DataStep(
        'a',
        resolver(() => 1),
      ),
      step,
      new DataStep(
        'b',
        resolver(({ state }) => state),
      ),
    ]).run({}, {});
    expect(result).toEqual({ a: 1 });
    expect(events.emitted).toMatchObject([{ name: 'outcome.logged', data: { a: 1 }, context: { stepId: 'note' } }]);
  });

  it('emits nothing when its condition does not hold', async () => {
    const events = new Events(store);
    const step = new LogStep(
      'note',
      undefined,
      resolver(() => false),
      undefined,
      events,
    );
    await expect(step.run({ config: {}, params: {}, state: {} })).resolves.toEqual({ kind: 'none' });
    expect(events.emitted).toEqual([]);
  });

  it('emits without data or a condition', async () => {
    const events = new Events(store);
    await new LogStep('note', undefined, undefined, undefined, events).run({ config: {}, params: {}, state: {} });
    expect(events.emitted).toMatchObject([{ name: 'outcome.logged', data: undefined }]);
  });

  it('is the last step without becoming the result', async () => {
    const result = await workflow([
      new DataStep(
        'a',
        resolver(() => 'value'),
      ),
      new LogStep('note', undefined, undefined, undefined, new Events(store)),
    ]).run({}, {});
    expect(result).toBe('value');
  });
});
