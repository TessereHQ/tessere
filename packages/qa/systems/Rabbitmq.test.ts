import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Clients, stopWhileMessagesWait } from './Amqp';
import { HOST, until, USERS } from './Systems';

jest.setTimeout(60_000);

// The AMQP connector and listener against RabbitMQ itself (NFR-024): signing
// in, its addresses, what it does with a message that it can't route or that
// a queue is too full for, and what becomes of a message that is rejected,
// given back, or still waits when a listener stops. rabbitmq.json makes the
// exchange, the queues and their bindings; each test has queues of its own.

const VHOST = 'systems';
const clients = new Clients('rabbitmq', VHOST);

afterEach(() => clients.close());

// A cycle repairer's jobs: each reported repair gets a quote, unless it is
// more than a day's work.
const SCRIPT = `Service
  name = "Repairs on RabbitMQ"

  Config
    port = %env(PORT)%
    brokers = %env(BROKERS)%
    password = %secret(PASSWORD)%

  AmqpConnector(repairs)
    Config
      brokers = {{ config.brokers }}
      user = "${USERS.rabbitmq.user}"
      password = {{ config.password }}
      vhost = "${VHOST}"

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "${HOST}"

    Routes
      Route(report)
        method = "POST"
        path = "/repairs/{part}"

        Handlers
          Handler
            Workflow(@report)
              params
                part = {{ request.params.part }}
                hours = {{ request.body?.hours }}

            Responders
              Responder
                statusCode = 202
                body = {{ workflow }}

  AmqpListener(mechanic)
    Config
      brokers = {{ config.brokers }}
      user = "${USERS.rabbitmq.user}"
      password = {{ config.password }}
      vhost = "${VHOST}"

    Routes
      Route(reported)
        address = "/queues/repairs.reported"

        Workflow(@quote)
          params
            repairId = {{ message.messageId }}
            part = {{ message.annotations["x-routing-key"].split(".")[1] }}
            hours = {{ message.value.hours }}

  Workflow(report)
    Params
      part: string
      hours: number

    Result
      repairId: string

      resolver = {{ ({ repairId: state.reported.messageId }) }}

    Steps
      ConnectorStep(reported)
        connector = @repairs
        options
          address = {{ "/exchanges/repairs/reported." + params.part }}
          value
            hours = {{ params.hours }}

  Workflow(quote)
    Params
      repairId: string
      part: string
      hours: number
        maximum = 8

    Result
      quoteId: string

      resolver = {{ ({ quoteId: state.quoted.messageId }) }}

    Steps
      ConnectorStep(quoted)
        connector = @repairs
        options
          address = "/queues/repairs.quoted"
          correlationId = {{ params.repairId }}
          value
            part = {{ params.part }}
            price = {{ params.hours * 40 }}
`;

describe('a script', () => {
  it('sends to an exchange, runs a workflow for what its queue gets, and has what it refuses dead-lettered', async () => {
    const service = await clients.start(SCRIPT);
    const quoted = await clients.listen('/queues/repairs.quoted');
    const refused = await clients.listen('/queues/repairs.refused');

    const brakes = await service.call('POST', '/repairs/brakes', { hours: 2 });
    const frame = await service.call('POST', '/repairs/frame', { hours: 20 });

    expect([brakes.status, frame.status]).toEqual([202, 202]);
    const [brakesId, frameId] = [brakes, frame].map(({ body }) => (body as { repairId: string }).repairId);
    await until(() => quoted.messages.length > 0 && refused.messages.length > 0);
    expect(quoted.messages).toEqual([
      expect.objectContaining({ correlationId: brakesId, value: { part: 'brakes', price: 80 } }),
    ]);
    expect(refused.messages).toEqual([expect.objectContaining({ messageId: frameId, value: { hours: 20 } })]);
    expect(refused.messages[0]?.annotations['x-opt-deaths']).toEqual([
      expect.objectContaining({ queue: 'repairs.reported', reason: 'rejected', count: 1 }),
    ]);
  });
});

describe('signing in', () => {
  it('fails with AMQP_AUTHENTICATION for a wrong password', async () => {
    const refused = { code: 'AMQP_AUTHENTICATION' };

    await expect(clients.connect({ password: 'wrong' })).rejects.toMatchObject(refused);
    await expect(clients.listen('/queues/shared', { config: { password: 'wrong' } })).rejects.toMatchObject(refused);
  });

  it("fails for a virtual host that isn't there", async () => {
    // RabbitMQ closes the connection without saying why.
    const refused = /could not connect to the broker/;

    await expect(clients.connect({ vhost: 'missing' })).rejects.toThrow(refused);
    await expect(clients.listen('/queues/shared', { config: { vhost: 'missing' } })).rejects.toThrow(refused);
  });
});

describe('addresses', () => {
  it("are refused with AMQP_NOT_FOUND when they don't exist", async () => {
    const connector = await clients.connect();
    const missing = { code: 'AMQP_NOT_FOUND' };

    await expect(connector.do({ address: '/queues/missing', value: 1 })).rejects.toMatchObject(missing);
    await expect(connector.do({ address: '/exchanges/missing/key', value: 1 })).rejects.toMatchObject(missing);
    await expect(clients.listen('/queues/missing')).rejects.toMatchObject(missing);
  });

  it('that the user has no right to are refused at once with AMQP_NOT_AUTHORIZED, and others still work', async () => {
    // RabbitMQ ends the link's session, rather than detach the link.
    const connector = await clients.connect();
    const refused = { code: 'AMQP_NOT_AUTHORIZED', condition: 'amqp:unauthorized-access' };
    await connector.do({ address: '/queues/allowed', value: 1 });
    const start = Date.now();

    await expect(connector.do({ address: '/exchanges/secret/key', value: 1 })).rejects.toMatchObject(refused);
    await expect(clients.listen('/queues/secret')).rejects.toMatchObject(refused);
    // Well before the timeouts, of 20 and 30 seconds.
    expect(Date.now() - start).toBeLessThan(10_000);

    // The link on the session that ended is attached again.
    await connector.do({ address: '/queues/allowed', value: 2 });
    const { messages } = await clients.listen('/queues/allowed');
    await until(() => messages.length === 2);
    expect(messages.map(({ value }) => value)).toEqual([1, 2]);
  });

  it('have their names percent-encoded', async () => {
    const connector = await clients.connect();
    const key = 'hold/paint & varnish';

    await connector.do({ address: `/exchanges/repairs/${encodeURIComponent(key)}`, value: 'by its key' });
    await connector.do({ address: '/queues/on%20hold%2Fpaint', value: 'by its queue' });

    const { messages } = await clients.listen('/queues/on%20hold%2Fpaint');
    await until(() => messages.length === 2);
    expect(messages.map(({ value, annotations }) => [value, annotations['x-routing-key']])).toEqual([
      ['by its key', key],
      ['by its queue', 'on hold/paint'],
    ]);
  });
});

describe('a message that no queue takes', () => {
  it('fails with AMQP_RELEASED when no queue is bound for it', async () => {
    const connector = await clients.connect();

    await expect(connector.do({ address: '/exchanges/repairs/unbound', value: 1 })).rejects.toMatchObject({
      code: 'AMQP_RELEASED',
    });
  });

  it('fails with AMQP_REJECTED, and the reason, when its queue is full', async () => {
    const connector = await clients.connect();

    // The queue holds one message.
    const sent = connector.do({ address: '/queues/full', messages: [{ value: 1 }, { value: 2 }, { value: 3 }] });

    await expect(sent).rejects.toMatchObject({
      code: 'AMQP_REJECTED',
      message: expect.stringMatching(/maximum length.*The broker accepted 1 of the 3 messages/),
    });
  });
});

describe('a listener', () => {
  it('that requeues a message gets it again, until the queue dead-letters it at its delivery limit', async () => {
    const connector = await clients.connect();
    const { messageId } = await connector.do({ address: '/queues/failing', value: 1 });

    const failing = await clients.listen('/queues/failing', {
      onFailure: 'requeue',
      run: () => {
        throw new Error('It fails');
      },
    });
    const givenUp = await clients.listen('/queues/given%20up');

    await until(() => givenUp.messages.length > 0);
    // The queue's limit is 2 failed deliveries, which the third goes over.
    expect(failing.messages.map(({ deliveryCount }) => deliveryCount)).toEqual([0, 1, 2]);
    expect(givenUp.messages).toEqual([expect.objectContaining({ messageId, value: 1 })]);
    expect(givenUp.messages[0]?.annotations['x-opt-deaths']).toEqual([
      expect.objectContaining({ queue: 'failing', reason: 'delivery_limit' }),
    ]);
  });

  it('gets no more messages ahead than its prefetch, and leaves the rest to another', async () => {
    const connector = await clients.connect();
    await connector.do({ address: '/queues/shared', messages: [{ value: 1 }, { value: 2 }, { value: 3 }] });
    let finish = (): void => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const busy = await clients.listen('/queues/shared', { config: { prefetch: 1 }, run: () => finished });
    try {
      await until(() => busy.messages.length > 0);
      const other = await clients.listen('/queues/shared', { config: { prefetch: 1 } });
      await until(() => other.messages.length === 2);

      expect(busy.messages.map(({ value }) => value)).toEqual([1]);
      expect(other.messages.map(({ value }) => value)).toEqual([2, 3]);
    } finally {
      finish();
    }
  });

  it('that stops gives back the messages it holds at once, each once, and not as failed', async () => {
    const [stopped, next] = await stopWhileMessagesWait(clients, '/queues/waiting', { atOnce: true });

    expect(stopped.messages.map(({ value }) => value)).toEqual([1]);
    expect(stopped.events).toContain('message.completed');
    expect(next.messages.map(({ value }) => value).sort()).toEqual([2, 3, 4, 5]);
    expect(next.messages.map(({ deliveryCount }) => deliveryCount)).toEqual([0, 0, 0, 0]);
    // How often the queue gave each out before. It is more when the listener
    // gives messages back while the queue still has credit to send them again.
    for (const { annotations } of next.messages) {
      expect(annotations['x-acquired-count'] ?? 0).toBeLessThanOrEqual(1);
    }
  });
});
