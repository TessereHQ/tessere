// Where the listener makes its consumer and its producer: the one place the
// listener's tests stand in for Kafka. @tessere/kafka's own tests run both
// against a Kafka that runs in the test.
import { KafkaConsumer, KafkaProducer } from '@tessere/kafka';
import type { KafkaConsumerOptions, KafkaProducerOptions } from '@tessere/kafka';

export function createConsumer(options: KafkaConsumerOptions): KafkaConsumer {
  return new KafkaConsumer(options);
}

export function createProducer(options: KafkaProducerOptions): KafkaProducer {
  return new KafkaProducer(options);
}
