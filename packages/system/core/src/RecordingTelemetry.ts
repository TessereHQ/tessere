import { AsyncLocalStorage } from 'node:async_hooks';
import type { Session } from './ExecutionContext';
import type {
  CapturedValues,
  CaptureKind,
  CaptureWhen,
  IHistogram,
  InstrumentOptions,
  ISpan,
  ITelemetry,
  ITelemetryProvider,
  MeasurementRecorder,
  SpanKind,
  SpanOptions,
  TelemetryAttributes,
  TelemetryComponent,
  TelemetryService,
  TelemetryValue,
  TraceCarrier,
  TraceIds,
  TraceParent,
} from './Telemetry';
import { CAPTURE_KINDS, errorType } from './Telemetry';
import { capturedAttributes, tracedAttributes } from './TelemetryValues';

/** A span as `RecordingTelemetry` keeps it, which changes until the span ends. */
export type RecordedSpan = {
  /** Its name, as it is now. */
  readonly name: string;
  readonly kind: SpanKind;
  /** The component whose handle started it. */
  readonly component: TelemetryComponent;
  readonly traceId: string;
  readonly spanId: string;
  /** The span it is a child of. Undefined for a span that starts a trace. */
  readonly parentSpanId: string | undefined;
  /** Whether its parent is the trace of an incoming event, from `extract`. */
  readonly remoteParent: boolean;
  /** The traces it links to. */
  readonly links: readonly TraceIds[];
  /** Its attributes, as they are now, with the component's type and id. */
  readonly attributes: Readonly<Record<string, TelemetryValue>>;
  /** In milliseconds since the epoch, on the performance clock, as `SpanOptions.startTime` is. */
  readonly startTime: number;
  /** On the clock of its start. Undefined until it ends. */
  readonly endTime: number | undefined;
  /** How it failed: its `error.type`, and the error's message. Undefined for a span that hasn't failed. */
  readonly failure: { readonly type: string; readonly message?: string } | undefined;
  /**
   * Whether its protocol refused it (`ISpan.refuse`), such as a request
   * answered with a 4xx, which captures as a failure does, without a status.
   */
  readonly refused: boolean;
  /**
   * The values it captured when it ended, of each kind, as the component's
   * functions gave them, before they were written as attributes, in the order
   * they were given. Empty unless it qualified.
   */
  readonly captured: readonly RecordedCapture[];
  /**
   * The session of the code that started it, as the `session` of the service
   * `start` was given reads it there, which the engine gives the span
   * (OBS-017), so that a test checks that a component starts its spans in the
   * execution's context. Undefined outside an execution, and before `start`,
   * or for a service that gives no `session`.
   */
  readonly session: Session | undefined;
};

/** The values of a kind that a span captured, as the component gave them. */
export type RecordedCapture = { readonly kind: CaptureKind; readonly values: CapturedValues };

/** What `RecordingTelemetry` captures, as the operator's settings would say (OBS-014). */
export type RecordingTelemetryOptions = {
  /** The kinds it captures, or `all`. None by default. */
  readonly capture?: readonly CaptureKind[] | 'all' | undefined;
  /** When: on spans that failed, by default, or on every span. */
  readonly when?: CaptureWhen | undefined;
  /**
   * The headers its handles capture, of a call, a request or a message, in
   * any case, as `TESSERE_TELEMETRY_CAPTURE_HEADERS` names them. None by
   * default.
   */
  readonly headers?: readonly string[] | undefined;
};

/** One value that an instrument recorded, or an observer reported. */
export type RecordedMeasurement = {
  readonly instrument: string;
  readonly kind: 'histogram' | 'counter' | 'upDownCounter' | 'observableUpDownCounter';
  readonly options: InstrumentOptions;
  readonly component: TelemetryComponent;
  readonly value: number;
  readonly attributes: Readonly<Record<string, TelemetryValue>>;
};

type MutableSpan = {
  -readonly [K in keyof RecordedSpan]: RecordedSpan[K];
} & { attributes: Record<string, TelemetryValue>; captured: RecordedCapture[] };

type Observer = {
  instrument: string;
  options: InstrumentOptions;
  component: TelemetryComponent;
  observe: (record: MeasurementRecorder) => void;
};

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

function randomHex(bytes: number): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

// The attributes that have a value: undefined ones are left out, as the
// contract says.
function defined(attributes: TelemetryAttributes | undefined): Record<string, TelemetryValue> {
  const kept: Record<string, TelemetryValue> = {};
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value !== undefined) {
      kept[name] = value;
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

/**
 * Telemetry that keeps everything it records in memory, for the tests of
 * components: the spans, with their parents, attributes and outcomes, and the
 * values instruments record. The span that is current follows the code
 * across `await`, as the real engine's does. A component under test is given
 * `handle(type, id)`, or a provider's handle for each component, which share
 * one trace. With the kinds to capture, its handles capture them, and its
 * spans record them when they end, if they failed or were refused under
 * `failed`, as the engine does, and what it records of
 * `Telemetry` and of captures is written with Core's helpers, without secrets.
 * Each span records the session it starts in, from the service `start` was
 * given, as `session`, rather than as the attributes the engine gives it.
 */
export class RecordingTelemetry implements ITelemetryProvider {
  /** Every span, in the order they started. */
  readonly spans: RecordedSpan[] = [];
  /** Every value recorded, in the order it was recorded. */
  readonly measurements: RecordedMeasurement[] = [];
  /** The services `start` was called for. */
  readonly services: TelemetryService[] = [];
  /** How many times `flush` was called. */
  flushes = 0;
  /**
   * How many times a component gave a span values to capture, whether the
   * kind is captured or not, so that a test checks that a component keeps
   * nothing while a kind isn't captured (OBS-014).
   */
  captureCalls = 0;
  /**
   * How many of the functions that give a span's captured values were
   * called, so that a test checks that nothing is built for a span that
   * doesn't qualify, or isn't recording.
   */
  capturesBuilt = 0;

  private readonly storage = new AsyncLocalStorage<RecordedSpan>();
  private readonly parents = new WeakMap<TraceParent, TraceIds>();
  private readonly observers: Observer[] = [];
  private readonly capture: ReadonlySet<CaptureKind>;
  private readonly when: CaptureWhen;
  private readonly headers: readonly string[];

  /**
   * @param enabled False to give handles that are off, as while telemetry is
   *   off: their `enabled` is false, but they still record what they are
   *   asked to, so that a test sees a component that builds telemetry while
   *   it is off (OBS-006). A component that follows the rule records nothing.
   * @param options The kinds of values its handles capture, and when. None by
   *   default, as a service captures none unless its operator says so.
   */
  constructor(
    private readonly enabled = true,
    options: RecordingTelemetryOptions = {},
  ) {
    this.capture = new Set(options.capture === 'all' ? CAPTURE_KINDS : (options.capture ?? []));
    this.when = options.when ?? 'failed';
    this.headers = Object.freeze((options.headers ?? []).map((name) => name.trim().toLowerCase()));
  }

  forComponent(component: TelemetryComponent): ITelemetry {
    return this.handleFor(component);
  }

  /** The handle of a component of a type, for the test of one component. */
  handle(type: string, id?: string): ITelemetry {
    return this.forComponent({ type, id });
  }

  current(): TraceIds | undefined {
    const span = this.storage.getStore();
    return span === undefined ? undefined : { traceId: span.traceId, spanId: span.spanId, sampled: true };
  }

  start(service: TelemetryService): Promise<void> {
    this.services.push(service);
    return Promise.resolve();
  }

  flush(): Promise<void> {
    this.flushes += 1;
    return Promise.resolve();
  }

  /** The spans with a name, in the order they started. */
  named(name: string): RecordedSpan[] {
    return this.spans.filter((span) => span.name === name);
  }

  /** The spans that are children of a span, in the order they started. */
  childrenOf(parent: RecordedSpan): RecordedSpan[] {
    return this.spans.filter((span) => span.parentSpanId === parent.spanId && span.traceId === parent.traceId);
  }

  /** The values recorded by an instrument, in the order they were recorded. */
  values(instrument: string): RecordedMeasurement[] {
    return this.measurements.filter((measurement) => measurement.instrument === instrument);
  }

  /** Asks every observable instrument for its values, as a collection of metrics does. */
  collect(): void {
    for (const { instrument, options, component, observe } of this.observers) {
      observe((value, attributes) => {
        this.measurements.push({
          instrument,
          kind: 'observableUpDownCounter',
          options,
          component,
          value,
          attributes: defined(attributes),
        });
      });
    }
  }

  // A handle that records for one component, into this telemetry.
  private handleFor(component: TelemetryComponent): ITelemetry {
    const recorder =
      (instrument: string, kind: RecordedMeasurement['kind'], options: InstrumentOptions) =>
      (value: number, attributes?: TelemetryAttributes) => {
        this.measurements.push({ instrument, kind, options, component, value, attributes: defined(attributes) });
      };
    const histogram = (name: string, options: InstrumentOptions): IHistogram => ({
      record: recorder(name, 'histogram', options),
    });
    return {
      enabled: this.enabled,
      span: async (name, options, fn) => {
        const span = this.startSpan(component, name, options);
        try {
          return await span.run(() => fn(span));
        } catch (error) {
          span.fail(error);
          throw error;
        } finally {
          span.end();
        }
      },
      startSpan: (name, options = {}) => this.startSpan(component, name, options),
      extract: (carrier) => this.extract(carrier),
      inject: (carrier) => {
        const current = this.storage.getStore();
        if (current !== undefined) {
          carrier.traceparent = `00-${current.traceId}-${current.spanId}-01`;
        }
      },
      histogram,
      counter: (name, options) => ({ add: recorder(name, 'counter', options) }),
      upDownCounter: (name, options) => ({ add: recorder(name, 'upDownCounter', options) }),
      observableUpDownCounter: (name, options, observe) => {
        this.observers.push({ instrument: name, options, component, observe });
      },
      captures: (kind) => this.enabled && this.capture.has(kind),
      capturedHeaders: () => this.headers,
    };
  }

  // A W3C `traceparent`, as the engine's default propagator reads it.
  private extract(carrier: TraceCarrier): TraceParent | undefined {
    const header = carrier.traceparent;
    const value = typeof header === 'string' ? header : header?.[0];
    const match = value === undefined ? null : TRACEPARENT.exec(value.trim().toLowerCase());
    if (match === null) {
      return undefined;
    }
    const [, version = '', traceId = '', spanId = '', flags = '00'] = match;
    if (version === 'ff' || /^0+$/.test(traceId) || /^0+$/.test(spanId)) {
      return undefined;
    }
    const parent = Object.freeze({}) as TraceParent;
    this.parents.set(parent, { traceId, spanId, sampled: (Number.parseInt(flags, 16) & 1) === 1 });
    return parent;
  }

  private startSpan(component: TelemetryComponent, name: string, options: SpanOptions): ISpan {
    const remote = options.parent === undefined ? undefined : this.parents.get(options.parent);
    const local = this.storage.getStore();
    const links = (options.links ?? []).flatMap((link) => this.parents.get(link) ?? []);
    let traceId = randomHex(16);
    let parentSpanId: string | undefined;
    if (options.root === true) {
      if (remote !== undefined) {
        links.unshift(remote);
      }
    } else if (remote !== undefined) {
      ({ traceId } = remote);
      parentSpanId = remote.spanId;
    } else if (local !== undefined) {
      ({ traceId } = local);
      parentSpanId = local.spanId;
    }

    const record: MutableSpan = {
      name,
      kind: options.kind ?? 'internal',
      component,
      traceId,
      spanId: randomHex(8),
      parentSpanId,
      remoteParent: options.root !== true && remote !== undefined,
      links,
      attributes: {
        'tessere.component.type': component.type,
        ...(component.id === undefined ? {} : { 'tessere.component.id': component.id }),
        ...defined(options.attributes),
      },
      startTime: options.startTime ?? performance.timeOrigin + performance.now(),
      endTime: undefined,
      failure: undefined,
      refused: false,
      captured: [],
      session: this.services.at(-1)?.session?.(),
    };
    this.spans.push(record);

    const ended = () => record.endTime !== undefined;
    // What a component gave to capture, until the span ends.
    const pending: { kind: CaptureKind; values: () => CapturedValues }[] = [];
    return {
      setAttributes: (attributes) => {
        if (!ended()) {
          Object.assign(record.attributes, defined(attributes));
        }
      },
      setName: (renamed) => {
        if (!ended()) {
          record.name = renamed;
        }
      },
      fail: (error) => {
        if (!ended()) {
          const message = messageOf(error);
          record.failure = { type: errorType(error), ...(message === undefined ? {} : { message }) };
        }
      },
      end: (time) => {
        if (!ended()) {
          if (pending.length > 0 && (this.when === 'always' || record.failure !== undefined || record.refused)) {
            this.recordCaptures(record, pending);
          }
          // As @tessere/telemetry-otel ends a span: on the performance
          // clock, which spans start by, and never before its start.
          // Date.now(), to the whole millisecond and running apart from that
          // clock, can be before a short span started.
          record.endTime = Math.max(record.startTime, time ?? performance.timeOrigin + performance.now());
        }
      },
      run: (fn) => this.storage.run(record, fn),
      isRecording: () => !ended(),
      capture: (kind, values) => {
        this.captureCalls += 1;
        if (!ended() && this.capture.has(kind)) {
          pending.push({ kind, values });
        }
      },
      traced: (values) => {
        if (!ended()) {
          Object.assign(record.attributes, tracedAttributes(values));
        }
      },
      refuse: () => {
        if (!ended()) {
          record.refused = true;
        }
      },
    };
  }

  // Builds what a span captured, as the engine does when the span ends: each
  // function is called, and its values are written within the budget. A
  // function that throws adds nothing.
  private recordCaptures(record: MutableSpan, pending: readonly { kind: CaptureKind; values: () => CapturedValues }[]) {
    const entries: [string, unknown][] = [];
    for (const { kind, values } of pending) {
      this.capturesBuilt += 1;
      try {
        const given = values();
        record.captured.push({ kind, values: given });
        entries.push(...Object.entries(given));
      } catch {
        // Capture never fails the work it describes.
      }
    }
    Object.assign(record.attributes, capturedAttributes(entries));
  }
}
