import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import { Binary, Decimal128, Long, MongoClient, ObjectId, UUID } from 'mongodb';
import type { Db } from 'mongodb';
import { MongodbConnectorError } from './Errors';
import { MongodbConnector } from './MongodbConnector';
import type { MongodbConnectorConfig, MongodbConnectorRequest } from './MongodbConnector';
import { MongodbQuery } from './MongodbQuery';

// The connector against MongoDB itself, 4.4 or later: the database
// TESSERE_TEST_MONGODB_URL names, as mongodb://user:password@host:27017/db,
// whose collections tessere_customers, tessere_orders and tessere_kinds
// these tests replace. Without it, they are skipped: MongoDB has no server
// that runs inside the tests, as Postgres has PGlite. The database of
// examples/hello-mongodb serves, with the user that owns it:
//   TESSERE_TEST_MONGODB_URL=mongodb://shop:hello@127.0.0.1:27017/shop npm test connector-mongodb

const url = process.env.TESSERE_TEST_MONGODB_URL;
const suite = url === undefined ? describe.skip : describe;

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }
}

const ann = ObjectId.createFromHexString('6b02bd200000000000000001');

// The documents of these tests, whose _id may be of any type.
type Stored = { _id: unknown } & Record<string, unknown>;

suite('MongodbConnector against MongoDB', () => {
  let admin: MongoClient;
  let db: Db;
  const connectors: MongodbConnector[] = [];

  beforeAll(async () => {
    admin = new MongoClient(url ?? '');
    db = admin.db();
    await Promise.all(
      ['tessere_customers', 'tessere_orders', 'tessere_kinds'].map((name) =>
        db.dropCollection(name).catch(() => undefined),
      ),
    );
    await db.createCollection('tessere_customers', {
      validator: { $jsonSchema: { required: ['name', 'email'], properties: { email: { bsonType: 'string' } } } },
    });
    await db
      .collection<Stored>('tessere_customers')
      .createIndex({ email: 1 }, { unique: true, name: 'customers_email' }, {});
    await db.createCollection('tessere_orders');
    await db.createCollection('tessere_kinds');
  }, 30_000);

  afterAll(async () => {
    await Promise.all(
      ['tessere_customers', 'tessere_orders', 'tessere_kinds'].map((name) =>
        db.dropCollection(name).catch(() => undefined),
      ),
    );
    await admin.close();
  });

  beforeEach(async () => {
    await Promise.all(
      ['tessere_customers', 'tessere_orders', 'tessere_kinds'].map((name) =>
        db.collection<Stored>(name).deleteMany({}),
      ),
    );
    await db.collection<Stored>('tessere_customers').insertMany([
      { _id: ann, name: 'Ann', email: 'ann@example.com' },
      { _id: ObjectId.createFromHexString('6b02bd200000000000000002'), name: 'Bob', email: 'bob@example.com' },
    ]);
    await db.collection<Stored>('tessere_orders').insertMany([
      { _id: 1, customer: ann, status: 'open', total: Decimal128.fromString('12.50') },
      { _id: 2, customer: ann, status: 'paid', total: Decimal128.fromString('30') },
      { _id: 3, status: 'open', total: Decimal128.fromString('7.25') },
    ]);
  });

  afterEach(async () => {
    await Promise.all(connectors.splice(0).map((connector) => connector.close()));
  });

  function connectorOf(config: Partial<MongodbConnectorConfig> = {}, queries: MongodbQuery[] = []) {
    const events = new Events();
    const connector = new MongodbConnector(
      'shop',
      'The shop',
      { uri: url ?? '', database: db.databaseName, timeout: 5000, ...config },
      queries,
      events,
    );
    connectors.push(connector);
    return { connector, events };
  }

  async function failure(
    connector: MongodbConnector,
    request: MongodbConnectorRequest,
  ): Promise<MongodbConnectorError> {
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

  it('checks the collections of its queries when the service starts', async () => {
    const byId = new MongodbQuery('by-id', { collection: 'tessere_orders', operation: 'find', filter: { _id: ':id' } });
    const { connector, events } = connectorOf({}, [byId]);
    await connector.checkQueries();
    expect(events.emitted.map(({ name }) => name)).toEqual(['queries.checked']);
    const typo = new MongodbQuery('typo', { collection: 'tessere_ordrs', operation: 'find' });
    await expect(connectorOf({}, [byId, typo]).connector.checkQueries()).rejects.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      query: 'typo',
    });
  });

  it('finds documents by an ObjectId a step gives, and gives them as JSON data', async () => {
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
  });

  it('can only read a value as a value: never as an operator, nor as a field in an expression', async () => {
    const { connector } = connectorOf();
    await expect(
      failure(connector, {
        collection: 'tessere_customers',
        operation: 'find',
        filter: { email: ':email' },
        params: { email: { $ne: null } },
      }),
    ).resolves.toMatchObject({ code: 'MONGODB_INVALID_VALUE' });
    // "$status" is text in a filter, and in $expr the connector sends it in
    // $literal, so it is not the field status, which would match every order.
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'count',
        filter: { $expr: { $eq: ['$status', ':status'] } },
        params: { status: '$status' },
      }),
    ).resolves.toMatchObject({ count: 0 });
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'count',
        filter: { $or: [{ $expr: { $eq: [':status', null] } }, { status: ':status' }] },
        params: { status: null },
      }),
    ).resolves.toMatchObject({ count: 3 });
  });

  it('runs a pipeline, with a parameter in a $lookup', async () => {
    const { connector } = connectorOf();
    const result = await connector.do({
      collection: 'tessere_orders',
      operation: 'aggregate',
      pipeline: [
        { $match: { status: ':status' } },
        { $lookup: { from: 'tessere_customers', localField: 'customer', foreignField: '_id', as: 'buyer' } },
        { $set: { buyer: { $ifNull: [{ $first: '$buyer.name' }, ':nobody'] } } },
        { $sort: { _id: 1 } },
        { $project: { buyer: 1 } },
      ],
      params: { status: 'open', nobody: '$name' },
    });
    expect(result.documents).toEqual([
      { _id: 1, buyer: 'Ann' },
      { _id: 3, buyer: '$name' },
    ]);
  });

  it('gives at most maxDocuments', async () => {
    const { connector } = connectorOf({ maxDocuments: 2 });
    await expect(failure(connector, { collection: 'tessere_orders', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_TOO_MANY_DOCUMENTS',
    });
    await expect(
      failure(connector, { collection: 'tessere_orders', operation: 'aggregate', pipeline: [] }),
    ).resolves.toMatchObject({ code: 'MONGODB_TOO_MANY_DOCUMENTS' });
    await expect(connector.do({ collection: 'tessere_orders', operation: 'find', limit: 2 })).resolves.toMatchObject({
      count: 2,
    });
  });

  it('inserts, with the types the query names, and gives the ids', async () => {
    const { connector } = connectorOf();
    const one = await connector.do({
      collection: 'tessere_orders',
      operation: 'insertOne',
      document: { total: { $numberDecimal: ':total' }, at: { $date: ':at' }, status: 'open' },
      params: { total: '19.99', at: '2026-11-23T10:00:00Z' },
    });
    expect(one.insertedId).toMatch(/^[0-9a-f]{24}$/);
    const stored = await db
      .collection('tessere_orders')
      .findOne({ _id: ObjectId.createFromHexString(String(one.insertedId)) });
    expect(stored?.total).toBeInstanceOf(Decimal128);
    expect((stored?.at as Date).toISOString()).toBe('2026-11-23T10:00:00.000Z');
    const many = await connector.do({
      collection: 'tessere_orders',
      operation: 'insertMany',
      documents: ':orders',
      params: { orders: [{ _id: 10 }, { _id: 11 }] },
    });
    expect(many).toMatchObject({ count: 2, insertedIds: [10, 11] });
  });

  it('says that a unique index refused a document, without its values', async () => {
    const { connector, events } = connectorOf();
    const error = await failure(connector, {
      collection: 'tessere_customers',
      operation: 'insertOne',
      document: { name: 'Ann again', email: ':email' },
      params: { email: 'ann@example.com' },
    });
    expect(error).toMatchObject({
      code: 'MONGODB_CONSTRAINT',
      serverCode: 11000,
      index: 'customers_email',
      keys: ['email'],
    });
    expect(JSON.stringify([error.message, events.emitted])).not.toContain('ann@example.com');
    const many = await failure(connector, {
      collection: 'tessere_customers',
      operation: 'insertMany',
      documents: [
        { name: 'Cy', email: 'cy@example.com' },
        { name: 'Bob again', email: 'bob@example.com' },
      ],
    });
    expect(many.message).toContain('after 1 documents were inserted');
    expect(many.message).not.toContain('bob@example.com');
  });

  it("says that a document doesn't match the collection's validation", async () => {
    const { connector } = connectorOf();
    await expect(
      failure(connector, { collection: 'tessere_customers', operation: 'insertOne', document: { name: 'No email' } }),
    ).resolves.toMatchObject({ code: 'MONGODB_CONSTRAINT', serverCode: 121 });
  });

  it('updates, upserts, finds and modifies, and deletes', async () => {
    const { connector } = connectorOf();
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'updateMany',
        filter: { status: 'open' },
        update: { $set: { status: ':s' } },
        params: { s: 'paid' },
      }),
    ).resolves.toMatchObject({ count: 2 });
    await expect(
      connector.do({
        collection: 'tessere_orders',
        operation: 'updateOne',
        filter: { _id: 99 },
        update: { $set: { status: 'open' } },
        upsert: true,
      }),
    ).resolves.toMatchObject({ count: 1, insertedId: 99 });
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
    await expect(
      connector.do({ collection: 'tessere_orders', operation: 'findOneAndDelete', filter: { _id: 404 } }),
    ).resolves.toMatchObject({ document: null, count: 0 });
    await expect(
      connector.do({ collection: 'tessere_orders', operation: 'deleteMany', filter: { status: 'paid' } }),
    ).resolves.toMatchObject({ count: 3 });
  });

  it('gives each type as JSON data, and fails for a number that is not exact', async () => {
    await db.collection<Stored>('tessere_kinds').insertOne({
      _id: 1,
      long: Long.fromString('9007199254740991'),
      decimal: Decimal128.fromString('0.10'),
      at: new Date('2026-11-23T10:00:00.123Z'),
      key: new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
      bytes: new Binary(Buffer.from('hi')),
      nested: { list: [1, 'a', null] },
    });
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
    await db.collection<Stored>('tessere_kinds').insertOne({ _id: 2, long: Long.fromString('9007199254740993') });
    await expect(
      failure(connector, { collection: 'tessere_kinds', operation: 'find', filter: { _id: 2 } }),
    ).resolves.toMatchObject({ code: 'MONGODB_UNSAFE_NUMBER', field: 'long' });
  });

  it('refuses a write on a readOnly connector, and a collection that does not exist', async () => {
    const { connector } = connectorOf({ readOnly: true });
    await expect(
      failure(connector, { collection: 'tessere_orders', operation: 'deleteMany', filter: {} }),
    ).resolves.toMatchObject({ code: 'MONGODB_READ_ONLY' });
    await expect(failure(connector, { collection: 'tessere_nothing', operation: 'find' })).resolves.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
    });
    expect(await db.collection<Stored>('tessere_orders').countDocuments()).toBe(3);
  });

  it('gives MongoDB its errors of a query', async () => {
    const { connector } = connectorOf();
    await expect(
      failure(connector, { collection: 'tessere_orders', operation: 'find', filter: { total: { $eqq: 1 } } }),
    ).resolves.toMatchObject({ code: 'MONGODB_INVALID_QUERY', message: expect.stringContaining('$eqq') as unknown });
  });
});
