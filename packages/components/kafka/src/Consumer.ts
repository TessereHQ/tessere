import { setTimeout as wait } from 'node:timers/promises';
import type * as Confluent from '@confluentinc/kafka-javascript';
import type { ILogger } from '@tessere/core';
import { loadClient } from './Client';
import { KafkaError, refusedLogin, toKafkaError } from './Errors';
import { readHeaders } from './Formats';
import { OffsetsClient, REQUEST_TIMEOUT } from './Offsets';
import type { ClientProperties, KafkaConnection } from './Settings';

/** How a consumer is made. */
export type KafkaConsumerOptions = {
  /** Where the cluster is, and how to sign in, from `kafkaConnection`. */
  readonly connection: KafkaConnection;
  /** The name it gives Kafka. */
  readonly clientId: string;
  /** The consumer group it is a member of. */
  readonly groupId: string;
  /** Where it starts in a partition for which its group has no offset: `latest` if not given. */
  readonly startFrom?: 'latest' | 'earliest' | undefined;
  /** The group's protocol: `classic`, the default, or `consumer`, KIP-848's. */
  readonly groupProtocol?: 'classic' | 'consumer' | undefined;
  /** Milliseconds without a heartbeat after which the group gives the member's partitions to others, for `classic`. */
  readonly sessionTimeout?: number | undefined;
  /** Milliseconds `start` waits for the group's first partitions: 60000 if not given. */
  readonly joinTimeout?: number | undefined;
  /**
   * Milliseconds it goes on asking Kafka where it starts in the partitions it
   * got, with `latest`: 30000 if not given.
   */
  readonly lookupTimeout?: number | undefined;
  /**
   * How many times `start` tries again to connect, with a wait that grows
   * from 300 milliseconds: 5 if not given, which takes about 20 seconds when
   * no broker can be reached.
   */
  readonly connectRetries?: number | undefined;
  /** The system log. */
  readonly logger: ILogger;
  /** The component, as errors name it, such as `KafkaListener 'orders'`. */
  readonly what: string;
  /** The fields that name the component in the system log's records, such as `{ listener: 'orders' }`. */
  readonly logFields: Readonly<Record<string, string>>;
  /** Properties of the client that take the place of the consumer's own, such as a test's. */
  readonly properties?: ClientProperties | undefined;
};

/** A partition of a topic. */
export type TopicPartition = { readonly topic: string; readonly partition: number };

/** A partition the group gave the member. */
export type AssignedPartition = TopicPartition & {
  /**
   * The offset it starts at, when its group had none for the partition and
   * `startFrom` is `latest`: the partition's end. It has to be committed, or
   * the group starts at a later end the next time, and misses what came
   * between.
   */
  readonly start?: number;
};

/** A message, as the consumer reads it. */
export type ConsumedMessage = {
  readonly topic: string;
  readonly partition: number;
  readonly offset: number;
  /** `null` for none. */
  readonly key: Uint8Array | null;
  /** `null` for none, such as a tombstone's. */
  readonly value: Uint8Array | null;
  /** Each name with its text, or its texts, in order, when it comes more than once. */
  readonly headers: Readonly<Record<string, string | readonly string[]>>;
  /** Milliseconds since the epoch: when its producer made it, or when Kafka appended it. */
  readonly timestamp: number;
};

/** What a consumer tells the code it runs for. */
export type ConsumerHandlers = {
  /**
   * One message, in the order of its partition. It should be taken at once:
   * the consumer goes on reading while it is handled.
   */
  message(message: ConsumedMessage): void;
  /**
   * The group gave the member these partitions. The member reads them once the
   * promise resolves, if there is one, so that where it starts can be
   * committed first.
   */
  assigned(partitions: readonly AssignedPartition[]): void | Promise<void>;
  /**
   * The group takes these partitions away, or has lost them, as when the
   * member couldn't be reached. The group waits for the promise, so that what
   * was handled can be committed first.
   */
  revoked(partitions: readonly TopicPartition[], lost: boolean): Promise<void>;
};

/** An offset to commit: that of the next message to read. */
export type CommitOffset = TopicPartition & { readonly offset: number };

const DEFAULT_SESSION_TIMEOUT = 45_000;
const DEFAULT_JOIN_TIMEOUT = 60_000;
// Well below the five minutes after which the client takes a member that is
// still in a rebalance for dead.
const DEFAULT_LOOKUP_TIMEOUT = 30_000;
// The wait before Kafka is asked again.
const LOOKUP_DELAY = 1_000;
// How long a commit may take to show, and how often it is looked for.
const CONFIRM_TIMEOUT = 5_000;
const CONFIRM_DELAY = 100;

function keyOf({ topic, partition }: TopicPartition): string {
  return `${topic}/${String(partition)}`;
}

// What `ask` gives, or undefined once the signal is aborted.
async function unlessAborted<T>(signal: AbortSignal, ask: () => Promise<T>): Promise<T | undefined> {
  if (signal.aborted) {
    return undefined;
  }
  let aborted: () => void = () => undefined;
  const abort = new Promise<undefined>((resolve) => {
    aborted = () => {
      resolve(undefined);
    };
  });
  signal.addEventListener('abort', aborted, { once: true });
  try {
    return await Promise.race([ask(), abort]);
  } finally {
    signal.removeEventListener('abort', aborted);
  }
}

// The client's logger, as the KafkaJS-style API takes it: its warnings and
// errors go to the system log, and its errors to `onError` too.
function clientLogger(
  logger: ILogger,
  fields: Readonly<Record<string, string>>,
  onError: (message: string) => void,
): Confluent.KafkaJS.Logger {
  const log = (level: 'warn' | 'error') => (message: string) => {
    logger[level]('The Kafka client reported a problem', { ...fields, message });
    if (level === 'error') {
      onError(message);
    }
  };
  const bridge: Confluent.KafkaJS.Logger = {
    info: () => undefined,
    debug: () => undefined,
    warn: log('warn'),
    error: log('error'),
    namespace: () => bridge,
    setLogLevel: () => undefined,
  };
  return bridge;
}

/**
 * A member of a consumer group, which commits only what it is told to. It
 * gives each message to `handlers.message` and goes on at once, so that a run
 * that takes long never holds up the client, which would otherwise take the
 * member for dead. It tells of the partitions it gets, and where it starts in
 * those that are new to its group, and of those it loses, and waits for
 * `handlers.revoked` before it lets partitions go.
 */
export class KafkaConsumer {
  private consumer: Confluent.KafkaJS.Consumer | undefined;
  // Aborted when it stops, which ends its waits: to ask Kafka again, and for
  // what Kafka says of a commit.
  private leaving = new AbortController();
  // Its partitions for which the group has no offset yet, or may have none.
  private readonly unplaced = new Set<string>();
  // What Kafka said when it refused to sign in the client of a start, which
  // is left to close once its attempt to connect ends, as a thread of
  // Node.js's pool waits for that. Until then, a start fails with it at once,
  // rather than leave another client behind, and another thread.
  private refused: KafkaError | undefined;

  constructor(private readonly options: KafkaConsumerOptions) {}

  /**
   * Joins the group, reads the topics, and resolves once the group has given
   * the member its first partitions, or after `joinTimeout`.
   *
   * @throws KafkaError if no broker can be reached, or the credentials are refused.
   */
  async start(topics: readonly string[], handlers: ConsumerHandlers): Promise<void> {
    if (this.refused !== undefined) {
      const { message, code, kafkaError } = this.refused;
      throw new KafkaError(message, code, kafkaError);
    }
    const { KafkaJS } = loadClient();
    const { options } = this;
    const classic = (options.groupProtocol ?? 'classic') === 'classic';
    const leaving = new AbortController();
    this.leaving = leaving;
    this.unplaced.clear();
    let joined: () => void = () => undefined;
    const join = new Promise<void>((resolve) => {
      joined = resolve;
    });
    // The KafkaJS-style API takes the brokers in its own block, and the
    // rest of the connection as librdkafka's properties.
    const { 'bootstrap.servers': _brokers, ...connection } = options.connection.properties;
    const about = `${options.what} could not connect to Kafka`;
    // The client tries again to connect, for a minute or more, when Kafka
    // refuses to sign it in, and says why only in its log, at once.
    let refuse: (error: KafkaError) => void = () => undefined;
    const refused = new Promise<never>((_, reject) => {
      refuse = reject;
    });
    let refusal: KafkaError | undefined;
    const onError = (message: string) => {
      refusal ??= refusedLogin(message, about);
      if (refusal !== undefined) {
        refuse(refusal);
      }
    };
    const kafka = new KafkaJS.Kafka({
      kafkaJS: {
        brokers: [...options.connection.brokers],
        logger: clientLogger(options.logger, options.logFields, onError),
      },
    });
    const consumer = kafka.consumer({
      ...connection,
      'client.id': options.clientId,
      'allow.auto.create.topics': false,
      ...(classic ? {} : { 'group.protocol': 'consumer' }),
      rebalance_cb: async (
        error: { code: number },
        assignment: Confluent.TopicPartition[],
        functions: { assignmentLost(): boolean },
      ) => {
        const partitions = assignment.map(({ topic, partition }) => ({ topic, partition }));
        if (error.code === KafkaJS.ErrorCodes.ERR__ASSIGN_PARTITIONS) {
          // With `earliest`, the group starts at the same message each time.
          const starts =
            options.startFrom === 'earliest'
              ? new Map<string, number>()
              : await this.findStarts(partitions, leaving.signal);
          await handlers.assigned(
            partitions.map((partition) => {
              const start = starts.get(keyOf(partition));
              return start === undefined ? partition : { ...partition, start };
            }),
          );
          joined();
          if (starts.size > 0) {
            // The client reads from these offsets, and, where there is none,
            // from the one the group has.
            return assignment.map((partition) => {
              const offset = starts.get(keyOf(partition));
              return offset === undefined ? partition : { ...partition, offset };
            });
          }
        } else if (error.code === KafkaJS.ErrorCodes.ERR__REVOKE_PARTITIONS) {
          await handlers.revoked(partitions, functions.assignmentLost());
          for (const partition of partitions) {
            this.unplaced.delete(keyOf(partition));
          }
        }
        return undefined;
      },
      kafkaJS: {
        groupId: options.groupId,
        fromBeginning: options.startFrom === 'earliest',
        autoCommit: false,
        ...(options.connectRetries === undefined ? {} : { retry: { retries: options.connectRetries } }),
        ...(classic
          ? {
              sessionTimeout: options.sessionTimeout ?? DEFAULT_SESSION_TIMEOUT,
              partitionAssigners: [KafkaJS.PartitionAssigners.cooperativeSticky],
            }
          : {}),
      },
      ...options.properties,
    });
    const connecting = consumer.connect();
    connecting.catch(() => undefined);
    try {
      await Promise.race([connecting, refused]);
    } catch (error) {
      // The client gives up the attempt it is in only once it ends, so it is
      // left to close by itself.
      const closing = consumer.disconnect().catch(() => undefined);
      if (error === refusal) {
        this.refused = refusal;
        void closing.then(() => {
          if (this.refused === refusal) {
            this.refused = undefined;
          }
        });
      }
      throw toKafkaError(error, about);
    }
    refuse = () => undefined;
    this.consumer = consumer;
    await consumer.subscribe({ topics: [...topics] });
    await consumer.run({
      eachMessage: ({ topic, partition, message }) => {
        handlers.message({
          topic,
          partition,
          offset: Number(message.offset),
          key: message.key ?? null,
          value: message.value ?? null,
          headers: readHeaders(message.headers),
          timestamp: Number(message.timestamp),
        });
        return Promise.resolve();
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, options.joinTimeout ?? DEFAULT_JOIN_TIMEOUT);
    });
    const inTime = await Promise.race([join.then(() => true), late]);
    clearTimeout(timer);
    if (!inTime) {
      options.logger.warn('The Kafka listener has no partitions yet, and goes on waiting for them', {
        ...options.logFields,
        group: options.groupId,
      });
    }
  }

  /**
   * Commits offsets: for each partition, that of the next message to read. It
   * resolves once the client sends them, and, for a partition for which the
   * group had none, once the group has one: without it, the group would start
   * at the partition's end again, where a commit that Kafka refuses otherwise
   * only means that messages are read twice.
   *
   * Nothing can be committed once it stops: the client refuses it, even from
   * `handlers.revoked`. A commit whose offsets were sent by then is taken, if
   * Kafka answers, but it fails when it is still waiting to know.
   *
   * @throws KafkaError if it has stopped, or never started, they can't be
   *   sent, the group still has no offset for a partition, or it stops before
   *   it knows.
   */
  async commit(offsets: readonly CommitOffset[]): Promise<void> {
    if (offsets.length === 0) {
      return;
    }
    const { consumer, leaving } = this;
    if (consumer === undefined) {
      throw new KafkaError(
        `${this.options.what} could not commit its offsets: it is not in its group`,
        'KAFKA_CONNECTION',
      );
    }
    try {
      await consumer.commitOffsets(
        offsets.map(({ topic, partition, offset }) => ({ topic, partition, offset: String(offset) })),
      );
      await this.confirm(
        offsets.filter((offset) => this.unplaced.has(keyOf(offset))),
        leaving.signal,
      );
    } catch (error) {
      throw toKafkaError(error, `${this.options.what} could not commit its offsets`);
    }
  }

  /** Stops reading these partitions, until `resume`. */
  pause(partitions: readonly TopicPartition[]): void {
    this.consumer?.pause(partitions.map(({ topic, partition }) => ({ topic, partitions: [partition] })));
  }

  /** Reads these partitions again, from the message after the last one it gave. */
  resume(partitions: readonly TopicPartition[]): void {
    this.consumer?.resume(partitions.map(({ topic, partition }) => ({ topic, partitions: [partition] })));
  }

  /**
   * Leaves the group, after `handlers.revoked` has run for the partitions it
   * holds, and disconnects. Nothing can be committed from here on, but the
   * client waits for Kafka's answer to the commits it has sent.
   */
  async stop(): Promise<void> {
    const consumer = this.consumer;
    this.consumer = undefined;
    this.leaving.abort();
    if (consumer === undefined) {
      return;
    }
    try {
      await consumer.disconnect();
    } catch (error) {
      this.options.logger.warn('The Kafka listener could not leave its group cleanly', {
        ...this.options.logFields,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Where the member starts in those of its new partitions for which its group
  // has no offset: at their end, as `latest` says. The client would start
  // there by itself, but without saying where, so that nothing could be
  // committed before a message is handled. While Kafka doesn't answer, it is
  // asked again, and the client waits before it reads the partitions.
  private async findStarts(
    partitions: readonly TopicPartition[],
    leaving: AbortSignal,
  ): Promise<ReadonlyMap<string, number>> {
    const { logger, logFields, groupId } = this.options;
    const lookupTimeout = this.options.lookupTimeout ?? DEFAULT_LOOKUP_TIMEOUT;
    const until = Date.now() + lookupTimeout;
    // The client reads nothing, and can't leave its group, until this is done.
    // So a request that never ends, whatever its timeout, is left behind.
    const over = AbortSignal.any([leaving, AbortSignal.timeout(lookupTimeout + REQUEST_TIMEOUT)]);
    const isOver = () => over.aborted;
    const starts = new Map<string, number>();
    const left = new Map(partitions.map((partition) => [keyOf(partition), partition]));
    let problem = 'Kafka had not answered yet';
    await this.askOffsets(over, async (offsets) => {
      for (let attempt = 1; left.size > 0 && !isOver(); attempt += 1) {
        try {
          await this.lookUp(offsets, left, starts);
        } catch (error) {
          problem = this.notAnswered(error).message;
        }
        if (left.size === 0 || isOver() || Date.now() + LOOKUP_DELAY > until) {
          break;
        }
        if (attempt === 1) {
          logger.warn('The Kafka listener could not find out where it starts, and tries again', {
            ...logFields,
            group: groupId,
            partitions: [...left.keys()],
            error: problem,
          });
        }
        await wait(LOOKUP_DELAY, undefined, { signal: over }).catch(() => undefined);
      }
    });
    for (const key of [...starts.keys(), ...left.keys()]) {
      this.unplaced.add(key);
    }
    // Once it stops, nothing more is committed.
    const unknown = [...left.keys(), ...(leaving.aborted ? starts.keys() : [])];
    if (unknown.length > 0) {
      logger.error('The Kafka listener could not find out where it starts, so its group may miss messages', {
        ...logFields,
        group: groupId,
        partitions: unknown,
        error: problem,
      });
    }
    // A copy, which an answer that comes too late doesn't change.
    return leaving.aborted ? new Map() : new Map(starts);
  }

  // Asks Kafka once where the member starts in the partitions that are left:
  // it takes those it has an answer for out of `left`, and puts the end of
  // those without an offset into `starts`.
  private async lookUp(
    offsets: OffsetsClient,
    left: Map<string, TopicPartition>,
    starts: Map<string, number>,
  ): Promise<void> {
    let failure: unknown;
    const without: TopicPartition[] = [];
    for (const { topic, partition, offset, error } of await offsets.ofGroup([...left.values()])) {
      if (error !== undefined) {
        failure = error;
      } else if (offset !== undefined) {
        left.delete(keyOf({ topic, partition }));
      } else {
        without.push({ topic, partition });
      }
    }
    for (const { topic, partition, offset, error } of without.length === 0 ? [] : await offsets.ends(without)) {
      if (offset === undefined) {
        failure = error;
      } else {
        starts.set(keyOf({ topic, partition }), offset);
        left.delete(keyOf({ topic, partition }));
      }
    }
    if (failure !== undefined) {
      throw this.notAnswered(failure);
    }
  }

  private notAnswered(error: unknown): KafkaError {
    return toKafkaError(error, `${this.options.what} could not ask Kafka for offsets`);
  }

  // Gives `ask` a client for offsets, which is closed once `ask` has ended. As
  // soon as the signal is aborted, it gives undefined, and leaves `ask` to end
  // by itself, since a request that is out can't be cut short.
  private askOffsets<T>(signal: AbortSignal, ask: (offsets: OffsetsClient) => Promise<T>): Promise<T | undefined> {
    return unlessAborted(signal, async () => {
      const { connection, clientId, groupId } = this.options;
      const offsets = new OffsetsClient(connection.properties, clientId, groupId);
      try {
        return await ask(offsets);
      } finally {
        offsets.close();
      }
    });
  }

  // Waits until the group has an offset for these partitions. The client
  // doesn't say whether Kafka took a commit, so it is read back.
  private async confirm(partitions: readonly TopicPartition[], leaving: AbortSignal): Promise<void> {
    if (partitions.length === 0) {
      return;
    }
    const until = Date.now() + CONFIRM_TIMEOUT;
    let left = partitions;
    const confirmed = await this.askOffsets(leaving, async (offsets) => {
      while (left.length > 0 && !leaving.aborted) {
        for (const { topic, partition, offset } of await offsets.ofGroup(left)) {
          if (offset !== undefined) {
            this.unplaced.delete(keyOf({ topic, partition }));
          }
        }
        left = left.filter((partition) => this.unplaced.has(keyOf(partition)));
        if (left.length > 0) {
          if (Date.now() > until) {
            throw new KafkaError(
              `${this.options.what} could not commit its offsets: its group still has none for ${left.map(keyOf).join(', ')}`,
              'KAFKA_TIMEOUT',
            );
          }
          await wait(CONFIRM_DELAY);
        }
      }
      return true;
    });
    if (confirmed === undefined) {
      throw new KafkaError(
        `${this.options.what} left its group before Kafka said that it has its offsets`,
        'KAFKA_TIMEOUT',
      );
    }
  }
}
