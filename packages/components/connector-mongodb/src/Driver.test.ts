import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import { Binary, BSON, Decimal128, Long, ObjectId, UUID } from 'mongodb';
import type { Document } from 'mongodb';
import { MongodbConnectorError } from './Errors';
import { MongodbConnector } from './MongodbConnector';
import type { MongodbConnectorConfig, MongodbConnectorRequest } from './MongodbConnector';
import { MongodbQuery } from './MongodbQuery';

// The connector with the real driver, as Driver.ts makes its client, against
// a stand-in for MongoDB's server: a server of the test's own that speaks
// MongoDB's wire protocol, records each command the driver sends, and gives
// the reply the test scripts, as MongoDB would. So these tests show what the
// connector asks of MongoDB, and what it makes of the driver's own cursors,
// values and errors, without a database. MongodbConnector.test.ts stands in
// for the driver instead.

// The kinds of message of MongoDB's wire protocol.
const OP_REPLY = 1;
const OP_QUERY = 2004;
const OP_MSG = 2013;

// The commands of the handshake and the driver's monitoring, which the
// server answers itself.
const HELLO: ReadonlySet<string> = new Set(['hello', 'ismaster', 'isMaster']);

type Command = { name: string; body: Document };
// A reply to a command, or none ever.
type Answer = Document | 'hang';

class FakeMongo {
  // The commands of operations, in the order they came.
  readonly commands: Command[] = [];
  collections = ['tessere_orders', 'tessere_customers', 'tessere_kinds'];
  answer: (command: Command) => Answer = () => ({ ok: 1 });
  private readonly server: Server = createServer((socket) => {
    this.serve(socket);
  });
  private readonly sockets = new Set<Socket>();
  private nextRequest = 1;

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `mongodb://127.0.0.1:${String((this.server.address() as AddressInfo).port)}/shop`;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  // The bodies of the commands of one name.
  sent(name: string): Document[] {
    return this.commands.filter((command) => command.name === name).map(({ body }) => body);
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= pending.readInt32LE(0)) {
        const length = pending.readInt32LE(0);
        this.receive(socket, pending.subarray(0, length));
        pending = pending.subarray(length);
      }
    });
  }

  // One message: the header, then for OP_QUERY, the driver's first hello, a
  // collection's name and the command; for OP_MSG, its sections: the body,
  // and documents in sequences of their own.
  private receive(socket: Socket, message: Buffer): void {
    const request = message.readInt32LE(4);
    const opCode = message.readInt32LE(12);
    if (opCode === OP_QUERY) {
      const start = message.indexOf(0, 20) + 9;
      const body = document(message, start);
      this.send(socket, request, OP_REPLY, this.respond(body));
      return;
    }
    if (opCode !== OP_MSG) {
      throw new Error(`The driver sent a message of the kind ${String(opCode)}`);
    }
    const end = (message.readUInt32LE(16) & 1) === 1 ? message.length - 4 : message.length;
    const body: Document = {};
    for (let offset = 20; offset < end;) {
      const kind = message[offset];
      offset += 1;
      const size = message.readInt32LE(offset);
      if (kind === 0) {
        Object.assign(body, document(message, offset));
      } else {
        const name = message.indexOf(0, offset + 4);
        const documents: Document[] = [];
        for (let at = name + 1; at < offset + size; at += message.readInt32LE(at)) {
          documents.push(document(message, at));
        }
        body[message.toString('utf8', offset + 4, name)] = documents;
      }
      offset += size;
    }
    this.send(socket, request, OP_MSG, this.respond(body));
  }

  private respond(body: Document): Answer {
    const name = Object.keys(body)[0] ?? '';
    if (HELLO.has(name)) {
      return {
        helloOk: true,
        ismaster: true,
        isWritablePrimary: true,
        maxBsonObjectSize: 16 * 1024 * 1024,
        maxMessageSizeBytes: 48_000_000,
        maxWriteBatchSize: 100_000,
        localTime: new Date(),
        minWireVersion: 0,
        maxWireVersion: 25,
        ok: 1,
      };
    }
    if (name === 'endSessions' || name === 'killCursors') {
      return { ok: 1 };
    }
    this.commands.push({ name, body });
    if (name === 'listCollections') {
      const wanted = (body.filter as { name: { $in: string[] } }).name.$in;
      return cursor(
        this.collections
          .filter((collection) => wanted.includes(collection))
          .map((collection) => ({ name: collection, type: 'collection' })),
      );
    }
    return this.answer({ name, body });
  }

  private send(socket: Socket, request: number, opCode: number, answer: Answer): void {
    if (answer === 'hang') {
      return;
    }
    const bson = Buffer.from(BSON.serialize(answer));
    // OP_REPLY: its flags, a cursor, where it starts, and how many documents;
    // OP_MSG: its flags, and the body as a section of kind 0.
    const head = opCode === OP_REPLY ? Buffer.alloc(20) : Buffer.from([0, 0, 0, 0, 0]);
    if (opCode === OP_REPLY) {
      head.writeInt32LE(1, 16);
    }
    const header = Buffer.alloc(16);
    header.writeInt32LE(16 + head.length + bson.length, 0);
    header.writeInt32LE(this.nextRequest++, 4);
    header.writeInt32LE(request, 8);
    header.writeInt32LE(opCode, 12);
    socket.write(Buffer.concat([header, head, bson]));
  }
}

function document(message: Buffer, offset: number): Document {
  return BSON.deserialize(message.subarray(offset, offset + message.readInt32LE(offset)));
}

// A reply that holds all of a result's documents, as one batch.
function cursor(documents: Document[], ns = 'shop.tessere_orders'): Document {
  return { cursor: { id: Long.ZERO, ns, firstBatch: documents }, ok: 1 };
}

// A reply of MongoDB's to a command it refused.
function refused(code: number, codeName: string, errmsg: string): Document {
  return { ok: 0, code, codeName, errmsg };
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }

  named(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

// Matchers for a message, as the types of toMatchObject take them.
const containing = (text: string): string => expect.stringContaining(text) as unknown as string;

const ann = ObjectId.createFromHexString('6b02bd200000000000000001');

let fake: FakeMongo;
let uri: string;
const connectors: MongodbConnector[] = [];

beforeEach(async () => {
  fake = new FakeMongo();
  uri = await fake.start();
});

afterEach(async () => {
  await Promise.all(connectors.splice(0).map((connector) => connector.close()));
  await fake.stop();
});

function connectorOf(config: Partial<MongodbConnectorConfig> = {}, queries: MongodbQuery[] = []) {
  const events = new Events();
  const connector = new MongodbConnector(
    'shop',
    'The shop',
    { uri, database: 'shop', timeout: 2000, ...config },
    queries,
    events,
  );
  connectors.push(connector);
  return { connector, events };
}

async function failure(connector: MongodbConnector, request: MongodbConnectorRequest): Promise<MongodbConnectorError> {
  try {
    await connector.do(request);
  } catch (error) {
    if (error instanceof MongodbConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('The request did not fail');
}

describe('MongodbConnector with the driver', () => {
  it('checks the collections of its queries when the service starts, as the user may see them', async () => {
    const byId = new MongodbQuery('by-id', { collection: 'tessere_orders', operation: 'find', filter: { _id: ':id' } });
    const { connector, events } = connectorOf({ applicationName: 'orders' }, [byId]);
    await connector.checkQueries();
    expect(events.emitted.map(({ name }) => name)).toEqual(['queries.checked']);
    expect(fake.sent('listCollections')).toEqual([
      expect.objectContaining({
        listCollections: 1,
        filter: { name: { $in: ['tessere_orders'] } },
        nameOnly: true,
        authorizedCollections: true,
        $db: 'shop',
      }),
    ]);
    const typo = new MongodbQuery('typo', { collection: 'tessere_ordrs', operation: 'find' });
    await expect(connectorOf({}, [byId, typo]).connector.checkQueries()).rejects.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      query: 'typo',
    });
  });

  it('finds documents by an ObjectId a step gives, and gives them as JSON data', async () => {
    fake.answer = () =>
      cursor([
        { _id: 2, status: 'paid', total: Decimal128.fromString('30') },
        { _id: 1, status: 'open', total: Decimal128.fromString('12.50') },
      ]);
    const query = new MongodbQuery('orders-of', {
      collection: 'tessere_orders',
      operation: 'find',
      filter: { customer: { $oid: ':customer' } },
      projection: { status: 1, total: 1 },
      sort: { _id: -1 },
    });
    const { connector } = connectorOf({}, [query]);
    await expect(connector.do({ query, params: { customer: ann.toHexString() } })).resolves.toEqual({
      documents: [
        { _id: 2, status: 'paid', total: 30 },
        { _id: 1, status: 'open', total: 12.5 },
      ],
      document: { _id: 2, status: 'paid', total: 30 },
      count: 2,
      insertedIds: [],
      insertedId: null,
    });
    const [find] = fake.sent('find');
    expect(find).toMatchObject({
      find: 'tessere_orders',
      projection: { status: 1, total: 1 },
      sort: { _id: -1 },
      limit: 1001,
      maxTimeMS: 2000,
    });
    const { customer } = (find as { filter: { customer: ObjectId } }).filter;
    expect(customer).toBeInstanceOf(ObjectId);
    expect(customer.toHexString()).toBe(ann.toHexString());
  });

  it('can only send a value as a value: never as an operator, nor as a field in an expression', async () => {
    fake.answer = () => cursor([{ _id: 1, n: 0 }]);
    const { connector } = connectorOf();
    await expect(
      failure(connector, {
        collection: 'tessere_customers',
        operation: 'find',
        filter: { email: ':email' },
        params: { email: { $ne: null } },
      }),
    ).resolves.toMatchObject({ code: 'MONGODB_INVALID_VALUE' });
    expect(fake.sent('find')).toEqual([]);
    // In $expr, "$status" would be the field status, which matches every
    // order; the connector sends it in $literal, as text.
    await connector.do({
      collection: 'tessere_orders',
      operation: 'count',
      filter: { $expr: { $eq: ['$status', ':status'] } },
      params: { status: '$status' },
    });
    expect(fake.sent('aggregate')[0]?.pipeline).toEqual([
      { $match: { $expr: { $eq: ['$status', { $literal: '$status' }] } } },
      { $group: { _id: 1, n: { $sum: 1 } } },
    ]);
  });

  it('runs a pipeline, with a parameter in a $lookup, and a stage at its end for maxDocuments', async () => {
    fake.answer = () =>
      cursor([
        { _id: 1, buyer: 'Ann' },
        { _id: 3, buyer: '$name' },
      ]);
    const { connector } = connectorOf();
    const result = await connector.do({
      collection: 'tessere_orders',
      operation: 'aggregate',
      pipeline: [
        { $match: { status: ':status' } },
        { $lookup: { from: 'tessere_customers', localField: 'customer', foreignField: '_id', as: 'buyer' } },
        { $set: { buyer: { $ifNull: [{ $first: '$buyer.name' }, ':nobody'] } } },
        { $project: { buyer: 1 } },
      ],
      params: { status: 'open', nobody: '$name' },
    });
    expect(result.documents).toEqual([
      { _id: 1, buyer: 'Ann' },
      { _id: 3, buyer: '$name' },
    ]);
    expect(fake.sent('aggregate')[0]).toMatchObject({
      aggregate: 'tessere_orders',
      pipeline: [
        { $match: { status: 'open' } },
        { $lookup: { from: 'tessere_customers', localField: 'customer', foreignField: '_id', as: 'buyer' } },
        { $set: { buyer: { $ifNull: [{ $first: '$buyer.name' }, { $literal: '$name' }] } } },
        { $project: { buyer: 1 } },
        { $limit: 1001 },
      ],
      maxTimeMS: 2000,
    });
  });

  it('gives at most maxDocuments, asking MongoDB for one more', async () => {
    fake.answer = () => cursor([{ _id: 1 }, { _id: 2 }, { _id: 3 }]);
    const { connector } = connectorOf({ maxDocuments: 2 });
    await expect(failure(connector, { collection: 'tessere_orders', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_TOO_MANY_DOCUMENTS',
    });
    await expect(
      failure(connector, { collection: 'tessere_orders', operation: 'aggregate', pipeline: [] }),
    ).resolves.toMatchObject({ code: 'MONGODB_TOO_MANY_DOCUMENTS' });
    expect(fake.sent('find')[0]).toMatchObject({ limit: 3 });
    expect(fake.sent('aggregate')[0]).toMatchObject({ pipeline: [{ $limit: 3 }] });
  });

  it('inserts, with the types the query names, and gives the ids the driver made', async () => {
    fake.answer = () => ({ n: 1, ok: 1 });
    const { connector } = connectorOf();
    const one = await connector.do({
      collection: 'tessere_orders',
      operation: 'insertOne',
      document: { total: { $numberDecimal: ':total' }, at: { $date: ':at' }, status: 'open' },
      params: { total: '19.99', at: '2026-11-23T10:00:00Z' },
    });
    const [sent] = (fake.sent('insert')[0]?.documents ?? []) as Document[];
    expect(sent?._id).toBeInstanceOf(ObjectId);
    expect(one).toMatchObject({ count: 1, insertedId: (sent?._id as ObjectId).toHexString() });
    expect(sent?.total).toBeInstanceOf(Decimal128);
    expect(String(sent?.total)).toBe('19.99');
    expect((sent?.at as Date).toISOString()).toBe('2026-11-23T10:00:00.000Z');
    fake.answer = () => ({ n: 2, ok: 1 });
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'insertMany',
        documents: ':orders',
        params: { orders: [{ _id: 10 }, { _id: 11 }] },
      }),
    ).resolves.toMatchObject({ count: 2, insertedIds: [10, 11] });
    expect(fake.sent('insert')[1]).toMatchObject({
      insert: 'tessere_orders',
      documents: [{ _id: 10 }, { _id: 11 }],
      ordered: true,
    });
  });

  it('says that a unique index refused a document, without its values, of one or of several', async () => {
    const duplicate = (index: number) => ({
      index,
      code: 11000,
      errmsg:
        'E11000 duplicate key error collection: shop.tessere_customers index: customers_email dup key: { email: "bob@example.com" }',
      keyPattern: { email: 1 },
      keyValue: { email: 'bob@example.com' },
    });
    fake.answer = () => ({ n: 0, writeErrors: [duplicate(0)], ok: 1 });
    const { connector, events } = connectorOf();
    const error = await failure(connector, {
      collection: 'tessere_customers',
      operation: 'insertOne',
      document: { name: 'Bob again', email: ':email' },
      params: { email: 'bob@example.com' },
    });
    expect(error).toMatchObject({
      code: 'MONGODB_CONSTRAINT',
      serverCode: 11000,
      index: 'customers_email',
      keys: ['email'],
      message: containing("a document with the same email exists, which the unique index 'customers_email' refuses"),
    });
    fake.answer = () => ({ n: 1, writeErrors: [duplicate(1)], ok: 1 });
    const many = await failure(connector, {
      collection: 'tessere_customers',
      operation: 'insertMany',
      documents: [
        { name: 'Cy', email: 'cy@example.com' },
        { name: 'Bob again', email: 'bob@example.com' },
      ],
    });
    expect(many).toMatchObject({ code: 'MONGODB_CONSTRAINT', index: 'customers_email', keys: ['email'] });
    expect(many.message).toContain('after 1 documents were inserted');
    expect(JSON.stringify([error.message, many.message, events.emitted])).not.toContain('bob@example.com');
  });

  it("says that a document doesn't match the collection's validation, without its details", async () => {
    fake.answer = () => ({
      n: 0,
      writeErrors: [
        { index: 0, code: 121, errmsg: 'Document failed validation', errInfo: { details: { missing: ['email'] } } },
      ],
      ok: 1,
    });
    const { connector } = connectorOf();
    const error = await failure(connector, {
      collection: 'tessere_customers',
      operation: 'insertOne',
      document: { name: 'No email' },
    });
    expect(error).toMatchObject({ code: 'MONGODB_CONSTRAINT', serverCode: 121 });
    expect(error.message).toContain("a document doesn't match the collection's validation rules");
  });

  it('updates, upserts, finds and modifies, and deletes', async () => {
    const { connector } = connectorOf();
    fake.answer = () => ({ n: 2, nModified: 2, ok: 1 });
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'updateMany',
        filter: { status: 'open' },
        update: { $set: { status: ':s' } },
        params: { s: 'paid' },
      }),
    ).resolves.toMatchObject({ count: 2 });
    fake.answer = () => ({ n: 1, nModified: 0, upserted: [{ index: 0, _id: 99 }], ok: 1 });
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'updateOne',
        filter: { _id: 99 },
        update: { $set: { status: 'open' } },
        upsert: true,
      }),
    ).resolves.toMatchObject({ count: 1, insertedId: 99 });
    expect(fake.sent('update').map(({ updates }) => (updates as Document[])[0])).toEqual([
      { q: { status: 'open' }, u: { $set: { status: 'paid' } }, upsert: false, multi: true },
      { q: { _id: 99 }, u: { $set: { status: 'open' } }, upsert: true },
    ]);
    fake.answer = () => ({ value: { _id: 99, n: 2 }, lastErrorObject: { n: 1, updatedExisting: true }, ok: 1 });
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'findOneAndUpdate',
        filter: { _id: 99 },
        update: [{ $set: { n: { $add: [{ $ifNull: ['$n', 0] }, ':by'] } } }],
        projection: { n: 1 },
        params: { by: 2 },
      }),
    ).resolves.toMatchObject({ document: { _id: 99, n: 2 }, count: 1 });
    expect(fake.sent('findAndModify')[0]).toMatchObject({
      findAndModify: 'tessere_orders',
      query: { _id: 99 },
      update: [{ $set: { n: { $add: [{ $ifNull: ['$n', 0] }, { $literal: 2 }] } } }],
      fields: { n: 1 },
      new: true,
      upsert: false,
    });
    fake.answer = () => ({ value: null, lastErrorObject: { n: 0 }, ok: 1 });
    await expect(
      connector.do({ collection: 'tessere_orders', operation: 'findOneAndDelete', filter: { _id: 404 } }),
    ).resolves.toMatchObject({ document: null, count: 0 });
    expect(fake.sent('findAndModify')[1]).toMatchObject({ query: { _id: 404 }, remove: true });
    fake.answer = () => ({ n: 3, ok: 1 });
    await expect(
      connector.do({ collection: 'tessere_orders', operation: 'deleteMany', filter: { status: 'paid' } }),
    ).resolves.toMatchObject({ count: 3 });
    expect(fake.sent('delete')[0]).toMatchObject({ deletes: [{ q: { status: 'paid' }, limit: 0 }] });
  });

  it('gives each type as JSON data, as the driver reads it, and fails for a number that is not exact', async () => {
    fake.answer = () =>
      cursor([
        {
          _id: 1,
          long: Long.fromString('9007199254740991'),
          decimal: Decimal128.fromString('0.10'),
          at: new Date('2026-11-23T10:00:00.123Z'),
          key: new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
          bytes: new Binary(Buffer.from('hi')),
          nested: { list: [1, 'a', null] },
        },
      ]);
    const { connector } = connectorOf();
    await expect(connector.do({ collection: 'tessere_kinds', operation: 'find' })).resolves.toMatchObject({
      document: {
        _id: 1,
        long: 9007199254740991,
        decimal: 0.1,
        at: '2026-11-23T10:00:00.123Z',
        key: '0f8fad5b-d9cb-469f-a165-70867728950e',
        bytes: 'aGk=',
        nested: { list: [1, 'a', null] },
      },
    });
    fake.answer = () => cursor([{ _id: 2, long: Long.fromString('9007199254740993') }]);
    await expect(failure(connector, { collection: 'tessere_kinds', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_UNSAFE_NUMBER',
      field: 'long',
    });
  });

  it('refuses a write on a readOnly connector, and a collection that does not exist, sending neither', async () => {
    const { connector } = connectorOf({ readOnly: true });
    await expect(
      failure(connector, { collection: 'tessere_orders', operation: 'deleteMany', filter: {} }),
    ).resolves.toMatchObject({ code: 'MONGODB_READ_ONLY' });
    await expect(failure(connector, { collection: 'tessere_nothing', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      message: containing("the collection 'tessere_nothing' doesn't exist in the database 'shop'"),
    });
    expect(fake.commands.map(({ name }) => name)).toEqual(['listCollections']);
  });

  it('gives MongoDB its errors of a query', async () => {
    fake.answer = () => refused(2, 'BadValue', 'unknown operator: $eqq');
    const { connector } = connectorOf();
    await expect(
      failure(connector, { collection: 'tessere_orders', operation: 'find', filter: { total: { $eqq: 1 } } }),
    ).resolves.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      serverCode: 2,
      codeName: 'BadValue',
      message: containing('unknown operator: $eqq'),
    });
  });

  it('stops a read that takes longer than timeout, and ends a write that does', async () => {
    fake.answer = () => 'hang';
    const { connector } = connectorOf({ timeout: 300, retryCount: 2 });
    await expect(failure(connector, { collection: 'tessere_orders', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_TIMEOUT',
      message: containing('it took longer than 300 milliseconds'),
    });
    const write = await failure(connector, {
      collection: 'tessere_orders',
      operation: 'updateOne',
      filter: {},
      update: { $set: { a: 1 } },
    });
    expect(write).toMatchObject({ code: 'MONGODB_TIMEOUT' });
    expect(write.message).toContain('whether MongoDB made its change is not known');
    expect(fake.sent('find')).toHaveLength(1);
    expect(fake.sent('update')).toHaveLength(1);
  });

  it("says that a server can't be reached, and tries again, since nothing was sent", async () => {
    await fake.stop();
    const { connector, events } = connectorOf({ timeout: 300, retryCount: 1 });
    await expect(
      failure(connector, { collection: 'tessere_orders', operation: 'deleteOne', filter: {} }),
    ).resolves.toMatchObject({ code: 'MONGODB_CONNECTION' });
    expect(events.named('call.retried')).toHaveLength(1);
  });
});
