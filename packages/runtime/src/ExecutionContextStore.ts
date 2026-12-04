import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type {
  Config,
  Execution,
  ExecutionInput,
  ExecutionScope,
  ExecutionValues,
  IExecutionContext,
  IResolver,
  ITelemetryProvider,
  ScopeKey,
  Session,
  TraceIds,
} from '@tessere/core';
import { EXECUTION_VALUES } from '@tessere/core';

// The values of one execution. Every frame of the execution shares it, so that
// a value set in a nested frame is seen after it returns. Setting a value
// replaces the whole object, so that a snapshot taken before never changes.
type Holder = { values: ExecutionValues };

// What the async context holds for the code running now: its execution's
// values, where in the execution it is, and the values components set for it.
type Frame = {
  readonly holder: Holder | undefined;
  readonly scope: ExecutionScope;
  readonly keyed: ReadonlyMap<ScopeKey<unknown>, unknown>;
};

const OUTSIDE: Frame = { holder: undefined, scope: {}, keyed: new Map() };

// The values only the runtime sets (EXC-002).
const FRAMEWORK_VALUES: ReadonlySet<string> = new Set(['config', 'session']);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function kindOf(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'a list' : `a ${typeof value}`;
}

// The session a mapping gives (EXC-004): the runtime's id, and beside it
// each attribute that is not undefined. A mapping that fails, or does not
// give an object, leaves the session with only its id. An attribute `id` is
// the runtime's, so it is left out, and reported.
async function mapSession(
  id: string,
  mapping: IResolver | undefined,
  values: ExecutionValues,
): Promise<{ session: Session; error?: string }> {
  const bare: Session = Object.freeze({ id });
  if (mapping === undefined) {
    return { session: bare };
  }
  let mapped: unknown;
  try {
    mapped = await mapping.resolve(values);
  } catch (error) {
    return { session: bare, error: messageOf(error) };
  }
  if (typeof mapped !== 'object' || mapped === null || Array.isArray(mapped)) {
    return { session: bare, error: `The session mapping gave ${kindOf(mapped)}, not an object` };
  }
  const attributes = Object.entries(mapped).filter(([name, value]) => name !== 'id' && value !== undefined);
  const session: Session = Object.freeze({ id, ...Object.fromEntries(attributes) });
  return Object.hasOwn(mapped, 'id')
    ? { session, error: "The session mapping gave 'id', which only the runtime sets, so it was left out" }
    : { session };
}

/**
 * The executions of a service (EXC-001 to EXC-006), kept with Node.js
 * `AsyncLocalStorage`. The service locator creates one, and gives it to
 * components as `$context`, typed as `IExecutionContext`, which cannot start
 * an execution. The `Processor` starts them, through the starter it gives
 * each listener (EXC-003).
 */
export class ExecutionContextStore implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<Frame>();
  private outside: ExecutionValues = Object.freeze({ config: {} });
  private telemetry: Pick<ITelemetryProvider, 'current'> | undefined;

  /** Sets the project's config, which every execution, and code outside one, reads. */
  configure(config: Config): void {
    this.outside = Object.freeze({ config });
  }

  /**
   * Sets the telemetry provider that `trace` asks, once the shared services
   * are created. Undefined for none.
   */
  useTelemetry(telemetry: Pick<ITelemetryProvider, 'current'> | undefined): void {
    this.telemetry = telemetry;
  }

  trace(): TraceIds | undefined {
    // A provider that fails must not fail the code that asks, such as the
    // logger writing a record.
    try {
      return this.telemetry?.current();
    } catch {
      return undefined;
    }
  }

  session(): Session | undefined {
    return this.frame().holder?.values.session as Session | undefined;
  }

  values(): ExecutionValues {
    return this.frame().holder?.values ?? this.outside;
  }

  scope(): ExecutionScope {
    return this.frame().scope;
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.frame().keyed.get(key) as T | undefined;
  }

  within<T>(scope: ExecutionScope, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, scope: { ...frame.scope, ...scope } }, fn);
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, keyed: new Map(frame.keyed).set(key, value) }, fn);
  }

  /**
   * Runs `fn` in a new execution, with a new id (EXC-003). It starts outside
   * any workflow, even if it is started inside another execution, with
   * `config`, the input's values, a session with only its id, no `workflow` or `agent`
   * and empty `vars`. The session mapping is then evaluated in it, against
   * those values, and gives the session its attributes (EXC-004).
   *
   * @throws Error if the input gives a value that every execution has.
   */
  async execute<T>(input: ExecutionInput, fn: (execution: Execution) => Promise<T>): Promise<T> {
    const given = input.values ?? {};
    const clash = Object.keys(given).find((name) => EXECUTION_VALUES.includes(name));
    if (clash !== undefined) {
      throw new Error(`An event cannot give '${clash}', which every execution has`);
    }

    const id = randomUUID();
    const holder: Holder = {
      values: Object.freeze({
        ...this.outside,
        ...given,
        session: Object.freeze({ id }),
        workflow: undefined,
        agent: undefined,
        vars: Object.freeze({}),
      }),
    };
    const set = (name: string, value: unknown): void => {
      holder.values = Object.freeze({ ...holder.values, [name]: value });
    };

    // Only the keys that are carried into the executions started inside
    // keep their values, such as the debug session's current frame.
    const carried = new Map([...this.frame().keyed].filter(([key]) => key.carried));
    return this.storage.run({ holder, scope: {}, keyed: carried }, async () => {
      const { session, error } = await mapSession(id, input.session, holder.values);
      set('session', session);
      const execution: Execution = {
        session,
        ...(error === undefined ? {} : { sessionError: error }),
        values: () => holder.values,
        set: (name, value) => {
          if (FRAMEWORK_VALUES.has(name)) {
            throw new Error(`Only the runtime sets '${name}'`);
          }
          set(name, value);
        },
      };
      return fn(execution);
    });
  }

  private frame(): Frame {
    return this.storage.getStore() ?? OUTSIDE;
  }
}
