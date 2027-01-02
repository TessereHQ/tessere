import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest } from '@jest/globals';
import type { IEventEmitter, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import { HttpConnector } from '@tessere/connector-http';
import { GraphqlError } from '@tessere/graphql';
import type { GraphqlConnectorConfig, GraphqlConnectorOptions, GraphqlConnectorRequest } from '.';
import { GraphqlConnector, GraphqlQuery } from '.';

type Emitted = { name: string; data: unknown };

class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data });
  }
}

// What the stand-in API received.
type Received = {
  method: string | undefined;
  url: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
};

type Answer = (request: Received, response: ServerResponse) => void;

const SCHEMA = `
  type Query {
    product(sku: String!): Product
    products(first: Int = 10): [Product!]!
  }
  type Mutation {
    reserve(sku: String!, quantity: Int!): Boolean!
  }
  type Subscription {
    stock(sku: String!): Int!
  }
  type Product {
    sku: String!
    name: String!
    price: Float
  }
`;

const PRODUCT = 'query Product($sku: String!) { product(sku: $sku) { name } }';
const RESERVE = 'mutation Reserve($sku: String!, $quantity: Int!) { reserve(sku: $sku, quantity: $quantity) }';

// The stand-in API: a server of the test's own, which records each request
// and answers as the test says, with a GraphQL response by default.
const received: Received[] = [];
let answer: Answer = (_request, response) => json(response, 200, { data: { product: { name: 'Tea' } } });

function json(
  response: ServerResponse,
  status: number,
  body: unknown,
  type = 'application/graphql-response+json',
): ServerResponse {
  response.writeHead(status, { 'content-type': type });
  return response.end(JSON.stringify(body));
}

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    const entry: Received = {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    };
    received.push(entry);
    answer(entry, response);
  });
});
let origin = '';
let endpoint = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  endpoint = `${origin}/graphql`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  received.length = 0;
  answer = (_request, response) => json(response, 200, { data: { product: { name: 'Tea' } } });
});

function connect(
  config: Partial<GraphqlConnectorConfig> = {},
  options: GraphqlConnectorOptions = {},
): { connector: GraphqlConnector; events: Events } {
  const events = new Events();
  const connector = new GraphqlConnector('catalog', { endpoint, ...config }, events, options);
  return { connector, events };
}

// The error a promise is rejected with, or a call throws.
async function failure(promise: Promise<unknown>): Promise<GraphqlError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GraphqlError) {
      return error;
    }
    throw error;
  }
  throw new Error('It did not fail');
}

function thrown(make: () => unknown): unknown {
  try {
    make();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw');
}

// A port that nothing listens on: one of a server that has closed.
async function closedPort(): Promise<string> {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((closed.address() as AddressInfo).port)}/graphql`;
  await new Promise((resolve) => closed.close(resolve));
  return url;
}

describe('GraphqlConnector', () => {
  describe('constructor', () => {
    it('says what it is', () => {
      const source = { file: 'shop.tess', importChain: [], line: 19, column: 4 };
      const product = new GraphqlQuery('product', PRODUCT, { description: 'A product by its SKU', source });
      const { connector } = connect({}, { description: 'The catalog', queries: [product] });

      expect(connector.getId()).toBe('catalog');
      expect(connector.getType()).toBe('GraphqlConnector');
      expect(connector.getDescription()).toBe('The catalog');
      expect(connector.getConfig()).toEqual({ endpoint });
      expect(connector.getQueries()).toEqual([product]);
      expect([product.getId(), product.getDescription(), product.document, product.getSource()]).toEqual([
        'product',
        'A product by its SKU',
        PRODUCT,
        source,
      ]);
    });

    it.each(['not a url', 'ftp://example.com/graphql', ''])('refuses the endpoint %j, which is no HTTP URL', (url) => {
      expect(() => connect({ endpoint: url })).toThrow(
        "GraphqlConnector 'catalog': endpoint must be an HTTP URL, such as https://api.example.com/graphql",
      );
    });

    it("checks the HTTP connector's settings", () => {
      expect(() => connect({ retryCount: -1 })).toThrow('retryCount');
    });

    it("refuses a schema it can't read, naming each problem", () => {
      const error = thrown(() => connect({ schema: 'type Query { product: Prodct }' }));

      expect(error).toBeInstanceOf(GraphqlError);
      expect(error).toMatchObject({
        code: 'GRAPHQL_INVALID_SCHEMA',
        message: expect.stringContaining(
          "GraphqlConnector 'catalog' can't read its schema: line 1: Unknown type",
        ) as string,
      });
    });

    it('takes a schema in several texts', () => {
      const { connector } = connect({
        schema: ['type Query { product: Product }', 'type Product { name: String }'],
      });

      expect(connector.getType()).toBe('GraphqlConnector');
    });

    it("refuses a query that can't be parsed, with its line", () => {
      const error = thrown(() => connect({}, { queries: [new GraphqlQuery('broken', 'query {\n  product(\n}')] }));

      expect(error).toBeInstanceOf(GraphqlError);
      expect(error).toMatchObject({
        code: 'GRAPHQL_INVALID_QUERY',
        message: expect.stringMatching(
          /^GraphqlConnector 'catalog': the query 'broken' can't be parsed: line 3: Syntax Error/,
        ) as string,
      });
    });

    it("refuses a query that doesn't match the schema, with every problem", () => {
      const query = new GraphqlQuery('wrong', 'query { product(sku: "1") { name colour } products { weight } }');
      const error = thrown(() => connect({ schema: SCHEMA }, { queries: [query] }));

      expect(error).toBeInstanceOf(GraphqlError);
      expect(error).toMatchObject({
        code: 'GRAPHQL_INVALID_QUERY',
        problems: [
          'line 1: Cannot query field "colour" on type "Product".',
          'line 1: Cannot query field "weight" on type "Product".',
        ],
      });
      expect((error as Error).message).toBe(
        "GraphqlConnector 'catalog': the query 'wrong' doesn't match the schema: " +
          'line 1: Cannot query field "colour" on type "Product".; line 1: Cannot query field "weight" on type "Product".',
      );
    });

    it('takes queries that match the schema', () => {
      const queries = [new GraphqlQuery('product', PRODUCT), new GraphqlQuery('reserve', RESERVE)];

      expect(connect({ schema: SCHEMA }, { queries }).connector.getQueries()).toEqual(queries);
    });

    it('refuses two queries with one id', () => {
      expect(() =>
        connect({}, { queries: [new GraphqlQuery('product', PRODUCT), new GraphqlQuery('product', RESERVE)] }),
      ).toThrow("GraphqlConnector 'catalog' has two queries with the id 'product'");
    });
  });

  describe('do', () => {
    it("sends a document of the step's own, as GraphQL over HTTP says, and gives the response", async () => {
      answer = (_request, response) =>
        json(response, 200, { data: { product: { name: 'Tea' } }, extensions: { cost: 1 } });
      const { connector } = connect();

      const response = await connector.do({ document: PRODUCT, variables: { sku: 'tea-1' } });

      expect(response).toEqual({
        status: 200,
        headers: expect.objectContaining({ 'content-type': 'application/graphql-response+json' }) as unknown,
        data: { product: { name: 'Tea' } },
        errors: [],
        extensions: { cost: 1 },
      });
      expect(received).toEqual([
        {
          method: 'POST',
          url: '/graphql',
          headers: expect.objectContaining({
            accept: 'application/graphql-response+json, application/json;q=0.9',
            'content-type': 'application/json',
          }) as unknown,
          body: { query: PRODUCT, variables: { sku: 'tea-1' } },
        },
      ]);
    });

    it('sends one of its queries, by reference, with the operation the request names', async () => {
      const both = new GraphqlQuery('both', `${PRODUCT}\n${RESERVE}`);
      const { connector } = connect({ schema: SCHEMA }, { queries: [both] });

      await connector.do({ query: both, operationName: 'Reserve', variables: { sku: 'tea-1', quantity: 2 } });

      expect(received.map(({ body }) => body)).toEqual([
        { query: both.document, operationName: 'Reserve', variables: { sku: 'tea-1', quantity: 2 } },
      ]);
    });

    it("sends to the endpoint's path, with its query string", async () => {
      const { connector, events } = connect({ endpoint: `${origin}/api/graphql?tenant=north` });

      await connector.do({ document: '{ products { sku } }' });

      expect(received.map(({ url }) => url)).toEqual(['/api/graphql?tenant=north']);
      // The events don't show the query string, which can hold secrets.
      expect(events.emitted.map(({ data }) => (data as { url: string }).url)).toEqual([`${origin}/api/graphql`]);
    });

    it("sends the connector's headers, and the step's, which replace them, but not the protocol's", async () => {
      const { connector } = connect({ headers: { Authorization: 'Bearer a', 'X-Tenant': 'north' } });

      await connector.do({
        document: '{ products { sku } }',
        headers: { authorization: 'Bearer b', Accept: 'text/html', 'Content-Type': 'text/plain' },
      });

      expect(received[0]?.headers).toEqual(
        expect.objectContaining({
          authorization: 'Bearer b',
          'x-tenant': 'north',
          accept: 'application/graphql-response+json, application/json;q=0.9',
          'content-type': 'application/json',
        }),
      );
    });

    it('gives a response with errors, whatever its status (CONN-009)', async () => {
      const errors = [{ message: 'No such product', path: ['product'], extensions: { code: 'NOT_FOUND' } }];
      answer = (_request, response) => json(response, 294, { data: { product: null }, errors });
      const { connector } = connect();

      const response = await connector.do({ document: PRODUCT, variables: { sku: 'x' } });

      expect(response).toMatchObject({ status: 294, data: { product: null }, errors, extensions: {} });
    });

    it("gives a request error's response, without data", async () => {
      const errors = [{ message: 'Variable "$sku" of required type "String!" was not provided.' }];
      answer = (_request, response) => json(response, 422, { errors });
      const { connector } = connect();

      const response = await connector.do({ document: PRODUCT });

      expect(response).toMatchObject({ status: 422, data: null, errors, extensions: {} });
    });

    it('reads a response of application/json, which an API that predates the media type gives', async () => {
      answer = (_request, response) =>
        json(response, 200, { data: { products: [] } }, 'application/json; charset=utf-8');
      const { connector } = connect();

      expect(await connector.do({ document: '{ products { sku } }' })).toMatchObject({
        status: 200,
        data: { products: [] },
      });
    });

    it.each([
      [
        "a proxy's page",
        (_request: Received, response: ServerResponse) => {
          response.writeHead(502, { 'content-type': 'text/html' });
          response.end('<h1>Bad gateway</h1>');
        },
        'with the status 502 and the media type text/html',
      ],
      [
        'JSON of something else',
        (_request: Received, response: ServerResponse) => json(response, 200, { ok: true }, 'application/json'),
        'with the status 200 and the media type application/json',
      ],
      [
        'no body',
        (_request: Received, response: ServerResponse) => {
          response.writeHead(204);
          response.end();
        },
        'with the status 204 and no media type',
      ],
    ])("refuses a response that isn't GraphQL's: %s", async (_name, given, said) => {
      answer = given;
      const { connector } = connect();

      const error = await failure(connector.do({ document: PRODUCT, variables: { sku: 'x' } }));

      expect(error).toMatchObject({ code: 'GRAPHQL_INVALID_RESPONSE' });
      expect(error.message).toBe(
        `GraphqlConnector 'catalog': the response to the query Product, ${said}, isn't GraphQL's`,
      );
    });

    it("refuses a response that says it is JSON, but isn't", async () => {
      answer = (_request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"data": ');
      };
      const { connector } = connect();

      const error = await failure(connector.do({ document: PRODUCT, variables: { sku: 'x' } }));

      expect(error).toMatchObject({
        code: 'GRAPHQL_INVALID_RESPONSE',
        message: "GraphqlConnector 'catalog': the response to the query Product says it is JSON, but isn't",
      });
    });

    it('fails a call that got no response', async () => {
      const product = new GraphqlQuery('product', PRODUCT);
      const { connector, events } = connect({ endpoint: await closedPort() }, { queries: [product] });

      const error = await failure(connector.do({ query: product, variables: { sku: 'x' } }));

      expect(error).toMatchObject({
        code: 'GRAPHQL_CALL_FAILED',
        message: "GraphqlConnector 'catalog': the call of the query 'product' got no response, after 1 attempt",
      });
      expect(events.emitted).toEqual([
        {
          name: 'call.failed',
          data: {
            query: 'product',
            operation: 'query',
            operationName: 'Product',
            method: 'POST',
            url: expect.stringMatching(/\/graphql$/) as string,
            error: expect.any(String) as string,
            duration: expect.any(Number) as number,
          },
        },
      ]);
    });

    it("refuses variables that can't be written as JSON, and sends nothing", async () => {
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      const { connector } = connect();

      const error = await failure(connector.do({ document: PRODUCT, variables: { sku: cycle } }));

      expect(error).toMatchObject({
        code: 'GRAPHQL_INVALID_REQUEST',
        message:
          "GraphqlConnector 'catalog': the variables of the query Product can't be written as JSON, and weren't sent",
      });
      expect(received).toEqual([]);
    });

    describe('retries', () => {
      // The stand-in drops the connection of the first request it gets, so
      // that its attempt fails, and answers the others.
      beforeEach(() => {
        answer = (request, response) => {
          if (received.length === 1) {
            response.socket?.destroy();
            return;
          }
          json(response, 200, { data: { ok: true } });
        };
      });

      it('tries a query again, which is safe to repeat', async () => {
        const { connector, events } = connect({ retryCount: 1 });

        expect(await connector.do({ document: PRODUCT, variables: { sku: 'x' } })).toMatchObject({
          data: { ok: true },
        });
        expect(received).toHaveLength(2);
        expect(events.emitted.map(({ name }) => name)).toEqual(['call.retried', 'call.completed']);
        expect(events.emitted[0]?.data).toEqual({
          operation: 'query',
          operationName: 'Product',
          method: 'POST',
          url: endpoint,
          attempt: 1,
          error: expect.any(String) as string,
        });
      });

      // A response that says it is JSON, but can't be parsed.
      function unparsable(response: ServerResponse): void {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"data": ');
      }

      it('tries a query again whose response says it is JSON but is not', async () => {
        answer = (_request, response) => {
          if (received.length === 1) {
            unparsable(response);
            return;
          }
          json(response, 200, { data: { ok: true } });
        };
        const { connector, events } = connect({ retryCount: 1 });

        expect(await connector.do({ document: PRODUCT, variables: { sku: 'x' } })).toMatchObject({
          data: { ok: true },
        });
        expect(received).toHaveLength(2);
        expect(events.emitted.map(({ name }) => name)).toEqual(['call.retried', 'call.completed']);
      });

      it.each<[string, string, number]>([
        ['a query after its retries', PRODUCT, 2],
        ['a mutation at once', RESERVE, 1],
      ])('fails %s when the response cannot be parsed', async (_what, document, requests) => {
        answer = (_request, response) => {
          unparsable(response);
        };
        const { connector } = connect({ retryCount: 1 });

        const error = await failure(connector.do({ document, variables: { sku: 'x', quantity: 1 } }));

        expect(error).toMatchObject({ code: 'GRAPHQL_INVALID_RESPONSE' });
        expect(received).toHaveLength(requests);
      });

      it('never tries a mutation again, which may have run', async () => {
        const { connector } = connect({ retryCount: 3 });

        const error = await failure(connector.do({ document: RESERVE, variables: { sku: 'x', quantity: 1 } }));

        expect(error).toMatchObject({
          code: 'GRAPHQL_CALL_FAILED',
          message: "GraphqlConnector 'catalog': the call of the mutation Reserve got no response, after 1 attempt",
        });
        expect(received).toHaveLength(1);
      });
    });

    describe('a request it refuses, without sending it', () => {
      const product = new GraphqlQuery('product', PRODUCT);
      const elsewhere = new GraphqlQuery('product', PRODUCT);

      it.each<[string, unknown, string]>([
        ['neither a query nor a document', {}, 'must give a query or a document, and only one of them'],
        [
          'both a query and a document',
          { query: product, document: PRODUCT },
          'must give a query or a document, and only one of them',
        ],
        [
          'keys it takes no',
          { document: PRODUCT, params: {}, sql: '' },
          "takes no 'params', 'sql'; it takes query, document, operationName, variables and headers",
        ],
        [
          'a query of another connector',
          { query: elsewhere },
          "gives a query that isn't one of the queries of 'catalog'",
        ],
        ['an id in place of a query', { query: 'product' }, "gives a query that isn't one of the queries of 'catalog'"],
        ['an empty document', { document: '  ' }, 'gives a document that is no text'],
        ['a document that is no text', { document: 7 }, 'gives a document that is no text'],
        [
          'an operationName that is no text',
          { document: PRODUCT, operationName: 1 },
          'gives an operationName that is no text',
        ],
        [
          'variables that are not an object',
          { document: PRODUCT, variables: ['tea-1'] },
          'gives variables that are not an object of values by name',
        ],
        [
          'headers that are not an object',
          { document: PRODUCT, headers: 'x' },
          'gives headers that are not an object of values by name',
        ],
        [
          'a document that can’t be parsed',
          { document: '{ product(' },
          "can't be parsed: line 1: Syntax Error: Expected Name, found <EOF>.",
        ],
        [
          'an operation the document has not',
          { document: PRODUCT, operationName: 'Order' },
          'names no operation of its document: Unknown operation named "Order".',
        ],
        [
          'a document of several operations, without a name',
          { document: `${PRODUCT} ${RESERVE}` },
          'names no operation of its document: Must provide operation name if query contains multiple operations.',
        ],
        [
          'a subscription',
          { document: 'subscription { stock(sku: "x") }' },
          "sends a subscription, which the connector can't send",
        ],
      ])('%s', async (_name, request, said) => {
        const { connector, events } = connect({}, { queries: [product] });

        const error = await failure(connector.do(request as GraphqlConnectorRequest));

        expect(error).toMatchObject({ code: 'GRAPHQL_INVALID_REQUEST' });
        expect(error.message).toBe(`GraphqlConnector 'catalog': the request ${said}, and wasn't sent`);
        expect(received).toEqual([]);
        expect(events.emitted.map(({ name }) => name)).toEqual(['call.rejected']);
      });

      it('refuses a request that is no object', async () => {
        const { connector } = connect();

        const error = await failure(connector.do(null as unknown as GraphqlConnectorRequest));

        expect(error.message).toBe(
          "GraphqlConnector 'catalog': the request must be an object, of a query or a document, and variables, and wasn't sent",
        );
      });

      it("refuses a document that doesn't match the schema", async () => {
        const { connector, events } = connect({ schema: SCHEMA });

        const error = await failure(connector.do({ document: '{ product(sku: 1) { name } }' }));

        expect(error).toMatchObject({
          code: 'GRAPHQL_INVALID_REQUEST',
          problems: ['line 1: String cannot represent a non string value: 1'],
        });
        expect(events.emitted).toEqual([
          { name: 'call.rejected', data: { problems: ['line 1: String cannot represent a non string value: 1'] } },
        ]);
      });

      it("refuses variables that don't fit the operation's, naming where, never the value", async () => {
        const { connector, events } = connect({ schema: SCHEMA }, { queries: [product] });

        const error = await failure(connector.do({ query: product, variables: { sku: 7_000_001 } }));

        expect(error).toMatchObject({
          code: 'GRAPHQL_INVALID_REQUEST',
          problems: ['Variable "$sku": must be a String'],
        });
        expect(error.message).not.toContain('7000001');
        expect(events.emitted).toEqual([
          { name: 'call.rejected', data: { query: 'product', problems: ['Variable "$sku": must be a String'] } },
        ]);
        expect(received).toEqual([]);
      });

      it("refuses an operation's required variable that the request leaves out", async () => {
        const { connector } = connect({ schema: SCHEMA });

        const error = await failure(connector.do({ document: RESERVE, operationName: 'Reserve', variables: {} }));

        expect(error.problems).toEqual(['Variable "$sku": is required', 'Variable "$quantity": is required']);
        expect(error.message).toBe(
          "GraphqlConnector 'catalog': the request gives variables that don't fit its operation's: " +
            'Variable "$sku": is required; Variable "$quantity": is required, and wasn\'t sent',
        );
      });

      it('names the operation that it was sending in its event', async () => {
        const { connector, events } = connect({ schema: SCHEMA });

        await failure(connector.do({ document: RESERVE, operationName: 'Reserve', variables: { sku: 'x' } }));

        expect(events.emitted).toEqual([
          {
            name: 'call.rejected',
            data: { operationName: 'Reserve', problems: ['Variable "$quantity": is required'] },
          },
        ]);
      });
    });

    it("doesn't check documents or variables without a schema, beyond parsing", async () => {
      const { connector } = connect();

      await connector.do({ document: '{ anything(at: 1) { all } }', variables: { unused: true } });

      expect(received).toHaveLength(1);
    });

    it('sends a document again without checking it again', async () => {
      const { connector } = connect({ schema: SCHEMA });

      await connector.do({ document: '{ products { sku } }' });
      await connector.do({ document: '{ products { sku } }' });

      expect(received).toHaveLength(2);
    });
  });

  describe('events', () => {
    it('reports each call with its query and its operation, and never a variable', async () => {
      const product = new GraphqlQuery('product', PRODUCT);
      const { connector, events } = connect({}, { queries: [product] });

      await connector.do({ query: product, variables: { sku: 'secret-sku' } });
      await connector.do({ document: '{ products { sku } }' });

      expect(events.emitted).toEqual([
        {
          name: 'call.completed',
          data: {
            query: 'product',
            operation: 'query',
            operationName: 'Product',
            method: 'POST',
            url: endpoint,
            statusCode: 200,
            duration: expect.any(Number) as number,
          },
        },
        {
          name: 'call.completed',
          data: {
            operation: 'query',
            method: 'POST',
            url: endpoint,
            statusCode: 200,
            duration: expect.any(Number) as number,
          },
        },
      ]);
      expect(JSON.stringify(events.emitted)).not.toContain('secret-sku');
    });
  });

  describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
    // Where the script defines the connector and its query: lines 12 and 20,
    // as an editor counts.
    const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 11, column: 2 };
    const querySource: SourceLocation = { file: 'shop.tess', importChain: [], line: 19, column: 4 };

    const traced = (
      telemetry: RecordingTelemetry,
      config: Partial<GraphqlConnectorConfig> = {},
    ): { connector: GraphqlConnector; product: GraphqlQuery } => {
      const product = new GraphqlQuery('product', PRODUCT, { source: querySource });
      const { connector } = connect(config, {
        queries: [product],
        telemetry: telemetry.handle('GraphqlConnector', 'catalog'),
        source,
      });
      return { connector, product };
    };

    it("makes each attempt of a document of the step's own a client span named for the connector, with GraphQL's attributes", async () => {
      const telemetry = new RecordingTelemetry();
      const { connector } = traced(telemetry);

      await telemetry
        .handle('ConnectorStep', 'reserve')
        .span('ConnectorStep(reserve)', {}, () =>
          connector.do({ document: RESERVE, variables: { sku: 'x', quantity: 1 } }),
        );

      const [step, call] = telemetry.spans;
      expect(telemetry.spans).toHaveLength(2);
      expect(call).toEqual(
        expect.objectContaining({
          name: 'GraphqlConnector(@catalog)',
          kind: 'client',
          parentSpanId: step?.spanId,
          attributes: expect.objectContaining({
            'tessere.component.type': 'GraphqlConnector',
            'tessere.component.id': 'catalog',
            'tessere.block.type': 'GraphqlConnector',
            'tessere.block.id': 'catalog',
            'code.file.path': 'shop.tess',
            'code.line.number': 12,
            'http.request.method': 'POST',
            'url.template': '/graphql',
            'graphql.operation.type': 'mutation',
            'graphql.operation.name': 'Reserve',
            'http.response.status_code': 200,
          }) as unknown,
        }),
      );
      expect(received[0]?.headers.traceparent).toBe(`00-${call?.traceId ?? ''}-${call?.spanId ?? ''}-01`);
    });

    it("makes a call of one of its queries a span of the connector's, which holds a client span of the query", async () => {
      const telemetry = new RecordingTelemetry();
      const { connector, product } = traced(telemetry);

      await telemetry
        .handle('ConnectorStep', 'find')
        .span('ConnectorStep(find)', {}, () => connector.do({ query: product, variables: { sku: 'x' } }));

      const [step, call, query] = telemetry.spans;
      expect(telemetry.spans).toHaveLength(3);
      expect(call).toEqual(
        expect.objectContaining({
          name: 'GraphqlConnector(@catalog)',
          kind: 'internal',
          parentSpanId: step?.spanId,
          attributes: {
            'tessere.component.type': 'GraphqlConnector',
            'tessere.component.id': 'catalog',
            'tessere.block.type': 'GraphqlConnector',
            'tessere.block.id': 'catalog',
            'code.file.path': 'shop.tess',
            'code.line.number': 12,
          },
          failure: undefined,
        }),
      );
      expect(query).toEqual(
        expect.objectContaining({
          name: 'Query(@product)',
          kind: 'client',
          parentSpanId: call?.spanId,
          attributes: expect.objectContaining({
            'tessere.component.type': 'GraphqlConnector',
            'tessere.component.id': 'catalog',
            'tessere.block.type': 'Query',
            'tessere.block.id': 'product',
            'code.file.path': 'shop.tess',
            'code.line.number': 20,
            'http.request.method': 'POST',
            'url.template': '/graphql',
            'graphql.operation.type': 'query',
            'graphql.operation.name': 'Product',
            'http.response.status_code': 200,
          }) as unknown,
        }),
      );
      expect(received[0]?.headers.traceparent).toBe(`00-${query?.traceId ?? ''}-${query?.spanId ?? ''}-01`);
    });

    it("gives each attempt of a query a span of its own, inside the call's", async () => {
      const telemetry = new RecordingTelemetry();
      const { connector, product } = traced(telemetry, { retryCount: 1 });
      let dropped = false;
      answer = (_request, response) => {
        if (!dropped) {
          dropped = true;
          response.socket?.destroy();
          return;
        }
        json(response, 200, { data: { product: { name: 'Tea' } } });
      };

      await connector.do({ query: product, variables: { sku: 'x' } });

      const [call, ...attempts] = telemetry.spans;
      expect(call?.name).toBe('GraphqlConnector(@catalog)');
      expect(
        attempts.map(({ name, parentSpanId, attributes, failure }) => [
          name,
          parentSpanId === call?.spanId,
          attributes['http.request.resend_count'],
          failure === undefined,
        ]),
      ).toEqual([
        ['Query(@product)', true, undefined, false],
        ['Query(@product)', true, 1, true],
      ]);
    });

    it('fails the span of a call of a query that got no response, and of each attempt', async () => {
      const telemetry = new RecordingTelemetry();
      const { connector, product } = traced(telemetry, { endpoint: await closedPort() });

      await failure(connector.do({ query: product, variables: { sku: 'x' } }));

      expect(telemetry.spans.map(({ name, failure: failed }) => [name, failed?.type])).toEqual([
        ['GraphqlConnector(@catalog)', 'GRAPHQL_CALL_FAILED'],
        ['Query(@product)', 'TypeError'],
      ]);
    });

    it("fails the span of a call of a query that it refuses, which sends nothing and has no query's span", async () => {
      const telemetry = new RecordingTelemetry();
      const { connector, product } = traced(telemetry, { schema: SCHEMA });

      await failure(connector.do({ query: product, variables: { sku: 1 } }));

      expect(received).toEqual([]);
      expect(telemetry.spans.map(({ name, failure: failed }) => [name, failed?.type])).toEqual([
        ['GraphqlConnector(@catalog)', 'GRAPHQL_INVALID_REQUEST'],
      ]);
    });

    it("names each span the same way for every call, and a connector's made in code without a place", async () => {
      const telemetry = new RecordingTelemetry();
      const product = new GraphqlQuery('product', PRODUCT);
      const { connector } = connect(
        {},
        { queries: [product], telemetry: telemetry.handle('GraphqlConnector', 'catalog') },
      );

      await connector.do({ query: product, variables: { sku: 'x' } });
      await connector.do({ query: product, variables: { sku: 'y' } });

      expect(telemetry.spans.map(({ name }) => name)).toEqual([
        'GraphqlConnector(@catalog)',
        'Query(@product)',
        'GraphqlConnector(@catalog)',
        'Query(@product)',
      ]);
      expect(telemetry.spans.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain('code.line.number');
    });

    it('records nothing when telemetry is off (OBS-006)', async () => {
      const telemetry = new RecordingTelemetry(false);
      const { connector, product } = traced(telemetry);

      await connector.do({ document: '{ products { sku } }' });
      await connector.do({ query: product, variables: { sku: 'x' } });

      expect(telemetry.spans).toEqual([]);
    });

    it("captures each attempt's document and variables as the request's body, on the client span, while the operator captures calls (OBS-014)", async () => {
      const telemetry = new RecordingTelemetry(true, {
        capture: ['calls'],
        when: 'always',
        headers: ['content-type', 'authorization'],
      });
      const { connector, product } = traced(telemetry, { headers: { authorization: 'Bearer t0k3n' } });

      await connector.do({ query: product, variables: { sku: 'x' } });

      const [call, query] = telemetry.spans;
      expect(call?.captured).toEqual([]);
      expect(query?.name).toBe('Query(@product)');
      expect(query?.attributes).toEqual(
        expect.objectContaining({
          'url.full': endpoint,
          'http.request.header.content-type': ['application/json'],
          'http.request.body.content': JSON.stringify({ query: PRODUCT, variables: { sku: 'x' } }),
          'http.response.header.content-type': ['application/graphql-response+json'],
          'http.response.body.content': '{"data":{"product":{"name":"Tea"}}}',
        }),
      );
      expect(JSON.stringify(query?.attributes)).not.toContain('t0k3n');
    });

    it("captures the causes of an attempt that got no response, under 'failed', and keeps nothing while calls aren't captured", async () => {
      const failed = new RecordingTelemetry(true, { capture: ['calls'] });
      const { connector, product } = traced(failed, { endpoint: await closedPort() });
      await failure(connector.do({ query: product, variables: { sku: 'x' } }));
      expect(failed.spans[1]?.attributes).toEqual(
        expect.objectContaining({
          'tessere.error.causes': [expect.stringMatching(/ECONNREFUSED/)],
          'http.request.body.content': JSON.stringify({ query: PRODUCT, variables: { sku: 'x' } }),
        }),
      );

      const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
      const off = traced(other);
      await off.connector.do({ query: off.product, variables: { sku: 'x' } });
      expect(other.captureCalls).toBe(0);
    });

    it('builds no span attributes while telemetry is off, and gives them while it is on (OBS-006)', async () => {
      const send = jest.spyOn(HttpConnector.prototype, 'do');
      try {
        const off = traced(new RecordingTelemetry(false));
        await off.connector.do({ query: off.product, variables: { sku: 'x' } });
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]?.[1]).not.toHaveProperty('spanAttributes');

        const on = traced(new RecordingTelemetry());
        await on.connector.do({ query: on.product, variables: { sku: 'x' } });
        expect(send.mock.calls[1]?.[1]).toMatchObject({ spanAttributes: { 'graphql.operation.type': 'query' } });
      } finally {
        send.mockRestore();
      }
    });
  });
});
