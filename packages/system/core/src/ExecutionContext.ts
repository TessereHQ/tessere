import type { IResolver } from './Resolver';
import type { TraceIds } from './Telemetry';

/**
 * The session of an execution (EXC-001): `id`, which the runtime makes and
 * which is the execution id of OBS-002, and beside it the attributes its
 * listener's session mapping gave (EXC-004), such as a correlation id. Tessere
 * defines no attribute of its own.
 */
export type Session = Readonly<{ id: string } & Record<string, unknown>>;

/** Where in its execution the code running now is (EXC-005). */
export type ExecutionScope = {
  workflowId?: string;
  /**
   * The step that is running. Undefined in a workflow that a step runs, until
   * one of its own steps runs.
   */
  stepId?: string | undefined;
  /**
   * The position, from 0, of the item that a for-each step's run is for,
   * in the code that run runs; with `stepId`, the for-each's. Undefined
   * outside such a run, and in a workflow that it runs, which has a scope of
   * its own.
   */
  index?: number | undefined;
};

/**
 * A key under which a component keeps a value for the code it runs (EXC-006),
 * such as the app log's level (LOG-014). `T` is the type of the value.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- T tells keys for different types apart
export class ScopeKey<T> {
  // Only tells keys for different types apart, at compile time.
  declare private readonly valueType: T;

  /**
   * @param carried Whether its value also reaches the executions that the
   *   code it applies to starts, as the debug session's current frame does,
   *   so that what a test's call runs is shown in the test's frame. A new
   *   execution starts without the values of every other key (EXC-003).
   */
  constructor(
    readonly name: string,
    readonly carried = false,
  ) {}
}

/**
 * The values of an execution, by name, which expressions read (EXC-002):
 * `config`, `session`, `workflow`, `agent` and `vars` in every execution, and the
 * values its listener gives, such as `request`. It is a snapshot, which the
 * values set later do not change.
 */
export type ExecutionValues = Readonly<Record<string, unknown>>;

/** The names of the values every execution has (EXC-002). */
export const EXECUTION_VALUES: readonly string[] = ['config', 'session', 'workflow', 'agent', 'vars'];

/**
 * The execution of the code running now, and where in it that code is
 * (EXC-002). Components receive it as `$context`. Reading it never starts an
 * execution: only the runtime does that (EXC-003).
 */
export interface IExecutionContext {
  /** The session of the execution running now. Undefined outside an execution. */
  session(): Session | undefined;
  /**
   * The values of the execution running now. Outside an execution, only
   * `config`.
   */
  values(): ExecutionValues;
  /** The workflow and step running now. Empty outside a workflow. */
  scope(): ExecutionScope;
  /** The value set under `key` for the code running now, if any. */
  get<T>(key: ScopeKey<T>): T | undefined;
  /**
   * The trace and span of the code running now, from the service's telemetry
   * provider. Undefined while no span is current, or without telemetry.
   */
  trace(): TraceIds | undefined;
  /** Runs `fn` with `scope` added to the current scope, in the same execution. */
  within<T>(scope: ExecutionScope, fn: () => T): T;
  /** Runs `fn` with `value` set under `key`, in the same execution and scope. */
  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T;
}

/** What a listener starts the execution of an event with (EXC-003). */
export type ExecutionInput = {
  /**
   * The event's values, by the names the listener declares, such as
   * `request`. They must not be named as the values every execution has.
   */
  values?: Readonly<Record<string, unknown>>;
  /** The listener's session mapping (EXC-004). Undefined for none. */
  session?: IResolver | undefined;
};

/** An execution, as the listener that started it sees it (EXC-003). */
export type Execution = {
  readonly session: Session;
  /**
   * What went wrong with the session mapping, if anything did. The session
   * then has only what the mapping gave correctly, or only its id.
   */
  readonly sessionError?: string;
  /** The execution's values now. */
  values(): ExecutionValues;
  /**
   * Sets a value of the execution, such as `workflow`, for everything that
   * runs in it from now on. A snapshot already taken keeps the old value.
   *
   * @throws Error for `config` or `session`, which only the runtime sets.
   */
  set(name: string, value: unknown): void;
};

/**
 * Starts the execution of one incoming event and runs `fn`, its handling, in
 * it (EXC-003). The runtime gives one to each listener it starts.
 *
 * @throws Error if the input gives a value that every execution has.
 */
export type ExecutionStarter = <T>(input: ExecutionInput, fn: (execution: Execution) => Promise<T>) => Promise<T>;
