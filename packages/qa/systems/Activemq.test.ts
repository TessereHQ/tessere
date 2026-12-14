import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Clients, stopWhileMessagesWait } from './Amqp';
import { HOST, until, USERS } from './Systems';

jest.setTimeout(60_000);

// The AMQP connector and listener against ActiveMQ Classic itself (NFR-024):
// signing in, its addresses, whose queues and topics it makes when they are
// first used, and what becomes of a message that is rejected, given back, or
// still waits when a listener stops. Each test has queues of its own, and
// only the first reads the dead-letter queue, which all queues share.

const clients = new Clients('activemq');

afterEach(() => clients.close());

// A station's lost property: each find gets a shelf, unless it is too heavy
// to keep.
const SCRIPT = `Service
  name = "Lost property on ActiveMQ"

  Config
    port = %env(PORT)%
    brokers = %env(BROKERS)%
    password = %secret(PASSWORD)%

  AmqpConnector(desk)
    Config
      brokers = {{ config.brokers }}
      user = "${USERS.activemq.user}"
      password = {{ config.password }}

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "${HOST}"

    Routes
      Route(find)
        method = "POST"
        path = "/finds"

        Handlers
          Handler
            Workflow(@hand-in)
              params
                kind = {{ request.body?.kind }}
                kilos = {{ request.body?.kilos }}

            Responders
              Responder
                statusCode = 202
                body = {{ workflow }}

  AmqpListener(store)
    Config
      brokers = {{ config.brokers }}
      user = "${USERS.activemq.user}"
      password = {{ config.password }}

    Routes
      Route(found)
        address = "queue://finds"
        condition = {{ message.subject === "Found" && message.properties.station === "north" }}

        Workflow(@shelve)
          params
            findId = {{ message.messageId }}
            kind = {{ message.value.kind }}
            kilos = {{ message.value.kilos }}

  Workflow(hand-in)
    Params
      kind: string
      kilos: number

    Result
      findId: string

      resolver = {{ ({ findId: state.found.messageId }) }}

    Steps
      ConnectorStep(found)
        connector = @desk
        options
          address = "queue://finds"
          subject = "Found"
          properties
            station = "north"
          value
            kind = {{ params.kind }}
            kilos = {{ params.kilos }}

  Workflow(shelve)
    Params
      findId: string
      kind: string
      kilos: number
        maximum = 30

    Result
      labelId: string

      resolver = {{ ({ labelId: state.label.messageId }) }}

    Steps
      ConnectorStep(label)
        connector = @desk
        options
          address = "queue://labels"
          correlationId = {{ params.findId }}
          value
            kind = {{ params.kind }}
            shelf = {{ params.kilos > 10 ? "floor" : "wall" }}
`;

describe('a script', () => {
  it('sends to a queue, runs a workflow for each message, and has what it refuses dead-lettered', async () => {
    const service = await clients.start(SCRIPT);
    const labels = await clients.listen('queue://labels');
    const dead = await clients.listen('queue://ActiveMQ.DLQ');

    const umbrella = await service.call('POST', '/finds', { kind: 'umbrella', kilos: 0.5 });
    const piano = await service.call('POST', '/finds', { kind: 'piano', kilos: 200 });

    expect([umbrella.status, piano.status]).toEqual([202, 202]);
    const [umbrellaId, pianoId] = [umbrella, piano].map(({ body }) => (body as { findId: string }).findId);
    await until(() => labels.messages.length > 0 && dead.messages.length > 0);
    expect(labels.messages).toEqual([
      expect.objectContaining({ correlationId: umbrellaId, value: { kind: 'umbrella', shelf: 'wall' } }),
    ]);
    expect(dead.messages).toEqual([
      expect.objectContaining({ messageId: pianoId, subject: 'Found', value: { kind: 'piano', kilos: 200 } }),
    ]);
  });
});

describe('signing in', () => {
  it('fails with AMQP_AUTHENTICATION for a wrong password', async () => {
    const refused = { code: 'AMQP_AUTHENTICATION' };

    await expect(clients.connect({ password: 'wrong' })).rejects.toMatchObject(refused);
    await expect(clients.listen('queue://any', { config: { password: 'wrong' } })).rejects.toMatchObject(refused);
  });
});

describe('addresses', () => {
  it('without a scheme are queues', async () => {
    const connector = await clients.connect();
    await connector.do({ address: 'umbrellas', value: 1 });

    const { messages } = await clients.listen('queue://umbrellas');

    await until(() => messages.length > 0);
    expect(messages).toEqual([expect.objectContaining({ address: 'queue://umbrellas', value: 1 })]);
  });

  it('of a topic give each listener every message sent while it listens', async () => {
    const connector = await clients.connect();
    await connector.do({ address: 'topic://closing-times', value: 'before' });
    const readers = [await clients.listen('topic://closing-times'), await clients.listen('topic://closing-times')];

    await connector.do({ address: 'topic://closing-times', value: 'after' });

    await until(() => readers.every(({ messages }) => messages.length > 0));
    expect(readers.map(({ messages }) => messages.map(({ value }) => value))).toEqual([['after'], ['after']]);
  });
});

describe('a listener', () => {
  it('that requeues a message gets it again, with its failed deliveries counted', async () => {
    const connector = await clients.connect();
    await connector.do({ address: 'queue://keys', value: 1 });

    const { messages, events } = await clients.listen('queue://keys', {
      onFailure: 'requeue',
      run: ({ deliveryCount }) => {
        if (deliveryCount < 2) {
          throw new Error('It fails');
        }
      },
    });

    await until(() => events.includes('message.completed'));
    expect(messages.map(({ deliveryCount }) => deliveryCount)).toEqual([0, 1, 2]);
  });

  it('that stops gives back the messages it holds, each once, and not as failed', async () => {
    // ActiveMQ keeps what comes back for the same listener until its link closes.
    const [stopped, next] = await stopWhileMessagesWait(clients, 'queue://gloves', { atOnce: false });

    expect(stopped.messages.map(({ value }) => value)).toEqual([1]);
    expect(stopped.events).toContain('message.completed');
    expect(next.messages.map(({ value }) => value).sort()).toEqual([2, 3, 4, 5]);
    expect(next.messages.map(({ deliveryCount }) => deliveryCount)).toEqual([0, 0, 0, 0]);
  });
});
