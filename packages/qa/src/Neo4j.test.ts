import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The Neo4j connector end to end (NFR-019). A script of the test's own keeps
// a shop's customers and what they bought in a graph, and an HTTP API of its
// own reads a customer, records a purchase and suggests products from what
// other customers bought. Its Neo4jConnector runs Neo4j's own driver against
// a Neo4j of the test's own, which speaks Bolt 5.8 and answers the script's
// queries from a small graph in memory (NFR-017), so that the test shows what
// a step's options become, from the DSL through the workflow and the
// connector to the wire, and what the API makes of Neo4j's records. The
// script is written to a directory of the test's own (NFR-018).

const SCRIPT = `Service
  name = "A shop's graph"

  Config
    port = %env(PORT)%
    neo4j_uri = %env(NEO4J_URI)%
    neo4j_password = %secret(NEO4J_PASSWORD)%

  Neo4jConnector(graph)
    Config
      uri = {{ config.neo4j_uri }}
      user = "shop"
      password = {{ config.neo4j_password }}
      database = "shop"
      timeout = 2000

    Queries
      Query(customer)
        cypher = "MATCH (c:Customer {id: $id}) RETURN c"

      Query(add-purchase)
        cypher = "MATCH (c:Customer {id: $customer}) MATCH (p:Product {sku: $sku}) MERGE (c)-[b:BOUGHT]->(p) ON CREATE SET b.times = 0 SET b.times = b.times + $quantity RETURN b.times AS times"

      Query(also-bought)
        cypher = "MATCH (c:Customer {id: $customer})-[:BOUGHT]->(:Product)<-[:BOUGHT]-(other:Customer)-[:BOUGHT]->(p:Product) WHERE other <> c AND NOT EXISTS { (c)-[:BOUGHT]->(p) } RETURN p.sku AS sku, count(DISTINCT other) AS score ORDER BY score DESC LIMIT $limit"

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "127.0.0.1"

    Routes
      Route(customer)
        method = "GET"
        path = "/customers/{id}"

        Handlers
          Handler
            Workflow(@customer)
              params
                id = {{ request.params.id }}

            Responders
              Responder(found)
                condition = {{ workflow.found }}
                body = {{ workflow }}
              Responder(missing)
                statusCode = 404
                body = {{ workflow }}

      Route(purchase)
        method = "POST"
        path = "/customers/{id}/purchases"

        Handlers
          Handler
            Workflow(@add-purchase)
              params
                customer = {{ request.params.id }}
                sku = {{ request.body?.sku }}
                quantity = {{ request.body?.quantity }}

            Responders
              Responder(added)
                condition = {{ workflow.added }}
                statusCode = 201
                body = {{ workflow }}
              Responder(unknown)
                statusCode = 404
                body = {{ workflow }}

      Route(suggestions)
        method = "GET"
        path = "/customers/{id}/suggestions"

        Handlers
          Handler
            Workflow(@suggestions)
              params
                customer = {{ request.params.id }}

            Responders
              Responder
                body = {{ workflow }}

  Workflow(customer)
    Params
      id: string

    Result
      found: boolean
      name?: string
      since?: string

      resolver = {{ state.customer.row === null ? { found: false } : { found: true, name: state.customer.row.c.properties.name, since: state.customer.row.c.properties.since } }}

    Steps
      ConnectorStep(customer)
        connector = @graph
        options
          query = @customer
          params
            id = {{ params.id }}

  Workflow(add-purchase)
    Params
      customer: string
      sku: string
      quantity: integer

    Result
      added: boolean
      times?: integer
      products?: integer

      resolver = {{ state.purchase.row === null ? { added: false } : { added: true, times: state.purchase.row.times, products: state.products.row.products } }}

    Steps
      ConnectorStep(purchase)
        connector = @graph
        options
          query = @add-purchase
          params
            customer = {{ params.customer }}
            sku = {{ params.sku }}
            quantity = {{ params.quantity }}

      ConnectorStep(products)
        condition = {{ state.purchase.row !== null }}
        connector = @graph
        options
          cypher = "MATCH (:Customer {id: $customer})-[:BOUGHT]->(p:Product) RETURN count(p) AS products"
          params
            customer = {{ params.customer }}

  Workflow(suggestions)
    Params
      customer: string

    Result
      products:
        - sku: string
          score: integer

      resolver = {{ ({ products: state.suggestions.rows }) }}

    Steps
      ConnectorStep(suggestions)
        connector = @graph
        options
          query = @also-bought
          params
            customer = {{ params.customer }}
            limit = 5
`;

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
};

type Message = { readonly name: string; readonly fields: readonly Value[] };

// What a query gives: its columns and records, what it changed, and what
// Neo4j plans it as; or a failure.
type Outcome =
  | {
      readonly fields: readonly string[];
      readonly records: readonly (readonly Value[])[];
      readonly stats?: Readonly<Record<string, bigint>>;
    }
  | { readonly failure: { readonly code: string; readonly message: string } };

// A Neo4j of the test's own: one user, and a shop's graph in memory, which
// answers the script's queries, by their words, as Neo4j would. A write
// changes the graph only when its transaction commits.
class MiniNeo4j {
  readonly messages: Message[] = [];
  readonly customers = new Map<string, { name: string; since: bigint }>([
    ['ann', { name: 'Ann', since: 19844n }],
    ['bob', { name: 'Bob', since: 20000n }],
    ['cat', { name: 'Cat', since: 20100n }],
  ]);
  readonly products = new Set(['tea', 'pot', 'cup', 'cosy']);
  // How often each customer bought each product.
  readonly bought = new Map<string, Map<string, bigint>>([
    [
      'bob',
      new Map([
        ['tea', 1n],
        ['pot', 1n],
        ['cup', 2n],
      ]),
    ],
    [
      'cat',
      new Map([
        ['tea', 3n],
        ['cosy', 1n],
        ['cup', 1n],
      ]),
    ],
  ]);
  private readonly server: Server = createServer((socket) => {
    this.serve(socket);
  });
  private readonly sockets = new Set<Socket>();

  constructor(
    private readonly user: string,
    private readonly password: string,
  ) {}

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `neo4j://127.0.0.1:${String((this.server.address() as AddressInfo).port)}`;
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

  named(name: string): Message[] {
    return this.messages.filter((message) => message.name === name);
  }

  // The query a RUN sent, and its parameters, without the checks.
  runs(): { query: string; params: Record<string, Value> }[] {
    return this.named('RUN')
      .map(({ fields }) => ({ query: fields[0] as string, params: fields[1] as Record<string, Value> }))
      .filter(({ query }) => query !== 'RETURN 1' && !query.startsWith('EXPLAIN '));
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    let shaken = false;
    let chunks: Buffer[] = [];
    // The connection's transaction: what it will change when it commits,
    // and the records of its query that the driver hasn't pulled.
    const state = {
      failed: false,
      changes: [] as (() => void)[],
      done: undefined as Record<string, Value> | undefined,
      records: [] as (readonly Value[])[],
    };
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      if (!shaken) {
        if (pending.length < 20) {
          return;
        }
        pending = pending.subarray(20);
        shaken = true;
        socket.write(Buffer.from([0, 0, 8, 5]));
      }
      while (pending.length >= 2) {
        const length = pending.readUInt16BE(0);
        if (pending.length < 2 + length) {
          return;
        }
        if (length > 0) {
          chunks.push(pending.subarray(2, 2 + length));
          pending = pending.subarray(2 + length);
          continue;
        }
        pending = pending.subarray(2);
        const { value } = unpack(Buffer.concat(chunks), 0);
        chunks = [];
        if (value instanceof Struct) {
          this.handle(socket, value, state);
        }
      }
    });
  }

  private handle(
    socket: Socket,
    request: Struct,
    state: {
      failed: boolean;
      changes: (() => void)[];
      done: Record<string, Value> | undefined;
      records: (readonly Value[])[];
    },
  ): void {
    const name = MESSAGES[request.signature] ?? 'OTHER';
    this.messages.push({ name, fields: request.fields });
    const reply = (signature: number, fields: Value[]): void => {
      socket.write(frame(new Struct(signature, fields)));
    };
    const success = (metadata: Record<string, Value> = {}): void => {
      reply(0x70, [metadata]);
    };
    const fail = (code: string, message: string): void => {
      state.failed = true;
      reply(0x7f, [{ neo4j_code: code, message, gql_status: '50N42', description: 'error', diagnostic_record: {} }]);
    };
    if (name === 'RESET') {
      state.failed = false;
      state.changes = [];
      success();
      return;
    }
    if (name === 'GOODBYE') {
      socket.end();
      return;
    }
    if (state.failed) {
      reply(0x7e, []);
      return;
    }
    switch (name) {
      case 'HELLO':
        success({ server: 'Neo4j/5.26.0', connection_id: 'bolt-1', hints: {} });
        return;
      case 'LOGON': {
        const auth = request.fields[0] as Record<string, Value>;
        if (auth.principal !== this.user || auth.credentials !== this.password) {
          fail('Neo.ClientError.Security.Unauthorized', 'The client is unauthorized due to authentication failure.');
          return;
        }
        success();
        return;
      }
      case 'ROUTE': {
        const { port } = this.server.address() as AddressInfo;
        const address = `127.0.0.1:${String(port)}`;
        success({
          rt: {
            ttl: 300n,
            db: 'shop',
            servers: [
              { addresses: [address], role: 'WRITE' },
              { addresses: [address], role: 'READ' },
              { addresses: [address], role: 'ROUTE' },
            ],
          },
        });
        return;
      }
      case 'COMMIT':
        for (const change of state.changes.splice(0)) {
          change();
        }
        success({ bookmark: `bm-${String(this.named('COMMIT').length)}` });
        return;
      case 'ROLLBACK':
        state.changes = [];
        success();
        return;
      case 'RUN': {
        const query = request.fields[0] as string;
        const params = (request.fields[1] ?? {}) as Record<string, Value>;
        if (query.startsWith('EXPLAIN ')) {
          state.records = [];
          state.done = { type: /\bMERGE\b/.test(query) ? 'rw' : 'r', stats: {}, notifications: [] };
          success({ fields: [], qid: 0n });
          return;
        }
        const outcome = this.run(query, params, state.changes);
        if ('failure' in outcome) {
          fail(outcome.failure.code, outcome.failure.message);
          return;
        }
        state.records = [...outcome.records];
        state.done = { type: /\bMERGE\b/.test(query) ? 'rw' : 'r', stats: { ...(outcome.stats ?? {}) }, db: 'shop' };
        success({ fields: [...outcome.fields], qid: 0n });
        return;
      }
      case 'PULL':
      case 'DISCARD':
        if (name === 'PULL') {
          for (const record of state.records) {
            reply(0x71, [[...record]]);
          }
        }
        state.records = [];
        success(state.done ?? {});
        return;
      default:
        success();
    }
  }

  // The script's queries, on the graph in memory.
  private run(query: string, params: Record<string, Value>, changes: (() => void)[]): Outcome {
    // The connector's check of its database, when the service starts.
    if (query === 'RETURN 1') {
      return { fields: ['1'], records: [[1n]] };
    }
    if (query.startsWith('MATCH (c:Customer {id: $id}) RETURN c')) {
      const customer = this.customers.get(params.id as string);
      return {
        fields: ['c'],
        records:
          customer === undefined
            ? []
            : [
                [
                  new Struct(0x4e, [
                    1n,
                    ['Customer'],
                    { id: params.id as string, name: customer.name, since: new Struct(0x44, [customer.since]) },
                    `4:shop:${params.id as string}`,
                  ]),
                ],
              ],
      };
    }
    if (query.includes('MERGE (c)-[b:BOUGHT]->(p)')) {
      const customer = params.customer as string;
      const sku = params.sku as string;
      const quantity = params.quantity as bigint;
      // The graph's constraint: a purchase is of one or more.
      if (quantity < 1n) {
        return {
          failure: {
            code: 'Neo.ClientError.Schema.ConstraintValidationFailed',
            message: `Relationship(7) with type \`BOUGHT\` must have the property \`times\` = ${String(quantity)} above 0`,
          },
        };
      }
      if (!this.customers.has(customer) || !this.products.has(sku)) {
        return { fields: ['times'], records: [] };
      }
      const mine = this.bought.get(customer) ?? new Map<string, bigint>();
      const times = (mine.get(sku) ?? 0n) + quantity;
      changes.push(() => {
        mine.set(sku, times);
        this.bought.set(customer, mine);
      });
      return {
        fields: ['times'],
        records: [[times]],
        stats: mine.has(sku) ? { 'properties-set': 1n } : { 'relationships-created': 1n, 'properties-set': 2n },
      };
    }
    if (query.includes('RETURN count(p) AS products')) {
      return { fields: ['products'], records: [[BigInt(this.bought.get(params.customer as string)?.size ?? 0)]] };
    }
    if (query.includes('AS score ORDER BY score DESC LIMIT $limit')) {
      const mine = this.bought.get(params.customer as string) ?? new Map<string, bigint>();
      const scores = new Map<string, bigint>();
      for (const [other, theirs] of this.bought) {
        if (other === params.customer || ![...theirs.keys()].some((sku) => mine.has(sku))) {
          continue;
        }
        for (const sku of theirs.keys()) {
          if (!mine.has(sku)) {
            scores.set(sku, (scores.get(sku) ?? 0n) + 1n);
          }
        }
      }
      const ranked = [...scores].sort(([a, x], [b, y]) => (x === y ? a.localeCompare(b) : Number(y - x)));
      return {
        fields: ['sku', 'score'],
        records: ranked.slice(0, Number(params.limit)).map(([sku, score]) => [sku, score]),
      };
    }
    return {
      failure: { code: 'Neo.ClientError.Statement.SyntaxError', message: 'The stand-in does not know the query' },
    };
  }
}

function freePort(): Promise<number> {
  const server = createHttpServer();
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

const closing: (() => Promise<void>)[] = [];

// A runtime that is stopped while it answers a request waits for it, so the
// hook has as long as the test.
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
}, 60_000);

describe('a Neo4j connector', () => {
  it('reads customers, records purchases and suggests products from what others bought', async () => {
    const neo4j = new MiniNeo4j('shop', 'secret');
    const uri = await neo4j.start();
    closing.push(() => neo4j.stop());
    const dir = await mkdtemp(join(tmpdir(), 'tessere-neo4j-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, SCRIPT);

    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', PORT: String(port), NEO4J_URI: uri, NEO4J_PASSWORD: 'secret' },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });
    closing.push(() => runtime.close());

    // When the service started, the connector signed in as shop, read from
    // its database, and Neo4j planned each of its queries there, without
    // running them.
    expect(neo4j.named('LOGON')[0]?.fields[0]).toEqual({ scheme: 'basic', principal: 'shop', credentials: 'secret' });
    expect(neo4j.named('RUN').map(({ fields }) => [(fields[0] as string).slice(0, 34), fields[2]])).toEqual([
      ['RETURN 1', expect.objectContaining({ db: 'shop', mode: 'r' })],
      ['EXPLAIN MATCH (c:Customer {id: $id', expect.objectContaining({ db: 'shop' })],
      ['EXPLAIN MATCH (c:Customer {id: $cu', expect.objectContaining({ db: 'shop' })],
      ['EXPLAIN MATCH (c:Customer {id: $cu', expect.objectContaining({ db: 'shop' })],
    ]);
    expect(neo4j.runs()).toEqual([]);

    const call = async (method: string, path: string, body?: unknown) => {
      const init: RequestInit =
        body === undefined
          ? { method }
          : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, init);
      const json: unknown = await response.json();
      return { status: response.status, body: json };
    };

    // A node is { elementId, labels, properties }, and a date its ISO text.
    // The id goes to Neo4j as a parameter, in a transaction that reads.
    expect(await call('GET', '/customers/ann')).toEqual({
      status: 200,
      body: { found: true, name: 'Ann', since: '2024-05-01' },
    });
    expect(neo4j.runs().at(-1)).toEqual({ query: 'MATCH (c:Customer {id: $id}) RETURN c', params: { id: 'ann' } });
    expect(neo4j.named('BEGIN').at(-1)?.fields[0]).toMatchObject({
      mode: 'r',
      db: 'shop',
      tx_metadata: { app: 'tessere', query: 'customer' },
    });
    expect(await call('GET', '/customers/zed')).toEqual({ status: 404, body: { found: false } });

    // Ann has bought nothing, so there is nothing to suggest yet.
    expect(await call('GET', '/customers/ann/suggestions')).toEqual({ status: 200, body: { products: [] } });

    // A purchase is a write, whose quantity, a whole number, is an integer,
    // and whose integers come back as numbers. The step of its own Cypher
    // reads what the connector wrote, after its bookmark.
    expect(await call('POST', '/customers/ann/purchases', { sku: 'tea', quantity: 2 })).toEqual({
      status: 201,
      body: { added: true, times: 2, products: 1 },
    });
    const purchase = neo4j.runs().find(({ query }) => query.includes('MERGE'));
    expect(purchase?.params).toEqual({ customer: 'ann', sku: 'tea', quantity: 2n });
    expect(neo4j.named('BEGIN').at(-2)?.fields[0]).not.toHaveProperty('mode');
    // The purchase's commit was the one before the last, whose bookmark
    // the read was given.
    const purchased = `bm-${String(neo4j.named('COMMIT').length - 1)}`;
    expect(neo4j.named('BEGIN').at(-1)?.fields[0]).toMatchObject({ mode: 'r', bookmarks: [purchased] });
    expect(neo4j.bought.get('ann')).toEqual(new Map([['tea', 2n]]));

    // An unknown product gives no record, which the API answers as 404.
    expect(await call('POST', '/customers/ann/purchases', { sku: 'kettle', quantity: 1 })).toEqual({
      status: 404,
      body: { added: false },
    });

    // Bob and Cat bought tea too: cup is in both of their carts, and pot
    // and cosy in one, so the scores are counts, as numbers, best first.
    expect(await call('GET', '/customers/ann/suggestions')).toEqual({
      status: 200,
      body: {
        products: [
          { sku: 'cup', score: 2 },
          { sku: 'cosy', score: 1 },
          { sku: 'pot', score: 1 },
        ],
      },
    });
    expect(neo4j.runs().at(-1)?.params).toEqual({ customer: 'ann', limit: 5n });

    // A query Neo4j fails fails the step, and the request with it, and its
    // transaction is rolled back, so that the graph is as it was.
    const rollbacks = neo4j.named('ROLLBACK').length + neo4j.named('RESET').length;
    expect((await call('POST', '/customers/ann/purchases', { sku: 'pot', quantity: 0 })).status).toBe(500);
    expect(neo4j.runs().at(-1)?.params).toEqual({ customer: 'ann', sku: 'pot', quantity: 0n });
    expect(neo4j.named('ROLLBACK').length + neo4j.named('RESET').length).toBeGreaterThan(rollbacks);
    expect(neo4j.bought.get('ann')).toEqual(new Map([['tea', 2n]]));
    // A whole service, and many requests to it, which take longer than
    // Jest's 5 seconds when every package's tests run at once.
  }, 60_000);
});
