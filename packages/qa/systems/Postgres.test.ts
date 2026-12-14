import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { PostgresConnector } from '@tessere/connector-postgres';
import type { PostgresConnectorConfig } from '@tessere/connector-postgres';
import { DATABASE, HOST, portOf, startService, USERS } from './Systems';

// The Postgres connector against a Postgres server (NFR-024): a script from
// HTTP to its table and back, and then only what the connector's unit tests
// can't show. They run it against Postgres itself, but as PGlite, which signs
// anyone in as the superuser and runs everything in one session. So these
// tests are about signing in, and about what goes on between connections. The
// tables and the user are those of postgres.sql.

jest.setTimeout(60_000);

// The seats of a theatre. Of requests for one seat at once, the unique index
// lets one through, and makes the others wait for it.
const SCRIPT = `Service
  name = "Seats in Postgres"

  Config
    port = %env(PORT)%
    pg_url = %secret(PG_URL)%

  PostgresConnector(theatre)
    Config
      connectionString = {{ config.pg_url }}
    Queries
      Query(sell-seat)
        sql = "INSERT INTO tickets (seat, price, holder) VALUES (:seat, :price, :holder) ON CONFLICT (seat) DO NOTHING RETURNING id"
      Query(ticket-by-seat)
        sql = "SELECT id, price, holder FROM tickets WHERE seat = :seat"

  HttpListener(api)
    Config
      port = {{ config.port }}
      host = "127.0.0.1"
    Routes
      Route(sell)
        method = "POST"
        path = "/tickets"
        Handlers
          Handler
            Workflow(@sell-seat)
              params = {{ request.body }}
            Responders
              Responder(sold)
                condition = {{ workflow.sold }}
                statusCode = 201
                body = {{ workflow }}
              Responder(taken)
                statusCode = 409
                body = {{ workflow }}
      Route(ticket)
        method = "GET"
        path = "/tickets/{seat}"
        Handlers
          Handler
            Workflow(@get-ticket)
              params
                seat = {{ request.params.seat }}
            Responders
              Responder
                body = {{ workflow }}

  Workflow(sell-seat)
    Params
      seat: string
      price: number
      holder:
        name: string
        guests: [string]
    Result
      sold: boolean
      id?: integer
      resolver = {{ ({ sold: state.ticket.rowCount === 1, id: state.ticket.row?.id }) }}
    Steps
      ConnectorStep(ticket)
        connector = @theatre
        options
          query = @sell-seat
          params = {{ params }}

  Workflow(get-ticket)
    Params
      seat: string
    Result
      id: integer
      price: number
      holder:
        name: string
        guests: [string]
      resolver = {{ state.ticket.row }}
    Steps
      ConnectorStep(ticket)
        connector = @theatre
        options
          query = @ticket-by-seat
          params = {{ params }}
`;

const open: { close(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((one) => one.close()));
});

function connect(config: PostgresConnectorConfig = {}) {
  const where = { host: HOST, port: portOf('postgres'), database: DATABASE, ...USERS.postgres };
  const emit = jest.fn<(name: string, data?: unknown) => void>();
  const connector = new PostgresConnector('check', undefined, { ...where, timeout: 10_000, ...config }, [], { emit });
  open.push(connector);
  return { connector, emit };
}

// Waits for what the server does in its own time.
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + 10_000;
  while (!(await done())) {
    if (Date.now() > end) {
      throw new Error('It did not happen within 10 seconds');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

it('runs a script from HTTP to its table and back, and sells a seat once for ten requests at once', async () => {
  const { user, password } = USERS.postgres;
  const service = await startService(SCRIPT, {
    PG_URL: `postgresql://${user}:${password}@${HOST}:${String(portOf('postgres'))}/${DATABASE}`,
  });
  open.push(service);

  const tickets = Array.from({ length: 10 }, (_item, index) => ({
    seat: 'A1',
    price: 12.5,
    holder: { name: `Holder ${index}`, guests: ['Ada', 'Zoë'] },
  }));
  const all = await Promise.all(tickets.map((ticket) => service.call('POST', '/tickets', ticket)));
  const sold = all.findIndex(({ status }) => status === 201);
  expect(all[sold]).toEqual({ status: 201, body: { sold: true, id: expect.any(Number) } });
  expect(all.filter(({ status }) => status === 409)).toHaveLength(9);
  await expect(service.call('GET', '/tickets/A1')).resolves.toEqual({
    status: 200,
    body: { id: (all[sold]?.body as { id: number }).id, price: 12.5, holder: tickets[sold]?.holder },
  });
});

describe('signing in', () => {
  it('takes a password with SCRAM, and refuses a wrong one', async () => {
    await expect(connect().connector.do({ sql: 'SELECT system_user AS signed_in' })).resolves.toMatchObject({
      row: { signed_in: 'scram-sha-256:tester' },
    });
    await expect(connect({ password: 'wrong' }).connector.do({ sql: 'SELECT 1 AS one' })).rejects.toMatchObject({
      code: 'PG_CONNECTION',
      sqlState: '28P01',
    });
  });

  it('says that the server has no TLS with ssl = "require"', async () => {
    await expect(connect({ ssl: 'require' }).connector.do({ sql: 'SELECT 1 AS one' })).rejects.toMatchObject({
      code: 'PG_CONNECTION',
      message: 'The SQL of the step failed: The server does not support SSL connections',
    });
  });
});

describe('the session', () => {
  it('is in UTC, though the server is not', async () => {
    await expect(
      connect().connector.do({
        sql: "SELECT reset_val AS theirs, CAST(:at AS timestamptz) AS at FROM pg_settings WHERE name = 'TimeZone'",
        params: { at: '2027-07-10T09:30:00' },
      }),
    ).resolves.toMatchObject({ row: { theirs: 'Asia/Karachi', at: '2027-07-10T09:30:00Z' } });
  });

  it('refuses what the user has no right to, and every write with readOnly', async () => {
    await expect(connect().connector.do({ sql: 'SELECT total FROM takings' })).rejects.toMatchObject({
      code: 'PG_PERMISSION',
      sqlState: '42501',
    });
    const { connector } = connect({ readOnly: true });
    await expect(connector.do({ sql: "INSERT INTO counters (name) VALUES ('read-only')" })).rejects.toMatchObject({
      code: 'PG_READ_ONLY',
      sqlState: '25006',
    });
    await expect(connector.do({ sql: 'SELECT 1 AS one' })).resolves.toMatchObject({ row: { one: 1 } });
  });
});

describe('connections', () => {
  it('are at most poolSize, which steps at once wait for', async () => {
    const { connector } = connect({ poolSize: 2 });
    const all = await Promise.all(
      Array.from({ length: 6 }, () => connector.do({ sql: 'SELECT pg_backend_pid() AS pid FROM pg_sleep(0.2)' })),
    );
    expect(new Set(all.map(({ row }) => row?.pid)).size).toBe(2);
  });

  it('that lock each other out fail with PG_CONFLICT for one, and for none with retries', async () => {
    const { connector: db } = connect();
    await db.do({ sql: "INSERT INTO counters (name) VALUES ('lock 1'), ('lock 2')" });
    const cross = async (config: PostgresConnectorConfig) => {
      const { connector } = connect(config);
      const both = (first: string, second: string) =>
        connector.do({
          sql: 'UPDATE counters SET n = n + 1 WHERE name = :first; SELECT pg_sleep(1); UPDATE counters SET n = n + 1 WHERE name = :second',
          params: { first, second },
        });
      const all = await Promise.allSettled([both('lock 1', 'lock 2'), both('lock 2', 'lock 1')]);
      const { rows } = await db.do({ sql: "SELECT n FROM counters WHERE name LIKE 'lock %'" });
      return { failed: all.flatMap((one) => (one.status === 'rejected' ? [one.reason as unknown] : [])), rows };
    };
    await expect(cross({ retryCount: 0 })).resolves.toEqual({
      failed: [expect.objectContaining({ code: 'PG_CONFLICT', sqlState: '40P01' })],
      rows: [{ n: 1 }, { n: 1 }],
    });
    await expect(cross({ retryCount: 2, retryDelay: 50 })).resolves.toEqual({
      failed: [],
      rows: [{ n: 3 }, { n: 3 }],
    });
  });

  // Postgres doesn't notice that the connection of a statement was dropped, so
  // without its own timeout the row would stay locked for a minute.
  it('stop and undo a step that takes too long, so that the next can change the same row', async () => {
    const { connector: db } = connect();
    await db.do({ sql: "INSERT INTO counters (name) VALUES ('slow')" });
    await expect(
      connect({ timeout: 1000 }).connector.do({
        sql: "UPDATE counters SET n = 77 WHERE name = 'slow'; SELECT pg_sleep(60)",
      }),
    ).rejects.toMatchObject({ code: 'PG_TIMEOUT' });
    await expect(
      db.do({ sql: "UPDATE counters SET n = n + 1 WHERE name = 'slow' RETURNING n" }),
    ).resolves.toMatchObject({ row: { n: 1 } });
  });

  it('that the server ends while idle are reported, and replaced', async () => {
    const { connector, emit } = connect({ poolSize: 1 });
    const pid = async () => (await connector.do({ sql: 'SELECT pg_backend_pid() AS pid' })).row?.pid;
    const first = await pid();
    await connect().connector.do({ sql: 'SELECT pg_terminate_backend(:pid)', params: { pid: first } });
    await until(() => emit.mock.calls.some(([name]) => name === 'connection.lost'));
    await expect(pid()).resolves.not.toBe(first);
  });

  it('that the server ends while they run a step undo it, and the step is tried again', async () => {
    const { connector: db } = connect();
    await db.do({ sql: "INSERT INTO counters (name) VALUES ('ended')" });
    const { connector, emit } = connect({ applicationName: 'ended', retryCount: 1 });
    const step = connector.do({
      sql: "UPDATE counters SET n = n + 1 WHERE name = 'ended'; SELECT n FROM counters, pg_sleep(2) WHERE name = 'ended'",
    });
    const end =
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'ended' AND wait_event = 'PgSleep'";
    await until(async () => (await db.do({ sql: end })).rowCount === 1);
    await expect(step).resolves.toMatchObject({ row: { n: 1 } });
    expect(emit).toHaveBeenCalledWith('call.retried', expect.objectContaining({ attempt: 1, sqlState: '57P01' }));
  });
});
