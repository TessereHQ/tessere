import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { MysqlConnector, MysqlQuery } from '@tessere/connector-mysql';
import type { MysqlConnectorConfig } from '@tessere/connector-mysql';
import { DATABASE, HOST, portOf, startService, USERS } from './Systems';

// The MySQL connector against MySQL itself (NFR-024): a script from HTTP to
// its tables and back, and then what the connector's unit tests can't show
// with their stand-in for the server: how MySQL signs a user in, what it
// makes of the values it is sent, and its locks, transactions and errors. The
// tables and users are those of mysql.sql.

jest.setTimeout(60_000);

// The rooms of a music school, and the lessons in them. The first statement
// of book-room locks the room, so that bookings of it wait for each other.
const SCRIPT = `Service
  name = "Rooms in MySQL"

  Config
    port = %env(PORT)%
    mysql_url = %secret(MYSQL_URL)%

  MysqlConnector(school)
    Config
      connectionString = {{ config.mysql_url }}
      ssl = "require"
    Queries
      Query(add-room)
        sql = "INSERT INTO rooms (name, instruments, price) VALUES (:name, :instruments, :price)"
      Query(room-by-id)
        sql = "SELECT name, instruments, price, (SELECT COUNT(*) FROM lessons WHERE room_id = rooms.id) AS lessons FROM rooms WHERE id = :id"
      Query(book-room)
        sql = "SELECT id FROM rooms WHERE id = :room FOR UPDATE; INSERT INTO lessons (room_id, pupil, day) SELECT id, :pupil, :day FROM rooms WHERE id = :room AND NOT EXISTS (SELECT 1 FROM lessons WHERE room_id = :room AND day = :day)"

  HttpListener(api)
    Config
      port = {{ config.port }}
      host = "127.0.0.1"
    Routes
      Route(add)
        method = "POST"
        path = "/rooms"
        Handlers
          Handler
            Workflow(@add-room)
              params = {{ request.body }}
            Responders
              Responder
                statusCode = 201
                body = {{ workflow }}
      Route(room)
        method = "GET"
        path = "/rooms/{id}"
        Handlers
          Handler
            Workflow(@get-room)
              params
                id = {{ Number(request.params.id) }}
            Responders
              Responder
                body = {{ workflow }}
      Route(book)
        method = "POST"
        path = "/rooms/{id}/lessons"
        Handlers
          Handler
            Workflow(@book-room)
              params
                room = {{ Number(request.params.id) }}
                pupil = {{ request.body?.pupil }}
                day = {{ request.body?.day }}
            Responders
              Responder(booked)
                condition = {{ workflow.booked }}
                statusCode = 201
                body = {{ workflow }}
              Responder(taken)
                statusCode = 409
                body = {{ workflow }}

  Workflow(add-room)
    Params
      name: string
      instruments: [string]
      price: number
    Result
      id: integer
      resolver = {{ ({ id: state.room.insertId }) }}
    Steps
      ConnectorStep(room)
        connector = @school
        options
          query = @add-room
          params = {{ params }}

  Workflow(get-room)
    Params
      id: integer
    Result
      name: string
      instruments: [string]
      price: number
      lessons: integer
      resolver = {{ state.room.row }}
    Steps
      ConnectorStep(room)
        connector = @school
        options
          query = @room-by-id
          params = {{ params }}

  Workflow(book-room)
    Params
      room: integer
      pupil: string
      day: date
    Result
      booked: boolean
      lesson?: integer
      resolver = {{ ({ booked: state.lesson.rowCount === 1, lesson: state.lesson.insertId ?? undefined }) }}
    Steps
      ConnectorStep(lesson)
        connector = @school
        options
          query = @book-room
          params = {{ params }}
`;

const open: { close(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((one) => one.close()));
});

function connect(config: MysqlConnectorConfig = {}, queries: readonly MysqlQuery[] = []): MysqlConnector {
  const where = { host: HOST, port: portOf('mysql'), database: DATABASE, ...USERS.mysql };
  const connector = new MysqlConnector(
    'check',
    undefined,
    { ...where, ssl: 'require', timeout: 10_000, ...config },
    queries,
    { emit: () => undefined },
  );
  open.push(connector);
  return connector;
}

// Runs SQL as a step does, on a connector of its own unless one is given.
function run(sql: string, params: Readonly<Record<string, unknown>> = {}, connector = connect()) {
  return connector.do({ sql, params });
}

const ONE = 'SELECT 1 AS one';

it('runs a script from HTTP to its tables and back, and books a room once for ten requests at once', async () => {
  const { user, password } = USERS.mysql;
  const service = await startService(SCRIPT, {
    MYSQL_URL: `mysql://${user}:${password}@${HOST}:${String(portOf('mysql'))}/${DATABASE}`,
  });
  open.push(service);

  const room = { name: 'Attic', instruments: ['piano', 'violin'], price: 12.5 };
  const added = await service.call('POST', '/rooms', room);
  expect(added).toEqual({ status: 201, body: { id: expect.any(Number) } });
  const path = `/rooms/${String((added.body as { id: number }).id)}`;
  await expect(service.call('GET', path)).resolves.toEqual({ status: 200, body: { ...room, lessons: 0 } });

  const book = (pupil: string, day: string) => service.call('POST', `${path}/lessons`, { pupil, day });
  const all = await Promise.all(Array.from({ length: 10 }, (_item, index) => book(`Pupil ${index}`, '2027-07-10')));
  expect(all.filter(({ status }) => status === 201)).toEqual([
    { status: 201, body: { booked: true, lesson: expect.any(Number) } },
  ]);
  expect(all.filter(({ status }) => status === 409)).toHaveLength(9);
  await expect(book('Ada', '2027-07-11')).resolves.toMatchObject({ status: 201 });
  await expect(service.call('GET', path)).resolves.toMatchObject({ body: { lessons: 2 } });
});

describe('signing in', () => {
  // An update of mysql2 caused this, and no unit test saw it (issue #404).
  it("takes a user's first sign-in only over TLS, and says to set ssl", async () => {
    const user = 'newcomer';
    const reason = `MySQL takes this user's password only over TLS, so set ssl = "require", or "verify", in the connector's Config`;
    await expect(run(ONE, {}, connect({ user, ssl: 'disable' }))).rejects.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message: `The SQL of the step failed: ${reason}`,
    });
    const query = new MysqlQuery('one', undefined, ONE);
    await expect(connect({ user, ssl: 'disable' }, [query]).checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message: `MysqlConnector 'check' can't check its queries: ${reason}`,
    });
    await expect(run(ONE, {}, connect({ user, ssl: 'require' }))).resolves.toMatchObject({ row: { one: 1 } });
    // MySQL knows the password now, so a hash of it is enough.
    await expect(run(ONE, {}, connect({ user, ssl: 'disable' }))).resolves.toMatchObject({ row: { one: 1 } });
  });

  it('refuses a certificate that nobody signed with ssl = "verify", and a wrong password', async () => {
    await expect(run(ONE, {}, connect({ ssl: 'verify' }))).rejects.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message: expect.stringContaining('certificate'),
    });
    await expect(run(ONE, {}, connect({ password: 'wrong' }))).rejects.toMatchObject({
      code: 'MYSQL_CONNECTION',
      errno: 1045,
    });
  });
});

describe('MysqlConnector.checkQueries', () => {
  it('names the query that MySQL refuses, and where in its SQL', async () => {
    const typo = new MysqlQuery('typo', undefined, 'SELECT nane FROM rooms');
    await expect(connect({}, [typo]).checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      errno: 1054,
      query: 'typo',
      message: "MysqlConnector 'check': the query 'typo' is not valid: Unknown column 'nane' in 'field list'",
    });
    const add = new MysqlQuery('add', undefined, 'INSERT INTO counters (name)\nVALUES (:name)\nRETURNING id');
    await expect(connect({}, [add]).checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      errno: 1064,
      message: expect.stringMatching(/near 'RETURNING id', at line 3 of its SQL$/),
    });
  });
});

describe('values', () => {
  it('gives each type of column as JSON data', async () => {
    const uuid = '0f8fad5b-d9cb-469f-a165-7086728950e0';
    // Those that come back as they were sent.
    const same = {
      price: 12.35,
      big: Number.MAX_SAFE_INTEGER,
      f: 0.1,
      d: 0.1,
      made: 2027,
      day: '2027-07-10',
      kind: 'b',
      short: null,
      note: 'Zoë 𝄞',
      data: { tags: ['a', 'b'], n: 1 },
    };
    const { row } = await run(
      `INSERT INTO kinds (yes, bits, price, big, f, d, made, day, at, stamp, clock, kind, short, note, data, uid, raw_bytes)
        VALUES (:yes, 1, :price, :big, :f, :d, :made, :day, :at, :at, :clock, :kind, :short, :note, :data, UUID_TO_BIN(:uuid), UNHEX(:hex));
        SELECT * FROM kinds WHERE id = LAST_INSERT_ID()`,
      { ...same, yes: true, at: '2027-07-10T11:30:00.120+02:00', clock: '15:00', uuid, hex: '00ff' },
    );
    expect(row).toEqual({
      ...same,
      id: expect.any(Number),
      yes: 1,
      bits: 1,
      at: '2027-07-10T09:30:00.120',
      stamp: '2027-07-10T09:30:00.120Z',
      clock: '15:00:00',
      uid: Buffer.from(uuid.replaceAll('-', ''), 'hex').toString('base64'),
      raw_bytes: 'AP8=',
    });
  });

  it('refuses a number it would round, and takes and gives its digits as text', async () => {
    const add = 'INSERT INTO kinds (big) VALUES (:big)';
    const digits = { big: '9007199254740993' };
    await expect(run(`${add}; SELECT big FROM kinds WHERE id = LAST_INSERT_ID()`, digits)).rejects.toMatchObject({
      code: 'MYSQL_UNSAFE_NUMBER',
    });
    await expect(
      run(`${add}; SELECT CAST(big AS CHAR) AS big FROM kinds WHERE id = LAST_INSERT_ID()`, digits),
    ).resolves.toMatchObject({ row: digits });
  });

  it('stores a date and time in UTC, from any offset or none, but refuses one that ends in Z', async () => {
    const store =
      'INSERT INTO kinds (at, stamp) VALUES (:at, :at); SELECT at, stamp FROM kinds WHERE id = LAST_INSERT_ID()';
    for (const at of ['2027-07-10T09:30:00+00:00', '2027-07-10T11:30:00+02:00', '2027-07-10T09:30:00']) {
      await expect(run(store, { at })).resolves.toMatchObject({
        row: { at: '2027-07-10T09:30:00.000', stamp: '2027-07-10T09:30:00.000Z' },
      });
    }
    await expect(run(store, { at: '2027-07-10T09:30:00Z' })).rejects.toMatchObject({
      code: 'MYSQL_INVALID_VALUE',
      errno: 1292,
      message: "The SQL of the step failed: Incorrect datetime value: '…' for column 'at' at row 1",
    });
  });

  it('sends a list as JSON, for JSON_TABLE and MEMBER OF, and a number for LIMIT', async () => {
    const list = ['list 1', 'list 2', 'list 3'].map((name, n) => ({ name, n }));
    const insert =
      "INSERT INTO counters (name, n) SELECT name, n FROM JSON_TABLE(:list, '$[*]' COLUMNS (name varchar(40) PATH '$.name', n int PATH '$.n')) AS given";
    await expect(run(insert, { list })).resolves.toMatchObject({ rowCount: 3 });
    const { rows } = await run("SELECT id, name, n FROM counters WHERE name LIKE 'list %' ORDER BY name");
    expect(rows).toMatchObject(list);

    const ids = rows.slice(0, 2).map(({ id }) => id);
    const inTable =
      "SELECT id FROM counters WHERE id IN (SELECT wanted.id FROM JSON_TABLE(:ids, '$[*]' COLUMNS (id bigint PATH '$')) AS wanted)";
    await expect(run(inTable, { ids })).resolves.toMatchObject({ rowCount: 2 });
    await expect(run(inTable, { ids: [] })).resolves.toMatchObject({ rowCount: 0 });
    const memberOf = 'SELECT id FROM counters WHERE id MEMBER OF (CAST(:ids AS JSON))';
    await expect(run(memberOf, { ids })).resolves.toMatchObject({ rowCount: 2 });
    const page = "SELECT name FROM counters WHERE name LIKE 'list %' ORDER BY name LIMIT :n OFFSET :m";
    await expect(run(page, { n: 1, m: 2 })).resolves.toMatchObject({ rows: [{ name: 'list 3' }] });
  });
});

describe('writes', () => {
  it('give the id of a new row, the first of several, and how many rows they matched', async () => {
    const several = await run("INSERT INTO counters (name) VALUES ('several 1'), ('several 2'), ('several 3')");
    const { row } = await run("SELECT id FROM counters WHERE name = 'several 1'");
    expect(several).toEqual({ rows: [], row: null, rowCount: 3, insertId: row?.id });

    // 1 for a new row, 2 for one it changes, and 1 for one that is so already.
    const upsert = "INSERT INTO counters (name, n) VALUES ('upsert', :n) ON DUPLICATE KEY UPDATE n = :n";
    await expect(run(upsert, { n: 1 })).resolves.toMatchObject({ rowCount: 1, insertId: expect.any(Number) });
    await expect(run(upsert, { n: 2 })).resolves.toMatchObject({ rowCount: 2 });
    await expect(run(upsert, { n: 2 })).resolves.toMatchObject({ rowCount: 1 });

    const ignore = "INSERT IGNORE INTO counters (name) VALUES ('ignore')";
    await expect(run(ignore)).resolves.toMatchObject({ rowCount: 1, insertId: expect.any(Number) });
    await expect(run(ignore)).resolves.toMatchObject({ rowCount: 0, insertId: null });

    // An UPDATE counts a row that it leaves as it was.
    const same = "UPDATE counters SET n = 2 WHERE name = 'upsert'";
    await expect(run(same)).resolves.toMatchObject({ rowCount: 1, insertId: null });
  });

  it('are undone when a later statement fails', async () => {
    const insert = "INSERT INTO counters (name) VALUES ('undone')";
    await run(insert);
    await expect(run(`UPDATE counters SET n = 99 WHERE name = 'undone'; ${insert}`)).rejects.toMatchObject({
      code: 'MYSQL_CONSTRAINT',
    });
    await expect(run("SELECT n FROM counters WHERE name = 'undone'")).resolves.toMatchObject({ row: { n: 0 } });
  });

  // MySQL goes on with a statement whose connection was dropped, and holds its
  // locks: if it weren't stopped too, the second step would take too long.
  it('are stopped and undone when they take too long, so that the next step can change the same row', async () => {
    const connector = connect({ timeout: 1500 });
    await run("INSERT INTO counters (name) VALUES ('slow')");
    const slow =
      "UPDATE counters SET n = 77 WHERE name = 'slow'; UPDATE counters SET n = 78 WHERE name = 'slow' AND SLEEP(30) = 0";
    await expect(run(slow, {}, connector)).rejects.toMatchObject({ code: 'MYSQL_TIMEOUT' });
    const next = "UPDATE counters SET n = n + 1 WHERE name = 'slow'; SELECT n FROM counters WHERE name = 'slow'";
    await expect(run(next, {}, connector)).resolves.toMatchObject({ row: { n: 1 } });
  });

  it('that lock each other out fail with MYSQL_CONFLICT for one, and for none with retries', async () => {
    await run("INSERT INTO counters (name) VALUES ('lock 1'), ('lock 2')");
    const both =
      'UPDATE counters SET n = n + 1 WHERE name = :first; SELECT SLEEP(1) AS slept; UPDATE counters SET n = n + 1 WHERE name = :second';
    const cross = async (connector: MysqlConnector) => {
      const all = await Promise.allSettled([
        run(both, { first: 'lock 1', second: 'lock 2' }, connector),
        run(both, { first: 'lock 2', second: 'lock 1' }, connector),
      ]);
      const { rows } = await run("SELECT n FROM counters WHERE name LIKE 'lock %'");
      return { failed: all.flatMap((one) => (one.status === 'rejected' ? [one.reason as unknown] : [])), rows };
    };
    await expect(cross(connect({ retryCount: 0 }))).resolves.toEqual({
      failed: [expect.objectContaining({ code: 'MYSQL_CONFLICT', errno: 1213 })],
      rows: [{ n: 1 }, { n: 1 }],
    });
    await expect(cross(connect({ retryCount: 2, retryDelay: 50 }))).resolves.toEqual({
      failed: [],
      rows: [{ n: 3 }, { n: 3 }],
    });
  });
});

describe('the session', () => {
  it('is in UTC, though the server is not', async () => {
    await expect(
      run('SELECT @@GLOBAL.time_zone AS theirs, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS apart'),
    ).resolves.toMatchObject({ row: { theirs: '+05:00', apart: 0 } });
  });

  // The driver connects with utf8mb4_general_ci, and MySQL 8's tables have
  // utf8mb4_0900_ai_ci: texts of the session's, such as JSON_TABLE's, have
  // the server's own collation, so they compare with a column (issue #418).
  it("has the server's own collation, so that texts of JSON_TABLE compare with a column", async () => {
    const names = ['collation 2', 'collation 3'];
    const wanted = "JSON_TABLE(:names, '$[*]' COLUMNS (name varchar(40) PATH '$')) AS wanted";
    await expect(
      run(`SELECT @@collation_connection AS session, COLLATION(wanted.name) AS made FROM ${wanted} LIMIT 1`, { names }),
    ).resolves.toMatchObject({ row: { session: 'utf8mb4_0900_ai_ci', made: 'utf8mb4_0900_ai_ci' } });
    await run("INSERT INTO counters (name, n) VALUES ('collation 1', 1), ('collation 2', 2)");
    const joined = `SELECT counters.n FROM ${wanted} JOIN counters ON counters.name = wanted.name`;
    await expect(run(joined, { names })).resolves.toMatchObject({ rows: [{ n: 2 }] });
  });

  it('refuses writes with readOnly', async () => {
    const connector = connect({ readOnly: true });
    await expect(run("INSERT INTO counters (name) VALUES ('no')", {}, connector)).rejects.toMatchObject({
      code: 'MYSQL_READ_ONLY',
      errno: 1792,
    });
    await expect(run(ONE, {}, connector)).resolves.toMatchObject({ row: { one: 1 } });
  });

  it('goes on after a result of more than maxRows rows, whose connection is dropped', async () => {
    const connector = connect({ maxRows: 2, poolSize: 1 });
    const three = 'SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT 3';
    await expect(run(three, {}, connector)).rejects.toMatchObject({ code: 'MYSQL_TOO_MANY_ROWS' });
    await expect(run(`${three} LIMIT 2`, {}, connector)).resolves.toMatchObject({ rowCount: 2 });
  });
});

describe('failures', () => {
  it('give a code for what MySQL refuses, and no value', async () => {
    await expect(run("INSERT INTO counters (name) VALUES ('twice'), ('twice')")).rejects.toMatchObject({
      code: 'MYSQL_CONSTRAINT',
      errno: 1062,
      constraint: 'counters.name',
      message: "The SQL of the step failed: Duplicate entry '…' for key 'counters.name'",
    });
    await expect(
      run("INSERT INTO lessons (room_id, pupil, day) VALUES (0, 'Ada', '2027-07-10')"),
    ).rejects.toMatchObject({ code: 'MYSQL_CONSTRAINT', errno: 1452, table: 'lessons' });
    await expect(run("INSERT INTO kinds (short) VALUES ('too long')")).rejects.toMatchObject({
      code: 'MYSQL_INVALID_VALUE',
      errno: 1406,
      column: 'short',
    });
    await expect(run('SELECT user FROM mysql.user')).rejects.toMatchObject({ code: 'MYSQL_PERMISSION', errno: 1142 });
  });
});
