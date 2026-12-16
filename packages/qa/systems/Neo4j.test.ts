import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Neo4jConnector, Neo4jQuery } from '@tessere/connector-neo4j';
import type { Neo4jConnectorConfig } from '@tessere/connector-neo4j';
import neo4j from 'neo4j-driver-lite';
import type { AuthToken } from 'neo4j-driver-lite';
import { HOST, portOf, startService, USERS } from './Systems';

jest.setTimeout(60_000);

// The Neo4j connector against Neo4j itself (NFR-024): what Neo4j says of a
// query when the service starts, the types of the values it is sent and
// gives, what it counts and refuses, and what many queries do to one node
// at once. neo4j.cypher makes the constraints. Each test has labels of its
// own.

const uri = `bolt://${HOST}:${String(portOf('neo4j'))}`;
const { user, password } = USERS.neo4j;

// A school's courses, and those that each needs first, however far back.
const SCRIPT = `Service
  name = "Courses in Neo4j"

  Config
    port = %env(PORT)%
    neo4j_uri = %env(NEO4J_URI)%
    neo4j_password = %secret(NEO4J_PASSWORD)%

  Neo4jConnector(school)
    Config
      uri = {{ config.neo4j_uri }}
      user = "${user}"
      password = {{ config.neo4j_password }}

    Queries
      Query(add-course)
        cypher = "MERGE (c:Course {id: $id}) ON CREATE SET c.title = $title"

      Query(add-need)
        cypher = "MATCH (c:Course {id: $course}) MATCH (needed:Course {id: $needed}) MERGE (c)-[:NEEDS]->(needed) RETURN needed.title AS title"

      Query(needs)
        cypher = "MATCH p = (:Course {id: $id})-[:NEEDS*1..9]->(needed:Course) RETURN needed.title AS title, max(length(p)) AS steps ORDER BY steps DESC, title"

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "${HOST}"

    Routes
      Route(add)
        method = "PUT"
        path = "/courses/{id}"

        Handlers
          Handler
            Workflow(@add)
              params
                id = {{ request.params.id }}
                title = {{ request.body?.title }}

            Responders
              Responder(added)
                condition = {{ workflow.added }}
                statusCode = 201
              Responder(taken)
                statusCode = 409

      Route(need)
        method = "PUT"
        path = "/courses/{id}/needs/{needed}"

        Handlers
          Handler
            Workflow(@need)
              params
                course = {{ request.params.id }}
                needed = {{ request.params.needed }}

            Responders
              Responder(added)
                condition = {{ workflow.found }}
                statusCode = 204
              Responder(unknown)
                statusCode = 404

      Route(needs)
        method = "GET"
        path = "/courses/{id}/needs"

        Handlers
          Handler
            Workflow(@needs)
              params
                id = {{ request.params.id }}

            Responders
              Responder
                body = {{ workflow.courses }}

  Workflow(add)
    Params
      id: string
      title: string

    Result
      added: boolean

      resolver = {{ ({ added: state.added.counters.nodesCreated === 1 }) }}

    Steps
      ConnectorStep(added)
        connector = @school
        options
          query = @add-course
          params
            id = {{ params.id }}
            title = {{ params.title }}

  Workflow(need)
    Params
      course: string
      needed: string

    Result
      found: boolean

      resolver = {{ ({ found: state.need.row !== null }) }}

    Steps
      ConnectorStep(need)
        connector = @school
        options
          query = @add-need
          params
            course = {{ params.course }}
            needed = {{ params.needed }}

  Workflow(needs)
    Params
      id: string

    Result
      courses:
        - title: string
          steps: integer

      resolver = {{ ({ courses: state.needs.rows }) }}

    Steps
      ConnectorStep(needs)
        connector = @school
        options
          query = @needs
          params
            id = {{ params.id }}
`;

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

// A connector with one query, `query`, if it is given its Cypher.
function connect(config: Neo4jConnectorConfig = {}, cypher?: string) {
  const events: { name: string; data: unknown }[] = [];
  const connector = new Neo4jConnector(
    'neo4j',
    undefined,
    { uri, user, password, timeout: 20_000, ...config },
    cypher === undefined ? [] : [new Neo4jQuery('query', undefined, cypher)],
    { emit: (name, data) => events.push({ name, data }) },
  );
  closing.push(() => connector.close());
  return {
    start: () => connector.checkQueries(),
    run: (cypher: string, params: Record<string, unknown> = {}) => connector.do({ cypher, params }),
    // What each event of a name held.
    emitted: (name: string) => events.filter((event) => event.name === name).map(({ data }) => data),
  };
}

describe('Neo4j', () => {
  it('keeps what a script is sent over HTTP, and finds what it leads to', async () => {
    const service = await startService(SCRIPT, { NEO4J_URI: uri, NEO4J_PASSWORD: password });
    closing.push(() => service.close());

    const add = async (id: string, title: string) => (await service.call('PUT', `/courses/${id}`, { title })).status;
    expect(await add('sums', 'Sums')).toBe(201);
    expect(await add('algebra', 'Algebra')).toBe(201);
    expect(await add('curves', 'Curves')).toBe(201);
    expect(await add('sums', 'Other sums')).toBe(409);

    const need = async (id: string, needed: string) =>
      (await service.call('PUT', `/courses/${id}/needs/${needed}`)).status;
    expect(await need('curves', 'algebra')).toBe(204);
    expect(await need('curves', 'sums')).toBe(204);
    expect(await need('algebra', 'sums')).toBe(204);
    expect(await need('algebra', 'poetry')).toBe(404);
    expect(await service.call('GET', '/courses/curves/needs')).toEqual({
      status: 200,
      body: [
        { title: 'Sums', steps: 2 },
        { title: 'Algebra', steps: 1 },
      ],
    });
    expect(await service.call('GET', '/courses/sums/needs')).toEqual({ status: 200, body: [] });
  });

  it('stops the start for a query that is not valid, and only warns of names that the graph lacks', async () => {
    await expect(connect({}, 'MATCH (d:Draft) RETRUN d').start()).rejects.toMatchObject({
      code: 'NEO4J_INVALID_QUERY',
      neo4jCode: 'Neo.ClientError.Statement.SyntaxError',
      message: expect.stringContaining('at line 1, column 17 of its Cypher') as unknown,
    });
    // Only neo4j.cypher can make the schema.
    const index = connect({}, 'CREATE INDEX FOR (d:Draft) ON (d.name)');
    await expect(index.start()).rejects.toMatchObject({ code: 'NEO4J_INVALID_QUERY' });

    const misspelt = connect({}, 'MATCH (d:Darft)-[k:KEPT_YB]-() RETURN d.naem AS name');
    await misspelt.start();
    expect(misspelt.emitted('query.warned')).toHaveLength(3);
    for (const name of ['UnknownLabelWarning', 'UnknownRelationshipTypeWarning', 'UnknownPropertyKeyWarning']) {
      expect(misspelt.emitted('query.warned')).toContainEqual(
        expect.objectContaining({ query: 'query', notification: `Neo.ClientNotification.Statement.${name}` }),
      );
    }
  });

  it('signs in, and finds its database, when the service starts', async () => {
    const query = 'RETURN 1 AS one';
    await connect({}, query).start();
    await expect(connect({ password: 'wrong' }, query).start()).rejects.toMatchObject({ code: 'NEO4J_CONNECTION' });
    // Community Edition has one database, so another isn't there.
    const missing = {
      code: 'NEO4J_CONNECTION',
      neo4jCode: 'Neo.ClientError.Database.DatabaseNotFound',
      message: "Neo4jConnector 'neo4j': Neo4j has no database 'other'",
    };
    await expect(connect({ database: 'other' }, query).start()).rejects.toMatchObject(missing);
    // Without queries too.
    await expect(connect({ database: 'other' }).start()).rejects.toMatchObject(missing);
  });

  it('sends a whole number as an integer and any other as a float, which Cypher reckons with as such', async () => {
    const { run } = connect();
    const types = [];
    for (const value of [12, 12.0, 2.5, 1e20, [1, 2], [1, 2.5]]) {
      types.push((await run('RETURN valueType($value) AS type', { value })).row?.type);
    }
    expect(types).toEqual([
      'INTEGER NOT NULL',
      'INTEGER NOT NULL',
      'FLOAT NOT NULL',
      'FLOAT NOT NULL',
      'LIST<INTEGER NOT NULL> NOT NULL',
      'LIST<FLOAT NOT NULL> NOT NULL',
    ]);

    const half = async (cypher: string, value: number) => (await run(cypher, { value })).row?.half;
    expect(await half('RETURN $value / 2 AS half', 7)).toBe(3);
    expect(await half('RETURN $value / 2 AS half', 7.5)).toBe(3.75);
    expect(await half('RETURN toFloat($value) / 2 AS half', 7)).toBe(3.5);

    const limited = 'UNWIND [1, 2, 3] AS i RETURN i LIMIT $limit';
    expect(await run(limited, { limit: 2 })).toMatchObject({ rowCount: 2 });
    await expect(run(limited, { limit: 2.5 })).rejects.toMatchObject({ code: 'NEO4J_INVALID_VALUE' });
  });

  it('gives nodes, relationships and paths as JSON', async () => {
    const { run } = connect();
    await run("CREATE (:Stop {id: 'a', size: 4})-[:LINE {km: 1.5}]->(:Stop {id: 'b', size: 6})");
    const { row } = await run("MATCH p = (a:Stop {id: 'a'})-[r:LINE]->(b:Stop) RETURN a, b, r, p");
    const elementId: unknown = expect.any(String);
    const node = (id: string, size: number) => ({ elementId, labels: ['Stop'], properties: { id, size } });
    expect(row).toMatchObject({ a: node('a', 4), b: node('b', 6) });
    const { a, b, r, p } = row as { a: { elementId: string }; b: { elementId: string }; r: unknown; p: unknown };
    expect(r).toEqual({ elementId, type: 'LINE', start: a.elementId, end: b.elementId, properties: { km: 1.5 } });
    expect(p).toEqual({ nodes: [a, b], relationships: [r] });
  });

  it('gives times with their offsets, and points, and fails for an integer beyond 2^53', async () => {
    const { run } = connect();
    const { row } = await run(
      `RETURN date('2026-03-16') AS day, datetime('2026-03-16T09:30:00.12Z') AS utc,
        datetime('2026-03-16T09:30:00+01:00') AS offset, datetime('2026-07-16T09:30:00[Europe/Oslo]') AS zone,
        localdatetime('2026-03-16T09:30:00') AS local, localtime('09:30:00') AS time, duration('P1DT2H') AS length,
        point($place) AS place`,
      { place: { longitude: -3.1, latitude: 54.5 } },
    );
    expect(row).toEqual({
      day: '2026-03-16',
      utc: '2026-03-16T09:30:00.12Z',
      offset: '2026-03-16T09:30:00+01:00',
      // Oslo's offset in July, which only Neo4j works out.
      zone: '2026-07-16T09:30:00+02:00',
      local: '2026-03-16T09:30:00',
      time: '09:30:00',
      length: 'P1DT2H',
      place: { srid: 4326, x: -3.1, y: 54.5 },
    });

    await expect(run('RETURN 9007199254740993 AS n')).rejects.toMatchObject({ code: 'NEO4J_UNSAFE_NUMBER' });
    expect(await run('RETURN toString(9007199254740993) AS n')).toMatchObject({ row: { n: '9007199254740993' } });
  });

  it('gives a ByteArray as Base64 text', async () => {
    // Cypher has no literal for bytes, and the connector sends none, so the
    // driver itself writes them.
    const driver = neo4j.driver(uri, neo4j.auth.basic(user, password) as AuthToken);
    closing.push(() => driver.close());
    await driver.executeQuery("CREATE (:Badge {id: 'a', image: $image})", { image: Int8Array.from([-1, 104, 105]) });
    expect(await connect().run("MATCH (b:Badge {id: 'a'}) RETURN b.image AS image")).toMatchObject({
      row: { image: '/2hp' },
    });
  });

  it('gives null for a comparison with a property that is missing, or with a date as text', async () => {
    const { run } = connect();
    await run("CREATE (:Lift {id: 'a', checked: date('2026-06-01')}), (:Lift {id: 'b'})");
    const compared = 'MATCH (l:Lift) RETURN l.id AS id, l.checked < date($day) AS earlier ORDER BY id';
    expect((await run(compared, { day: '2026-12-31' })).rows).toEqual([
      { id: 'a', earlier: true },
      { id: 'b', earlier: null },
    ]);
    // So neither a condition nor its opposite finds the second.
    expect(await run('MATCH (l:Lift) WHERE l.checked < date($day) RETURN l', { day: '2026-01-01' })).toMatchObject({
      rowCount: 0,
    });
    expect(await run('MATCH (l:Lift) WHERE NOT l.checked < date($day) RETURN l', { day: '2026-01-01' })).toMatchObject({
      rowCount: 1,
    });

    // A day is text, which is never before or after a date.
    expect(await run('MATCH (l:Lift) WHERE l.checked <= $day RETURN l', { day: '2026-12-31' })).toMatchObject({
      rowCount: 0,
    });
  });

  it('counts what a query changed', async () => {
    const { run } = connect();
    const none = {
      nodesCreated: 0,
      nodesDeleted: 0,
      relationshipsCreated: 0,
      relationshipsDeleted: 0,
      propertiesSet: 0,
      labelsAdded: 0,
      labelsRemoved: 0,
    };
    expect(await run("CREATE (:Sign {id: 'a'})")).toEqual({
      rows: [],
      rowCount: 0,
      row: null,
      counters: { ...none, nodesCreated: 1, propertiesSet: 1, labelsAdded: 1 },
    });
    // A value that is there already counts as set.
    expect((await run("MATCH (s:Sign {id: 'a'}) SET s.id = 'a'")).counters).toEqual({ ...none, propertiesSet: 1 });
    // What follows a MATCH that finds nothing doesn't run, and nothing fails.
    const unmatched = "MATCH (a:Sign {id: 'a'}) MATCH (b:Sign {id: 'b'}) MERGE (a)-[:NEXT_TO]->(b) RETURN 1 AS one";
    expect(await run(unmatched)).toMatchObject({ row: null, counters: none });
  });

  it('refuses a second node for a constraint, also of many at once, without its value in the error', async () => {
    const { run } = connect();
    const email = 'ann@example.com';
    await run('CREATE (:Member {email: $email})', { email });
    await expect(run('CREATE (:Member {email: $email})', { email })).rejects.toMatchObject({
      code: 'NEO4J_CONSTRAINT',
      message: expect.not.stringContaining(email) as unknown,
    });

    const many = connect({ poolSize: 40 });
    const all = await Promise.all(
      Array.from({ length: 40 }, () => many.run('MERGE (m:Member {email: $email})', { email: 'bob@example.com' })),
    );
    expect(all.filter(({ counters }) => counters.nodesCreated === 1)).toHaveLength(1);
  });

  it('books as many beds at once as there are, for queries that lock the node first', async () => {
    const { run } = connect({ poolSize: 40 });
    await run("CREATE (:Hostel {id: 'quay', free: 5})");
    // The first SET takes the node's lock, so what follows reads what the
    // booking before it left. The work in between would show that it didn't.
    const book = `MATCH (h:Hostel {id: 'quay'}) SET h.lock = true REMOVE h.lock
      WITH h, h.free AS free UNWIND range(1, 200000) AS i WITH h, free, count(i) AS done
      WHERE free > 0 SET h.free = free - 1 RETURN h.free AS free`;
    const all = await Promise.all(Array.from({ length: 40 }, () => run(book)));
    const booked = all.flatMap(({ row }) => (row === null ? [] : [row.free]));
    expect(booked.toSorted()).toEqual([0, 1, 2, 3, 4]);
  });

  it('only reads with readOnly', async () => {
    const { run } = connect({ readOnly: true });
    await expect(run('CREATE (:Ghost)')).rejects.toMatchObject({ code: 'NEO4J_READ_ONLY' });
    expect(await run('MATCH (g:Ghost) RETURN count(g) AS n')).toMatchObject({ row: { n: 0 } });
  });

  it('fails a query that takes longer than the timeout, which then changes nothing', async () => {
    const slow = connect({ timeout: 1000, retryCount: 2 });
    const cypher = 'CREATE (:Slow) WITH 1 AS one UNWIND range(1, 1000000000) AS i RETURN count(i) AS n';
    await expect(slow.run(cypher)).rejects.toMatchObject({ code: 'NEO4J_TIMEOUT' });
    expect(slow.emitted('call.retried')).toEqual([]);
    await sleep(2000);
    expect(await connect().run('MATCH (s:Slow) RETURN count(s) AS n')).toMatchObject({ row: { n: 0 } });
  });

  it('fails one of two queries that wait for each other, and runs it again with retryCount', async () => {
    const { run } = connect();
    await run('CREATE (:Cross {id: 1}), (:Cross {id: 2})');
    // Each takes one node, works for a while, and then wants the other's.
    const cypher = `MATCH (a:Cross {id: $first}) SET a.lock = 1
      WITH a UNWIND range(1, 3000000) AS i WITH a, count(i) AS done
      MATCH (b:Cross {id: $second}) SET b.lock = done RETURN done`;
    const cross = async (connector: ReturnType<typeof connect>) => {
      // It finds no node, so that Neo4j has planned the query when the two start.
      await connector.run(cypher, { first: 0, second: 0 });
      const both = await Promise.allSettled([
        connector.run(cypher, { first: 1, second: 2 }),
        connector.run(cypher, { first: 2, second: 1 }),
      ]);
      return both.flatMap((one) => (one.status === 'rejected' ? [one.reason as unknown] : []));
    };

    const failed = await cross(connect());
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      code: 'NEO4J_CONFLICT',
      neo4jCode: 'Neo.TransientError.Transaction.DeadlockDetected',
    });

    const retrying = connect({ retryCount: 2, retryDelay: 100 });
    expect(await cross(retrying)).toEqual([]);
    expect(retrying.emitted('call.retried')).not.toEqual([]);
  });
});
