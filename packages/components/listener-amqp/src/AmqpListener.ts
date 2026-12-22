import type {
  BlockSpan,
  Config,
  Execution,
  IDebugger,
  IEventEmitter,
  IHistogram,
  IInjectable,
  IListener,
  ILogger,
  IResolver,
  ISpan,
  ITelemetry,
  ListenerContext,
  SourceLocation,
  TraceCarrier,
  TracedBlock,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  captureConditionReads,
  capturedBody,
  captures,
  debugName,
  headerAttributes,
  headerMask,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  refuse,
  sessionAttributes,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { calledMask, callees } from '@tessere/schema';
import type { Callees } from '@tessere/schema';
import type {
  AmqpConnectionOptions,
  AmqpConnectionSettings,
  AmqpConsumer,
  AmqpDelivery,
  AmqpFormat,
  ConsumedMessage,
  Settlement,
} from '@tessere/amqp';
import { amqpConnection } from '@tessere/amqp';
import type { AmqpRoute, MessageAction } from './AmqpRoute';
import { createConsumer } from './Client';
import { injectedMessage, readMessage } from './Message';
import { Work } from './Work';
import type { WorkflowCall } from './WorkflowCall';

/** An `AmqpListener`'s `Config`. */
export type AmqpListenerConfig = Config &
  AmqpConnectionSettings & {
    /** How many messages of each address the broker may send ahead of their settlement: 10 if not given. */
    prefetch?: number;
    /** How many messages it handles at the same time: 10 if not given. */
    concurrency?: number;
    /** Milliseconds the runs in progress get to finish when it stops: 10000 if not given. */
    drainTimeout?: number;
  };

/** What an `AmqpListener` may be made without. */
export type AmqpListenerOptions = {
  readonly description?: string | undefined;
  /** Whether it consumes anything: true if not given. */
  readonly enabled?: boolean | undefined;
  /** The session mapping (EXC-004), from `message`. Undefined for none. */
  readonly session?: IResolver | undefined;
  /**
   * What also goes on the span of each message (LSN-011, OBS-013): a list of
   * the names of the session's values, each as `tessere.session.<name>`,
   * beside its id; or a map of values, by name, each as
   * `tessere.traced.<name>`, resolved once the message is handled, from
   * `message` and `session`. Undefined for none.
   */
  readonly traced?: readonly string[] | Readonly<Record<string, IResolver>> | undefined;
  /**
   * For each message it handles, a consumer span of the listener's, with a
   * span inside it for each route tried, and its duration (OBS-003, OBS-004,
   * OBS-011). Undefined to record nothing.
   */
  readonly telemetry?: ITelemetry | undefined;
  /**
   * Its debugger handle, `$debug`: in debug mode, each message a route takes
   * is a frame, at the route, with a point at the message, at each attempt
   * of its call, and at a failure of the script, or of the message, before
   * the listener retries or rejects it because of it (DBG-011). Undefined to
   * report nothing.
   */
  readonly debug?: IDebugger | undefined;
  /**
   * Where the listener is written (`$source`), which its spans give as
   * `code.file.path` and `code.line.number` (OBS-011). Undefined for a
   * listener built in code.
   */
  readonly source?: SourceLocation | undefined;
};

/** The events an AMQP listener emits. */
export type AmqpListenerEvent =
  | 'session.unmapped'
  | 'message.received'
  | 'message.unmatched'
  | 'message.completed'
  | 'message.retried'
  | 'message.requeued'
  | 'message.rejected'
  | 'message.failed'
  | 'traced.failed';

/** How a message's handling ended, as `inject` gives it, and what the listener does next with it. */
export type AmqpReply = {
  /** The route that took it. Undefined for a message no route took. */
  readonly route?: string;
  readonly outcome: 'completed' | 'unmatched' | 'rejected' | 'failed';
  readonly action: MessageAction;
  /** For `retry`, milliseconds before the next attempt. */
  readonly delay?: number;
  /** For `completed`, the result of its workflow or agent. */
  readonly result?: WorkflowResult;
};

// How one message is handled: as one the listener reads, or once, as a
// test's, which says what would happen next rather than wait for it.
// `faults` counts the faults the script did not cause that it met before.
type Mode = {
  readonly attempt: number;
  readonly once: boolean;
  readonly signal?: AbortSignal | undefined;
  readonly faults?: number;
};

// How a message's handling ended; how it is settled, if it is; why, for a
// rejection; and, after a fault the script did not cause, in how many
// milliseconds it is handled again.
type Decision = {
  readonly reply: AmqpReply;
  readonly settlement: Settlement | undefined;
  readonly reason?: string;
  // For a rejection, its reason, whenever it was decided.
  readonly rejected?: string;
  readonly again?: number;
};

const TYPE = 'AmqpListener';
// Where a message's application properties are, for its expressions, whose
// headers of OBS-012 no traced value records.
const HEADERS = ['message.properties'];
const headerMasked = headerMask(HEADERS);
const DEFAULT_PREFETCH = 10;
const DEFAULT_CONCURRENCY = 10;
const DEFAULT_DRAIN_TIMEOUT = 10_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Milliseconds since `start`, to a tenth.
// What the debug points of a message expose of its execution (EXC-002): its
// values, without the service's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config'));
}

// Why a message is rejected: the reason and the problems its event gives, and
// the error, which its debug point reports. `recorded` when the error is
// already on its route's span, where it occurred, as a condition's that
// throws.
type Rejection = {
  readonly reason: string;
  readonly problems: unknown[];
  readonly error: unknown;
  readonly recorded?: boolean;
};

// The route that took a message, or that rejects it, with its span, which
// stays open for the route's work, and why it rejects it, if it does.
type Taken = { readonly route: AmqpRoute; readonly span: ISpan; readonly rejection?: Rejection | undefined };

// The spans of a message (OBS-011): the listener's, the consumer span, in
// which the listener emits its own events, and that of the route that took
// it, in which the route's work runs. Each is NOOP_SPAN while telemetry is
// off.
type Spans = { readonly message: ISpan; readonly route: ISpan };

// A message's body as its span captures it (OBS-014, OBS-016): as its
// route's format read it; or, for bytes read in Base64, or that can't be
// read in their format, as their content type and size. Nothing for a body
// that isn't bytes and can't be read, nor for none.
function capturedMessage(message: ConsumedMessage, read: unknown, format: AmqpFormat, unread: boolean): unknown {
  const { body, contentType } = message;
  if (body.kind === 'data' && (format === 'base64' || unread)) {
    return capturedBody(body.bytes, contentType ?? undefined);
  }
  return unread || body.kind === 'none' ? undefined : capturedBody(read);
}

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: AmqpListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// Waits, and resolves true, or false when the signal is aborted first.
function sleep(delay: number, signal: AbortSignal | undefined): Promise<boolean> {
  if (signal?.aborted === true) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted);
      resolve(true);
    }, delay);
    const aborted = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

// The settlement of an action: what the broker is told.
function settlementOf(action: 'reject' | 'skip'): Settlement {
  return action === 'skip' ? 'accept' : 'reject';
}

/**
 * Consumes the messages of queues on brokers that speak AMQP 1.0, such as
 * RabbitMQ and ActiveMQ, and runs a workflow or agent for each: the script
 * type `AmqpListener`. Each message is handled in an execution of its own
 * (LSN-007), with the message as `message`, and settled only once its
 * handling has ended, so that none is lost.
 */
export class AmqpListener implements IListener, IInjectable {
  private readonly what: string;
  private readonly connection: AmqpConnectionOptions;
  private readonly enabled: boolean;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly durations: IHistogram;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly tracedList: readonly string[] | undefined;
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its routes (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;
  private routes: AmqpRoute[] = [];
  // The routes of each address, in the order the script gives them.
  private readonly byAddress = new Map<string, AmqpRoute[]>();
  // What the listener was started with. Undefined while it is stopped.
  private started: ListenerContext | undefined;
  private consumer: AmqpConsumer | undefined;
  private work: Work<AmqpDelivery> | undefined;
  // Ends every wait when the listener stops.
  private halt = new AbortController();
  private stopping = false;
  // The names and attributes of the spans of the listener and of its routes,
  // built the first time telemetry records one, and kept: they are the same
  // for every message (OBS-011).
  private named: BlockSpan | undefined;
  private readonly routeNames = new WeakMap<AmqpRoute, BlockSpan>();

  /**
   * @param logger The system log, for starting and stopping, connections,
   *   and faults the script did not cause.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go with another.
   */
  constructor(
    private readonly id: string,
    private readonly config: AmqpListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<AmqpListenerEvent>,
    private readonly options: AmqpListenerOptions = {},
  ) {
    this.what = `AmqpListener '${id}'`;
    this.connection = amqpConnection(config, this.what);
    for (const [name, value, least] of [
      ['prefetch', config.prefetch, 1],
      ['concurrency', config.concurrency, 1],
      ['drainTimeout', config.drainTimeout, 0],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < least)) {
        throw new Error(`${this.what}: ${name} must be a whole number, ${String(least)} or more`);
      }
    }
    for (const warning of this.connection.warnings) {
      logger.warn(warning, { listener: id });
    }
    this.enabled = options.enabled ?? true;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.durations = this.telemetry.histogram('messaging.process.duration', {
      description: 'How long handling a message of an AMQP broker takes',
      duration: true,
    });
    this.tracedList = isList(options.traced) ? options.traced : undefined;
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.tracedMaps = new TracedMaps(this.telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      // What reads a header of OBS-012, and, in a map that reads what a
      // call gave back, what the Result of its workflow or agent marks
      // sensitive.
      mask: (resolver, block) =>
        headerMasked(resolver) ?? (block.called === undefined ? undefined : calledMask(resolver, block.called)),
    });
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  getType(): string {
    return TYPE;
  }

  getConfig(): AmqpListenerConfig {
    return this.config;
  }

  /**
   * Sets the routes, by address, in the order the script gives them.
   *
   * @throws Error if two routes of an address read it in different formats.
   */
  setRoutes(routes: readonly AmqpRoute[] | undefined): void {
    this.routes = [...(routes ?? [])];
    this.byAddress.clear();
    for (const route of this.routes) {
      const ofAddress = this.byAddress.get(route.address);
      const first = ofAddress?.[0];
      if (first !== undefined && first.format !== route.format) {
        throw new Error(
          `${this.what}: the routes '${first.getId()}' and '${route.getId()}' read the address '${route.address}' in ` +
            'different formats. The routes of an address read it alike, since each message is read once, before a route takes it',
        );
      }
      if (ofAddress === undefined) {
        this.byAddress.set(route.address, [route]);
      } else {
        ofAddress.push(route);
      }
    }
  }

  /**
   * Connects, signs in, and reads the routes' addresses (LSN-001). It
   * resolves once the broker has attached a receiver to each.
   *
   * @throws Error if it is already started, or the broker can't be reached,
   *   or refuses it, or one of its addresses.
   */
  async start(context: ListenerContext): Promise<void> {
    if (this.started !== undefined) {
      throw new Error(`${this.what} is already started`);
    }
    const ids = new Set<string>();
    for (const route of this.routes) {
      if (ids.has(route.getId())) {
        throw new Error(`${this.what} has two routes with the id '${route.getId()}'`);
      }
      ids.add(route.getId());
    }
    this.started = context;
    if (!this.enabled) {
      this.logger.info('The AMQP listener is disabled, so it consumes nothing', { listener: this.id });
      return;
    }
    this.stopping = false;
    this.halt = new AbortController();
    const consumer = createConsumer({
      connection: this.connection,
      name: this.id,
      what: this.what,
      logger: this.logger,
      logFields: { listener: this.id },
    });
    this.consumer = consumer;
    this.work = new Work<AmqpDelivery>(this.config.concurrency ?? DEFAULT_CONCURRENCY, (delivery) =>
      this.handle(delivery),
    );
    const prefetch = this.config.prefetch ?? DEFAULT_PREFETCH;
    try {
      await consumer.start(
        [...this.byAddress.keys()].map((address) => ({ address, prefetch })),
        {
          message: (delivery) => {
            this.received(delivery);
          },
        },
      );
    } catch (error) {
      this.consumer = undefined;
      this.work = undefined;
      this.started = undefined;
      throw error;
    }
    this.logger.info('The AMQP listener started', { listener: this.id, addresses: [...this.byAddress.keys()] });
  }

  /**
   * Stops reading, gives back the messages it holds that haven't started,
   * and lets the runs in progress finish, for up to the drain timeout
   * (LSN-002), settling each, before it closes the connection.
   */
  async stop(): Promise<void> {
    if (this.started === undefined) {
      return;
    }
    this.started = undefined;
    this.stopping = true;
    const consumer = this.consumer;
    const work = this.work;
    this.consumer = undefined;
    this.work = undefined;
    if (consumer === undefined || work === undefined) {
      return;
    }
    consumer.pause();
    const dropped = work.clear();
    for (const delivery of dropped) {
      delivery.settle('release');
    }
    this.halt.abort();
    await this.drain(work);
    await consumer.stop();
    this.logger.info('The AMQP listener stopped', { listener: this.id, released: dropped.length });
  }

  /**
   * Handles one message without being started (`IInjectable`), such as one a
   * test describes: as one it reads, in an execution of its own, running its
   * workflow or agent once. It says what it did, and what it would do next,
   * and settles nothing.
   *
   * @param event The message: its `address`; `value` or `bytes`; its
   *   properties and annotations; and which `attempt` of it this is.
   * @throws Error if no route reads its address.
   */
  async inject(context: ListenerContext, event: unknown): Promise<AmqpReply> {
    const { message, attempt } = injectedMessage(event, [...this.byAddress.keys()], this.what);
    const { reply } = await this.process(context, message, { attempt, once: true });
    return reply;
  }

  // A message the consumer delivers: handled in its turn, or given back
  // when the listener stops.
  private received(delivery: AmqpDelivery): void {
    if (this.stopping || this.work === undefined) {
      delivery.settle('release');
      return;
    }
    this.work.add(delivery);
  }

  // One message the consumer delivered. After a fault the script did not
  // cause, it is handled again, and it is settled only once its handling
  // ends: given back, if the listener stops first.
  private async handle(delivery: AmqpDelivery): Promise<void> {
    const signal = AbortSignal.any([delivery.signal, this.halt.signal]);
    const [first] = this.byAddress.get(delivery.message.address) ?? [];
    for (let faults = 0; ; faults += 1) {
      const context = this.started;
      if (context === undefined || first === undefined || signal.aborted) {
        delivery.settle('release');
        return;
      }
      const mode: Mode = { attempt: 1, once: false, signal, faults };
      let decision: Decision;
      try {
        decision = await this.process(context, delivery.message, mode);
      } catch (error) {
        // No execution could be started for it.
        decision = this.fault(first, delivery.message, error, mode);
      }
      if (decision.again === undefined) {
        if (decision.settlement !== undefined) {
          delivery.settle(decision.settlement, decision.reason);
        }
        return;
      }
      if (!(await sleep(decision.again, signal))) {
        delivery.settle('release');
        return;
      }
    }
  }

  // Handles one message in an execution of its own (LSN-007), whose session
  // the runtime gives from the session mapping (EXC-004), in a consumer span
  // of the listener's, `AmqpListener(orders)`, which starts when the message
  // was read, and goes on with the trace its publisher sent (OBS-011). The
  // routes of its address are tried in it, each in a span of its own, so a
  // message no route takes has one too. The listener emits its own events in
  // it, whatever route's span is current. Once the message is handled, the
  // span gets the values of the listener's traced map (OBS-013), and what it
  // captures of `requests` (OBS-014).
  private async process(context: ListenerContext, message: ConsumedMessage, mode: Mode): Promise<Decision> {
    const routes = this.byAddress.get(message.address) ?? [];
    const [first] = routes;
    if (first === undefined) {
      throw new Error(`${this.what} has no route for the address '${message.address}'`);
    }
    const { value, problem } = readMessage(message, first.format);
    // On the performance clock, as the telemetry times the spans under it.
    const received = performance.timeOrigin + performance.now();
    return context.execute({ values: { message: value }, session: this.options.session }, (execution) => {
      // While telemetry is off, nothing is built for it (OBS-006).
      const on = this.telemetry.enabled;
      const span = on ? this.startMessage(message, execution, received) : NOOP_SPAN;
      if (on) {
        this.capturing(span, message, value.value, first.format, problem !== undefined);
      }
      return span.run(async (): Promise<Decision> => {
        try {
          const fields = {
            address: message.address,
            ...(message.messageId === null ? {} : { messageId: message.messageId }),
          };
          if (execution.sessionError !== undefined) {
            this.events.emit('session.unmapped', { ...fields, error: execution.sessionError });
          }
          // A message whose body can't be read is rejected by the first route
          // of its address: no condition can choose another for it, so none
          // is evaluated, and the route's span has no `tessere.condition`.
          const taken: Taken | undefined =
            problem === undefined
              ? await this.match(routes, execution)
              : {
                  route: first,
                  span: this.startRoute(first),
                  rejection: { reason: 'format', problems: [problem], error: new Error(problem) },
                };
          if (taken === undefined) {
            // The spans of its routes say why: each condition was false. It
            // isn't a failure of the service's, as a request that no route
            // takes isn't, so it fails nothing. `messaging.process.duration`
            // counts only the messages a route took.
            this.events.emit('message.unmatched', fields);
            if (on) {
              span.setAttributes({ 'tessere.outcome': 'unmatched' });
            }
            return {
              reply: { outcome: 'unmatched', action: 'reject' },
              settlement: 'reject',
              reason: 'no route of the listener takes it',
            };
          }
          const { route, rejection } = taken;
          const spans: Spans = { message: span, route: taken.span };
          // A rejection fails the message's span, and the route's, unless
          // that already holds the error where it occurred: the route's span
          // keeps its own error, and the message's says why it was rejected.
          const rejecting: Spans = rejection?.recorded === true ? { message: span, route: NOOP_SPAN } : spans;
          if (on) {
            span.setAttributes({ 'tessere.route.id': route.getId() });
          }
          const start = performance.now();
          // A message a route takes is a debug frame of its own, at the
          // route, the first of its execution, on a thread named after the
          // message, from a point that exposes it (DBG-011). The route's
          // work runs in its span: the mapping of its call's parameters, and
          // each run of what it calls, which that names.
          const source = route.getSource();
          const frame = {
            name: debugName('Route', route.getId()),
            thread: message.messageId === null ? message.address : `${message.address} ${message.messageId}`,
            source,
          };
          let decision: Decision;
          try {
            decision = await spans.route.run(() =>
              this.debug.frame(frame, async () => {
                if (this.debug.enabled) {
                  await this.debug.point({ name: 'event', source, values: { message: value } });
                  if (rejection !== undefined) {
                    await this.debug.point({
                      name: 'failure',
                      source,
                      values: executionValues(execution),
                      error: rejection.error,
                    });
                  }
                }
                return rejection === undefined
                  ? this.run(context, execution, route, message, fields, mode, spans)
                  : this.reject(route, fields, rejection.reason, rejection.problems, rejecting);
              }),
            );
          } catch (error) {
            this.failSpans(spans, error);
            decision = this.fault(route, message, error, mode);
          } finally {
            await this.traceRoute(route, spans.route, execution);
            spans.route.end();
          }
          const { outcome } = decision.reply;
          if (on) {
            span.setAttributes({ 'tessere.outcome': outcome });
            this.durations.record(since(start), {
              'messaging.system': 'amqp',
              'messaging.operation.name': 'process',
              'messaging.destination.name': message.address,
              'tessere.route.id': route.getId(),
              'tessere.outcome': outcome,
              'error.type':
                outcome === 'completed'
                  ? undefined
                  : decision.again === undefined
                    ? (decision.rejected ?? route.getCall().kind)
                    : 'internal',
              'tessere.component.id': this.id,
            });
          }
          return decision;
        } finally {
          // The listener's map reads the message as it was read, whatever
          // route took it, if any.
          if (this.tracedMap !== undefined) {
            const named = this.named ?? blockSpan(TYPE, this.id);
            const { config, session } = execution.values();
            await this.tracedMaps.record(
              span,
              { key: this, type: TYPE, id: this.id, name: named.name, traced: this.tracedMap },
              { config, session, message: value },
            );
          }
          span.end();
        }
      });
    });
  }

  // Gives a route's span the values of its traced map (OBS-013), once the
  // message is handled, in the scope of its call: `message`, `session`,
  // `config`, and `workflow` or `agent`, the result of what it called, once
  // it has one. `vars` is there, undefined, as no scope of `traced` has it.
  private async traceRoute(route: AmqpRoute, span: ISpan, execution: Execution): Promise<void> {
    const map = route.getTraced();
    if (map === undefined || !span.isRecording()) {
      return;
    }
    const named = this.routeNames.get(route) ?? blockSpan('Route', route.getId());
    await this.tracedMaps.record(
      span,
      {
        key: route,
        type: 'Route',
        id: route.getId(),
        name: named.name,
        traced: map,
        called: callees([route.getCall()]),
      },
      { ...execution.values(), vars: undefined },
    );
  }

  // Gives a message's span what it received, which it captures when it ends,
  // if it qualifies (OBS-014): its body, as the first route of its address
  // read it, or, for bytes read in Base64, or that can't be read, as their
  // content type and size, and the application properties the operator
  // names, never those of OBS-012. A message gets no answer, so nothing else
  // is captured. Nothing is made, not even the function, unless the span
  // captures `requests`.
  private capturing(span: ISpan, message: ConsumedMessage, read: unknown, format: AmqpFormat, unread: boolean): void {
    if (!captures(this.telemetry, 'requests') || !span.isRecording()) {
      return;
    }
    capture(span, 'requests', () => ({
      'tessere.messaging.message.body': capturedMessage(message, read, format, unread),
      ...headerAttributes(this.telemetry, 'tessere.messaging.header.', message.properties),
    }));
  }

  // Starts a message's consumer span, named for the listener as the script
  // writes it, with the attributes of OpenTelemetry's conventions for
  // messaging. The route that takes the message is known only once its
  // routes are tried, in the span: `tessere.route.id` follows then.
  private startMessage(message: ConsumedMessage, execution: Execution, received: number): ISpan {
    const named = (this.named ??= blockSpan(TYPE, this.id, { source: this.options.source }));
    return this.telemetry.startSpan(named.name, {
      kind: 'consumer',
      parent: this.telemetry.extract(carrierOf(message)),
      startTime: received,
      attributes: {
        ...named.attributes,
        'messaging.system': 'amqp',
        'messaging.operation.name': 'process',
        'messaging.operation.type': 'process',
        'messaging.destination.name': message.address,
        'messaging.message.id': message.messageId ?? undefined,
        'messaging.message.conversation_id': message.correlationId ?? undefined,
        'messaging.message.body.size': message.size,
        ...sessionAttributes(execution.session, this.tracedList),
      },
    });
  }

  // Starts the span of a route the listener tries, the child of the
  // message's (OBS-011): `Route(orders)`, with the route's `code.*`. Its name
  // and attributes are built the first time, and kept. While telemetry is
  // off, it builds nothing, and gives NOOP_SPAN (OBS-006).
  private startRoute(route: AmqpRoute): ISpan {
    if (!this.telemetry.enabled) {
      return NOOP_SPAN;
    }
    let named = this.routeNames.get(route);
    if (named === undefined) {
      named = blockSpan('Route', route.getId(), { source: route.getSource() });
      this.routeNames.set(route, named);
    }
    return this.telemetry.startSpan(named.name, { attributes: named.attributes });
  }

  // Tries the routes of a message's address in order, each in a span of its
  // own, with the result of its condition, if it has one, as
  // `tessere.condition` (OBS-011). The first whose condition holds takes the
  // message, and its span stays open for its work; the routes after it are
  // never tried, and have none. A route whose condition is false ends its
  // span at once. One whose condition throws rejects the message, and its
  // span fails with the error, which occurred there (OBS-011). What a
  // route's condition read, a header of OBS-012 and `vars` as `REDACTED`,
  // its span captures when it ends, if the operator captures conditions and
  // it qualifies (OBS-014). Undefined for a message no route takes.
  private async match(routes: readonly AmqpRoute[], execution: Execution): Promise<Taken | undefined> {
    for (const route of routes) {
      const span = this.startRoute(route);
      const values = execution.values();
      captureConditionReads(this.telemetry, span, route.getCondition(), values, headerMasked);
      let holds: boolean;
      try {
        holds = await span.run(() => route.takes(values));
      } catch (error) {
        span.fail(error);
        return { route, span, rejection: { reason: 'condition', problems: [messageOf(error)], error, recorded: true } };
      }
      if (span.isRecording() && route.hasCondition()) {
        span.setAttributes({ 'tessere.condition': holds });
      }
      if (holds) {
        return { route, span };
      }
      span.end();
    }
    return undefined;
  }

  // Emits one of the listener's own events in the message's span, whose
  // record carries it, whatever block's span is current, such as the
  // route's: those are for what the script's blocks do (OBS-011).
  private emit(spans: Spans, name: AmqpListenerEvent, data: Record<string, unknown>): void {
    spans.message.run(() => {
      this.events.emit(name, data);
    });
  }

  // Fails the message's span, and the span of its route, which mirrors it
  // (OBS-011).
  private failSpans(spans: Spans, error: unknown): void {
    spans.route.fail(error);
    spans.message.fail(error);
  }

  // Runs a route's call for a message: maps its parameters once, and runs its
  // workflow or agent, again after a failure for as long as the route says,
  // keeping its result as `workflow` or `agent`.
  private async run(
    context: ListenerContext,
    execution: Execution,
    route: AmqpRoute,
    message: ConsumedMessage,
    fields: Readonly<Record<string, unknown>>,
    mode: Mode,
    spans: Spans,
  ): Promise<Decision> {
    const call = route.getCall();
    const called = { ...fields, route: route.getId(), [call.kind]: call.getWorkflowId() };
    this.emit(spans, 'message.received', { ...called, deliveryCount: message.deliveryCount });
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      await this.failed(call, execution, error);
      // The mapping is the route's own work: its span keeps the error, where
      // it occurred, and the message's says why it was rejected (OBS-011).
      spans.route.fail(error);
      return this.reject(route, called, 'mapping', [messageOf(error)], { ...spans, route: NOOP_SPAN });
    }
    const start = performance.now();
    for (let attempt = mode.attempt; ; attempt += 1) {
      // The call's point, once its parameters are mapped, at each attempt
      // (DBG-011). The run of what it calls has a frame of its own.
      if (this.debug.enabled) {
        await this.debug.point({
          name: 'call',
          source: call.getSource(),
          values: { ...executionValues(execution), params },
          ...(attempt === 1 ? {} : { note: `attempt ${String(attempt)}` }),
        });
      }
      let result: WorkflowResult;
      try {
        result = await context.workflowResolver(call.getWorkflowId(), params as WorkflowRequest);
      } catch (error) {
        if (error instanceof WorkflowParamsError) {
          await this.failed(call, execution, error, { params });
          return this.reject(route, called, 'parameters', [...error.problems], spans);
        }
        const next = route.afterFailure(attempt);
        if (next.action === 'retry') {
          // The workflow or agent reports its own failure, with the error
          // (WF-041); the listener says that it runs again, and when.
          this.emit(spans, 'message.retried', { ...called, reason: call.kind, attempt, delay: next.delay });
          if (mode.once) {
            this.failSpans(spans, error);
            return {
              reply: { route: route.getId(), outcome: 'failed', action: 'retry', delay: next.delay },
              settlement: undefined,
            };
          }
          if (!(await sleep(next.delay, mode.signal))) {
            // The delivery went with its connection, or the listener stops:
            // the broker delivers the message again.
            this.failSpans(spans, error);
            return { reply: { route: route.getId(), outcome: 'failed', action: 'retry' }, settlement: 'release' };
          }
          continue;
        }
        this.failSpans(spans, error);
        if (next.action === 'requeue') {
          this.emit(spans, 'message.requeued', { ...called, reason: call.kind, duration: since(start) });
          return { reply: { route: route.getId(), outcome: 'failed', action: 'requeue' }, settlement: 'requeue' };
        }
        this.emit(spans, 'message.failed', {
          ...called,
          reason: call.kind,
          attempts: attempt,
          action: next.action,
          duration: since(start),
        });
        return {
          reply: { route: route.getId(), outcome: 'failed', action: next.action },
          settlement: settlementOf(next.action),
          reason: `its ${call.kind} failed: ${messageOf(error)}`,
        };
      }
      execution.set(call.kind, result);
      this.emit(spans, 'message.completed', { ...called, attempts: attempt, duration: since(start) });
      return { reply: { route: route.getId(), outcome: 'completed', action: 'accept', result }, settlement: 'accept' };
    }
  }

  // A message that can't be handled as it is, and would fail the same way
  // again: rejected, for the broker to dead-letter, or skipped.
  // Reports a failure of the script's at a call, before the message is
  // rejected because of it: its parameters can't be mapped, or what it calls
  // rejects them (DBG-011). A failure of the workflow or agent is its own to
  // report.
  private async failed(
    call: WorkflowCall,
    execution: Execution,
    error: unknown,
    values: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'failure',
        source: call.getSource(),
        values: { ...executionValues(execution), ...values },
        error,
      });
    }
  }

  // A message that can't be handled as it is. Its route refused it, so its
  // spans are refused too, which captures them as a failure (OBS-014).
  private reject(
    route: AmqpRoute,
    fields: Readonly<Record<string, unknown>>,
    reason: string,
    problems: unknown[],
    spans: Spans,
  ): Decision {
    const action = route.afterRejection();
    this.failSpans(spans, reason);
    refuse(spans.message);
    refuse(spans.route);
    this.emit(spans, 'message.rejected', { ...fields, route: route.getId(), reason, problems, action });
    const text = problems.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('; ');
    return {
      reply: { route: route.getId(), outcome: 'rejected', action },
      settlement: settlementOf(action),
      reason: `${reason}: ${text}`,
      rejected: reason,
    };
  }

  // A message failed for a reason the script did not cause: the operator
  // needs the error itself (LOG-021), and the message is handled again, after
  // the delays of its route, or of the first route of its address when no
  // execution could be started for it.
  private fault(route: AmqpRoute, message: ConsumedMessage, error: unknown, mode: Mode): Decision {
    const fields = {
      address: message.address,
      ...(message.messageId === null ? {} : { messageId: message.messageId }),
    };
    this.logger.error('An AMQP message failed unexpectedly', {
      listener: this.id,
      ...fields,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
    const attempt = (mode.faults ?? 0) + 1;
    const delay = route.delay(attempt);
    this.events.emit('message.retried', { ...fields, route: route.getId(), reason: 'internal', attempt, delay });
    return {
      reply: { route: route.getId(), outcome: 'failed', action: 'retry', delay },
      settlement: undefined,
      again: delay,
    };
  }

  // Waits for runs to finish, for up to the drain timeout. A run can't be
  // cancelled yet (WF-007), so a run still going is only counted.
  private async drain(work: Work<AmqpDelivery>): Promise<void> {
    const drainTimeout = this.config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      work.settled().then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, drainTimeout);
      }),
    ]);
    clearTimeout(timer);
    if (!drained) {
      this.logger.warn('Runs were still going after the drain timeout', {
        listener: this.id,
        drainTimeout,
        running: work.active,
      });
    }
  }
}

// The trace a message's publisher sent: in its message annotations, where a
// broker may set it, and else in its application properties, as the W3C's
// draft for AMQP says.
function carrierOf(message: ConsumedMessage): TraceCarrier {
  const carrier: Record<string, string> = {};
  for (const name of ['traceparent', 'tracestate']) {
    const value = message.annotations[name] ?? message.properties[name];
    if (typeof value === 'string') {
      carrier[name] = value;
    }
  }
  return carrier;
}
