// Where the connector makes its producer: the one place the connector's
// tests stand in for Kafka. @tessere/kafka's own tests run the producer
// against a Kafka that runs in the test.
import { KafkaProducer } from '@tessere/kafka';
import type { KafkaProducerOptions } from '@tessere/kafka';

export function createProducer(options: KafkaProducerOptions): KafkaProducer {
  return new KafkaProducer(options);
}
