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
  errorType,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  Secrets,
  type ICounter,
  type IHistogram,
  type ILogger,
  type InstrumentOptions,
  type ISpan,
  type ITelemetry,
  type ITelemetryProvider,
  type IUpDownCounter,
  type MeasurementRecorder,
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

  /** Reads the script's secrets from the service, when a span records. */
  maskSecretsOf(service: TelemetryService): void {
    this.secretsOf = () => service.secrets ?? [];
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
// script's secrets masked in each string (NFR-002).
class Span implements ISpan {
  private ended = false;

  constructor(
    private readonly engine: Engine,
    private readonly span: OtelSpan,
    // The context the span is current in, for `run`.
    private readonly current: Context,
    // When it started, on the performance clock.
    private readonly startedAt: number,
    // Its trace's offset from the performance clock to the wall clock.
    private readonly offset: number,
  ) {}

  setAttributes(attributes: TelemetryAttributes): void {
    if (this.isRecording()) {
      this.span.setAttributes(attributesOf(attributes, this.engine.secrets()));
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
    // Only the error's type and message, never its cause, nor anything else
    // it holds.
    const secrets = this.engine.secrets();
    this.span.setAttribute('error.type', secrets.mask(errorType(error)));
    const text = messageOf(error);
    const message = text === undefined ? undefined : secrets.mask(text);
    this.span.setStatus(
      message === undefined ? { code: SpanStatusCode.ERROR } : { code: SpanStatusCode.ERROR, message },
    );
  }

  end(time?: number): void {
    if (!this.ended) {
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
    const span = this.engine.tracer(backend, this.scope).startSpan(
      name,
      {
        kind: KINDS[options.kind ?? 'internal'],
        // Masked before the span starts, since a sampler reads them.
        attributes: attributesOf({ ...this.component, ...options.attributes }, this.engine.secrets()),
        ...(links.length === 0 ? {} : { links }),
        ...(options.root === true ? { root: true } : {}),
        startTime: startedAt + offset,
      },
      base,
    );
    return new Span(this.engine, span, trace.setSpan(base, span).setValue(OFFSET, offset), startedAt, offset);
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
  private state: 'created' | 'starting' | 'started' | 'off' | 'stopped' = 'created';
  // How sink-otel batches log records, as the engine read it when it started.
  private batch: BatchSettings | undefined;

  /**
   * @param enabled The switch: `true` or `false`, as a string in any case,
   *   such as `%env(TESSERE_TELEMETRY)%` gives, or as a boolean. Undefined or
   *   empty for off. Any other value fails the start, not the construction,
   *   so that commands that start no service, such as `tessere validate`,
   *   run whatever it is.
   * @param options Library mode, for a service in TypeScript.
   */
  constructor(enabled?: boolean | string, options: OpenTelemetryOptions = {}) {
    this.on = switchOf(enabled);
    this.register = options.register ?? true;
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
   * @throws Error if the switch is neither true nor false.
   */
  async start(service: TelemetryService, log: ILogger): Promise<void> {
    if (this.state !== 'created') {
      return;
    }
    if (this.on instanceof Error) {
      this.state = 'off';
      throw this.on;
    }
    if (!this.on) {
      this.state = 'off';
      log.debug('Telemetry is off');
      return;
    }
    this.engine.maskSecretsOf(service);
    if (!this.register) {
      this.engine.start(applicationBackend());
      this.state = 'started';
      log.info("Telemetry is on, through the application's OpenTelemetry SDK");
      return;
    }

    const configuration = readConfiguration(process.env);
    if (configuration.disabled) {
      this.state = 'off';
      log.info('Telemetry is off, since OTEL_SDK_DISABLED is true');
      return;
    }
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
    });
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
}
