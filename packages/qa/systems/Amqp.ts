import { jest } from '@jest/globals';
import { AmqpConnector } from '@tessere/connector-amqp';
import { AmqpListener, AmqpRoute, WorkflowCall } from '@tessere/listener-amqp';
import type { AmqpListenerConfig, AmqpRouteOptions, MessageValue } from '@tessere/listener-amqp';
import { HOST, portOf, startService, until, USERS } from './Systems';
import type { Service } from './Systems';

// What the tests of the two AMQP brokers share: Tessere's connector and
// listener on one of them, each closed after the test that made it.

const nothing = () => undefined;
const LOGGER = { trace: nothing, debug: nothing, info: nothing, warn: nothing, error: nothing, fatal: nothing };

/** How a listener reads an address, and what its workflow does with each message: nothing, if not given. */
export type Reading = Omit<AmqpRouteOptions, 'workflow'> & {
  readonly config?: Partial<AmqpListenerConfig>;
  readonly run?: (message: MessageValue) => Promise<void> | void;
};

/** A listener that reads, the messages its runs got, in their order, and the names of its events. */
export type Reader = {
  /** How many messages the broker has sent it, with those that wait for their run. */
  received(): number;
  readonly messages: readonly MessageValue[];
  readonly events: readonly string[];
  stop(): Promise<void>;
};

/** Makes the connectors, listeners and services of a file's tests, and closes them. */
export class Clients {
  /** How they sign in. */
  readonly config: {
    readonly brokers: string;
    readonly user: string;
    readonly password: string;
    readonly vhost?: string;
  };
  private readonly closing: (() => Promise<void>)[] = [];

  constructor(system: 'rabbitmq' | 'activemq', vhost?: string) {
    this.config = {
      brokers: `${HOST}:${String(portOf(system))}`,
      ...USERS[system],
      ...(vhost === undefined ? {} : { vhost }),
    };
  }

  /** A connector that is connected, as it is when a service starts. */
  async connect(config: { password?: string; vhost?: string } = {}): Promise<AmqpConnector> {
    const connector = new AmqpConnector('sender', { ...this.config, timeout: 20_000, ...config }, LOGGER, {
      emit: nothing,
    });
    this.closing.push(() => connector.close());
    await connector.connect();
    return connector;
  }

  /** A listener that has started, with one route. */
  async listen(address: string, { config, run, ...route }: Reading = {}): Promise<Reader> {
    const messages: MessageValue[] = [];
    const events: string[] = [];
    const listener = new AmqpListener('reader', { ...this.config, ...config }, LOGGER, {
      emit: (name) => {
        events.push(name);
      },
    });
    // The workflow's parameters are the message itself.
    const params = { resolve: (values: Record<string, unknown>) => Promise.resolve(values.message) };
    listener.setRoutes([new AmqpRoute('all', address, { ...route, workflow: new WorkflowCall('run', params) })]);
    // Nothing that is public tells of a message that waits.
    const received = jest.spyOn(listener as unknown as { received(delivery: unknown): void }, 'received');
    this.closing.push(() => listener.stop());
    await listener.start({
      config: {},
      execute: ({ values }, handle) => handle({ session: { id: 'run' }, values: () => ({ ...values }), set: nothing }),
      workflowResolver: async (_, message) => {
        messages.push(message as MessageValue);
        await run?.(message as MessageValue);
      },
    });
    return { received: () => received.mock.calls.length, messages, events, stop: () => listener.stop() };
  }

  /** Starts a script as a service, whose Config reads the broker and the password as BROKERS and PASSWORD. */
  async start(script: string): Promise<Service> {
    const service = await startService(script, { BROKERS: this.config.brokers, PASSWORD: this.config.password });
    this.closing.push(() => service.close());
    return service;
  }

  /** Closes what the test made, the last first. */
  async close(): Promise<void> {
    for (const close of this.closing.splice(0).reverse()) {
      await close();
    }
  }
}

/**
 * Sends five messages to a queue, stops a listener that holds them all while
 * it runs the first, and gives that listener and the next one, with what each
 * ran.
 *
 * @param atOnce Whether the broker gives a message that comes back to another
 *   listener at once, so that the next gets the four while the first still
 *   runs its own, or only once the first has closed its link.
 */
export async function stopWhileMessagesWait(
  clients: Clients,
  queue: string,
  { atOnce }: { readonly atOnce: boolean },
): Promise<[Reader, Reader]> {
  const connector = await clients.connect();
  await connector.do({ address: queue, messages: [1, 2, 3, 4, 5].map((value) => ({ value })) });
  let finish = nothing as () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const first = await clients.listen(queue, {
    config: { concurrency: 1, drainTimeout: 30_000 },
    run: () => finished,
  });
  let next: Reader | undefined;
  try {
    await until(() => first.received() === 5 && first.messages.length === 1);
    const stopped = first.stop();
    if (atOnce) {
      const other = await clients.listen(queue);
      next = other;
      await until(() => other.messages.length >= 4);
    }
    finish();
    await stopped;
  } finally {
    finish();
  }
  const last = next ?? (await clients.listen(queue));
  await until(() => last.messages.length >= 4);
  // Once it has stopped, nothing more can come.
  await last.stop();
  return [first, last];
}
