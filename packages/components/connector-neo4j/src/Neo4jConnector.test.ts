import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import { Neo4jConnectorConfigError, Neo4jConnectorError, Neo4jQueryError } from './Errors';
import { Neo4jConnector } from './Neo4jConnector';
import type { Neo4jConnectorRequest } from './Neo4jConnector';
import { Neo4jQuery } from './Neo4jQuery';

// The connector with the real driver, neo4j-driver-lite, against a stand-in
// for Neo4j's server: a server of the test's own that speaks Bolt 5.8, with
// its handshake, its chunked messages and their encoding, PackStream. It
// records each message the driver sends, and answers each query as the test
// scripts it, as Neo4j would. So these tests show what the connector sends,
// and what it makes of the driver's records, errors, timeouts and lost
// connections, without Neo4j. Values.test.ts converts every type on its own.

// ---------------------------------------------------------------- PackStream

// A structure of PackStream: a node, a date, or a message.
class Struct {
  constructor(
    readonly signature: number,
    readonly fields: readonly Value[],
  ) {}
}

// A value as the stand-in writes and reads it: a bigint is an integer, a
// number a float.
type Value =
  null | boolean | number | bigint | string | Uint8Array | Struct | readonly Value[] | { [key: string]: Value };

function size(length: number, tiny: number, markers: readonly [number, number, number]): Buffer {
  if (length < 16 && tiny >= 0) {
    return Buffer.from([tiny | length]);
  }
  if (length < 0x100) {
    return Buffer.from([markers[0], length]);
  }
  if (length < 0x10000) {
    const buffer = Buffer.from([markers[1], 0, 0]);
    buffer.writeUInt16BE(length, 1);
    return buffer;
  }
  const buffer = Buffer.from([markers[2], 0, 0, 0, 0]);
  buffer.writeUInt32BE(length, 1);
  return buffer;
}

function pack(value: Value): Buffer {
  if (value === null) {
    return Buffer.from([0xc0]);
  }
  if (typeof value === 'boolean') {
    return Buffer.from([value ? 0xc3 : 0xc2]);
  }
  if (typeof value === 'number') {
    const buffer = Buffer.alloc(9);
    buffer[0] = 0xc1;
    buffer.writeDoubleBE(value, 1);
    return buffer;
  }
  if (typeof value === 'bigint') {
    if (value >= -16n && value <= 127n) {
      return Buffer.from([Number(BigInt.asUintN(8, value))]);
    }
    const buffer = Buffer.alloc(9);
    buffer[0] = 0xcb;
    buffer.writeBigInt64BE(value, 1);
    return buffer;
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([size(bytes.length, 0x80, [0xd0, 0xd1, 0xd2]), bytes]);
  }
  if (value instanceof Uint8Array) {
    return Buffer.concat([size(value.length, -1, [0xcc, 0xcd, 0xce]), value]);
  }
  if (value instanceof Struct) {
    return Buffer.concat([Buffer.from([0xb0 | value.fields.length, value.signature]), ...value.fields.map(pack)]);
  }
  if (Array.isArray(value)) {
    const items = value as readonly Value[];
    return Buffer.concat([size(items.length, 0x90, [0xd4, 0xd5, 0xd6]), ...items.map(pack)]);
  }
  const entries = Object.entries(value as Record<string, Value>);
  return Buffer.concat([
    size(entries.length, 0xa0, [0xd8, 0xd9, 0xda]),
    ...entries.flatMap(([key, item]) => [pack(key), pack(item)]),
  ]);
}

// Reads one value of `buffer` from `at`.
function unpack(buffer: Buffer, at: number): { value: Value; next: number } {
  const marker = buffer[at] ?? 0;
  const after = at + 1;
  const many = (count: number, from: number, read: (from: number) => { next: number }): number => {
    let next = from;
    for (let index = 0; index < count; index += 1) {
      next = read(next).next;
    }
    return next;
  };
  const list = (count: number, from: number): { value: Value; next: number } => {
    const items: Value[] = [];
    const next = many(count, from, (position) => {
      const item = unpack(buffer, position);
      items.push(item.value);
      return item;
    });
    return { value: items, next };
  };
  const map = (count: number, from: number): { value: Value; next: number } => {
    const entries: Record<string, Value> = {};
    const next = many(count, from, (position) => {
      const key = unpack(buffer, position);
      const item = unpack(buffer, key.next);
      entries[key.value as string] = item.value;
      return item;
    });
    return { value: entries, next };
  };
  const text = (length: number, from: number): { value: Value; next: number } => ({
    value: buffer.toString('utf8', from, from + length),
    next: from + length,
  });
  if (marker <= 0x7f) {
    return { value: BigInt(marker), next: after };
  }
  if (marker >= 0xf0) {
    return { value: BigInt(marker - 0x100), next: after };
  }
  if (marker >= 0x80 && marker <= 0x8f) {
    return text(marker & 0x0f, after);
  }
  if (marker >= 0x90 && marker <= 0x9f) {
    return list(marker & 0x0f, after);
  }
  if (marker >= 0xa0 && marker <= 0xaf) {
    return map(marker & 0x0f, after);
  }
  if (marker >= 0xb0 && marker <= 0xbf) {
    const signature = buffer[after] ?? 0;
    const fields = list(marker & 0x0f, after + 1);
    return { value: new Struct(signature, fields.value as Value[]), next: fields.next };
  }
  switch (marker) {
    case 0xc0:
      return { value: null, next: after };
    case 0xc1:
      return { value: buffer.readDoubleBE(after), next: after + 8 };
    case 0xc2:
      return { value: false, next: after };
    case 0xc3:
      return { value: true, next: after };
    case 0xc8:
      return { value: BigInt(buffer.readInt8(after)), next: after + 1 };
    case 0xc9:
      return { value: BigInt(buffer.readInt16BE(after)), next: after + 2 };
    case 0xca:
      return { value: BigInt(buffer.readInt32BE(after)), next: after + 4 };
    case 0xcb:
      return { value: buffer.readBigInt64BE(after), next: after + 8 };
    case 0xcc:
      return {
        value: buffer.subarray(after + 1, after + 1 + (buffer[after] ?? 0)),
        next: after + 1 + (buffer[after] ?? 0),
      };
    case 0xd0:
      return text(buffer[after] ?? 0, after + 1);
    case 0xd1:
      return text(buffer.readUInt16BE(after), after + 2);
    case 0xd2:
      return text(buffer.readUInt32BE(after), after + 4);
    case 0xd4:
      return list(buffer[after] ?? 0, after + 1);
    case 0xd5:
      return list(buffer.readUInt16BE(after), after + 2);
    case 0xd8:
      return map(buffer[after] ?? 0, after + 1);
    case 0xd9:
      return map(buffer.readUInt16BE(after), after + 2);
    default:
      throw new Error(`The stand-in can't read the marker 0x${marker.toString(16)}`);
  }
}

// A message, written in chunks, and ended with an empty one.
function frame(message: Struct): Buffer {
  const data = pack(message);
  const chunks: Buffer[] = [];
  for (let at = 0; at < data.length; at += 0xffff) {
    const chunk = data.subarray(at, at + 0xffff);
    const header = Buffer.alloc(2);
    header.writeUInt16BE(chunk.length);
    chunks.push(header, chunk);
  }
  return Buffer.concat([...chunks, Buffer.from([0, 0])]);
}

// The values Neo4j sends, as the tests write them.
const bolt = {
  node: (id: bigint, labels: string[], properties: Record<string, Value>): Struct =>
    new Struct(0x4e, [id, labels, properties, `4:db:${String(id)}`]),
  relationship: (id: bigint, start: bigint, end: bigint, type: string, properties: Record<string, Value>): Struct =>
    new Struct(0x52, [
      id,
      start,
      end,
      type,
      properties,
      `5:db:${String(id)}`,
      `4:db:${String(start)}`,
      `4:db:${String(end)}`,
    ]),
  date: (days: bigint): Struct => new Struct(0x44, [days]),
  dateTimeZoneId: (seconds: bigint, nanos: bigint, zone: string): Struct => new Struct(0x69, [seconds, nanos, zone]),
};

// ------------------------------------------------------------- The stand-in

const MESSAGES: Readonly<Record<number, string>> = {
  0x01: 'HELLO',
  0x02: 'GOODBYE',
  0x0f: 'RESET',
  0x10: 'RUN',
  0x11: 'BEGIN',
  0x12: 'COMMIT',
  0x13: 'ROLLBACK',
  0x2f: 'DISCARD',
  0x3f: 'PULL',
  0x54: 'TELEMETRY',
  0x66: 'ROUTE',
  0x6a: 'LOGON',
  0x6b: 'LOGOFF',
};

const SUCCESS = 0x70;
const RECORD = 0x71;
const IGNORED = 0x7e;
const FAILURE = 0x7f;

type Failure = { readonly code: string; readonly message: string; readonly gqlStatus?: string };

type Notification = {
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly severity: string;
};

// What the stand-in gives for a query: its records, or a failure; or it
// never answers, or closes the connection.
type Answer =
  | {
      readonly fields?: readonly string[];
      readonly records?: readonly (readonly Value[])[];
      readonly type?: string | null;
      readonly stats?: Readonly<Record<string, bigint>>;
      readonly notifications?: readonly Notification[];
    }
  | { readonly failure: Failure }
  | { readonly hang: true }
  | { readonly close: true };

type Message = { readonly name: string; readonly fields: readonly Value[] };

type Pending = { records: readonly (readonly Value[])[]; done: Record<string, Value> };

// What a query writes, by its words: what the stand-in plans it as, unless
// the test says.
function typeOf(query: string): string {
  return /\b(?:CREATE|MERGE|SET|DELETE|REMOVE)\b/i.test(query) ? 'rw' : 'r';
}

class FakeNeo4j {
  // Every message, in the order they came.
  readonly messages: Message[] = [];
  // The password LOGON must give, if any.
  password: string | undefined;
  // The databases it has, if not every one that is named.
  databases: readonly string[] | undefined;
  // The answer to a query that runs, by its text; to EXPLAIN, `plan`.
  answer: (query: string, params: Record<string, Value>) => Answer = () => ({});
  plan: (query: string) => Answer = (query) => ({ type: typeOf(query) });
  // What COMMIT does: succeed, fail, or close the connection.
  commit: (count: number) => 'ok' | 'close' | { readonly failure: Failure } = () => 'ok';
  commits = 0;
  private readonly server: Server = createServer((socket) => {
    this.serve(socket);
  });
  private readonly sockets = new Set<Socket>();

  async start(scheme = 'bolt'): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `${scheme}://127.0.0.1:${String(this.port())}`;
  }

  // The connections still open.
  open(): number {
    return this.sockets.size;
  }

  port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    if (this.server.listening) {
      await new Promise<void>((resolve) => {
        this.server.close(() => {
          resolve();
        });
      });
    }
  }

  // The messages of one name.
  named(name: string): Message[] {
    return this.messages.filter((message) => message.name === name);
  }

  // The queries that ran, without the checks.
  runs(): string[] {
    return this.named('RUN')
      .map(({ fields }) => fields[0] as string)
      .filter((query) => !query.startsWith('EXPLAIN '));
  }

  // Neo4j's failure for a database it doesn't have, if the extra map of a
  // message names one.
  private missing(extra: Value | undefined): Failure | undefined {
    const db = (extra as Record<string, Value> | undefined)?.db;
    if (this.databases === undefined || typeof db !== 'string' || this.databases.includes(db)) {
      return undefined;
    }
    return {
      code: 'Neo.ClientError.Database.DatabaseNotFound',
      message: `Database does not exist. Database name: '${db}'.`,
      gqlStatus: '22N51',
    };
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    let shaken = false;
    let message: Buffer[] = [];
    // After a failure, Neo4j ignores what comes until RESET; after a hang,
    // the stand-in answers nothing more.
    const state = { failed: false, hung: false, stream: undefined as Pending | undefined };
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      if (!shaken) {
        if (pending.length < 20) {
          return;
        }
        pending = pending.subarray(20);
        shaken = true;
        // Bolt 5.8.
        socket.write(Buffer.from([0, 0, 8, 5]));
      }
      while (pending.length >= 2) {
        const length = pending.readUInt16BE(0);
        if (pending.length < 2 + length) {
          return;
        }
        if (length === 0) {
          const whole = Buffer.concat(message);
          message = [];
          pending = pending.subarray(2);
          const { value } = unpack(whole, 0);
          if (value instanceof Struct) {
            this.handle(socket, value, state);
          }
          continue;
        }
        message.push(pending.subarray(2, 2 + length));
        pending = pending.subarray(2 + length);
      }
    });
  }

  private handle(
    socket: Socket,
    request: Struct,
    state: { failed: boolean; hung: boolean; stream: Pending | undefined },
  ): void {
    const name = MESSAGES[request.signature] ?? `0x${request.signature.toString(16)}`;
    this.messages.push({ name, fields: request.fields });
    if (state.hung) {
      return;
    }
    const reply = (signature: number, fields: Value[]): void => {
      socket.write(frame(new Struct(signature, fields)));
    };
    const fail = (failure: Failure): void => {
      state.failed = true;
      reply(FAILURE, [
        {
          neo4j_code: failure.code,
          message: failure.message,
          gql_status: failure.gqlStatus ?? '50N42',
          description: 'error: general processing exception',
          diagnostic_record: { OPERATION: '', OPERATION_CODE: '0', CURRENT_SCHEMA: '/' },
        },
      ]);
    };
    if (name === 'RESET') {
      state.failed = false;
      state.stream = undefined;
      reply(SUCCESS, [{}]);
      return;
    }
    if (name === 'GOODBYE') {
      socket.end();
      return;
    }
    if (state.failed) {
      reply(IGNORED, []);
      return;
    }
    switch (name) {
      case 'HELLO':
        reply(SUCCESS, [{ server: 'Neo4j/5.26.0', connection_id: 'bolt-1', hints: {} }]);
        return;
      case 'LOGON': {
        const auth = request.fields[0] as Record<string, Value>;
        if (this.password !== undefined && auth.credentials !== this.password) {
          fail({
            code: 'Neo.ClientError.Security.Unauthorized',
            message: 'The client is unauthorized due to authentication failure.',
          });
          return;
        }
        reply(SUCCESS, [{}]);
        return;
      }
      case 'ROUTE': {
        const address = `127.0.0.1:${String(this.port())}`;
        reply(SUCCESS, [
          {
            rt: {
              ttl: 300n,
              db: 'neo4j',
              servers: [
                { addresses: [address], role: 'WRITE' },
                { addresses: [address], role: 'READ' },
                { addresses: [address], role: 'ROUTE' },
              ],
            },
          },
        ]);
        return;
      }
      case 'BEGIN': {
        const missing = this.missing(request.fields[0]);
        if (missing !== undefined) {
          fail(missing);
          return;
        }
        reply(SUCCESS, [{}]);
        return;
      }
      case 'LOGOFF':
      case 'TELEMETRY':
        reply(SUCCESS, [{}]);
        return;
      case 'ROLLBACK':
        state.stream = undefined;
        reply(SUCCESS, [{}]);
        return;
      case 'COMMIT': {
        this.commits += 1;
        const outcome = this.commit(this.commits);
        if (outcome === 'close') {
          socket.destroy();
          return;
        }
        if (outcome !== 'ok') {
          fail(outcome.failure);
          return;
        }
        reply(SUCCESS, [{ bookmark: `bm-${String(this.commits)}` }]);
        return;
      }
      case 'RUN': {
        const query = request.fields[0] as string;
        const params = (request.fields[1] ?? {}) as Record<string, Value>;
        const missing = this.missing(request.fields[2]);
        if (missing !== undefined) {
          fail(missing);
          return;
        }
        const answer = query.startsWith('EXPLAIN ') ? this.plan(query.slice(8)) : this.answer(query, params);
        if ('hang' in answer) {
          state.hung = true;
          return;
        }
        if ('close' in answer) {
          socket.destroy();
          return;
        }
        if ('failure' in answer) {
          fail(answer.failure);
          return;
        }
        state.stream = {
          records: answer.records ?? [],
          done: {
            type: answer.type === undefined ? typeOf(query) : answer.type,
            stats: { ...(answer.stats ?? {}) },
            notifications: (answer.notifications ?? []).map((notification) => ({
              ...notification,
              category: 'GENERIC',
            })),
            db: 'neo4j',
            t_last: 0n,
          },
        };
        reply(SUCCESS, [{ fields: [...(answer.fields ?? [])], t_first: 0n, qid: 0n }]);
        return;
      }
      case 'PULL':
      case 'DISCARD': {
        const stream = state.stream ?? { records: [], done: {} };
        const extra = (request.fields[0] ?? {}) as Record<string, Value>;
        const n = typeof extra.n === 'bigint' && extra.n >= 0n ? Number(extra.n) : Number.POSITIVE_INFINITY;
        const sent = name === 'PULL' ? stream.records.slice(0, n) : [];
        for (const record of sent) {
          reply(RECORD, [[...record]]);
        }
        const rest = name === 'PULL' ? stream.records.slice(sent.length) : [];
        if (rest.length > 0) {
          state.stream = { records: rest, done: stream.done };
          reply(SUCCESS, [{ has_more: true }]);
          return;
        }
        state.stream = undefined;
        reply(SUCCESS, [stream.done]);
        return;
      }
      default:
        reply(SUCCESS, [{}]);
    }
  }
}

// ------------------------------------------------------------------- Tests

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }

  named(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

let fake: FakeNeo4j;
let uri: string;
let events: Events;
const connectors: Neo4jConnector[] = [];

const customer = new Neo4jQuery(
  'customer',
  'A customer',
  'MATCH (c:Customer {id: $id}) RETURN c.id AS id, c.name AS name',
);
const addPurchase = new Neo4jQuery(
  'add-purchase',
  undefined,
  'MATCH (c:Customer {id: $customer}) MATCH (p:Product {sku: $sku}) MERGE (c)-[b:BOUGHT]->(p) RETURN b.times AS times',
);

function connector(
  config: Record<string, unknown> = {},
  queries = [customer, addPurchase],
  telemetry?: RecordingTelemetry,
): Neo4jConnector {
  const built = new Neo4jConnector(
    'graph',
    'The shop',
    { uri, user: 'neo4j', password: 'secret', ...config },
    queries,
    events,
    telemetry?.handle('Neo4j', 'graph'),
  );
  connectors.push(built);
  return built;
}

async function failure(promise: Promise<unknown>): Promise<Neo4jConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Neo4jConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('It did not fail');
}

// The extra map of each BEGIN.
function begins(): Record<string, Value>[] {
  return fake.named('BEGIN').map(({ fields }) => fields[0] as Record<string, Value>);
}

beforeEach(async () => {
  fake = new FakeNeo4j();
  uri = await fake.start();
  events = new Events();
});

afterEach(async () => {
  await Promise.all(connectors.splice(0).map((built) => built.close()));
  await fake.stop();
});

describe('Neo4jConnector settings', () => {
  it.each<[Record<string, unknown>, string, string]>([
    [{ uri: '' }, 'uri', 'uri is required'],
    [{ uri: 'http://localhost:7474' }, 'uri', 'must start with neo4j://, bolt://'],
    [{ uri: 'bolt+x://localhost' }, 'uri', 'must start with neo4j://, bolt://'],
    [{ uri: 'bolt://user:pw@localhost' }, 'uri', "can't hold a user or a password"],
    [{ uri: 'neo4j://localhost?policy=eu' }, 'uri', 'can hold no path, options after ?'],
    [{ uri: 'neo4j://localhost/db' }, 'uri', 'can hold no path'],
    [{ password: undefined }, 'password', 'takes a user and a password, or neither'],
    [{ user: undefined }, 'user', 'takes a user and a password, or neither'],
    [{ database: '' }, 'database', 'database must be a text'],
    [{ timeout: 0 }, 'timeout', 'timeout must be a whole number of 1 or more'],
    [{ maxRows: 1.5 }, 'maxRows', 'maxRows must be a whole number'],
    [{ retryCount: -1 }, 'retryCount', 'retryCount must be a whole number of 0 or more'],
    [{ readOnly: 'yes' }, 'readOnly', 'readOnly must be true or false'],
  ])('refuses %j', (config, field, message) => {
    let error: unknown;
    try {
      connector(config);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(Neo4jConnectorConfigError);
    expect((error as Neo4jConnectorConfigError).field).toBe(field);
    expect((error as Error).message).toContain(message);
  });

  it('never names a password in an error', () => {
    try {
      connector({ user: undefined, password: 'hunter2' });
    } catch (error) {
      expect((error as Neo4jConnectorConfigError).value).toBeUndefined();
      expect((error as Error).message).not.toContain('hunter2');
    }
    expect(() => connector({ password: '' })).toThrow(Neo4jConnectorConfigError);
  });

  it('takes neither user nor password, and gives its type, id, description and config', async () => {
    const built = connector({ user: undefined, password: undefined }, []);
    await built.checkQueries();
    expect(fake.named('LOGON')[0]?.fields[0]).toEqual({ scheme: 'none' });
    expect(built.getType()).toBe('Neo4jConnector');
    expect(built.getId()).toBe('graph');
    expect(built.getDescription()).toBe('The shop');
    expect(built.getConfig().uri).toBe(uri);
  });

  it("gives a query's id, description and place in the script", () => {
    const source = { file: 'shop.tess', importChain: [], line: 8, column: 4 };
    const query = new Neo4jQuery('one', 'One', 'RETURN 1 AS one', { source });
    expect([query.getId(), query.getDescription(), query.getSource(), customer.getSource()]).toEqual([
      'one',
      'One',
      source,
      undefined,
    ]);
  });
});

describe('Neo4jQuery', () => {
  it('names where its Cypher is wrong', () => {
    expect(() => new Neo4jQuery('bad', undefined, 'MATCH (n)\nWHERE n.id = $0 RETURN n')).toThrow(
      "The query 'bad' can't be run: It uses $0: write each parameter by name, as $id, at line 2, column 14 of its Cypher",
    );
    try {
      new Neo4jQuery('bad', undefined, 'MATCH (n:$($label)) RETURN n');
    } catch (error) {
      expect(error).toBeInstanceOf(Neo4jQueryError);
      expect(error).toMatchObject({ id: 'bad', line: 1, column: 10 });
    }
    expect(customer.getId()).toBe('customer');
    expect(customer.getDescription()).toBe('A customer');
  });
});

describe('Neo4jConnector.checkQueries', () => {
  it('signs in, and has Neo4j plan every query, when the service starts', async () => {
    fake.password = 'secret';
    await connector({ database: 'shop', applicationName: 'shop-service' }).checkQueries();
    expect(fake.named('HELLO')[0]?.fields[0]).toMatchObject({ user_agent: 'shop-service' });
    expect(fake.named('LOGON')[0]?.fields[0]).toEqual({ scheme: 'basic', principal: 'neo4j', credentials: 'secret' });
    const explains = fake.named('RUN').map(({ fields }) => [fields[0], fields[2]]);
    expect(explains).toEqual([
      ['RETURN 1', expect.objectContaining({ db: 'shop', mode: 'r' })],
      [`EXPLAIN ${customer.cypher.text}`, expect.objectContaining({ db: 'shop' })],
      [`EXPLAIN ${addPurchase.cypher.text}`, expect.objectContaining({ db: 'shop' })],
    ]);
    expect(events.named('queries.checked')).toEqual([{ count: 2, duration: expect.any(Number) }]);
  });

  it.each([
    ['without queries', []],
    ['before its queries', [customer, addPurchase]],
  ])('stops the start at a database Neo4j does not have, %s, and closes the driver', async (_, queries) => {
    fake.databases = ['neo4j', 'shop'];
    const error = await failure(connector({ database: 'nope' }, queries).checkQueries());
    expect(error.code).toBe('NEO4J_CONNECTION');
    expect(error.neo4jCode).toBe('Neo.ClientError.Database.DatabaseNotFound');
    expect(error.query).toBeUndefined();
    expect(error.message).toBe("Neo4jConnector 'graph': Neo4j has no database 'nope'");
    expect(fake.runs()).toEqual(['RETURN 1']);
    expect(fake.named('RUN')).toHaveLength(1);
    expect(events.named('queries.checked')).toEqual([]);
    for (let waited = 0; fake.open() > 0 && waited < 2000; waited += 20) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(fake.open()).toBe(0);
    await connector({ database: 'shop' }, queries).checkQueries();
    expect(events.named('queries.checked')).toHaveLength(1);
  });

  it('names the database that the user may not use', async () => {
    fake.answer = (query): Answer =>
      query === 'RETURN 1'
        ? {
            failure: {
              code: 'Neo.ClientError.Security.Forbidden',
              message: "Database access is not allowed for user 'neo4j' with roles [PUBLIC].",
            },
          }
        : {};
    const error = await failure(connector({ database: 'shop' }, []).checkQueries());
    expect(error.code).toBe('NEO4J_PERMISSION');
    expect(error.query).toBeUndefined();
    expect(error.message).toBe(
      "Neo4jConnector 'graph' may not use the database 'shop': Database access is not allowed for user '…' with roles [PUBLIC].",
    );
    expect(fake.named('RUN')).toHaveLength(1);
  });

  it("doesn't take a database that a query's own Cypher names for the connector's", async () => {
    fake.plan = () => ({
      failure: {
        code: 'Neo.ClientError.Database.DatabaseNotFound',
        message: "Database does not exist. Database name: 'archive'.",
      },
    });
    const error = await failure(connector({ database: 'shop' }, [customer]).checkQueries());
    expect(error.code).toBe('NEO4J_CONNECTION');
    expect(error.query).toBe('customer');
    expect(error.message).toContain("the query 'customer'");
    expect(error.message).not.toContain('no database');
  });

  it('checks nothing with verify = false', async () => {
    await connector({ verify: false }).checkQueries();
    expect(fake.messages).toEqual([]);
  });

  it('stops the start at a query Neo4j refuses, naming where it is in the script', async () => {
    const query = new Neo4jQuery('typo', undefined, '\n  MATCH (n) RETRUN n');
    fake.plan = () => ({
      failure: {
        code: 'Neo.ClientError.Statement.SyntaxError',
        message:
          'Invalid input \'RETRUN\': expected ... (line 1, column 19 (offset: 18))\n"EXPLAIN MATCH (n) RETRUN n"\n                  ^',
        gqlStatus: '42001',
      },
    });
    const error = await failure(connector({}, [query]).checkQueries());
    expect(error.code).toBe('NEO4J_INVALID_QUERY');
    expect(error.query).toBe('typo');
    expect(error.neo4jCode).toBe('Neo.ClientError.Statement.SyntaxError');
    expect(error.gqlStatus).toBe('42001');
    expect(error.message).toBe(
      "Neo4jConnector 'graph': the query 'typo' is not valid: Invalid input 'RETRUN': expected ..., at line 2, column 13 of its Cypher",
    );
  });

  it("refuses a query that changes the graph's schema, or neither reads nor writes", async () => {
    const index = new Neo4jQuery('index', undefined, 'CREATE INDEX FOR (c:Customer) ON (c.id)');
    fake.plan = () => ({ type: 's' });
    const error = await failure(connector({}, [index]).checkQueries());
    expect(error.code).toBe('NEO4J_INVALID_QUERY');
    expect(error.message).toContain("it changes the graph's schema");
    fake.plan = () => ({ type: null });
    const other = await failure(connector({}, [index]).checkQueries());
    expect(other.message).toContain('it neither reads nor writes');
  });

  it('reports what Neo4j warns of, but starts', async () => {
    fake.plan = () => ({
      type: 'r',
      notifications: [
        {
          code: 'Neo.ClientNotification.Statement.ParameterNotProvided',
          title: 'No value',
          description: '',
          severity: 'WARNING',
        },
        {
          code: 'Neo.ClientNotification.Statement.UnknownLabelWarning',
          title: 'The provided label is not in the database.',
          description: 'One of the labels in your query is not available in the database',
          severity: 'WARNING',
        },
        {
          code: 'Neo.ClientNotification.Statement.CartesianProduct',
          title: 'Slow',
          description: '',
          severity: 'INFORMATION',
        },
      ],
    });
    await connector({}, [customer]).checkQueries();
    expect(events.named('query.warned')).toEqual([
      {
        query: 'customer',
        notification: 'Neo.ClientNotification.Statement.UnknownLabelWarning',
        message:
          'The provided label is not in the database.: One of the labels in your query is not available in the database',
      },
    ]);
    expect(events.named('queries.checked')).toHaveLength(1);
  });

  it("stops the start when Neo4j refuses the credentials, or can't be reached, and closes the driver", async () => {
    fake.password = 'other';
    const refused = await failure(connector().checkQueries());
    expect(refused.code).toBe('NEO4J_CONNECTION');
    expect(refused.message).toContain("can't check its queries, since Neo4j can't be reached");
    expect(refused.message).toContain('With verify = false, the service starts without checking them');
    await fake.stop();
    const unreachable = await failure(connector({ timeout: 2000 }).checkQueries());
    expect(unreachable.code).toBe('NEO4J_CONNECTION');
  });

  it('stops the start at a query whose check fails otherwise', async () => {
    fake.plan = () => ({ failure: { code: 'Neo.DatabaseError.General.UnknownError', message: "Something 'odd'" } });
    const error = await failure(connector({}, [customer]).checkQueries());
    expect(error.code).toBe('NEO4J_ERROR');
    expect(error.message).toBe("Neo4jConnector 'graph': the query 'customer' is not valid: Something '…'");
  });
});

describe('Neo4jConnector.do', () => {
  it('runs a read in a transaction that reads, with its values apart, and gives its records', async () => {
    fake.answer = () => ({ fields: ['id', 'name'], records: [['c1', 'Ann']], type: 'r' });
    const built = connector({ database: 'shop', timeout: 5000 });
    const response = await built.do({ query: customer, params: { id: 'c1' } });
    expect(response).toEqual({
      rows: [{ id: 'c1', name: 'Ann' }],
      rowCount: 1,
      row: { id: 'c1', name: 'Ann' },
      counters: {
        nodesCreated: 0,
        nodesDeleted: 0,
        relationshipsCreated: 0,
        relationshipsDeleted: 0,
        propertiesSet: 0,
        labelsAdded: 0,
        labelsRemoved: 0,
      },
    });
    const [begin] = begins();
    expect(begin).toMatchObject({ mode: 'r', db: 'shop', tx_metadata: { app: 'tessere', query: 'customer' } });
    expect(Number(begin?.tx_timeout)).toBeGreaterThan(4000);
    expect(Number(begin?.tx_timeout)).toBeLessThanOrEqual(5000);
    const run = fake.named('RUN').at(-1);
    expect(run?.fields.slice(0, 2)).toEqual([customer.cypher.text, { id: 'c1' }]);
    expect(fake.named('PULL').at(-1)?.fields[0]).toMatchObject({ n: 1001n });
    expect(fake.named('COMMIT')).toHaveLength(1);
    expect(events.named('call.completed')).toEqual([{ query: 'customer', rowCount: 1, duration: expect.any(Number) }]);
  });

  it('runs a write in a transaction that writes, sends whole numbers as integers, and gives what it changed', async () => {
    fake.answer = () => ({
      fields: ['times'],
      records: [[1n]],
      type: 'rw',
      stats: { 'relationships-created': 1n, 'properties-set': 2n },
    });
    const built = connector();
    const response = await built.do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } });
    expect(response.row).toEqual({ times: 1 });
    expect(response.counters).toMatchObject({ relationshipsCreated: 1, propertiesSet: 2, nodesCreated: 0 });
    expect(begins()[0]?.mode).toBeUndefined();
    await built.do({
      cypher: 'RETURN $limit AS a, $price AS b, $list AS c',
      params: { limit: 10, price: 9.5, list: [0.5, 1] },
    });
    expect(fake.named('RUN').at(-1)?.fields[1]).toEqual({ limit: 10n, price: 9.5, list: [0.5, 1] });
  });

  it('reads what the connector wrote, with the bookmarks of its commits', async () => {
    const built = connector();
    await built.do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } });
    await built.do({ query: customer, params: { id: 'c1' } });
    expect(begins()[1]?.bookmarks).toEqual(['bm-1']);
  });

  it('checks the Cypher of a step once, and keeps what Neo4j planned it as', async () => {
    const built = connector({}, []);
    const request = { cypher: 'MATCH (p:Product) RETURN count(p) AS products' };
    fake.answer = () => ({ fields: ['products'], records: [[3n]] });
    await built.do(request);
    await built.do(request);
    expect(fake.named('RUN').filter(({ fields }) => (fields[0] as string).startsWith('EXPLAIN '))).toHaveLength(1);
    expect(events.named('call.completed')[0]).toMatchObject({
      cypher: 'MATCH (p:Product) RETURN count(p) AS products',
      rowCount: 1,
    });
  });

  it('converts nodes, times and numbers, and fails at an integer that is not exact', async () => {
    fake.answer = () => ({
      fields: ['c', 'day', 'at'],
      records: [
        [
          bolt.node(1n, ['Customer'], { id: 'c1', points: 120n }),
          bolt.date(20426n),
          bolt.dateTimeZoneId(1764842400n, 0n, 'Europe/Amsterdam'),
        ],
      ],
    });
    const built = connector();
    const response = await built.do({ cypher: 'MATCH (c:Customer) RETURN c, date() AS day, datetime() AS at' });
    expect(response.row).toEqual({
      c: { elementId: '4:db:1', labels: ['Customer'], properties: { id: 'c1', points: 120 } },
      day: '2025-12-04',
      at: '2025-12-04T11:00:00+01:00',
    });
    fake.answer = () => ({ fields: ['serial'], records: [[2n ** 60n]] });
    const error = await failure(built.do({ cypher: 'RETURN 2^60 AS serial' }));
    expect(error.code).toBe('NEO4J_UNSAFE_NUMBER');
    expect(error.column).toBe('serial');
    expect(fake.named('ROLLBACK').length).toBeGreaterThan(0);
  });

  it('gives a ByteArray as Base64 text', async () => {
    fake.answer = () => ({ fields: ['photo'], records: [[Uint8Array.from([0xff, 104, 105])]] });
    const response = await connector().do({ cypher: 'MATCH (h:Hut) RETURN h.photo AS photo' });
    expect(response.row).toEqual({ photo: '/2hp' });
  });

  it('fails at more than maxRows records, and rolls back', async () => {
    fake.answer = () => ({ fields: ['n'], records: [[1n], [2n], [3n]], type: 'rw' });
    const built = connector({ maxRows: 2 });
    const error = await failure(built.do({ cypher: 'UNWIND range(1, 3) AS n CREATE (:N {n: n}) RETURN n' }));
    expect(error.code).toBe('NEO4J_TOO_MANY_ROWS');
    expect(error.message).toBe('The Cypher of the step failed: it gave more than maxRows, 2 records');
    expect(fake.named('PULL')[1]?.fields[0]).toMatchObject({ n: 3n });
    expect(fake.commits).toBe(0);
  });

  it.each<[Neo4jConnectorRequest | undefined, string]>([
    [undefined, 'it must give a query or cypher'],
    [{ query: customer, cypher: 'RETURN 1' }, 'it must give a query or cypher, and only one of them'],
    [{}, 'it must give a query or cypher, and only one of them'],
    [{ query: new Neo4jQuery('customer', undefined, 'RETURN 1') }, "its query is not one of the queries of 'graph'"],
    [{ cypher: ' ' }, 'its cypher must be a query'],
    [{ query: customer }, "its Cypher uses $id, which params doesn't give"],
    [
      { query: customer, params: { id: 'c1', other: 1 } },
      "params gives other, which its Cypher doesn't use; it uses $id",
    ],
    [{ cypher: 'RETURN 1', params: { other: 1 } }, "params gives other, which its Cypher doesn't use"],
    [{ query: customer, params: { id: undefined } }, "params gives no value for id: give null for Cypher's null"],
    [{ query: customer, params: [] as unknown as Record<string, unknown> }, 'its params must be an object'],
    [{ query: customer, params: { id: 'c1' }, extra: 1 } as Neo4jConnectorRequest, "it takes no 'extra'"],
  ])('refuses the request %p before anything is sent', async (request, message) => {
    const error = await failure(connector().do(request as unknown as Neo4jConnectorRequest));
    expect(error.code).toBe('NEO4J_INVALID_REQUEST');
    expect(error.message).toContain(`The request to 'graph' is not valid: ${message}`);
    expect(fake.messages).toEqual([]);
    expect(events.named('call.failed')[0]).toMatchObject({ code: 'NEO4J_INVALID_REQUEST' });
  });

  it('refuses Cypher of a step that it does not run, and a value it can not send', async () => {
    const built = connector();
    const refused = await failure(built.do({ cypher: "LOAD CSV FROM 'https://example.com/x.csv' AS row RETURN row" }));
    expect(refused.code).toBe('NEO4J_INVALID_QUERY');
    expect(refused.message).toContain('It uses LOAD CSV');
    expect(refused.message).toContain('at line 1, column 1 of its Cypher');
    const value = await failure(built.do({ query: customer, params: { id: Number.NaN } }));
    expect(value.code).toBe('NEO4J_INVALID_VALUE');
    expect(value.message).toBe(
      "The query 'customer' failed: the parameter 'id' is a number that isn't finite, which Cypher can't take",
    );
    expect(fake.messages).toEqual([]);
  });

  it('refuses a write on a readOnly connector before it is sent, and reads in transactions that read', async () => {
    const built = connector({ readOnly: true });
    const error = await failure(built.do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } }));
    expect(error.code).toBe('NEO4J_READ_ONLY');
    expect(fake.named('BEGIN')).toEqual([]);
    expect(fake.named('RUN')[0]?.fields[2]).toMatchObject({ mode: 'r' });
    await built.do({ query: customer, params: { id: 'c1' } });
    expect(begins()[0]?.mode).toBe('r');
  });

  it.each<[Failure, string, string]>([
    [
      {
        code: 'Neo.ClientError.Schema.ConstraintValidationFailed',
        message: "Node(42) already exists with label `Customer` and property `email` = 'ann@example.com'",
        gqlStatus: '22N41',
      },
      'NEO4J_CONSTRAINT',
      "Node(42) already exists with label `Customer` and property `email` = '…'",
    ],
    [
      { code: 'Neo.ClientError.Statement.TypeError', message: 'Expected "abc" to be a number' },
      'NEO4J_INVALID_VALUE',
      'Expected "…" to be a number',
    ],
    [
      { code: 'Neo.ClientError.Security.Forbidden', message: 'Write operations are not allowed' },
      'NEO4J_PERMISSION',
      'Write operations are not allowed',
    ],
    [
      { code: 'Neo.ClientError.Statement.AccessMode', message: 'Writing in read access mode not allowed' },
      'NEO4J_READ_ONLY',
      'Writing in read access mode not allowed',
    ],
    [{ code: 'Neo.TransientError.Transaction.DeadlockDetected', message: 'Deadlock' }, 'NEO4J_CONFLICT', 'Deadlock'],
    [
      { code: 'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration', message: 'Timed out' },
      'NEO4J_TIMEOUT',
      'it took longer than its timeout, and Neo4j stopped it',
    ],
    [{ code: 'Neo.ClientError.Database.DatabaseNotFound', message: 'No database' }, 'NEO4J_CONNECTION', 'No database'],
    [
      { code: 'Neo.ClientError.Statement.SemanticError', message: 'Variable `x` not defined' },
      'NEO4J_INVALID_QUERY',
      'Variable `x` not defined',
    ],
    [{ code: 'Neo.DatabaseError.General.UnknownError', message: 'Odd' }, 'NEO4J_ERROR', 'Odd'],
  ])('fails with %j as the connector code', async (error, code, message) => {
    fake.answer = () => ({ failure: error });
    const thrown = await failure(connector().do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } }));
    expect(thrown.code).toBe(code);
    expect(thrown.message).toBe(`The query 'add-purchase' failed: ${message}`);
    expect(thrown.neo4jCode).toBe(error.code);
    expect(fake.commits).toBe(0);
    const [failed] = events.named('call.failed');
    expect(failed).toEqual({
      query: 'add-purchase',
      code,
      neo4jCode: error.code,
      error: thrown.message,
      duration: expect.any(Number),
    });
    expect(JSON.stringify(events.emitted)).not.toContain('ann@example.com');
  });
});

describe('Neo4jConnector retries and timeouts', () => {
  it('tries again what Neo4j rolled back as transient, and reports it', async () => {
    let runs = 0;
    fake.answer = () => {
      runs += 1;
      return runs === 1
        ? { failure: { code: 'Neo.TransientError.Transaction.DeadlockDetected', message: 'Deadlock' } }
        : { fields: ['times'], records: [[1n]] };
    };
    const response = await connector({ retryCount: 1 }).do({
      query: addPurchase,
      params: { customer: 'c1', sku: 'TEA' },
    });
    expect(response.row).toEqual({ times: 1 });
    expect(events.named('call.retried')).toEqual([
      {
        query: 'add-purchase',
        attempt: 1,
        neo4jCode: 'Neo.TransientError.Transaction.DeadlockDetected',
        error: 'Deadlock',
      },
    ]);
  });

  it('says how often it tried when a conflict outlasts the retries', async () => {
    fake.answer = () => ({ failure: { code: 'Neo.TransientError.Transaction.DeadlockDetected', message: 'Deadlock' } });
    const error = await failure(
      connector({ retryCount: 1, retryDelay: 1 }).do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } }),
    );
    expect(error.code).toBe('NEO4J_CONFLICT');
    expect(error.message).toBe("The query 'add-purchase' failed: Deadlock, after 2 attempts");
  });

  it('tries a write again when the connection was lost before the commit', async () => {
    let runs = 0;
    fake.answer = () => {
      runs += 1;
      return runs === 1 ? { close: true } : { fields: ['times'], records: [[1n]] };
    };
    const response = await connector({ retryCount: 1 }).do({
      query: addPurchase,
      params: { customer: 'c1', sku: 'TEA' },
    });
    expect(response.rowCount).toBe(1);
    expect(events.named('call.retried')).toHaveLength(1);
  });

  it('never tries a write again when the connection was lost during the commit, and says so', async () => {
    fake.commit = () => 'close';
    const error = await failure(
      connector({ retryCount: 2 }).do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } }),
    );
    expect(error.code).toBe('NEO4J_CONNECTION');
    expect(error.message).toContain(
      'the connection was lost while the transaction was committed, so whether it was is not known',
    );
    expect(fake.commits).toBe(1);
  });

  it('tries a read again when the connection was lost during the commit', async () => {
    fake.commit = (count) => (count === 1 ? 'close' : 'ok');
    const response = await connector({ retryCount: 1 }).do({ query: customer, params: { id: 'c1' } });
    expect(response.rowCount).toBe(0);
    expect(fake.commits).toBe(2);
  });

  it('never tries again what is not transient, nor a query that timed out', async () => {
    fake.answer = () => ({ failure: { code: 'Neo.ClientError.Statement.TypeError', message: 'No' } });
    await failure(connector({ retryCount: 3 }).do({ query: customer, params: { id: 'c1' } }));
    expect(fake.runs()).toHaveLength(1);
    fake.answer = () => ({ hang: true });
    const start = performance.now();
    const error = await failure(
      connector({ retryCount: 3, timeout: 300 }).do({ query: customer, params: { id: 'c1' } }),
    );
    expect(error.code).toBe('NEO4J_TIMEOUT');
    expect(error.message).toBe("The query 'customer' failed: it took longer than 300 milliseconds");
    expect(performance.now() - start).toBeLessThan(2000);
    expect(events.named('call.retried')).toEqual([]);
  });

  it('times out when the query can not be planned in time', async () => {
    fake.plan = () => ({ hang: true });
    const error = await failure(connector({ timeout: 300 }).do({ query: customer, params: { id: 'c1' } }));
    expect(error.code).toBe('NEO4J_TIMEOUT');
    expect(error.message).toContain('no connection could be had, or the query planned, within 300 milliseconds');
  });

  it('fails when Neo4j can not be reached', async () => {
    await fake.stop();
    const error = await failure(connector({ timeout: 2000 }).do({ query: customer, params: { id: 'c1' } }));
    expect(error.code).toBe('NEO4J_CONNECTION');
  });
});

describe('Neo4jConnector in a cluster', () => {
  it('finds the members of a cluster with neo4j://, and runs a read on a reader', async () => {
    await fake.stop();
    fake = new FakeNeo4j();
    uri = await fake.start('neo4j');
    fake.answer = () => ({ fields: ['id'], records: [['c1']] });
    const built = connector({ database: 'shop' });
    await built.checkQueries();
    const response = await built.do({ query: customer, params: { id: 'c1' } });
    expect(response.row).toEqual({ id: 'c1' });
    expect(fake.named('ROUTE').length).toBeGreaterThan(0);
    expect(begins().at(-1)).toMatchObject({ mode: 'r', db: 'shop' });
  });
});

describe('Neo4jConnector telemetry (OBS-003, OBS-004, OBS-011)', () => {
  // Where the script defines the connector and its query: lines 4 and 9, as
  // an editor counts.
  const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 3, column: 2 };
  const querySource: SourceLocation = { file: 'shop.tess', importChain: [], line: 8, column: 4 };
  const sourcedCustomer = new Neo4jQuery('customer', 'A customer', customer.cypher.source, { source: querySource });

  function traced(
    telemetry: RecordingTelemetry,
    config: Record<string, unknown> = {},
    queries = [sourcedCustomer, addPurchase],
    options: { source?: SourceLocation } = { source },
  ): Neo4jConnector {
    const built = new Neo4jConnector(
      'graph',
      'The shop',
      { uri, user: 'neo4j', password: 'secret', ...config },
      queries,
      events,
      telemetry.handle('Neo4jConnector', 'graph'),
      options,
    );
    connectors.push(built);
    return built;
  }

  it("runs a query in a span of the connector's, which holds a client span of the query, with its Cypher and none of its values", async () => {
    const telemetry = new RecordingTelemetry();
    const built = traced(telemetry, { database: 'shop' });
    fake.answer = () => ({ fields: ['id'], records: [['c1']] });
    await telemetry
      .handle('ConnectorStep', 'find')
      .span('ConnectorStep(find)', {}, () => built.do({ query: sourcedCustomer, params: { id: 'c1' } }));

    const [step, call, attempt] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(3);
    expect(call).toEqual(
      expect.objectContaining({
        name: 'Neo4jConnector(@graph)',
        kind: 'internal',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'Neo4jConnector',
          'tessere.component.id': 'graph',
          'tessere.block.type': 'Neo4jConnector',
          'tessere.block.id': 'graph',
          'code.file.path': 'shop.tess',
          'code.line.number': 4,
        },
        failure: undefined,
      }),
    );
    expect(attempt).toEqual(
      expect.objectContaining({
        name: 'Query(@customer)',
        kind: 'client',
        parentSpanId: call?.spanId,
        failure: undefined,
      }),
    );
    expect(attempt?.attributes).toEqual({
      'tessere.component.type': 'Neo4jConnector',
      'tessere.component.id': 'graph',
      'tessere.block.type': 'Query',
      'tessere.block.id': 'customer',
      'code.file.path': 'shop.tess',
      'code.line.number': 9,
      'db.system.name': 'neo4j',
      'db.namespace': 'shop',
      'db.operation.name': 'MATCH',
      'db.query.text': customer.cypher.text,
      'server.address': '127.0.0.1',
      'server.port': fake.port(),
      'tessere.query.id': 'customer',
    });
    expect(JSON.stringify(attempt?.attributes)).not.toContain('c1');
    expect(telemetry.values('db.client.operation.duration').map(({ attributes }) => attributes)).toEqual([
      {
        'db.system.name': 'neo4j',
        'db.namespace': 'shop',
        'db.operation.name': 'MATCH',
        'server.address': '127.0.0.1',
        'server.port': fake.port(),
        'tessere.query.id': 'customer',
        'tessere.component.id': 'graph',
      },
    ]);
  });

  it("runs Cypher that a step gives in a client span of the connector's for each attempt", async () => {
    const telemetry = new RecordingTelemetry();
    const built = traced(telemetry, { database: 'shop' });
    fake.answer = () => ({ fields: ['one'], records: [[1n]] });
    await telemetry
      .handle('ConnectorStep', 'one')
      .span('ConnectorStep(one)', {}, () => built.do({ cypher: 'RETURN 1 AS one' }));

    const [step, attempt] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(2);
    expect(attempt).toEqual(
      expect.objectContaining({ name: 'Neo4jConnector(@graph)', kind: 'client', parentSpanId: step?.spanId }),
    );
    expect(attempt?.attributes).toMatchObject({
      'tessere.block.type': 'Neo4jConnector',
      'tessere.block.id': 'graph',
      'code.file.path': 'shop.tess',
      'code.line.number': 4,
      'db.operation.name': 'RETURN',
      'db.namespace': 'shop',
    });
    expect(attempt?.attributes).not.toHaveProperty('tessere.query.id');
  });

  it("fails the spans of an operation that fails, with the connector's code and Neo4j's GQL status", async () => {
    const telemetry = new RecordingTelemetry();
    const built = traced(telemetry);
    fake.answer = () => ({
      failure: { code: 'Neo.ClientError.Schema.ConstraintValidationFailed', message: 'No', gqlStatus: '22N41' },
    });
    await failure(built.do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } }));
    await failure(built.do({ cypher: 'CREATE (c:Customer) RETURN c' }));

    const [call, attempt, step] = telemetry.spans;
    expect([call?.name, call?.failure?.type]).toEqual(['Neo4jConnector(@graph)', 'NEO4J_CONSTRAINT']);
    expect(attempt?.name).toBe('Query(@add-purchase)');
    // A query made in code has no place in a script.
    expect(attempt?.attributes).not.toHaveProperty('code.line.number');
    for (const span of [attempt, step]) {
      expect(span?.attributes).toMatchObject({ 'error.type': 'NEO4J_CONSTRAINT', 'db.response.status_code': '22N41' });
      expect(span?.failure).toMatchObject({ type: 'NEO4J_CONSTRAINT' });
    }
    expect(step?.name).toBe('Neo4jConnector(@graph)');
    expect(telemetry.values('db.client.operation.duration').map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ 'error.type': 'NEO4J_CONSTRAINT', 'db.response.status_code': '22N41' }),
      expect.objectContaining({ 'error.type': 'NEO4J_CONSTRAINT', 'db.response.status_code': '22N41' }),
    ]);
  });

  it("gives each attempt of a query a span of its own, inside the call's", async () => {
    const telemetry = new RecordingTelemetry();
    let runs = 0;
    fake.answer = () => {
      runs += 1;
      return runs === 1
        ? { failure: { code: 'Neo.TransientError.Transaction.DeadlockDetected', message: 'Deadlock' } }
        : { fields: ['id'], records: [['c1']] };
    };
    const built = traced(telemetry, { retryCount: 1 });

    await expect(built.do({ query: sourcedCustomer, params: { id: 'c1' } })).resolves.toMatchObject({ rowCount: 1 });

    const [call, ...attempts] = telemetry.spans;
    expect([call?.name, call?.kind, call?.failure]).toEqual(['Neo4jConnector(@graph)', 'internal', undefined]);
    expect(
      attempts.map(({ name, kind, parentSpanId, failure: failed }) => [
        name,
        kind,
        parentSpanId === call?.spanId,
        failed?.type,
      ]),
    ).toEqual([
      ['Query(@customer)', 'client', true, 'NEO4J_CONFLICT'],
      ['Query(@customer)', 'client', true, undefined],
    ]);
  });

  it("fails each attempt's span whose connection can't be had, and the call's", async () => {
    const telemetry = new RecordingTelemetry();
    await fake.stop();
    const built = traced(telemetry, { retryCount: 1, timeout: 2000 });

    await expect(built.do({ query: sourcedCustomer, params: { id: 'c1' } })).rejects.toMatchObject({
      code: 'NEO4J_CONNECTION',
    });

    expect(telemetry.spans.map(({ name, kind, failure: failed }) => [name, kind, failed?.type])).toEqual([
      ['Neo4jConnector(@graph)', 'internal', 'NEO4J_CONNECTION'],
      ['Query(@customer)', 'client', 'NEO4J_CONNECTION'],
      ['Query(@customer)', 'client', 'NEO4J_CONNECTION'],
    ]);
    expect(telemetry.spans.every(({ endTime }) => endTime !== undefined)).toBe(true);
  });

  it("holds the query's plan in its attempt's span, which fails when the plan takes too long, or refuses a write", async () => {
    const telemetry = new RecordingTelemetry();
    fake.plan = () => ({ hang: true });
    await failure(traced(telemetry, { timeout: 300 }).do({ query: sourcedCustomer, params: { id: 'c1' } }));
    await fake.stop();
    fake = new FakeNeo4j();
    uri = await fake.start();
    await failure(traced(telemetry, { readOnly: true }).do({ cypher: 'CREATE (c:Customer) RETURN c' }));

    expect(fake.named('BEGIN')).toEqual([]);
    expect(telemetry.spans.map(({ name, kind, failure: failed }) => [name, kind, failed?.type])).toEqual([
      ['Neo4jConnector(@graph)', 'internal', 'NEO4J_TIMEOUT'],
      ['Query(@customer)', 'client', 'NEO4J_TIMEOUT'],
      ['Neo4jConnector(@graph)', 'client', 'NEO4J_READ_ONLY'],
    ]);
    // Its transaction never began, so neither has a duration of an operation.
    expect(telemetry.values('db.client.operation.duration')).toEqual([]);
  });

  it("fails the span of a call of a query that it refuses, which runs nothing and has no query's span", async () => {
    const telemetry = new RecordingTelemetry();
    const built = traced(telemetry);

    await expect(built.do({ query: sourcedCustomer, params: {} })).rejects.toMatchObject({
      code: 'NEO4J_INVALID_REQUEST',
    });

    expect(fake.runs()).toEqual([]);
    expect(telemetry.spans.map(({ name, failure: failed }) => [name, failed?.type])).toEqual([
      ['Neo4jConnector(@graph)', 'NEO4J_INVALID_REQUEST'],
    ]);
  });

  it("names each span the same way for every call, and a connector's made in code without a place", async () => {
    const telemetry = new RecordingTelemetry();
    const built = traced(telemetry, {}, [customer], {});

    await built.do({ query: customer, params: { id: 'c1' } });
    await built.do({ query: customer, params: { id: 'c2' } });

    expect(telemetry.spans.map(({ name }) => name)).toEqual([
      'Neo4jConnector(@graph)',
      'Query(@customer)',
      'Neo4jConnector(@graph)',
      'Query(@customer)',
    ]);
    expect(telemetry.spans.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain('code.line.number');
  });

  it('records nothing while telemetry is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const built = traced(telemetry);
    await built.do({ query: sourcedCustomer, params: { id: 'c1' } });
    await built.do({ cypher: 'RETURN 1 AS one' });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });
});

describe('Neo4jConnector.close', () => {
  it('closes the driver, once', async () => {
    const built = connector();
    await built.do({ query: customer, params: { id: 'c1' } });
    await built.close();
    await built.close();
    for (let waited = 0; fake.open() > 0 && waited < 2000; waited += 20) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(fake.open()).toBe(0);
    expect(fake.named('GOODBYE').length).toBeGreaterThan(0);
  });
});

describe('Neo4jConnector capture of calls (OBS-014)', () => {
  function captured(telemetry: RecordingTelemetry, config: Record<string, unknown> = {}): Neo4jConnector {
    return connector(config, [customer, addPurchase], telemetry);
  }

  const constraint = {
    failure: {
      code: 'Neo.ClientError.Schema.ConstraintValidationFailed',
      message: "Node(7) already exists with label `Customer` and property `id` = 'c1'",
      gqlStatus: '22N41',
    },
  };

  it("captures the values of a query's parameters by name on each attempt's span, as the step gave them, and no record", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
    fake.answer = () => ({ fields: ['id', 'name'], records: [['c1', 'Ann']] });
    await captured(telemetry).do({ query: customer, params: { id: 'c1' } });
    await captured(telemetry).do({ cypher: 'RETURN $n AS n, $tags AS tags', params: { n: 7, tags: ['a', 'b'] } });

    const [call, attempt, own] = telemetry.spans;
    expect(call?.captured).toEqual([]);
    expect(attempt?.name).toBe('Query(@customer)');
    expect(attempt?.attributes['db.query.parameter.id']).toBe('c1');
    expect(attempt?.captured.map(({ kind }) => kind)).toEqual(['calls']);
    expect(JSON.stringify(attempt?.attributes)).not.toContain('Ann');
    expect(own?.attributes).toMatchObject({ 'db.query.parameter.n': 7, 'db.query.parameter.tags': '["a","b"]' });
    expect(own?.attributes).not.toHaveProperty(['tessere.error.causes']);
  });

  it("captures under 'failed' only on an attempt that failed, with the causes of Neo4j's error", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    const built = captured(telemetry);
    fake.answer = () => ({ fields: ['id', 'name'], records: [['c1', 'Ann']] });
    await built.do({ query: customer, params: { id: 'c1' } });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    fake.answer = () => constraint;
    await failure(built.do({ query: addPurchase, params: { customer: 'c1', sku: 'TEA' } }));

    const succeeded = telemetry.spans[1];
    const failed = telemetry.spans[3];
    expect(succeeded?.attributes).not.toHaveProperty(['db.query.parameter.id']);
    expect(failed?.name).toBe('Query(@add-purchase)');
    expect(failed?.attributes).toMatchObject({
      'db.query.parameter.customer': 'c1',
      'db.query.parameter.sku': 'TEA',
      'tessere.error.causes': [constraint.failure.message],
    });
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it("captures the causes of a connection that can't be had, and none of the connector's own errors", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    await failure(
      captured(telemetry, { readOnly: true }).do({ cypher: 'CREATE (c:Customer {id: $id})', params: { id: 'c9' } }),
    );
    await fake.stop();
    await expect(
      captured(telemetry, { timeout: 2000 }).do({ query: customer, params: { id: 'c1' } }),
    ).rejects.toMatchObject({ code: 'NEO4J_CONNECTION' });

    const [readOnly, , unreachable] = telemetry.spans;
    expect(readOnly?.attributes).toMatchObject({ 'db.query.parameter.id': 'c9' });
    expect(readOnly?.attributes).not.toHaveProperty(['tessere.error.causes']);
    expect(unreachable?.name).toBe('Query(@customer)');
    expect(unreachable?.attributes['tessere.error.causes']).toEqual(
      expect.arrayContaining([expect.stringMatching(/ECONNREFUSED/)]),
    );
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    fake.answer = () => ({ fields: ['id', 'name'], records: [['c1', 'Ann']] });
    const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await captured(other).do({ query: customer, params: { id: 'c1' } });
    expect(other.captureCalls).toBe(0);
    expect(other.spans[1]?.attributes).not.toHaveProperty(['db.query.parameter.id']);

    const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
    await captured(off).do({ query: customer, params: { id: 'c1' } });
    expect(off.captureCalls).toBe(0);
    expect(off.capturesBuilt).toBe(0);
    expect(off.spans).toEqual([]);
  });
});
