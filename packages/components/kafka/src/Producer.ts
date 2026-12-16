import type * as Confluent from '@confluentinc/kafka-javascript';
import type { ILogger } from '@tessere/core';
import { loadClient } from './Client';
import { KafkaError, refusedLogin, toKafkaError } from './Errors';
import type { ClientProperties, KafkaConnection } from './Settings';

/** How a producer compresses what it sends. */
export type KafkaCompression = 'none' | 'gzip' | 'snappy' | 'lz4' | 'zstd';

/** How a producer is made. */
export type KafkaProducerOptions = {
  /** Where the cluster is, and how to sign in, from `kafkaConnection`. */
  readonly connection: KafkaConnection;
  /** The name it gives Kafka, which the brokers' logs and quotas use. */
  readonly clientId: string;
  /** `none` if not given. */
  readonly compression?: KafkaCompression | undefined;
  /**
   * Milliseconds a send may take, the client's own retries included, and
   * connecting: 30000 if not given.
   */
  readonly timeout?: number | undefined;
  /** The system log, for what the client reports beside a send. */
  readonly logger: ILogger;
  /** The component, as errors name it, such as `KafkaConnector 'events'`. */
  readonly what: string;
  /** The fields that name the component in the system log's records, such as `{ connector: 'events' }`. */
  readonly logFields: Readonly<Record<string, string>>;
  /** Properties of the client that take the place of the producer's own, such as a test's. */
  readonly properties?: ClientProperties | undefined;
};

/** A record to send, as the client takes it. */
export type ProducedRecord = {
  /** `null` for none. */
  readonly key: Uint8Array | null;
  /** `null` for none: a tombstone. */
  readonly value: Uint8Array | null;
  /** Names and texts, a name more than once for a list of values. */
  readonly headers: readonly (readonly [string, string])[];
  /** The partition to send it to. Without it, the one its key gives, or any for a record without a key. */
  readonly partition?: number | undefined;
};

/** Where Kafka wrote a record. */
export type RecordPosition = { readonly partition: number; readonly offset: number };

const DEFAULT_TIMEOUT = 30_000;
// The longest the client waits for an answer to one request.
const MAX_REQUEST_TIMEOUT = 30_000;
// How long past its timeout a send waits for a delivery report that the
// client always gives by then, before it gives up on it.
const REPORT_GRACE = 10_000;
// The least time between two records of the same error of the client.
const ERROR_INTERVAL = 60_000;

type Pending = {
  readonly resolve: (position: RecordPosition) => void;
  readonly reject: (error: KafkaError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly topic: string;
};

function bytes(value: Uint8Array | null): Buffer | null {
  return value === null ? null : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

/**
 * Sends records to Kafka, each written once and in order: an idempotent
 * producer, whose sends Kafka answers once every replica that must have a
 * record has it. A record's key decides its partition as Kafka's Java client
 * does, with murmur2. It connects when it is first used, or with `connect`.
 */
export class KafkaProducer {
  private connecting: Promise<Confluent.Producer> | undefined;
  // The topics that are known to exist.
  private readonly topics = new Set<string>();
  private readonly pending = new Map<number, Pending>();
  private next = 0;
  private closed = false;
  private readonly errorsLogged = new Map<string, number>();
  // What Kafka said when it refused to sign in a client, which is left to
  // close once its attempt to connect ends, as a thread of Node.js's pool
  // waits for that until the timeout. Until then, each call fails with it at
  // once, rather than leave another client behind, and another thread.
  private refused: KafkaError | undefined;

  constructor(private readonly options: KafkaProducerOptions) {}

  private get timeout(): number {
    return this.options.timeout ?? DEFAULT_TIMEOUT;
  }

  /**
   * Connects to the brokers and signs in, if it hasn't.
   *
   * @throws KafkaError if no broker can be reached, or the credentials are refused.
   */
  async connect(): Promise<void> {
    await this.client();
  }

  /**
   * Whether a topic exists. A topic found is not asked about again.
   *
   * @throws KafkaError if Kafka can't be asked.
   */
  async hasTopic(topic: string): Promise<boolean> {
    if (this.topics.has(topic)) {
      return true;
    }
    const client = await this.client();
    const metadata = await new Promise<Confluent.Metadata>((resolve, reject) => {
      client.getMetadata({ topic, timeout: this.timeout }, (error: unknown, data) => {
        if (error !== null && error !== undefined) {
          reject(toKafkaError(error, `${this.options.what} could not ask Kafka about the topic '${topic}'`));
        } else {
          resolve(data);
        }
      });
    });
    // A topic that doesn't exist is left out of the answer, or given with
    // an error and no partitions.
    const exists = metadata.topics.some(({ name, partitions }) => name === topic && partitions.length > 0);
    if (exists) {
      this.topics.add(topic);
    }
    return exists;
  }

  /**
   * Sends records to a topic, all at once, each as a record of its own, and
   * gives where each was written, in order.
   *
   * @throws KafkaError if the topic doesn't exist, or a record could not be
   *   written; its message says how many of the others were.
   */
  async send(topic: string, records: readonly ProducedRecord[]): Promise<RecordPosition[]> {
    if (this.closed) {
      throw new KafkaError(`${this.options.what} is closed, and sends nothing`, 'KAFKA_CONNECTION');
    }
    const client = await this.client();
    if (!(await this.hasTopic(topic))) {
      throw new KafkaError(
        `${this.options.what} could not send to the topic '${topic}': it doesn't exist`,
        'KAFKA_UNKNOWN_TOPIC',
        'UNKNOWN_TOPIC_OR_PART',
      );
    }
    const settled = await Promise.allSettled(records.map((record) => this.produce(client, topic, record)));
    const failure = settled.find((result) => result.status === 'rejected');
    if (failure !== undefined) {
      const error = failure.reason as KafkaError;
      const written = settled.filter((result) => result.status === 'fulfilled').length;
      if (records.length === 1) {
        throw error;
      }
      throw new KafkaError(
        `${error.message}. ${String(written)} of the ${String(records.length)} records were written`,
        error.code,
        error.kafkaError,
        { cause: error.cause },
      );
    }
    return settled.map((result) => (result as PromiseFulfilledResult<RecordPosition>).value);
  }

  /**
   * Waits for the records being sent, and disconnects (CONN-005). Sends after
   * it fail.
   */
  async close(): Promise<void> {
    this.closed = true;
    const connecting = this.connecting;
    this.connecting = undefined;
    if (connecting === undefined) {
      return;
    }
    let client: Confluent.Producer;
    try {
      client = await connecting;
    } catch {
      return;
    }
    await new Promise<void>((resolve) => {
      client.flush(this.timeout, () => {
        resolve();
      });
    });
    for (const [opaque, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(
        new KafkaError(
          `${this.options.what} closed before Kafka had a record for the topic '${pending.topic}'`,
          'KAFKA_TIMEOUT',
        ),
      );
      this.pending.delete(opaque);
    }
    await new Promise<void>((resolve) => {
      client.disconnect(() => {
        resolve();
      });
    });
  }

  // The client, connected. A connection that failed is tried again by the
  // next call.
  private client(): Promise<Confluent.Producer> {
    this.connecting ??= this.open().catch((error: unknown) => {
      this.connecting = undefined;
      throw error;
    });
    return this.connecting;
  }

  private async open(): Promise<Confluent.Producer> {
    if (this.refused !== undefined) {
      const { message, code, kafkaError } = this.refused;
      throw new KafkaError(message, code, kafkaError);
    }
    const { Producer } = loadClient();
    const timeout = this.timeout;
    const client = new Producer({
      ...this.options.connection.properties,
      'client.id': this.options.clientId,
      // Each record written once, in order, and only once every replica that
      // must have it has it.
      'enable.idempotence': true,
      acks: 'all',
      'compression.codec': this.options.compression ?? 'none',
      'message.timeout.ms': timeout,
      'request.timeout.ms': Math.min(timeout, MAX_REQUEST_TIMEOUT),
      // A topic that doesn't exist is an error, never a new topic.
      'allow.auto.create.topics': false,
      // As Kafka's Java client partitions, so that a key's records are in one
      // partition, whichever program sends them.
      partitioner: 'murmur2_random',
      dr_cb: true,
      ...this.options.properties,
    } as Confluent.ProducerGlobalConfig);
    client.setPollInterval(50);
    client.on('delivery-report', (error, report) => {
      this.delivered(error, report);
    });
    client.on('event.error', (error) => {
      this.clientError(error);
    });
    const about = `${this.options.what} could not connect to Kafka`;
    // The client tries to connect until the timeout when Kafka refuses to
    // sign it in, and says why only in its log, at once.
    let watch: (log: { message: string }) => void = () => undefined;
    let refusal: KafkaError | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        watch = ({ message }) => {
          if (refusal === undefined) {
            refusal = refusedLogin(message, about);
            if (refusal !== undefined) {
              this.refused = refusal;
              reject(refusal);
            }
          }
        };
        client.on('event.log', watch);
        client.connect({ timeout }, (error: unknown) => {
          if (refusal !== undefined) {
            this.closeRefused(client, refusal, error);
          } else if (error !== null && error !== undefined) {
            reject(toKafkaError(error, about));
          } else {
            resolve();
          }
        });
      });
    } catch (error) {
      // A client that never connected refuses to disconnect.
      if (refusal === undefined) {
        try {
          client.disconnect(() => undefined);
        } catch {
          // Nothing to release.
        }
      }
      throw toKafkaError(error, about);
    } finally {
      client.removeListener('event.log', watch);
    }
    return client;
  }

  // Closes a client that Kafka refused to sign in, once its attempt to
  // connect has ended. Disconnecting it before then would take another thread
  // of the pool, to wait for the attempt.
  private closeRefused(client: Confluent.Producer, refusal: KafkaError, error: unknown): void {
    const closed = () => {
      if (this.refused === refusal) {
        this.refused = undefined;
      }
    };
    if (error !== null && error !== undefined) {
      // The client has closed itself.
      closed();
      return;
    }
    // It connected after all, as a broker signed it in.
    try {
      client.disconnect(closed);
    } catch {
      closed();
    }
  }

  private produce(client: Confluent.Producer, topic: string, record: ProducedRecord): Promise<RecordPosition> {
    return new Promise<RecordPosition>((resolve, reject) => {
      this.next += 1;
      const opaque = this.next;
      const timer = setTimeout(() => {
        this.pending.delete(opaque);
        reject(
          new KafkaError(
            `${this.options.what} gave up waiting for Kafka to answer for a record of the topic '${topic}': ` +
              'whether Kafka has it is not known',
            'KAFKA_TIMEOUT',
          ),
        );
      }, this.timeout + REPORT_GRACE);
      this.pending.set(opaque, { resolve, reject, timer, topic });
      try {
        client.produce(
          topic,
          record.partition ?? null,
          bytes(record.value),
          bytes(record.key),
          null,
          opaque,
          record.headers.map(([name, value]) => ({ [name]: value })),
        );
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(opaque);
        reject(toKafkaError(error, `${this.options.what} could not send to the topic '${topic}'`));
      }
    });
  }

  private delivered(error: unknown, report: Confluent.DeliveryReport): void {
    const opaque = report.opaque as number;
    const pending = this.pending.get(opaque);
    if (pending === undefined) {
      return;
    }
    this.pending.delete(opaque);
    clearTimeout(pending.timer);
    if (error !== null && error !== undefined) {
      pending.reject(toKafkaError(error, `${this.options.what} could not send to the topic '${pending.topic}'`));
    } else {
      pending.resolve({ partition: report.partition, offset: report.offset });
    }
  }

  // What the client reports beside a send, such as a broker it lost, which
  // it reconnects to itself. The same error is written at most once a
  // minute, since the client reports one for every attempt.
  private clientError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const now = Date.now();
    const last = this.errorsLogged.get(message);
    if (last !== undefined && now - last < ERROR_INTERVAL) {
      return;
    }
    this.errorsLogged.set(message, now);
    this.options.logger.warn('The Kafka client reported an error', { ...this.options.logFields, error: message });
  }
}
