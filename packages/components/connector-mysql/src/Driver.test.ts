import { createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import { MysqlConnectorError } from './Errors';
import { MysqlConnector } from './MysqlConnector';
import type { MysqlConnectorConfig, MysqlConnectorRequest } from './MysqlConnector';
import { MysqlQuery } from './MysqlQuery';

// The connector with the real driver, mysql2, against a stand-in for MySQL's
// server: a server of the test's own that speaks MySQL's client/server
// protocol, records what each connection sends, and gives the replies the
// test scripts, encoded as MySQL encodes them. So these tests show what the
// connector asks of MySQL, on which connection and in which order, and what
// it makes of the driver's own values and errors, without a database.
// MysqlConnector.test.ts stands in for the driver instead. What only MySQL
// can show, such as how it runs a statement, is for end-to-end tests.

// The commands a client sends.
const COM_QUIT = 0x01;
const COM_QUERY = 0x03;
const COM_PING = 0x0e;
const COM_STMT_PREPARE = 0x16;
const COM_STMT_EXECUTE = 0x17;
const COM_STMT_CLOSE = 0x19;

// The capabilities the server offers, as MySQL 8 does, but for TLS,
// compression and session tracking. A client asks for those it uses.
const CAPABILITY = {
  LONG_PASSWORD: 0x1,
  FOUND_ROWS: 0x2,
  LONG_FLAG: 0x4,
  CONNECT_WITH_DB: 0x8,
  LOCAL_FILES: 0x80,
  PROTOCOL_41: 0x200,
  TRANSACTIONS: 0x2000,
  SECURE_CONNECTION: 0x8000,
  MULTI_STATEMENTS: 0x1_0000,
  MULTI_RESULTS: 0x2_0000,
  PS_MULTI_RESULTS: 0x4_0000,
  PLUGIN_AUTH: 0x8_0000,
  CONNECT_ATTRS: 0x10_0000,
  PLUGIN_AUTH_LENENC_CLIENT_DATA: 0x20_0000,
  QUERY_ATTRIBUTES: 0x800_0000,
} as const;
const OFFERED = Object.values(CAPABILITY).reduce<number>((all, bit) => all | bit, 0);

// What caching_sha2_password answers a hash of the password with: that it
// is right, or that the server needs the password itself.
const FAST_AUTH_SUCCESS = [0x01, 0x03];
const PERFORM_FULL_AUTHENTICATION = [0x01, 0x04];

// What mysql2, from 3.26.6, asks after a query that may change the character
// set the session reads what the client sends in, such as SET NAMES, before
// it escapes any more values.
const CHARSET_QUERY = 'SELECT @@character_set_client';

// The flag of an execution that says how many parameters it sends.
const PARAMETER_COUNT_AVAILABLE = 0x08;
const SERVER_STATUS_AUTOCOMMIT = 0x02;

// MySQL's numbers for the types of columns and parameters.
const TYPE = {
  TINY: 1,
  LONG: 3,
  FLOAT: 4,
  DOUBLE: 5,
  NULL: 6,
  TIMESTAMP: 7,
  LONGLONG: 8,
  DATE: 10,
  DATETIME: 12,
  BIT: 16,
  JSON: 245,
  NEWDECIMAL: 246,
  BLOB: 252,
  VAR_STRING: 253,
} as const;

// The character sets of a column: bytes, and text.
const BINARY = 63;
const UTF8MB4 = 255;
// The character set the driver asks for as utf8mb4.
const UTF8MB4_GENERAL_CI = 45;

// A packet's payload, written as the protocol writes integers and strings:
// little-endian, and a length before each string.
class Writer {
  private readonly parts: Buffer[] = [];

  // An integer in that many bytes, either signed or not.
  int(value: number | bigint | string, bytes: number): this {
    const buffer = Buffer.alloc(8);
    buffer.writeBigUInt64LE(BigInt.asUintN(64, BigInt(value)));
    return this.raw(buffer.subarray(0, bytes));
  }

  // A length-encoded integer: one byte when it is small, or a marker and
  // then two, three or eight bytes.
  length(value: number | bigint): this {
    if (value < 0xfb) {
      return this.int(value, 1);
    }
    if (value < 0x1_0000) {
      return this.raw([0xfc]).int(value, 2);
    }
    if (value < 0x100_0000) {
      return this.raw([0xfd]).int(value, 3);
    }
    return this.raw([0xfe]).int(value, 8);
  }

  // A length-encoded string, of text or bytes.
  text(value: string | Uint8Array): this {
    const bytes = Buffer.from(value);
    return this.length(bytes.length).raw(bytes);
  }

  nul(value: string): this {
    return this.raw(Buffer.from(`${value}\0`));
  }

  float(value: number, bytes: 4 | 8): this {
    const buffer = Buffer.alloc(bytes);
    if (bytes === 4) {
      buffer.writeFloatLE(value);
    } else {
      buffer.writeDoubleLE(value);
    }
    return this.raw(buffer);
  }

  // A date and a time, `2026-11-23 10:00:00.123`, as their parts: as many of
  // them as the value has.
  datetime(text: string): this {
    const match = /^(\d{4})-(\d\d)-(\d\d)(?: (\d\d):(\d\d):(\d\d)(?:\.(\d{1,6}))?)?$/.exec(text);
    if (match === null) {
      throw new Error(`The test gave '${text}' as a date`);
    }
    const [, year = '', month = '', day = '', hour, minute = '', second = '', fraction] = match;
    const date = new Writer().int(year, 2).int(month, 1).int(day, 1);
    if (hour !== undefined) {
      date.int(hour, 1).int(minute, 1).int(second, 1);
    }
    if (fraction !== undefined) {
      date.int(fraction.padEnd(6, '0'), 4);
    }
    const bytes = date.done();
    return this.int(bytes.length, 1).raw(bytes);
  }

  raw(bytes: Uint8Array | number[]): this {
    this.parts.push(Buffer.from(bytes));
    return this;
  }

  done(): Buffer {
    return Buffer.concat(this.parts);
  }
}

// A packet a client sent, read from its start.
class Reader {
  private offset = 0;

  constructor(private readonly buffer: Buffer) {}

  int(bytes: number): number {
    const value = this.buffer.readUIntLE(this.offset, bytes);
    this.offset += bytes;
    return value;
  }

  length(): number {
    const first = this.int(1);
    if (first < 0xfb) {
      return first;
    }
    if (first === 0xfc) {
      return this.int(2);
    }
    if (first === 0xfd) {
      return this.int(3);
    }
    return Number(this.bigint());
  }

  bigint(): bigint {
    const value = this.buffer.readBigInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  double(): number {
    const value = this.buffer.readDoubleLE(this.offset);
    this.offset += 8;
    return value;
  }

  bytes(count: number): Buffer {
    const bytes = this.buffer.subarray(this.offset, this.offset + count);
    this.offset += count;
    return bytes;
  }

  text(): string {
    return this.bytes(this.length()).toString();
  }

  nul(): string {
    const end = this.buffer.indexOf(0, this.offset);
    const text = this.buffer.toString('utf8', this.offset, end);
    this.offset = end + 1;
    return text;
  }

  rest(): string {
    return this.bytes(this.buffer.length - this.offset).toString();
  }

  // A parameter's value, as the type the client sent it as.
  value(type: number): unknown {
    switch (type) {
      case TYPE.TINY:
        return this.int(1);
      case TYPE.DOUBLE:
        return this.double();
      case TYPE.LONGLONG:
        return this.bigint();
      case TYPE.VAR_STRING:
      case TYPE.BLOB:
      case TYPE.JSON:
        return this.text();
      default:
        throw new Error(`The driver sent a parameter of the type ${String(type)}`);
    }
  }

  get done(): boolean {
    return this.offset >= this.buffer.length;
  }
}

type Column = { name: string; type: number; charset: number; decimals: number; flags: number };

// An error MySQL raises.
type Refusal = { errno: number; sqlState: string; message: string };

// What an execution gives: rows, what a write did, an error, no reply ever,
// as for a statement that runs on, or the connection closed instead.
type Reply =
  | { columns: Column[]; rows: unknown[][] }
  | { affectedRows: number; insertId: number | bigint }
  | Refusal
  | 'hang'
  | 'drop';

// A value a client gave a parameter, and the type it sent it as.
type Param = { type: number; value: unknown };

type Execution = { sql: string; params: Param[] };

// What a client said in its handshake.
type Client = { user: string; database: string; flags: number; charset: number; attributes: Record<string, string> };

// A column of a result, as MySQL describes it: numbers, dates, JSON and bits
// in the character set of bytes, text in utf8mb4.
function column(name: string, type: number, more: Partial<Omit<Column, 'name' | 'type'>> = {}): Column {
  const text = type === TYPE.VAR_STRING || type === TYPE.BLOB;
  return { name, type, charset: text ? UTF8MB4 : BINARY, decimals: 0, flags: 0, ...more };
}

function result(columns: Column[], rows: unknown[][]): Reply {
  return { columns, rows };
}

function ok(affectedRows = 0, insertId: number | bigint = 0): Reply {
  return { affectedRows, insertId };
}

function refusal(errno: number, sqlState: string, message: string): Refusal {
  return { errno, sqlState, message };
}

// One connection a client made, as the server sees it.
class Session {
  client: Client | undefined;
  // The SQL of each query it ran and each statement it executed, in order.
  readonly log: string[] = [];
  readonly executed: Execution[] = [];
  // The SQL of each statement it prepared, and of each it closed.
  readonly prepared: string[] = [];
  readonly unprepared: string[] = [];
  closed = false;
  // The sequence number of the next packet the server sends, which follows
  // the one the client sent last.
  sequence = 0;
  readonly statements = new Map<number, { sql: string; params: number }>();
  nextStatement = 1;
  // Whether a statement runs on without a reply.
  hanging = false;

  constructor(
    // The thread MySQL runs the connection on, which KILL QUERY names.
    readonly id: number,
    readonly socket: Socket,
  ) {}

  // Whether the client and the server both have a capability.
  has(capability: number): boolean {
    return ((this.client?.flags ?? 0) & OFFERED & capability) !== 0;
  }

  send(payload: Writer): void {
    const body = payload.done();
    const header = Buffer.alloc(4);
    header.writeUIntLE(body.length, 0, 3);
    header.writeUInt8(this.sequence, 3);
    this.sequence = (this.sequence + 1) % 256;
    this.socket.write(Buffer.concat([header, body]));
  }

  ok(affectedRows: number | bigint = 0, insertId: number | bigint = 0): void {
    this.send(new Writer().int(0, 1).length(affectedRows).length(insertId).int(SERVER_STATUS_AUTOCOMMIT, 2).int(0, 2));
  }

  eof(): void {
    this.send(new Writer().int(0xfe, 1).int(0, 2).int(SERVER_STATUS_AUTOCOMMIT, 2));
  }

  refuse({ errno, sqlState, message }: Refusal): void {
    this.send(
      new Writer()
        .int(0xff, 1)
        .int(errno, 2)
        .raw(Buffer.from(`#${sqlState}${message}`)),
    );
  }

  // Stops the statement that runs, as KILL QUERY does: MySQL fails it.
  interrupt(): void {
    if (this.hanging && !this.closed) {
      this.hanging = false;
      this.refuse(refusal(1317, '70100', 'Query execution was interrupted'));
    }
  }

  // Ends an idle connection, as MySQL does once its wait_timeout passes: it
  // says why, outside of any command, and closes it.
  disconnect(): void {
    this.sequence = 0;
    this.refuse(refusal(4031, 'HY000', 'The client was disconnected by the server because of inactivity.'));
    this.socket.end();
  }
}

class FakeMysql {
  readonly sessions: Session[] = [];
  // The threads whose statement a client stopped, with KILL QUERY.
  readonly killed: number[] = [];
  // What MySQL finds wrong with a statement when it prepares it, if anything.
  check: (sql: string) => Refusal | undefined = () => undefined;
  // What a statement gives when it is executed. The server answers the
  // queries a client runs itself, such as SET and COMMIT.
  answer: (execution: Execution, session: Session) => Reply = () => ok();
  // How it signs users in: with a hash of the password alone, or, as MySQL 8
  // does, with caching_sha2_password. That takes the hash of a user whose
  // password it has in its cache, from an earlier sign-in, and asks for the
  // password itself when it doesn't.
  signIn: 'native' | 'cached' | 'uncached' = 'native';
  private readonly server = createServer((socket) => {
    this.serve(socket);
  });

  async start(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const session of this.sessions) {
      session.socket.destroy();
    }
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  // The connection a client made with that number, from 1.
  session(id: number): Session {
    const session = this.sessions[id - 1];
    if (session === undefined) {
      throw new Error(`No connection ${String(id)} was made`);
    }
    return session;
  }

  private serve(socket: Socket): void {
    const session = new Session(this.sessions.length + 1, socket);
    this.sessions.push(session);
    socket.on('close', () => {
      session.closed = true;
    });
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= 4 + pending.readUIntLE(0, 3)) {
        const length = pending.readUIntLE(0, 3);
        session.sequence = (pending.readUInt8(3) + 1) % 256;
        const reader = new Reader(pending.subarray(4, 4 + length));
        pending = pending.subarray(4 + length);
        if (session.client === undefined) {
          this.welcome(session, reader);
        } else {
          this.command(session, reader);
        }
      }
    });
    this.greet(session);
  }

  // The server's greeting: its version, the thread, the capabilities it
  // offers, and the scramble a password is hashed with. Any password will
  // do, so the scramble is fixed.
  private greet(session: Session): void {
    const scramble = Buffer.alloc(20, 7);
    session.send(
      new Writer()
        .int(10, 1)
        .nul('8.4.0')
        .int(session.id, 4)
        .raw(scramble.subarray(0, 8))
        .int(0, 1)
        .int(OFFERED & 0xffff, 2)
        .int(UTF8MB4, 1)
        .int(SERVER_STATUS_AUTOCOMMIT, 2)
        .int(OFFERED >>> 16, 2)
        .int(scramble.length + 1, 1)
        .raw(Buffer.alloc(10))
        .raw(scramble.subarray(8))
        .int(0, 1)
        .nul(this.signIn === 'native' ? 'mysql_native_password' : 'caching_sha2_password'),
    );
  }

  // The client's reply to the greeting, which the server accepts, unless it
  // needs the password itself: then it asks for it, and waits.
  private welcome(session: Session, reader: Reader): void {
    const flags = reader.int(4);
    reader.int(4);
    const charset = reader.int(1);
    reader.bytes(23);
    const user = reader.nul();
    reader.bytes((flags & CAPABILITY.PLUGIN_AUTH_LENENC_CLIENT_DATA) !== 0 ? reader.length() : reader.int(1));
    const database = (flags & CAPABILITY.CONNECT_WITH_DB) !== 0 ? reader.nul() : '';
    if ((flags & CAPABILITY.PLUGIN_AUTH) !== 0) {
      reader.nul();
    }
    const attributes: Record<string, string> = {};
    if ((flags & CAPABILITY.CONNECT_ATTRS) !== 0) {
      reader.length();
      while (!reader.done) {
        attributes[reader.text()] = reader.text();
      }
    }
    session.client = { user, database, flags, charset, attributes };
    if (this.signIn === 'uncached') {
      session.send(new Writer().raw(PERFORM_FULL_AUTHENTICATION));
      return;
    }
    if (this.signIn === 'cached') {
      session.send(new Writer().raw(FAST_AUTH_SUCCESS));
    }
    session.ok();
  }

  private command(session: Session, reader: Reader): void {
    const command = reader.int(1);
    switch (command) {
      case COM_QUERY:
        this.query(session, reader);
        return;
      case COM_STMT_PREPARE:
        this.prepare(session, reader.rest());
        return;
      case COM_STMT_EXECUTE:
        this.execute(session, reader);
        return;
      case COM_STMT_CLOSE: {
        // Closing a statement has no reply. The driver closes one it forgets
        // twice, and MySQL ignores a statement it doesn't have.
        const id = reader.int(4);
        const statement = session.statements.get(id);
        if (statement !== undefined) {
          session.unprepared.push(statement.sql);
          session.statements.delete(id);
        }
        return;
      }
      case COM_PING:
        session.ok();
        return;
      case COM_QUIT:
        session.socket.end();
        return;
      default:
        throw new Error(`The driver sent the command ${String(command)}`);
    }
  }

  // A query in text, which comes with no attributes from the driver, and
  // succeeds. The driver's own query for the session's character set gets
  // its answer, and stays out of the log, since only some versions of mysql2
  // send it.
  private query(session: Session, reader: Reader): void {
    if (session.has(CAPABILITY.QUERY_ATTRIBUTES)) {
      if (reader.length() !== 0) {
        throw new Error('The driver sent a query with attributes');
      }
      reader.length();
    }
    const sql = reader.rest();
    if (sql === CHARSET_QUERY) {
      this.charset(session);
      return;
    }
    session.log.push(sql);
    const kill = /^KILL QUERY (\d+)$/.exec(sql);
    if (kill !== null) {
      const id = Number(kill[1]);
      this.killed.push(id);
      this.sessions[id - 1]?.interrupt();
    }
    session.ok();
  }

  // The character set the session reads what the client sends in, which is
  // utf8mb4, as MySQL gives it: a result in text of one column and one row.
  private charset(session: Session): void {
    session.send(new Writer().length(1));
    session.send(definition(column('@@character_set_client', TYPE.VAR_STRING)));
    session.eof();
    session.send(new Writer().text('utf8mb4'));
    session.eof();
  }

  // A statement prepared, or refused as `check` says. MySQL describes its
  // parameters, each a ?, which the SQL of these tests has nowhere else, as
  // text, so that the driver sends each value as its JavaScript type
  // says; and no columns, which the driver reads from each execution's
  // result instead.
  private prepare(session: Session, sql: string): void {
    session.prepared.push(sql);
    const refused = this.check(sql);
    if (refused !== undefined) {
      session.refuse(refused);
      return;
    }
    const id = session.nextStatement++;
    const params = sql.split('?').length - 1;
    session.statements.set(id, { sql, params });
    session.send(new Writer().int(0, 1).int(id, 4).int(0, 2).int(params, 2).int(0, 1).int(0, 2));
    if (params > 0) {
      for (let index = 0; index < params; index += 1) {
        session.send(definition(column('?', TYPE.VAR_STRING, { charset: BINARY })));
      }
      session.eof();
    }
  }

  // A prepared statement executed with the values of its parameters: a
  // bitmap of those that are NULL, the type of each, and the others' values.
  private execute(session: Session, reader: Reader): void {
    const id = reader.int(4);
    const statement = session.statements.get(id);
    if (statement === undefined) {
      throw new Error(`The driver executed the statement ${String(id)}, which it didn't prepare`);
    }
    const flags = reader.int(1);
    reader.int(4);
    const attributes = session.has(CAPABILITY.QUERY_ATTRIBUTES);
    const count = attributes && (flags & PARAMETER_COUNT_AVAILABLE) !== 0 ? reader.length() : statement.params;
    const params: Param[] = [];
    if (count > 0) {
      const nulls = reader.bytes((count + 7) >> 3);
      if (reader.int(1) !== 1) {
        throw new Error('The driver sent no types for the parameters');
      }
      const types: number[] = [];
      for (let index = 0; index < count; index += 1) {
        types.push(reader.int(1));
        reader.int(1);
        if (attributes) {
          reader.text();
        }
      }
      types.forEach((type, index) => {
        const isNull = ((nulls[index >> 3] ?? 0) & (1 << (index & 7))) !== 0;
        params.push({ type, value: isNull ? null : reader.value(type) });
      });
    }
    const execution = { sql: statement.sql, params };
    session.log.push(statement.sql);
    session.executed.push(execution);
    this.reply(session, this.answer(execution, session));
  }

  // A reply as MySQL writes it for a prepared statement: rows in the binary
  // protocol, after the definitions of their columns.
  private reply(session: Session, reply: Reply): void {
    if (reply === 'hang') {
      session.hanging = true;
    } else if (reply === 'drop') {
      session.socket.destroy();
    } else if ('errno' in reply) {
      session.refuse(reply);
    } else if ('affectedRows' in reply) {
      session.ok(reply.affectedRows, reply.insertId);
    } else {
      session.send(new Writer().length(reply.columns.length));
      for (const column of reply.columns) {
        session.send(definition(column));
      }
      session.eof();
      for (const row of reply.rows) {
        session.send(binaryRow(reply.columns, row));
      }
      session.eof();
    }
  }
}

function definition(column: Column): Writer {
  return new Writer()
    .text('def')
    .text('shop')
    .text('')
    .text('')
    .text(column.name)
    .text(column.name)
    .length(0x0c)
    .int(column.charset, 2)
    .int(255, 4)
    .int(column.type, 1)
    .int(column.flags, 2)
    .int(column.decimals, 1)
    .int(0, 2);
}

// A row in the binary protocol: a bitmap of its NULLs, which starts at its
// third bit, and the other values, each as its column's type says.
function binaryRow(columns: Column[], row: unknown[]): Writer {
  const nulls = Buffer.alloc((columns.length + 7 + 2) >> 3);
  const values = new Writer();
  columns.forEach(({ type }, index) => {
    const value = row[index];
    if (value === null || value === undefined) {
      nulls.writeUInt8(nulls.readUInt8((index + 2) >> 3) | (1 << ((index + 2) & 7)), (index + 2) >> 3);
      return;
    }
    switch (type) {
      case TYPE.TINY:
        values.int(value as number, 1);
        break;
      case TYPE.LONG:
        values.int(value as number, 4);
        break;
      case TYPE.LONGLONG:
        values.int(value as number | bigint | string, 8);
        break;
      case TYPE.FLOAT:
        values.float(value as number, 4);
        break;
      case TYPE.DOUBLE:
        values.float(value as number, 8);
        break;
      case TYPE.DATE:
      case TYPE.DATETIME:
      case TYPE.TIMESTAMP:
        values.datetime(value as string);
        break;
      default:
        // Decimals, text, JSON, bytes and bits: a string, of text or bytes.
        values.text(value as string | Uint8Array);
    }
  });
  return new Writer().int(0, 1).raw(nulls).raw(values.done());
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

// Waits for what the server sees to catch up with the client, which closes
// and opens connections on its own time.
async function until(condition: () => boolean): Promise<void> {
  for (let tries = 0; !condition(); tries += 1) {
    if (tries === 200) {
      throw new Error('It did not happen in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const SET_UP = "SET NAMES utf8mb4, time_zone = '+00:00', max_execution_time = 30000";

let fake: FakeMysql;
let port: number;
const connectors: MysqlConnector[] = [];

beforeEach(async () => {
  fake = new FakeMysql();
  port = await fake.start();
});

afterEach(async () => {
  await Promise.all(connectors.splice(0).map((connector) => connector.close()));
  await fake.stop();
});

function connectorOf(config: Partial<MysqlConnectorConfig> = {}, queries: MysqlQuery[] = []) {
  const events = new Events();
  const connector = new MysqlConnector(
    'shop',
    'The shop',
    { host: '127.0.0.1', port, user: 'shop', password: 'hello', database: 'shop', ...config },
    queries,
    events,
  );
  connectors.push(connector);
  return { connector, events };
}

async function failure(connector: MysqlConnector, request: MysqlConnectorRequest): Promise<MysqlConnectorError> {
  try {
    await connector.do(request);
  } catch (error) {
    if (error instanceof MysqlConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('The request did not fail');
}

const orderColumns = [
  column('id', TYPE.LONG),
  column('status', TYPE.VAR_STRING),
  column('total', TYPE.NEWDECIMAL, { decimals: 2 }),
  column('created_at', TYPE.TIMESTAMP, { decimals: 3 }),
];

const kindColumns = [
  column('i', TYPE.LONG),
  column('b', TYPE.LONGLONG),
  column('n', TYPE.NEWDECIMAL, { decimals: 10 }),
  column('f', TYPE.FLOAT),
  column('d', TYPE.DATE),
  column('t', TYPE.DATETIME, { decimals: 3 }),
  column('tz', TYPE.TIMESTAMP, { decimals: 3 }),
  column('j', TYPE.JSON),
  column('data', TYPE.VAR_STRING, { charset: BINARY }),
  column('bits', TYPE.BIT),
  column('notes', TYPE.BLOB),
];

describe('MysqlConnector with the driver', () => {
  it('connects as its settings say, with its name, asking for neither local files nor several statements at once', async () => {
    const { connector } = connectorOf({ applicationName: 'orders-service' });
    await connector.do({ sql: 'SELECT 1' });
    const { client, log } = fake.session(1);
    expect(client).toMatchObject({
      user: 'shop',
      database: 'shop',
      charset: UTF8MB4_GENERAL_CI,
      attributes: expect.objectContaining({ program_name: 'orders-service' }) as unknown,
    });
    expect((client?.flags ?? 0) & (CAPABILITY.LOCAL_FILES | CAPABILITY.MULTI_STATEMENTS)).toBe(0);
    expect(log).toEqual([SET_UP, 'START TRANSACTION', 'SELECT 1', 'COMMIT']);
  });

  // The handshake's utf8mb4_general_ci isn't the collation of MySQL 8's
  // tables, so a text of JSON_TABLE couldn't be compared with a column (issue
  // #418). SET NAMES without COLLATE takes the server's default for utf8mb4.
  it("sets the session's texts to utf8mb4 with the server's own collation, before anything else", async () => {
    const { connector } = connectorOf();
    await connector.do({ sql: 'SELECT 1' });
    const [first] = fake.session(1).log;
    expect(first).toMatch(/^SET NAMES utf8mb4, /);
    expect(first).not.toMatch(/COLLATE/i);
  });

  it('runs one of its queries, which MySQL checked when the service started, and gives its rows as JSON data', async () => {
    const query = new MysqlQuery(
      'order-by-id',
      undefined,
      'SELECT id, status, total, created_at FROM tessere_orders WHERE id = :id',
    );
    fake.answer = ({ params }) =>
      result(orderColumns, params[0]?.value === 1 ? [[1, 'open', '12.50', '2026-11-23 10:00:00.000']] : []);
    const { connector } = connectorOf({}, [query]);
    await connector.checkQueries();
    await expect(connector.do({ query, params: { id: 1 } })).resolves.toEqual({
      rows: [{ id: 1, status: 'open', total: 12.5, created_at: '2026-11-23T10:00:00.000Z' }],
      rowCount: 1,
      row: { id: 1, status: 'open', total: 12.5, created_at: '2026-11-23T10:00:00.000Z' },
      insertId: null,
    });
    await expect(connector.do({ query, params: { id: 99 } })).resolves.toMatchObject({ row: null, rowCount: 0 });
    const sql = 'SELECT id, status, total, created_at FROM tessere_orders WHERE id = ?';
    const session = fake.session(1);
    // Checked and forgotten, then prepared again to run, once.
    expect(session.prepared).toEqual([sql, sql]);
    expect(session.unprepared).toEqual([sql]);
    // A number goes as a double, since MySQL said nothing of its type.
    expect(session.executed.map(({ params }) => params)).toEqual([
      [{ type: TYPE.DOUBLE, value: 1 }],
      [{ type: TYPE.DOUBLE, value: 99 }],
    ]);
  });

  it('gives the id an insert made, and runs the statements of a text in one transaction, on one connection', async () => {
    fake.answer = ({ sql }) =>
      sql.startsWith('INSERT')
        ? ok(1, 5)
        : result([column('id', TYPE.LONG), column('total', TYPE.NEWDECIMAL, { decimals: 2 })], [[5, '1.00']]);
    const { connector } = connectorOf();
    await expect(
      connector.do({
        sql: 'INSERT INTO tessere_orders (customer_id, total) VALUES (:customer, :total)',
        params: { customer: 2, total: 9.99 },
      }),
    ).resolves.toEqual({ rows: [], rowCount: 1, row: null, insertId: 5 });
    const sql =
      'INSERT INTO tessere_orders (customer_id, total) VALUES (:customer, :total);\n SELECT id, total FROM tessere_orders WHERE id = LAST_INSERT_ID()';
    await expect(connector.do({ sql, params: { customer: 1, total: 1 } })).resolves.toMatchObject({
      row: { id: 5, total: 1 },
    });
    expect(fake.sessions).toHaveLength(1);
    expect(fake.session(1).log.slice(-4)).toEqual([
      'START TRANSACTION',
      'INSERT INTO tessere_orders (customer_id, total) VALUES (?, ?)',
      'SELECT id, total FROM tessere_orders WHERE id = LAST_INSERT_ID()',
      'COMMIT',
    ]);
  });

  it('rolls back every statement of a text when one fails, and keeps the connection', async () => {
    fake.answer = ({ sql }) =>
      sql.startsWith('DELETE')
        ? ok(2)
        : refusal(
            1452,
            '23000',
            'Cannot add or update a child row: a foreign key constraint fails (`shop`.`tessere_orders`, CONSTRAINT `tessere_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `tessere_customers` (`id`))',
          );
    const { connector } = connectorOf();
    const error = await failure(connector, {
      sql: 'DELETE FROM tessere_orders WHERE customer_id = :customer;\n INSERT INTO tessere_orders (customer_id, total) VALUES (:missing, 1)',
      params: { customer: 1, missing: 999 },
    });
    expect(error).toMatchObject({
      code: 'MYSQL_CONSTRAINT',
      errno: 1452,
      sqlState: '23000',
      constraint: 'tessere_orders_customer',
      table: 'tessere_orders',
    });
    const session = fake.session(1);
    expect(session.log).toEqual([
      SET_UP,
      'START TRANSACTION',
      'DELETE FROM tessere_orders WHERE customer_id = ?',
      'INSERT INTO tessere_orders (customer_id, total) VALUES (?, 1)',
      'ROLLBACK',
    ]);
    expect(session.closed).toBe(false);
  });

  it('sends each value as its type, and converts each type of column, refusing a number it would round', async () => {
    const { connector } = connectorOf();
    await connector.do({
      sql: "INSERT INTO tessere_kinds VALUES (:i, :b, :n, :f, :d, :t, :tz, :j, UNHEX(:hex), b'101', :notes)",
      params: {
        i: 7,
        b: '9007199254740991',
        n: '12.50',
        f: 0.1,
        d: '2026-11-23',
        t: '2026-11-23 10:00:00.123',
        tz: '2026-11-23 10:00:00.123',
        j: [1, { a: 'b' }],
        hex: '6869',
        notes: null,
      },
    });
    const text = (value: string): Param => ({ type: TYPE.VAR_STRING, value });
    expect(fake.session(1).executed[0]?.params).toEqual([
      { type: TYPE.DOUBLE, value: 7 },
      text('9007199254740991'),
      text('12.50'),
      { type: TYPE.DOUBLE, value: 0.1 },
      text('2026-11-23'),
      text('2026-11-23 10:00:00.123'),
      text('2026-11-23 10:00:00.123'),
      text('[1,{"a":"b"}]'),
      text('6869'),
      { type: TYPE.NULL, value: null },
    ]);

    fake.answer = () =>
      result(kindColumns, [
        [
          7,
          '9007199254740991',
          '12.5000000000',
          0.1,
          '2026-11-23',
          '2026-11-23 10:00:00.123',
          '2026-11-23 10:00:00.123',
          '[1, {"a": "b"}]',
          Buffer.from('hi'),
          Buffer.from([5]),
          'text',
        ],
        kindColumns.map(() => null),
      ]);
    await expect(connector.do({ sql: 'SELECT * FROM tessere_kinds' })).resolves.toMatchObject({
      rows: [
        {
          i: 7,
          b: 9007199254740991,
          n: 12.5,
          f: 0.1,
          d: '2026-11-23',
          t: '2026-11-23T10:00:00.123',
          tz: '2026-11-23T10:00:00.123Z',
          j: [1, { a: 'b' }],
          data: 'aGk=',
          bits: 5,
          notes: 'text',
        },
        Object.fromEntries(kindColumns.map(({ name }) => [name, null])),
      ],
    });

    fake.answer = () => result([column('b', TYPE.LONGLONG)], [['9007199254740993']]);
    await expect(failure(connector, { sql: 'SELECT 9007199254740993 AS b' })).resolves.toMatchObject({
      code: 'MYSQL_UNSAFE_NUMBER',
      column: 'b',
    });
    expect(fake.session(1).log.at(-1)).toBe('ROLLBACK');
  });

  it('gives a constraint and a type error without the values', async () => {
    fake.answer = ({ sql }) =>
      sql.startsWith('INSERT INTO tessere_customers')
        ? refusal(1062, '23000', "Duplicate entry 'ann@example.com' for key 'tessere_customers.email'")
        : refusal(1366, 'HY000', "Incorrect integer value: 'secret-text' for column 'i' at row 1");
    const { connector, events } = connectorOf();
    const duplicate = await failure(connector, {
      sql: 'INSERT INTO tessere_customers (name, email) VALUES (:name, :email)',
      params: { name: 'Ann', email: 'ann@example.com' },
    });
    expect(duplicate).toMatchObject({
      code: 'MYSQL_CONSTRAINT',
      errno: 1062,
      sqlState: '23000',
      constraint: 'tessere_customers.email',
    });
    const value = await failure(connector, {
      sql: 'INSERT INTO tessere_kinds (i) VALUES (:i)',
      params: { i: 'secret-text' },
    });
    expect(value).toMatchObject({ code: 'MYSQL_INVALID_VALUE', errno: 1366, column: 'i' });
    expect(JSON.stringify([duplicate.message, value.message, events.emitted])).not.toMatch(
      /ann@example\.com|secret-text/,
    );
  });

  it('makes the session of a read-only connector READ ONLY, so that MySQL refuses every write', async () => {
    fake.answer = ({ sql }, session) => {
      if (!sql.startsWith('UPDATE')) {
        return result([column('n', TYPE.LONGLONG)], [[3]]);
      }
      return session.log.includes('SET SESSION TRANSACTION READ ONLY')
        ? refusal(1792, '25006', 'Cannot execute statement in a READ ONLY transaction.')
        : ok(3);
    };
    const { connector } = connectorOf({ readOnly: true });
    await expect(connector.do({ sql: 'SELECT COUNT(*) AS n FROM tessere_orders' })).resolves.toMatchObject({
      row: { n: 3 },
    });
    await expect(failure(connector, { sql: "UPDATE tessere_orders SET status = 'x'" })).resolves.toMatchObject({
      code: 'MYSQL_READ_ONLY',
      errno: 1792,
    });
    // A single statement needs no transaction of its own.
    expect(fake.session(1).log).toEqual([
      SET_UP,
      'SET SESSION TRANSACTION READ ONLY',
      'SELECT COUNT(*) AS n FROM tessere_orders',
      "UPDATE tessere_orders SET status = 'x'",
    ]);
  });

  it('drops the connection of a result with more than maxRows rows, rather than read the rest', async () => {
    fake.answer = () => result([column('id', TYPE.LONG)], [[1], [2], [3]]);
    const { connector } = connectorOf({ maxRows: 2 });
    await expect(failure(connector, { sql: 'SELECT id FROM tessere_orders' })).resolves.toMatchObject({
      code: 'MYSQL_TOO_MANY_ROWS',
    });
    const session = fake.session(1);
    await until(() => session.closed);
    expect(session.log).toEqual([SET_UP, 'START TRANSACTION', 'SELECT id FROM tessere_orders']);
  });

  it('names a query that MySQL refuses when the service starts, having forgotten those it checked', async () => {
    fake.check = (sql) =>
      sql.includes('tessere_orderz') ? refusal(1146, '42S02', "Table 'shop.tessere_orderz' doesn't exist") : undefined;
    const { connector } = connectorOf({}, [
      new MysqlQuery('order-by-id', undefined, 'SELECT id FROM tessere_orders WHERE id = :id'),
      new MysqlQuery('broken', undefined, 'SELECT id FROM tessere_orderz'),
    ]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      query: 'broken',
      errno: 1146,
      sqlState: '42S02',
      message: "MysqlConnector 'shop': the query 'broken' is not valid: Table 'shop.tessere_orderz' doesn't exist",
    });
    const session = fake.session(1);
    expect(session.prepared).toEqual(['SELECT id FROM tessere_orders WHERE id = ?', 'SELECT id FROM tessere_orderz']);
    expect(session.unprepared).toEqual(['SELECT id FROM tessere_orders WHERE id = ?']);
    expect(session.executed).toEqual([]);
  });

  it("stops the start when the database can't be reached, saying how to start without checking", async () => {
    await fake.stop();
    const { connector } = connectorOf({ timeout: 2000 }, [new MysqlQuery('one', undefined, 'SELECT 1')]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message: containing("can't check its queries, since the database can't be reached: connect ECONNREFUSED"),
    });
  });

  it('says to set ssl, when the service starts, if MySQL takes the password only over TLS', async () => {
    fake.signIn = 'uncached';
    const { connector } = connectorOf({}, [new MysqlQuery('one', undefined, 'SELECT 1')]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message:
        "MysqlConnector 'shop' can't check its queries: MySQL takes this user's password only over TLS, so set ssl = \"require\", or \"verify\", in the connector's Config",
      // The driver's own error, which the connector tells by its code.
      cause: { code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' },
    });
  });

  it('says to set ssl, in a step, if MySQL takes the password only over TLS', async () => {
    fake.signIn = 'uncached';
    const { connector } = connectorOf();
    await expect(failure(connector, { sql: 'SELECT 1' })).resolves.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message:
        'The SQL of the step failed: MySQL takes this user\'s password only over TLS, so set ssl = "require", or "verify", in the connector\'s Config',
      cause: { code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' },
    });
  });

  it('signs in without TLS a user whose password MySQL has in its cache', async () => {
    fake.signIn = 'cached';
    const { connector } = connectorOf();
    await connector.do({ sql: 'SELECT 1' });
    expect(fake.session(1).log).toEqual([SET_UP, 'START TRANSACTION', 'SELECT 1', 'COMMIT']);
  });

  it('stops a statement that takes too long, from a connection of its own, and drops its connection, committing nothing', async () => {
    fake.answer = ({ sql }) => (sql.startsWith('UPDATE') ? 'hang' : result([column('one', TYPE.LONGLONG)], [[1]]));
    const { connector } = connectorOf({ timeout: 300 });
    await expect(
      failure(connector, { sql: "UPDATE tessere_orders SET status = IF(SLEEP(2) = 0, 'slept', 'woken')" }),
    ).resolves.toMatchObject({
      code: 'MYSQL_TIMEOUT',
      message: 'The SQL of the step failed: it took longer than 300 milliseconds',
    });
    const running = fake.session(1);
    await until(() => running.closed && fake.killed.length > 0);
    expect(fake.killed).toEqual([running.id]);
    expect(running.log).toEqual([
      "SET NAMES utf8mb4, time_zone = '+00:00', max_execution_time = 300",
      'START TRANSACTION',
      "UPDATE tessere_orders SET status = IF(SLEEP(2) = 0, 'slept', 'woken')",
    ]);
    expect(fake.session(2).log).toEqual([`KILL QUERY ${String(running.id)}`]);
    await expect(connector.do({ sql: 'SELECT 1 AS one' })).resolves.toMatchObject({ row: { one: 1 } });
    expect(fake.session(3).log.at(-1)).toBe('COMMIT');
  });

  it('tries again on a new connection when one is lost before the commit', async () => {
    let calls = 0;
    fake.answer = () => {
      calls += 1;
      return calls === 1 ? 'drop' : result([column('one', TYPE.LONGLONG)], [[1]]);
    };
    const { connector, events } = connectorOf({ retryCount: 1 });
    await expect(connector.do({ sql: 'SELECT 1 AS one' })).resolves.toMatchObject({ row: { one: 1 } });
    expect(events.named('call.retried')).toEqual([
      expect.objectContaining({ attempt: 1, error: 'Connection lost: The server closed the connection.' }),
    ]);
    expect(fake.session(2).log).toEqual([SET_UP, 'START TRANSACTION', 'SELECT 1 AS one', 'COMMIT']);
  });

  it('reports an idle connection that MySQL ends, and makes a new one for the next step', async () => {
    const { connector, events } = connectorOf();
    await connector.do({ sql: 'SELECT 1' });
    fake.session(1).disconnect();
    await until(() => events.named('connection.lost').length > 0);
    expect(events.named('connection.lost')).toEqual([
      { error: containing('disconnected by the server because of inactivity') },
    ]);
    await connector.do({ sql: 'SELECT 2' });
    expect(fake.session(2).log).toEqual([SET_UP, 'START TRANSACTION', 'SELECT 2', 'COMMIT']);
  });
});
