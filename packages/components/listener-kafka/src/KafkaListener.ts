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
  AssignedPartition,
  CommitOffset,
  ConsumedMessage,
  KafkaConnection,
  KafkaConnectionSettings,
  KafkaConsumer,
  KafkaFormat,
  KafkaProducer,
  TopicPartition,
} from '@tessere/kafka';
import { kafkaConnection } from '@tessere/kafka';
import { createConsumer, createProducer } from './Client';
import type { KafkaRoute, MessageAction } from './KafkaRoute';
import type { ReadMessage } from './Message';
import { injectedMessage, readMessage } from './Message';
import { Partitions } from './Partitions';
import type { WorkflowCall } from './WorkflowCall';

/** A `KafkaListener`'s `Config`. */
export type KafkaListenerConfig = Config &
  KafkaConnectionSettings & {
    /** The consumer group it is a member of. */
    groupId: string;
    /** The name it gives Kafka: the listener's id if not given. */
    clientId?: string;
    /**
     * Where it starts in a partition for which its group has no offset:
     * `latest` if not given, the partition's end, which the group then keeps
     * as its offset.
     */
    startFrom?: 'latest' | 'earliest';
    /** `classic` if not given, or `consumer`, KIP-848's. */
    groupProtocol?: 'classic' | 'consumer';
    /** Milliseconds without a heartbeat after which the group gives a member's partitions to others: 45000 if not given. */
    sessionTimeout?: number;
    /** How many messages it handles at the same time, each of a partition of its own: 10 if not given. */
    concurrency?: number;
    /** Milliseconds the runs in progress get to finish when it stops, or loses their partitions: 10000 if not given. */
    drainTimeout?: number;
    /** Whether it checks, when it starts, that its topics and dead-letter topics exist: true if not given. */
    verify?: boolean;
  };

/** What a `KafkaListener` may be made without. */
export type KafkaListenerOptions = {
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
   * the listener retries or gives it up because of it (DBG-011). Undefined
   * to report nothing.
   */
  readonly debug?: IDebugger | undefined;
  /**
   * Where the listener is written (`$source`), which its spans give as
   * `code.file.path` and `code.line.number` (OBS-011). Undefined for a
   * listener built in code.
   */
  readonly source?: SourceLocation | undefined;
};

/** The events a Kafka listener emits. */
export type KafkaListenerEvent =
  | 'session.unmapped'
  | 'message.received'
  | 'message.skipped'
  | 'message.completed'
  | 'message.retried'
  | 'message.rejected'
  | 'message.failed'
  | 'traced.failed';

/** How a message's handling ended, as `inject` gives it, and what the listener does next with it. */
export type KafkaReply = {
  /** The route that took it. Undefined for a message no route took. */
  readonly route?: string;
  readonly outcome: 'completed' | 'skipped' | 'rejected' | 'failed';
  readonly action: MessageAction;
  /** For `retry`, milliseconds before the next attempt. */
  readonly delay?: number;
  /** For `dead-letter`, the topic. */
  readonly deadLetter?: string;
  /** For `completed`, the result of its workflow or agent. */
  readonly result?: WorkflowResult;
};

// How one message is handled: as one the listener reads, or once, as a
// test's, which says what would happen next rather than wait for it. `faults`
// counts the faults the script did not cause that it met before.
type Mode = {
  readonly attempt: number;
  readonly once: boolean;
  readonly signal?: AbortSignal | undefined;
  readonly faults?: number;
};

// How a message's handling ended, whether its offset is committed, and, after
// a fault the script did not cause, in how many milliseconds it is handled
// again.
// For a rejection, `rejected` is its reason, whenever it was decided.
type Decision = {
  readonly reply: KafkaReply;
  readonly commit: boolean;
  readonly again?: number;
  readonly rejected?: string;
};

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

// Why a message was given up, for its dead-letter headers.
type Why = { readonly reason: string; readonly error: string; readonly attempts: number };

// The route that took a message, or that rejects it, with its span, which
// stays open for the route's work, and why it rejects it, if it does.
type Taken = { readonly route: KafkaRoute; readonly span: ISpan; readonly rejection?: Rejection | undefined };

// The spans of a message (OBS-011): the listener's, the consumer span, in
// which the listener emits its own events, and that of the route that took
// it, in which the route's work runs. Each is NOOP_SPAN while telemetry is
// off.
type Spans = { readonly message: ISpan; readonly route: ISpan };

const TYPE = 'KafkaListener';
// Where a message's headers are, for its expressions, whose headers of
// OBS-012 no traced value records.
const HEADERS = ['message.headers'];
const headerMasked = headerMask(HEADERS);
const DEFAULT_CONCURRENCY = 10;
const DEFAULT_DRAIN_TIMEOUT = 10_000;
// How often the offsets that are ready are committed.
const COMMIT_INTERVAL = 1_000;
// How long the last commit may take, once the runs have ended, before the
// listener leaves its group: as long as the consumer gives Kafka to answer one
// request. The offsets are sent at once. Only a partition that is new to the
// group has the listener wait, to say so if Kafka didn't take its first one.
const LAST_COMMIT_TIMEOUT = 5_000;
// How many messages may wait for a partition before it is paused.
const READ_AHEAD = 50;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Milliseconds since `start`, to a tenth.
// What the debug points of a message expose of its execution (EXC-002): its
// values, without the service's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config'));
}

// A message's key or value as its span captures it (OBS-014, OBS-016): as
// its route's format read it, or, in Base64, or when it can't be read in its
// format, as the size of its bytes. None for a message without one.
function capturedPart(bytes: Uint8Array | null, read: unknown, format: KafkaFormat, unread: boolean): unknown {
  if (bytes === null) {
    return undefined;
  }
  return format === 'base64' || unread ? capturedBody(bytes) : capturedBody(read);
}

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: KafkaListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function keyOf({ topic, partition }: TopicPartition): string {
  return `${topic}/${String(partition)}`;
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

// Resolves when the signal is aborted, such as when the partition is revoked,
// or the listener stops.
function until(signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    signal.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    );
  });
}

// The error of a run as a dead-letter header gives it: its code, if it has
// one, and its message, as the workflow's events give them.
function errorText(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? `${code}: ${messageOf(error)}` : messageOf(error);
}

/**
 * Consumes the messages of Kafka topics, as a member of a consumer group, and
 * runs a workflow or agent for each (LSN-006): the script type
 * `KafkaListener`. Each message is handled in an execution of its own
 * (LSN-007), with the message as `message`. The messages of a partition are
 * handled one after another, in order, and a message's offset is committed
 * only once its handling has ended, so that none is lost.
 */
export class KafkaListener implements IListener, IInjectable {
  private readonly what: string;
  private readonly connection: KafkaConnection;
  private readonly enabled: boolean;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly durations: IHistogram;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly tracedList: readonly string[] | undefined;
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its routes (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;
  private routes: KafkaRoute[] = [];
  // The routes of each topic, in the order the script gives them.
  private readonly byTopic = new Map<string, KafkaRoute[]>();
  // What the listener was started with. Undefined while it is stopped.
  private started: ListenerContext | undefined;
  private consumer: KafkaConsumer | undefined;
  private producer: KafkaProducer | undefined;
  private partitions: Partitions<ConsumedMessage> | undefined;
  // The partitions the group gave the listener, and what ends their waits
  // when the group takes them away, or the listener stops.
  private readonly owned = new Map<string, AbortController>();
  // The partitions the group takes away, until their runs have finished and
  // been committed: a run of one still counts.
  private readonly revoking = new Map<string, AbortController>();
  // The offset to commit for each partition that has one, until Kafka has it.
  private readonly ready = new Map<string, CommitOffset>();
  // The commit in progress.
  private committing: Promise<void> | undefined;
  private commitTimer: ReturnType<typeof setInterval> | undefined;
  private stopping = false;
  // The one wait of `stop` for the runs in progress. Undefined until it stops.
  private draining: Promise<void> | undefined;
  // The names and attributes of the spans of the listener and of its routes,
  // built the first time telemetry records one, and kept: they are the same
  // for every message (OBS-011).
  private named: BlockSpan | undefined;
  private readonly routeNames = new WeakMap<KafkaRoute, BlockSpan>();

  /**
   * @param logger The system log, for starting and stopping, rebalances, and
   *   faults the script did not cause.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go with another.
   */
  constructor(
    private readonly id: string,
    private readonly config: KafkaListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<KafkaListenerEvent>,
    private readonly options: KafkaListenerOptions = {},
  ) {
    this.what = `KafkaListener '${id}'`;
    this.connection = kafkaConnection(config, this.what);
    if (typeof config.groupId !== 'string' || config.groupId === '') {
      throw new Error(`${this.what} needs a groupId: the consumer group it is a member of`);
    }
    if (config.groupProtocol === 'consumer' && config.sessionTimeout !== undefined) {
      throw new Error(`${this.what}: sessionTimeout is the brokers' with groupProtocol = "consumer"`);
    }
    for (const [name, value, least] of [
      ['concurrency', config.concurrency, 1],
      ['drainTimeout', config.drainTimeout, 0],
      ['sessionTimeout', config.sessionTimeout, 1],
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
      description: 'How long handling a message of Kafka takes',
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

  getConfig(): KafkaListenerConfig {
    return this.config;
  }

  /**
   * Sets the routes, by topic, in the order the script gives them.
   *
   * @throws Error if two routes of a topic read it in different formats.
   */
  setRoutes(routes: readonly KafkaRoute[] | undefined): void {
    this.routes = [...(routes ?? [])];
    this.byTopic.clear();
    for (const route of this.routes) {
      const ofTopic = this.byTopic.get(route.topic);
      const first = ofTopic?.[0];
      if (first !== undefined && (first.format !== route.format || first.keyFormat !== route.keyFormat)) {
        throw new Error(
          `${this.what}: the routes '${first.getId()}' and '${route.getId()}' read the topic '${route.topic}' in ` +
            'different formats. The routes of a topic read it alike, since each message is read once, before a route takes it',
        );
      }
      if (ofTopic === undefined) {
        this.byTopic.set(route.topic, [route]);
      } else {
        ofTopic.push(route);
      }
    }
  }

  /**
   * Joins the group and reads the routes' topics (LSN-001). With `verify`, it
   * checks first that its topics and dead-letter topics exist. It resolves once
   * the group has given it its first partitions.
   *
   * @throws Error if it is already started, a topic doesn't exist, or Kafka
   *   can't be reached or refuses it.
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
      this.logger.info('The Kafka listener is disabled, so it consumes nothing', { listener: this.id });
      return;
    }
    this.stopping = false;
    this.draining = undefined;
    // What it could not commit before it stopped the last time.
    this.ready.clear();
    try {
      if (this.config.verify !== false) {
        await this.verify();
      }
      const consumer = createConsumer({
        connection: this.connection,
        clientId: this.config.clientId ?? this.id,
        groupId: this.config.groupId,
        startFrom: this.config.startFrom,
        groupProtocol: this.config.groupProtocol,
        sessionTimeout: this.config.sessionTimeout,
        logger: this.logger,
        what: this.what,
        logFields: { listener: this.id },
      });
      this.consumer = consumer;
      this.partitions = new Partitions<ConsumedMessage>(
        this.config.concurrency ?? DEFAULT_CONCURRENCY,
        READ_AHEAD,
        (key, message) => this.handle(key, message),
        (key) => {
          consumer.pause([this.partitionOf(key)]);
        },
        (key) => {
          consumer.resume([this.partitionOf(key)]);
        },
      );
      this.commitTimer = setInterval(() => {
        if (this.committing === undefined) {
          void this.commit([...this.ready.keys()]);
        }
      }, COMMIT_INTERVAL);
      this.commitTimer.unref();
      await consumer.start([...this.byTopic.keys()], {
        message: (message) => {
          this.received(message);
        },
        assigned: (partitions) => this.assigned(partitions),
        revoked: (partitions, lost) => this.revoked(partitions, lost),
      });
    } catch (error) {
      await this.release();
      this.started = undefined;
      throw error;
    }
    this.logger.info('The Kafka listener started', {
      listener: this.id,
      group: this.config.groupId,
      topics: [...this.byTopic.keys()],
      partitions: [...this.owned.keys()],
    });
  }

  /**
   * Stops reading, drops the messages it read ahead, and lets the runs in
   * progress finish, for up to the drain timeout (LSN-002). It then commits
   * what has finished, and leaves the group. The message of a run that ends
   * after that is handled again.
   */
  async stop(): Promise<void> {
    if (this.started === undefined) {
      return;
    }
    this.started = undefined;
    this.stopping = true;
    const dropped = this.partitions?.clear() ?? 0;
    for (const controller of this.owned.values()) {
      controller.abort();
    }
    this.draining = this.drain(this.partitions?.settled());
    await this.draining;
    await this.commitLast();
    await this.release();
    this.logger.info('The Kafka listener stopped', { listener: this.id, dropped });
  }

  /**
   * Handles one message without being started (`IInjectable`), such as one a
   * test describes: as one it reads, in an execution of its own, running its
   * workflow or agent once. It says what it did, and what it would do next,
   * and sends and commits nothing.
   *
   * @param event The message: its `topic`; `key` or `keyBytes`; `value` or
   *   `bytes`; `headers`, `partition`, `offset` and `timestamp`; and which
   *   `attempt` of it this is.
   * @throws Error if no route reads its topic.
   */
  async inject(context: ListenerContext, event: unknown): Promise<KafkaReply> {
    const { message, attempt } = injectedMessage(event, [...this.byTopic.keys()], this.what);
    const { reply } = await this.process(context, message, { attempt, once: true });
    return reply;
  }

  // Where the listener's partitions' messages go: to the queue of their
  // partition, unless the listener is stopping or no longer owns it.
  private received(message: ConsumedMessage): void {
    const key = keyOf(message);
    if (this.stopping || !this.owned.has(key) || !this.byTopic.has(message.topic)) {
      return;
    }
    this.partitions?.add(key, message);
  }

  // Where the listener starts in a partition that is new to its group is
  // committed before it reads any, as the offset of a handled message is: the
  // group then has a place to go on from, even if the listener stops before it
  // has handled one.
  private async assigned(partitions: readonly AssignedPartition[]): Promise<void> {
    const keys = partitions.map(keyOf);
    for (const { topic, partition, start } of partitions) {
      const key = keyOf({ topic, partition });
      this.owned.set(key, new AbortController());
      if (start !== undefined) {
        this.ready.set(key, { topic, partition, offset: start });
      }
    }
    this.logger.info('Partitions were assigned', { listener: this.id, partitions: keys });
    await this.commit(keys);
  }

  // The group takes partitions away, or has lost them: their messages that
  // haven't started are dropped, their waits end, and their runs in progress
  // get the drain timeout to finish, before what has finished is committed
  // and the partitions go. While the listener stops, they get what is left of
  // the wait of `stop`, which names those still going: nothing, once it leaves
  // its group.
  private async revoked(partitions: readonly TopicPartition[], lost: boolean): Promise<void> {
    const keys = partitions.map(keyOf);
    for (const key of keys) {
      const owner = this.owned.get(key);
      if (owner !== undefined) {
        owner.abort();
        this.revoking.set(key, owner);
      }
      this.owned.delete(key);
      this.partitions?.drop(key);
    }
    const { partitions: queue } = this;
    const running = queue === undefined ? undefined : Promise.all(keys.map((key) => queue.settledFor(key)));
    await (this.draining === undefined ? this.drain(running) : Promise.race([running, this.draining]));
    for (const key of keys) {
      this.revoking.delete(key);
    }
    if (!lost) {
      await this.commit(keys);
    }
    for (const key of keys) {
      this.ready.delete(key);
    }
    this.logger.info('Partitions were revoked', { listener: this.id, partitions: keys, lost });
  }

  private partitionOf(key: string): TopicPartition {
    const at = key.lastIndexOf('/');
    return { topic: key.slice(0, at), partition: Number(key.slice(at + 1)) };
  }

  // One message of a partition the listener owns. After a fault the script
  // did not cause, it is handled again, and nothing after it in its partition
  // is handled meanwhile, so that no commit goes past it.
  private async handle(key: string, message: ConsumedMessage): Promise<void> {
    const owner = this.owned.get(key);
    const [first] = this.byTopic.get(message.topic) ?? [];
    for (let faults = 0; ; faults += 1) {
      const context = this.started;
      if (context === undefined || owner === undefined || first === undefined || owner.signal.aborted) {
        return;
      }
      const mode: Mode = { attempt: 1, once: false, signal: owner.signal, faults };
      let decision: Decision;
      try {
        decision = await this.process(context, message, mode);
      } catch (error) {
        // No execution could be started for it.
        decision = this.fault(first, message, error, mode);
      }
      if (decision.again === undefined) {
        // Only the member that owns a partition, or is giving it up, commits
        // it: a run that finished after its partition went belongs to the
        // next owner.
        if (decision.commit && (this.owned.get(key) === owner || this.revoking.get(key) === owner)) {
          this.ready.set(key, { topic: message.topic, partition: message.partition, offset: message.offset + 1 });
        }
        return;
      }
      if (!(await sleep(decision.again, owner.signal))) {
        return;
      }
    }
  }

  // Handles one message in an execution of its own (LSN-007), whose session
  // the runtime gives from the session mapping (EXC-004), in a consumer span
  // of the listener's, `KafkaListener(orders)`, which starts when the message
  // was read, and goes on with the trace its producer sent (OBS-011). The
  // routes of its topic are tried in it, each in a span of its own, so a
  // message no route takes has one too. The listener emits its own events in
  // it, whatever route's span is current. Once the message is handled, the
  // span gets the values of the listener's traced map (OBS-013), and what it
  // captures of `requests` (OBS-014).
  private async process(context: ListenerContext, message: ConsumedMessage, mode: Mode): Promise<Decision> {
    const routes = this.byTopic.get(message.topic) ?? [];
    const [first] = routes;
    if (first === undefined) {
      throw new Error(`${this.what} has no route for the topic '${message.topic}'`);
    }
    const read = readMessage(message, first.format, first.keyFormat);
    const { value, problem } = read;
    // On the performance clock, as the telemetry times the spans under it.
    const received = performance.timeOrigin + performance.now();
    return context.execute({ values: { message: value }, session: this.options.session }, (execution) => {
      // While telemetry is off, nothing is built for it (OBS-006).
      const on = this.telemetry.enabled;
      const span = on ? this.startMessage(message, execution, received) : NOOP_SPAN;
      if (on) {
        this.capturing(span, message, read, first);
      }
      return span.run(async (): Promise<Decision> => {
        try {
          const fields = { topic: message.topic, partition: message.partition, offset: message.offset };
          if (execution.sessionError !== undefined) {
            this.events.emit('session.unmapped', { ...fields, error: execution.sessionError });
          }
          // A message that can't be read is rejected by the first route of
          // its topic: no condition can choose another for it, so none is
          // evaluated, and the route's span has no `tessere.condition`.
          const taken: Taken | undefined =
            problem === undefined
              ? await this.match(routes, execution)
              : {
                  route: first,
                  span: this.startRoute(first),
                  rejection: { reason: 'format', problems: [problem], error: new Error(problem) },
                };
          if (taken === undefined) {
            // The spans of its routes say why: each condition was false.
            // `messaging.process.duration` counts only the messages a route
            // took.
            this.events.emit('message.skipped', fields);
            if (on) {
              span.setAttributes({ 'tessere.outcome': 'skipped' });
            }
            return { reply: { outcome: 'skipped', action: 'commit' }, commit: true };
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
            thread: `${message.topic}[${String(message.partition)}]@${String(message.offset)}`,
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
                  : this.reject(route, message, fields, rejection.reason, rejection.problems, mode, rejecting);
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
              'messaging.system': 'kafka',
              'messaging.operation.name': 'process',
              'messaging.destination.name': message.topic,
              'messaging.consumer.group.name': this.config.groupId,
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
  private async traceRoute(route: KafkaRoute, span: ISpan, execution: Execution): Promise<void> {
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
  // if it qualifies (OBS-014): its key and value, as the first route of its
  // topic read them, or, in Base64, or when one can't be read, as the size of
  // its bytes, and the headers the operator names, never those of OBS-012.
  // A message gets no answer, so nothing else is captured. Nothing is made,
  // not even the function, unless the span captures `requests`.
  private capturing(span: ISpan, message: ConsumedMessage, read: ReadMessage, route: KafkaRoute): void {
    if (!captures(this.telemetry, 'requests') || !span.isRecording()) {
      return;
    }
    capture(span, 'requests', () => ({
      'messaging.kafka.message.key': capturedPart(
        message.key,
        read.value.key,
        route.keyFormat,
        read.unread?.includes('key') === true,
      ),
      'tessere.messaging.message.body': capturedPart(
        message.value,
        read.value.value,
        route.format,
        read.unread?.includes('value') === true,
      ),
      ...headerAttributes(this.telemetry, 'tessere.messaging.header.', message.headers),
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
        'messaging.system': 'kafka',
        'messaging.operation.name': 'process',
        'messaging.operation.type': 'process',
        'messaging.destination.name': message.topic,
        'messaging.destination.partition.id': String(message.partition),
        'messaging.kafka.offset': message.offset,
        'messaging.consumer.group.name': this.config.groupId,
        'messaging.message.body.size': message.value?.byteLength ?? 0,
        ...sessionAttributes(execution.session, this.tracedList),
      },
    });
  }

  // Starts the span of a route the listener tries, the child of the
  // message's (OBS-011): `Route(placed)`, with the route's `code.*`. Its name
  // and attributes are built the first time, and kept. While telemetry is
  // off, it builds nothing, and gives NOOP_SPAN (OBS-006).
  private startRoute(route: KafkaRoute): ISpan {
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

  // Tries the routes of a message's topic in order, each in a span of its
  // own, with the result of its condition, if it has one, as
  // `tessere.condition` (OBS-011). The first whose condition holds takes the
  // message, and its span stays open for its work; the routes after it are
  // never tried, and have none. A route whose condition is false ends its
  // span at once. One whose condition throws rejects the message, and its
  // span fails with the error, which occurred there (OBS-011). What a
  // route's condition read, a header of OBS-012 and `vars` as `REDACTED`,
  // its span captures when it ends, if the operator captures conditions and
  // it qualifies (OBS-014). Undefined for a message no route takes.
  private async match(routes: readonly KafkaRoute[], execution: Execution): Promise<Taken | undefined> {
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
  private emit(spans: Spans, name: KafkaListenerEvent, data: Record<string, unknown>): void {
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
    route: KafkaRoute,
    message: ConsumedMessage,
    fields: Readonly<Record<string, unknown>>,
    mode: Mode,
    spans: Spans,
  ): Promise<Decision> {
    const call = route.getCall();
    const called = { ...fields, route: route.getId(), [call.kind]: call.getWorkflowId() };
    this.emit(spans, 'message.received', called);
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      await this.failed(call, execution, error);
      // The mapping is the route's own work: its span keeps the error, where
      // it occurred, and the message's says why it was rejected (OBS-011).
      spans.route.fail(error);
      return this.reject(route, message, called, 'mapping', [messageOf(error)], mode, { ...spans, route: NOOP_SPAN });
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
          return this.reject(route, message, called, 'parameters', [...error.problems], mode, spans);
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
              commit: false,
            };
          }
          if (!(await sleep(next.delay, mode.signal))) {
            // The partition was revoked, or the listener stops: whoever reads
            // the partition next handles the message again.
            this.failSpans(spans, error);
            return { reply: { route: route.getId(), outcome: 'failed', action: 'retry' }, commit: false };
          }
          continue;
        }
        this.failSpans(spans, error);
        const deadLetter = next.action === 'dead-letter' ? route.getDeadLetter() : undefined;
        this.emit(spans, 'message.failed', {
          ...called,
          reason: call.kind,
          attempts: attempt,
          action: next.action,
          deadLetter,
          duration: since(start),
        });
        return this.giveUp(
          route,
          message,
          next.action,
          'failed',
          { reason: call.kind, error: errorText(error), attempts: attempt },
          mode,
        );
      }
      execution.set(call.kind, result);
      this.emit(spans, 'message.completed', { ...called, attempts: attempt, duration: since(start) });
      return { reply: { route: route.getId(), outcome: 'completed', action: 'commit', result }, commit: true };
    }
  }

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

  // A message that can't be handled as it is, and would fail the same way
  // again: its partition stops at it, for `retry`, or it is given up. Its
  // route refused it, so its spans are refused too, which captures them as
  // a failure (OBS-014).
  private async reject(
    route: KafkaRoute,
    message: ConsumedMessage,
    fields: Readonly<Record<string, unknown>>,
    reason: string,
    problems: unknown[],
    mode: Mode,
    spans: Spans,
  ): Promise<Decision> {
    const action = route.afterRejection();
    const deadLetter = action === 'dead-letter' ? route.getDeadLetter() : undefined;
    this.failSpans(spans, reason);
    refuse(spans.message);
    refuse(spans.route);
    this.emit(spans, 'message.rejected', { ...fields, route: route.getId(), reason, problems, action, deadLetter });
    if (action === 'stop') {
      if (!mode.once) {
        // Nothing after it in its partition is handled while the service
        // runs: it waits for the script to change.
        await until(mode.signal);
      }
      return { reply: { route: route.getId(), outcome: 'rejected', action: 'stop' }, commit: false, rejected: reason };
    }
    const error = problems.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('; ');
    return {
      ...(await this.giveUp(route, message, action, 'rejected', { reason, error, attempts: 0 }, mode)),
      rejected: reason,
    };
  }

  // Gives a message up: commits it, or first sends it to the dead-letter topic.
  private async giveUp(
    route: KafkaRoute,
    message: ConsumedMessage,
    action: 'skip' | 'dead-letter',
    outcome: 'rejected' | 'failed',
    why: Why,
    mode: Mode,
  ): Promise<Decision> {
    if (action === 'skip') {
      return { reply: { route: route.getId(), outcome, action: 'skip' }, commit: true };
    }
    const topic = route.getDeadLetter();
    if (topic === undefined) {
      return { reply: { route: route.getId(), outcome, action: 'stop' }, commit: false };
    }
    const reply: KafkaReply = { route: route.getId(), outcome, action: 'dead-letter', deadLetter: topic };
    if (mode.once) {
      return { reply, commit: false };
    }
    return { reply, commit: await this.deadLetter(route, topic, message, why, mode.signal) };
  }

  // Sends a message to a dead-letter topic as it came, with headers that say
  // where it came from and why, and tries again, with the route's delays,
  // until the topic has it, or the partition is revoked, or the listener
  // stops. It is never committed before the topic has it.
  private async deadLetter(
    route: KafkaRoute,
    topic: string,
    message: ConsumedMessage,
    why: Why,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    const headers: (readonly [string, string])[] = [];
    for (const [name, header] of Object.entries(message.headers)) {
      for (const text of typeof header === 'string' ? [header] : header) {
        headers.push([name, text]);
      }
    }
    headers.push(
      ['tessere.original.topic', message.topic],
      ['tessere.original.partition', String(message.partition)],
      ['tessere.original.offset', String(message.offset)],
      ['tessere.original.timestamp', new Date(message.timestamp).toISOString()],
      ['tessere.consumer.group', this.config.groupId],
      ['tessere.route', route.getId()],
      ['tessere.reason', why.reason],
      ['tessere.error', why.error],
      ['tessere.attempts', String(why.attempts)],
    );
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.producerOf().send(topic, [{ key: message.key, value: message.value, headers }]);
        return true;
      } catch (error) {
        this.logger.error('The Kafka listener could not send a message to its dead-letter topic, and tries again', {
          listener: this.id,
          route: route.getId(),
          topic,
          message: `${message.topic}/${String(message.partition)}/${String(message.offset)}`,
          error: messageOf(error),
        });
        if (!(await sleep(route.delay(attempt), signal))) {
          return false;
        }
      }
    }
  }

  // The producer for dead letters and the checks of topics, made once.
  private producerOf(): KafkaProducer {
    this.producer ??= createProducer({
      connection: this.connection,
      clientId: this.config.clientId ?? this.id,
      logger: this.logger,
      what: this.what,
      logFields: { listener: this.id },
    });
    return this.producer;
  }

  // Checks that each route's topic, and each dead-letter topic, exists.
  private async verify(): Promise<void> {
    const producer = this.producerOf();
    for (const route of this.routes) {
      for (const [topic, of] of [
        [route.topic, 'the topic'],
        [route.getDeadLetter(), 'the dead-letter topic'],
      ] as const) {
        if (topic !== undefined && !(await producer.hasTopic(topic))) {
          throw new Error(`Cannot start ${this.what}: ${of} '${topic}' of the route '${route.getId()}' doesn't exist`);
        }
      }
    }
  }

  // Commits the offsets that are ready for some partitions, one commit after
  // another, so that an older offset never lands on a newer one. Those that
  // Kafka refuses stay ready, for the next commit, for as long as the listener
  // owns the partition. After that, whoever reads it next goes on from the
  // offset its group had.
  private async commit(keys: readonly string[]): Promise<void> {
    while (this.committing !== undefined) {
      await this.committing;
    }
    const { consumer } = this;
    const offsets = keys.map((key) => this.ready.get(key)).filter((offset) => offset !== undefined);
    if (offsets.length === 0 || consumer === undefined) {
      return;
    }
    this.committing = this.sendCommit(consumer, offsets);
    await this.committing;
  }

  // Commits what is ready before the listener leaves its group, which takes
  // nothing after that. A commit in progress goes first, and a run may end
  // while the offsets of others are committed. Once the time is up, what is
  // left is sent all the same, without waiting to know whether Kafka took it.
  private async commitLast(): Promise<void> {
    const { consumer } = this;
    if (consumer === undefined) {
      return;
    }
    const late = new AbortController();
    const timer = setTimeout(() => {
      late.abort();
    }, LAST_COMMIT_TIMEOUT);
    const tried = new Set<CommitOffset>();
    for (;;) {
      while (this.committing !== undefined && !late.signal.aborted) {
        await Promise.race([this.committing, until(late.signal)]);
      }
      const offsets = [...this.ready.values()].filter((offset) => !tried.has(offset));
      if (offsets.length === 0) {
        break;
      }
      for (const offset of offsets) {
        tried.add(offset);
      }
      this.committing = this.sendCommit(consumer, offsets);
    }
    clearTimeout(timer);
  }

  private async sendCommit(consumer: KafkaConsumer, offsets: readonly CommitOffset[]): Promise<void> {
    try {
      await consumer.commit(offsets);
      for (const offset of offsets) {
        // A message may have been handled meanwhile.
        if (this.ready.get(keyOf(offset)) === offset) {
          this.ready.delete(keyOf(offset));
        }
      }
    } catch (error) {
      this.logger.warn('The Kafka listener could not commit its offsets', {
        listener: this.id,
        partitions: offsets.map(keyOf),
        error: messageOf(error),
      });
    } finally {
      this.committing = undefined;
    }
  }

  // Waits for runs to finish, for up to the drain timeout. A run can't be
  // cancelled yet (WF-007), so the partitions of those still going are only
  // named.
  private async drain(running: Promise<unknown> | undefined): Promise<void> {
    if (running === undefined) {
      return;
    }
    const drainTimeout = this.config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      running.then(() => true),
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
        partitions: this.partitions?.runningPartitions() ?? [],
      });
    }
  }

  // Stops committing, leaves the group and closes the producer.
  private async release(): Promise<void> {
    clearInterval(this.commitTimer);
    this.commitTimer = undefined;
    const { consumer, producer } = this;
    this.consumer = undefined;
    this.producer = undefined;
    await consumer?.stop();
    await producer?.close();
    this.owned.clear();
    this.partitions = undefined;
  }

  // A message failed for a reason the script did not cause: the operator
  // needs the error itself (LOG-021), and the message is handled again, after
  // the delays of its route, or of the first route of its topic when no
  // execution could be started for it.
  private fault(route: KafkaRoute, message: ConsumedMessage, error: unknown, mode: Mode): Decision {
    const fields = { topic: message.topic, partition: message.partition, offset: message.offset };
    this.logger.error('A Kafka message failed unexpectedly', {
      listener: this.id,
      ...fields,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
    const attempt = (mode.faults ?? 0) + 1;
    const delay = route.delay(attempt);
    this.events.emit('message.retried', { ...fields, route: route.getId(), reason: 'internal', attempt, delay });
    return { reply: { route: route.getId(), outcome: 'failed', action: 'retry', delay }, commit: false, again: delay };
  }
}

// The trace a message's producer sent, in its headers, with their names in
// lower case, as `extract` reads them.
function carrierOf(message: ConsumedMessage): TraceCarrier {
  const carrier: Record<string, string | readonly string[]> = {};
  for (const [name, value] of Object.entries(message.headers)) {
    carrier[name.toLowerCase()] = value;
  }
  return carrier;
}
