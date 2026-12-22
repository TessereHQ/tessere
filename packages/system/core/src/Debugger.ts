import type { Config } from '.';
import type { ExpressionEngines } from './Expression';
import type { ILogger } from './Logger';
import type { SourceLocation } from './ServiceModel';

/**
 * A part of an execution that one definition runs (CORE-049): an event of a
 * listener, the run of a workflow or an agent, the steps of a bundle, the call
 * of a connector or a model, a tool, a test. Frames nest, and the call stack
 * shows them innermost first, each at the place of the last point it reached.
 */
export type DebugFrame = {
  /** Its name in the call stack: the definition as the script writes it, such as `Route(greet)` or `Workflow(greet)`. */
  readonly name: string;
  /**
   * For the first frame of an execution, the name of its thread: the event,
   * such as `GET /greet/Ada`. Undefined to name the thread after the frame.
   */
  readonly thread?: string | undefined;
  /** The definition the frame runs. Undefined for one without a place in a script, such as one built in code. */
  readonly source?: SourceLocation | undefined;
  /** Whether it runs alongside its siblings, on a thread of its own, as each step of a concurrent bundle does. */
  readonly concurrent?: boolean | undefined;
};

/**
 * A moment of an execution, at a definition of the script, at which a
 * component reports what it has, and at which the debugger may pause
 * (CORE-011).
 */
export type DebugPoint = {
  /** What the point is, as the core SPEC's tables of points name it, such as `step` or `call`. */
  readonly name: string;
  /**
   * The definition the point is at, where a breakpoint pauses at it, such as a
   * step. Undefined for a point that no breakpoint pauses at, such as the end
   * of a workflow's run, which the call stack shows at its frame's definition.
   * A point that reports a failure gives the definition that failed, but a
   * breakpoint doesn't pause at it: it pauses for **Failures**.
   */
  readonly source?: SourceLocation | undefined;
  /**
   * What the point exposes, by name, as plain data, with what a schema marks
   * `sensitive` masked (WF-024): the debugger shows it, and evaluates
   * expressions against it.
   */
  readonly values: Readonly<Record<string, unknown>>;
  /**
   * The failure the point reports, which pauses while the debugger's
   * **Failures** is on, at the first point that reports it, and not again at
   * the points that pass the same failure on.
   */
  readonly error?: unknown;
  /** Why the point is reached, when that isn't plain, such as `skipped: its condition is false`. */
  readonly note?: string | undefined;
};

/**
 * What a component reports its debug points through (CORE-049). Each instance
 * that names `$debug` among its arguments gets its own (FW-019). Outside debug
 * mode it is `NOOP_DEBUGGER`.
 */
export interface IDebugger {
  /**
   * Whether the service runs in debug mode, so that a component builds what
   * its points expose only then: a service that isn't debugged pays one read
   * of it for each point.
   */
  readonly enabled: boolean;
  /**
   * Runs `fn` in a new frame, held by the current one, which the call stack
   * shows while `fn` runs. A concurrent frame runs on a thread of its own.
   */
  frame<T>(frame: DebugFrame, fn: () => Promise<T>): Promise<T>;
  /**
   * Reports a point of the current frame. It resolves at once, unless the
   * debugger pauses there, and then when the author goes on. It never rejects.
   */
  point(point: DebugPoint): Promise<void>;
  /**
   * A signal that aborts after `ms` milliseconds (NFR-014) of the current
   * execution, not counting the time it spends paused, for a timeout of the
   * component's own, such as an agent's run (DBG-016). Outside debug mode,
   * `AbortSignal.timeout(ms)`.
   */
  timeout(ms: number): AbortSignal;
}

/** The component instance a handle reports for. */
export type DebugComponent = {
  /** Its type, such as `HttpListener`. */
  readonly type: string;
  /** Its id. Undefined for a block without one. */
  readonly id?: string | undefined;
  /** The package that provides the type. */
  readonly package?: { readonly name: string; readonly version?: string | undefined } | undefined;
};

/** A definition of the script that breakpoints can go on, with its kind (CORE-019) and its place. */
export type DebugPlace = {
  /** One of `BREAKPOINT_KINDS`, such as `step`. */
  readonly kind: string;
  /** Its type, as the distribution names it, such as `DataStep` or `HttpListener/Route`. */
  readonly type: string;
  /** Its id, if it has one. */
  readonly id?: string | undefined;
  readonly source: SourceLocation;
};

/** Where a debug session listens, and how it lets a debugger in (DBG-008, DBG-018). */
export type DebugOptions = {
  /** The address it listens on: a loopback address unless the command says otherwise. */
  readonly host: string;
  /** The TCP port it listens on, 0 for one the system chooses. */
  readonly port: number;
  /** Whether the service waits for a debugger to set its breakpoints before its listeners start. */
  readonly wait: boolean;
  /** The token a debugger must give before the session answers it. Undefined for none. */
  readonly token?: string | undefined;
};

/** The names and versions of what a debugged service runs on, for the debugger's check of majors (VER-007). */
export type DebugVersions = {
  /** The service: the `title` and `version` of the script's root block, if it has them. */
  readonly service?: { readonly name?: string | undefined; readonly version?: string | undefined } | undefined;
  /** The distribution that runs it (DIST-004). */
  readonly distribution?: { readonly name: string; readonly version: string } | undefined;
  /** The version of Tessere's runtime. */
  readonly runtime?: string | undefined;
};

/** What a debug session is started with (DBG-012). */
export type DebugService = {
  /** The definitions that breakpoints can go on, with their kinds and places. */
  readonly places: readonly DebugPlace[];
  /** The engines that evaluate expressions, and the one used when none is named. */
  readonly engines: ExpressionEngines;
  /**
   * The service's config, which the debugger shows beside every point. Read
   * when the session needs it, since a run of tests has a config for each
   * test.
   */
  readonly config: Config;
  /**
   * The values of the script's secrets, which the session never shows
   * (NFR-002, DBG-014). Read when the session needs them, as `config` is.
   */
  readonly secrets: readonly string[];
  /** Where to listen, whether to wait for a debugger, and the token one must give. */
  readonly options: DebugOptions;
  /** The names and versions of the service, its distribution and Tessere's runtime (VER-007). */
  readonly versions: DebugVersions;
  /** Stops the service, for a debugger that ends it. */
  stop(): Promise<void>;
};

/**
 * What the shared service a distribution names under `debugger` implements
 * (CORE-050): the debug session, which receives the points of every component
 * of a service in debug mode, and pauses and resumes its executions at a
 * debugger's request (DBG-012).
 */
export interface IDebuggerProvider {
  /** The handle of one instance, by its type, id and package. */
  forComponent(component: DebugComponent): IDebugger;
  /**
   * Starts the session, when a service starts in debug mode, once it is built
   * and before its listeners start. With `options.wait`, it resolves once a
   * debugger has set its breakpoints. It writes where it listens to the system
   * log.
   */
  start(service: DebugService, log: ILogger): Promise<void>;
  /** Lets every paused execution go on, and stops listening, when the service stops. */
  stop(): Promise<void>;
}

/** Whether a value, such as a shared service, is a debugger provider. */
export function isDebuggerProvider(value: unknown): value is IDebuggerProvider {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<Record<keyof IDebuggerProvider, unknown>>;
  return (['forComponent', 'start', 'stop'] as const).every((name) => typeof candidate[name] === 'function');
}

/**
 * The kinds (CORE-019) of the definitions that have points a breakpoint
 * pauses at, and so the definitions breakpoints can go on. The other kinds
 * take no part in an execution, or their part is a point of one of these. A
 * kind added to Core is added here with its points, or left out with the
 * reason it has none, so that the session needs no change for it.
 */
export const BREAKPOINT_KINDS: readonly string[] = Object.freeze([
  'route',
  'command',
  'call',
  'responder',
  'workflow',
  'agent',
  'step',
  'test',
  'mock',
]);

/**
 * What a point shows in place of a value that a schema marks `sensitive`
 * (WF-024), so that the debugger shows that it is there, not what it is.
 */
export const SENSITIVE_MASK = '‹sensitive›';

/**
 * What a debug session shows in place of the value of a secret, wherever it
 * appears in what it sends (NFR-002, DBG-014), and what the telemetry engine
 * records in its place on a span (NFR-002).
 */
export const SECRET_MASK = '‹secret›';

/**
 * The name of a definition as the script writes it, as the call stack shows
 * it and as its span is named (OBS-011): `Route(greet)` for a type with an
 * id, `Handler` for one without, and, with `reference`, `HttpConnector(@shop)`
 * for a definition that the script reaches through a reference, such as a
 * step's `connector = @shop`. `id` is given without its `@`. A definition
 * without an id can't be reached through a reference, so `reference` leaves
 * its name as it is: `Handler`.
 */
export function debugName(type: string, id?: string, options?: { reference?: boolean | undefined }): string {
  if (id === undefined || id === '') {
    return type;
  }
  return options?.reference === true ? `${type}(@${id})` : `${type}(${id})`;
}

/**
 * The handle a component gets outside debug mode, also in a distribution
 * without a debugger, and by default when it is created with `new`: `frame`
 * only runs its function, `point` resolves at once, and `enabled` is false.
 */
export const NOOP_DEBUGGER: IDebugger = Object.freeze({
  enabled: false,
  frame: <T>(_frame: DebugFrame, fn: () => Promise<T>): Promise<T> => fn(),
  point: (): Promise<void> => Promise.resolve(),
  timeout: (ms: number): AbortSignal => AbortSignal.timeout(ms),
});
