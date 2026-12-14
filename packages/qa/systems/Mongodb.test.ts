import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { MongodbConnector, MongodbQuery } from '@tessere/connector-mongodb';
import type { MongodbConnectorConfig, MongodbConnectorRequest } from '@tessere/connector-mongodb';
import { DATABASE, HOST, portOf, startService, USERS } from './Systems';

jest.setTimeout(60_000);

// The MongoDB connector against MongoDB itself (NFR-024): signing in, the
// types that the server compares and gives, what it counts, refuses and
// stops, and what happens to many requests at once. mongodb.js makes the
// collections, the unique index and the users.

const address = `mongodb://${HOST}:${String(portOf('mongodb'))}`;
// The users are users of the database the tests use, which the uri names.
const uri = `${address}/${DATABASE}`;
const { user, password } = USERS.mongodb;

// A beekeeper's hives: one for each name, which the unique index sees to,
// and the weighings of each, with their days as dates and their weights as
// decimals.
const SCRIPT = `Service
  name = "Hives in MongoDB"

  Config
    port = %env(PORT)%
    mongodb_uri = %env(MONGODB_URI)%
    mongodb_password = %secret(MONGODB_PASSWORD)%

  MongodbConnector(apiary)
    Config
      uri = {{ config.mongodb_uri }}
      database = "${DATABASE}"
      user = "${user}"
      password = {{ config.mongodb_password }}

    Queries
      Query(add-hive)
        collection = "hives"
        operation = "updateOne"
        upsert = true
        filter
          name = ":name"
        update
          "$setOnInsert"
            site = ":site"

      Query(weigh)
        collection = "hives"
        operation = "findOneAndUpdate"
        filter
          _id
            "$oid" = ":id"
        update
          "$push"
            weighings
              day
                "$date" = ":day"
              kilos
                "$numberDecimal" = ":kilos"

      Query(hive)
        collection = "hives"
        operation = "find"
        filter
          _id
            "$oid" = ":id"

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "${HOST}"

    Routes
      Route(add)
        method = "POST"
        path = "/hives"

        Handlers
          Handler
            Workflow(@add)
              params
                name = {{ request.body?.name }}
                site = {{ request.body?.site }}

            Responders
              Responder(added)
                condition = {{ workflow.id !== null }}
                statusCode = 201
                body = {{ workflow }}
              Responder(taken)
                statusCode = 409

      Route(weigh)
        method = "POST"
        path = "/hives/{id}/weighings"

        Handlers
          Handler
            Workflow(@weigh)
              params
                id = {{ request.params.id }}
                day = {{ request.body?.day }}
                kilos = {{ request.body?.kilos }}

            Responders
              Responder(weighed)
                condition = {{ workflow.weighings > 0 }}
                body = {{ workflow }}
              Responder(unknown)
                statusCode = 404

      Route(hive)
        method = "GET"
        path = "/hives/{id}"

        Handlers
          Handler
            Workflow(@get)
              params
                id = {{ request.params.id }}

            Responders
              Responder(found)
                condition = {{ workflow.hive !== null }}
                body = {{ workflow.hive }}
              Responder(unknown)
                statusCode = 404

  Workflow(add)
    Params
      name: string
      site: string

    Result
      id: string
        nullable = true

      resolver = {{ ({ id: state.added.insertedId }) }}

    Steps
      ConnectorStep(added)
        connector = @apiary
        options
          query = @add-hive
          params
            name = {{ params.name }}
            site = {{ params.site }}

  Workflow(weigh)
    Params
      id: string
      day: string
      kilos: number

    Result
      weighings: integer

      resolver = {{ ({ weighings: state.weighed.document?.weighings.length ?? 0 }) }}

    Steps
      ConnectorStep(weighed)
        connector = @apiary
        options
          query = @weigh
          params
            id = {{ params.id }}
            day = {{ params.day }}
            kilos = {{ params.kilos }}

  Workflow(get)
    Params
      id: string

    Result
      hive: any

      resolver = {{ ({ hive: state.hive.document }) }}

    Steps
      ConnectorStep(hive)
        connector = @apiary
        options
          query = @hive
          params
            id = {{ params.id }}
`;

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

function connect(config: MongodbConnectorConfig = {}, queries: MongodbQuery[] = []): MongodbConnector {
  const connector = new MongodbConnector(
    'mongo',
    undefined,
    { uri, database: DATABASE, user, password, timeout: 10_000, ...config },
    queries,
    { emit: () => undefined },
  );
  closing.push(() => connector.close());
  return connector;
}

// Runs an operation on the collection `things`.
function things(connector: MongodbConnector) {
  return (operation: string, rest: Omit<MongodbConnectorRequest, 'collection' | 'operation'> = {}) =>
    connector.do({ collection: 'things', operation, ...rest });
}

const ID: unknown = expect.stringMatching(/^[0-9a-f]{24}$/);

describe('MongoDB', () => {
  it('keeps what a script is sent over HTTP, and gives it back', async () => {
    const service = await startService(SCRIPT, { MONGODB_URI: uri, MONGODB_PASSWORD: password });
    closing.push(() => service.close());

    // Ten at once for one name: one upsert inserts, and the others, whose
    // insert the unique index refuses, find its hive instead.
    const all = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        service.call('POST', '/hives', { name: 'Linden', site: `orchard ${String(index)}` }),
      ),
    );
    const added = all.filter(({ status }) => status === 201);
    expect(added).toEqual([{ status: 201, body: { id: ID } }]);
    expect(all.filter(({ status }) => status === 409)).toHaveLength(9);
    const { id } = added[0]?.body as { id: string };

    expect(await service.call('POST', `/hives/${id}/weighings`, { day: '2027-05-04', kilos: 31.4 })).toEqual({
      status: 200,
      body: { weighings: 1 },
    });
    expect(await service.call('POST', `/hives/${'f'.repeat(24)}/weighings`, { day: '2027-05-04', kilos: 1 })).toEqual({
      status: 404,
    });
    expect(await service.call('GET', `/hives/${id}`)).toEqual({
      status: 200,
      body: {
        _id: id,
        name: 'Linden',
        site: expect.stringMatching(/^orchard \d$/) as unknown,
        weighings: [{ day: '2027-05-04T00:00:00.000Z', kilos: 31.4 }],
      },
    });
  });

  it('signs a user in with the database that the uri names, and refuses a right that the user lacks', async () => {
    const count = { collection: 'types', operation: 'count' };
    expect(await connect().do(count)).toMatchObject({ count: 2 });
    await expect(connect({ password: 'wrong' }).do(count)).rejects.toMatchObject({
      code: 'MONGODB_CONNECTION',
      serverCode: 18,
    });
    // Without that database, MongoDB looks for the user in admin.
    await expect(connect({ uri: address }).do(count)).rejects.toMatchObject({
      code: 'MONGODB_CONNECTION',
      serverCode: 18,
    });

    const reader = connect({ user: 'reader' });
    expect(await reader.do(count)).toMatchObject({ count: 2 });
    await expect(things(reader)('deleteMany', { filter: { code: 'nothing' } })).rejects.toMatchObject({
      code: 'MONGODB_PERMISSION',
      serverCode: 13,
    });
  });

  it('checks at the start that a collection is there, and not the operators of a query', async () => {
    const missing = new MongodbQuery('misspelt', { collection: 'thinks', operation: 'find' });
    await expect(connect({}, [missing]).checkQueries()).rejects.toMatchObject({
      code: 'MONGODB_INVALID_QUERY',
      query: 'misspelt',
    });

    const query = new MongodbQuery('operator', { collection: 'things', operation: 'find', filter: { n: { $gtt: 1 } } });
    const connector = connect({}, [query]);
    await connector.checkQueries();
    await expect(connector.do({ query })).rejects.toMatchObject({ code: 'MONGODB_INVALID_QUERY' });

    // What the check is for: MongoDB makes a misspelt collection.
    const made = { collection: 'made-by-mistake', operation: 'insertOne', document: { n: 1 } };
    await expect(connect().do(made)).rejects.toMatchObject({ code: 'MONGODB_INVALID_QUERY' });
    expect(await connect({ verify: false }).do(made)).toMatchObject({ count: 1 });
    expect(await connect().do({ collection: 'made-by-mistake', operation: 'count' })).toMatchObject({ count: 1 });
  });

  it('finds an id and a date by their types, and nothing by their text', async () => {
    const run = things(connect());
    const { insertedId: id } = await run('insertOne', {
      document: { code: 'dated', at: { $date: '2027-02-01T10:00:00Z' } },
    });
    expect(id).toEqual(ID);

    const byId = (_id: unknown) => run('find', { filter: { _id }, params: { id } });
    expect(await byId({ $oid: ':id' })).toMatchObject({ count: 1, document: { _id: id, code: 'dated' } });
    expect(await byId(':id')).toMatchObject({ count: 0, document: null });

    const since = (from: unknown) =>
      run('find', { filter: { code: 'dated', at: { $gte: from } }, params: { from: '2027-01-15' } });
    expect(await since({ $date: ':from' })).toMatchObject({
      count: 1,
      document: { at: '2027-02-01T10:00:00.000Z' },
    });
    expect(await since(':from')).toMatchObject({ count: 0 });
  });

  it('stores each value as the type that it is sent as', async () => {
    const run = things(connect());
    await run('insertOne', {
      document: ':thing',
      params: { thing: { code: 'sent', at: '2027-01-01T10:00:00Z', whole: 5, part: 12.5, large: 3_000_000_000 } },
    });
    await run('updateOne', {
      filter: { code: 'sent' },
      update: { $set: { day: { $date: ':day' }, price: { $numberDecimal: ':price' }, long: { $numberLong: ':long' } } },
      params: { day: '2027-01-01', price: 19.99, long: 5 },
    });
    const fields = ['at', 'whole', 'part', 'large', 'day', 'price', 'long'];
    const types = Object.fromEntries(fields.map((field) => [field, { $type: `$${field}` }]));
    const { document } = await run('aggregate', {
      pipeline: [{ $match: { code: 'sent' } }, { $project: { _id: 0, ...types } }],
    });
    // A date within a value that is a parameter as a whole stays text.
    expect(document).toEqual({
      at: 'string',
      whole: 'int',
      part: 'double',
      large: 'double',
      day: 'date',
      price: 'decimal',
      long: 'long',
    });
  });

  it('gives each type as JSON, and fails for a number that JSON would round', async () => {
    const connector = connect();
    const read = (_id: string, projection?: object) =>
      connector.do({ collection: 'types', operation: 'find', filter: { _id }, projection });
    expect((await read('all')).document).toEqual({
      _id: 'all',
      objectId: '6b203ab69b213aef561f71be',
      date: '2027-01-01T10:00:00.120Z',
      int: 7,
      long: 9_007_199_254_740_991,
      double: 2.5,
      decimal: 12.5,
      uuid: '0f8fad5b-d9cb-469f-a165-70867728950e',
      bytes: 'AQID',
      regex: { $regularExpression: { pattern: '^a', options: 'i' } },
      timestamp: { $timestamp: { t: 1, i: 2 } },
      none: null,
      list: ['6b203ab69b213aef561f71be', { day: '2027-01-01T00:00:00.000Z' }],
    });

    await expect(read('beyond', { long: 1 })).rejects.toMatchObject({ code: 'MONGODB_UNSAFE_NUMBER', field: 'long' });
    await expect(read('beyond', { decimal: 1 })).rejects.toMatchObject({
      code: 'MONGODB_UNSAFE_NUMBER',
      field: 'decimal',
    });
    const texts = await read('beyond', { long: { $toString: '$long' }, decimal: { $toString: '$decimal' } });
    expect(texts.document).toEqual({ _id: 'beyond', long: '9007199254740993', decimal: '0.1234567890123456789' });
  });

  it('counts what an update matched or inserted, and gives the document as the update left it', async () => {
    const run = things(connect());
    const upsert = { filter: { code: 'up' }, update: { $setOnInsert: { n: 9 } }, upsert: true };
    expect(await run('updateOne', upsert)).toMatchObject({ count: 1, insertedId: ID, document: null });
    // It matches now, and changes nothing.
    expect(await run('updateOne', upsert)).toMatchObject({ count: 1, insertedId: null });
    expect(await run('updateOne', { ...upsert, filter: { code: 'down' }, upsert: false })).toMatchObject({ count: 0 });

    const increase = { update: { $inc: { n: 1 } }, upsert: true };
    expect(await run('findOneAndUpdate', { ...increase, filter: { code: 'up' } })).toMatchObject({
      count: 1,
      document: { code: 'up', n: 10 },
      insertedId: null,
    });
    const { document, insertedId } = await run('findOneAndUpdate', { ...increase, filter: { code: 'new' } });
    expect(document).toEqual({ _id: insertedId, code: 'new', n: 1 });
  });

  it('refuses what an index or a validator does, and keeps the documents of insertMany before it', async () => {
    const connector = connect();
    const run = things(connector);
    await run('insertOne', { document: { code: 'taken' } });
    const duplicate = { code: 'MONGODB_CONSTRAINT', serverCode: 11000, index: 'code_1', keys: ['code'] };
    await expect(run('insertOne', { document: { code: 'taken' } })).rejects.toMatchObject(duplicate);

    const documents = [{ code: 'many 1' }, { code: 'taken' }, { code: 'many 2' }];
    await expect(run('insertMany', { documents: ':all', params: { all: documents } })).rejects.toMatchObject({
      ...duplicate,
      message: expect.stringContaining('after 1 documents were inserted') as unknown,
    });
    expect(await run('find', { filter: { code: { $in: ['many 1', 'many 2'] } } })).toMatchObject({
      count: 1,
      document: { code: 'many 1' },
    });

    await expect(
      connector.do({ collection: 'strict', operation: 'insertOne', document: { title: 'no name' } }),
    ).rejects.toMatchObject({ code: 'MONGODB_CONSTRAINT', serverCode: 121 });
  });

  it('stops at maxDocuments, and has MongoDB stop a write that takes longer than the timeout', async () => {
    const run = things(connect());
    const documents = Array.from({ length: 300 }, (_, n) => ({ code: `slow ${String(n)}`, slow: true, n }));
    await run('insertMany', { documents: ':all', params: { all: documents } });
    await expect(things(connect({ maxDocuments: 2 }))('find', { filter: { slow: true } })).rejects.toMatchObject({
      code: 'MONGODB_TOO_MANY_DOCUMENTS',
    });

    // Work of many seconds in all: half a million additions for each document.
    const sum = { $reduce: { input: { $range: [0, 500_000] }, initialValue: 0, in: { $add: ['$$value', '$n'] } } };
    const slow = things(connect({ timeout: 1000 }));
    await expect(slow('updateMany', { filter: { slow: true }, update: [{ $set: { sum } }] })).rejects.toMatchObject({
      code: 'MONGODB_TIMEOUT',
    });

    // The connector stopped waiting. MongoDB stopped the write too: it left
    // documents as they were, and changes no more of them.
    const changed = async () => (await run('count', { filter: { slow: true, sum: { $exists: true } } })).count;
    await sleep(1500);
    const then = await changed();
    expect(then).toBeLessThan(documents.length);
    await sleep(1000);
    expect(await changed()).toBe(then);
  });
});
