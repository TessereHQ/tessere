// Where the connector makes its producer: the one place the connector's
// tests stand in for the broker. @tessere/amqp's own tests run the producer
// against a broker that runs in the test.
import { AmqpProducer } from '@tessere/amqp';
import type { AmqpProducerOptions } from '@tessere/amqp';

export function createProducer(options: AmqpProducerOptions): AmqpProducer {
  return new AmqpProducer(options);
}
