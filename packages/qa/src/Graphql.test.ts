import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The GraphQL listener and connector end to end (NFR-019). A script of the
// test's own serves orders over GraphQL, with its GraphqlListener, whose
// handler refuses requests without a token before a resolver's workflow
// runs, and whose resolvers resolve an order, a mutation that ships one,
// and, only when a request reads it, an order's customer, each with a
// workflow; and an HTTP API whose
// workflow reads an order through its GraphqlConnector, with a query the
// connector checks against the same schema when the service starts, as
// another service would. The test also calls the GraphQL listener itself,
// as a client does. The script, its schema and its query are written to a
// directory of the test's own (NFR-018).

const SCHEMA = `type Query {
  order(id: ID!): Order
  orders: [Order!]!
}

type Mutation {
  shipOrder(id: ID!): Order
}

type Order {
  id: ID!
  status: OrderStatus!
  total: Float!
  customer: Customer
}

type Customer {
  id: ID!
  name: String!
}

enum OrderStatus {
  PLACED
  SHIPPED
}
`;

const QUERY = `query Order($id: ID!) {
  order(id: $id) {
    status
    customer {
      name
    }
  }
}
`;

const SCRIPT = `Project
  title = "Orders on GraphQL"

  Config
    port = %env(PORT)%
    graphql_port = %env(GRAPHQL_PORT)%

  GraphqlListener(orders)
    Config
      port = {{ Number(config.graphql_port) }}
      host = "127.0.0.1"
      schema = %file("orders.graphql")%

    Session
      requestId = {{ request.headers["x-request-id"] }}

    Handlers
      Handler(check-token)
        store
          token = {{ request.headers.authorization }}

        Errors
          Error(@unauthenticated)

    Errors
      Error(unauthenticated)
        condition = {{ vars.token === undefined }}
        message = "A token is required"
        code = "UNAUTHENTICATED"

    Queries
      Query(order)
        Handlers
          Handler(@check-token)

        Workflow(@get-order)
          params
            orderId = {{ args.id }}

        Errors
          Error(missing)
            condition = {{ workflow.order === null }}
            message = {{ "No order " + args.id }}
            code = "NOT_FOUND"

        value = {{ workflow.order }}

    Mutations
      Mutation(shipOrder)
        Handlers
          Handler(@check-token)

        Workflow(@ship-order)
          params
            orderId = {{ args.id }}

    Resolvers
      Type(Order)
        Field(customer)
          Workflow(@get-customer)
            params
              customerId = {{ parent.customerId }}

  GraphqlConnector(orders-client)
    Config
      endpoint = {{ "http://127.0.0.1:" + config.graphql_port + "/graphql" }}
      schema = %file("orders.graphql")%
      timeout = 5000

    Queries
      Query(order-by-id)
        description = "An order, by its id, with its customer's name"
        document = %file("order.graphql")%

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}

    Routes
      Route(show)
        method = "GET"
        path = "/orders/{id}"

        Handlers
          Handler
            Workflow(@show-order)
              params
                id = {{ request.params.id }}

            Responders
              Responder(not-found)
                condition = {{ !workflow.found }}
                statusCode = 404
                body = {{ workflow }}
              Responder
                body = {{ workflow }}

  Workflow(get-order)
    Params
      orderId: string

    Result
      order:
        nullable = true
        id: string
        status: string
        total: number
        customerId: string

    Steps
      DataStep(found)
        resolver = {{ ({ order: params.orderId === "o-17" ? { id: "o-17", status: "PLACED", total: 12.5, customerId: "c-1" } : null }) }}

  Workflow(ship-order)
    Params
      orderId: string

    Result
      id: string
      status: string
      total: number
      customerId: string

    Steps
      DataStep(shipped)
        resolver = {{ ({ id: params.orderId, status: "SHIPPED", total: 12.5, customerId: "c-1" }) }}

  Workflow(get-customer)
    Params
      customerId: string

    Result
      id: string
      name: string

    Steps
      DataStep(found)
        resolver = {{ ({ id: params.customerId, name: "Ada" }) }}

  Workflow(show-order)
    Params
      id: string

    Result
      found: boolean
      status?: string
      customer?: string
      code?: string
      resolver = {{
        const { status, data, errors } = state.order
        return errors.length === 0
          ? { found: true, status: data.order.status, customer: data.order.customer.name }
          : { found: false, code: status + " " + errors[0].extensions.code }
      }}

    Steps
      ConnectorStep(order)
        connector = @orders-client
        options
          query = @order-by-id
          variables
            id = {{ params.id }}
          headers
            authorization = "Bearer t"
`;

function freePort(): Promise<number> {
  const server = createServer();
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
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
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

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

describe('a GraphQL listener and connector', () => {
  it('serve orders, which an HTTP API reads through the connector, and answer their own clients', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-graphql-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, SCRIPT);
    await writeFile(join(dir, 'orders.graphql'), SCHEMA);
    await writeFile(join(dir, 'order.graphql'), QUERY);

    const [port, [graphqlPort, runtime]] = await onFreePort(async (port) => {
      const graphqlPort = await freePort();
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', PORT: String(port), GRAPHQL_PORT: String(graphqlPort) },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return [graphqlPort, runtime] as const;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });
    closing.push(() => runtime.close());

    const show = async (id: string) => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/orders/${id}`);
      return { status: response.status, body: await response.json() };
    };
    const graphql = async (body: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`http://127.0.0.1:${String(graphqlPort)}/graphql`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/graphql-response+json, application/json;q=0.9',
          ...headers,
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };

    // The API's workflow sends the connector's query, which the listener
    // answers with two resolvers: the order's, and its customer's, whose
    // value is its workflow's result.
    expect(await show('o-17')).toEqual({ status: 200, body: { found: true, status: 'PLACED', customer: 'Ada' } });

    // A resolver's error is the listener's answer, which the step stores,
    // with the status, for the workflow to decide on (CONN-009): the route
    // answers 404.
    expect(await show('o-99')).toEqual({ status: 404, body: { found: false, code: '294 NOT_FOUND' } });

    // A client of the test's own: the listener's handler refuses a request
    // without a token, before the resolver's workflow runs.
    expect(await graphql({ query: '{ order(id: "o-17") { id } }' })).toEqual({
      status: 294,
      body: {
        errors: [
          {
            message: 'A token is required',
            locations: [{ line: 1, column: 3 }],
            path: ['order'],
            extensions: { code: 'UNAUTHENTICATED' },
          },
        ],
        data: { order: null },
      },
    });

    // A field that no resolver resolves reads its order's property; a root
    // field without one isn't implemented.
    expect(
      await graphql({ query: '{ order(id: "o-17") { id total } orders { id } }' }, { authorization: 'Bearer t' }),
    ).toEqual({
      status: 294,
      body: {
        errors: [
          {
            message: 'Not implemented',
            locations: [{ line: 1, column: 34 }],
            path: ['orders'],
            extensions: { code: 'NOT_IMPLEMENTED' },
          },
        ],
        data: null,
      },
    });

    // A mutation, whose value is its workflow's result, the order it
    // shipped, whose customer the type's resolver reads.
    expect(
      await graphql(
        {
          query: 'mutation Ship($id: ID!) { shipOrder(id: $id) { id status customer { name } } }',
          variables: { id: 'o-17' },
        },
        { authorization: 'Bearer t' },
      ),
    ).toEqual({
      status: 200,
      body: { data: { shipOrder: { id: 'o-17', status: 'SHIPPED', customer: { name: 'Ada' } } } },
    });

    // Introspection is off, and a document that doesn't match the schema
    // is answered 422, without data, and without suggestions.
    const refused = await graphql({ query: '{ __schema { queryType { name } } }' }, { authorization: 'Bearer t' });
    expect(refused.status).toBe(422);
    expect(refused.body).not.toHaveProperty('data');
    expect(await graphql({ query: '{ order(id: "o-17") { stats } }' })).toEqual({
      status: 422,
      body: {
        errors: [{ message: 'Cannot query field "stats" on type "Order".', locations: [{ line: 1, column: 23 }] }],
      },
    });
  });

  it('serve GraphiQL to a browser with graphiql on, which turns introspection on', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-graphql-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(
      script,
      `Project
  title = "Orders with GraphiQL"

  Config
    graphql_port = %env(GRAPHQL_PORT)%
    graphiql = %env(GRAPHIQL, "false")%

  GraphqlListener(orders)
    Config
      port = {{ Number(config.graphql_port) }}
      host = "127.0.0.1"
      schema = %file("orders.graphql")%
      graphiql = {{ config.graphiql === "true" }}

    Queries
      Query(orders)
        value = {{ [] }}
`,
    );
    await writeFile(join(dir, 'orders.graphql'), SCHEMA);
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', GRAPHQL_PORT: String(port), GRAPHIQL: 'true' },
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
    const url = `http://127.0.0.1:${String(port)}/graphql`;

    const page = await fetch(url, { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    const introspection = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/graphql-response+json' },
      body: JSON.stringify({ query: '{ __schema { queryType { name } } orders { id } }' }),
    });

    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await page.text()).toContain('<title>GraphiQL: orders</title>');
    expect(await introspection.json()).toEqual({ data: { __schema: { queryType: { name: 'Query' } }, orders: [] } });
  });

  it("refuses to start with a connector's query that doesn't match its schema", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-graphql-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(
      script,
      `Project
  title = "A connector with a wrong query"

  Config
    graphql_port = %env(GRAPHQL_PORT)%

  GraphqlListener(orders)
    Config
      port = {{ Number(config.graphql_port) }}
      host = "127.0.0.1"
      schema = %file("orders.graphql")%

    Queries
      Query(orders)
        value = {{ [] }}

  GraphqlConnector(orders-client)
    Config
      endpoint = "http://127.0.0.1:1/graphql"
      schema = %file("orders.graphql")%

    Queries
      Query(order-by-id)
        document = "query Order($id: ID!) { order(id: $id) { colour } }"
`,
    );
    await writeFile(join(dir, 'orders.graphql'), SCHEMA);
    const runtime = await Runtime.create(distribution, {
      env: { LOG_LEVEL: 'fatal', GRAPHQL_PORT: String(await freePort()) },
    });
    closing.push(() => runtime.close());

    await expect(runtime.start(script)).rejects.toThrow(
      `GraphqlConnector 'orders-client': the query 'order-by-id' doesn't match the schema: line 1: Cannot query field "colour" on type "Order".`,
    );
  });
});
