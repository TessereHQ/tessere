import type * as Confluent from '@confluentinc/kafka-javascript';
import type { ILogger } from '@tessere/core';
import { loadClient } from './Client';
import { toKafkaError } from './Errors';
import { readHeaders } from './Formats';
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
  /** The group gave the member these partitions. */
  assigned(partitions: readonly TopicPartition[]): void;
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

// The client's logger, as the KafkaJS-style API takes it: its warnings and
// errors go to the system log.
function clientLogger(logger: ILogger, fields: Readonly<Record<string, string>>): Confluent.KafkaJS.Logger {
  const log = (level: 'warn' | 'error') => (message: string) => {
    logger[level]('The Kafka client reported a problem', { ...fields, message });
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
 * member for dead. It tells of the partitions it gets and loses, and waits for
 * `handlers.revoked` before it lets partitions go.
 */
export class KafkaConsumer {
  private consumer: Confluent.KafkaJS.Consumer | undefined;

  constructor(private readonly options: KafkaConsumerOptions) {}

  /**
   * Joins the group, reads the topics, and resolves once the group has given
   * the member its first partitions, or after `joinTimeout`.
   *
   * @throws KafkaError if no broker can be reached, or the credentials are refused.
   */
  async start(topics: readonly string[], handlers: ConsumerHandlers): Promise<void> {
    const { KafkaJS } = loadClient();
    const { options } = this;
    const classic = (options.groupProtocol ?? 'classic') === 'classic';
    let joined: () => void = () => undefined;
    const join = new Promise<void>((resolve) => {
      joined = resolve;
    });
    // The KafkaJS-style API takes the brokers in its own block, and the
    // rest of the connection as librdkafka's properties.
    const { 'bootstrap.servers': _brokers, ...connection } = options.connection.properties;
    const kafka = new KafkaJS.Kafka({
      kafkaJS: { brokers: [...options.connection.brokers], logger: clientLogger(options.logger, options.logFields) },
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
          handlers.assigned(partitions);
          joined();
        } else if (error.code === KafkaJS.ErrorCodes.ERR__REVOKE_PARTITIONS) {
          await handlers.revoked(partitions, functions.assignmentLost());
        }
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
    try {
      await consumer.connect();
    } catch (error) {
      throw toKafkaError(error, `${options.what} could not connect to Kafka`);
    }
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
   * Commits offsets: for each partition, that of the next message to read.
   *
   * @throws KafkaError if Kafka refuses them, as when the member no longer owns a partition.
   */
  async commit(offsets: readonly CommitOffset[]): Promise<void> {
    if (this.consumer === undefined || offsets.length === 0) {
      return;
    }
    try {
      await this.consumer.commitOffsets(
        offsets.map(({ topic, partition, offset }) => ({ topic, partition, offset: String(offset) })),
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
   * holds, and disconnects.
   */
  async stop(): Promise<void> {
    const consumer = this.consumer;
    this.consumer = undefined;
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
}
