import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, jest } from '@jest/globals';
import type {
  ExpressionContext,
  IConnector,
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
import {
  APP_LOG_LEVEL,
  LogLevel,
  PROGRESS,
  RecordingDebugger,
  RecordingTelemetry,
  SENSITIVE_MASK,
  TOOL_CALL,
  WorkflowParamsError,
} from '@tessere/core';
import type { RecordedSpan, Schema } from '@tessere/core';
import { calledMask } from '@tessere/schema';
import type {
  ForEachStepOptions,
  IStep,
  IStepRunner,
  ParamsRule,
  StepContext,
  StepOutcome,
  WorkflowOptions,
  WorkflowResultSpec,
} from '.';
import {
  AssertStep,
  AssertStepError,
  BundleStep,
  ForEachStep,
  ForEachStepError,
  ConnectorStep,
  DataStep,
  DelayStep,
  DelayStepError,
  HaltStep,
  LogStep,
  LogStepError,
  MAX_DELAY,
  StateDuplicateError,
  StepConditionError,
  StepResultError,
  SwitchCase,
  SwitchStep,
  Workflow,
  WorkflowResultError,
  WorkflowStep,
  WorkflowStepParamsError,
} from '.';

type Frame = { session?: Session; scope: ExecutionScope; values: ReadonlyMap<ScopeKey<unknown>, unknown> };

// An execution context as the runtime's, on AsyncLocalStorage, whose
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

  trace(): undefined {
    return undefined;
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
  index?: number | undefined;
  logLevel?: LogLevel | undefined;
};

function contextOf(sessions: Sessions): Context {
  return { sessionId: sessions.session()?.id, ...sessions.scope(), logLevel: sessions.get(APP_LOG_LEVEL) };
}

type Emitted = { name: string; data: unknown; message?: string; context: Context };

// Records what is emitted, with its data built, the message it was emitted
// with, if any, and the session context of the moment, as a subscriber sees
// them.
class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  constructor(private readonly store: Sessions) {}

  emit(name: string, data?: LogInput, message?: string): void {
    const built: unknown = typeof data === 'function' ? (data as () => unknown)() : data;
    this.emitted.push({
      name,
      data: built,
      ...(message === undefined ? {} : { message }),
      context: contextOf(this.store),
    });
  }

  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }
}

function resolver(read: (context: ExpressionContext) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

// The message of a log step whose message doesn't matter to a test.
const noted = resolver(() => 'Noted');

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
  return new Workflow('greet', store, events, { params, result: options.result, steps, logLevel: options.logLevel });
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
    const order = new Workflow('order', store, new Events(store), {
      params: { schema: object({ sku: { type: 'string', format: 'sku' } }) },
      formats,
    });
    expect(order.getSignature().formats).toBe(formats);
    expect(await order.run({ sku: 'ABC-1234' }, {})).toBeNull();
    await expect(order.run({ sku: 'abc' }, {})).rejects.toMatchObject({
      problems: [{ path: 'sku', code: 'format', message: "sku must be in the format 'sku'" }],
    });
    expect(
      () =>
        new Workflow('order', store, new Events(store), {
          params: { schema: object({ sku: { type: 'string', format: 'sku' } }) },
        }),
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
      new HaltStep('check', { resolver: resolver(() => ({ status: 'error' })), condition: resolver(() => true) }),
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
      new HaltStep('check', { condition: resolver(() => false) }),
      new DataStep(
        'next',
        resolver(({ state }) => state),
      ),
    ]);
    expect(await steps.run({}, {})).toEqual({ check: null });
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
      new HaltStep('check', { resolver: resolver(() => ({ status })), condition: resolver(() => true) }),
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
            new HaltStep('stop', { resolver: resolver(() => 'done'), condition: resolver(() => true) }),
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
      const inner = new Workflow('inner', store, events, {
        steps: [
          new DataStep(
            'b',
            resolver(() => 2),
          ),
        ],
      });
      await workflow([new WorkflowStep('call', inner)], { events }).run({}, {});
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
      await workflow([new DataStep('inherits', seen()), new DataStep('own', seen(), { logLevel: 'trace' })], {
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
            { logLevel: 'loud' as LogLevelName },
          ),
      ).toThrow("'loud' is not a log level");
    });
  });
});

describe('condition', () => {
  const when = (holds: unknown) => resolver(() => holds);
  const value = (id: string, read: (state: Record<string, unknown>) => unknown, condition?: IResolver) =>
    new DataStep(
      id,
      resolver(({ state }) => read(state as Record<string, unknown>)),
      { condition },
    );

  it('runs a step whose condition gives true, and skips one whose condition gives false', async () => {
    const ran = jest.fn(() => 'ran');
    const result = await workflow([
      value('yes', ran, when(true)),
      value('no', ran, when(false)),
      value('after', (state) => ({ ...state })),
    ]).run({}, {});
    // The skipped step's value is null.
    expect(result).toEqual({ yes: 'ran', no: null });
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('evaluates the condition with config, params and the state so far', async () => {
    const seen: unknown[] = [];
    await workflow(
      [
        value('a', () => 1),
        value('b', () => 2, {
          resolve: (context) => {
            seen.push(structuredClone(context));
            return Promise.resolve(true);
          },
        }),
      ],
      { params: { type: 'string' } },
    ).run('p', { c: 1 });
    expect(seen).toEqual([{ config: { c: 1 }, params: 'p', state: { a: 1 } }]);
  });

  it('does not make a skipped step the result', async () => {
    const result = await workflow([value('a', () => 'value'), value('b', () => 'other', when(false))]).run({}, {});
    expect(result).toBe('value');
  });

  it('emits only step.skipped for a skipped step, with its type, in its scope', async () => {
    const events = new Events(store);
    await workflow([value('a', () => 1, when(false))], { events }).run({}, {});
    expect(events.names()).toEqual(['workflow.started', 'step.skipped', 'workflow.completed']);
    expect(events.emitted[1]).toMatchObject({ data: { type: 'DataStep' }, context: { stepId: 'a' } });
  });

  it.each([[1], ['true'], [[]], [{}], [null], [undefined]])(
    'fails the step for a condition that gives %p',
    async (given) => {
      const events = new Events(store);
      const ran = jest.fn(() => 'ran');
      const run = workflow([value('a', ran, when(given))], { events }).run({}, {});
      await expect(run).rejects.toBeInstanceOf(StepConditionError);
      await expect(run).rejects.toMatchObject({ code: 'WORKFLOW_INVALID_CONDITION', stepId: 'a', value: given });
      expect(ran).not.toHaveBeenCalled();
      expect(events.names()).toEqual(['workflow.started', 'step.failed', 'workflow.failed']);
      expect(events.emitted.at(-1)).toMatchObject({
        data: { step: 'a', error: { code: 'WORKFLOW_INVALID_CONDITION' } },
      });
    },
  );

  it('names the step in its error, and the kind of value it gave, never the value', async () => {
    const message = (given: unknown) =>
      workflow([value('a', () => 1, when(given))])
        .run({}, {})
        .catch((error: unknown) => (error as Error).message);
    await expect(message('hunter2')).resolves.toBe("The condition of step 'a' must give true or false, not text");
    await expect(message('')).resolves.toMatch(/not empty text$/);
    await expect(message(4111)).resolves.toMatch(/not a number$/);
    await expect(message([1])).resolves.toMatch(/not an array$/);
    await expect(message({ a: 1 })).resolves.toMatch(/not an object$/);
    await expect(message(null)).resolves.toMatch(/not null$/);
  });

  it('fails the step for a condition that cannot be evaluated', async () => {
    const failing = new Error('no such field');
    const run = workflow([value('a', () => 1, { resolve: () => Promise.reject(failing) })]).run({}, {});
    await expect(run).rejects.toBe(failing);
  });

  it('halts a halt step without a condition every time', async () => {
    const result = await workflow([new HaltStep('stop', { resolver: when('halted') }), value('never', () => 1)]).run(
      {},
      {},
    );
    expect(result).toBe('halted');
  });

  it('runs neither the steps nor the resolver of a skipped bundle, whose value is null', async () => {
    const ran = jest.fn(() => 'ran');
    const result = await workflow([
      new BundleStep(
        'bundle',
        [value('a', ran)],
        { resolve: () => Promise.resolve(ran()) },
        { concurrent: false, condition: when(false) },
      ),
      value('after', (state) => ({ ...state })),
    ]).run({}, {});
    expect(result).toEqual({ bundle: null });
    expect(ran).not.toHaveBeenCalled();
  });

  it.each([[false], [true]])(
    'gives the resolver of a bundle null for a skipped step, concurrent: %p',
    async (concurrent) => {
      const result = await workflow([
        new BundleStep(
          'bundle',
          [value('a', () => 1), value('b', () => 2, when(false))],
          resolver(({ state }) => state),
          { concurrent },
        ),
      ]).run({}, {});
      expect(result).toEqual({ a: 1, b: null });
    },
  );

  it('has no condition, and stores a value, unless it is given otherwise', () => {
    const condition = when(true);
    expect(value('a', () => 1).getCondition()).toBeUndefined();
    expect(value('a', () => 1, condition).getCondition()).toBe(condition);
    expect(value('a', () => 1).storesValue()).toBe(true);
    expect(new LogStep('note', noted, new Events(store)).storesValue()).toBe(false);
  });
});

describe('Result of a step', () => {
  const data = (id: string, read: () => unknown, schema?: Schema, condition?: IResolver) =>
    new DataStep(id, resolver(read), { result: schema === undefined ? undefined : { schema }, condition });
  const all = new DataStep(
    'after',
    resolver(({ state }) => ({ ...(state as object) })),
  );

  it('stores the value checked against it, with its defaults applied', async () => {
    const schema = object({ name: { type: 'string' }, tone: { type: 'string', default: 'plain' } }, ['tone']);
    const result = await workflow([data('greeting', () => ({ name: 'Ada' }), schema), all]).run({}, {});
    expect(result).toEqual({ greeting: { name: 'Ada', tone: 'plain' } });
  });

  it('fails the step for a value that does not match, naming the step and the problems', async () => {
    const events = new Events(store);
    const ran = jest.fn(() => 'ran');
    const run = workflow(
      [data('greeting', () => ({ name: 1 }), object({ name: { type: 'string' } })), data('later', ran)],
      { events },
    ).run({}, {});
    await expect(run).rejects.toBeInstanceOf(StepResultError);
    await expect(run).rejects.toMatchObject({
      code: 'WORKFLOW_STEP_INVALID_RESULT',
      stepId: 'greeting',
      problems: [{ path: 'name', code: 'type', message: 'name must be a string' }],
    });
    await expect(run).rejects.toThrow("The value of step 'greeting' is not valid: name must be a string");
    expect(ran).not.toHaveBeenCalled();
    expect(events.names()).toEqual(['workflow.started', 'step.started', 'step.failed', 'workflow.failed']);
    expect(events.emitted.at(-1)).toMatchObject({
      data: { step: 'greeting', error: { code: 'WORKFLOW_STEP_INVALID_RESULT' } },
    });
  });

  it('does not check the null of a skipped step', async () => {
    const result = await workflow([
      data(
        'a',
        () => 1,
        { type: 'string' },
        resolver(() => false),
      ),
      all,
    ]).run({}, {});
    expect(result).toEqual({ a: null });
  });

  it('checks null for a step that gives undefined', async () => {
    const missing = (schema: Schema) => workflow([data('a', () => undefined, schema), all]).run({}, {});
    await expect(missing({ type: 'string' })).rejects.toBeInstanceOf(StepResultError);
    await expect(missing({ type: 'string', nullable: true })).resolves.toEqual({ a: null });
  });

  it('leaves what it marks sensitive out of step.completed', async () => {
    const events = new Events(store);
    const schema = object({ user: { type: 'string' }, token: { type: 'string', sensitive: true } });
    await workflow([data('login', () => ({ user: 'ada', token: 's3cret' }), schema), all], { events }).run({}, {});
    const completed = events.emitted.find(
      ({ name, context }) => name === 'step.completed' && context.stepId === 'login',
    );
    expect(completed?.data).toEqual({ output: { user: 'ada' }, duration: expect.any(Number) });
  });

  it("leaves what the workflow's Result marks sensitive out of the step.completed of a step that halts, and of a bundle around it", async () => {
    const events = new Events(store);
    const halt = new HaltStep('stop', { resolver: resolver(() => ({ user: 'ada', token: 's3cret' })) });
    const run = workflow(
      [
        new BundleStep(
          'bundle',
          [halt],
          resolver(() => null),
          { concurrent: false },
        ),
      ],
      {
        events,
        result: { schema: object({ user: { type: 'string' }, token: { type: 'string', sensitive: true } }) },
      },
    ).run({}, {});
    // The result itself is whole: only the events leave the token out.
    await expect(run).resolves.toEqual({ user: 'ada', token: 's3cret' });
    expect(
      events.emitted.filter(({ name }) => name === 'step.completed').map(({ context, data }) => [context.stepId, data]),
    ).toEqual([
      ['stop', { output: { user: 'ada' }, duration: expect.any(Number), halted: true }],
      ['bundle', { output: { user: 'ada' }, duration: expect.any(Number), halted: true }],
    ]);
    expect(JSON.stringify(events.emitted.map(({ data: each }) => each))).not.toContain('s3cret');
  });

  it('checks a step inside a bundle, and the bundle itself', async () => {
    const bundle = (inner: Schema, outer: Schema) =>
      workflow([
        new BundleStep(
          'bundle',
          [data('inner', () => 1, inner)],
          resolver(() => 'built'),
          {
            concurrent: false,
            result: {
              schema: outer,
            },
          },
        ),
      ]).run({}, {});
    await expect(bundle({ type: 'integer' }, { type: 'string' })).resolves.toBe('built');
    await expect(bundle({ type: 'string' }, { type: 'string' })).rejects.toMatchObject({ stepId: 'inner' });
    await expect(bundle({ type: 'integer' }, { type: 'integer' })).rejects.toMatchObject({ stepId: 'bundle' });
  });

  it('checks the formats of the distribution that it names', async () => {
    const formats = {
      sku: { type: 'string' as const, pattern: '[A-Z]{3}', test: (value: unknown) => /^[A-Z]{3}$/.test(String(value)) },
    };
    const run = (sku: string) =>
      new Workflow('order', store, new Events(store), {
        steps: [data('sku', () => sku, { type: 'string', format: 'sku' })],
        formats,
      }).run(undefined, {});
    await expect(run('ABC')).resolves.toBe('ABC');
    await expect(run('abc')).rejects.toMatchObject({ problems: [{ code: 'format' }] });
  });

  it('refuses a schema that is not valid when the workflow is built, at any depth', () => {
    const nonsense = { type: 'nonsense' } as unknown as Schema;
    expect(() => workflow([data('a', () => 1, nonsense)])).toThrow(
      "The Result schema of step 'a' is not valid: 'nonsense' is not a type",
    );
    expect(() =>
      workflow([
        new BundleStep(
          'bundle',
          [data('inner', () => 1, nonsense)],
          resolver(() => 1),
          { concurrent: false },
        ),
      ]),
    ).toThrow("The Result schema of step 'inner' is not valid");
  });

  it('gives its schema, or none', () => {
    const schema: Schema = { type: 'string' };
    expect(data('a', () => 1, schema).getResult()).toBe(schema);
    expect(data('a', () => 1).getResult()).toBeUndefined();
  });
});

describe('values as data (WF-025)', () => {
  // A Day.js date, as a helper of a distribution's own may give one: fields
  // of its own, and a toJSON on its prototype that gives its ISO text.
  class Stamp {
    readonly $d: Date;
    readonly $isDayjsObject = true;

    constructor(text: string) {
      this.$d = new Date(text);
    }

    toJSON(): string {
      return this.$d.toISOString();
    }
  }
  const TEXT = '2026-03-01T10:00:00.000Z';
  const stamp = () => new Stamp('2026-03-01T10:00:00Z');
  const value = (id: string, read: (context: ExpressionContext) => unknown, schema?: Schema) =>
    new DataStep(id, resolver(read), { result: schema === undefined ? undefined : { schema } });
  const at = object({ at: { type: 'string', format: 'date-time' } });
  // The id of a step written without one, as a case's or a for-each's.
  const none = undefined as unknown as string;

  it('gives a date in the value of the last step as its ISO text, with Result any, one asking for date-time, or none', async () => {
    const last = () => workflow([value('a', () => ({ at: stamp() }))], { result: { schema: { type: 'any' } } });
    await expect(last().run({}, {})).resolves.toEqual({ at: TEXT });
    const typed = workflow([value('a', () => ({ at: stamp() }))], { result: { schema: at } });
    await expect(typed.run({}, {})).resolves.toEqual({ at: TEXT });
    await expect(workflow([value('a', () => ({ at: stamp() }))]).run({}, {})).resolves.toEqual({ at: TEXT });
  });

  it("gives a date in what the Result's resolver or a halt gives as its ISO text", async () => {
    const resolved = new Workflow('greet', store, new Events(store), {
      steps: [value('a', () => 1)],
      result: { schema: at, resolver: resolver(() => ({ at: stamp() })) },
    });
    await expect(resolved.run({}, {})).resolves.toEqual({ at: TEXT });
    const halted = (schema?: Schema) =>
      workflow([new HaltStep('stop', { resolver: resolver(() => ({ at: stamp() })) })], {
        result: { schema },
      });
    await expect(halted(at).run({}, {})).resolves.toEqual({ at: TEXT });
    await expect(halted().run({}, {})).resolves.toEqual({ at: TEXT });
  });

  it('stores a date as its ISO text, which the steps after it read, with a Result or without', async () => {
    const read: unknown[] = [];
    const run = await workflow([
      value('plain', () => ({ at: stamp(), list: [stamp()] })),
      value('typed', () => ({ at: stamp() }), at),
      value('after', ({ state }) => {
        read.push(state);
        return null;
      }),
    ]).runWithState({}, {});
    const stored = { plain: { at: TEXT, list: [TEXT] }, typed: { at: TEXT } };
    expect(read).toEqual([stored]);
    expect(run).toEqual({ kind: 'completed', result: null, state: { ...stored, after: null } });
  });

  it('stores a date as its ISO text inside a bundle, a switch and a for-each', async () => {
    const run = await workflow([
      new BundleStep(
        'bundle',
        [value('inner', () => stamp())],
        resolver(({ state }) => ({ inner: (state as { inner: unknown }).inner, own: stamp() })),
      ),
      new SwitchStep(
        'switch',
        resolver(() => 'a'),
        [new SwitchCase(undefined, [value(none, () => stamp())], { equals: 'a' })],
      ),
      new ForEachStep(
        'each',
        resolver(() => [1, 2]),
        [value(none, () => stamp())],
      ),
    ]).runWithState({}, {});
    expect(run).toMatchObject({
      state: { bundle: { inner: TEXT, own: TEXT }, switch: TEXT, each: [TEXT, TEXT] },
    });
  });

  it("gives step.completed the step's value, or a halt's result, as data", async () => {
    const events = new Events(store);
    await workflow([value('a', () => stamp())], { events }).run({}, {});
    const completed = events.emitted.find(({ name, context }) => name === 'step.completed' && context.stepId === 'a');
    expect(completed?.data).toEqual({ output: TEXT, duration: expect.any(Number) });
    const halts = new Events(store);
    await workflow([new HaltStep('stop', { resolver: resolver(() => ({ at: stamp() })) })], {
      events: halts,
    }).run({}, {});
    const halted = halts.emitted.find(({ name, context }) => name === 'step.completed' && context.stepId === 'stop');
    expect(halted?.data).toEqual({ output: { at: TEXT }, duration: expect.any(Number), halted: true });
  });

  it('keeps a value that is already data as it is, and binary data as it is', async () => {
    const plain = { list: [1, { a: 'b' }] };
    const bytes = Buffer.from('hi');
    const run = await workflow([value('plain', () => plain), value('bytes', () => bytes)]).runWithState({}, {});
    expect((run as { state: Record<string, unknown> }).state.plain).toBe(plain);
    expect((run as { state: Record<string, unknown> }).state.bytes).toBe(bytes);
  });
});

describe('LogStep', () => {
  it('emits its message and its data when its condition holds, and leaves the state and the result alone', async () => {
    const events = new Events(store);
    const step = new LogStep(
      'note',
      resolver(({ state }) => `a is ${(state as { a: number }).a}`),
      events,
      {
        data: resolver(({ state }) => ({ a: (state as { a: number }).a })),
        condition: resolver(({ state }) => (state as { a: number }).a > 0),
      },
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
    expect(events.emitted).toMatchObject([
      { name: 'outcome.logged', message: 'a is 1', data: { a: 1 }, context: { stepId: 'note' } },
    ]);
  });

  it('evaluates its message each time it runs', async () => {
    const events = new Events(store);
    const shown = workflow(
      [
        new LogStep(
          'shown',
          resolver(({ params }) => `Product ${(params as { sku: string }).sku} shown`),
          events,
        ),
      ],
      { params: object({ sku: { type: 'string' } }) },
    );
    await shown.run({ sku: 'A-1' }, {});
    await shown.run({ sku: 'B-2' }, {});
    expect(events.emitted.map(({ message }) => message)).toEqual(['Product A-1 shown', 'Product B-2 shown']);
  });

  it.each<[unknown, string]>([
    ['', 'empty text'],
    [42, 'a number'],
    [true, 'a boolean'],
    [undefined, 'undefined'],
    [null, 'null'],
    [{ sku: 'A-1' }, 'an object'],
  ])('fails for a message that gives %p, and emits nothing', async (value, described) => {
    const events = new Events(store);
    const failure = new LogStep(
      'note',
      resolver(() => value),
      events,
    ).run({ config: {}, params: {}, state: {} });
    await expect(failure).rejects.toBeInstanceOf(LogStepError);
    await expect(failure).rejects.toMatchObject({
      code: 'WORKFLOW_INVALID_LOG_MESSAGE',
      stepId: 'note',
      message: `The message of step 'note' must give text that isn't empty, not ${described}`,
    });
    expect(events.emitted).toEqual([]);
  });

  it('fails the workflow when its message cannot be evaluated, before its data is', async () => {
    const events = new Events(store);
    let evaluated = false;
    const step = new LogStep(
      'note',
      resolver(() => {
        throw new Error('no message');
      }),
      events,
      {
        data: resolver(() => {
          evaluated = true;
          return {};
        }),
      },
    );
    await expect(workflow([step]).run({}, {})).rejects.toThrow('no message');
    expect(evaluated).toBe(false);
    expect(events.emitted).toEqual([]);
  });

  it('emits nothing, and stores nothing, when its condition does not hold', async () => {
    const events = new Events(store);
    const step = new LogStep('note', noted, events, { condition: resolver(() => false) });
    const result = await workflow([
      step,
      new DataStep(
        'after',
        resolver(({ state }) => state),
      ),
    ]).run({}, {});
    expect(result).toEqual({});
    expect(events.emitted).toEqual([]);
  });

  it('emits without data or a condition', async () => {
    const events = new Events(store);
    await new LogStep('note', noted, events).run({ config: {}, params: {}, state: {} });
    expect(events.emitted).toMatchObject([{ name: 'outcome.logged', message: 'Noted', data: undefined }]);
  });

  it('is the last step without becoming the result', async () => {
    const result = await workflow([
      new DataStep(
        'a',
        resolver(() => 'value'),
      ),
      new LogStep('note', noted, new Events(store)),
    ]).run({}, {});
    expect(result).toBe('value');
  });
});

describe('AssertStep', () => {
  // A resolver as the runtime builds one from an expression of a script.
  function expression(source: string, read: (context: ExpressionContext) => unknown): IResolver {
    return {
      resolve: (context) => Promise.resolve(read(context)),
      origin: { expression: source, location: { file: 'index.tess', importChain: [], line: 11, column: 16 } },
    };
  }

  it('produces nothing when its condition gives a truthy value, without evaluating its data', async () => {
    const events = new Events(store);
    const data = jest.fn(() => 'unused');
    const result = await workflow(
      [
        new DataStep(
          'a',
          resolver(() => ({ id: 1 })),
        ),
        new AssertStep(
          'check',
          resolver(({ state }) => (state as { a: unknown }).a),
          events,
          { message: 'a must be given', data: resolver(data) },
        ),
        new DataStep(
          'b',
          resolver(({ state }) => state),
        ),
      ],
      { events },
    ).run({}, {});
    expect(result).toEqual({ a: { id: 1 } });
    expect(data).not.toHaveBeenCalled();
    expect(events.names()).not.toContain('assertion.failed');
  });

  it('logs where and why it failed, and fails the workflow, when its condition gives a falsy value', async () => {
    const events = new Events(store);
    const run = store.start('s1', () =>
      workflow(
        [
          new DataStep(
            'stock',
            resolver(() => ({ available: 0 })),
          ),
          new AssertStep(
            'in-stock',
            expression(
              'state.stock.available',
              ({ state }) => (state as { stock: { available: number } }).stock.available,
            ),
            events,
            {
              message: 'the warehouse must have the item',
              data: resolver(({ state, params }) => ({ stock: (state as { stock: unknown }).stock, params })),
            },
          ),
          new DataStep(
            'never',
            resolver(() => 1),
          ),
        ],
        { events, params: object({ item: { type: 'string' } }) },
      ).run({ item: 'tea' }, {}),
    );
    const message =
      "The assertion of step 'in-stock' failed: the warehouse must have the item " +
      '(its condition `state.stock.available` at index.tess:12:17 gave 0)';
    await expect(run).rejects.toThrow(message);
    await expect(run).rejects.toMatchObject({
      code: 'WORKFLOW_ASSERTION_FAILED',
      stepId: 'in-stock',
      value: 0,
      assertion: 'the warehouse must have the item',
      data: { stock: { available: 0 }, params: { item: 'tea' } },
    });
    await expect(run).rejects.toBeInstanceOf(AssertStepError);
    expect(events.names()).toEqual([
      'workflow.started',
      'step.started',
      'step.completed',
      'step.started',
      'assertion.failed',
      'step.failed',
      'workflow.failed',
    ]);
    expect(events.emitted.find(({ name }) => name === 'assertion.failed')).toEqual({
      name: 'assertion.failed',
      data: {
        message: 'the warehouse must have the item',
        condition: { expression: 'state.stock.available', location: 'index.tess:12:17', value: '0' },
        data: { stock: { available: 0 }, params: { item: 'tea' } },
      },
      context: { sessionId: 's1', workflowId: 'greet', stepId: 'in-stock' },
    });
    expect(events.emitted.find(({ name }) => name === 'workflow.failed')?.data).toMatchObject({
      step: 'in-stock',
      error: { code: 'WORKFLOW_ASSERTION_FAILED', message },
    });
  });

  it('says what its condition gave when it has no message, data or source', async () => {
    const events = new Events(store);
    const step = new AssertStep(
      'check',
      resolver(() => ''),
      events,
    );
    await expect(step.run({ config: {}, params: {}, state: {} })).rejects.toThrow(
      "The assertion of step 'check' failed: its condition gave ''",
    );
    expect(events.emitted).toEqual([
      { name: 'assertion.failed', data: { condition: { value: "''" } }, context: expect.any(Object) },
    ]);
  });

  it.each([
    [false, 'false'],
    [null, 'null'],
    [undefined, 'undefined'],
    [Number.NaN, 'NaN'],
    [0n, '0n'],
  ])('fails on %p', async (value, described) => {
    const step = new AssertStep(
      'check',
      resolver(() => value),
      new Events(store),
    );
    await expect(step.run({ config: {}, params: {}, state: {} })).rejects.toThrow(`gave ${described}`);
  });

  it('is never skipped, and stores no value', () => {
    const step = new AssertStep(
      'check',
      resolver(() => true),
      new Events(store),
      { description: 'checks', logLevel: 'warn' },
    );
    expect(step.getCondition()).toBeUndefined();
    expect(step.storesValue()).toBe(false);
    expect(step.getType()).toBe('AssertStep');
    expect(step.getLogLevel()).toBe(LogLevel.WARN);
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
      resolver(() => 'soon'),
    );
    await expect(step.run(context)).rejects.toThrow(
      `The duration of step 'pause' must be a whole number of milliseconds from 0 to ${MAX_DELAY}, not 'soon'`,
    );
  });

  it('has the type and description it is given', () => {
    const step = new DelayStep(
      'pause',
      resolver(() => 1),
      { description: 'Give the ledger time', logLevel: 'debug' },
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
    return new Workflow('inner', store, events, {
      params: { schema: object({ name: { type: 'string' } }) },
      steps: [
        new DataStep(
          'greeting',
          resolver(({ params }) => `Hello, ${(params as { name: string }).name}!`),
        ),
      ],
    });
  }

  it('runs the other workflow with the parameters it maps, and stores its result', async () => {
    const result = await workflow([
      new WorkflowStep('call', inner(), {
        params: resolver(({ config }) => ({ name: (config as { who: string }).who })),
      }),
      new DataStep(
        'after',
        resolver(({ state }) => state),
      ),
    ]).run({}, { who: 'Ada' });
    expect(result).toEqual({ call: 'Hello, Ada!' });
  });

  it('fails with an error of its own, not a WorkflowParamsError, when the other workflow rejects its parameters', async () => {
    const events = new Events(store);
    const failure = workflow([new WorkflowStep('call', inner(events), { params: resolver(() => ({ name: 42 })) })], {
      events,
    }).run({}, {});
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
    const other = new Workflow('other', store, new Events(store), {
      steps: [new DataStep('boom', { resolve: () => Promise.reject(failing) })],
    });
    await expect(workflow([new WorkflowStep('call', other)]).run({}, {})).rejects.toBe(failing);
  });

  it("leaves what the other workflow's Result marks sensitive out of its step.completed, besides what its own marks", async () => {
    const properties = { user: { type: 'string' }, token: { type: 'string' }, plan: { type: 'string' } } as const;
    const login = new Workflow('login', store, new Events(store), {
      result: { schema: object({ ...properties, token: { type: 'string', sensitive: true } }) },
      steps: [
        new DataStep(
          'out',
          resolver(() => ({ user: 'ada', token: 's3cret', plan: 'gold' })),
        ),
      ],
    });
    const completed = async (step: WorkflowStep): Promise<unknown> => {
      const events = new Events(store);
      const result = await workflow(
        [
          step,
          new DataStep(
            'after',
            resolver(({ state }) => state),
          ),
        ],
        { events },
      ).run({}, {});
      // The state holds the whole value: only the event leaves the token out.
      expect(result).toEqual({ call: { user: 'ada', token: 's3cret', plan: 'gold' } });
      return events.emitted.find(({ name, context }) => name === 'step.completed' && context.stepId === 'call')?.data;
    };
    const step = new WorkflowStep('call', login);
    expect(step.getCalledResult()).toBe(login.getSignature().result);
    // Its signature says that it holds a sensitive value, and so does that
    // of a workflow whose step calls it, though its own schemas mark none.
    expect(login.getSignature().holdsSensitive).toBe(true);
    expect(workflow([step]).getSignature().holdsSensitive).toBe(true);
    expect(
      workflow([
        new DataStep(
          'plain',
          resolver(() => 1),
        ),
      ]).getSignature().holdsSensitive,
    ).toBe(false);
    expect(await completed(step)).toEqual({ output: { user: 'ada', plan: 'gold' }, duration: expect.any(Number) });
    // A Result of the step's own is checked, and what it marks is left out too.
    const own = { schema: object({ ...properties, plan: { type: 'string', sensitive: true } }) };
    expect(await completed(new WorkflowStep('call', login, { result: own }))).toEqual({
      output: { user: 'ada' },
      duration: expect.any(Number),
    });
  });
});

describe('StepRunner', () => {
  it('stores null for a step that gives undefined, which is then the value the state, the event and the result have', async () => {
    const missing = () =>
      new DataStep(
        'missing',
        resolver(() => undefined),
      );
    const state = (id: string) =>
      new DataStep(
        id,
        resolver(({ state: values }) => ({ ...(values as object) })),
      );
    const events = new Events(store);
    // An empty object, which a state without a value gives, would be truthy.
    await expect(workflow([missing(), state('after')], { events }).run({}, {})).resolves.toEqual({ missing: null });
    expect(
      events.emitted.find(({ name, context }) => name === 'step.completed' && context.stepId === 'missing')?.data,
    ).toEqual({ output: null, duration: expect.any(Number) });
    // As the last step, it gives the result.
    await expect(workflow([missing()]).run({}, {})).resolves.toBeNull();
    // Inside a bundle, whether its steps run one after another or at once.
    for (const concurrent of [false, true]) {
      const bundle = new BundleStep(
        'bundle',
        [missing()],
        resolver(({ state: values }) => ({ ...(values as object) })),
        { concurrent },
      );
      await expect(workflow([bundle]).run({}, {})).resolves.toEqual({ missing: null });
    }
  });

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
        new HaltStep('stop', { resolver: resolver(() => 'halted'), condition: resolver(() => true) }),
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
          [value('a', (state) => ({ ...state })), value('b', (state) => ({ ...state }))],
          resolver(({ state }) => {
            const { a, b, before } = state as { a: object; b: object; before: number };
            return { a, b, before };
          }),
          { concurrent: false },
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
    const step = new BundleStep('bundle', [], both);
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
      new BundleStep('bundle', [waiting('a', a), waiting('b', b)], both, { concurrent: true }),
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
      new BundleStep('bundle', [value('a', () => 1), new LogStep('note', noted, new Events(store))], both, {
        concurrent: true,
      }),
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
          [new DataStep('boom', { resolve: () => Promise.reject(failing) }), value('skipped', after)],
          both,
          { concurrent: false },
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
        [
          new DataStep('slow', { resolve: () => slow.promise }),
          new DataStep('boom', { resolve: () => Promise.reject(failing) }),
        ],
        { resolve: () => Promise.resolve(result()) },
        { concurrent: true },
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
        [
          new HaltStep('stop', { resolver: resolver(() => 'halted'), condition: resolver(() => true) }),
          value('skipped', after),
        ],
        { resolve: () => Promise.resolve(built()) },
        { concurrent: false },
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
      new HaltStep(id, { resolver: { resolve: handler }, condition: resolver(() => true) });
    const run = workflow([
      new BundleStep(
        'bundle',
        [halting('first', () => first.promise), halting('second', () => Promise.resolve('second'))],
        both,
        { concurrent: true },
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
        [
          value('b', () => 2),
          new BundleStep(
            'inner',
            [value('c', (state) => Object.keys(state))],
            resolver(({ state }) => (state as { c: string[] }).c),
            { concurrent: true },
          ),
        ],
        resolver(({ state }) => state),
        { concurrent: false },
      ),
    ]).run({}, {});
    expect(result).toEqual({ a: 1, b: 2, inner: ['a', 'b'] });
  });

  it('refuses a step of a concurrent bundle whose id is already in the state', async () => {
    await expect(
      workflow([value('a', () => 1), new BundleStep('bundle', [value('a', () => 2)], both, { concurrent: true })]).run(
        {},
        {},
      ),
    ).rejects.toBeInstanceOf(StateDuplicateError);
  });
});

describe('Workflow.runWithState', () => {
  const value = (id: string, read: (context: ExpressionContext) => unknown) => new DataStep(id, resolver(read));

  it('gives the result with the value of each step that ran', async () => {
    const run = await workflow([
      value('a', () => 1),
      value('b', ({ state }) => (state as { a: number }).a + 1),
    ]).runWithState({}, {});
    expect(run).toEqual({ kind: 'completed', result: 2, state: { a: 1, b: 2 } });
  });

  it('keeps the state of the steps before a halt', async () => {
    const run = await workflow([
      value('a', () => 1),
      new HaltStep('stop', { resolver: resolver(() => 'halted') }),
      value('never', () => 3),
    ]).runWithState({}, {});
    expect(run).toEqual({ kind: 'completed', result: 'halted', state: { a: 1 } });
  });

  it('keeps the state of the steps before one that failed, also inside a bundle', async () => {
    const failing = value('broken', () => {
      throw new Error('It broke');
    });
    const flat = await workflow([value('a', () => 1), failing]).runWithState({}, {});
    expect(flat).toMatchObject({ kind: 'failed', state: { a: 1 } });
    expect((flat as { error: Error }).error.message).toBe('It broke');

    const bundled = await workflow([
      value('a', () => 1),
      new BundleStep(
        'bundle',
        [value('inner', () => 2), failing],
        resolver(() => null),
      ),
    ]).runWithState({}, {});
    expect(bundled).toMatchObject({ kind: 'failed', state: { a: 1 } });
  });

  it('keeps the state when the result does not match the Result', async () => {
    const run = await workflow([value('a', () => 'text')], {
      result: { schema: { type: 'integer' } },
    }).runWithState({}, {});
    expect(run).toMatchObject({ kind: 'failed', state: { a: 'text' } });
    expect((run as { error: unknown }).error).toBeInstanceOf(WorkflowResultError);
  });

  it('gives params it rejects as rejected, and a rule that cannot be evaluated as failed', async () => {
    const strict = workflow([], { params: object({ n: { type: 'integer' } }) });
    const rejected = await strict.runWithState({ n: 'x' }, {});
    expect(rejected.kind).toBe('rejected');
    expect((rejected as { error: unknown }).error).toBeInstanceOf(WorkflowParamsError);

    const broken = workflow([], {
      params: object({ n: { type: 'integer' } }),
      rules: [
        {
          id: 'odd',
          condition: resolver(() => {
            throw new Error('No such name');
          }),
          error: { message: 'Odd' },
        },
      ],
    });
    expect(await broken.runWithState({ n: 1 }, {})).toMatchObject({ kind: 'failed', state: {} });
    await expect(broken.run({ n: 1 }, {})).rejects.toThrow("The rule 'odd' of workflow 'greet' cannot be evaluated");
  });
});

describe('Workflow.runStep', () => {
  const value = (id: string, read: (context: ExpressionContext) => unknown, condition?: IResolver) =>
    new DataStep(id, resolver(read), { condition });

  it('runs one step with the state it is given, in the scope of the workflow, with its events', async () => {
    const events = new Events(store);
    const flow = workflow([value('a', () => 1), value('b', ({ state }) => (state as { a: number }).a * 10)], {
      events,
    });
    expect(await flow.runStep('b', {}, { a: 4 }, {})).toEqual({ kind: 'completed', value: 40 });
    expect(events.names()).toEqual(['step.started', 'step.completed']);
    expect(events.emitted[0]?.context).toMatchObject({ workflowId: 'greet', stepId: 'b' });
  });

  it('runs a step at any depth', async () => {
    const flow = workflow(
      [
        new BundleStep(
          'bundle',
          [value('inner', ({ params }) => params)],
          resolver(() => null),
        ),
      ],
      { params: object({ n: { type: 'integer' } }) },
    );
    expect(await flow.runStep('inner', { n: 1 }, {}, {})).toEqual({ kind: 'completed', value: { n: 1 } });
  });

  it('gives a step whose condition does not hold as skipped, and one that stores nothing without a value', async () => {
    const flow = workflow([
      value(
        'maybe',
        () => 1,
        resolver(() => false),
      ),
      new LogStep('note', noted, new Events(store), { condition: resolver(() => false) }),
      new LogStep('told', noted, new Events(store)),
    ]);
    expect(await flow.runStep('maybe', {}, {}, {})).toEqual({ kind: 'skipped', value: null });
    expect(await flow.runStep('note', {}, {}, {})).toEqual({ kind: 'skipped', value: undefined });
    expect(await flow.runStep('told', {}, {}, {})).toEqual({ kind: 'completed', value: undefined });
  });

  it("gives a halt's result, checked against the Result", async () => {
    const flow = workflow([new HaltStep('stop', { resolver: resolver(({ state }) => (state as { n: number }).n) })], {
      result: { schema: { type: 'integer' } },
    });
    expect(await flow.runStep('stop', {}, { n: 3 }, {})).toEqual({ kind: 'halted', result: 3 });
    const wrong = await flow.runStep('stop', {}, { n: 'x' }, {});
    expect(wrong.kind).toBe('failed');
    expect((wrong as { error: unknown }).error).toBeInstanceOf(WorkflowResultError);
  });

  it('gives a step that fails, and params it rejects', async () => {
    const flow = workflow(
      [
        value('broken', () => {
          throw new Error('It broke');
        }),
      ],
      { params: object({ n: { type: 'integer' } }) },
    );
    const failed = await flow.runStep('broken', { n: 1 }, {}, {});
    expect(failed.kind).toBe('failed');
    expect((failed as { error: Error }).error.message).toBe('It broke');
    expect((await flow.runStep('broken', { n: 'x' }, {}, {})).kind).toBe('rejected');
  });

  it('refuses a step the workflow does not have', async () => {
    await expect(workflow([value('a', () => 1)]).runStep('b', {}, {}, {})).rejects.toThrow(
      "The workflow 'greet' has no step 'b'",
    );
  });
});

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  const source = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });

  // Records, for each event, the span that was current when it was emitted.
  class TracedEvents implements IEventEmitter {
    readonly spans: [string, string | undefined][] = [];

    constructor(private readonly telemetry: RecordingTelemetry) {}

    emit(name: string): void {
      this.spans.push([name, this.telemetry.current()?.spanId]);
    }
  }

  function traced(
    steps: IStep[],
    telemetry: RecordingTelemetry,
    events: IEventEmitter = new Events(store),
    id = 'order',
  ): Workflow {
    return new Workflow(id, store, events, {
      steps,
      telemetry: telemetry.handle('Workflow', id),
      source: source(10),
    });
  }

  // The spans beneath a span, at any depth, as `name` or `name > child`
  // trees, in the order they started.
  function tree(telemetry: RecordingTelemetry, parent: RecordedSpan): unknown[] {
    return telemetry.childrenOf(parent).map((span) => {
      const children = tree(telemetry, span);
      return children.length === 0 ? span.name : [span.name, children];
    });
  }

  // A step without an id, as the step of a switch's case or of a for-each is.
  const gives = (value: unknown, options: { condition?: IResolver; source?: ReturnType<typeof source> } = {}) =>
    new DataStep(
      undefined as unknown as string,
      resolver(() => value),
      options,
    );

  function only(spans: readonly RecordedSpan[]): RecordedSpan {
    const [span] = spans;
    if (span === undefined || spans.length > 1) {
      throw new Error(`Expected one span, not ${String(spans.length)}`);
    }
    return span;
  }

  it('runs a workflow in a span, named as the script reaches it, and each step it tries in a span beneath it', async () => {
    const telemetry = new RecordingTelemetry();
    const order = traced(
      [
        new DataStep(
          'stock',
          resolver(() => 3),
          { source: source(14) },
        ),
        new DataStep(
          'skipped',
          resolver(() => 'never'),
          { condition: resolver(() => false), source: source(16) },
        ),
        new DataStep(
          'price',
          resolver(() => 12),
          { condition: resolver(() => true) },
        ),
      ],
      telemetry,
    );
    await store.start('s1', () => order.run({}, {}));

    const run = only(telemetry.named('Workflow(@order)'));
    expect(run).toEqual(
      expect.objectContaining({
        kind: 'internal',
        parentSpanId: undefined,
        attributes: {
          'tessere.component.type': 'Workflow',
          'tessere.component.id': 'order',
          'tessere.block.type': 'Workflow',
          'tessere.block.id': 'order',
          'tessere.workflow.id': 'order',
          'tessere.session.id': 's1',
          'code.file.path': 'index.tess',
          'code.line.number': 11,
          'tessere.outcome': 'completed',
        },
        failure: undefined,
      }),
    );
    // A step whose condition is false has a span too, which says so.
    expect(tree(telemetry, run)).toEqual(['DataStep(stock)', 'DataStep(skipped)', 'DataStep(price)']);
    expect(only(telemetry.named('DataStep(stock)'))).toMatchObject({
      kind: 'internal',
      attributes: {
        'tessere.component.type': 'Workflow',
        'tessere.component.id': 'order',
        'tessere.block.type': 'DataStep',
        'tessere.block.id': 'stock',
        'tessere.step.id': 'stock',
        'tessere.step.type': 'DataStep',
        'tessere.workflow.id': 'order',
        'code.file.path': 'index.tess',
        'code.line.number': 15,
      },
    });
    // Only a step with a condition says what it gave.
    expect(telemetry.named('DataStep(stock)')[0]?.attributes).not.toHaveProperty('tessere.condition');
    expect(telemetry.named('DataStep(skipped)')[0]).toMatchObject({
      attributes: { 'tessere.condition': false, 'code.line.number': 17 },
      failure: undefined,
    });
    expect(telemetry.named('DataStep(price)')[0]?.attributes).toMatchObject({ 'tessere.condition': true });
    expect(telemetry.named('DataStep(price)')[0]?.attributes).not.toHaveProperty('code.line.number');
    expect(telemetry.spans.every(({ endTime }) => endTime !== undefined)).toBe(true);
  });

  it("emits a run's and each step's events in their spans, so that their records name them", async () => {
    const telemetry = new RecordingTelemetry();
    const events = new TracedEvents(telemetry);
    await traced(
      [
        new DataStep(
          'stock',
          resolver(() => 3),
        ),
        new DataStep(
          'skipped',
          resolver(() => 'never'),
          { condition: resolver(() => false) },
        ),
      ],
      telemetry,
      events,
    ).run({}, {});

    const [run, step, skipped] = telemetry.spans;
    expect(events.spans).toEqual([
      ['workflow.started', run?.spanId],
      ['step.started', step?.spanId],
      ['step.completed', step?.spanId],
      ['step.skipped', skipped?.spanId],
      ['workflow.completed', run?.spanId],
    ]);
  });

  it("evaluates a step's condition, and what it chooses, in its span", async () => {
    const telemetry = new RecordingTelemetry();
    const seen: Record<string, string | undefined> = {};
    const current = (name: string, value: unknown) =>
      resolver(() => {
        seen[name] = telemetry.current()?.spanId;
        return value;
      });
    await traced(
      [
        new DataStep(
          'skipped',
          resolver(() => 'never'),
          { condition: current('condition', false) },
        ),
        new SwitchStep('price', current('value', 'gold'), [new SwitchCase('premium', [gives(30)], { equals: 'gold' })]),
      ],
      telemetry,
    ).run({}, {});
    expect(seen).toEqual({
      condition: telemetry.named('DataStep(skipped)')[0]?.spanId,
      value: telemetry.named('SwitchStep(price)')[0]?.spanId,
    });
  });

  it('marks failed the span of a step that fails, with its error, and those of the steps and the run around it', async () => {
    const telemetry = new RecordingTelemetry();
    const events = new TracedEvents(telemetry);
    const failing = new DataStep(
      'inner',
      resolver(() => {
        throw new StepResultError('inner', []);
      }),
    );
    const order = traced(
      [
        new BundleStep(
          'bundle',
          [failing],
          resolver(({ state }) => state),
        ),
      ],
      telemetry,
      events,
    );
    await expect(order.run({}, {})).rejects.toThrow("The value of step 'inner' is not valid");

    const failure = { type: 'WORKFLOW_STEP_INVALID_RESULT', message: "The value of step 'inner' is not valid: " };
    const [run, bundle, inner] = telemetry.spans;
    expect([run?.name, bundle?.name, inner?.name]).toEqual([
      'Workflow(@order)',
      'BundleStep(bundle)',
      'DataStep(inner)',
    ]);
    expect(inner?.parentSpanId).toBe(bundle?.spanId);
    expect([run?.failure, bundle?.failure, inner?.failure]).toEqual([failure, failure, failure]);
    expect(run?.attributes['tessere.outcome']).toBe('failed');
    expect(events.spans).toContainEqual(['step.failed', inner?.spanId]);
    expect(events.spans).toContainEqual(['workflow.failed', run?.spanId]);
  });

  it("nests a bundle's steps beneath its span, whether they run one after another or at once", async () => {
    for (const concurrent of [false, true]) {
      const telemetry = new RecordingTelemetry();
      await traced(
        [
          new BundleStep(
            'rates',
            [
              new DataStep(
                'eur',
                resolver(() => 1),
              ),
              new DataStep(
                'usd',
                resolver(() => 2),
              ),
            ],
            resolver(() => 'rates'),
            { concurrent },
          ),
        ],
        telemetry,
      ).run({}, {});
      expect(tree(telemetry, only(telemetry.named('Workflow(@order)')))).toEqual([
        ['BundleStep(rates)', ['DataStep(eur)', 'DataStep(usd)']],
      ]);
    }
  });

  it('runs a workflow that a step calls beneath the span of that step', async () => {
    const telemetry = new RecordingTelemetry();
    const inner = traced(
      [
        new DataStep(
          'greeting',
          resolver(() => 'Hello'),
        ),
      ],
      telemetry,
      new Events(store),
      'inner',
    );
    await traced([new WorkflowStep('call', inner, {})], telemetry).run({}, {});

    expect(tree(telemetry, only(telemetry.named('Workflow(@order)')))).toEqual([
      ['WorkflowStep(call)', [['Workflow(@inner)', ['DataStep(greeting)']]]],
    ]);
  });

  it('says on the span of a halt step that it ended the workflow', async () => {
    const telemetry = new RecordingTelemetry();
    await traced([new HaltStep('done', { resolver: resolver(() => 'early') })], telemetry).run({}, {});
    expect(telemetry.named('HaltStep(done)')[0]?.attributes['tessere.step.halted']).toBe(true);
  });

  it('fails the span of a run whose parameters are refused, which runs no step and opens no frame', async () => {
    const telemetry = new RecordingTelemetry();
    const recording = new RecordingDebugger();
    const strict = new Workflow('strict', store, new Events(store), {
      params: { schema: object({ name: { type: 'string' } }) },
      steps: [
        new DataStep(
          'a',
          resolver(() => 1),
        ),
      ],
      telemetry: telemetry.handle('Workflow', 'strict'),
      debug: recording.handle('Workflow', 'strict'),
    });
    await expect(strict.run({}, {})).rejects.toBeInstanceOf(WorkflowParamsError);
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'Workflow(@strict)',
        attributes: expect.objectContaining({ 'tessere.workflow.id': 'strict', 'tessere.outcome': 'failed' }),
        failure: { type: 'WORKFLOW_INVALID_PARAMS', message: expect.any(String) },
        endTime: expect.any(Number),
      }),
    ]);
    expect(recording.frames).toEqual([]);
    // A run that didn't start has no duration.
    expect(telemetry.values('tessere.workflow.duration')).toEqual([]);

    // A rule that can't be evaluated, rather than one that doesn't hold, fails it too.
    telemetry.spans.length = 0;
    const broken = new Workflow('broken', store, new Events(store), {
      params: {
        schema: object({}),
        rules: [
          {
            id: 'r',
            condition: resolver(() => {
              throw new TypeError('no rule');
            }),
            error: {},
          },
        ],
      },
      telemetry: telemetry.handle('Workflow', 'broken'),
    });
    await expect(broken.run({}, {})).rejects.toThrow('no rule');
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'Workflow(@broken)',
        attributes: expect.objectContaining({ 'tessere.outcome': 'failed' }),
        failure: { type: 'Error', message: "The rule 'r' of workflow 'broken' cannot be evaluated: no rule" },
      }),
    ]);
  });

  it('fails the span of a step whose condition fails, which says nothing of the condition', async () => {
    const telemetry = new RecordingTelemetry();
    const broken = traced(
      [
        new DataStep(
          'a',
          resolver(() => 1),
          { condition: resolver(() => 'yes') },
        ),
      ],
      telemetry,
    );
    await expect(broken.run({}, {})).rejects.toBeInstanceOf(StepConditionError);
    expect(telemetry.spans.map(({ name, failure }) => [name, failure?.type])).toEqual([
      ['Workflow(@order)', 'WORKFLOW_INVALID_CONDITION'],
      ['DataStep(a)', 'WORKFLOW_INVALID_CONDITION'],
    ]);
    expect(telemetry.named('DataStep(a)')[0]?.attributes).not.toHaveProperty('tessere.condition');
  });

  it("gives a run that an agent started as its tool the tool call's attributes, beneath its own, and none to its steps (CORE-054)", async () => {
    const telemetry = new RecordingTelemetry();
    const seen: unknown[] = [];
    const inner = traced(
      [
        new DataStep(
          'greeting',
          resolver(() => {
            seen.push(store.get(TOOL_CALL));
            return 'Hello';
          }),
        ),
      ],
      telemetry,
      new Events(store),
      'inner',
    );
    const tool = {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'order',
      'gen_ai.tool.call.id': 'call-1',
      'tessere.workflow.id': 'the tool',
    };
    await store.withValue(TOOL_CALL, tool, () => traced([new WorkflowStep('call', inner)], telemetry).run({}, {}));

    expect(telemetry.named('Workflow(@order)')[0]?.attributes).toMatchObject({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'order',
      'gen_ai.tool.call.id': 'call-1',
      'tessere.workflow.id': 'order',
    });
    const inside = telemetry.spans.filter(({ name }) => name !== 'Workflow(@order)');
    expect(inside.map(({ name }) => name)).toEqual(['WorkflowStep(call)', 'Workflow(@inner)', 'DataStep(greeting)']);
    expect(inside.some(({ attributes }) => 'gen_ai.tool.name' in attributes)).toBe(false);
    expect(seen).toEqual([{}]);
  });

  it("builds each span's name and place once, the first time telemetry is on", async () => {
    const telemetry = new RecordingTelemetry(false);
    const where = jest.fn(() => source(14));
    const step: IStep = {
      getId: () => 'stock',
      getType: () => 'DataStep',
      getSource: where,
      run: () => Promise.resolve({ kind: 'value', value: 3 }),
    };
    const order = traced([step], telemetry);
    await order.run({}, {});
    expect(where).not.toHaveBeenCalled();

    const on = new RecordingTelemetry();
    const recorded = traced([step], on);
    await recorded.run({}, {});
    await recorded.run({}, {});
    expect(where).toHaveBeenCalledTimes(1);
    expect(on.named('DataStep(stock)').map(({ attributes }) => attributes['code.line.number'])).toEqual([15, 15]);
  });

  it("records each run's duration, with its outcome and, for one that failed, its error", async () => {
    const telemetry = new RecordingTelemetry();
    await traced(
      [
        new DataStep(
          'a',
          resolver(() => 1),
        ),
      ],
      telemetry,
    ).run({}, {});
    const failing = traced(
      [
        new DataStep(
          'a',
          resolver(() => {
            throw new TypeError('not a function');
          }),
        ),
      ],
      telemetry,
    );
    await expect(failing.run({}, {})).rejects.toThrow('not a function');

    const durations = telemetry.values('tessere.workflow.duration');
    expect(durations.map(({ attributes }) => attributes)).toEqual([
      { 'tessere.workflow.id': 'order', 'tessere.outcome': 'completed' },
      { 'tessere.workflow.id': 'order', 'tessere.outcome': 'failed', 'error.type': 'TypeError' },
    ]);
    expect(durations[0]?.options).toEqual({ description: 'How long the runs of a workflow take', duration: true });
    expect(durations.every(({ value }) => value >= 0)).toBe(true);
  });

  it('records no telemetry while it is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const order = traced(
      [
        new DataStep(
          'stock',
          resolver(() => 3),
        ),
        new DataStep(
          'skipped',
          resolver(() => 0),
          { condition: resolver(() => false) },
        ),
        new SwitchStep(
          'price',
          resolver(() => 'gold'),
          [new SwitchCase('premium', [gives(12)], { equals: 'gold' })],
        ),
        new ForEachStep(
          'users',
          resolver(() => [1]),
          [gives(1)],
        ),
        new DataStep(
          'last',
          resolver(({ state }) => (state as { price: number }).price),
        ),
      ],
      telemetry,
    );
    await expect(store.withValue(TOOL_CALL, { 'gen_ai.tool.name': 'order' }, () => order.run({}, {}))).resolves.toBe(
      12,
    );
    // Neither the run nor its steps start a span, and no duration is recorded.
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('records nothing without telemetry', async () => {
    const events = new Events(store);
    expect(
      await workflow(
        [
          new DataStep(
            'a',
            resolver(() => 1),
          ),
        ],
        { events },
      ).run({}, {}),
    ).toBe(1);
    expect(events.names()).toEqual(['workflow.started', 'step.started', 'step.completed', 'workflow.completed']);
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });

  function debugged(
    steps: IStep[],
    recording: RecordingDebugger,
    options: { params?: Schema; result?: WorkflowResultSpec } = {},
    id = 'order',
  ): Workflow {
    const params = options.params === undefined ? undefined : { schema: options.params };
    return new Workflow(id, store, new Events(store), {
      steps,
      params,
      result: options.result,
      debug: recording.handle('Workflow', id),
      source: at(10),
    });
  }

  // A connector that answers with what it was asked, or fails.
  const connector = (failure?: Error): IConnector => ({
    getId: () => 'hello',
    getDescription: () => undefined,
    getType: () => 'HttpConnector',
    getConfig: () => ({}),
    do: (request: unknown) =>
      failure === undefined ? Promise.resolve({ status: 200, body: request }) : Promise.reject(failure),
  });

  it('runs a workflow in a frame, with points at its start, before each step, and at its end', async () => {
    const recording = new RecordingDebugger();
    const order = debugged(
      [
        new DataStep(
          'stock',
          resolver(() => 3),
          { source: at(14) },
        ),
        new DataStep(
          'skipped',
          resolver(() => 'never'),
          { condition: resolver(() => false), source: at(16) },
        ),
        new DataStep(
          'price',
          resolver(({ state }) => (state as { stock: number }).stock * 4),
          { source: at(18) },
        ),
      ],
      recording,
      { params: object({ sku: { type: 'string' } }) },
    );
    expect(await order.run({ sku: 'A1' }, {})).toBe(12);

    expect(recording.frames.map(({ name, source, threadName }) => ({ name, source, threadName }))).toEqual([
      { name: 'Workflow(@order)', source: at(10), threadName: 'Workflow(@order)' },
    ]);
    expect(recording.trace()).toEqual([
      'start Workflow(@order)',
      'step Workflow(@order)',
      'step Workflow(@order)',
      'step Workflow(@order)',
      'end Workflow(@order)',
    ]);
    const [start, stock, skipped, price, end] = recording.points;
    expect(start).toMatchObject({ source: at(10), values: { params: { sku: 'A1' } } });
    expect(stock).toMatchObject({ source: at(14), values: { params: { sku: 'A1' }, state: {} } });
    expect(stock?.note).toBeUndefined();
    // A step that is skipped has its point too, which says so.
    expect(skipped).toMatchObject({
      source: at(16),
      values: { state: { stock: 3 } },
      note: 'skipped: its condition is false',
    });
    expect(price).toMatchObject({ source: at(18), values: { state: { stock: 3, skipped: null } } });
    expect(end).toMatchObject({
      values: { params: { sku: 'A1' }, state: { stock: 3, skipped: null, price: 12 }, result: 12 },
    });
    // No breakpoint pauses at the end, which reports no failure.
    expect(end?.source).toBeUndefined();
    expect(end?.error).toBeUndefined();
  });

  it('masks what the schemas mark sensitive in what its points expose (WF-024)', async () => {
    const recording = new RecordingDebugger();
    const login = debugged(
      [
        new DataStep(
          'token',
          resolver(() => ({ value: 't0ken', user: 'ada' })),
          { result: { schema: object({ value: { type: 'string', sensitive: true }, user: { type: 'string' } }) } },
        ),
        new DataStep(
          'done',
          resolver(() => 'ok'),
        ),
      ],
      recording,
      {
        params: object({ user: { type: 'string' }, password: { type: 'string', sensitive: true } }),
        result: {
          schema: object({ session: { type: 'string', sensitive: true } }),
          resolver: resolver(() => ({ session: 's3cret' })),
        },
      },
    );
    await login.run({ user: 'ada', password: 'hunter2' }, {});

    const params = { user: 'ada', password: '‹sensitive›' };
    const token = { value: '‹sensitive›', user: 'ada' };
    expect(recording.named('start')[0]?.values).toEqual({ params });
    expect(recording.named('step')[1]?.values).toEqual({ params, state: { token } });
    expect(recording.named('end')[0]?.values).toEqual({
      params,
      state: { token, done: 'ok' },
      result: { session: '‹sensitive›' },
    });
  });

  it('reports a failure once, at the innermost step that failed, and the end of the run with it', async () => {
    const recording = new RecordingDebugger();
    const failure = new TypeError('not a function');
    const order = debugged(
      [
        new DataStep(
          'first',
          resolver(() => 1),
          { source: at(12) },
        ),
        new BundleStep(
          'bundle',
          [
            new DataStep(
              'inner',
              resolver(() => {
                throw failure;
              }),
              { source: at(16) },
            ),
          ],
          resolver(({ state }) => state),
          { source: at(14) },
        ),
      ],
      recording,
    );
    await expect(order.run({}, {})).rejects.toBe(failure);

    expect(recording.trace()).toEqual([
      'start Workflow(@order)',
      'step Workflow(@order)',
      'step Workflow(@order)',
      'step BundleStep(bundle)',
      'failure BundleStep(bundle)',
      'end Workflow(@order)',
    ]);
    expect(recording.named('failure')).toHaveLength(1);
    expect(recording.named('failure')[0]).toMatchObject({
      source: at(16),
      error: failure,
      values: { params: {}, state: { first: 1 } },
    });
    expect(recording.named('end')[0]).toMatchObject({ error: failure, values: { params: {}, state: { first: 1 } } });
  });

  it("reports a failure outside the steps, of the run's Result, at its end", async () => {
    const recording = new RecordingDebugger();
    const order = debugged(
      [
        new DataStep(
          'a',
          resolver(() => 'text'),
        ),
      ],
      recording,
      { result: { schema: { type: 'integer' } } },
    );
    await expect(order.run({}, {})).rejects.toBeInstanceOf(WorkflowResultError);
    expect(recording.named('failure')).toEqual([]);
    expect(recording.named('end')[0]?.error).toBeInstanceOf(WorkflowResultError);
  });

  it("runs a bundle's steps in its frame, and each of a concurrent bundle's on a thread of its own", async () => {
    const recording = new RecordingDebugger();
    const order = debugged(
      [
        new BundleStep(
          'serial',
          [
            new DataStep(
              'a',
              resolver(() => 1),
            ),
          ],
          resolver(() => 'serial'),
          { source: at(12) },
        ),
        new BundleStep(
          'rates',
          [
            new DataStep(
              'eur',
              resolver(() => 1),
              { source: at(16) },
            ),
            new DataStep(
              'usd',
              resolver(() => 2),
              { source: at(18) },
            ),
          ],
          resolver(() => 'rates'),
          { concurrent: true, source: at(14) },
        ),
      ],
      recording,
    );
    expect(await order.run({}, {})).toBe('rates');

    expect(recording.frames.map(({ name, threadName, parent }) => [name, threadName, parent?.name])).toEqual([
      ['Workflow(@order)', 'Workflow(@order)', undefined],
      ['BundleStep(serial)', 'Workflow(@order)', 'Workflow(@order)'],
      ['BundleStep(rates)', 'Workflow(@order)', 'Workflow(@order)'],
      ['DataStep(eur)', 'Workflow(@order) › DataStep(eur)', 'BundleStep(rates)'],
      ['DataStep(usd)', 'Workflow(@order) › DataStep(usd)', 'BundleStep(rates)'],
    ]);
    expect(recording.frames[1]).toMatchObject({ source: at(12), concurrent: false });
    expect(recording.frames[3]).toMatchObject({ source: at(16), concurrent: true });
    const threadAt = (line: number) => recording.points.find((point) => point.source?.line === line)?.threadId;
    const run = recording.frames[0]?.threadId;
    expect(new Set([run, threadAt(16), threadAt(18)]).size).toBe(3);
    expect(threadAt(12)).toBe(run);
  });

  it('runs a workflow that a step calls in a frame held by the frame of the step', async () => {
    const recording = new RecordingDebugger();
    const inner = debugged(
      [
        new DataStep(
          'greeting',
          resolver(() => 'Hello'),
        ),
      ],
      recording,
      {},
      'inner',
    );
    await debugged([new WorkflowStep('call', inner, { source: at(12) })], recording).run({}, {});

    const [outer, called] = recording.frames;
    expect(called).toMatchObject({ name: 'Workflow(@inner)', parent: outer, threadId: outer?.threadId });
    expect(recording.trace()).toEqual([
      'start Workflow(@order)',
      'step Workflow(@order)',
      'start Workflow(@inner)',
      'step Workflow(@inner)',
      'end Workflow(@inner)',
      'end Workflow(@order)',
    ]);
  });

  it('calls a connector in a frame of its own, at the step, with its request and its response (WF-040)', async () => {
    const recording = new RecordingDebugger();
    const order = debugged(
      [new ConnectorStep('call', connector(), { options: resolver(() => ({ path: '/hi' })), source: at(12) })],
      recording,
    );
    expect(await order.run({}, {})).toEqual({ status: 200, body: { path: '/hi' } });

    const [run, call] = recording.frames;
    expect(call).toMatchObject({ name: 'HttpConnector(@hello)', source: at(12), parent: run });
    expect(recording.trace()).toEqual([
      'start Workflow(@order)',
      'step Workflow(@order)',
      'call HttpConnector(@hello)',
      'response HttpConnector(@hello)',
      'end Workflow(@order)',
    ]);
    // A breakpoint on the step pauses before it; the call's points are reached by stepping.
    expect(recording.named('call')[0]).toMatchObject({ values: { request: { path: '/hi' } } });
    expect(recording.named('call')[0]?.source).toBeUndefined();
    expect(recording.named('response')[0]?.values).toEqual({ response: { status: 200, body: { path: '/hi' } } });
  });

  it("reports the error of a connector's call that failed, and the step's failure after it", async () => {
    const recording = new RecordingDebugger();
    const failure = new Error('refused');
    await expect(
      debugged([new ConnectorStep('call', connector(failure), { source: at(12) })], recording).run({}, {}),
    ).rejects.toBe(failure);
    expect(recording.trace()).toEqual([
      'start Workflow(@order)',
      'step Workflow(@order)',
      'call HttpConnector(@hello)',
      'response HttpConnector(@hello)',
      'failure Workflow(@order)',
      'end Workflow(@order)',
    ]);
    expect(recording.named('response')[0]).toMatchObject({ values: {}, error: failure });
    expect(recording.named('failure')[0]).toMatchObject({ source: at(12), error: failure });
  });

  it('calls a connector without reporting anything when no runner is given', async () => {
    const step = new ConnectorStep('call', connector());
    expect(await step.run({ config: {}, params: {}, state: {} })).toEqual({
      kind: 'value',
      value: { status: 200, body: {} },
    });
  });

  it('pauses an execution at a point, while the others go on', async () => {
    const recording = new RecordingDebugger();
    const greet = debugged(
      [
        new DataStep(
          'hello',
          resolver(({ params }) => `Hello, ${(params as { name: string }).name}`),
          { source: at(12) },
        ),
      ],
      recording,
      { params: object({ name: { type: 'string' } }) },
    );
    recording.pauseAt(
      (point) => point.name === 'step' && (point.values.params as { name?: string } | undefined)?.name === 'Ada',
    );
    const ada = greet.run({ name: 'Ada' }, {});
    const bob = greet.run({ name: 'Bob' }, {});
    const paused = await recording.nextPause();
    expect(await bob).toBe('Hello, Bob');
    expect(paused.source).toEqual(at(12));
    recording.resume(paused);
    expect(await ada).toBe('Hello, Ada');
  });

  it('builds nothing for its points while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    const order = debugged(
      [
        new DataStep(
          'a',
          resolver(() => 1),
        ),
        new ConnectorStep('call', connector()),
        new BundleStep(
          'bundle',
          [
            new DataStep(
              'b',
              resolver(() => {
                throw new Error('no');
              }),
            ),
          ],
          resolver(() => 2),
        ),
      ],
      recording,
    );
    await expect(order.run({}, {})).rejects.toThrow('no');
    expect(recording.points).toEqual([]);
  });
});

describe('SwitchStep', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  // A case's step, which has no id: its value is the switch's.
  const gives = (value: unknown, options: { condition?: IResolver; result?: Schema } = {}) =>
    new DataStep(
      undefined as unknown as string,
      resolver(() => value),
      {
        condition: options.condition,
        result: options.result === undefined ? undefined : { schema: options.result },
      },
    );
  const all = new DataStep(
    'after',
    resolver(({ state }) => ({ ...(state as object) })),
  );
  // A switch on `params.tier`: premium for gold or platinum, silver by its
  // position, and a default unless `fallback` is null.
  const pricing = (fallback: SwitchCase | null = new SwitchCase(undefined, gives(10)), result?: Schema) =>
    new SwitchStep(
      'price',
      resolver(({ config }) => (config as { tier?: unknown }).tier),
      [
        new SwitchCase('premium', [gives(30)], { oneOf: ['gold', 'platinum'] }),
        new SwitchCase(undefined, [gives(20)], { equals: 'silver' }),
      ],
      { default: fallback ?? undefined, result: result === undefined ? undefined : { schema: result } },
    );

  it("stores the value of the first case that matches under its own id, and nothing of the case's step", async () => {
    const run = (tier: unknown) => workflow([pricing(), all]).run({}, { tier });
    await expect(run('platinum')).resolves.toEqual({ price: 30 });
    await expect(run('silver')).resolves.toEqual({ price: 20 });
    await expect(run('bronze')).resolves.toEqual({ price: 10 });
  });

  it('matches as === does, and undefined as null', async () => {
    const step = new SwitchStep(
      'kind',
      resolver(({ config }) => (config as { value?: unknown }).value),
      [
        new SwitchCase('one', [gives('number')], { equals: 1 }),
        new SwitchCase('text', [gives('text')], { equals: '1' }),
        new SwitchCase('none', [gives('null')], { equals: null }),
      ],
      { default: new SwitchCase(undefined, [gives('other')]) },
    );
    const run = (value: unknown) => workflow([step]).run({}, value === undefined ? {} : { value });
    await expect(run(1)).resolves.toBe('number');
    await expect(run('1')).resolves.toBe('text');
    await expect(run(null)).resolves.toBe('null');
    await expect(run(undefined)).resolves.toBe('null');
    await expect(run(true)).resolves.toBe('other');
  });

  it("stores null, unchecked by its Result, when nothing matches and it has no Default, and that is the workflow's result", async () => {
    await expect(workflow([pricing(null, { type: 'integer' }), all]).run({}, { tier: 'none' })).resolves.toEqual({
      price: null,
    });
    await expect(workflow([pricing(null, { type: 'integer' })]).run({}, { tier: 'none' })).resolves.toBeNull();
    // A value a case's step gives is checked.
    await expect(workflow([pricing(null, { type: 'string' })]).run({}, { tier: 'gold' })).rejects.toMatchObject({
      code: 'WORKFLOW_STEP_INVALID_RESULT',
      stepId: 'price',
    });
  });

  it("stores null when the case's step is skipped or stores nothing", async () => {
    const step = (inner: IStep) =>
      new SwitchStep(
        'pick',
        resolver(() => 'a'),
        [new SwitchCase(undefined, [inner], { equals: 'a' })],
        { result: { schema: { type: 'integer' } } },
      );
    await expect(workflow([step(gives(1, { condition: resolver(() => false) })), all]).run({}, {})).resolves.toEqual({
      pick: null,
    });
    const log = new LogStep(undefined as unknown as string, noted, new Events(store));
    await expect(workflow([step(log), all]).run({}, {})).resolves.toEqual({ pick: null });
  });

  it("ends the workflow when the case's step halts", async () => {
    const ran = jest.fn(() => 'ran');
    const step = new SwitchStep(
      'gate',
      resolver(() => 'closed'),
      [
        new SwitchCase('closed', [new HaltStep(undefined as unknown as string, { resolver: resolver(() => 'shut') })], {
          equals: 'closed',
        }),
      ],
    );
    await expect(workflow([step, new DataStep('later', resolver(ran))]).run({}, {})).resolves.toBe('shut');
    expect(ran).not.toHaveBeenCalled();
  });

  it("fails as the switch when the case's step fails, or its value or its step's condition can't be told", async () => {
    const failure = new Error('no such field');
    const failing = new DataStep(
      undefined as unknown as string,
      resolver(() => {
        throw failure;
      }),
    );
    const events = new Events(store);
    const run = workflow(
      [
        new SwitchStep(
          'pick',
          resolver(() => 'a'),
          [new SwitchCase(undefined, [failing], { equals: 'a' })],
        ),
      ],
      { events },
    ).run({}, {});
    await expect(run).rejects.toBe(failure);
    expect(events.names()).toEqual(['workflow.started', 'step.started', 'step.failed', 'workflow.failed']);
    expect(events.emitted.at(-1)).toMatchObject({ data: { step: 'pick' } });

    // The value is evaluated before the switch starts, as a condition is.
    const unknown = new Events(store);
    const before = workflow(
      [
        new SwitchStep('pick', { resolve: () => Promise.reject(failure) }, [
          new SwitchCase('a', [gives(1)], { equals: 1 }),
        ]),
      ],
      { events: unknown },
    ).run({}, {});
    await expect(before).rejects.toBe(failure);
    expect(unknown.names()).toEqual(['workflow.started', 'step.failed', 'workflow.failed']);

    const condition = workflow([
      new SwitchStep(
        'pick',
        resolver(() => 'a'),
        [new SwitchCase(undefined, [gives(1, { condition: resolver(() => 'yes') })], { equals: 'a' })],
      ),
    ]).run({}, {});
    await expect(condition).rejects.toThrow("The condition of step 'pick' must give true or false, not text");
  });

  it("says which case runs in its step.started, and runs the case's step in its own scope, without events of its own", async () => {
    const events = new Events(store);
    const log = new LogStep(undefined as unknown as string, noted, events, { logLevel: 'trace' });
    const step = (value: unknown) =>
      new SwitchStep(
        'pick',
        resolver(() => value),
        [new SwitchCase('logged', [log], { equals: 'log' }), new SwitchCase(undefined, [gives(1)], { equals: 'one' })],
        value === 'none' ? {} : { default: new SwitchCase(undefined, [gives(0)]) },
      );
    for (const value of ['log', 'one', 'other', 'none']) {
      await workflow([step(value)], { events }).run({}, {});
    }
    const started = events.emitted.filter(({ name }) => name === 'step.started').map(({ data }) => data);
    expect(started).toEqual([
      { type: 'SwitchStep', case: 'logged' },
      { type: 'SwitchStep', case: '1' },
      { type: 'SwitchStep', case: 'default' },
      { type: 'SwitchStep' },
    ]);
    // The log step's record has the switch's id, and its own log level.
    expect(events.emitted.find(({ name }) => name === 'outcome.logged')?.context).toMatchObject({
      stepId: 'pick',
      logLevel: LogLevel.TRACE,
    });
    expect(
      events.emitted.filter(({ name }) => name.startsWith('step.')).every(({ context }) => context.stepId === 'pick'),
    ).toBe(true);
  });

  it("names the case in its span, and gives the case's steps as its own, whose schemas the workflow checks", async () => {
    const telemetry = new RecordingTelemetry();
    const order = new Workflow('order', store, new Events(store), {
      steps: [pricing()],
      telemetry: telemetry.handle('Workflow', 'order'),
    });
    await order.run({}, { tier: 'gold' });
    expect(telemetry.named('SwitchStep(price)')[0]?.attributes).toMatchObject({
      'tessere.step.id': 'price',
      'tessere.step.case': 'premium',
    });

    expect(pricing().getSteps()).toHaveLength(3);
    expect(() =>
      workflow([pricing(new SwitchCase(undefined, gives(0, { result: { type: 'nope' } as unknown as Schema })))]),
    ).toThrow('The Result schema of a DataStep');
  });

  it("runs only the case it chose in a span beneath its own, named as the script writes it, and the case's step in it", async () => {
    const telemetry = new RecordingTelemetry();
    const order = (step: IStep) =>
      new Workflow('order', store, new Events(store), {
        steps: [step],
        telemetry: telemetry.handle('Workflow', 'order'),
      });
    // The spans of the run's switch, as a tree.
    const tree = (span: RecordedSpan | undefined): unknown[] =>
      span === undefined
        ? []
        : telemetry.childrenOf(span).map((child) => {
            const children = tree(child);
            return children.length === 0 ? child.name : [child.name, children];
          });
    const spans = async (step: IStep, tier: unknown) => {
      telemetry.spans.length = 0;
      await order(step).run({}, { tier });
      return tree(telemetry.named('Workflow(@order)')[0]);
    };
    await expect(spans(pricing(), 'gold')).resolves.toEqual([['SwitchStep(price)', [['Case(premium)', ['DataStep']]]]]);
    await expect(spans(pricing(), 'silver')).resolves.toEqual([['SwitchStep(price)', [['Case', ['DataStep']]]]]);
    await expect(spans(pricing(), 'bronze')).resolves.toEqual([['SwitchStep(price)', [['Default', ['DataStep']]]]]);
    // Without a case that matches, nothing runs inside it.
    await expect(spans(pricing(null), 'bronze')).resolves.toEqual(['SwitchStep(price)']);

    const placed = new SwitchStep(
      'price',
      resolver(() => 'gold'),
      [
        new SwitchCase(
          'premium',
          [
            new DataStep(
              undefined as unknown as string,
              resolver(() => 30),
              { condition: resolver(() => false), source: at(16) },
            ),
          ],
          { equals: 'gold', source: at(14) },
        ),
      ],
      { source: at(12) },
    );
    await expect(spans(placed, 'gold')).resolves.toEqual([['SwitchStep(price)', [['Case(premium)', ['DataStep']]]]]);
    expect(telemetry.named('Case(premium)')[0]).toMatchObject({
      kind: 'internal',
      attributes: {
        'tessere.component.type': 'Workflow',
        'tessere.component.id': 'order',
        'tessere.block.type': 'Case',
        'tessere.block.id': 'premium',
        'code.file.path': 'index.tess',
        'code.line.number': 15,
      },
      failure: undefined,
    });
    // The case's step is in the switch's scope, and its condition was false.
    expect(telemetry.named('DataStep')[0]).toMatchObject({
      attributes: {
        'tessere.component.type': 'Workflow',
        'tessere.component.id': 'order',
        'tessere.block.type': 'DataStep',
        'tessere.step.id': 'price',
        'tessere.workflow.id': 'order',
        'tessere.condition': false,
        'code.line.number': 17,
      },
      failure: undefined,
    });
    expect(telemetry.named('DataStep')[0]?.attributes).not.toHaveProperty('tessere.block.id');
  });

  it("fails the spans of the case and the switch with the error of the case's step", async () => {
    const telemetry = new RecordingTelemetry();
    const failure = new TypeError('no price');
    const step = new SwitchStep(
      'price',
      resolver(() => 'gold'),
      [
        new SwitchCase(
          'premium',
          [
            new DataStep(
              undefined as unknown as string,
              resolver(() => {
                throw failure;
              }),
            ),
          ],
          { equals: 'gold' },
        ),
      ],
    );
    await expect(
      new Workflow('order', store, new Events(store), {
        steps: [step],
        telemetry: telemetry.handle('Workflow', 'order'),
      }).run({}, {}),
    ).rejects.toBe(failure);
    expect(telemetry.spans.map(({ name, failure: failed }) => [name, failed])).toEqual(
      ['Workflow(@order)', 'SwitchStep(price)', 'Case(premium)', 'DataStep'].map((name) => [
        name,
        { type: 'TypeError', message: 'no price' },
      ]),
    );
  });

  it('runs the step of the case it chose in a frame of its own, and shows the case at its point', async () => {
    const recording = new RecordingDebugger();
    const order = new Workflow('order', store, new Events(store), {
      steps: [
        new SwitchStep(
          'price',
          resolver(() => 'silver'),
          [
            new SwitchCase('premium', [gives(30)], { equals: 'gold', source: at(14) }),
            new SwitchCase(
              undefined,
              [
                new DataStep(
                  undefined as unknown as string,
                  resolver(() => 20),
                  { source: at(18) },
                ),
              ],
              { equals: 'silver', source: at(16) },
            ),
          ],
          { source: at(12) },
        ),
      ],
      debug: recording.handle('Workflow', 'order'),
      source: at(10),
    });
    expect(await order.run({}, {})).toBe(20);
    expect(recording.frames.map(({ name, source, parent }) => [name, source, parent?.name])).toEqual([
      ['Workflow(@order)', at(10), undefined],
      ['SwitchStep(price) › Case 1', at(16), 'Workflow(@order)'],
    ]);
    expect(recording.trace()).toEqual([
      'start Workflow(@order)',
      'step Workflow(@order)',
      'step SwitchStep(price) › Case 1',
      'end Workflow(@order)',
    ]);
    expect(recording.named('step')[0]).toMatchObject({ source: at(12), values: { case: '1' } });
    expect(recording.named('step')[1]).toMatchObject({ source: at(18) });
  });

  it('takes exactly one step, and equals or oneOf, not both', () => {
    expect(() => new SwitchCase(undefined, [])).toThrow('A case of a switch runs exactly one step, not 0');
    expect(() => new SwitchCase(undefined, [gives(1), gives(2)])).toThrow('exactly one step, not 2');
    expect(() => new SwitchCase(undefined, [gives(1)], { equals: 1, oneOf: [2] })).toThrow('either equals or oneOf');
    const step = gives(1);
    expect(new SwitchCase('a', step).getStep()).toBe(step);
    expect(step.getId()).toBe('');
  });
});

describe('ForEachStep', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  // The id of a step written without one: its values are the for-each's.
  const none = undefined as unknown as string;
  // The step a for-each runs for each item, which gives what `read` gives.
  const each = (
    read: (context: ExpressionContext) => unknown,
    options: { condition?: IResolver; result?: Schema; source?: ReturnType<typeof at> } = {},
  ) =>
    new DataStep(
      none,
      { resolve: (context) => Promise.resolve(read(context)) },
      {
        condition: options.condition,
        result: options.result === undefined ? undefined : { schema: options.result },
        source: options.source,
      },
    );
  const users = (list: unknown, step: IStep, options: ForEachStepOptions = {}) =>
    new ForEachStep(
      'users',
      resolver(() => list),
      [step],
      options,
    );
  const all = new DataStep(
    'after',
    resolver(({ state }) => ({ ...(state as object) })),
  );
  // A promise that a test resolves when it chooses.
  const gate = () => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open };
  };
  // Lets every run go as far as it can without a gate.
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  it('stores the values of its runs in the order of the list, each reading its item, its index and the state before it', async () => {
    const ids = new DataStep(
      'ids',
      resolver(() => [7, 8, 9]),
    );
    const step = new ForEachStep(
      'users',
      resolver(({ state }) => (state as { ids: unknown }).ids),
      [each(({ item, index, state }) => `${String(index)}:${String(item)}:${Object.keys(state as object).join()}`)],
    );
    await expect(workflow([ids, step, all]).run({}, {})).resolves.toEqual({
      ids: [7, 8, 9],
      users: ['0:7:ids', '1:8:ids', '2:9:ids'],
    });
    // An empty list runs nothing, and is the workflow's result.
    const ran = jest.fn(() => 1);
    await expect(workflow([users([], each(ran))]).run({}, {})).resolves.toEqual([]);
    expect(ran).not.toHaveBeenCalled();
  });

  it('runs at most concurrency items at once, each next one starting as a run ends, in the order of the list', async () => {
    const started: number[] = [];
    const gates = [0, 1, 2, 3, 4].map(gate);
    const step = (concurrency: number) =>
      users(
        [10, 11, 12, 13, 14],
        each(async ({ item, index }) => {
          started.push(index as number);
          await gates[index as number]?.promise;
          return item;
        }),
        { concurrency },
      );
    const run = workflow([step(2)]).run({}, {});
    await settle();
    expect(started).toEqual([0, 1]);
    gates[1]?.open();
    await settle();
    expect(started).toEqual([0, 1, 2]);
    gates[2]?.open();
    await settle();
    expect(started).toEqual([0, 1, 2, 3]);
    for (const each of gates) {
      each.open();
    }
    // In the order of the list, whichever ended first.
    await expect(run).resolves.toEqual([10, 11, 12, 13, 14]);

    // One at a time by default.
    started.length = 0;
    const one = workflow([
      users(
        [1, 2],
        each(({ index }) => started.push(index as number)),
      ),
    ]).run({}, {});
    await expect(one).resolves.toEqual([1, 2]);
    expect(started).toEqual([0, 1]);
  });

  it('gives null for a run whose step is skipped, and stores nothing when its step never stores a value', async () => {
    const odd = each(({ item }) => item, { condition: resolver(({ item }) => (item as number) % 2 === 1) });
    await expect(workflow([users([1, 2, 3], odd), all]).run({}, {})).resolves.toEqual({ users: [1, null, 3] });

    const events = new Events(store);
    const log = new LogStep(
      none,
      resolver(({ item }) => `User ${String(item)}`),
      events,
    );
    const before = new DataStep(
      'before',
      resolver(() => 'kept'),
    );
    await expect(workflow([before, users([1, 2], log)], { events }).run({}, {})).resolves.toBe('kept');
    expect(events.emitted.filter(({ name }) => name === 'outcome.logged').map(({ message }) => message)).toEqual([
      'User 1',
      'User 2',
    ]);
    // Skipped, it stores nothing either, else null.
    const skipped = (step: IStep) => users([1], step, { condition: resolver(() => false) });
    await expect(workflow([skipped(log), all]).run({}, {})).resolves.toEqual({});
    await expect(workflow([skipped(each(() => 1)), all]).run({}, {})).resolves.toEqual({ users: null });
  });

  it('checks every item against Item, with its defaults applied, before any of them runs', async () => {
    const ran = jest.fn(({ item }: ExpressionContext) => item);
    const item = object({ id: { type: 'integer' }, name: { type: 'string', default: 'anon' } }, ['name']);
    const step = (list: unknown) => users(list, each(ran), { item: { schema: item } });
    await expect(workflow([step([{ id: 1 }, { id: 2, name: 'Bo' }])]).run({}, {})).resolves.toEqual([
      { id: 1, name: 'anon' },
      { id: 2, name: 'Bo' },
    ]);
    ran.mockClear();
    const events = new Events(store);
    const bad = workflow([step([{ id: 1 }, { id: 'two' }, 3])], { events }).run({}, {});
    await expect(bad).rejects.toBeInstanceOf(ForEachStepError);
    await expect(bad).rejects.toMatchObject({
      code: 'WORKFLOW_INVALID_COLLECTION',
      stepId: 'users',
      problems: [{ path: '[1].id' }, { path: '[2]' }],
    });
    expect(ran).not.toHaveBeenCalled();
    // No item's run failed it.
    expect(events.emitted.find(({ name }) => name === 'step.failed')?.data).not.toHaveProperty('index');

    for (const list of [{ id: 1 }, 'text', null]) {
      await expect(workflow([users(list, each(ran))]).run({}, {})).rejects.toThrow(
        "The collection of step 'users' is not valid: The collection must be a list",
      );
    }
  });

  it("checks each run's value against its step's Result, and the list against its own", async () => {
    const step = (result: Schema, list: Schema) =>
      users(
        [1, 2],
        each(({ item }) => item, { result }),
        { result: { schema: list } },
      );
    await expect(
      workflow([step({ type: 'integer' }, { type: 'array', items: { type: 'integer' } })]).run({}, {}),
    ).resolves.toEqual([1, 2]);
    const integers: Schema = { type: 'array', items: { type: 'integer' } };
    for (const failing of [
      step({ type: 'string' }, integers),
      step({ type: 'integer' }, { ...integers, maxItems: 1 }),
    ]) {
      await expect(workflow([failing]).run({}, {})).rejects.toMatchObject({
        code: 'WORKFLOW_STEP_INVALID_RESULT',
        stepId: 'users',
      });
    }
    // The workflow refuses its step's schema that is not valid when it is built.
    expect(() =>
      workflow([
        users(
          [],
          each(() => 1, { result: { type: 'nope' } as unknown as Schema }),
        ),
      ]),
    ).toThrow('The Result schema of a DataStep');
  });

  it('fails at once when a run fails, starts no item after it, and says which item in its step.failed', async () => {
    const failure = new Error('no such user');
    const started: number[] = [];
    const first = gate();
    const step = users(
      [0, 1, 2, 3],
      each(async ({ index }) => {
        started.push(index as number);
        if (index === 1) {
          throw failure;
        }
        await first.promise;
        return index;
      }),
      { concurrency: 2 },
    );
    const events = new Events(store);
    await expect(workflow([step], { events }).run({}, {})).rejects.toBe(failure);
    // The first item is still running, and no item starts after it ends.
    expect(started).toEqual([0, 1]);
    first.open();
    await settle();
    expect(started).toEqual([0, 1]);
    expect(events.names()).toEqual(['workflow.started', 'step.started', 'step.failed', 'workflow.failed']);
    const failed = events.emitted.find(({ name }) => name === 'step.failed');
    expect(failed).toMatchObject({
      data: { index: 1, error: { message: 'no such user' } },
      context: { stepId: 'users' },
    });
    expect(failed?.context.index).toBeUndefined();
    expect(events.emitted.at(-1)).toMatchObject({ data: { step: 'users' } });
  });

  it('ends the workflow with the first halt in the order of the list, once the runs in flight end, starting no item after it', async () => {
    const started: number[] = [];
    const gates = [0, 1, 2].map(gate);
    const halt = new HaltStep(none, {
      resolver: resolver(({ item }) => `stopped at ${String(item)}`),
      condition: {
        resolve: async ({ index }) => {
          started.push(index as number);
          await gates[index as number]?.promise;
          return index === 1 || index === 2;
        },
      },
    });
    const later = jest.fn(() => 'later');
    let ended = false;
    const run = workflow([users([0, 1, 2, 3, 4], halt, { concurrency: 3 }), new DataStep('later', resolver(later))])
      .run({}, {})
      .finally(() => {
        ended = true;
      });
    await settle();
    expect(started).toEqual([0, 1, 2]);
    gates[2]?.open();
    await settle();
    gates[1]?.open();
    await settle();
    // The first item is still running.
    expect(ended).toBe(false);
    gates[0]?.open();
    await expect(run).resolves.toBe('stopped at 1');
    expect(started).toEqual([0, 1, 2]);
    expect(later).not.toHaveBeenCalled();
  });

  it('runs each item in the scope of the for-each with its index, which what the run runs carries, and a workflow it runs does not', async () => {
    const events = new Events(store);
    const bundle = new BundleStep(
      none,
      [
        new LogStep(
          'note',
          resolver(({ item }) => `User ${String(item)}`),
          events,
        ),
      ],
      resolver(({ item }) => item),
    );
    const inner = new Workflow('inner', store, events, {
      steps: [new LogStep('inside', noted, events)],
    });
    const call = new WorkflowStep('call', inner);
    await expect(
      workflow(
        [
          users(['a', 'b'], bundle),
          new ForEachStep(
            'calls',
            resolver(() => ['c']),
            [
              new BundleStep(
                none,
                [call],
                resolver(() => 'called'),
              ),
            ],
          ),
        ],
        { events },
      ).run({}, {}),
    ).resolves.toEqual(['called']);
    const where = (name: string) =>
      events.emitted
        .filter((event) => event.name === name)
        .map(({ context }) => [context.workflowId, context.stepId, context.index]);
    expect(where('outcome.logged')).toEqual([
      ['greet', 'note', 0],
      ['greet', 'note', 1],
      ['inner', 'inside', undefined],
    ]);
    expect(where('step.started')).toEqual([
      ['greet', 'users', undefined],
      ['greet', 'note', 0],
      ['greet', 'note', 1],
      ['greet', 'calls', undefined],
      ['greet', 'call', 0],
      ['inner', 'inside', undefined],
    ]);
  });

  it("runs each item in the span of its step, beneath the for-each's, named for the step, with its index", async () => {
    const telemetry = new RecordingTelemetry();
    const failure = new Error('no such user');
    const order = (step: IStep) =>
      new Workflow('order', store, new Events(store), {
        steps: [step],
        telemetry: telemetry.handle('Workflow', 'order'),
      });
    await order(
      users(
        ['a', 'b'],
        each(({ item }) => item, { source: at(14), condition: resolver(({ index }) => index === 0) }),
      ),
    ).run({}, {});
    const [forEach] = telemetry.named('ForEachStep(users)');
    if (forEach === undefined) {
      throw new Error('The for-each step has no span');
    }
    // The index is an attribute, never part of the name; the second item's
    // step was skipped, which its span says.
    expect(
      telemetry
        .childrenOf(forEach)
        .map(({ name, attributes }) => [name, attributes['tessere.step.index'], attributes['tessere.condition']]),
    ).toEqual([
      ['DataStep', 0, true],
      ['DataStep', 1, false],
    ]);
    expect(telemetry.named('DataStep')[0]).toMatchObject({
      kind: 'internal',
      attributes: {
        'tessere.block.type': 'DataStep',
        'tessere.step.id': 'users',
        'tessere.workflow.id': 'order',
        'code.file.path': 'index.tess',
        'code.line.number': 15,
      },
    });
    expect(telemetry.spans.every(({ endTime, failure: failed }) => endTime !== undefined && failed === undefined)).toBe(
      true,
    );

    telemetry.spans.length = 0;
    await expect(
      order(
        users(
          ['a'],
          each(() => {
            throw failure;
          }),
        ),
      ).run({}, {}),
    ).rejects.toBe(failure);
    expect(telemetry.named('DataStep')[0]?.failure).toMatchObject({ message: 'no such user' });
    expect(telemetry.named('ForEachStep(users)')[0]?.failure).toMatchObject({ message: 'no such user' });
  });

  it('runs each item in a frame of its own, whose points show the item, masked by Item, and its index', async () => {
    const recording = new RecordingDebugger();
    const card = object({ card: { type: 'string', sensitive: true }, amount: { type: 'number' } });
    const bundle = new BundleStep(
      none,
      [
        new DataStep(
          'charge',
          resolver(({ item }) => (item as { amount: number }).amount),
          { source: at(18) },
        ),
      ],
      resolver(({ state }) => (state as { charge: number }).charge),
      { source: at(16) },
    );
    const order = new Workflow('order', store, new Events(store), {
      steps: [
        new ForEachStep(
          'charges',
          resolver(() => [
            { card: '4111', amount: 5 },
            { card: '5500', amount: 7 },
          ]),
          [bundle],
          { item: { schema: card }, source: at(12) },
        ),
      ],
      debug: recording.handle('Workflow', 'order'),
      source: at(10),
    });
    expect(await order.run({}, {})).toEqual([5, 7]);
    expect(
      recording.frames.map(({ name, source, parent, concurrent }) => [name, source, parent?.name, concurrent]),
    ).toEqual([
      ['Workflow(@order)', at(10), undefined, false],
      ['ForEachStep(charges) › Item 0', at(16), 'Workflow(@order)', false],
      ['BundleStep', at(16), 'ForEachStep(charges) › Item 0', false],
      ['ForEachStep(charges) › Item 1', at(16), 'Workflow(@order)', false],
      ['BundleStep', at(16), 'ForEachStep(charges) › Item 1', false],
    ]);
    expect(recording.trace()).toEqual([
      'start Workflow(@order)',
      'step Workflow(@order)',
      'step ForEachStep(charges) › Item 0',
      'step BundleStep',
      'step ForEachStep(charges) › Item 1',
      'step BundleStep',
      'end Workflow(@order)',
    ]);
    const [forEach, first, charge] = recording.named('step');
    expect(forEach).toMatchObject({ source: at(12) });
    expect(forEach?.values).not.toHaveProperty('item');
    expect(first).toMatchObject({ source: at(16), values: { item: { card: SENSITIVE_MASK, amount: 5 }, index: 0 } });
    expect(charge).toMatchObject({ source: at(18), values: { item: { card: SENSITIVE_MASK, amount: 5 }, index: 0 } });

    // Runs that overlap run on threads of their own.
    const concurrent = new RecordingDebugger();
    await new Workflow('order', store, new Events(store), {
      steps: [
        users(
          [1, 2],
          each(({ item }) => item),
          { concurrency: 2 },
        ),
      ],
      debug: concurrent.handle('Workflow', 'order'),
    }).run({}, {});
    const items = concurrent.frames.filter(({ name }) => name.startsWith('ForEachStep(users)'));
    expect(items.map(({ name, concurrent }) => [name, concurrent])).toEqual([
      ['ForEachStep(users) › Item 0', true],
      ['ForEachStep(users) › Item 1', true],
    ]);
    expect(new Set(items.map(({ threadId }) => threadId)).size).toBe(2);
    expect(concurrent.named('step').map(({ values }) => values.item)).toEqual([undefined, 1, 2]);
  });

  it('runs a step inside it alone with the item and index a test gives, the item checked against Item', async () => {
    const label = new DataStep(
      'label',
      resolver(({ item, index }) => `${String(index)}:${JSON.stringify(item)}`),
    );
    const item = object({ id: { type: 'integer' }, role: { type: 'string', default: 'user' } }, ['role']);
    const flow = workflow([
      users(
        [],
        new BundleStep(
          none,
          [label],
          resolver(() => null),
        ),
        { item: { schema: item } },
      ),
      new DataStep(
        'after',
        resolver(() => 1),
      ),
    ]);
    await expect(flow.runStep('label', {}, {}, {}, { item: { id: 7 }, index: 3 })).resolves.toEqual({
      kind: 'completed',
      value: '3:{"id":7,"role":"user"}',
    });
    await expect(flow.runStep('label', {}, {}, {})).resolves.toEqual({ kind: 'completed', value: '0:null' });
    await expect(flow.runStep('label', {}, {}, {}, { item: { id: 'x' } })).resolves.toMatchObject({
      kind: 'failed',
      error: {
        code: 'WORKFLOW_INVALID_COLLECTION',
        message: "The collection of step 'users' is not valid: id must be an integer",
      },
    });
    await expect(flow.runStep('after', {}, {}, {}, { index: 1 })).resolves.toMatchObject({
      kind: 'failed',
      error: {
        message: "The step 'after' of workflow 'greet' is not inside a ForEachStep, so it reads no item or index",
      },
    });
  });

  it('takes exactly one step, and a whole number of at least 1 as its concurrency', () => {
    const list = resolver(() => []);
    expect(() => new ForEachStep('users', list, [])).toThrow('A for-each step runs exactly one step, not 0');
    expect(() => new ForEachStep('users', list, [each(() => 1), each(() => 2)])).toThrow('exactly one step, not 2');
    for (const concurrency of [0, 1.5, -1]) {
      expect(
        () =>
          new ForEachStep(
            'users',
            list,
            each(() => 1),
            { concurrency },
          ),
      ).toThrow(`The concurrency of step 'users' must be a whole number of at least 1, not ${String(concurrency)}`);
    }
    const step = each(() => 1, { result: { type: 'integer' } });
    const forEach = new ForEachStep('users', list, step, { concurrency: 4 });
    expect(forEach.getSteps()).toEqual([step]);
    expect(forEach.getStep()).toBe(step);
    expect(forEach.getConcurrency()).toBe(4);
    expect(forEach.getItem()).toBeUndefined();
    expect(forEach.storesValue()).toBe(true);
    expect(forEach.getCalledResult()).toEqual({ type: 'array', items: { type: 'integer' } });
    expect(
      new ForEachStep(
        'users',
        list,
        each(() => 1),
      ).getCalledResult(),
    ).toBeUndefined();
    expect(step.getId()).toBe('');
  });

  it("leaves what its step's Result marks sensitive out of its step.completed", async () => {
    const events = new Events(store);
    await workflow(
      [
        users(
          ['secret'],
          each(({ item }) => item, { result: { type: 'string', sensitive: true } }),
        ),
      ],
      {
        events,
      },
    ).run({}, {});
    const completed = events.emitted.find(({ name }) => name === 'step.completed');
    expect(JSON.stringify(completed?.data)).not.toContain('secret');
  });
});

describe('detail in traces (OBS-013, OBS-014)', () => {
  const where = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 6 });

  // A resolver of an expression of the script, which says what it reads, as
  // the runtime's builder gives it.
  function reading(
    reads: string[] | undefined,
    read: (context: ExpressionContext) => unknown,
    options: { readsComplete?: boolean; line?: number } = {},
  ): IResolver {
    return {
      resolve: (context) => Promise.resolve(read(context)),
      origin: { expression: (reads ?? []).join(' + '), location: where(options.line ?? 20) },
      ...(reads === undefined ? {} : { reads, readsComplete: options.readsComplete ?? true }),
    };
  }

  // A resolver of a literal or a template, as the runtime's builder gives
  // it: with no origin, and what its expressions read.
  function written(reads: string[], read: (context: ExpressionContext) => unknown): IResolver {
    return { resolve: (context) => Promise.resolve(read(context)), reads, readsComplete: true };
  }

  const login = object({ user: { type: 'string' }, password: { type: 'string', sensitive: true } });
  const params = object({ id: { type: 'integer' }, card: { type: 'string', sensitive: true } }, ['card']);

  function traced(
    telemetry: RecordingTelemetry,
    steps: IStep[],
    options: {
      traced?: Record<string, IResolver>;
      result?: WorkflowResultSpec;
      events?: Events;
    } = {},
  ): Workflow {
    return new Workflow('order', store, options.events ?? new Events(store), {
      params: { schema: params },
      result: options.result,
      steps,
      traced: options.traced,
      telemetry: telemetry.handle('Workflow', 'order'),
    });
  }

  function attributesOf(telemetry: RecordingTelemetry, name: string): Record<string, unknown> {
    const [span] = telemetry.named(name);
    if (span === undefined) {
      throw new Error(`No span ${name}`);
    }
    return span.attributes;
  }

  describe('traced', () => {
    it("records a workflow's and its steps' values on their spans, each step reading its own value under its id", async () => {
      const telemetry = new RecordingTelemetry();
      const order = traced(
        telemetry,
        [
          new DataStep(
            'ask',
            resolver(() => ({ status: 500, body: 'no' })),
            {
              result: { schema: object({ status: { type: 'integer' }, body: { type: 'string' } }) },
              traced: {
                status: reading(['state.ask.status'], ({ state }) => (state as { ask: { status: number } }).ask.status),
                fixed: reading([], () => 'yes'),
              },
            },
          ),
        ],
        {
          traced: {
            order: reading(['params.id'], ({ params }) => (params as { id: number }).id),
            status: reading(['state.ask.status'], ({ state }) => (state as { ask: { status: number } }).ask.status),
            none: reading([], () => undefined),
          },
        },
      );
      await order.run({ id: 3 }, {});
      expect(attributesOf(telemetry, 'Workflow(@order)')).toMatchObject({
        'tessere.telemetry.order': 3,
        'tessere.telemetry.status': 500,
      });
      expect(attributesOf(telemetry, 'Workflow(@order)')).not.toHaveProperty('tessere.telemetry.none');
      expect(attributesOf(telemetry, 'DataStep(ask)')).toMatchObject({
        'tessere.telemetry.status': 500,
        'tessere.telemetry.fixed': 'yes',
      });
    });

    it('records the values of a step that failed, without a value of its own, and of the run that failed', async () => {
      const telemetry = new RecordingTelemetry();
      const own = jest.fn(({ state }: ExpressionContext) => (state as { ask?: { status: number } }).ask?.status);
      const order = traced(
        telemetry,
        [
          new DataStep(
            'ask',
            resolver(() => {
              throw new Error('refused');
            }),
            { traced: { status: reading(['state.ask.status'], own), id: reading(['params.id'], () => 3) } },
          ),
        ],
        { traced: { order: reading(['params.id'], ({ params }) => (params as { id: number }).id) } },
      );
      await expect(order.run({ id: 3 }, {})).rejects.toThrow('refused');
      expect(own).toHaveBeenCalledTimes(1);
      expect(attributesOf(telemetry, 'DataStep(ask)')).toMatchObject({ 'tessere.telemetry.id': 3 });
      expect(attributesOf(telemetry, 'DataStep(ask)')).not.toHaveProperty('tessere.telemetry.status');
      expect(attributesOf(telemetry, 'Workflow(@order)')).toMatchObject({ 'tessere.telemetry.order': 3 });
    });

    it('evaluates nothing for a step whose condition is false, a run whose parameters are refused, or while telemetry is off', async () => {
      const read = jest.fn(() => 1);
      const steps = () => [
        new DataStep(
          'skipped',
          resolver(() => 1),
          { condition: resolver(() => false), traced: { one: reading([], read) } },
        ),
      ];
      const telemetry = new RecordingTelemetry();
      await traced(telemetry, steps(), { traced: { one: reading([], read) } }).runWithState({ id: 'not a number' }, {});
      expect(read).not.toHaveBeenCalled();
      await traced(telemetry, steps()).run({ id: 1 }, {});
      expect(read).not.toHaveBeenCalled();
      expect(attributesOf(telemetry, 'DataStep(skipped)')).not.toHaveProperty('tessere.telemetry.one');

      const off = new RecordingTelemetry(false);
      await traced(off, steps(), { traced: { one: reading([], read) } }).run({ id: 1 }, {});
      expect(read).not.toHaveBeenCalled();
      expect(off.spans).toEqual([]);
    });

    it('records a value that reads what a schema marks sensitive, or may, as ‹sensitive›, whole', async () => {
      const telemetry = new RecordingTelemetry();
      const card = (context: ExpressionContext) => (context.params as { card?: string }).card;
      const order = traced(
        telemetry,
        [
          new DataStep(
            'login',
            resolver(() => ({ user: 'ada', password: 'hunter2' })),
            { result: { schema: login } },
          ),
          new ForEachStep(
            'cards',
            resolver(() => [{ number: '4111' }]),
            [
              new DataStep(
                undefined as unknown as string,
                resolver(() => 1),
                {
                  traced: {
                    number: reading(['item.number'], ({ item }) => (item as { number: string }).number),
                    index: reading(['index'], ({ index }) => index),
                  },
                },
              ),
            ],
            { item: { schema: object({ number: { type: 'string', sensitive: true } }) } },
          ),
        ],
        {
          traced: {
            card: reading(['params.card'], card),
            id: reading(['params.id'], ({ params }) => (params as { id: number }).id),
            password: reading(['state.login.password'], () => 'hunter2'),
            user: reading(['state.login.user'], () => 'ada'),
            login: reading(['state.login'], () => 'the whole login'),
            unknown: reading(['params'], () => 'all of it', { readsComplete: false }),
            code: resolver(() => 'order 3'),
            nothing: reading(['params.card'], () => undefined),
          },
        },
      );
      await order.run({ id: 3, card: '4111' }, {});
      expect(attributesOf(telemetry, 'Workflow(@order)')).toMatchObject({
        'tessere.telemetry.card': SENSITIVE_MASK,
        'tessere.telemetry.id': 3,
        'tessere.telemetry.password': SENSITIVE_MASK,
        'tessere.telemetry.user': 'ada',
        'tessere.telemetry.login': SENSITIVE_MASK,
        // Whose reads aren't known may read what is sensitive.
        'tessere.telemetry.unknown': SENSITIVE_MASK,
        'tessere.telemetry.code': SENSITIVE_MASK,
      });
      expect(attributesOf(telemetry, 'Workflow(@order)')).not.toHaveProperty('tessere.telemetry.nothing');
      expect(attributesOf(telemetry, 'DataStep')).toMatchObject({
        'tessere.telemetry.number': SENSITIVE_MASK,
        'tessere.telemetry.index': 0,
      });
    });

    it('records a literal, and a template that reads nothing sensitive, as they are, and masks a template that reads a sensitive value', async () => {
      const telemetry = new RecordingTelemetry();
      await traced(telemetry, [], {
        traced: {
          stage: written([], () => 'checkout'),
          label: written(['params.id'], ({ params }) => `order ${String((params as { id: number }).id)}`),
          card: written(['params.id', 'params.card'], () => 'order 3, card 4111'),
        },
      }).run({ id: 3, card: '4111' }, {});
      expect(attributesOf(telemetry, 'Workflow(@order)')).toMatchObject({
        'tessere.telemetry.stage': 'checkout',
        'tessere.telemetry.label': 'order 3',
        'tessere.telemetry.card': SENSITIVE_MASK,
      });
    });

    it('masks a value that no schema describes, where a schema of the workflow marks anything sensitive, since it may hold a copy', async () => {
      const telemetry = new RecordingTelemetry();
      const card = ({ params }: ExpressionContext) => (params as { card: string }).card;
      const order = traced(
        telemetry,
        [
          // No Result: its value may hold the card.
          new DataStep('copied', resolver(card)),
          new DataStep('described', resolver(card), { result: { schema: { type: 'string' } } }),
          // A Result of any, or with a part of any, doesn't say what it holds.
          new DataStep('anything', resolver(card), { result: { schema: { type: 'any' } } }),
          new DataStep(
            'detailed',
            resolver((context) => ({ id: 3, details: { card: card(context) } })),
            { result: { schema: object({ id: { type: 'integer' }, details: { type: 'any' } }) } },
          ),
          new ForEachStep(
            'cards',
            resolver((context) => [card(context)]),
            [
              new DataStep(
                undefined as unknown as string,
                resolver(() => 1),
                { traced: { item: reading(['item'], ({ item }) => item) } },
              ),
            ],
          ),
        ],
        {
          traced: {
            copied: reading(['state.copied'], ({ state }) => (state as { copied: string }).copied),
            described: reading(['state.described'], ({ state }) => (state as { described: string }).described),
            anything: reading(['state.anything'], ({ state }) => (state as { anything: string }).anything),
            details: reading(['state.detailed.details'], () => '{"card":"4111"}'),
            detailId: reading(['state.detailed.id'], () => 3),
            all: reading(['state'], () => 'every value'),
          },
        },
      );
      await order.run({ id: 3, card: '4111' }, {});
      expect(attributesOf(telemetry, 'Workflow(@order)')).toMatchObject({
        'tessere.telemetry.copied': SENSITIVE_MASK,
        // Its Result says what it holds: nothing sensitive.
        'tessere.telemetry.described': '4111',
        'tessere.telemetry.anything': SENSITIVE_MASK,
        'tessere.telemetry.details': SENSITIVE_MASK,
        'tessere.telemetry.detailId': 3,
        'tessere.telemetry.all': SENSITIVE_MASK,
      });
      expect(attributesOf(telemetry, 'DataStep')).toMatchObject({ 'tessere.telemetry.item': SENSITIVE_MASK });

      // Where no schema marks anything sensitive, nothing is masked.
      const plain = new RecordingTelemetry();
      await new Workflow('plain', store, new Events(store), {
        steps: [
          new DataStep(
            'a',
            resolver(() => 'shown'),
          ),
        ],
        traced: { a: reading(['state.a'], ({ state }) => (state as { a: string }).a) },
        telemetry: plain.handle('Workflow', 'plain'),
      }).run({}, {});
      expect(attributesOf(plain, 'Workflow(@plain)')).toMatchObject({ 'tessere.telemetry.a': 'shown' });
    });

    it('masks what a sub-workflow gives where one it calls, at any depth, holds anything sensitive, and says so to its callers', async () => {
      const telemetry = new RecordingTelemetry();
      const copy = (id: string) => ({
        schema: object({ data: { type: 'any' } }),
        resolver: resolver(({ state }) => ({ data: (state as Record<string, unknown>)[id] })),
      });
      // C marks the card sensitive; B returns a copy of it as data, which its
      // Result doesn't describe; A returns B's data in the same way.
      const c = new Workflow('c', store, new Events(store), {
        result: { schema: object({ card: { type: 'string', sensitive: true } }) },
        steps: [
          new DataStep(
            'card',
            resolver(() => ({ card: '4111' })),
          ),
        ],
      });
      const b = new Workflow('b', store, new Events(store), {
        result: copy('callC'),
        steps: [new WorkflowStep('callC', c)],
      });
      const a = new Workflow('a', store, new Events(store), {
        result: copy('callB'),
        steps: [new WorkflowStep('callB', b)],
        traced: { data: reading(['state.callB.data'], () => '4111') },
        telemetry: telemetry.handle('Workflow', 'a'),
      });
      expect(b.getSignature().holdsSensitive).toBe(true);
      expect(a.getSignature().holdsSensitive).toBe(true);
      await a.run({}, {});
      expect(attributesOf(telemetry, 'Workflow(@a)')).toMatchObject({ 'tessere.telemetry.data': SENSITIVE_MASK });
      // So a route that calls A masks what it reads of A's data.
      expect(
        calledMask(
          reading(['workflow.data'], () => '4111'),
          { workflow: [a.getSignature()] },
        ),
      ).toBe(SENSITIVE_MASK);
    });

    it('shows a value whose reads are unknown where nothing in its scope is sensitive', async () => {
      const telemetry = new RecordingTelemetry();
      await new Workflow('plain', store, new Events(store), {
        steps: [
          new DataStep(
            'a',
            resolver(() => 1),
          ),
        ],
        traced: { all: resolver(() => 'shown') },
        telemetry: telemetry.handle('Workflow', 'plain'),
      }).run({}, {});
      expect(attributesOf(telemetry, 'Workflow(@plain)')).toMatchObject({ 'tessere.telemetry.all': 'shown' });
    });

    it('records nothing for a value that fails, warns once for each block and name, and counts every failure', async () => {
      const telemetry = new RecordingTelemetry();
      const events = new Events(store);
      const fails = reading(
        ['state.order.item'],
        () => {
          throw new TypeError("Cannot read properties of null (reading 'item')");
        },
        { line: 31 },
      );
      const order = traced(
        telemetry,
        [
          new DataStep(
            'stock',
            resolver(() => 2),
            { traced: { item: fails, count: reading([], () => 2) } },
          ),
        ],
        { events, traced: { item: fails } },
      );
      await expect(order.run({ id: 3 }, {})).resolves.toBe(2);
      await expect(order.run({ id: 4 }, {})).resolves.toBe(2);

      expect(telemetry.named('DataStep(stock)').map(({ attributes }) => attributes['tessere.telemetry.count'])).toEqual(
        [2, 2],
      );
      expect(telemetry.spans.some(({ attributes }) => 'tessere.telemetry.item' in attributes)).toBe(false);
      const warnings = events.emitted.filter(({ name }) => name === 'telemetry.failed');
      expect(warnings.map(({ data }) => data)).toEqual([
        {
          block: 'DataStep(stock)',
          name: 'item',
          location: 'index.tess:32:7',
          error: { message: "Cannot read properties of null (reading 'item')" },
        },
        {
          block: 'Workflow(@order)',
          name: 'item',
          location: 'index.tess:32:7',
          error: { message: "Cannot read properties of null (reading 'item')" },
        },
      ]);
      const failures = telemetry.values('tessere.telemetry.failures');
      expect(failures.map(({ value, attributes }) => [value, attributes])).toEqual([
        [1, { 'tessere.block.type': 'DataStep', 'tessere.block.id': 'stock', 'tessere.telemetry_name': 'item' }],
        [1, { 'tessere.block.type': 'Workflow', 'tessere.block.id': 'order', 'tessere.telemetry_name': 'item' }],
        [1, { 'tessere.block.type': 'DataStep', 'tessere.block.id': 'stock', 'tessere.telemetry_name': 'item' }],
        [1, { 'tessere.block.type': 'Workflow', 'tessere.block.id': 'order', 'tessere.telemetry_name': 'item' }],
      ]);
    });

    it('records the values of a step that holds steps, and of the step of a switch case, on their own spans', async () => {
      const telemetry = new RecordingTelemetry();
      await traced(telemetry, [
        new SwitchStep(
          'price',
          resolver(() => 'gold'),
          [
            new SwitchCase(
              'premium',
              [
                new DataStep(
                  undefined as unknown as string,
                  resolver(() => 12),
                  { traced: { tier: reading([], () => 'gold') } },
                ),
              ],
              { equals: 'gold' },
            ),
          ],
          {
            result: { schema: { type: 'integer' } },
            traced: { price: reading(['state.price'], ({ state }) => (state as { price: number }).price) },
          },
        ),
      ]).run({ id: 1 }, {});
      expect(attributesOf(telemetry, 'SwitchStep(price)')).toMatchObject({ 'tessere.telemetry.price': 12 });
      expect(attributesOf(telemetry, 'DataStep')).toMatchObject({ 'tessere.telemetry.tier': 'gold' });
    });
  });

  describe('capture', () => {
    const steps = () => [
      new DataStep(
        'login',
        resolver(() => ({ user: 'ada', password: 'hunter2' })),
        { result: { schema: login } },
      ),
      new DataStep(
        'plain',
        resolver(() => ({ password: 'shown' })),
      ),
      new LogStep('noted', noted, new Events(store)),
    ];

    it("captures a run's parameters and result, and each step's output, masked by their schemas, on every span under always", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: 'all', when: 'always' });
      await traced(telemetry, steps(), {
        result: { schema: login, resolver: resolver(({ state }) => (state as { login: unknown }).login) },
      }).run({ id: 3, card: '4111' }, {});
      expect(attributesOf(telemetry, 'Workflow(@order)')).toMatchObject({
        'tessere.params': '{"id":3,"card":"‹sensitive›"}',
        'tessere.result': '{"user":"ada","password":"‹sensitive›"}',
      });
      expect(attributesOf(telemetry, 'DataStep(login)')).toMatchObject({
        'tessere.output': '{"user":"ada","password":"‹sensitive›"}',
      });
      // What has no schema is masked by none.
      expect(attributesOf(telemetry, 'DataStep(plain)')).toMatchObject({ 'tessere.output': '{"password":"shown"}' });
      // A step that gives no value captures none.
      expect(attributesOf(telemetry, 'LogStep(noted)')).not.toHaveProperty('tessere.output');
    });

    it('captures only on spans that failed under failed, building nothing for the others', async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'] });
      await traced(telemetry, steps()).run({ id: 3 }, {});
      expect(telemetry.captureCalls).toBe(5);
      expect(telemetry.capturesBuilt).toBe(0);
      expect(telemetry.spans.some(({ captured }) => captured.length > 0)).toBe(false);

      const failing = new RecordingTelemetry(true, { capture: ['params', 'outputs'] });
      await expect(
        traced(failing, [
          ...steps(),
          new DataStep(
            'broken',
            resolver(() => {
              throw new Error('broken');
            }),
          ),
        ]).run({ id: 3, card: '4111' }, {}),
      ).rejects.toThrow('broken');
      // The run and the step that failed: the step has no output.
      expect(failing.capturesBuilt).toBe(2);
      expect(attributesOf(failing, 'Workflow(@order)')).toMatchObject({
        'tessere.params': '{"id":3,"card":"‹sensitive›"}',
      });
      expect(attributesOf(failing, 'DataStep(login)')).not.toHaveProperty('tessere.output');
      expect(attributesOf(failing, 'DataStep(broken)')).not.toHaveProperty('tessere.output');
    });

    it("captures a tool call's arguments and result, masked by Params and Result, when an agent runs it as its tool, with prompts", async () => {
      const tool = { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'order' };
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
      const order = traced(telemetry, steps(), {
        result: { schema: login, resolver: resolver(({ state }) => (state as { login: unknown }).login) },
      });
      await store.withValue(TOOL_CALL, tool, () => order.run({ id: 3, card: '4111' }, {}));
      expect(attributesOf(telemetry, 'Workflow(@order)')).toMatchObject({
        'gen_ai.tool.call.arguments': '{"id":3,"card":"‹sensitive›"}',
        'gen_ai.tool.call.result': '{"user":"ada","password":"‹sensitive›"}',
      });

      // A run that no agent started as its tool keeps nothing for prompts.
      const alone = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
      await traced(alone, steps()).run({ id: 3 }, {});
      expect([alone.captureCalls, alone.capturesBuilt]).toEqual([0, 0]);
    });

    it("captures a tool call's arguments, strictly masked, and no result, when its parameters are refused under failed", async () => {
      const tool = { 'gen_ai.tool.name': 'order' };
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'] });
      await store.withValue(TOOL_CALL, tool, () =>
        traced(telemetry, steps()).runWithState({ id: 3, card: { number: '4111' } }, {}),
      );
      const attributes = attributesOf(telemetry, 'Workflow(@order)');
      expect(attributes['gen_ai.tool.call.arguments']).toBe('{"id":3,"card":"‹sensitive›"}');
      expect(attributes).not.toHaveProperty('gen_ai.tool.call.result');

      // One that completed builds nothing under failed.
      const completed = new RecordingTelemetry(true, { capture: ['prompts'] });
      await store.withValue(TOOL_CALL, tool, () => traced(completed, steps()).run({ id: 3 }, {}));
      expect([completed.captureCalls, completed.capturesBuilt]).toEqual([1, 0]);
    });

    it('captures parameters that were refused, a result that Result refused, and an output that its Result refused', async () => {
      const refused = new RecordingTelemetry(true, { capture: 'all' });
      await traced(refused, steps()).runWithState({ id: 'three', card: '4111' }, {});
      expect(attributesOf(refused, 'Workflow(@order)')).toMatchObject({
        'tessere.params': '{"id":"three","card":"‹sensitive›"}',
      });

      const result = new RecordingTelemetry(true, { capture: 'all' });
      await expect(
        traced(result, [], {
          result: { schema: login, resolver: resolver(() => ({ user: 1, password: 'hunter2' })) },
        }).run({ id: 3 }, {}),
      ).rejects.toThrow(WorkflowResultError);
      expect(attributesOf(result, 'Workflow(@order)')).toMatchObject({
        'tessere.result': '{"user":1,"password":"‹sensitive›"}',
      });

      const output = new RecordingTelemetry(true, { capture: ['outputs'] });
      await expect(
        traced(output, [
          new DataStep(
            'login',
            resolver(() => ({ user: 2, password: 'hunter2' })),
            { result: { schema: login } },
          ),
        ]).run({ id: 3 }, {}),
      ).rejects.toThrow(StepResultError);
      expect(attributesOf(output, 'DataStep(login)')).toMatchObject({
        'tessere.output': '{"user":2,"password":"‹sensitive›"}',
      });
    });

    it('masks whole a part of a refused value of another shape than its schema expects, where the schema marks a part of it sensitive', async () => {
      const account = object({ id: { type: 'integer' }, login }, ['login']);
      const run = (telemetry: RecordingTelemetry, options: Pick<WorkflowOptions, 'result' | 'steps'> = {}) =>
        new Workflow('account', store, new Events(store), {
          params: { schema: account },
          ...options,
          telemetry: telemetry.handle('Workflow', 'account'),
        });

      const params = new RecordingTelemetry(true, { capture: 'all' });
      await run(params).runWithState({ id: 3, login: 'ada:hunter2' }, {});
      expect(attributesOf(params, 'Workflow(@account)')).toMatchObject({
        'tessere.params': '{"id":3,"login":"‹sensitive›"}',
      });

      const result = new RecordingTelemetry(true, { capture: 'all' });
      await expect(
        run(result, { result: { schema: account, resolver: resolver(() => ({ id: 3, login: 'ada:hunter2' })) } }).run(
          { id: 3 },
          {},
        ),
      ).rejects.toThrow(WorkflowResultError);
      expect(attributesOf(result, 'Workflow(@account)')).toMatchObject({
        'tessere.result': '{"id":3,"login":"‹sensitive›"}',
      });

      const output = new RecordingTelemetry(true, { capture: ['outputs'] });
      await expect(
        run(output, {
          steps: [
            new DataStep(
              'account',
              resolver(() => ({ id: 3, login: ['ada', 'hunter2'] })),
              { result: { schema: account } },
            ),
          ],
        }).run({ id: 3 }, {}),
      ).rejects.toThrow(StepResultError);
      expect(attributesOf(output, 'DataStep(account)')).toMatchObject({
        'tessere.output': '{"id":3,"login":"‹sensitive›"}',
      });
      expect(JSON.stringify([params.spans, result.spans, output.spans])).not.toContain('hunter2');
    });

    it("captures a for-each's runs and a halt's result as outputs", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['outputs'], when: 'always' });
      await traced(
        telemetry,
        [
          new ForEachStep(
            'doubled',
            resolver(() => [1, 2]),
            [
              new DataStep(
                undefined as unknown as string,
                resolver(({ item }) => (item as number) * 2),
              ),
            ],
          ),
          new HaltStep('stop', { resolver: resolver(() => ({ user: 'ada', password: 'hunter2' })) }),
        ],
        { result: { schema: login } },
      ).run({ id: 3 }, {});
      expect(telemetry.named('DataStep').map(({ attributes }) => attributes['tessere.output'])).toEqual([2, 4]);
      expect(attributesOf(telemetry, 'ForEachStep(doubled)')).toMatchObject({ 'tessere.output': '[2,4]' });
      expect(attributesOf(telemetry, 'HaltStep(stop)')).toMatchObject({
        'tessere.output': '{"user":"ada","password":"‹sensitive›"}',
      });
    });

    it('keeps nothing to capture while capture is off, or telemetry is', async () => {
      const telemetry = new RecordingTelemetry();
      await traced(telemetry, steps()).run({ id: 3 }, {});
      expect(telemetry.captureCalls).toBe(0);

      const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
      await traced(off, steps()).run({ id: 3 }, {});
      expect(off.captureCalls).toBe(0);
      expect(off.capturesBuilt).toBe(0);
      expect(off.spans).toEqual([]);
    });
  });

  describe('conditions', () => {
    // A step whose condition reads the parameters and the login, with a
    // sensitive password, and a switch on the order's tier.
    const conditioned = (when: IResolver) => [
      new DataStep(
        'login',
        resolver(() => ({ user: 'ada', password: 'hunter2' })),
        { result: { schema: login } },
      ),
      new DataStep(
        'checked',
        resolver(() => 'checked'),
        { condition: when },
      ),
      new SwitchStep(
        'price',
        reading(['params.id'], ({ params }) => ((params as { id: number }).id > 2 ? 'gold' : 'silver')),
        [
          new SwitchCase(
            'premium',
            [
              new DataStep(
                undefined as unknown as string,
                resolver(() => 30),
              ),
            ],
            { equals: 'gold' },
          ),
        ],
      ),
    ];
    const reads = (...paths: string[]) =>
      reading(paths, ({ params, state }) => {
        const { id } = params as { id: number };
        const { login: user } = state as { login: { user: string } };
        return id > 0 && user.user !== '';
      });

    it("captures what a step's condition read and a switch's value, masked by the schemas, under always", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      await traced(
        telemetry,
        conditioned(reads('params.id', 'params.card', 'state.login.user', 'state.login.password')),
      ).run({ id: 3, card: 'card-4111' }, {});
      expect(JSON.parse(String(attributesOf(telemetry, 'DataStep(checked)')['tessere.condition.reads']))).toEqual({
        'params.id': 3,
        'params.card': '‹sensitive›',
        'state.login.user': 'ada',
        'state.login.password': '‹sensitive›',
      });
      expect(attributesOf(telemetry, 'SwitchStep(price)')).toMatchObject({ 'tessere.switch.value': 'gold' });
      // Only the span holds the value, never the step's fields.
      expect(attributesOf(telemetry, 'SwitchStep(price)')).toMatchObject({ 'tessere.step.case': 'premium' });
      // A step without a condition captures none.
      expect(attributesOf(telemetry, 'DataStep(login)')).not.toHaveProperty('tessere.condition.reads');
      expect(JSON.stringify(telemetry.spans)).not.toContain('hunter2');
      expect(JSON.stringify(telemetry.spans)).not.toContain('card-4111');
    });

    it("masks a switch's value that reads what a schema marks sensitive, and one whose reads are incomplete", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const switched = (value: IResolver, id: string) =>
        new SwitchStep(id, value, [
          new SwitchCase(
            undefined,
            [
              new DataStep(
                undefined as unknown as string,
                resolver(() => 1),
              ),
            ],
            { equals: 'x' },
          ),
        ]);
      await traced(telemetry, [
        switched(
          reading(['params.card'], ({ params }) => (params as { card: string }).card),
          'card',
        ),
        switched(
          reading(['params.id'], () => 'x', { readsComplete: false }),
          'unknown',
        ),
      ]).run({ id: 3, card: '4111' }, {});
      expect(attributesOf(telemetry, 'SwitchStep(card)')).toMatchObject({ 'tessere.switch.value': '‹sensitive›' });
      expect(attributesOf(telemetry, 'SwitchStep(unknown)')).toMatchObject({ 'tessere.switch.value': 'REDACTED' });
    });

    it("captures what an AssertStep's assertion read, on its span that fails", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await expect(
        traced(telemetry, [
          new AssertStep(
            'positive',
            reading(['params.id'], ({ params }) => (params as { id: number }).id > 5),
            new Events(store),
          ),
        ]).run({ id: 3 }, {}),
      ).rejects.toThrow(AssertStepError);
      expect(attributesOf(telemetry, 'AssertStep(positive)')).toMatchObject({
        'tessere.condition.reads': '{"params.id":3}',
      });
    });

    it('records REDACTED, whole, for a condition whose reads are incomplete or unknown', async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      await traced(telemetry, [
        new DataStep(
          'incomplete',
          resolver(() => 1),
          { condition: reading(['params.id'], () => true, { readsComplete: false }) },
        ),
        new DataStep(
          'unknown',
          resolver(() => 1),
          { condition: resolver(() => true) },
        ),
      ]).run({ id: 3, card: '4111' }, {});
      expect(attributesOf(telemetry, 'DataStep(incomplete)')).toMatchObject({ 'tessere.condition.reads': 'REDACTED' });
      expect(attributesOf(telemetry, 'DataStep(unknown)')).toMatchObject({ 'tessere.condition.reads': 'REDACTED' });
    });

    it('captures what a condition read only on the spans that failed under failed, also a condition that failed', async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await traced(telemetry, conditioned(reads('params.id'))).run({ id: 3 }, {});
      // The condition and the switch, kept, but built for neither.
      expect(telemetry.captureCalls).toBe(2);
      expect(telemetry.capturesBuilt).toBe(0);

      const failing = new RecordingTelemetry(true, { capture: ['conditions'] });
      await expect(
        traced(failing, [
          new DataStep(
            'broken',
            resolver(() => 1),
            { condition: reading(['params.id'], () => 'yes') },
          ),
        ]).run({ id: 3 }, {}),
      ).rejects.toThrow(StepConditionError);
      expect(attributesOf(failing, 'DataStep(broken)')).toMatchObject({ 'tessere.condition.reads': '{"params.id":3}' });
    });

    it('keeps nothing while conditions are not captured, or telemetry is off', async () => {
      const other = new RecordingTelemetry(true, { capture: ['params', 'outputs'], when: 'always' });
      await traced(other, conditioned(reads('params.id'))).run({ id: 3 }, {});
      expect(other.spans.some(({ captured }) => captured.some(({ kind }) => kind === 'conditions'))).toBe(false);
      expect(JSON.stringify(other.spans)).not.toContain('tessere.condition.reads');
      expect(JSON.stringify(other.spans)).not.toContain('tessere.switch.value');

      const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
      await traced(off, conditioned(reads('params.id'))).run({ id: 3 }, {});
      expect(off.captureCalls).toBe(0);
    });
  });
});
