import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, jest } from '@jest/globals';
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
import type { IStep, IStepRunner, ParamsRule, StepContext, StepOutcome, WorkflowResultSpec } from '.';
import {
  BundleStep,
  DataStep,
  DelayStep,
  DelayStepError,
  HaltStep,
  LogStep,
  MAX_DELAY,
  StateDuplicateError,
  Workflow,
  WorkflowResultError,
  WorkflowStep,
  WorkflowStepParamsError,
} from '.';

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

describe('DelayStep', () => {
  const context = { config: {}, params: {}, state: {} };

  it('waits its duration before the next step runs, and stores the duration', async () => {
    jest.useFakeTimers();
    try {
      const ran: string[] = [];
      const run = workflow([
        new DelayStep(
          'pause',
          undefined,
          resolver(() => 500),
        ),
        new DataStep(
          'after',
          resolver(({ state }) => {
            ran.push('after');
            return state;
          }),
        ),
      ]).run({}, {});
      await jest.advanceTimersByTimeAsync(499);
      expect(ran).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      await expect(run).resolves.toEqual({ pause: 500 });
      expect(ran).toEqual(['after']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives the duration as the result when it is the last step', async () => {
    const result = await workflow([
      new DelayStep(
        'pause',
        undefined,
        resolver(({ config }) => (config as { pause: number }).pause),
      ),
    ]).run({}, { pause: 0 });
    expect(result).toBe(0);
  });

  it.each([[-1], [1.5], ['500'], [Number.NaN], [Number.POSITIVE_INFINITY], [MAX_DELAY + 1], [null], [undefined]])(
    'fails for a duration of %p',
    async (duration) => {
      const step = new DelayStep(
        'pause',
        undefined,
        resolver(() => duration),
      );
      const failure = step.run(context);
      await expect(failure).rejects.toBeInstanceOf(DelayStepError);
      await expect(failure).rejects.toMatchObject({ code: 'WORKFLOW_INVALID_DELAY', duration });
    },
  );

  it('names the step and the duration in its error', async () => {
    const step = new DelayStep(
      'pause',
      undefined,
      resolver(() => 'soon'),
    );
    await expect(step.run(context)).rejects.toThrow(
      `The duration of step 'pause' must be a whole number of milliseconds from 0 to ${MAX_DELAY}, not 'soon'`,
    );
  });

  it('has the type and description it is given', () => {
    const step = new DelayStep(
      'pause',
      'Give the ledger time',
      resolver(() => 1),
      'debug',
    );
    expect([step.getType(), step.getDescription(), step.getLogLevel()]).toEqual([
      'DelayStep',
      'Give the ledger time',
      LogLevel.DEBUG,
    ]);
  });
});

describe('WorkflowStep', () => {
  // A workflow that takes a required string, `name`, and greets it.
  function inner(events = new Events(store)): Workflow {
    return new Workflow(
      'inner',
      undefined,
      { schema: object({ name: { type: 'string' } }) },
      undefined,
      [
        new DataStep(
          'greeting',
          resolver(({ params }) => `Hello, ${(params as { name: string }).name}!`),
        ),
      ],
      store,
      events,
    );
  }

  it('runs the other workflow with the parameters it maps, and stores its result', async () => {
    const result = await workflow([
      new WorkflowStep(
        'call',
        undefined,
        inner(),
        resolver(({ config }) => ({ name: (config as { who: string }).who })),
      ),
      new DataStep(
        'after',
        resolver(({ state }) => state),
      ),
    ]).run({}, { who: 'Ada' });
    expect(result).toEqual({ call: 'Hello, Ada!' });
  });

  it('fails with an error of its own, not a WorkflowParamsError, when the other workflow rejects its parameters', async () => {
    const events = new Events(store);
    const failure = workflow(
      [
        new WorkflowStep(
          'call',
          undefined,
          inner(events),
          resolver(() => ({ name: 42 })),
        ),
      ],
      { events },
    ).run({}, {});
    await expect(failure).rejects.toBeInstanceOf(WorkflowStepParamsError);
    await expect(failure).rejects.not.toBeInstanceOf(WorkflowParamsError);
    const error = (await failure.catch((thrown: unknown) => thrown)) as WorkflowStepParamsError;
    expect(error).toMatchObject({ code: 'WORKFLOW_STEP_INVALID_PARAMS', stepId: 'call', workflowId: 'inner' });
    expect(error.cause).toBeInstanceOf(WorkflowParamsError);
    expect(error.problems).toEqual((error.cause as WorkflowParamsError).problems);
    expect(error.problems).not.toHaveLength(0);
    expect(error.message).toMatch(/^The step 'call' gave workflow 'inner' parameters it rejects: /);
    // The other workflow did not start, and the caller reports the step.
    expect(events.emitted.map(({ name }) => name)).toEqual([
      'workflow.started',
      'step.started',
      'step.failed',
      'workflow.failed',
    ]);
    expect(events.emitted[3]?.data).toMatchObject({
      step: 'call',
      error: { code: 'WORKFLOW_STEP_INVALID_PARAMS' },
    });
  });

  it('passes on any other error of the other workflow as it is', async () => {
    const failing = new Error('down');
    const other = new Workflow(
      'other',
      undefined,
      undefined,
      undefined,
      [new DataStep('boom', { resolve: () => Promise.reject(failing) })],
      store,
      new Events(store),
    );
    await expect(workflow([new WorkflowStep('call', undefined, other, undefined)]).run({}, {})).rejects.toBe(failing);
  });
});

describe('StepRunner', () => {
  // A step that holds steps, as a bundle will: it runs them in order with the
  // state it was given, and produces their values.
  class Group implements IStep {
    constructor(
      private readonly id: string,
      private readonly steps: IStep[],
    ) {}

    getId(): string {
      return this.id;
    }

    getType(): string {
      return 'Group';
    }

    async run(context: StepContext, runner: IStepRunner): Promise<StepOutcome> {
      const outcome = await runner.runSteps(this.steps, context);
      return outcome.kind === 'halt' ? outcome : { kind: 'value', value: outcome.values };
    }
  }

  const value = (id: string, read: (state: Record<string, unknown>) => unknown) =>
    new DataStep(
      id,
      resolver(({ state }) => read(state as Record<string, unknown>)),
    );

  it('runs the steps a step holds in their own scopes, between their events', async () => {
    const events = new Events(store);
    const result = await workflow(
      [
        value('a', () => 1),
        new Group('group', [value('b', (state) => ({ ...state })), value('c', (state) => ({ ...state }))]),
      ],
      { events },
    ).run({}, {});
    // The steps inside read the state they were given, and the ones before them.
    expect(result).toEqual({ b: { a: 1 }, c: { a: 1, b: { a: 1 } } });
    expect(events.emitted.map(({ name, context }) => [name, context.stepId])).toEqual([
      ['workflow.started', undefined],
      ['step.started', 'a'],
      ['step.completed', 'a'],
      ['step.started', 'group'],
      ['step.started', 'b'],
      ['step.completed', 'b'],
      ['step.started', 'c'],
      ['step.completed', 'c'],
      ['step.completed', 'group'],
      ['workflow.completed', undefined],
    ]);
  });

  it('reports the innermost step that failed, and each step around it', async () => {
    const events = new Events(store);
    const failing = new Error('down');
    const run = workflow(
      [new Group('outer', [new Group('inner', [new DataStep('boom', { resolve: () => Promise.reject(failing) })])])],
      { events },
    ).run({}, {});
    await expect(run).rejects.toBe(failing);
    expect(
      events.emitted
        .filter(({ name }) => name.endsWith('.failed'))
        .map(({ name, context, data }) => [name, context.stepId, data]),
    ).toEqual([
      ['step.failed', 'boom', { error: { message: 'down' }, duration: expect.any(Number) }],
      ['step.failed', 'inner', { error: { message: 'down' }, duration: expect.any(Number) }],
      ['step.failed', 'outer', { error: { message: 'down' }, duration: expect.any(Number) }],
      ['workflow.failed', undefined, { step: 'boom', error: { message: 'down' }, duration: expect.any(Number) }],
    ]);
  });

  it('ends the workflow when a step inside another halts', async () => {
    const after = jest.fn(() => 'after');
    const result = await workflow([
      new Group('group', [
        new HaltStep(
          'stop',
          resolver(() => true),
          resolver(() => 'halted'),
        ),
        value('skipped', after),
      ]),
      value('later', after),
    ]).run({}, {});
    expect(result).toBe('halted');
    expect(after).not.toHaveBeenCalled();
  });

  it('refuses a step whose id is already in the state it was given', async () => {
    await expect(
      workflow([value('a', () => 1), new Group('group', [value('a', () => 2)])]).run({}, {}),
    ).rejects.toBeInstanceOf(StateDuplicateError);
  });
});

describe('BundleStep', () => {
  // A promise to resolve or reject by hand, to show which steps run at once.
  function deferred<T = unknown>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  }

  // Lets every pending callback run.
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  const value = (id: string, read: (state: Record<string, unknown>) => unknown) =>
    new DataStep(
      id,
      resolver(({ state }) => read(state as Record<string, unknown>)),
    );

  const both = resolver(({ state }) => state);

  it('runs its steps one after another, and stores what its resolver builds from theirs', async () => {
    const events = new Events(store);
    const result = await workflow(
      [
        value('before', () => 1),
        new BundleStep(
          'bundle',
          undefined,
          [value('a', (state) => ({ ...state })), value('b', (state) => ({ ...state }))],
          false,
          resolver(({ state }) => {
            const { a, b, before } = state as { a: object; b: object; before: number };
            return { a, b, before };
          }),
        ),
        // After the bundle, only its value is in the state.
        value('after', (state) => Object.keys(state)),
      ],
      { events },
    ).run({}, {});
    expect(result).toEqual(['before', 'bundle']);
    const bundle = events.emitted.find(({ name, context }) => name === 'step.completed' && context.stepId === 'bundle');
    expect(bundle?.data).toMatchObject({
      output: { before: 1, a: { before: 1 }, b: { before: 1, a: { before: 1 } } },
    });
  });

  it('runs its steps one after another unless it is concurrent', () => {
    const step = new BundleStep('bundle', undefined, [], undefined, both);
    expect(step.isConcurrent()).toBe(false);
    expect([step.getType(), step.getSteps()]).toEqual(['BundleStep', []]);
  });

  it('runs its steps at once when concurrent, each with the state before the bundle', async () => {
    const started: string[] = [];
    const a = deferred();
    const b = deferred();
    const waiting = (id: string, gate: { promise: Promise<unknown> }) =>
      new DataStep(id, {
        resolve: async ({ state }) => {
          started.push(id);
          return { gate: await gate.promise, saw: Object.keys(state as object) };
        },
      });
    const run = workflow([
      value('before', () => 0),
      new BundleStep('bundle', undefined, [waiting('a', a), waiting('b', b)], true, both),
    ]).run({}, {});
    await settle();
    // Both started, though neither has finished.
    expect(started).toEqual(['a', 'b']);
    b.resolve('b');
    a.resolve('a');
    await expect(run).resolves.toEqual({
      before: 0,
      a: { gate: 'a', saw: ['before'] },
      b: { gate: 'b', saw: ['before'] },
    });
  });

  it('gives its resolver nothing of a step that produces nothing', async () => {
    const result = await workflow([
      new BundleStep(
        'bundle',
        undefined,
        [value('a', () => 1), new LogStep('note', undefined, undefined, undefined, new Events(store))],
        true,
        both,
      ),
    ]).run({}, {});
    expect(result).toEqual({ a: 1 });
  });

  it('fails when one of its steps does, and runs no step after it', async () => {
    const events = new Events(store);
    const failing = new Error('down');
    const after = jest.fn(() => 'after');
    const run = workflow(
      [
        new BundleStep(
          'bundle',
          undefined,
          [new DataStep('boom', { resolve: () => Promise.reject(failing) }), value('skipped', after)],
          false,
          both,
        ),
      ],
      { events },
    ).run({}, {});
    await expect(run).rejects.toBe(failing);
    expect(after).not.toHaveBeenCalled();
    expect(events.emitted.at(-1)).toMatchObject({ name: 'workflow.failed', data: { step: 'boom' } });
  });

  it('fails at once when one of its concurrent steps does, without waiting for the others', async () => {
    const slow = deferred();
    const failing = new Error('down');
    const result = jest.fn(() => 'result');
    const run = workflow([
      new BundleStep(
        'bundle',
        undefined,
        [
          new DataStep('slow', { resolve: () => slow.promise }),
          new DataStep('boom', { resolve: () => Promise.reject(failing) }),
        ],
        true,
        { resolve: () => Promise.resolve(result()) },
      ),
    ]).run({}, {});
    await expect(run).rejects.toBe(failing);
    slow.resolve('late');
    await settle();
    expect(result).not.toHaveBeenCalled();
  });

  it('ends the workflow when one of its steps halts, without its resolver', async () => {
    const built = jest.fn(() => 'built');
    const after = jest.fn(() => 'after');
    const result = await workflow([
      new BundleStep(
        'bundle',
        undefined,
        [
          new HaltStep(
            'stop',
            resolver(() => true),
            resolver(() => 'halted'),
          ),
          value('skipped', after),
        ],
        false,
        { resolve: () => Promise.resolve(built()) },
      ),
      value('later', after),
    ]).run({}, {});
    expect(result).toBe('halted');
    expect(built).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  it('ends the workflow with the first of its concurrent steps that halts, in their order', async () => {
    const first = deferred();
    const halting = (id: string, handler: () => Promise<unknown>) =>
      new HaltStep(
        id,
        resolver(() => true),
        { resolve: handler },
      );
    const run = workflow([
      new BundleStep(
        'bundle',
        undefined,
        [halting('first', () => first.promise), halting('second', () => Promise.resolve('second'))],
        true,
        both,
      ),
    ]).run({}, {});
    await settle();
    first.resolve('first');
    await expect(run).resolves.toBe('first');
  });

  it('holds bundles, whose steps read those before them at every level', async () => {
    const result = await workflow([
      value('a', () => 1),
      new BundleStep(
        'outer',
        undefined,
        [
          value('b', () => 2),
          new BundleStep(
            'inner',
            undefined,
            [value('c', (state) => Object.keys(state))],
            true,
            resolver(({ state }) => (state as { c: string[] }).c),
          ),
        ],
        false,
        resolver(({ state }) => state),
      ),
    ]).run({}, {});
    expect(result).toEqual({ a: 1, b: 2, inner: ['a', 'b'] });
  });

  it('refuses a step of a concurrent bundle whose id is already in the state', async () => {
    await expect(
      workflow([value('a', () => 1), new BundleStep('bundle', undefined, [value('a', () => 2)], true, both)]).run(
        {},
        {},
      ),
    ).rejects.toBeInstanceOf(StateDuplicateError);
  });
});
