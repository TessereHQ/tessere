import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ServiceModelNode, ServiceModelReference } from '@tessere/core';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// What the manifests of the components accept and refuse, and the service
// model they build, for a project of the test's own that uses much of what
// they declare, on the distribution of the end-to-end tests (NFR-019). The project is written to a directory of its own, so
// that what the examples and the docs hold can't change what is tested
// (NFR-018).

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const SCRIPT = `Service
  name = "Name of this service"
  description = "A service that uses much of what the distribution's manifests declare"
  version = "1.0.0"
  license = "MIT"

  Config
    env = %env(MODE)%
    key_a = %secret(SECRET)%
    key_b = "a literal string value"
    log_level = %env(APP_LOG_LEVEL, "info")%
    files_root = %env(FILES_ROOT, "/var/spool/my-service")%
    anthropic_api_key = %secret(ANTHROPIC_API_KEY)%
    workers = {{ process.cpus * 2 }}

    pg
      host = %env(PG_HOST, "localhost")%
      port = %env(PG_PORT, "5432")%
      user = %env(PG_USER, "postgres")%
      pass = %env(PG_PASS)%
    mongodb
      uri = %secret(MONGODB_URI)%
    redis
      url = %secret(REDIS_URL)%
    neo4j
      uri = %env(NEO4J_URI, "neo4j://localhost:7687")%
      password = %secret(NEO4J_PASSWORD)%

  Logger
    level = {{ config.log_level }}

    layout
      "@timestamp" = {{ log.timestamp }}
      message = {{ log.message }}
      session = {{ session?.id }}

    Sinks
      ConsoleSink
        enabled = {{ config.env !== 'PROD' }}

      ConsoleSink
        enabled = {{ config.env == 'PROD' }}
        output = "stderr"

  AnthropicModel(claude)
    Config
      apiKey = {{ config.anthropic_api_key }}
      model = "claude-opus-5-5"

  HttpConnector(my-http-api-connector)
    description = "A connector for HTTP APIs"

    Config
      baseUrl = "https://api.example.com"
      timeout = 30_000
      headers
        x-custom = {{ config.key_b }}
        Authorization = "Bearer {{ config.key_a }}"

  PostgresConnector(my-postgres-connector)
    Config
      host = {{ config.pg.host }}
      port = {{ config.pg.port }}
      database = "shop"
      user = {{ config.pg.user }}
      password = {{ config.pg.pass }}

    Queries
      Query(order-by-id)
        sql = "SELECT id, status, customer_id FROM orders WHERE id = :id"

      Query(cancel-order)
        sql = "UPDATE orders SET status = 'cancelled' WHERE id = :id AND status = 'open' RETURNING id"

  MongodbConnector(my-mongodb-connector)
    Config
      uri = {{ config.mongodb.uri }}
      database = "history"

    Queries
      Query(record-event)
        collection = "order_events"
        operation = "insertOne"
        document
          order = ":order"
          type = ":type"

  RedisConnector(my-redis-connector)
    Config
      url = {{ config.redis.url }}
      keyPrefix = "qa:"

  Neo4jConnector(my-neo4j-connector)
    Config
      uri = {{ config.neo4j.uri }}
      user = "neo4j"
      password = {{ config.neo4j.password }}

    Queries
      Query(also-bought)
        cypher = "MATCH (:Order {id: $order})<-[:PLACED]-(:Customer)-[:BOUGHT]->(p:Product) RETURN p.sku AS sku LIMIT 5"

  FilesystemConnector(my-files)
    Config
      root = {{ config.files_root }}

  HttpListener(my-http-listener)
    description = "A listener for HTTP requests"

    Config
      port = 8080

    Session
      correlationId = {{ request.headers['x-request-id'] }}

    // Checks that call nothing, before the handler that calls a workflow,
    // which answers.
    Handlers
      Handler(validate-auth-header)
        Responders
          Responder
            condition = {{ !/^Bearer\\s[a-f0-9-]{36}$/.test(request.headers.authorization ?? '') }}
            statusCode = 401
            body
              message = "Unauthorized"

      Handler(validate-request-id)
        Responders
          Responder
            condition = {{ !/^[0-9a-f-]{36}$/i.test(request.headers['x-request-id'] ?? '') }}
            statusCode = 400
            body
              message = "Request requires a valid x-request-id header"

    Responders
      Responder(not-found)
        statusCode = 404

      Responder(bad-request)
        statusCode = 400

    Routes
      Route(my-http-route)
        method = "POST"
        path = "/api/v1/resource"

        Handlers
          Handler(@validate-auth-header)
          Handler(@validate-request-id)

          Handler
            Workflow(@my-workflow)
              params
                firstname = {{ request.body?.firstname }}
                email = {{ request.body?.email }}

            Responders
              Responder
                condition = {{ workflow.status == 'success' }}
                body
                  message = {{ workflow.message }}

              Responder
                condition = {{ workflow.status != 'success' }}
                statusCode = 400

              import "./server-error.responder.tess"

      Route(ask)
        method = "POST"
        path = "/ask"

        Handlers
          Handler
            Agent(@assistant)
              params
                question = {{ request.body?.question }}

            Responders
              Responder(answer)
                body
                  answer = {{ agent.answer }}

  Agent(assistant)
    description = "Answers questions about orders"
    model = @claude
    instructions = "You answer questions about orders. Use order-details to look one up."
    prompt = {{ params.question }}

    Params
      question: string

    Result
      answer: string

    Tools
      Workflow(@order-details)

  Workflow(validate-auth-header)
    Params
      auth?: string
        sensitive = true

    Result: boolean
      resolver = {{ /^Bearer\\s[a-f0-9-]{36}$/.test(params.auth) }}

  Workflow(validate-request-id)
    Params: string

    Result: boolean
      resolver = {{ /^[0-9a-f-]{36}$/i.test(params) }}

  Workflow(my-workflow)
    Params
      firstname: string
      email: email

    Result
      status: string
      message?: string

      resolver = {{ ({ status: state.update_data?.status === 200 ? 'success' : 'error' }) }}

    Steps
      ConnectorStep(resource_data)
        connector = @my-http-api-connector
        options
          method = "GET"
          path = "/test"

      LogStep(fetch_failed)
        condition = {{ state.resource_data.status !== 200 }}
        level = "warn"
        message = "The resource could not be fetched: status {{ state.resource_data.status }}"
        data
          status = {{ state.resource_data.status }}

      HaltStep(check)
        condition = {{ state.resource_data.status !== 200 }}
        resolver = {{ ({ status: 'error', message: 'Failed to fetch resource data' }) }}

      DataStep(new_data)
        resolver = {{ state.resource_data.data.key }}

      ConnectorStep(update_data)
        connector = @my-http-api-connector
        options
          method = "POST"
          path = "/submit"
          body = {{ state.new_data }}

  Workflow(order-details)
    description = "One order, with its customer and its history"

    Params
      id: integer
        minimum = 1

    Result
      found: boolean
      order?: object
        additionalProperties = true

      resolver = {{ ({ found: true, order: { ...state.order.row, customer: state.customer.row, history: state.history.documents } }) }}

    Steps
      ConnectorStep(order)
        connector = @my-postgres-connector
        options
          query = @order-by-id
          params
            id = {{ params.id }}

      HaltStep(missing)
        condition = {{ state.order.row === null }}
        resolver = {{ ({ found: false }) }}

      ConnectorStep(customer)
        connector = @my-postgres-connector
        options
          sql = "SELECT name, email FROM customers WHERE id = :id"
          params
            id = {{ state.order.row.customer_id }}

      ConnectorStep(history)
        connector = @my-mongodb-connector
        options
          collection = "order_events"
          operation = "find"
          filter
            order = ":order"
          limit = 10
          params
            order = {{ params.id }}

      ConnectorStep(views)
        connector = @my-redis-connector
        options
          command = "INCRBY"
          key = ["order", {{ params.id }}, "views"]

      ConnectorStep(suggestions)
        connector = @my-neo4j-connector
        options
          query = @also-bought
          params
            order = {{ params.id }}

  Workflow(cancel-order)
    Params
      id: integer

    Result
      cancelled: boolean

      resolver = {{ ({ cancelled: state.cancel.row !== null }) }}

    Steps
      ConnectorStep(cancel)
        connector = @my-postgres-connector
        options
          query = @cancel-order
          params
            id = {{ params.id }}

      ConnectorStep(recorded)
        condition = {{ state.cancel.row !== null }}
        connector = @my-mongodb-connector
        options
          query = @record-event
          params
            order = {{ params.id }}
            type = "cancelled"

  Workflow(terms)
    Result
      exists: boolean

      resolver = {{ ({ exists: state.terms.exists }) }}

    Steps
      ConnectorStep(terms)
        connector = @my-files
        options
          operation = "stat"
          path = "terms.txt"
`;

// A responder that the route imports into its Responders. Without a
// condition, it always matches, so it is listed last.
const ERROR_RESPONDER = `Responder(my-error-responder)
  statusCode = 500
  body
    message = "Something went wrong"
`;

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// The script, with `edit` applied, and the responder it imports, in a
// directory of their own.
async function written(edit: (source: string) => string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-scripts-'));
  dirs.push(dir);
  await writeFile(join(dir, 'server-error.responder.tess'), ERROR_RESPONDER);
  await writeFile(join(dir, 'index.tess'), edit(SCRIPT));
  return join(dir, 'index.tess');
}

async function validate(edit: (source: string) => string = (source) => source) {
  const runtime = await Runtime.create(distribution, { env });
  try {
    return await runtime.validate(await written(edit));
  } finally {
    await runtime.close();
  }
}

function replacing(from: string, to: string): (source: string) => string {
  return (source) => {
    if (!source.includes(from)) {
      throw new Error(`Not in the script: ${from}`);
    }
    return source.replace(from, to);
  };
}

describe('a script on the QA distribution', () => {
  it('matches the manifests of the distribution', async () => {
    const { diagnostics } = await validate();
    expect(diagnostics.map(String)).toEqual([]);
  });

  it.each([
    ['HttpListener(my-http-listener)', 'HttpLisener(my-http-listener)', 'DSL_UNKNOWN_TYPE'],
    ['HttpConnector(my-http-api-connector)', 'HttpConnector', 'DSL_ID_REQUIRED'],
    ['timeout = 30_000', 'timeut = 30_000', 'DSL_UNKNOWN_ATTRIBUTE'],
    ['timeout = 30_000', 'timeout = "soon"', 'DSL_INVALID_VALUE'],
    ['method = "POST"', 'method = "FETCH"', 'DSL_INVALID_VALUE'],
    ['name = "Name of this service"', 'name = %env(NAME)%', 'DSL_NOT_ALLOWED'],
    ['license = "MIT"', 'license = {{ config.env }}', 'DSL_NOT_ALLOWED'],
    ['firstname = {{ request.body?.firstname }}', 'surname = {{ request.body?.firstname }}', 'DSL_INVALID_VALUE'],
    ['Workflow(@my-workflow)', 'Workflow(@nope)', 'DSL_UNRESOLVED_REFERENCE'],
    ['Workflow(@my-workflow)', 'Workflow(@my-http-api-connector)', 'DSL_UNRESOLVED_REFERENCE'],
    ['model = @claude\n', 'model = @nope\n', 'DSL_UNRESOLVED_REFERENCE'],
    ['Handler(@validate-request-id)', 'Handler(@nope)', 'DSL_UNRESOLVED_REFERENCE'],
    ['Responder(bad-request)\n', 'Responder\n', 'DSL_ID_REQUIRED'],
    ['{{ state.new_data }}', '{{ request.body }}', 'DSL_UNKNOWN_NAME'],
    ['{{ state.resource_data.status }}', '{{ session.id }}', 'DSL_UNKNOWN_NAME'],
    ['message = {{ log.message }}', 'message = {{ request.path }}', 'DSL_UNKNOWN_NAME'],
    ['resolver = {{ state.resource_data.data.key }}', 'resolver = {{ util.uuid() }}', 'DSL_NOT_ALLOWED'],
    // A log step's message is evaluated each time it runs, but its level is
    // the same for every record (LOG-015, LOG-022).
    ['level = "warn"', 'level = {{ "warn" }}', 'DSL_NOT_ALLOWED'],
    ['{{ config.key_b }}', '{{ config.nope }}', 'DSL_UNKNOWN_CONFIG_KEY'],
    // Config reads what the distribution gives as process (DSL-130), and
    // nothing else does.
    ['{{ process.cpus * 2 }}', '{{ process.cores * 2 }}', 'DSL_UNKNOWN_PROPERTY'],
    ['{{ config.key_b }}', '{{ process.pid }}', 'DSL_UNKNOWN_NAME'],
    // A step's options are checked against its connector's request (CONN-008).
    ['operation = "stat"', 'operation = "stats"', 'DSL_INVALID_VALUE'],
    ['path = "/test"', 'paht = "/test"', 'DSL_INVALID_VALUE'],
    ['path = "/test"', 'path = %env(TEST_PATH)%', 'DSL_NOT_ALLOWED'],
    // A query is one of the step's own connector, and SQL is never an expression.
    ['query = @order-by-id\n', 'query = @cancel-ordr\n', 'DSL_UNRESOLVED_REFERENCE'],
    [
      'sql = "SELECT name, email FROM customers WHERE id = :id"',
      'sql = {{ `SELECT name FROM customers WHERE id = ${params.id}` }}',
      'DSL_NOT_ALLOWED',
    ],
    // So is a document of MongoDB: a value a run gives is a parameter.
    ['filter\n            order = ":order"', 'filter\n            order = {{ params.id }}', 'DSL_NOT_ALLOWED'],
    ['filter\n            order = ":order"', 'filter = {{ ({ order: params.id }) }}', 'DSL_NOT_ALLOWED'],
    ['query = @record-event', 'query = @record-evnt', 'DSL_UNRESOLVED_REFERENCE'],
    ['operation = "find"', 'operation = "findAll"', 'DSL_INVALID_VALUE'],
    // And the shape of a Redis key, and its command: a part of a key may be an
    // expression, but neither the key nor the list of its parts.
    ['key = ["order", {{ params.id }}, "views"]', 'key = "order:{{ params.id }}:views"', 'DSL_NOT_ALLOWED'],
    ['key = ["order", {{ params.id }}, "views"]', 'key = {{ ["order", params.id] }}', 'DSL_NOT_ALLOWED'],
    ['key = ["order", {{ params.id }}, "views"]', 'key = ["order:views", {{ params.id }}]', 'DSL_INVALID_VALUE'],
    ['command = "INCRBY"', 'command = "FLUSHALL"', 'DSL_INVALID_VALUE'],
    ['command = "INCRBY"', 'command = {{ "INCRBY" }}', 'DSL_NOT_ALLOWED'],
    // Cypher is fixed too: neither a query's nor a step's is an expression,
    // and a step names one of its own connector's queries.
    ['query = @also-bought', 'cypher = {{ `MATCH (o:Order {id: ${params.id}}) RETURN o` }}', 'DSL_NOT_ALLOWED'],
    ['cypher = "MATCH (:Order', 'cypher = "{{ params.label }} MATCH (:Order', 'DSL_NOT_ALLOWED'],
    ['query = @also-bought', 'query = @also-bougth', 'DSL_UNRESOLVED_REFERENCE'],
  ])('rejects %s changed to %s', async (from, to, code) => {
    const { diagnostics } = await validate(replacing(from, to));
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain(code);
  });

  // The session's id is the runtime's (EXC-004), so validate refuses a
  // listener's Session that gives it, at the line that does (DSL-139), and
  // takes one that gives only other keys, as the script's does.
  it("refuses a listener's Session that gives the id, which only the runtime sets", async () => {
    const edit = replacing('    Session\n', "    Session\n      id = {{ request.headers['x-request-id'] }}\n");
    const line = edit(SCRIPT).split('\n').indexOf("      id = {{ request.headers['x-request-id'] }}");
    const { diagnostics } = await validate(edit);
    expect(diagnostics.map(({ code, message, location }) => ({ code, message, line: location?.line }))).toEqual([
      { code: 'DSL_INVALID_VALUE', message: "Session cannot have 'id', which only the runtime sets", line },
    ]);
  });

  it('rejects a missing required attribute', async () => {
    const { diagnostics } = await validate(replacing('path = "/api/v1/resource"\n', '\n'));
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['DSL_MISSING_REQUIRED']);
  });

  describe('service model', () => {
    async function buildModel(): Promise<ServiceModelNode> {
      const { model, diagnostics } = await validate();
      if (model === null) {
        throw new Error(diagnostics.map(String).join('\n'));
      }
      return model;
    }

    function collection(node: ServiceModelNode | undefined, name: string): ServiceModelNode[] {
      return node?.children[name] as ServiceModelNode[];
    }

    it('builds the whole project', async () => {
      const model = await buildModel();
      expect(model).toMatchObject({ type: 'Service', kind: 'service' });
      expect(Object.keys(model.children).sort()).toEqual([
        'Agents',
        'Config',
        'Connectors',
        'Listeners',
        'Logger',
        'Models',
        'Workflows',
      ]);
    });

    it("puts the app log's sinks in its Logger block", async () => {
      const logger = (await buildModel()).children.Logger as ServiceModelNode;
      expect(logger).toMatchObject({ type: 'Logger', kind: 'logger' });
      expect(collection(logger, 'Sinks').map(({ type, id }) => [type, id])).toEqual([
        ['ConsoleSink', undefined],
        ['ConsoleSink', undefined],
      ]);
    });

    it('qualifies nested types and splices imports', async () => {
      const [listener] = collection(await buildModel(), 'Listeners');
      const [route] = collection(listener, 'Routes');
      expect(route?.type).toBe('HttpListener/Route');
      const handlers = collection(route, 'Handlers');
      expect(handlers.map(({ type }) => type)).toEqual([
        'HttpListener/Handler',
        'HttpListener/Handler',
        'HttpListener/Handler',
      ]);
      expect(collection(listener, 'Responders').map(({ type, id }) => [type, id])).toContainEqual([
        'HttpListener/Responder',
        'not-found',
      ]);
      const responders = collection(handlers[2], 'Responders');
      expect(responders.map(({ type, id }) => [type, id]).at(-1)).toEqual([
        'HttpListener/Responder',
        'my-error-responder',
      ]);
      expect(responders.at(-1)?.source?.file).toMatch(/server-error\.responder\.tess$/);
    });

    it("points a route's aliases at the listener's handlers, and calls at their workflows", async () => {
      const model = await buildModel();
      const [listener] = collection(model, 'Listeners');
      const [auth, requestId, inline] = collection(collection(listener, 'Routes')[0], 'Handlers');
      const [validateAuth, validateRequestId] = collection(listener, 'Handlers');
      expect(auth?.alias?.target).toBe(validateAuth);
      expect(requestId?.alias?.target).toBe(validateRequestId);
      const call = inline?.children.Workflow as ServiceModelNode;
      expect(call).toMatchObject({ type: 'HttpListener/Handler/Workflow', kind: 'call', id: 'my-workflow' });
      const myWorkflow = collection(model, 'Workflows').find(({ id }) => id === 'my-workflow');
      expect(call.target?.target).toBe(myWorkflow);
    });

    it('points references at their definitions', async () => {
      const model = await buildModel();
      const [assistant] = collection(model, 'Agents');
      const reference = assistant?.attributes.model as ServiceModelReference;
      expect(reference.target).toBe(collection(model, 'Models').find(({ id }) => id === 'claude'));
    });

    it('marks secrets and keeps placeholders unresolved', async () => {
      const config = (await buildModel()).children.Config as ServiceModelNode;
      expect(config.attributes.key_a).toMatchObject({
        $__value__: 'placeholder',
        source: 'secret',
        name: 'SECRET',
        secret: true,
      });
    });

    it('applies defaults and records templates', async () => {
      const model = await buildModel();
      const [connector] = collection(model, 'Connectors');
      const [listener] = collection(model, 'Listeners');
      expect(listener?.attributes.Config).toMatchObject({ host: '0.0.0.0' });
      expect(connector?.attributes.Config).toMatchObject({
        headers: {
          Authorization: {
            $__value__: 'template',
            parts: ['Bearer ', { source: 'config.key_a', engine: 'js' }],
          },
        },
      });
    });
  });
});
