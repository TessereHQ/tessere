import { debugName } from './Debugger';
import type { Session } from './ExecutionContext';
import { ScopeKey } from './ExecutionContext';
import type { ILogger } from './Logger';
import type { SourceLocation } from './ServiceModel';

/** The value of an attribute of a span or a measurement: OpenTelemetry's primitive values, and lists of them. */
export type TelemetryValue = string | number | boolean | readonly string[] | readonly number[] | readonly boolean[];

/**
 * The attributes of a span or a measurement, by name. An attribute whose value
 * is undefined is left out, so that code can give one it may not have.
 */
export type TelemetryAttributes = Readonly<Record<string, TelemetryValue | undefined>>;

/** What a span stands for, as OpenTelemetry tells its spans apart. */
export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer';

/**
 * Where an incoming event carries its caller's trace: the headers of a
 * request, or the `_meta` of an MCP request, with their names in lower case.
 */
export type TraceCarrier = Readonly<Record<string, string | readonly string[] | undefined>>;

declare const TRACE_PARENT: unique symbol;

/**
 * The trace of an incoming event, which `extract` gives, for a span's
 * `parent` or `links`. Only the telemetry that made it can read it.
 */
export type TraceParent = { readonly [TRACE_PARENT]: true };

/** How a span starts. */
export type SpanOptions = {
  /** `internal` unless given. */
  kind?: SpanKind | undefined;
  attributes?: TelemetryAttributes | undefined;
  /** The trace of an incoming event, from `extract`. Undefined for the span of the code running now. */
  parent?: TraceParent | undefined;
  /** Starts a new trace, even inside one. With `parent`, the span links to it instead of continuing it. */
  root?: boolean | undefined;
  /** Other traces the span relates to, such as the run a resumed one continues. */
  links?: readonly TraceParent[] | undefined;
  /**
   * When the work began, if before the span starts, such as a request's
   * arrival: in milliseconds since the epoch (NFR-014) on the performance
   * clock, `performance.timeOrigin + performance.now()`, to a fraction of a
   * millisecond, as the telemetry times its spans. Not `Date.now()`, which
   * runs apart from it: a span could start after its children.
   */
  startTime?: number | undefined;
};

/**
 * A kind of value that the operator captures on spans (OBS-014), off by
 * default: a run's parameters, its result, a step's output, what a connector
 * sent and got back, what a listener received and answered, what a condition
 * read, and a model's messages. A provider captures the kinds it implements.
 */
export type CaptureKind = 'params' | 'results' | 'outputs' | 'calls' | 'requests' | 'conditions' | 'prompts';

/** Every kind of value there is to capture, in the order of `CaptureKind`. */
export const CAPTURE_KINDS: readonly CaptureKind[] = Object.freeze([
  'params',
  'results',
  'outputs',
  'calls',
  'requests',
  'conditions',
  'prompts',
]);

/**
 * When the operator captures values (OBS-014): on spans that failed, or that
 * their protocol refused, by default, or on every span.
 */
export type CaptureWhen = 'failed' | 'always';

/**
 * The values of a kind that a span captures, by the name of their attribute,
 * such as `tessere.params`, already masked where a schema marks them
 * `sensitive`, as the component's debug points mask them (OBS-015).
 */
export type CapturedValues = Readonly<Record<string, unknown>>;

/** One span: a piece of work, from its start to its end, with its outcome. */
export interface ISpan {
  setAttributes(attributes: TelemetryAttributes): void;
  /** Renames the span, once what names it is known, such as the route of a request. */
  setName(name: string): void;
  /**
   * Marks the span failed. Its `error.type` is `errorType(error)`, and its
   * status has the error's message, if it has one.
   */
  fail(error: unknown): void;
  /**
   * Ends the span, now or at `time`, on the clock of `startTime`: in
   * milliseconds since the epoch on the performance clock. Never before its
   * start. Ending it again does nothing.
   */
  end(time?: number): void;
  /** Runs `fn` with the span current, so that the spans `fn` starts are its children. */
  run<T>(fn: () => T): T;
  /** Whether the span is recorded, so that attributes that are costly to build can be left out. */
  isRecording(): boolean;
  /**
   * Values of a kind, by the name of their attribute, which the span builds,
   * with the script's secrets masked, writes, cuts and records when it ends,
   * if the operator captures the kind, the span is recording, and it
   * qualifies: it failed or was refused (`refuse`), under `failed`; always,
   * under `always` (OBS-014 to OBS-016). Otherwise `values` is never called. Optional, for a provider
   * that captures nothing: components call it through Core's `capture`.
   */
  capture?(kind: CaptureKind, values: () => CapturedValues): void;
  /**
   * Values that the script names for the span (OBS-013), by name, already
   * masked where they read what a schema marks `sensitive`, which the span
   * records now, as `tessere.traced.<name>`, with the script's secrets
   * masked, and cut. Optional, for a provider that records none: components
   * call it through Core's `traced`.
   */
  traced?(values: Readonly<Record<string, unknown>>): void;
  /**
   * Marks the span refused by its protocol, such as a request answered with
   * a 4xx, or a message that a route rejects, as each listener's SPEC names
   * its refusals (OBS-014). Its status doesn't change, since the fault is the
   * client's, as OpenTelemetry's conventions say, but what it captures is
   * recorded under `failed` as for a span that failed. Optional, for a
   * provider that captures nothing: components call it through Core's
   * `refuse`.
   */
  refuse?(): void;
}

/** How an instrument records its measurements. */
export type InstrumentOptions = {
  description: string;
  /**
   * The measurements are durations in milliseconds (NFR-014), which are
   * exported in seconds, as OpenTelemetry's conventions measure them.
   */
  duration?: boolean | undefined;
  /** The unit of anything but a duration, as UCUM writes it, such as `{request}` or `By`. */
  unit?: string | undefined;
  /**
   * The bounds of a histogram's buckets, in the unit it records, such as
   * milliseconds for a duration. Undefined for the defaults: for a duration,
   * those of OpenTelemetry's HTTP conventions.
   */
  buckets?: readonly number[] | undefined;
};

/** Records values whose distribution matters, such as durations. */
export interface IHistogram {
  record(value: number, attributes?: TelemetryAttributes): void;
}

/** Counts what only grows, such as runs that were skipped. */
export interface ICounter {
  add(value: number, attributes?: TelemetryAttributes): void;
}

/** Counts what goes up and down, such as requests in progress. */
export interface IUpDownCounter {
  add(value: number, attributes?: TelemetryAttributes): void;
}

/** What an observer reports a value with, when metrics are collected. */
export type MeasurementRecorder = (value: number, attributes?: TelemetryAttributes) => void;

/**
 * What a component records spans and metrics through (CORE-046). Each
 * instance has its own, as `$telemetry`, which names the instance in all it
 * records. When telemetry is off, every method records nothing, and `span`
 * only runs its function.
 */
export interface ITelemetry {
  /** Whether anything is recorded now. False before a service starts, and while telemetry is off. */
  readonly enabled: boolean;
  /**
   * Runs `fn` in a new span, a child of the current one, or of
   * `options.parent`, and ends the span when `fn` settles. If `fn` throws,
   * the span is marked failed, and the error is thrown on.
   */
  span<T>(name: string, options: SpanOptions, fn: (span: ISpan) => T | Promise<T>): Promise<T>;
  /** Starts a span that no single function encloses, such as one that ends in a callback. The caller ends it. */
  startSpan(name: string, options?: SpanOptions): ISpan;
  /** The trace an incoming event belongs to, from what its caller sent, if it sent one. */
  extract(carrier: TraceCarrier): TraceParent | undefined;
  /** Writes the trace context of the code running now, if any, into the headers of an outgoing call. */
  inject(carrier: Record<string, string>): void;
  histogram(name: string, options: InstrumentOptions): IHistogram;
  counter(name: string, options: InstrumentOptions): ICounter;
  upDownCounter(name: string, options: InstrumentOptions): IUpDownCounter;
  /** An up-down counter whose values `observe` reports when metrics are collected, such as a pool's connections. */
  observableUpDownCounter(
    name: string,
    options: InstrumentOptions,
    observe: (record: MeasurementRecorder) => void,
  ): void;
  /**
   * Whether anything is recorded now, and the operator captures values of
   * this kind (OBS-014). Optional, for a provider that captures nothing:
   * components call it through Core's `captures`.
   */
  captures?(kind: CaptureKind): boolean;
  /**
   * The names of the headers that the operator captures, of a call, a
   * request or a message, while it captures `calls` or `requests` (OBS-014),
   * in lower case, as `TESSERE_TELEMETRY_CAPTURE_HEADERS` names them.
   * Optional, for a provider that captures none: components read it through
   * Core's `headerAttributes`, which never captures a header of OBS-012.
   */
  capturedHeaders?(): readonly string[];
}

/**
 * Whether a component's telemetry captures values of a kind now (OBS-014):
 * false while it is off, and for a provider that captures nothing. A
 * component checks it before it keeps anything for a kind, so that nothing
 * is held, nor any closure made, while the kind isn't captured.
 */
export function captures(telemetry: ITelemetry, kind: CaptureKind): boolean {
  return telemetry.enabled && telemetry.captures?.(kind) === true;
}

/**
 * Gives a span the values of a kind, which it records when it ends, if it
 * qualifies (OBS-014): see `ISpan.capture`. Nothing for a span that isn't
 * recording, or whose provider captures nothing, which records no values
 * rather than record them unmasked.
 */
export function capture(span: ISpan, kind: CaptureKind, values: () => CapturedValues): void {
  if (span.capture !== undefined && span.isRecording()) {
    span.capture(kind, values);
  }
}

/**
 * Gives a span the values the script names for it (OBS-013): see
 * `ISpan.traced`. Nothing for a span that isn't recording, or whose provider
 * records none.
 */
export function traced(span: ISpan, values: Readonly<Record<string, unknown>>): void {
  if (span.traced !== undefined && span.isRecording()) {
    span.traced(values);
  }
}

/**
 * Marks a span refused by its protocol (OBS-014): see `ISpan.refuse`. Nothing
 * for a span that isn't recording, or whose provider captures nothing.
 */
export function refuse(span: ISpan): void {
  if (span.refuse !== undefined && span.isRecording()) {
    span.refuse();
  }
}

/** The trace of the code running now, the span that is current in it, and whether it is sampled. */
export type TraceIds = {
  /** 32 hexadecimal digits. */
  readonly traceId: string;
  /** 16 hexadecimal digits. */
  readonly spanId: string;
  readonly sampled: boolean;
};

/** The component instance a handle records for. */
export type TelemetryComponent = {
  /** Its type, such as `HttpConnector`. */
  readonly type: string;
  /** Its id. Undefined for a block without one. */
  readonly id?: string | undefined;
  /** The package that provides the type, which OpenTelemetry names as the instrumentation scope. */
  readonly package?: { readonly name: string; readonly version?: string | undefined } | undefined;
};

/** The service that telemetry starts for (FW-017). */
export type TelemetryService = {
  /** Its name: the `title` of the script's root block, if it has one. */
  readonly name?: string | undefined;
  /** Its version: the `version` of the script's root block, if it has one. */
  readonly version?: string | undefined;
  /** The distribution that runs it (DIST-004). */
  readonly distribution?: { readonly name: string; readonly version: string } | undefined;
  /** The worker it runs in, for a service that runs on several. */
  readonly worker?: { readonly number: number; readonly count: number } | undefined;
  /** Whether this is the primary of a service on several workers, which runs no listeners. */
  readonly primary?: boolean | undefined;
  /**
   * The values of the script's secrets read so far, which the provider masks
   * as `‹secret›` wherever they appear in a string it records on a span
   * (NFR-002), with `Secrets`. Read when the provider records, since it
   * starts before the service is built, and the list grows as the build
   * reads them. Undefined for a service without a script, such as one in
   * TypeScript, whose provider masks nothing.
   */
  readonly secrets?: readonly string[] | undefined;
  /**
   * The session of the code running now, undefined outside an execution
   * (EXC-001), which the provider gives every span that starts in it, its id
   * and its values (OBS-017). Called where a span starts, in the code that
   * starts it. Undefined for a service that gives none, whose spans carry
   * only what components give them.
   */
  readonly session?: (() => Session | undefined) | undefined;
};

/**
 * What the shared service a distribution names under `telemetry` implements
 * (CORE-047): the engine that records and exports the components' telemetry.
 */
export interface ITelemetryProvider {
  /** The handle of one instance, which names it in all it records. */
  forComponent(component: TelemetryComponent): ITelemetry;
  /** The trace and span of the code running now, if a span is current. */
  current(): TraceIds | undefined;
  /**
   * Starts recording and exporting, when the runtime starts a service. It
   * writes what it exports, and where, to the system log.
   */
  start(service: TelemetryService, log: ILogger): Promise<void>;
  /** Exports what it still holds, and stops, when the service stops. */
  flush(): Promise<void>;
}

/** Whether a value, such as a shared service, is a telemetry provider. */
export function isTelemetryProvider(value: unknown): value is ITelemetryProvider {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<Record<keyof ITelemetryProvider, unknown>>;
  return (['forComponent', 'current', 'start', 'flush'] as const).every(
    (name) => typeof candidate[name] === 'function',
  );
}

/**
 * The `error.type` of an error, as OpenTelemetry's conventions name it: a
 * string as it is, such as a status code; the code of an error that has one
 * (CORE-004); the name of another error, such as `TypeError`; and `_OTHER`
 * for anything else.
 */
export function errorType(error: unknown): string {
  if (typeof error === 'string' && error !== '') {
    return error;
  }
  if (typeof error === 'object' && error !== null) {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === 'string' && code !== '') {
      return code;
    }
    if (typeof name === 'string' && name !== '') {
      return name;
    }
  }
  return '_OTHER';
}

// Writes a BigInt as its digits, which JSON can't write.
function digitsOfBigInt(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

// A session's value as an attribute's (LSN-011), as JSON writes it, with a
// BigInt as its digits and a date as its ISO text: a string, a number or a
// boolean as it is, a list of one of them as a list, and anything else, such
// as an object or a list that mixes them, as its JSON text. A value that JSON
// writes as nothing or as null, such as a function, null itself or NaN, and
// one it can't write, such as one that holds itself, is left out.
function telemetryValueOf(value: unknown): TelemetryValue | undefined {
  let json: unknown;
  try {
    // JSON.stringify gives undefined, which its type leaves out, for a
    // value it writes as nothing.
    const text = JSON.stringify(value, digitsOfBigInt) as string | undefined;
    if (text === undefined) {
      return undefined;
    }
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json === 'string' || typeof json === 'number' || typeof json === 'boolean') {
    return json;
  }
  if (json === null) {
    return undefined;
  }
  if (Array.isArray(json)) {
    const items: readonly unknown[] = json;
    if (items.every((item) => typeof item === 'string')) {
      return items;
    }
    if (items.every((item) => typeof item === 'number')) {
      return items;
    }
    if (items.every((item) => typeof item === 'boolean')) {
      return items;
    }
  }
  return JSON.stringify(json);
}

/**
 * The attributes of a session that a listener puts on the span of an event
 * (LSN-011): its id, as `tessere.session.id`, and each of its values that
 * `traced` names, as `tessere.session.<name>`. A value is converted as JSON
 * writes it: a string, a number or a boolean as it is, a list of one of them
 * as a list, and anything else, such as an object, as its JSON text. A name
 * the session doesn't have, a value that converts to nothing, such as null,
 * and `id`, which stays the runtime's, add nothing. None without a session.
 */
export function sessionAttributes(
  session: Session | undefined,
  traced: readonly string[] = [],
): Record<string, TelemetryValue> {
  if (session === undefined) {
    return {};
  }
  const attributes: Record<string, TelemetryValue> = { 'tessere.session.id': session.id };
  for (const name of traced) {
    if (name === 'id' || !Object.hasOwn(session, name)) {
      continue;
    }
    const value = telemetryValueOf(session[name]);
    if (value !== undefined) {
      attributes[`tessere.session.${name}`] = value;
    }
  }
  return attributes;
}

/** The name and attributes of a block's span, as `blockSpan` gives them. */
export type BlockSpan = {
  readonly name: string;
  readonly attributes: TelemetryAttributes;
};

/**
 * The name and attributes of the span of a block of the script (OBS-011): the
 * name as `debugName` gives it, such as `Route(order)`, `Handler`, or, with
 * `reference`, `HttpConnector(@shop)` for a block that the script reaches
 * through a reference; `tessere.block.type`; `tessere.block.id`, without `@`,
 * for a block with an id; and, with `source`, for a block written in a
 * script, where the block is defined: `code.file.path`, the file as the
 * script names it, left out for a script without a file, and
 * `code.line.number`, the line counted from 1, as an editor shows it, where
 * `SourceLocation.line` counts from 0. A block's span has the same name and
 * attributes for every event, so a component builds them the first time it
 * records the block's span while telemetry is on, never while it is off
 * (OBS-006), and keeps them. What it gives is frozen.
 */
export function blockSpan(
  type: string,
  id: string | undefined,
  options?: { reference?: boolean | undefined; source?: SourceLocation | undefined },
): BlockSpan {
  const attributes: Record<string, TelemetryValue> = { 'tessere.block.type': type };
  if (id !== undefined && id !== '') {
    attributes['tessere.block.id'] = id;
  }
  const source = options?.source;
  if (source !== undefined) {
    if (source.file !== null) {
      attributes['code.file.path'] = source.file;
    }
    attributes['code.line.number'] = source.line + 1;
  }
  return Object.freeze({ name: debugName(type, id, options), attributes: Object.freeze(attributes) });
}

/**
 * The key under which an agent gives the span of a tool it calls the tool
 * call's attributes (EXC-006), such as `gen_ai.tool.name` and
 * `gen_ai.tool.call.id`. The tool's span is that of the run or the call that
 * the tool starts, such as `Workflow(@find-order)` or
 * `McpConnector(@github)` (OBS-011), so the component that starts it puts them
 * on that span, beside its own attributes, which win where both name one, such
 * as a sub-agent's `gen_ai.operation.name`, and runs what it calls without
 * them, with `{}` under the key, so that no span inside carries them.
 */
export const TOOL_CALL = new ScopeKey<TelemetryAttributes>('toolCall');

/** A span that records nothing. */
export const NOOP_SPAN: ISpan = Object.freeze({
  setAttributes: () => undefined,
  setName: () => undefined,
  fail: () => undefined,
  end: () => undefined,
  run: <T>(fn: () => T): T => fn(),
  isRecording: () => false,
});

const NOOP_INSTRUMENT: IHistogram & ICounter & IUpDownCounter = Object.freeze({
  record: () => undefined,
  add: () => undefined,
});

/**
 * Telemetry that records nothing, which a component gets in a distribution
 * without a telemetry provider, and by default when it is created with `new`.
 * `span` only runs its function.
 */
export const NOOP_TELEMETRY: ITelemetry = Object.freeze({
  enabled: false,
  span: async <T>(_name: string, _options: SpanOptions, fn: (span: ISpan) => T | Promise<T>): Promise<T> =>
    fn(NOOP_SPAN),
  startSpan: () => NOOP_SPAN,
  extract: () => undefined,
  inject: () => undefined,
  histogram: () => NOOP_INSTRUMENT,
  counter: () => NOOP_INSTRUMENT,
  upDownCounter: () => NOOP_INSTRUMENT,
  observableUpDownCounter: () => undefined,
});
