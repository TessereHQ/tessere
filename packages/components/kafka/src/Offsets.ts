// Asks Kafka for offsets: those a consumer group has, and the ends of
// partitions. Two shorter ways don't work, because of mistakes in the native
// code of the client, @confluentinc/kafka-javascript 1.11:
//
// - An admin client made from the consumer, by `dependentAdmin` or
//   `AdminClient.createFrom`. It gets a copy of the consumer's lock rather than
//   the lock itself, and a copy made while the consumer reads never comes free.
//   Its request is then never answered, its timeout doesn't end it, and it
//   holds one of the process's few threads.
// - `listConsumerGroupOffsets` of an admin client of its own. It crashes the
//   process when the broker answers that it isn't the group's coordinator, or
//   that there is none, as one may while brokers restart. librdkafka fixed
//   this after 2.16.0, in its pull request 5611.
//
// So a consumer of its own, which never joins the group, asks for the group's
// offsets. An admin client of its own asks for the ends: it gives those it can
// when a partition has no leader, where a consumer gives none.
import { promisify } from 'node:util';
import type * as Confluent from '@confluentinc/kafka-javascript';
import { loadClient } from './Client';
import type { TopicPartition } from './Consumer';
import type { ClientProperties } from './Settings';

/** What Kafka says of a partition. */
export type PartitionOffset = TopicPartition & {
  /** `undefined` for none, or when there is an error. */
  readonly offset: number | undefined;
  /** Why Kafka doesn't say it, or `undefined`. */
  readonly error: unknown;
};

/** The longest one request takes, in milliseconds. */
export const REQUEST_TIMEOUT = 5_000;

// What a function of the client's callback API answers.
function answerOf<T>(ask: (done: (error: unknown, answer: T) => void) => void): Promise<T> {
  return promisify(ask)();
}

/**
 * Asks Kafka for offsets, one request at a time. It connects when it is first
 * asked, and stays connected until `close`, so that asking again needs no new
 * connection. When Kafka is gone for a while, it connects again by itself.
 */
export class OffsetsClient {
  private readonly properties: ClientProperties;
  private consumer: Confluent.KafkaConsumer | undefined;
  private admin: Confluent.IAdminClient | undefined;

  constructor(
    connection: ClientProperties,
    clientId: string,
    private readonly groupId: string,
  ) {
    this.properties = {
      ...connection,
      'client.id': clientId,
      // A connection that died without a word is given up with the request
      // that shows it, not after a minute.
      'socket.timeout.ms': REQUEST_TIMEOUT,
    };
  }

  /**
   * The offsets the group has for partitions, in their order.
   *
   * @throws the client's error, if Kafka doesn't answer, or refuses.
   */
  async ofGroup(partitions: readonly TopicPartition[]): Promise<PartitionOffset[]> {
    const consumer = (this.consumer ??= await this.connect());
    const answers = await answerOf<Partial<Confluent.TopicPartitionOffset>[]>((done) => {
      consumer.committed([...partitions], REQUEST_TIMEOUT, done);
    });
    return partitions.map(({ topic, partition }, index) => {
      const answer = answers[index];
      // The client puts an Error in the place of a partition that has one.
      return answer?.partition === partition
        ? { topic, partition, offset: answer.offset, error: undefined }
        : { topic, partition, offset: undefined, error: answer ?? 'Kafka left it out' };
    });
  }

  /**
   * The ends of partitions, as the consumer sees them: before the messages of
   * a transaction that is still open.
   *
   * @throws the client's error, if Kafka doesn't answer, or refuses.
   */
  async ends(partitions: readonly TopicPartition[]): Promise<PartitionOffset[]> {
    const { AdminClient, IsolationLevel, OffsetSpec } = loadClient();
    const admin = (this.admin ??= AdminClient.create({ ...this.properties }));
    const ends = await answerOf<Confluent.ListOffsetsResult[]>((done) => {
      admin.listOffsets(
        partitions.map(({ topic, partition }) => ({ topic, partition, offset: OffsetSpec.LATEST })),
        { timeout: REQUEST_TIMEOUT, isolationLevel: IsolationLevel.READ_COMMITTED },
        done,
      );
    });
    return ends.map(({ topic, partition, offset, error }) => ({
      topic,
      partition,
      offset: error === undefined ? offset : undefined,
      error,
    }));
  }

  /**
   * Disconnects. Not to be called while a request is out: the admin client
   * would hold up the event loop until the request ends, and the consumer would
   * free what the request still uses.
   */
  close(): void {
    this.consumer?.disconnect();
    this.admin?.disconnect();
  }

  // A consumer that can't connect closes itself.
  private async connect(): Promise<Confluent.KafkaConsumer> {
    const { KafkaConsumer } = loadClient();
    const consumer = new KafkaConsumer({
      ...this.properties,
      'group.id': this.groupId,
      'enable.auto.commit': false,
    });
    await answerOf((done) => {
      consumer.connect({ allTopics: false, timeout: REQUEST_TIMEOUT }, done);
    });
    return consumer;
  }
}
