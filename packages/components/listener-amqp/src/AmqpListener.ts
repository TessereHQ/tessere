import type {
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
  TraceCarrier,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import {
  debugName,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  sessionAttributes,
  WorkflowParamsError,
} from '@tessere/core';
import type {
  AmqpConnectionOptions,
  AmqpConnectionSettings,
  AmqpConsumer,
  AmqpDelivery,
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
   * The names of the session's values that also go on the span of each
   * message, as `tessere.session.<name>`, beside its id (LSN-011). Undefined
   * for none.
   */
  readonly traced?: readonly string[] | undefined;
  /** A consumer span for each message it handles, and its duration (OBS-003, OBS-004). Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
  /**
   * Its debugger handle, `$debug`: in debug mode, each message a route takes
   * is a frame, at the route, with a point at the message, at each attempt
   * of its call, and at a failure of the script, or of the message, before
   * the listener retries or rejects it because of it (DBG-011). Undefined to
   * report nothing.
   */
  readonly debug?: IDebugger | undefined;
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
  | 'message.failed';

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
  readonly again?: number;
};

const TYPE = 'AmqpListener';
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
// the error, which its debug point reports.
type Rejection = { readonly reason: string; readonly problems: unknown[]; readonly error: unknown };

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
  // the runtime gives from the session mapping (EXC-004). A message no route
  // takes makes no span; any other is handled in a consumer span, which goes
  // on with the trace its publisher sent.
  private async process(context: ListenerContext, message: ConsumedMessage, mode: Mode): Promise<Decision> {
    const routes = this.byAddress.get(message.address) ?? [];
    const [first] = routes;
    if (first === undefined) {
      throw new Error(`${this.what} has no route for the address '${message.address}'`);
    }
    const { value, problem } = readMessage(message, first.format);
    const received = Date.now();
    return context.execute({ values: { message: value }, session: this.options.session }, async (execution) => {
      const fields = {
        address: message.address,
        ...(message.messageId === null ? {} : { messageId: message.messageId }),
      };
      if (execution.sessionError !== undefined) {
        this.events.emit('session.unmapped', { ...fields, error: execution.sessionError });
      }
      // A message whose body can't be read is rejected by the first route of
      // its address: no condition can choose another for it.
      let route = first;
      let rejection: Rejection | undefined =
        problem === undefined ? undefined : { reason: 'format', problems: [problem], error: new Error(problem) };
      if (rejection === undefined) {
        const taken = await this.match(routes, execution);
        if (taken === undefined) {
          this.events.emit('message.unmatched', fields);
          return {
            reply: { outcome: 'unmatched', action: 'reject' },
            settlement: 'reject',
            reason: 'no route of the listener takes it',
          };
        }
        route = taken.route;
        rejection = taken.rejection;
      }
      // While telemetry is off, nothing is built for it (OBS-006).
      const on = this.telemetry.enabled;
      const span = on
        ? this.telemetry.startSpan(`process ${message.address}`, {
            kind: 'consumer',
            parent: this.telemetry.extract(carrierOf(message)),
            startTime: received,
            attributes: {
              'messaging.system': 'amqp',
              'messaging.operation.name': 'process',
              'messaging.operation.type': 'process',
              'messaging.destination.name': message.address,
              'messaging.message.id': message.messageId ?? undefined,
              'messaging.message.conversation_id': message.correlationId ?? undefined,
              'messaging.message.body.size': message.size,
              'tessere.route.id': route.getId(),
              ...sessionAttributes(execution.session, this.options.traced),
            },
          })
        : NOOP_SPAN;
      const start = performance.now();
      // A message a route takes is a debug frame of its own, at the route,
      // the first of its execution, on a thread named after the message,
      // from a point that exposes it (DBG-011).
      const source = route.getSource();
      const frame = {
        name: debugName('Route', route.getId()),
        thread: message.messageId === null ? message.address : `${message.address} ${message.messageId}`,
        source,
      };
      let decision: Decision;
      try {
        decision = await span.run(() =>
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
              ? this.run(context, execution, route, message, fields, mode, span)
              : this.reject(route, fields, rejection.reason, rejection.problems, span);
          }),
        );
      } catch (error) {
        span.fail(error);
        decision = this.fault(route, message, error, mode);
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
                ? (rejection?.reason ?? route.getCall().kind)
                : 'internal',
          'tessere.component.id': this.id,
        });
      }
      span.end();
      return decision;
    });
  }

  // The first route of a message's address whose condition holds, or whose
  // condition failed, which rejects it.
  private async match(
    routes: readonly AmqpRoute[],
    execution: Execution,
  ): Promise<{ route: AmqpRoute; rejection?: Rejection } | undefined> {
    for (const route of routes) {
      try {
        if (await route.takes(execution.values())) {
          return { route };
        }
      } catch (error) {
        return { route, rejection: { reason: 'condition', problems: [messageOf(error)], error } };
      }
    }
    return undefined;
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
    span: ISpan,
  ): Promise<Decision> {
    const call = route.getCall();
    const called = { ...fields, route: route.getId(), [call.kind]: call.getWorkflowId() };
    this.events.emit('message.received', { ...called, deliveryCount: message.deliveryCount });
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      await this.failed(call, execution, error);
      return this.reject(route, called, 'mapping', [messageOf(error)], span);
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
          return this.reject(route, called, 'parameters', [...error.problems], span);
        }
        const next = route.afterFailure(attempt);
        if (next.action === 'retry') {
          // The workflow or agent reports its own failure, with the error
          // (WF-041); the listener says that it runs again, and when.
          this.events.emit('message.retried', { ...called, reason: call.kind, attempt, delay: next.delay });
          if (mode.once) {
            span.fail(error);
            return {
              reply: { route: route.getId(), outcome: 'failed', action: 'retry', delay: next.delay },
              settlement: undefined,
            };
          }
          if (!(await sleep(next.delay, mode.signal))) {
            // The delivery went with its connection, or the listener stops:
            // the broker delivers the message again.
            span.fail(error);
            return { reply: { route: route.getId(), outcome: 'failed', action: 'retry' }, settlement: 'release' };
          }
          continue;
        }
        span.fail(error);
        if (next.action === 'requeue') {
          this.events.emit('message.requeued', { ...called, reason: call.kind, duration: since(start) });
          return { reply: { route: route.getId(), outcome: 'failed', action: 'requeue' }, settlement: 'requeue' };
        }
        this.events.emit('message.failed', {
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
      this.events.emit('message.completed', { ...called, attempts: attempt, duration: since(start) });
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

  private reject(
    route: AmqpRoute,
    fields: Readonly<Record<string, unknown>>,
    reason: string,
    problems: unknown[],
    span: ISpan,
  ): Decision {
    const action = route.afterRejection();
    span.fail(reason);
    this.events.emit('message.rejected', { ...fields, route: route.getId(), reason, problems, action });
    const text = problems.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('; ');
    return {
      reply: { route: route.getId(), outcome: 'rejected', action },
      settlement: settlementOf(action),
      reason: `${reason}: ${text}`,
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
