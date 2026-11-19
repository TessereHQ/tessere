import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from '@jest/globals';
import type {
  ExpressionContext,
  IEventEmitter,
  IResolver,
  ExecutionScope,
  ExecutionValues,
  IExecutionContext,
  LogInput,
  LogLevelName,
  ScopeKey,
  Session,
} from '@tessere/core';
import { APP_LOG_LEVEL, LogLevel, PROGRESS, WorkflowParamsError } from '@tessere/core';
import type { Schema } from '@tessere/core';
import type { IStep, ParamsRule, WorkflowResultSpec } from '.';
import { DataStep, HaltStep, LogStep, Workflow, WorkflowResultError, WorkflowStep } from '.';

type Frame = { session?: Session; scope: ExecutionScope; values: ReadonlyMap<ScopeKey<unknown>, unknown> };

// An execution context as the framework's, on AsyncLocalStorage, whose
// executions the tests start with session ids of their own.
class Sessions implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<Frame>();

  session(): Session | undefined {
    return this.frame().session;
  }

  values(): ExecutionValues {
    return { config: {}, session: this.frame().session };
  }

  scope(): ExecutionScope {
    return this.frame().scope;
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.frame().values.get(key) as T | undefined;
  }

  within<T>(scope: ExecutionScope, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, scope: { ...frame.scope, ...scope } }, fn);
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, values: new Map(frame.values).set(key, value) }, fn);
  }

  start<T>(id: string, fn: () => T): T {
    return this.storage.run({ session: { id }, scope: {}, values: new Map() }, fn);
  }

  private frame(): Frame {
    return this.storage.getStore() ?? { scope: {}, values: new Map() };
  }
}

// What a subscriber reads of the session context, in one object.
type Context = {
  sessionId?: string | undefined;
  workflowId?: string;
  stepId?: string | undefined;
  logLevel?: LogLevel | undefined;
};

function contextOf(sessions: Sessions): Context {
  return { sessionId: sessions.session()?.id, ...sessions.scope(), logLevel: sessions.get(APP_LOG_LEVEL) };
}

type Emitted = { name: string; data: unknown; context: Context };

// Records what is emitted, with its data built and the session context of the
// moment, as a subscriber sees them.
class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  constructor(private readonly store: Sessions) {}

  emit(name: string, data?: LogInput): void {
    const built: unknown = typeof data === 'function' ? (data as () => unknown)() : data;
    this.emitted.push({ name, data: built, context: contextOf(this.store) });
  }

  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }
}

function resolver(read: (context: ExpressionContext) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

// A schema for an object with these properties, all of them required unless
// `optional` names them. A property's `default` goes on the property.
function object(properties: Record<string, Schema & { default?: unknown }>, optional: string[] = []): Schema {
  return {
    type: 'object',
    properties: Object.entries(properties).map(([name, { default: fallback, ...schema }]) => ({
      name,
      schema,
      ...(optional.includes(name) ? {} : { required: true }),
      ...(Object.hasOwn(properties[name] ?? {}, 'default') ? { default: fallback } : {}),
    })),
  };
}

const store = new Sessions();

function workflow(
  steps: IStep[] | undefined,
  options: {
    params?: Schema;
    rules?: ParamsRule[];
    result?: WorkflowResultSpec;
    events?: Events;
    logLevel?: LogLevelName;
  } = {},
): Workflow {
  const events = options.events ?? new Events(store);
  const params = options.params === undefined ? undefined : { schema: options.params, rules: options.rules };
  return new Workflow('greet', undefined, params, options.result, steps, store, events, options.logLevel);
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
      { params: object({ name: { type: 'string' } }) },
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
        params: object(
          {
            name: { type: 'string' },
            tone: { type: 'string', default: 'friendly' },
            note: { type: 'string' },
          },
          ['tone', 'note'],
        ),
      },
    );
    const given = { name: 'Ada' };
    expect(await echo.run(given, {})).toEqual({
      name: 'Ada',
      tone: 'friendly',
    });
    // The defaults are applied to a copy.
    expect(given).toEqual({ name: 'Ada' });
  });

  it('takes a parameter that is not an object, as its schema says', async () => {
    const echo = workflow(
      [
        new DataStep(
          'out',
          resolver(({ params }) => params),
        ),
      ],
      { params: { type: 'string' } },
    );
    expect(await echo.run('abc', {})).toBe('abc');
    await expect(echo.run(undefined, {})).rejects.toMatchObject({
      problems: [{ path: '', code: 'required', message: 'The parameters must be given' }],
    });
  });

  it('reports its start to a progress channel once its parameters are accepted', async () => {
    const started: unknown[] = [];
    const progress = {
      signal: new AbortController().signal,
      started: (id: string) => {
        started.push({ id, scope: store.scope() });
        return { id, run: started.length };
      },
      text: () => undefined,
      partial: () => undefined,
      retry: () => undefined,
      accepts: () => false,
      event: () => undefined,
    };
    const greet = workflow(
      [
        new DataStep(
          'out',
          resolver(() => 1),
        ),
      ],
      { params: object({ name: { type: 'string' } }) },
    );
    await expect(store.withValue(PROGRESS, progress, () => greet.run({}, {}))).rejects.toThrow(WorkflowParamsError);
    expect(started).toEqual([]);
    await store.withValue(PROGRESS, progress, () => greet.run({ name: 'Ada' }, {}));
    expect(started).toEqual([{ id: 'greet', scope: { workflowId: 'greet', stepId: undefined } }]);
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
        params: object(
          { name: { type: 'string' }, age: { type: 'integer' }, email: { type: 'string', format: 'email' } },
          ['age', 'email'],
        ),
      },
    );
    const run = greet.run({ age: 1.5, email: 'nope', extra: true, address: { city: 1 } }, {});
    await expect(run).rejects.toBeInstanceOf(WorkflowParamsError);
    const problems = await run.catch((error: unknown) => (error as WorkflowParamsError).problems);
    // In the order of the properties, then the keys the schema doesn't declare.
    expect(problems).toEqual([
      { path: 'name', code: 'required', message: 'name is required' },
      { path: 'age', code: 'type', message: 'age must be an integer' },
      { path: 'email', code: 'format', message: 'email must be an email address' },
      { path: 'extra', code: 'unknown', message: 'extra is not a property. Available: name, age, email' },
      { path: 'address', code: 'unknown', message: 'address is not a property. Available: name, age, email' },
    ]);
  });

  it('names a nested value by its path', async () => {
    const greet = workflow(undefined, {
      params: object({ address: object({ city: { type: 'string' } }) }),
    });
    await expect(greet.run({ address: { city: 1 } }, {})).rejects.toMatchObject({
      problems: [{ path: 'address.city', code: 'type', message: 'address.city must be a string' }],
    });
    await expect(greet.run({ address: {} }, {})).rejects.toMatchObject({
      problems: [{ path: 'address.city', code: 'required', message: 'address.city is required' }],
    });
  });

  it('rejects parameters that are not an object when its schema wants one', async () => {
    await expect(workflow(undefined, { params: object({}) }).run('x', {})).rejects.toThrow(
      "The parameters of workflow 'greet' are not valid: The parameters must be an object",
    );
  });

  it('takes no parameters, or an empty object, without Params', async () => {
    const none = workflow([
      new DataStep(
        'out',
        resolver(({ params }) => params),
      ),
    ]);
    expect(await none.run(undefined, {})).toEqual({});
    expect(await none.run({}, {})).toEqual({});
    expect(await none.run(null, {})).toEqual({});
    const takesNone = { problems: [{ message: 'The workflow takes no parameters' }] };
    await expect(none.run({ a: 1 }, {})).rejects.toMatchObject(takesNone);
    await expect(none.run('x', {})).rejects.toMatchObject(takesNone);
  });

  describe('rules', () => {
    const rule = (id: string, holds: (params: Record<string, number>) => unknown): ParamsRule => ({
      id,
      path: 'quantity',
      condition: resolver(({ params }) => holds(params as Record<string, number>)),
      error: { message: `${id} does not hold` },
    });
    const quantity = object({ quantity: { type: 'integer' } });

    it('runs with parameters that meet every rule', async () => {
      const echo = workflow(
        [
          new DataStep(
            'out',
            resolver(({ params }) => params),
          ),
        ],
        { params: quantity, rules: [rule('boxes', ({ quantity: n = 0 }) => n % 24 === 0)] },
      );
      expect(await echo.run({ quantity: 48 }, {})).toEqual({ quantity: 48 });
    });

    it('rejects parameters with each rule that does not hold, its path, and its error as the script writes it', async () => {
      const greet = workflow(undefined, {
        params: quantity,
        rules: [
          rule('boxes', ({ quantity: n = 0 }) => n % 24 === 0),
          rule('small', ({ quantity: n = 0 }) => n < 10),
          rule('positive', ({ quantity: n = 0 }) => n > 0),
        ],
      });
      const run = greet.run({ quantity: 30 }, {});
      await expect(run).rejects.toBeInstanceOf(WorkflowParamsError);
      await expect(run).rejects.toMatchObject({
        problems: [
          { rule: 'boxes', path: 'quantity', error: { message: 'boxes does not hold' } },
          { rule: 'small', path: 'quantity', error: { message: 'small does not hold' } },
        ],
      });
      await expect(run).rejects.toThrow(
        "The parameters of workflow 'greet' are not valid: boxes does not hold; small does not hold",
      );
    });

    it('runs a rule only when the parameters its when names are given, and not null', async () => {
      const account: Schema = {
        type: 'object',
        properties: [
          {
            name: 'account',
            schema: {
              type: 'object',
              nullable: true,
              properties: [
                { name: 'country', schema: { type: 'string' } },
                { name: 'number', schema: { type: 'string', nullable: true } },
              ],
            },
          },
        ],
      };
      const ran: unknown[] = [];
      const check = workflow(undefined, {
        params: account,
        rules: [
          {
            id: 'australian-number',
            when: ['account.country', 'account.number'],
            condition: resolver(({ params }) => {
              ran.push(params);
              return false;
            }),
            error: { code: 'INVALID' },
          },
        ],
      });
      for (const params of [
        {},
        { account: null },
        { account: { country: 'AU' } },
        { account: { country: 'AU', number: null } },
      ]) {
        expect(await check.run(params, {})).toBeNull();
      }
      expect(ran).toEqual([]);
      await expect(check.run({ account: { country: 'AU', number: '12' } }, {})).rejects.toMatchObject({
        problems: [{ rule: 'australian-number', error: { code: 'INVALID' } }],
      });
      // An error without a message is shown as JSON.
      await expect(check.run({ account: { country: 'AU', number: '12' } }, {})).rejects.toThrow(
        '{"rule":"australian-number","error":{"code":"INVALID"}}',
      );
    });

    it('refuses a rule whose when or path names no parameter', () => {
      const named = (when: string[] | undefined, path?: string) =>
        workflow(undefined, {
          params: quantity,
          rules: [{ id: 'r', when, path, condition: resolver(() => true), error: {} }],
        });
      expect(() => named(['quantity'], 'quantity')).not.toThrow();
      expect(() => named(['qty'])).toThrow("The rule 'r' of workflow 'greet' names 'qty', which is not a parameter");
      expect(() => named(undefined, 'quantity.x')).toThrow("names 'quantity.x', which is not a parameter");
      expect(() => named(['a..b'])).toThrow("names 'a..b', which is not a parameter");
    });

    it('reads config and params, with defaults applied, and only once the schema holds', async () => {
      const seen: unknown[] = [];
      const greet = workflow(undefined, {
        params: object({ quantity: { type: 'integer', default: 24 } }, ['quantity']),
        rules: [
          {
            id: 'seen',
            condition: resolver((context) => {
              seen.push(context);
              return true;
            }),
            error: { code: 'never' },
          },
        ],
      });
      await greet.run({}, { limit: 1 });
      expect(seen).toEqual([{ config: { limit: 1 }, params: { quantity: 24 } }]);
      await expect(greet.run({ quantity: 'x' }, {})).rejects.toMatchObject({ problems: [{ code: 'type' }] });
      expect(seen).toHaveLength(1);
    });

    it('fails, rather than rejects, when a condition cannot be evaluated', async () => {
      const broken = workflow(undefined, {
        params: quantity,
        rules: [
          {
            id: 'broken',
            condition: resolver(() => {
              throw new Error('no such value');
            }),
            error: {},
          },
        ],
      });
      const run = broken.run({ quantity: 1 }, {});
      await expect(run).rejects.not.toBeInstanceOf(WorkflowParamsError);
      await expect(run).rejects.toThrow("The rule 'broken' of workflow 'greet' cannot be evaluated: no such value");
    });
  });

  it('leaves values its schemas mark sensitive out of its events', async () => {
    const events = new Events(store);
    const login = workflow(
      [
        new DataStep(
          'out',
          resolver(() => ({ user: 'ada', session: 'secret-session' })),
        ),
      ],
      {
        events,
        params: object({ user: { type: 'string' }, password: { type: 'string', sensitive: true } }),
        result: {
          schema: object({ user: { type: 'string' }, session: { type: 'string', sensitive: true } }),
        },
      },
    );
    await login.run({ user: 'ada', password: 'hunter2' }, {});
    const data = events.emitted.filter(({ name }) => name.startsWith('workflow.')).map((event) => event.data);
    expect(data[0]).toEqual({ params: { user: 'ada' } });
    expect(data[1]).toMatchObject({ result: { user: 'ada' } });
    expect(JSON.stringify(data)).not.toContain('secret');
  });

  it('checks the formats of the distribution that its schemas name', async () => {
    const formats = {
      sku: {
        type: 'string' as const,
        pattern: '[A-Z]{3}-\\d{4}',
        test: (value: unknown) => /^[A-Z]{3}-\d{4}$/.test(String(value)),
      },
    };
    const order = new Workflow(
      'order',
      undefined,
      { schema: object({ sku: { type: 'string', format: 'sku' } }) },
      undefined,
      undefined,
      store,
      new Events(store),
      undefined,
      formats,
    );
    expect(order.getSignature().formats).toBe(formats);
    expect(await order.run({ sku: 'ABC-1234' }, {})).toBeNull();
    await expect(order.run({ sku: 'abc' }, {})).rejects.toMatchObject({
      problems: [{ path: 'sku', code: 'format', message: "sku must be in the format 'sku'" }],
    });
    expect(
      () =>
        new Workflow(
          'order',
          undefined,
          { schema: object({ sku: { type: 'string', format: 'sku' } }) },
          undefined,
          undefined,
          store,
          new Events(store),
        ),
    ).toThrow("'sku' is not a format");
  });

  it('refuses a schema that is not valid when it is built', () => {
    const nonsense = { type: 'nonsense' } as unknown as Schema;
    expect(() => workflow(undefined, { params: nonsense })).toThrow(
      "The Params schema of workflow 'greet' is not valid: 'nonsense' is not a type",
    );
    expect(() => workflow(undefined, { result: { schema: nonsense } })).toThrow(
      "The Result schema of workflow 'greet' is not valid",
    );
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

  it('checks the result against its schema', async () => {
    const bad = workflow(
      [
        new DataStep(
          'out',
          resolver(() => ({ message: 1 })),
        ),
      ],
      {
        result: { schema: object({ message: { type: 'string' } }) },
      },
    );
    await expect(bad.run({}, {})).rejects.toBeInstanceOf(WorkflowResultError);
    await expect(bad.run({}, {})).rejects.toMatchObject({
      problems: [{ path: 'message', code: 'type', message: 'message must be a string' }],
    });
  });

  it('gives the result its resolver produces, from config, params and state, and nothing else', async () => {
    const seen: unknown[] = [];
    const greet = workflow(
      [
        new DataStep(
          'greeting',
          resolver(() => 'Hello'),
        ),
      ],
      {
        params: object({ name: { type: 'string' } }),
        result: {
          schema: object({ message: { type: 'string' }, tone: { type: 'string', default: 'plain' } }, ['tone']),
          resolver: resolver((context) => {
            seen.push(structuredClone(context));
            const { params, state } = context as { params: { name: string }; state: { greeting: string } };
            return { message: `${state.greeting}, ${params.name}!` };
          }),
        },
      },
    );
    expect(await greet.run({ name: 'Ada' }, { c: 1 })).toEqual({ message: 'Hello, Ada!', tone: 'plain' });
    expect(seen).toEqual([{ config: { c: 1 }, params: { name: 'Ada' }, state: { greeting: 'Hello' } }]);
  });

  it('goes straight to its resolver without steps, and gives null without either', async () => {
    const check = workflow(undefined, {
      params: { type: 'string' },
      result: { schema: { type: 'boolean' }, resolver: resolver(({ params }) => params === 'ok') },
    });
    expect(await check.run('ok', {})).toBe(true);
    expect(await check.run('no', {})).toBe(false);
    expect(await workflow(undefined).run(undefined, {})).toBeNull();
  });

  it('ends with the result of a halt step without the resolver, but checks it', async () => {
    const steps = (status: unknown): IStep[] => [
      new HaltStep(
        'check',
        resolver(() => true),
        resolver(() => ({ status })),
      ),
    ];
    const result: WorkflowResultSpec = {
      schema: object({ status: { type: 'string' } }),
      resolver: resolver(() => ({ status: 'resolved' })),
    };
    expect(await workflow(steps('error'), { result }).run({}, {})).toEqual({ status: 'error' });
    await expect(workflow(steps(1), { result }).run({}, {})).rejects.toBeInstanceOf(WorkflowResultError);
  });

  describe('events', () => {
    it('emits the events of the workflow and of each step, in their scopes', async () => {
      const events = new Events(store);
      await store.start('s1', () =>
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
        { events, result: { schema: object({ message: { type: 'string' } }) } },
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
        { events, params: object({ name: { type: 'string' } }) },
      );
      await expect(greet.run({}, {})).rejects.toBeInstanceOf(WorkflowParamsError);
      expect(events.emitted).toEqual([]);
    });
  });

  describe('logLevel', () => {
    it("sets the app log's level for the code it runs, the innermost one winning", async () => {
      const levels: (LogLevel | undefined)[] = [];
      const seen = () => resolver(() => levels.push(store.get(APP_LOG_LEVEL)));
      await workflow([new DataStep('inherits', seen()), new DataStep('own', seen(), 'trace')], {
        logLevel: 'debug',
      }).run({}, {});
      await workflow([new DataStep('none', seen())]).run({}, {});
      expect(levels).toEqual([LogLevel.DEBUG, LogLevel.TRACE, undefined]);
    });

    it('keeps an enclosing level for a step that sets none', async () => {
      const events = new Events(store);
      await store.withValue(APP_LOG_LEVEL, LogLevel.WARN, () =>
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
