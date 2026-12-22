import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IEventEmitter, LogInput, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import { Decimal128, ObjectId } from 'mongodb';

// The connector's behavior around the driver, with a stand-in for its client
// that behaves as the driver does: a database whose collections run each
// operation, cursors that give documents and honor an abort signal, and
// errors shaped as the driver's. What each operation gives is the test's
// `server`. Driver.test.ts runs the connector with the real driver, against a
// stand-in for MongoDB's server.

type Call = { method: string; collection: string; args: unknown[] };
// What an operation gives: a value, documents for a cursor, an error, or
// nothing ever.
type Reply = { value: unknown } | { documents: unknown[] } | { error: unknown } | { never: true };

type Server = {
  calls: Call[];
  // The collections the database has.
  collections: string[];
  reply: (call: Call) => Reply;
  listError: unknown;
  // Whether listing the collections never ends.
  listNever: boolean;
  // Whether the driver knows a server of the deployment, as it does once it
  // has reached one.
  known: boolean;
};

let server: Server;

function newServer(): Server {
  return {
    calls: [],
    collections: ['orders', 'customers'],
    reply: () => ({ documents: [] }),
    listError: undefined,
    listNever: false,
    known: true,
  };
}

// What waits for an operation that never ends, unless its signal is aborted.
function waiting(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => {
      reject(signal.reason as Error);
    });
  });
}

class FakeCursor {
  closed = false;
  constructor(
    private readonly reply: Reply,
    private readonly signal: AbortSignal | undefined,
  ) {}

  async *[Symbol.asyncIterator](): AsyncGenerator {
    if ('never' in this.reply) {
      await waiting(this.signal);
    }
    if ('error' in this.reply) {
      throw this.reply.error;
    }
    for (const document of 'documents' in this.reply ? this.reply.documents : []) {
      await Promise.resolve();
      yield document;
    }
  }

  async toArray(): Promise<unknown[]> {
    const all: unknown[] = [];
    for await (const document of this) {
      all.push(document);
    }
    return all;
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

const cursors: FakeCursor[] = [];

function optionsOf(args: unknown[]): { signal?: AbortSignal } {
  return args.at(-1) ?? {};
}

class FakeCollection {
  constructor(private readonly name: string) {}

  private record(method: string, args: unknown[]): Call {
    const call = { method, collection: this.name, args };
    server.calls.push(call);
    return call;
  }

  private cursor(method: string, args: unknown[]): FakeCursor {
    const cursor = new FakeCursor(server.reply(this.record(method, args)), optionsOf(args).signal);
    cursors.push(cursor);
    return cursor;
  }

  private async answer(method: string, args: unknown[]): Promise<unknown> {
    const reply = server.reply(this.record(method, args));
    await Promise.resolve();
    if ('never' in reply) {
      return waiting(optionsOf(args).signal);
    }
    if ('error' in reply) {
      throw reply.error;
    }
    return 'value' in reply ? reply.value : undefined;
  }

  find(...args: unknown[]): FakeCursor {
    return this.cursor('find', args);
  }

  aggregate(...args: unknown[]): FakeCursor {
    return this.cursor('aggregate', args);
  }

  countDocuments(...args: unknown[]): Promise<unknown> {
    return this.answer('countDocuments', args);
  }

  // As the driver does, an inserted document is given an _id.
  insertOne(document: Record<string, unknown>, ...rest: unknown[]): Promise<unknown> {
    document._id ??= new ObjectId();
    return this.answer('insertOne', [document, ...rest]);
  }

  insertMany(...args: unknown[]): Promise<unknown> {
    return this.answer('insertMany', args);
  }

  updateOne(...args: unknown[]): Promise<unknown> {
    return this.answer('updateOne', args);
  }

  updateMany(...args: unknown[]): Promise<unknown> {
    return this.answer('updateMany', args);
  }

  replaceOne(...args: unknown[]): Promise<unknown> {
    return this.answer('replaceOne', args);
  }

  deleteOne(...args: unknown[]): Promise<unknown> {
    return this.answer('deleteOne', args);
  }

  deleteMany(...args: unknown[]): Promise<unknown> {
    return this.answer('deleteMany', args);
  }

  findOneAndUpdate(...args: unknown[]): Promise<unknown> {
    return this.answer('findOneAndUpdate', args);
  }

  findOneAndReplace(...args: unknown[]): Promise<unknown> {
    return this.answer('findOneAndReplace', args);
  }

  findOneAndDelete(...args: unknown[]): Promise<unknown> {
    return this.answer('findOneAndDelete', args);
  }
}

class FakeDb {
  constructor(readonly name: string) {}

  collection(name: string): FakeCollection {
    return new FakeCollection(name);
  }

  listCollections(filter: { name: { $in: string[] } }, options: { signal?: AbortSignal }): FakeCursor {
    server.calls.push({ method: 'listCollections', collection: '', args: [filter, options] });
    const reply: Reply = server.listNever
      ? { never: true }
      : server.listError !== undefined
        ? { error: server.listError }
        : {
            documents: server.collections
              .filter((name) => filter.name.$in.includes(name))
              .map((name) => ({ name, type: 'collection' })),
          };
    return new FakeCursor(reply, options.signal);
  }
}

class FakeClient {
  closed = 0;
  database: string | undefined;
  // The connector's listener of the driver's changes of the deployment.
  topology: ((event: { newDescription: { hasKnownServers: boolean } }) => void) | undefined;
  constructor(
    readonly uri: string,
    readonly options: Record<string, unknown>,
  ) {
    clients.push(this);
  }

  db(name: string): FakeDb {
    this.database = name;
    return new FakeDb(name);
  }

  // As the driver does once it has reached the deployment, or failed to.
  on(event: string, listener: (event: { newDescription: { hasKnownServers: boolean } }) => void): this {
    if (event === 'topologyDescriptionChanged') {
      this.topology = listener;
      listener({ newDescription: { hasKnownServers: server.known } });
    }
    return this;
  }

  // The driver knows a server, or no longer does.
  knows(known: boolean): void {
    this.topology?.({ newDescription: { hasKnownServers: known } });
  }

  close(): Promise<void> {
    this.closed += 1;
    return Promise.resolve();
  }
}

const clients: FakeClient[] = [];
let createError: unknown;

jest.unstable_mockModule('./Driver', () => ({
  createClient: (uri: string, options: Record<string, unknown>) => {
    if (createError !== undefined) {
      throw createError as Error;
    }
    return new FakeClient(uri, options);
  },
}));

const { MongodbConnector, redacted } = await import('./MongodbConnector');
const { MongodbQuery } = await import('./MongodbQuery');
const { MongodbConnectorConfigError, MongodbConnectorError, MongodbQueryError } = await import('./Errors');
type Connector = InstanceType<typeof MongodbConnector>;
type ConnectorConfig = ConstructorParameters<typeof MongodbConnector>[2];
type Query = InstanceType<typeof MongodbQuery>;

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }

  named(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

const where = { uri: 'mongodb://db:27017/shop', database: 'shop' };

function connectorOf(config: Partial<ConnectorConfig> = {}, queries: Query[] = []) {
  const events = new Events();
  const connector = new MongodbConnector('shop', 'The shop', { ...where, ...config }, queries, events);
  const client = clients.at(-1);
  if (client === undefined) {
    throw new Error('No client was created');
  }
  return { connector, events, client };
}

async function failure(connector: Connector, request: unknown): Promise<InstanceType<typeof MongodbConnectorError>> {
  try {
    await connector.do(request as Parameters<Connector['do']>[0]);
  } catch (error) {
    if (error instanceof MongodbConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('The request did not fail');
}

function configError(build: () => unknown): InstanceType<typeof MongodbConnectorConfigError> {
  try {
    build();
  } catch (error) {
    if (error instanceof MongodbConnectorConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error('The connector was built');
}

// An error as the driver gives one that MongoDB raised.
function serverError(code: number, codeName: string, message: string, fields: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { name: 'MongoServerError', code, codeName, ...fields });
}

function driverError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

// The operations of the server but the checks of collections.
function operations(): Call[] {
  return server.calls.filter(({ method }) => method !== 'listCollections');
}

function lists(): Call[] {
  return server.calls.filter(({ method }) => method === 'listCollections');
}

// Matchers for a message, as the types of toMatchObject take them.
const containing = (text: string): string => expect.stringContaining(text) as unknown as string;

const orderId = '6b02bd200000000000000001';

const byId = () =>
  new MongodbQuery('order-by-id', {
    description: 'One order',
    collection: 'orders',
    operation: 'find',
    filter: { _id: { $oid: ':id' } },
    projection: { status: 1, total: 1 },
  });

beforeEach(() => {
  server = newServer();
  createError = undefined;
});

describe('MongodbConnector.do', () => {
  it('runs one of its queries, and gives its documents as JSON data, their count and the first', async () => {
    const query = byId();
    server.reply = () => ({
      documents: [
        { _id: ObjectId.createFromHexString(orderId), status: 'open', total: Decimal128.fromString('12.50') },
      ],
    });
    const { connector, events } = connectorOf({}, [query]);
    await expect(connector.do({ query, params: { id: orderId } })).resolves.toEqual({
      documents: [{ _id: orderId, status: 'open', total: 12.5 }],
      document: { _id: orderId, status: 'open', total: 12.5 },
      count: 1,
      insertedIds: [],
      insertedId: null,
    });
    const [call] = operations();
    expect(call?.method).toBe('find');
    const [filter, options] = call?.args as [{ _id: ObjectId }, Record<string, unknown>];
    expect(filter._id).toBeInstanceOf(ObjectId);
    expect(filter._id.toHexString()).toBe(orderId);
    expect(options).toMatchObject({ projection: { status: 1, total: 1 }, limit: 1001, maxTimeMS: 30000 });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(events.named('call.completed')).toEqual([
      { query: 'order-by-id', collection: 'orders', operation: 'find', count: 1, duration: expect.any(Number) },
    ]);
  });

  it('gives null for a lookup that finds nothing, and closes the cursor', async () => {
    const query = byId();
    const { connector } = connectorOf({}, [query]);
    await expect(connector.do({ query, params: { id: orderId } })).resolves.toMatchObject({ document: null, count: 0 });
    expect(cursors.at(-1)?.closed).toBe(true);
  });

  it("runs an operation of the step's own, read once, and checks its collection the first time", async () => {
    const { connector, events } = connectorOf();
    const request = {
      collection: 'orders',
      operation: 'find',
      filter: { status: ':status' },
      sort: { _id: -1 },
      skip: ':skip',
      limit: 20,
      params: { status: 'open', skip: 40 },
    };
    await connector.do(request);
    await connector.do(request);
    expect(lists()).toHaveLength(1);
    expect(lists()[0]?.args[0]).toEqual({ name: { $in: ['orders'] } });
    expect(lists()[0]?.args[1]).toMatchObject({ nameOnly: true, authorizedCollections: true });
    expect(operations()[0]?.args).toEqual([
      { status: 'open' },
      { sort: { _id: -1 }, skip: 40, limit: 20, maxTimeMS: 30000, signal: expect.any(AbortSignal) },
    ]);
    expect(events.named('call.completed')[0]).toEqual({
      collection: 'orders',
      operation: 'find',
      count: 0,
      duration: expect.any(Number),
    });
  });

  it("refuses an operation on a collection that doesn't exist, and sends nothing", async () => {
    const { connector, events } = connectorOf();
    const error = await failure(connector, { collection: 'ordrs', operation: 'insertOne', document: { a: 1 } });
    expect(error).toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      message: "The step's insertOne on 'ordrs' failed: the collection 'ordrs' doesn't exist in the database 'shop'",
      query: undefined,
    });
    expect(operations()).toEqual([]);
    expect(events.named('call.failed')[0]).toMatchObject({ collection: 'ordrs', code: 'MONGODB_INVALID_QUERY' });
  });

  it('checks no collection without verify', async () => {
    const { connector } = connectorOf({ verify: false });
    await connector.do({ collection: 'anything', operation: 'count' });
    expect(lists()).toEqual([]);
  });

  it('gives at most maxDocuments: a find without a limit, or with more, asks for one past it', async () => {
    const { connector } = connectorOf({ maxDocuments: 2 });
    await connector.do({ collection: 'orders', operation: 'find', limit: 0 });
    await connector.do({ collection: 'orders', operation: 'find', limit: 50 });
    await connector.do({ collection: 'orders', operation: 'find', limit: 1 });
    expect(operations().map(({ args }) => (args[1] as { limit: number }).limit)).toEqual([3, 3, 1]);
    server.reply = () => ({ documents: [{ a: 1 }, { a: 2 }, { a: 3 }] });
    const error = await failure(connector, { collection: 'orders', operation: 'find' });
    expect(error).toMatchObject({
      code: 'MONGODB_TOO_MANY_DOCUMENTS',
      message: "The step's find on 'orders' failed: it found more than maxDocuments, 2 documents",
    });
    expect(cursors.at(-1)?.closed).toBe(true);
  });

  it('runs a pipeline with a stage at its end that keeps one document past maxDocuments', async () => {
    const { connector } = connectorOf({ maxDocuments: 10 });
    server.reply = () => ({ documents: [{ _id: 'open', n: 2 }] });
    await expect(
      connector.do({
        collection: 'orders',
        operation: 'aggregate',
        pipeline: [{ $match: { customer: ':c' } }, { $group: { _id: '$status', n: { $sum: 1 } } }],
        params: { c: 1 },
      }),
    ).resolves.toMatchObject({ documents: [{ _id: 'open', n: 2 }], count: 1 });
    expect(operations()[0]?.args).toEqual([
      [{ $match: { customer: 1 } }, { $group: { _id: '$status', n: { $sum: 1 } } }, { $limit: 11 }],
      { maxTimeMS: 30000, signal: expect.any(AbortSignal) },
    ]);
  });

  it('counts documents', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ value: 7 });
    await expect(
      connector.do({ collection: 'orders', operation: 'count', filter: { status: 'open' } }),
    ).resolves.toEqual({ documents: [], document: null, count: 7, insertedIds: [], insertedId: null });
    expect(operations()[0]).toMatchObject({
      method: 'countDocuments',
      args: [{ status: 'open' }, { maxTimeMS: 30000 }],
    });
  });

  it("inserts a copy of a document, so that the driver's _id doesn't change the workflow's", async () => {
    const { connector } = connectorOf();
    const id = new ObjectId();
    server.reply = () => ({ value: { acknowledged: true, insertedId: id } });
    const order = { customer: 2, total: 19.99 };
    await expect(
      connector.do({ collection: 'orders', operation: 'insertOne', document: ':order', params: { order } }),
    ).resolves.toMatchObject({ count: 1, insertedIds: [id.toHexString()], insertedId: id.toHexString() });
    expect(order).toEqual({ customer: 2, total: 19.99 });
    expect(operations()[0]?.args[1]).toEqual({ maxTimeMS: 30000 });
  });

  it('inserts several documents in order, and gives their ids in that order; none for an empty list', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ value: { insertedCount: 2, insertedIds: { 1: 'b', 0: 'a' } } });
    await expect(
      connector.do({
        collection: 'orders',
        operation: 'insertMany',
        documents: ':orders',
        params: { orders: [{}, {}] },
      }),
    ).resolves.toMatchObject({ count: 2, insertedIds: ['a', 'b'], insertedId: 'a' });
    expect(operations()[0]?.args[1]).toEqual({ ordered: true, maxTimeMS: 30000 });
    await expect(
      connector.do({ collection: 'orders', operation: 'insertMany', documents: ':orders', params: { orders: [] } }),
    ).resolves.toMatchObject({ count: 0, insertedIds: [] });
    expect(operations()).toHaveLength(1);
  });

  it('gives what an update or a replacement matched, and the id of a document it inserted by upsert', async () => {
    const { connector } = connectorOf();
    server.reply = ({ method }) => ({
      value:
        method === 'updateMany'
          ? { matchedCount: 3, modifiedCount: 2, upsertedCount: 0, upsertedId: null }
          : { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: 'new' },
    });
    await expect(
      connector.do({
        collection: 'orders',
        operation: 'updateMany',
        filter: { status: 'open' },
        update: { $set: { status: ':s' } },
        params: { s: 'paid' },
      }),
    ).resolves.toMatchObject({ count: 3, insertedIds: [] });
    await expect(
      connector.do({
        collection: 'orders',
        operation: 'updateOne',
        filter: { _id: 'new' },
        update: { $set: { a: 1 } },
        upsert: true,
      }),
    ).resolves.toMatchObject({ count: 1, insertedId: 'new' });
    await connector.do({ collection: 'orders', operation: 'replaceOne', filter: { _id: 1 }, replacement: { a: 1 } });
    expect(operations().map(({ method, args }) => [method, args[2]])).toEqual([
      ['updateMany', { upsert: false, maxTimeMS: 30000 }],
      ['updateOne', { upsert: true, maxTimeMS: 30000 }],
      ['replaceOne', { upsert: false, maxTimeMS: 30000 }],
    ]);
  });

  it('gives what a delete deleted', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ value: { deletedCount: 4 } });
    await expect(connector.do({ collection: 'orders', operation: 'deleteMany', filter: {} })).resolves.toMatchObject({
      count: 4,
    });
    await connector.do({ collection: 'orders', operation: 'deleteOne', filter: { _id: 1 } });
    expect(operations().map(({ method }) => method)).toEqual(['deleteMany', 'deleteOne']);
  });

  it('gives the document a findOneAnd operation found, after an update or a replacement', async () => {
    const { connector } = connectorOf();
    server.reply = ({ method }) => ({
      value:
        method === 'findOneAndDelete'
          ? { value: null, lastErrorObject: { n: 0 }, ok: 1 }
          : {
              value: { _id: 1, n: 2 },
              lastErrorObject: { n: 1, upserted: method === 'findOneAndReplace' ? 1 : undefined },
              ok: 1,
            },
    });
    await expect(
      connector.do({
        collection: 'counters',
        operation: 'findOneAndUpdate',
        filter: { _id: 1 },
        update: { $inc: { n: 1 } },
        projection: { n: 1 },
        sort: { _id: 1 },
        upsert: true,
      }),
    ).rejects.toMatchObject({ code: 'MONGODB_INVALID_QUERY' });
    server.collections.push('counters');
    await expect(
      connector.do({
        collection: 'counters',
        operation: 'findOneAndUpdate',
        filter: { _id: 1 },
        update: { $inc: { n: 1 } },
        projection: { n: 1 },
        sort: { _id: 1 },
        upsert: true,
      }),
    ).resolves.toEqual({
      documents: [{ _id: 1, n: 2 }],
      document: { _id: 1, n: 2 },
      count: 1,
      insertedIds: [],
      insertedId: null,
    });
    await expect(
      connector.do({
        collection: 'counters',
        operation: 'findOneAndReplace',
        filter: { _id: 1 },
        replacement: { n: 0 },
      }),
    ).resolves.toMatchObject({ count: 1, insertedIds: [1] });
    await expect(
      connector.do({ collection: 'counters', operation: 'findOneAndDelete', filter: { _id: 2 } }),
    ).resolves.toMatchObject({ document: null, count: 0 });
    expect(operations().map(({ method, args }) => [method, args.at(-1)])).toEqual([
      [
        'findOneAndUpdate',
        {
          projection: { n: 1 },
          sort: { _id: 1 },
          includeResultMetadata: true,
          maxTimeMS: 30000,
          upsert: true,
          returnDocument: 'after',
        },
      ],
      ['findOneAndReplace', { includeResultMetadata: true, maxTimeMS: 30000, upsert: false, returnDocument: 'after' }],
      ['findOneAndDelete', { includeResultMetadata: true, maxTimeMS: 30000 }],
    ]);
  });

  it('counts a found document when the server gives no count', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ value: { value: { _id: 1 }, ok: 1 } });
    await expect(
      connector.do({ collection: 'orders', operation: 'findOneAndDelete', filter: {} }),
    ).resolves.toMatchObject({ count: 1 });
  });

  it("fails for a number that can't be given exactly, naming its field", async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ documents: [{ total: Decimal128.fromString('12345678901234567.89') }] });
    const error = await failure(connector, { collection: 'orders', operation: 'find' });
    expect(error).toMatchObject({ code: 'MONGODB_UNSAFE_NUMBER', field: 'total' });
    expect(error.message).toContain("the field 'total' holds a decimal");
    expect(error.message).not.toContain('MongoDB made the change');
  });

  it("says that a write was made when what it gives can't be given exactly", async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ value: { value: { n: 2n ** 60n }, lastErrorObject: { n: 1 }, ok: 1 } });
    const error = await failure(connector, {
      collection: 'orders',
      operation: 'findOneAndUpdate',
      filter: {},
      update: { $inc: { n: 1 } },
    });
    expect(error).toMatchObject({ code: 'MONGODB_UNSAFE_NUMBER', field: 'n' });
    expect(error.message).toContain('; MongoDB made the change all the same');
  });
});

describe('MongodbConnector.do with a request that is not valid', () => {
  const query = byId();

  it('refuses a request that is not an object, or takes what the connector does not', async () => {
    const { connector, events } = connectorOf({}, [query]);
    await expect(failure(connector, undefined)).resolves.toMatchObject({
      code: 'MONGODB_INVALID_REQUEST',
      message: containing("The request to 'shop' is not valid: it must give a query"),
    });
    await expect(failure(connector, { query, params: { id: orderId }, method: 'GET' })).resolves.toMatchObject({
      message: containing("it takes no 'method'"),
    });
    expect(events.named('call.failed')[0]).toEqual({
      code: 'MONGODB_INVALID_REQUEST',
      error: containing('it must give a query'),
      duration: expect.any(Number),
    });
  });

  it('takes a query of its own, or an operation, and only one of them', async () => {
    const { connector } = connectorOf({}, [query]);
    await expect(failure(connector, { params: {} })).resolves.toMatchObject({
      message: containing('it must give a query, or an operation and its collection'),
    });
    await expect(failure(connector, { query, filter: {}, params: { id: orderId } })).resolves.toMatchObject({
      message: containing('it gives a query and filter'),
    });
    await expect(failure(connector, { query: byId(), params: { id: orderId } })).resolves.toMatchObject({
      message: containing("its query is not one of the queries of 'shop'"),
    });
  });

  it('needs exactly the parameters the documents use, each with a value', async () => {
    const { connector } = connectorOf({}, [query]);
    await expect(failure(connector, { query, params: [] })).resolves.toMatchObject({
      message: containing('its params must be an object'),
    });
    await expect(failure(connector, { query })).resolves.toMatchObject({
      message: containing("its documents use :id, which params doesn't give"),
    });
    await expect(failure(connector, { query, params: { id: orderId, ID: 1 } })).resolves.toMatchObject({
      message: containing("params gives ID, which its documents don't use; they use :id"),
    });
    const { connector: plain } = connectorOf();
    await expect(failure(plain, { collection: 'orders', operation: 'count', params: { a: 1 } })).resolves.toMatchObject(
      {
        message: containing("params gives a, which its documents don't use"),
      },
    );
    await expect(failure(connector, { query, params: { id: undefined } })).resolves.toMatchObject({
      message: containing('params gives no value for id: give null for none'),
    });
    expect(operations()).toEqual([]);
  });

  it('refuses an operation of a step that MongoDB would not take, or that has a parameter where a name must be', async () => {
    const { connector } = connectorOf();
    await expect(
      failure(connector, { collection: 'orders', operation: 'find', filter: ':f', params: { f: {} } }),
    ).resolves.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      message: containing("The step's find on 'orders' failed: a parameter can't be a whole filter"),
    });
    await expect(failure(connector, { operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      message: containing('The operation failed: collection must be the name of a collection'),
    });
  });

  it('refuses a value that holds an operator, or is not of the type the query names', async () => {
    const { connector } = connectorOf({}, [query]);
    await expect(failure(connector, { query, params: { id: { $ne: null } } })).resolves.toMatchObject({
      code: 'MONGODB_INVALID_VALUE',
      message: containing("The query 'order-by-id' failed: params.id holds the key '$ne'"),
      query: 'order-by-id',
    });
    await expect(failure(connector, { query, params: { id: 'abc' } })).resolves.toMatchObject({
      code: 'MONGODB_INVALID_VALUE',
      message: containing('params.id must be an ObjectId'),
    });
    expect(operations()).toEqual([]);
  });

  it('refuses a write on a readOnly connector, before anything is sent', async () => {
    const { connector } = connectorOf({ readOnly: true }, [query]);
    await expect(
      failure(connector, { collection: 'orders', operation: 'deleteMany', filter: {} }),
    ).resolves.toMatchObject({
      code: 'MONGODB_READ_ONLY',
      message: containing("deleteMany writes, and the connector 'shop' is readOnly"),
    });
    await expect(connector.do({ query, params: { id: orderId } })).resolves.toMatchObject({ count: 0 });
    expect(operations().map(({ method }) => method)).toEqual(['find']);
  });
});

describe('MongodbConnector.do when MongoDB fails', () => {
  async function failing(
    error: unknown,
    request: Record<string, unknown> = { collection: 'orders', operation: 'find' },
  ) {
    server.reply = () => ({ error });
    const { connector, events } = connectorOf();
    return { error: await failure(connector, request), events };
  }

  it('says that a unique index refused a document, without its values', async () => {
    const { error, events } = await failing(
      serverError(
        11000,
        'DuplicateKey',
        'E11000 duplicate key error collection: shop.customers index: customers_email dup key: { email: "ann@example.com" }',
        { keyPattern: { email: 1 }, keyValue: { email: 'ann@example.com' } },
      ),
      { collection: 'customers', operation: 'insertOne', document: { email: ':e' }, params: { e: 'ann@example.com' } },
    );
    expect(error).toMatchObject({
      code: 'MONGODB_CONSTRAINT',
      serverCode: 11000,
      codeName: 'DuplicateKey',
      index: 'customers_email',
      keys: ['email'],
      message:
        "The step's insertOne on 'customers' failed: a document with the same email exists, which the unique index 'customers_email' refuses",
    });
    expect(JSON.stringify(events.emitted)).not.toContain('ann@');
    expect(events.named('call.failed')[0]).toMatchObject({ serverCode: 11000, codeName: 'DuplicateKey' });
  });

  it('says how many documents a write of several inserted before it failed', async () => {
    const bulk = serverError(
      11000,
      'DuplicateKey',
      'E11000 duplicate key error collection: shop.c index: shop_sku dup key: { shop: "a, b: c", sku: { $oid: \'x\' } }',
      {
        name: 'MongoBulkWriteError',
        writeErrors: [{ err: { index: 2, code: 11000, errmsg: 'E11000', op: { shop: 'a, b: c' } } }],
        result: { insertedCount: 2 },
      },
    );
    const { error } = await failing(bulk, { collection: 'orders', operation: 'insertMany', documents: [{}, {}, {}] });
    expect(error).toMatchObject({ code: 'MONGODB_CONSTRAINT', index: 'shop_sku', keys: ['shop', 'sku'] });
    expect(error.message).toContain(
      "a document with the same shop, sku exists, which the unique index 'shop_sku' refuses, after 2 documents were inserted",
    );
  });

  it("says that a document doesn't match the collection's validation, without its details", async () => {
    const { error } = await failing(
      serverError(121, 'DocumentValidationFailure', 'Document failed validation', {
        errInfo: { details: { total: -1 } },
      }),
    );
    expect(error).toMatchObject({ code: 'MONGODB_CONSTRAINT', serverCode: 121 });
    expect(error.message).toContain("a document doesn't match the collection's validation rules");
  });

  it('gives the codes of what the user may not do, of a timeout, of a query and of a value', async () => {
    await expect(
      failing(
        serverError(13, 'Unauthorized', 'not authorized on shop to execute command { delete: "orders", $db: "shop" }'),
      ),
    ).resolves.toMatchObject({
      error: { code: 'MONGODB_PERMISSION', message: containing('not authorized on shop to execute command {…}') },
    });
    await expect(failing(serverError(50, 'MaxTimeMSExpired', 'operation exceeded time limit'))).resolves.toMatchObject({
      error: {
        code: 'MONGODB_TIMEOUT',
        message: containing('it took longer than its timeout, and MongoDB stopped it'),
      },
    });
    await expect(failing(serverError(2, 'BadValue', 'unknown operator: $eqq'))).resolves.toMatchObject({
      error: { code: 'MONGODB_INVALID_QUERY', message: containing('unknown operator: $eqq') },
    });
    await expect(
      failing(serverError(241, 'ConversionFailure', "Failed to parse number 'abc' in $convert with no onError value")),
    ).resolves.toMatchObject({
      error: { code: 'MONGODB_INVALID_VALUE', message: containing("Failed to parse number '…' in $convert") },
    });
    await expect(failing(serverError(6, 'HostUnreachable', 'host unreachable'))).resolves.toMatchObject({
      error: { code: 'MONGODB_CONNECTION' },
    });
    await expect(failing(serverError(9999, '', 'something else'))).resolves.toMatchObject({
      error: { code: 'MONGODB_ERROR', serverCode: 9999, codeName: undefined },
    });
  });

  it("gives the codes of the driver's own errors", async () => {
    await expect(
      failing(driverError('MongoServerSelectionError', 'connect ECONNREFUSED 127.0.0.1:27017')),
    ).resolves.toMatchObject({ error: { code: 'MONGODB_CONNECTION', message: containing('ECONNREFUSED') } });
    await expect(
      failing(driverError('MongoInvalidArgumentError', 'Update document requires atomic operators')),
    ).resolves.toMatchObject({ error: { code: 'MONGODB_INVALID_QUERY' } });
    await expect(
      failing(driverError('BSONError', 'Document is larger than the maximum size 16777216')),
    ).resolves.toMatchObject({ error: { code: 'MONGODB_INVALID_VALUE' } });
    await expect(failing(new Error('Something "odd"'))).resolves.toMatchObject({
      error: { code: 'MONGODB_ERROR', message: containing('Something "…"') },
    });
    await expect(failing('text')).resolves.toMatchObject({
      error: { code: 'MONGODB_ERROR', message: containing('text') },
    });
  });
});

describe('MongodbConnector retries', () => {
  const lost = () => driverError('MongoNetworkError', 'connection 3 to 10.0.0.1:27017 closed');
  const unreachable = () => driverError('MongoServerSelectionError', 'Server selection timed out after 30000 ms');

  // Replies with each of `replies` in turn, then with the last.
  function inTurn(...replies: Reply[]): void {
    let next = 0;
    server.reply = () => replies[Math.min(next++, replies.length - 1)] ?? { documents: [] };
  }

  it('tries a read again after a lost connection, and reports each retry', async () => {
    inTurn({ error: lost() }, { documents: [{ a: 1 }] });
    const { connector, events } = connectorOf({ retryCount: 2, retryDelay: 1 });
    await expect(connector.do({ collection: 'orders', operation: 'find' })).resolves.toMatchObject({ count: 1 });
    expect(operations()).toHaveLength(2);
    expect(events.named('call.retried')).toEqual([
      { collection: 'orders', operation: 'find', attempt: 1, error: containing('closed') },
    ]);
  });

  it("doesn't try a write again after a lost connection, since it may have been made", async () => {
    inTurn({ error: lost() }, { value: { deletedCount: 1 } });
    const { connector } = connectorOf({ retryCount: 2 });
    await expect(
      failure(connector, { collection: 'orders', operation: 'deleteOne', filter: {} }),
    ).resolves.toMatchObject({
      code: 'MONGODB_CONNECTION',
    });
    expect(operations()).toHaveLength(1);
  });

  it('tries a write again when no server could be reached, or one that is not the primary refused it', async () => {
    inTurn(
      { error: unreachable() },
      { error: serverError(10107, 'NotWritablePrimary', 'not primary') },
      { value: { deletedCount: 1 } },
    );
    const { connector, events } = connectorOf({ retryCount: 2 });
    await expect(connector.do({ collection: 'orders', operation: 'deleteOne', filter: {} })).resolves.toMatchObject({
      count: 1,
    });
    expect(events.named('call.retried').map(({ attempt, serverCode }) => [attempt, serverCode])).toEqual([
      [1, undefined],
      [2, 10107],
    ]);
    expect(events.named('call.retried')[1]).toMatchObject({ codeName: 'NotWritablePrimary' });
  });

  it('tries a read again after an error of a server in transition', async () => {
    inTurn({ error: serverError(91, 'ShutdownInProgress', 'shutting down') }, { value: 3 });
    const { connector } = connectorOf({ retryCount: 1 });
    await expect(connector.do({ collection: 'orders', operation: 'count' })).resolves.toMatchObject({ count: 3 });
  });

  it('stops after retryCount retries, and never tries again what the connector or MongoDB refused', async () => {
    inTurn({ error: lost() });
    const { connector } = connectorOf({ retryCount: 2 });
    await expect(failure(connector, { collection: 'orders', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_CONNECTION',
    });
    expect(operations()).toHaveLength(3);
    server.calls = [];
    inTurn({ error: serverError(2, 'BadValue', 'bad') });
    await failure(connector, { collection: 'orders', operation: 'find' });
    expect(operations()).toHaveLength(1);
    server.calls = [];
    inTurn({ documents: [{ n: Decimal128.fromString('12345678901234567.89') }] });
    await failure(connector, { collection: 'orders', operation: 'find' });
    expect(operations()).toHaveLength(1);
    server.calls = [];
    await failure(connector, { collection: 'archive', operation: 'find' });
    expect(lists()).toHaveLength(1);
    expect(operations()).toEqual([]);
  });

  it('tries nothing again without retryCount', async () => {
    inTurn({ error: lost() }, { documents: [] });
    const { connector } = connectorOf();
    await failure(connector, { collection: 'orders', operation: 'find' });
    expect(operations()).toHaveLength(1);
  });
});

describe('MongodbConnector timeout of a deployment it cannot reach', () => {
  it('says no server could be reached, and tries again, when the driver knew none all the while', async () => {
    server.known = false;
    server.reply = () => ({ never: true });
    const { connector, events } = connectorOf({ timeout: 20, retryCount: 1 });
    const error = await failure(connector, { collection: 'orders', operation: 'deleteOne', filter: {} });
    expect(error).toMatchObject({
      code: 'MONGODB_CONNECTION',
      message: "The step's deleteOne on 'orders' failed: no server could be reached within 20 milliseconds",
    });
    expect(events.named('call.retried')).toEqual([
      expect.objectContaining({ attempt: 1, error: 'no server could be reached within 20 milliseconds' }),
    ]);
  });

  it('says so too when the driver stopped knowing a server before the attempt began', async () => {
    server.reply = () => ({ never: true });
    const { connector, client } = connectorOf({ timeout: 20 });
    client.knows(false);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await expect(failure(connector, { collection: 'orders', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_CONNECTION',
    });
  });

  it('times out, and tries nothing again, when the driver knew a server at some time during the attempt', async () => {
    server.reply = () => ({ never: true });
    const { connector, client, events } = connectorOf({ timeout: 20, retryCount: 1 });
    const lost = failure(connector, { collection: 'orders', operation: 'deleteOne', filter: {} });
    client.knows(false);
    await expect(lost).resolves.toMatchObject({ code: 'MONGODB_TIMEOUT' });
    server.known = false;
    const { connector: late, client: found } = connectorOf({ timeout: 20, retryCount: 1 });
    const reached = failure(late, { collection: 'orders', operation: 'deleteOne', filter: {} });
    found.knows(true);
    await expect(reached).resolves.toMatchObject({ code: 'MONGODB_TIMEOUT' });
    expect(events.named('call.retried')).toEqual([]);
  });
});

describe('MongodbConnector timeout', () => {
  it('stops a read that takes longer than timeout, and does not try it again', async () => {
    server.reply = () => ({ never: true });
    const { connector, events } = connectorOf({ timeout: 20, retryCount: 3 });
    const error = await failure(connector, { collection: 'orders', operation: 'find' });
    expect(error).toMatchObject({
      code: 'MONGODB_TIMEOUT',
      message: "The step's find on 'orders' failed: it took longer than 20 milliseconds",
    });
    expect((operations()[0]?.args[1] as { signal: AbortSignal }).signal.aborted).toBe(true);
    expect(operations()).toHaveLength(1);
    expect(events.named('call.retried')).toEqual([]);
  });

  it("ends a write that takes longer than timeout, whose outcome isn't known", async () => {
    server.reply = () => ({ never: true });
    const { connector } = connectorOf({ timeout: 20 });
    const error = await failure(connector, {
      collection: 'orders',
      operation: 'updateOne',
      filter: {},
      update: { $set: { a: 1 } },
    });
    expect(error).toMatchObject({ code: 'MONGODB_TIMEOUT' });
    expect(error.message).toContain('so whether MongoDB made its change is not known');
  });
});

describe('MongodbConnector.checkQueries', () => {
  it('checks once, when the service starts, that the collection of every query exists', async () => {
    const customers = new MongodbQuery('customers', { collection: 'customers', operation: 'find' });
    const queries = [byId(), customers, byId()];
    const { connector, events } = connectorOf({}, queries);
    await connector.checkQueries();
    expect(lists()).toHaveLength(1);
    expect(lists()[0]?.args[0]).toEqual({ name: { $in: ['orders', 'customers'] } });
    expect(events.named('queries.checked')).toEqual([{ count: 3, duration: expect.any(Number) }]);
    await connector.do({ query: customers, params: {} });
    expect(lists()).toHaveLength(1);
  });

  it("stops the service from starting for a collection that doesn't exist, naming the query, and closes the client", async () => {
    const query = new MongodbQuery('archive', { collection: 'archive', operation: 'find' });
    const { connector, client } = connectorOf({}, [byId(), query]);
    const error = await connector.checkQueries().then(
      () => undefined,
      (failed: unknown) => failed,
    );
    expect(error).toBeInstanceOf(MongodbConnectorError);
    expect(error).toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      query: 'archive',
      message:
        "MongodbConnector 'shop': the query 'archive' is not valid: the collection 'archive' doesn't exist in the database 'shop'",
    });
    expect(client.closed).toBe(1);
  });

  it('says that the check failed unexpectedly, not that the queries are not valid, when the driver fails', async () => {
    server.listError = new TypeError('cursor.toArray is not a function');
    const { connector, client } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MONGODB_ERROR',
      query: undefined,
      message:
        "MongodbConnector 'shop': the check of its queries failed unexpectedly: cursor.toArray is not a function",
    });
    expect(client.closed).toBe(1);
  });

  it('says that its queries are not valid when the driver refuses the request for their collections', async () => {
    server.listError = driverError('MongoInvalidArgumentError', 'Option nameOnly must be a boolean');
    const { connector } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      query: undefined,
      message: "MongodbConnector 'shop': its queries are not valid: Option nameOnly must be a boolean",
    });
  });

  it("says that it can't check the queries when the user may not list the collections", async () => {
    server.listError = serverError(
      13,
      'Unauthorized',
      'not authorized on shop to execute command { listCollections: 1 }',
    );
    const { connector } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MONGODB_PERMISSION',
      message: containing("MongodbConnector 'shop' can't check its queries: not authorized on shop"),
    });
  });

  it("says when the database can't be reached, and how to start without the check", async () => {
    server.listError = driverError('MongoServerSelectionError', 'connect ECONNREFUSED 127.0.0.1:27017');
    const { connector } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MONGODB_CONNECTION',
      query: undefined,
      message: containing("MongodbConnector 'shop' can't check its queries, since the database can't be reached"),
    });
    await expect(connector.checkQueries()).rejects.toMatchObject({
      message: containing('With verify = false, the service starts without checking them'),
    });
  });

  it('fails with a timeout when the database does not answer in time', async () => {
    server.listNever = true;
    const { connector } = connectorOf({ timeout: 20 }, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({ code: 'MONGODB_TIMEOUT' });
  });

  it('checks nothing without verify, or without queries', async () => {
    await connectorOf({ verify: false }, [byId()]).connector.checkQueries();
    await connectorOf().connector.checkQueries();
    expect(lists()).toEqual([]);
  });
});

describe('MongodbConnector config', () => {
  it('makes its client with the settings, and the options the connector needs', () => {
    const { client, connector } = connectorOf({
      user: 'shop_service',
      password: 'secret',
      tlsCa: '-----BEGIN CERTIFICATE-----',
      poolSize: 4,
      timeout: 5000,
      applicationName: 'orders',
    });
    expect(client.uri).toBe('mongodb://db:27017/shop');
    expect(client.database).toBe('shop');
    expect(client.options).toEqual({
      appName: 'orders',
      maxPoolSize: 4,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
      waitQueueTimeoutMS: 5000,
      auth: { username: 'shop_service', password: 'secret' },
      tls: true,
      ca: '-----BEGIN CERTIFICATE-----',
      useBigInt64: true,
      promoteBuffers: false,
      bsonRegExp: true,
      ignoreUndefined: false,
    });
    expect(connector.getType()).toBe('MongodbConnector');
    expect(connector.getId()).toBe('shop');
    expect(connector.getDescription()).toBe('The shop');
    expect(connector.getConfig()).toMatchObject({ database: 'shop' });
  });

  it('takes its defaults, and a user without a password', () => {
    const { client } = connectorOf({ user: 'x509-user' });
    expect(client.options).toMatchObject({
      appName: 'tessere',
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 30000,
      auth: { username: 'x509-user' },
    });
    expect(
      connectorOf({ uri: 'mongodb+srv://cluster.example.com/?replicaSet=rs0&tls=true' }).client.options,
    ).not.toHaveProperty('auth');
  });

  it('needs a uri of MongoDB, without saying where in an error, and a database', () => {
    for (const uri of [undefined, 'postgres://db/shop', 'mongodb://', 'mongodb:///shop']) {
      expect(configError(() => connectorOf({ uri } as Partial<ConnectorConfig>))).toMatchObject({
        field: 'uri',
        value: '(uri)',
        message: "MongodbConnector 'shop' uri must be mongodb://host:27017 or mongodb+srv://host",
      });
    }
    expect(configError(() => connectorOf({ database: '' }))).toMatchObject({ field: 'database' });
  });

  it('takes a user in the uri or as a setting, not both, and no password without a user', () => {
    expect(configError(() => connectorOf({ uri: 'mongodb://a:b@db/shop', user: 'a' })).message).toContain(
      'takes a user and password in its uri or as settings, not both',
    );
    expect(configError(() => connectorOf({ password: 'p' })).message).toContain('has a password, but no user');
    expect(configError(() => connectorOf({ user: '' })).message).toBe('MongodbConnector user must be text');
  });

  it("refuses a uri that sets what the connector's own settings say", () => {
    expect(configError(() => connectorOf({ uri: 'mongodb://db/?appName=x' })).message).toBe(
      "MongodbConnector 'shop' uri sets appName, which the connector's own setting applicationName says: give it there",
    );
    expect(configError(() => connectorOf({ uri: 'mongodb://db/?MAXPOOLSIZE=5' })).message).toContain('poolSize');
    expect(configError(() => connectorOf({ uri: 'mongodb://db/?connectTimeoutMS=5' })).message).toContain('timeout');
    expect(configError(() => connectorOf({ uri: 'mongodb://db/?tlsCAFile=/ca.pem', tlsCa: 'pem' })).message).toContain(
      'tlsCa',
    );
    expect(() => connectorOf({ uri: 'mongodb://db/?tlsCAFile=/ca.pem' })).not.toThrow();
  });

  it("says a uri the driver can't read is not valid, without the uri", () => {
    createError = driverError('MongoParseError', 'Password contains unescaped characters');
    expect(configError(() => connectorOf())).toMatchObject({
      field: 'uri',
      value: '(uri)',
      message: "MongodbConnector 'shop' uri can't be read: Password contains unescaped characters",
    });
  });

  it('checks its flags and numbers', () => {
    expect(configError(() => connectorOf({ readOnly: 'yes' as unknown as boolean }))).toMatchObject({
      field: 'readOnly',
    });
    expect(configError(() => connectorOf({ timeout: 0 })).message).toBe(
      'MongodbConnector timeout must be a whole number of 1 or more',
    );
    expect(configError(() => connectorOf({ retryCount: 1.5 }))).toMatchObject({ field: 'retryCount' });
    expect(configError(() => connectorOf({ poolSize: 0 }))).toMatchObject({ field: 'poolSize' });
  });

  it('refuses a query that writes on a readOnly connector', () => {
    const add = new MongodbQuery('add', { collection: 'orders', operation: 'insertOne', document: {} });
    expect(configError(() => connectorOf({ readOnly: true }, [byId(), add])).message).toBe(
      "MongodbConnector 'shop' is readOnly, but its query 'add' runs insertOne, which writes",
    );
  });

  it('closes its client once', async () => {
    const { connector, client } = connectorOf();
    await connector.close();
    await connector.close();
    expect(client.closed).toBe(1);
  });
});

describe('MongodbQuery', () => {
  it('is read when it is built, and keeps its id and description', () => {
    const query = byId();
    expect(query.getId()).toBe('order-by-id');
    expect(query.getDescription()).toBe('One order');
    expect(query.operation.names).toEqual(['id']);
    expect(new MongodbQuery('q', { collection: 'c', operation: 'count' }).getDescription()).toBeUndefined();
  });

  it('keeps its place in the script', () => {
    const source = { file: 'shop.tess', importChain: [], line: 8, column: 4 };
    expect(new MongodbQuery('q', { collection: 'c', operation: 'count' }, { source }).getSource()).toBe(source);
    expect(byId().getSource()).toBeUndefined();
  });

  it('names its place in the query when it cannot be read', () => {
    let error: unknown;
    try {
      new MongodbQuery('sorted', { collection: 'c', operation: 'find', sort: { total: ':dir' } });
    } catch (failed) {
      error = failed;
    }
    expect(error).toBeInstanceOf(MongodbQueryError);
    expect(error).toMatchObject({
      id: 'sorted',
      path: 'sort.total',
      message: containing("The query 'sorted' can't be read: a parameter can't be here"),
    });
  });
});

describe('redacted', () => {
  it('writes every document and quoted text as …, but the names of operators', () => {
    expect(redacted('dup key: { email: "ann@example.com", nested: { a: 1 } }')).toBe('dup key: {…}');
    expect(redacted("{_id: ObjectId('6b02')} has the field 'n' of non-numeric type string")).toBe(
      "{…} has the field '…' of non-numeric type string",
    );
    expect(redacted("Unrecognized expression '$foo'")).toBe("Unrecognized expression '$foo'");
    expect(redacted('say "hi \\" there" and \'it\\\'s\'')).toBe('say "…" and \'…\'');
  });
});

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  // Where the script defines the connector and its query: lines 4 and 9, as
  // an editor counts.
  const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 3, column: 2 };
  const querySource: SourceLocation = { file: 'shop.tess', importChain: [], line: 8, column: 4 };

  function traced(
    telemetry: RecordingTelemetry,
    queries: Query[] = [],
    config: Partial<ConnectorConfig> = {},
    options: { source?: SourceLocation } = { source },
  ): Connector {
    return new MongodbConnector(
      'shop',
      'The shop',
      { ...where, ...config },
      queries,
      new Events(),
      telemetry.handle('MongodbConnector', 'shop'),
      options,
    );
  }

  const sourcedById = () =>
    new MongodbQuery(
      'order-by-id',
      { collection: 'orders', operation: 'find', filter: { _id: { $oid: ':id' } } },
      { source: querySource },
    );

  const found = (): Reply => ({ documents: [{ _id: ObjectId.createFromHexString(orderId), status: 'open' }] });

  it("runs a query in a span of the connector's, which holds a client span of the query, without its documents", async () => {
    const telemetry = new RecordingTelemetry();
    const query = sourcedById();
    server.reply = found;
    const connector = traced(telemetry, [query]);
    await telemetry
      .handle('ConnectorStep', 'find')
      .span('ConnectorStep(find)', {}, () => connector.do({ query, params: { id: orderId } }));

    const [step, call, attempt] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(3);
    expect(call).toEqual(
      expect.objectContaining({
        name: 'MongodbConnector(@shop)',
        kind: 'internal',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'MongodbConnector',
          'tessere.component.id': 'shop',
          'tessere.block.type': 'MongodbConnector',
          'tessere.block.id': 'shop',
          'code.file.path': 'shop.tess',
          'code.line.number': 4,
        },
        failure: undefined,
      }),
    );
    expect(attempt).toEqual(
      expect.objectContaining({
        name: 'Query(@order-by-id)',
        kind: 'client',
        parentSpanId: call?.spanId,
        failure: undefined,
      }),
    );
    expect(attempt?.attributes).toEqual({
      'tessere.component.type': 'MongodbConnector',
      'tessere.component.id': 'shop',
      'tessere.block.type': 'Query',
      'tessere.block.id': 'order-by-id',
      'code.file.path': 'shop.tess',
      'code.line.number': 9,
      'db.system.name': 'mongodb',
      'db.namespace': 'shop',
      'db.collection.name': 'orders',
      'db.operation.name': 'find',
      'server.address': 'db',
      'server.port': 27017,
      'tessere.query.id': 'order-by-id',
    });
    expect(JSON.stringify(attempt?.attributes)).not.toContain(orderId);
    expect(telemetry.values('db.client.operation.duration').map(({ attributes }) => attributes)).toEqual([
      {
        'db.system.name': 'mongodb',
        'db.namespace': 'shop',
        'db.collection.name': 'orders',
        'db.operation.name': 'find',
        'server.address': 'db',
        'server.port': 27017,
        'tessere.query.id': 'order-by-id',
        'tessere.component.id': 'shop',
      },
    ]);
  });

  it("runs an operation of the step's own in a client span of the connector's for each attempt", async () => {
    const telemetry = new RecordingTelemetry();
    server.reply = () => ({ value: 3 });
    const connector = traced(telemetry);
    await telemetry
      .handle('ConnectorStep', 'count')
      .span('ConnectorStep(count)', {}, () => connector.do({ collection: 'orders', operation: 'count' }));

    const [step, attempt] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(2);
    expect(attempt).toEqual(
      expect.objectContaining({ name: 'MongodbConnector(@shop)', kind: 'client', parentSpanId: step?.spanId }),
    );
    expect(attempt?.attributes).toMatchObject({
      'tessere.block.type': 'MongodbConnector',
      'tessere.block.id': 'shop',
      'code.file.path': 'shop.tess',
      'code.line.number': 4,
      'db.collection.name': 'orders',
      'db.operation.name': 'count',
    });
    expect(attempt?.attributes).not.toHaveProperty('tessere.query.id');
  });

  it("gives each attempt of a query a span of its own, inside the call's", async () => {
    const telemetry = new RecordingTelemetry();
    let calls = 0;
    server.reply = () => {
      calls += 1;
      return calls === 1 ? { error: driverError('MongoNetworkError', 'connection 3 closed') } : found();
    };
    const query = sourcedById();
    const connector = traced(telemetry, [query], { retryCount: 1 });

    await expect(connector.do({ query, params: { id: orderId } })).resolves.toMatchObject({ count: 1 });

    const [call, ...attempts] = telemetry.spans;
    expect([call?.name, call?.kind, call?.failure]).toEqual(['MongodbConnector(@shop)', 'internal', undefined]);
    expect(
      attempts.map(({ name, kind, parentSpanId, failure }) => [
        name,
        kind,
        parentSpanId === call?.spanId,
        failure?.type,
      ]),
    ).toEqual([
      ['Query(@order-by-id)', 'client', true, 'MONGODB_CONNECTION'],
      ['Query(@order-by-id)', 'client', true, undefined],
    ]);
  });

  it("holds the wait for a server in each attempt's span, which fails when none can be reached, and the call's", async () => {
    const telemetry = new RecordingTelemetry();
    server.known = false;
    server.reply = () => ({ never: true });
    const query = sourcedById();
    const connector = traced(telemetry, [query], { timeout: 20, retryCount: 1 });

    await expect(connector.do({ query, params: { id: orderId } })).rejects.toMatchObject({
      code: 'MONGODB_CONNECTION',
    });

    expect(telemetry.spans.map(({ name, kind, failure }) => [name, kind, failure?.type])).toEqual([
      ['MongodbConnector(@shop)', 'internal', 'MONGODB_CONNECTION'],
      ['Query(@order-by-id)', 'client', 'MONGODB_CONNECTION'],
      ['Query(@order-by-id)', 'client', 'MONGODB_CONNECTION'],
    ]);
    for (const { startTime, endTime } of telemetry.spans.slice(1)) {
      expect((endTime ?? 0) - startTime).toBeGreaterThanOrEqual(15);
    }
  });

  it("fails the span of a call of a query that it refuses, which runs nothing and has no query's span", async () => {
    const telemetry = new RecordingTelemetry();
    const query = sourcedById();
    const connector = traced(telemetry, [query]);

    await expect(connector.do({ query, params: {} })).rejects.toMatchObject({ code: 'MONGODB_INVALID_REQUEST' });

    expect(operations()).toEqual([]);
    expect(telemetry.spans.map(({ name, failure }) => [name, failure?.type])).toEqual([
      ['MongodbConnector(@shop)', 'MONGODB_INVALID_REQUEST'],
    ]);
  });

  it("names each span the same way for every call, and a connector's made in code without a place", async () => {
    const telemetry = new RecordingTelemetry();
    const query = byId();
    server.reply = found;
    const connector = traced(telemetry, [query], {}, {});

    await connector.do({ query, params: { id: orderId } });
    await connector.do({ query, params: { id: orderId } });

    expect(telemetry.spans.map(({ name }) => name)).toEqual([
      'MongodbConnector(@shop)',
      'Query(@order-by-id)',
      'MongodbConnector(@shop)',
      'Query(@order-by-id)',
    ]);
    expect(telemetry.spans.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain('code.line.number');
  });

  it('records no telemetry while it is off', async () => {
    // Handles that are off still record what they are asked for.
    const telemetry = new RecordingTelemetry(false);
    const query = sourcedById();
    server.reply = found;
    const connector = traced(telemetry, [query]);
    await expect(connector.do({ query, params: { id: orderId } })).resolves.toMatchObject({
      count: 1,
      document: { _id: orderId, status: 'open' },
    });
    await expect(connector.do({ collection: 'orders', operation: 'find' })).resolves.toMatchObject({ count: 1 });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it("fails the span of an operation that fails, with the connector's code and MongoDB's", async () => {
    const telemetry = new RecordingTelemetry();
    server.reply = () => ({ error: serverError(11000, 'DuplicateKey', 'E11000 duplicate key error') });
    const connector = traced(telemetry);
    await expect(
      connector.do({
        collection: 'customers',
        operation: 'insertOne',
        document: { email: ':e' },
        params: { e: 'a@b.c' },
      }),
    ).rejects.toBeInstanceOf(MongodbConnectorError);
    const [span] = telemetry.spans;
    expect(span?.name).toBe('MongodbConnector(@shop)');
    expect(span?.failure?.type).toBe('MONGODB_CONSTRAINT');
    expect(span?.attributes['db.response.status_code']).toBe('11000');
    expect(telemetry.values('db.client.operation.duration')[0]?.attributes).toMatchObject({
      'error.type': 'MONGODB_CONSTRAINT',
      'db.response.status_code': '11000',
    });
  });

  it('names no server for a uri of several hosts, or of a cluster', async () => {
    for (const uri of ['mongodb://a:27017,b:27017/shop', 'mongodb+srv://cluster.example.com']) {
      const telemetry = new RecordingTelemetry();
      server.reply = () => ({ documents: [] });
      const connector = new MongodbConnector(
        'shop',
        'The shop',
        { uri, database: 'shop' },
        [],
        new Events(),
        telemetry.handle('MongodbConnector', 'shop'),
      );
      await connector.do({ collection: 'orders', operation: 'find' });
      expect(telemetry.spans[0]?.attributes['server.address']).toBeUndefined();
    }
  });
});

describe('capture of calls (OBS-014)', () => {
  function captured(telemetry: RecordingTelemetry, queries: Query[] = [], config: Partial<ConnectorConfig> = {}) {
    return new MongodbConnector(
      'shop',
      'The shop',
      { ...where, ...config },
      queries,
      new Events(),
      telemetry.handle('MongodbConnector', 'shop'),
    );
  }

  const byStatus = { collection: 'orders', operation: 'find', filter: { status: ':status', tags: { $in: ':tags' } } };
  const duplicate = serverError(
    11000,
    'DuplicateKey',
    'E11000 duplicate key error collection: shop.customers index: customers_email dup key: { email: "ann@example.com" }',
    { keyPattern: { email: 1 }, keyValue: { email: 'ann@example.com' } },
  );
  const add = { collection: 'customers', operation: 'insertOne', document: { email: ':e' } };

  it("captures the values of an operation's parameters by name on each attempt's span, and no document", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
    const query = byId();
    server.reply = () => ({ documents: [{ _id: ObjectId.createFromHexString(orderId), status: 'open' }] });
    await captured(telemetry, [query]).do({ query, params: { id: orderId } });
    await captured(telemetry).do({ ...byStatus, params: { status: 'paid', tags: ['gift'] } });

    const [call, attempt, own] = telemetry.spans;
    expect(call?.captured).toEqual([]);
    expect(attempt?.name).toBe('Query(@order-by-id)');
    expect(attempt?.attributes['db.query.parameter.id']).toBe(orderId);
    expect(attempt?.captured.map(({ kind }) => kind)).toEqual(['calls']);
    expect(JSON.stringify(attempt?.attributes)).not.toContain('open');
    expect(own?.attributes).toMatchObject({
      'db.query.parameter.status': 'paid',
      'db.query.parameter.tags': '["gift"]',
    });
    expect(JSON.stringify(own?.attributes)).not.toContain('$in');
    expect(own?.attributes).not.toHaveProperty(['tessere.error.causes']);
  });

  it("captures under 'failed' only on an attempt that failed, with the causes of MongoDB's error", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    const connector = captured(telemetry);
    await connector.do({ ...byStatus, params: { status: 'paid', tags: [] } });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    server.reply = () => ({ error: duplicate });
    await failure(connector, { ...add, params: { e: 'ann@example.com' } });

    const [succeeded, failed] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['db.query.parameter.status']);
    expect(failed?.attributes).toMatchObject({
      'db.query.parameter.e': 'ann@example.com',
      'tessere.error.causes': [duplicate.message],
    });
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it("captures the causes of the driver's error, and none of the connector's own errors or of a timeout", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    const lost = Object.assign(driverError('MongoNetworkError', 'connection 3 to 10.0.0.1:27017 closed'), {
      cause: driverError('Error', 'read ECONNRESET'),
    });
    server.reply = () => ({ error: lost });
    await failure(captured(telemetry), { ...byStatus, params: { status: 'paid', tags: [] } });
    server.reply = () => ({ documents: [{ a: 1 }, { a: 2 }] });
    await failure(captured(telemetry, [], { maxDocuments: 1 }), { ...byStatus, params: { status: 'open', tags: [] } });
    server.reply = () => ({ never: true });
    await failure(captured(telemetry, [], { timeout: 50 }), { ...byStatus, params: { status: 'late', tags: [] } });

    const [network, tooMany, late] = telemetry.spans;
    expect(network?.attributes['tessere.error.causes']).toEqual([lost.message, 'read ECONNRESET']);
    expect(tooMany?.failure?.type).toBe('MONGODB_TOO_MANY_DOCUMENTS');
    expect(tooMany?.attributes).toMatchObject({ 'db.query.parameter.status': 'open' });
    expect(tooMany?.attributes).not.toHaveProperty(['tessere.error.causes']);
    expect(late?.failure?.type).toBe('MONGODB_TIMEOUT');
    expect(late?.attributes).toMatchObject({ 'db.query.parameter.status': 'late' });
    expect(late?.attributes).not.toHaveProperty(['tessere.error.causes']);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await captured(other).do({ ...byStatus, params: { status: 'paid', tags: [] } });
    expect(other.captureCalls).toBe(0);
    expect(other.spans[0]?.attributes).not.toHaveProperty(['db.query.parameter.status']);

    const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
    await captured(off).do({ ...byStatus, params: { status: 'paid', tags: [] } });
    expect(off.captureCalls).toBe(0);
    expect(off.capturesBuilt).toBe(0);
    expect(off.spans).toEqual([]);
  });
});
