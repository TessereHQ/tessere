import {
  context,
  createContextKey,
  defaultTextMapSetter,
  isSpanContextValid,
  logs,
  metrics,
  propagation,
  ROOT_CONTEXT,
  SpanKind as KIND,
  SpanStatusCode,
  trace,
  TraceFlags,
  type Attributes,
  type Context,
  type Counter,
  type Histogram,
  type Link,
  type Meter,
  type MetricOptions,
  type Span as OtelSpan,
  type TextMapGetter,
  type Tracer,
  type UpDownCounter,
} from '@opentelemetry/api';
import {
  CAPTURE_BUDGET,
  capturedAttributes,
  CREDENTIAL_HEADERS,
  errorType,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  Secrets,
  sessionTelemetry,
  TELEMETRY_VALUE_LENGTH,
  tracedAttributes,
  type CapturedValues,
  type CaptureKind,
  type CaptureWhen,
  type ICounter,
  type IHistogram,
  type ILogger,
  type InstrumentOptions,
  type ISpan,
  type ITelemetry,
  type ITelemetryProvider,
  type IUpDownCounter,
  type MeasurementRecorder,
  type Session,
  type SessionTelemetry,
  type SpanKind,
  type SpanOptions,
  type TelemetryAttributes,
  type TelemetryComponent,
  type TelemetryService,
  type TraceCarrier,
  type TraceIds,
  type TraceParent,
} from '@tessere/core';
import { definedAttributes, severityOf, type Backend, type LogScope, type TelemetryLogRecord } from './Backend';
import { readConfiguration, type BatchSettings } from './Configuration';
import { Diagnostics } from './Diagnostics';

/** How the engine is set up, for a service in TypeScript (FW-009). */
export type OpenTelemetryOptions = {
  /**
   * False for library mode: the engine registers nothing and starts no SDK
   * of its own, and records through the OpenTelemetry API, into the SDK the
   * application has set up, which it sets up before the service starts.
   * True by default, as in a distribution.
   */
  readonly register?: boolean | undefined;
  /**
   * The kinds of values that spans capture (OBS-014): their names, separated
   * by commas, as `%env(TESSERE_TELEMETRY_CAPTURE)%` gives them, or a list,
   * in any case, with `all` for every kind the engine implements: `params`,
   * `results`, `outputs`, `calls`, `requests`, `conditions` and `prompts`, which is
   * experimental, as OpenTelemetry's conventions for generative AI are. None
   * by default. A kind the engine
   * doesn't implement fails the start.
   */
  readonly capture?: string | readonly string[] | undefined;
  /**
   * When spans capture them: `failed`, by default, on spans that failed, or
   * `always`, on every span, as `%env(TESSERE_TELEMETRY_CAPTURE_WHEN)%` gives
   * it, in any case. Anything else fails the start.
   */
  readonly captureWhen?: string | undefined;
  /**
   * The headers that `calls` and `requests` capture, of a call or a request
   * and its response, by name, separated by commas, as
   * `%env(TESSERE_TELEMETRY_CAPTURE_HEADERS)%` gives them, or a list, in any
   * case. None by default. Those that hold
   * credentials or a client's address, such as `authorization`, are never
   * captured (OBS-012).
   */
  readonly captureHeaders?: string | readonly string[] | undefined;
};

/**
 * What becomes of the log records a sink gives `exportLogs` now: `waiting`
 * until the service starts, which the sink keeps them for, `exported`, or
 * `dropped`, because telemetry or the export of logs is off, or the service
 * has stopped.
 */
export type LogDisposition = 'waiting' | 'exported' | 'dropped';

// The bounds of a duration's buckets, in milliseconds, unless an instrument
// gives its own: those OpenTelemetry's HTTP conventions advise, in seconds.
const DURATION_BUCKETS = [5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10_000];

const KINDS: Readonly<Record<SpanKind, KIND>> = {
  internal: KIND.INTERNAL,
  server: KIND.SERVER,
  client: KIND.CLIENT,
  producer: KIND.PRODUCER,
  consumer: KIND.CONSUMER,
};

// Reads a carrier, whose names are in lower case, as the propagators look
// them up.
const GETTER: TextMapGetter<TraceCarrier> = {
  get: (carrier, key) => carrier[key] as string | string[] | undefined,
  keys: (carrier) => Object.keys(carrier),
};

// The context each `TraceParent` stands for: what the propagators extracted
// from an incoming event.
const PARENTS = new WeakMap<TraceParent, Context>();

// A trace's anchor to the wall clock, in the context of each of its spans:
// what to add to a time on the performance clock to give its time since the
// epoch. Spans take their times from the performance clock, which has a
// fraction of a millisecond, so that a child never starts before its parent
// and siblings keep their order, as the clock of the start times that
// components give does. But that clock drifts from the wall clock, the one
// of log records and of other services' spans, over the life of a process,
// and stops while its host is suspended. So a span without a parent of its
// own, which starts a trace or continues one from another service, takes
// the difference between the two clocks when it starts, and every span
// started under it takes its parent's: within a trace, times are on one
// clock, and each trace is on the wall clock's time when it started.
const OFFSET = createContextKey('@tessere/telemetry-otel: offset from the performance clock');

// The performance clock's time, in milliseconds since the epoch, to a
// fraction of a millisecond.
function performanceNow(): number {
  return performance.timeOrigin + performance.now();
}

// The attributes that have a value: undefined ones are left out, as the
// contract says. On a span, each string, a list's items included, is given
// with the script's secrets masked (NFR-002).
function attributesOf(attributes: TelemetryAttributes | undefined, secrets?: Secrets): Attributes {
  const kept: Attributes = {};
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value !== undefined) {
      kept[name] = secrets === undefined ? value : secrets.deep(value);
    }
  }
  return kept;
}

function messageOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null) {
    const { message } = error as { message?: unknown };
    return typeof message === 'string' && message !== '' ? message : undefined;
  }
  return undefined;
}

// A duration is recorded in milliseconds (NFR-014), and exported in seconds,
// as OpenTelemetry's conventions measure durations.
function scaled(value: number, { duration }: InstrumentOptions): number {
  return duration === true ? value / 1000 : value;
}

function metricOptions({ description, duration, unit, buckets }: InstrumentOptions, histogram: boolean): MetricOptions {
  const options: MetricOptions = { description };
  if (duration === true) {
    options.unit = 's';
  } else if (unit !== undefined) {
    options.unit = unit;
  }
  const bounds = histogram ? (buckets ?? (duration === true ? DURATION_BUCKETS : undefined)) : undefined;
  if (bounds !== undefined) {
    options.advice = { explicitBucketBoundaries: bounds.map((bound) => scaled(bound, { description, duration })) };
  }
  return options;
}

// The switch, as a service definition gives it: from an environment
// variable, as `true` or `false` in any case, unset or empty for off, as
// LOG_LEVEL is read; or as YAML writes a boolean.
function switchOf(value: unknown): boolean | Error {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return value === true;
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === '' || text === 'false') {
      return false;
    }
    if (text === 'true') {
      return true;
    }
  }
  return new Error(
    `'${typeof value === 'string' ? value : JSON.stringify(value)}' is not a telemetry switch: use true or false, as in TESSERE_TELEMETRY=true`,
  );
}

// The masks of a service without secrets, which leave every value as it is.
const NO_SECRETS = new Secrets([]);

// The kinds of values the engine captures, which `all` means: those whose
// components capture them. A kind is added once components capture it, so
// that one that captures nothing yet is refused, not silently empty.
const CAPTURED_KINDS: readonly CaptureKind[] = [
  'params',
  'results',
  'outputs',
  'calls',
  'requests',
  'conditions',
  'prompts',
];

// The variables by which OpenTelemetry's instrumentations for generative AI
// capture a model's messages, which Tessere's spans don't read: they capture
// them only as `prompts`, so that one setting says what they hold.
const GENAI_CAPTURE_VARIABLES = [
  'OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT',
  'OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT',
] as const;

// The most attributes a span keeps, unless OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT
// or OTEL_ATTRIBUTE_COUNT_LIMIT says otherwise: the SDK's default.
const ATTRIBUTE_COUNT_LIMIT = 128;

// The attributes of a span that the session's leave room for, under the
// span's count limit, for what its component sets after it starts, which
// the SDK would drop once the limit is reached: a status code, `error.type`,
// `tessere.outcome`, the block's `traced` values and the like. As many as a
// session gives at most, so that under the default limit, 128, the session's
// attributes never yield: the HTTP listener's span starts with 17.
const SESSION_RESERVE = 16;

/**
 * What spans capture, and when (OBS-014): the kinds, and the headers, in lower
 * case, without those of OBS-012, which are `ignored`.
 */
type Capture = {
  readonly kinds: ReadonlySet<CaptureKind>;
  readonly when: CaptureWhen;
  readonly headers: readonly string[];
  readonly ignored: readonly string[];
};

// The names in a setting: separated by commas, or a list of them, trimmed,
// in lower case, without empty ones. Undefined for a setting that is
// neither.
function namesOf(setting: unknown): string[] | undefined {
  if (setting !== undefined && setting !== null && typeof setting !== 'string' && !Array.isArray(setting)) {
    return undefined;
  }
  return (Array.isArray(setting) ? (setting as unknown[]) : typeof setting === 'string' ? setting.split(',') : [])
    .map((name) => String(name).trim().toLowerCase())
    .filter((name) => name !== '');
}

// What spans capture, as the operator names it: kinds separated by commas,
// or a list of them, in any case, `all` for every kind the engine captures.
// Unset or empty, none. Any other kind is an error, as is a `when` that is
// neither `failed` nor `always`. The headers, named the same way, are those
// that `calls` captures, but never one of OBS-012.
function captureOf(kinds: unknown, when: unknown, headers: unknown): Capture | Error {
  const names = namesOf(kinds);
  if (names === undefined) {
    return new Error(
      `'${JSON.stringify(kinds)}' is not a list of kinds to capture: name them, separated by commas, as in TESSERE_TELEMETRY_CAPTURE=params,results`,
    );
  }
  const headerNames = namesOf(headers);
  if (headerNames === undefined) {
    return new Error(
      `'${JSON.stringify(headers)}' is not a list of headers to capture: name them, separated by commas, as in TESSERE_TELEMETRY_CAPTURE_HEADERS=content-type,x-request-id`,
    );
  }
  const captured = new Set<CaptureKind>();
  for (const name of names) {
    if (name === 'all') {
      CAPTURED_KINDS.forEach((kind) => captured.add(kind));
    } else if ((CAPTURED_KINDS as readonly string[]).includes(name)) {
      captured.add(name as CaptureKind);
    } else {
      return new Error(
        `'${name}' is not a kind of value to capture: use ${CAPTURED_KINDS.join(', ')} or all, as in TESSERE_TELEMETRY_CAPTURE=params,results`,
      );
    }
  }
  const moment = typeof when === 'string' ? when.trim().toLowerCase() : when;
  if (moment !== undefined && moment !== null && moment !== '' && moment !== 'failed' && moment !== 'always') {
    return new Error(
      `'${typeof when === 'string' ? when : JSON.stringify(when)}' is not when to capture: use failed or always, as in TESSERE_TELEMETRY_CAPTURE_WHEN=failed`,
    );
  }
  const unique = [...new Set(headerNames)];
  return {
    kinds: captured,
    when: moment === 'always' ? 'always' : 'failed',
    headers: unique.filter((name) => !CREDENTIAL_HEADERS.has(name)),
    ignored: unique.filter((name) => CREDENTIAL_HEADERS.has(name)),
  };
}

// Whether the operator set a capture setting, which does nothing while
// telemetry is off.
function isSet(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : typeof value === 'string' ? value.trim() !== '' : value != null;
}

type Scope = { readonly name: string; readonly version: string | undefined; readonly key: string };

type Observer = {
  readonly scope: Scope;
  readonly name: string;
  readonly options: InstrumentOptions;
  readonly observe: (record: MeasurementRecorder) => void;
};

// The backend of the application's SDK, in library mode. The providers are
// looked up when they are used, since the metrics API has no proxy that
// would follow a provider registered later.
function applicationBackend(): Backend {
  return {
    get tracerProvider() {
      return trace.getTracerProvider();
    },
    get meterProvider() {
      return metrics.getMeterProvider();
    },
    propagator: propagation,
    logs: true,
    // Through the application's logger provider, which batches and exports
    // them as it is set up to, so the outcome isn't known here.
    exportLogs: (records: readonly TelemetryLogRecord[], scope: LogScope) => {
      const logger = logs.getLogger(scope.name, scope.version);
      for (const record of records) {
        logger.emit({
          timestamp: record.timestamp,
          observedTimestamp: record.timestamp,
          severityNumber: severityOf(record.severityNumber),
          severityText: record.severityText,
          body: record.body,
          ...(record.eventName === undefined ? {} : { eventName: record.eventName }),
          attributes: definedAttributes(record.attributes),
          ...(record.trace === undefined
            ? {}
            : {
                context: trace.setSpanContext(ROOT_CONTEXT, {
                  traceId: record.trace.id,
                  spanId: record.trace.spanId,
                  traceFlags: record.trace.sampled ? TraceFlags.SAMPLED : TraceFlags.NONE,
                }),
              }),
        });
      }
      return Promise.resolve();
    },
    shutdown: () => Promise.resolve(),
  };
}

// What the handles record through: the backend, once the engine has started,
// and the tracers, meters and observers of the components. A handle looks
// the backend up whenever it records, so that one made before the start,
// when the service is built, records once it has started.
class Engine {
  backend: Backend | undefined;
  // Changes when the backend does, so that a handle knows to take its
  // instruments again.
  generation = 0;
  private readonly tracers = new Map<string, Tracer>();
  private readonly meters = new Map<string, Meter>();
  private readonly observers: Observer[] = [];
  // The values of the script's secrets, as the service gives them, and the
  // masks made of them when they were last read.
  private secretsOf: () => readonly string[] = () => [];
  private masks: { readonly from: readonly string[]; readonly count: number; readonly secrets: Secrets } | undefined;
  // The session of the code running now, as the service gives it, and the
  // attributes of each session, made the first time a span of its run
  // records, and kept while the session is (OBS-017).
  private sessionOf: () => Session | undefined = () => undefined;
  private readonly sessions = new WeakMap<Session, SessionTelemetry>();
  /** What spans capture, and when: nothing until the engine starts with telemetry on. */
  capture: Capture = { kinds: new Set(), when: 'failed', headers: [], ignored: [] };
  /**
   * How long a value a span holds by `traced` or by capture may be, and how
   * many attributes a span keeps, as the engine read them when it started.
   */
  limits = { length: TELEMETRY_VALUE_LENGTH, count: ATTRIBUTE_COUNT_LIMIT };

  /**
   * Reads the script's secrets from the service, when a span records, and the
   * session of the code that starts a span, when it records.
   */
  readFrom(service: TelemetryService): void {
    this.secretsOf = () => service.secrets ?? [];
    this.sessionOf = service.session ?? (() => undefined);
  }

  // The attributes of the session of the code running now, for a span that
  // records (OBS-017): made once for each session, which the runtime freezes,
  // with the script's secrets masked and each value cut. Undefined outside an
  // execution, and for a session the service can't give, since telemetry
  // never fails the work it describes.
  session(): SessionTelemetry | undefined {
    let session: Session | undefined;
    try {
      session = this.sessionOf();
    } catch {
      return undefined;
    }
    return session === undefined ? undefined : this.sessionTelemetry(session);
  }

  // The attributes of a session, for its spans and its records (OBS-017):
  // made once for each session, with the script's secrets masked and each
  // value cut, and shared by both.
  sessionTelemetry(session: Session): SessionTelemetry {
    let made = this.sessions.get(session);
    if (made === undefined) {
      made = sessionTelemetry(session, { secrets: this.secrets(), length: this.limits.length });
      this.sessions.set(session, made);
    }
    return made;
  }

  // The masks of the script's secrets, read live, since the runtime starts
  // the engine before the build reads them, and more are read as more is
  // built.
  secrets(): Secrets {
    const from = this.secretsOf();
    if (from.length === 0) {
      return NO_SECRETS;
    }
    if (this.masks?.from !== from || this.masks.count !== from.length) {
      this.masks = { from, count: from.length, secrets: new Secrets(from) };
    }
    return this.masks.secrets;
  }

  start(backend: Backend): void {
    this.backend = backend;
    this.generation += 1;
    for (const observer of this.observers) {
      this.attach(observer);
    }
  }

  stop(): Backend | undefined {
    const { backend } = this;
    this.backend = undefined;
    this.generation += 1;
    this.tracers.clear();
    this.meters.clear();
    return backend;
  }

  tracer(backend: Backend, scope: Scope): Tracer {
    let tracer = this.tracers.get(scope.key);
    if (tracer === undefined) {
      tracer = backend.tracerProvider.getTracer(scope.name, scope.version);
      this.tracers.set(scope.key, tracer);
    }
    return tracer;
  }

  meter(backend: Backend, scope: Scope): Meter {
    let meter = this.meters.get(scope.key);
    if (meter === undefined) {
      meter = backend.meterProvider.getMeter(scope.name, scope.version);
      this.meters.set(scope.key, meter);
    }
    return meter;
  }

  // An instrument, taken from the meter of its scope the first time it
  // records after the engine starts, since a meter taken before would record
  // nothing, ever.
  lazily<T>(create: (meter: (scope: Scope) => Meter) => T): () => T | undefined {
    let instrument: T | undefined;
    let generation = -1;
    return () => {
      const { backend } = this;
      if (backend === undefined) {
        return undefined;
      }
      if (generation !== this.generation) {
        instrument = create((scope) => this.meter(backend, scope));
        generation = this.generation;
      }
      return instrument;
    };
  }

  observe(observer: Observer): void {
    this.observers.push(observer);
    if (this.backend !== undefined) {
      this.attach(observer);
    }
  }

  current(): TraceIds | undefined {
    if (this.backend === undefined) {
      return undefined;
    }
    const spanContext = trace.getSpanContext(context.active());
    if (spanContext === undefined || !isSpanContextValid(spanContext)) {
      return undefined;
    }
    return {
      traceId: spanContext.traceId,
      spanId: spanContext.spanId,
      sampled: (spanContext.traceFlags & TraceFlags.SAMPLED) !== 0,
    };
  }

  private attach({ scope, name, options, observe }: Observer): void {
    const backend = this.backend;
    if (backend === undefined) {
      return;
    }
    this.meter(backend, scope)
      .createObservableUpDownCounter(name, metricOptions(options, false))
      .addCallback((result) => {
        observe((value, attributes) => {
          result.observe(scaled(value, options), attributesOf(attributes));
        });
      });
  }
}

// One span, on an OpenTelemetry span, which does nothing once it has ended,
// as the contract says, rather than have the SDK warn about it. What it
// records after it started, it records only while it is recording, with the
// script's secrets masked in each string (NFR-002). What it is given to
// capture, it keeps until it ends, and builds then only if it qualifies
// (OBS-014): under `failed`, if it failed or its protocol refused it.
class Span implements ISpan {
  private ended = false;
  private failed = false;
  // Whether its protocol refused it, such as a request answered with a 4xx,
  // which keeps its status, as the conventions say, but captures as a
  // failure does.
  private refused = false;
  // How many attributes it has, at most: those it started with, and each set
  // after, counted again if set again, so that captures leave room within the
  // SDK's limit.
  private attributeCount: number;
  // What it was given to capture, until it ends.
  private captures: { readonly values: () => CapturedValues }[] | undefined;

  constructor(
    private readonly engine: Engine,
    private readonly span: OtelSpan,
    // The context the span is current in, for `run`.
    private readonly current: Context,
    // When it started, on the performance clock.
    private readonly startedAt: number,
    // Its trace's offset from the performance clock to the wall clock.
    private readonly offset: number,
    attributeCount: number,
  ) {
    this.attributeCount = attributeCount;
  }

  setAttributes(attributes: TelemetryAttributes): void {
    if (this.isRecording()) {
      const kept = attributesOf(attributes, this.engine.secrets());
      this.attributeCount += Object.keys(kept).length;
      this.span.setAttributes(kept);
    }
  }

  setName(name: string): void {
    if (!this.ended) {
      this.span.updateName(name);
    }
  }

  fail(error: unknown): void {
    if (!this.isRecording()) {
      return;
    }
    this.failed = true;
    // Only the error's type and message, never its cause, nor anything else
    // it holds.
    const secrets = this.engine.secrets();
    this.span.setAttribute('error.type', secrets.mask(errorType(error)));
    this.attributeCount += 1;
    const text = messageOf(error);
    const message = text === undefined ? undefined : secrets.mask(text);
    this.span.setStatus(
      message === undefined ? { code: SpanStatusCode.ERROR } : { code: SpanStatusCode.ERROR, message },
    );
  }

  end(time?: number): void {
    if (!this.ended) {
      if (this.captures !== undefined) {
        this.recordCaptures(this.captures);
        this.captures = undefined;
      }
      this.ended = true;
      // On the clock of its start, the performance clock, anchored as its
      // trace is, and never before its start, of which the SDK would warn.
      this.span.end(Math.max(this.startedAt, time ?? performanceNow()) + this.offset);
    }
  }

  run<T>(fn: () => T): T {
    return context.with(this.current, fn);
  }

  isRecording(): boolean {
    return !this.ended && this.span.isRecording();
  }

  capture(kind: CaptureKind, values: () => CapturedValues): void {
    if (this.engine.capture.kinds.has(kind) && this.isRecording()) {
      (this.captures ??= []).push({ values });
    }
  }

  traced(values: Readonly<Record<string, unknown>>): void {
    if (this.isRecording()) {
      const attributes = tracedAttributes(values, {
        secrets: this.engine.secrets(),
        length: this.engine.limits.length,
      });
      this.attributeCount += Object.keys(attributes).length;
      this.span.setAttributes(attributes);
    }
  }

  refuse(): void {
    if (this.isRecording()) {
      this.refused = true;
    }
  }

  // Builds, masks, cuts and records what the span was given to capture, if
  // it qualifies: under `failed`, only if it failed or was refused. Each
  // function is called
  // now, and none otherwise. Within the budget, and room within the SDK's
  // limit on attributes for what the span has, and for
  // `tessere.capture.dropped`. A function that throws adds nothing, since
  // telemetry never fails the work it describes.
  private recordCaptures(captures: readonly { readonly values: () => CapturedValues }[]): void {
    const { capture, limits } = this.engine;
    if (!this.span.isRecording() || (capture.when === 'failed' && !this.failed && !this.refused)) {
      return;
    }
    const entries: [string, unknown][] = [];
    for (const { values } of captures) {
      try {
        entries.push(...Object.entries(values()));
      } catch {
        // Nothing of what it would have given.
      }
    }
    this.span.setAttributes(
      capturedAttributes(entries, {
        secrets: this.engine.secrets(),
        length: limits.length,
        attributes: Math.max(0, Math.min(CAPTURE_BUDGET.attributes, limits.count - this.attributeCount - 1)),
      }),
    );
  }
}

// The handle of one component instance.
class Handle implements ITelemetry {
  constructor(
    private readonly engine: Engine,
    private readonly scope: Scope,
    // `tessere.component.type`, and `tessere.component.id` if it has one,
    // which every span it starts carries.
    private readonly component: TelemetryAttributes,
  ) {}

  get enabled(): boolean {
    return this.engine.backend !== undefined;
  }

  captures(kind: CaptureKind): boolean {
    return this.engine.backend !== undefined && this.engine.capture.kinds.has(kind);
  }

  capturedHeaders(): readonly string[] {
    return this.engine.backend === undefined ? [] : this.engine.capture.headers;
  }

  async span<T>(name: string, options: SpanOptions, fn: (span: ISpan) => T | Promise<T>): Promise<T> {
    if (this.engine.backend === undefined) {
      return fn(NOOP_SPAN);
    }
    const span = this.startSpan(name, options);
    try {
      return await span.run(() => fn(span));
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      span.end();
    }
  }

  startSpan(name: string, options: SpanOptions = {}): ISpan {
    const { backend } = this.engine;
    if (backend === undefined) {
      return NOOP_SPAN;
    }
    const parent = options.parent === undefined ? undefined : PARENTS.get(options.parent);
    const base = parent ?? context.active();
    const links: Link[] = [];
    // A span that starts a trace of its own links to the trace it would
    // otherwise have continued.
    const linked = [...(options.root === true && parent !== undefined ? [parent] : [])];
    for (const link of options.links ?? []) {
      const found = PARENTS.get(link);
      if (found !== undefined) {
        linked.push(found);
      }
    }
    for (const found of linked) {
      const spanContext = trace.getSpanContext(found);
      if (spanContext !== undefined) {
        links.push({ context: spanContext });
      }
    }
    // On the performance clock, as a start the component gives is, and
    // anchored to the wall clock as its trace is: by its parent's offset, or,
    // for a span with no parent of its own here, the clocks' difference now.
    const now = performanceNow();
    const inherited = options.root === true ? undefined : base.getValue(OFFSET);
    const offset = typeof inherited === 'number' ? inherited : Date.now() - now;
    const startedAt = options.startTime ?? now;
    // Masked before the span starts, since a sampler reads them.
    const attributes = attributesOf({ ...this.component, ...options.attributes }, this.engine.secrets());
    const span = this.engine.tracer(backend, this.scope).startSpan(
      name,
      {
        kind: KINDS[options.kind ?? 'internal'],
        attributes,
        ...(links.length === 0 ? {} : { links }),
        ...(options.root === true ? { root: true } : {}),
        startTime: startedAt + offset,
      },
      base,
    );
    return new Span(
      this.engine,
      span,
      trace.setSpan(base, span).setValue(OFFSET, offset),
      startedAt,
      offset,
      Object.keys(attributes).length + this.addSession(span, attributes),
    );
  }

  // Gives a span that records the session it starts in (OBS-017): its id and
  // its values, as the engine keeps them for the session, and how many of its
  // values were left out, as `tessere.session_dropped`. A value the span
  // started with under the same name, such as one a listener's `traced` list
  // names, or the id a component gives, stays as the component gave it, and
  // a value the cap left out that the span started with isn't counted as left
  // out. They yield to the span's count limit too: they take only the room
  // that the limit leaves after the attributes the span started with, less
  // `SESSION_RESERVE` for what its component sets after it starts, the id
  // first, then the values in the session's order, with one kept for the
  // count of those left out. Set after the span starts, so that a sampler
  // doesn't see them, and nothing is built for a span that doesn't record
  // (OBS-006). Gives how many attributes it set.
  private addSession(span: OtelSpan, started: Attributes): number {
    if (!span.isRecording()) {
      return 0;
    }
    const session = this.engine.session();
    if (session === undefined) {
      return 0;
    }
    const candidates = Object.entries(session.attributes).filter(([name]) => !Object.hasOwn(started, name));
    let dropped = session.dropped.filter((name) => !Object.hasOwn(started, name)).length;
    const room = Math.max(0, this.engine.limits.count - Object.keys(started).length - SESSION_RESERVE);
    let kept = candidates;
    if (candidates.length + (dropped > 0 ? 1 : 0) > room) {
      // The id first, and the values that fit beside it and the count.
      const id = candidates.filter(([name]) => name === 'tessere.session.id');
      const values = candidates.filter(([name]) => name !== 'tessere.session.id');
      const fit = Math.max(0, room - id.length - 1);
      kept = [...id, ...values.slice(0, fit)].slice(0, room);
      dropped += values.length - Math.min(fit, values.length);
    }
    const added: Attributes = Object.fromEntries(kept);
    if (dropped > 0 && Object.keys(added).length < room) {
      added['tessere.session_dropped'] = dropped;
    }
    span.setAttributes(added);
    return Object.keys(added).length;
  }

  extract(carrier: TraceCarrier): TraceParent | undefined {
    const { backend } = this.engine;
    if (backend === undefined) {
      return undefined;
    }
    const extracted = backend.propagator.extract(ROOT_CONTEXT, carrier, GETTER);
    const spanContext = trace.getSpanContext(extracted);
    if (spanContext === undefined || !isSpanContextValid(spanContext)) {
      return undefined;
    }
    const parent = Object.freeze({}) as TraceParent;
    PARENTS.set(parent, extracted);
    return parent;
  }

  inject(carrier: Record<string, string>): void {
    this.engine.backend?.propagator.inject(context.active(), carrier, defaultTextMapSetter);
  }

  histogram(name: string, options: InstrumentOptions): IHistogram {
    const instrument = this.engine.lazily<Histogram>((meter) =>
      meter(this.scope).createHistogram(name, metricOptions(options, true)),
    );
    return {
      record: (value, attributes) => {
        instrument()?.record(scaled(value, options), attributesOf(attributes));
      },
    };
  }

  counter(name: string, options: InstrumentOptions): ICounter {
    const instrument = this.engine.lazily<Counter>((meter) =>
      meter(this.scope).createCounter(name, metricOptions(options, false)),
    );
    return {
      add: (value, attributes) => {
        instrument()?.add(scaled(value, options), attributesOf(attributes));
      },
    };
  }

  upDownCounter(name: string, options: InstrumentOptions): IUpDownCounter {
    const instrument = this.engine.lazily<UpDownCounter>((meter) =>
      meter(this.scope).createUpDownCounter(name, metricOptions(options, false)),
    );
    return {
      add: (value, attributes) => {
        instrument()?.add(scaled(value, options), attributesOf(attributes));
      },
    };
  }

  observableUpDownCounter(
    name: string,
    options: InstrumentOptions,
    observe: (record: MeasurementRecorder) => void,
  ): void {
    this.engine.observe({ scope: this.scope, name, options, observe });
  }
}

/**
 * The OpenTelemetry engine: the telemetry provider a distribution names
 * under `telemetry` (CORE-047), which records the spans and metrics of the
 * components on the OpenTelemetry SDK, and exports them, with OpenTelemetry's
 * environment variables for its configuration (OBS-005). It records nothing
 * until the runtime starts it, when a service starts, and nothing at all
 * while its switch is off, in which case the SDK is never loaded (OBS-006).
 */
export class OpenTelemetry implements ITelemetryProvider {
  private readonly engine = new Engine();
  private readonly diagnostics = new Diagnostics();
  private readonly on: boolean | Error;
  private readonly register: boolean;
  private readonly capture: Capture | Error;
  // Whether the operator set a capture setting, of which the engine warns
  // while telemetry is off.
  private readonly captureSet: boolean;
  private state: 'created' | 'starting' | 'started' | 'off' | 'stopped' = 'created';
  // How sink-otel batches log records, as the engine read it when it started.
  private batch: BatchSettings | undefined;

  /**
   * @param enabled The switch: `true` or `false`, as a string in any case,
   *   such as `%env(TESSERE_TELEMETRY)%` gives, or as a boolean. Undefined or
   *   empty for off. Any other value fails the start, not the construction,
   *   so that commands that start no service, such as `tessere validate`,
   *   run whatever it is.
   * @param options Library mode, for a service in TypeScript, and what
   *   spans capture, when, and which headers, as
   *   `%env(TESSERE_TELEMETRY_CAPTURE)%`,
   *   `%env(TESSERE_TELEMETRY_CAPTURE_WHEN)%` and
   *   `%env(TESSERE_TELEMETRY_CAPTURE_HEADERS)%` give them. A setting that
   *   isn't valid fails the start, not the construction, as the switch does.
   */
  constructor(enabled?: boolean | string, options: OpenTelemetryOptions = {}) {
    this.on = switchOf(enabled);
    this.register = options.register ?? true;
    this.capture = captureOf(options.capture, options.captureWhen, options.captureHeaders);
    this.captureSet = isSet(options.capture) || isSet(options.captureWhen) || isSet(options.captureHeaders);
  }

  forComponent(component: TelemetryComponent): ITelemetry {
    if (this.on !== true) {
      return NOOP_TELEMETRY;
    }
    const name = component.package?.name ?? component.type;
    const version = component.package?.version;
    return new Handle(
      this.engine,
      { name, version, key: `${name}@${version ?? ''}` },
      {
        'tessere.component.type': component.type,
        ...(component.id === undefined ? {} : { 'tessere.component.id': component.id }),
      },
    );
  }

  current(): TraceIds | undefined {
    return this.engine.current();
  }

  /**
   * Starts recording and exporting, once. It reads OpenTelemetry's
   * environment variables, writes what it couldn't use of them to the system
   * log as warnings, and then one record: which signals it exports, and
   * where.
   *
   * @throws Error if the switch is neither true nor false, or a capture
   *   setting isn't valid, whether telemetry is on or not.
   */
  async start(service: TelemetryService, log: ILogger): Promise<void> {
    if (this.state !== 'created') {
      return;
    }
    if (this.on instanceof Error) {
      this.state = 'off';
      throw this.on;
    }
    const capture = this.capture;
    if (capture instanceof Error) {
      this.state = 'off';
      throw capture;
    }
    this.warnOfGenAi(log);
    if (!this.on) {
      this.state = 'off';
      log.debug('Telemetry is off');
      this.warnOfCapture(log);
      return;
    }
    this.engine.readFrom(service);
    const captured = {
      capture: capture.kinds.size === 0 ? 'none' : [...capture.kinds].join(', '),
      captureWhen: capture.when,
      captureHeaders: capture.headers.length === 0 ? 'none' : capture.headers.join(', '),
    };
    if (!this.register) {
      this.engine.capture = capture;
      this.warnOfHeaders(log, capture);
      this.engine.start(applicationBackend());
      this.state = 'started';
      log.info("Telemetry is on, through the application's OpenTelemetry SDK", captured);
      return;
    }

    const configuration = readConfiguration(process.env);
    if (configuration.disabled) {
      this.state = 'off';
      log.info('Telemetry is off, since OTEL_SDK_DISABLED is true');
      this.warnOfCapture(log);
      return;
    }
    this.engine.capture = capture;
    this.warnOfHeaders(log, capture);
    this.engine.limits = {
      length: Math.min(TELEMETRY_VALUE_LENGTH, configuration.spanLimits.attributeValueLengthLimit ?? Infinity),
      count: configuration.spanLimits.attributeCountLimit ?? ATTRIBUTE_COUNT_LIMIT,
    };
    for (const warning of configuration.warnings) {
      log.warn(`Telemetry: ${warning}`);
    }
    // The service may stop while the SDK loads or starts: then it isn't
    // started, or it stops at once.
    this.state = 'starting';
    const { startSdk } = await import('./Sdk');
    if (this.stopping()) {
      return;
    }
    const started = await startSdk(configuration, service, this.diagnostics);
    if (this.stopping()) {
      await started.backend.shutdown();
      return;
    }
    this.engine.start(started.backend);
    this.batch = configuration.logBatch;
    this.state = 'started';
    log.info('Telemetry is on', {
      service: started.service,
      instance: started.instance,
      ...started.signals,
      sampler: configuration.sampler.name.endsWith('traceidratio')
        ? `${configuration.sampler.name} ${configuration.sampler.ratio}`
        : configuration.sampler.name,
      propagators: configuration.propagators.length === 0 ? 'none' : configuration.propagators.join(', '),
      ...captured,
    });
  }

  // Warns that the capture settings do nothing while telemetry is off.
  private warnOfCapture(log: ILogger): void {
    if (this.captureSet) {
      log.warn(
        'Telemetry is off, so TESSERE_TELEMETRY_CAPTURE, TESSERE_TELEMETRY_CAPTURE_WHEN and TESSERE_TELEMETRY_CAPTURE_HEADERS capture nothing: set TESSERE_TELEMETRY=true to capture values',
      );
    }
  }

  // Warns that OpenTelemetry's variables for capturing a model's messages
  // are set, which Tessere's spans ignore: they capture them only as
  // `prompts` (OBS-014).
  private warnOfGenAi(log: ILogger): void {
    const set = GENAI_CAPTURE_VARIABLES.filter((name) => isSet(process.env[name]));
    if (set.length > 0) {
      log.warn(
        `Telemetry ignores ${set.join(' and ')}: Tessere's spans capture a model's messages, and the arguments and results of tool calls, only when TESSERE_TELEMETRY_CAPTURE names prompts`,
      );
    }
  }

  // Warns of the headers the operator named that are never captured, since
  // they hold credentials or a client's address (OBS-012).
  private warnOfHeaders(log: ILogger, capture: Capture): void {
    if (capture.ignored.length > 0) {
      log.warn(
        `Telemetry never captures the headers ${capture.ignored.join(', ')}, which hold credentials or a client's address, so TESSERE_TELEMETRY_CAPTURE_HEADERS leaves them out`,
      );
    }
  }

  // Whether the service stopped while the engine was starting, which `flush`
  // tells by the state it leaves.
  private stopping(): boolean {
    return this.state !== 'starting';
  }

  /** Exports what it still holds, and stops, when the service stops. Once stopped, it records nothing. */
  async flush(): Promise<void> {
    const backend = this.engine.stop();
    this.state = 'stopped';
    await backend?.shutdown();
  }

  /** What becomes of the log records a sink gives `exportLogs` now. */
  get logs(): LogDisposition {
    if (this.state === 'created' || this.state === 'starting') {
      return this.on === true ? 'waiting' : 'dropped';
    }
    return this.engine.backend?.logs === true ? 'exported' : 'dropped';
  }

  /**
   * How `sink-otel` batches the records it exports (TOTEL-020): what the
   * `OTEL_BLRP_*` variables said when the engine started. Undefined before
   * it started, and in library mode, where the sink uses OpenTelemetry's
   * defaults.
   */
  get logBatch(): BatchSettings | undefined {
    return this.batch;
  }

  /**
   * Exports log records, for `sink-otel` (LOG-018), with the resource of the
   * service and the exporters `OTEL_LOGS_EXPORTER` names. It settles when
   * they are exported, and rejects if they couldn't be, so that the sink
   * reports a failed delivery (LOG-019). Unless `logs` is `exported`, it
   * exports nothing, and resolves.
   */
  exportLogs(records: readonly TelemetryLogRecord[], scope: LogScope): Promise<void> {
    const { backend } = this.engine;
    return backend?.logs === true ? backend.exportLogs(records, scope) : Promise.resolve();
  }

  /**
   * The attributes of a session for the log records `sink-otel` exports
   * (TOTEL-019, OBS-017), as a span of its run carries them (TOTEL-028): its
   * id, as `tessere.session.id`, and its values, each as
   * `tessere.session.<name>`, with the script's secrets masked, cut, and
   * within `SESSION_BUDGET`, with the names of those left out. Written once
   * for each session, and shared with its spans.
   */
  sessionTelemetry(session: Session): SessionTelemetry {
    return this.engine.sessionTelemetry(session);
  }
}
