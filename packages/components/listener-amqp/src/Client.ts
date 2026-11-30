// Where the listener makes its consumer: the one place the listener's tests
// stand in for the broker. @tessere/amqp's own tests run the consumer against
// a broker that runs in the test.
import { AmqpConsumer } from '@tessere/amqp';
import type { AmqpConsumerOptions } from '@tessere/amqp';

export function createConsumer(options: AmqpConsumerOptions): AmqpConsumer {
  return new AmqpConsumer(options);
}
