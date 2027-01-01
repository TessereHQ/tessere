import { createServer } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IEventEmitter,
  ILogger,
  IResolver,
  IWorkflow,
  ListenerContext,
  RecordedSpan,
  Schema,
  Session,
  SourceLocation,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry, SENSITIVE_MASK, WorkflowParamsError } from '@tessere/core';
import { GraphqlError } from '@tessere/graphql';
import { acceptsHtml, graphiqlPage } from './Graphiql';
import type { GraphqlErrorFormOptions } from './GraphqlErrorForm';
import { GraphqlErrorForm } from './GraphqlErrorForm';
import type { GraphqlHandlerOptions } from './GraphqlHandler';
import { GraphqlHandler } from './GraphqlHandler';
import type { GraphqlListenerConfig, GraphqlReply } from './GraphqlListener';
import { GraphqlListener } from './GraphqlListener';
import type { GraphqlResolverOptions } from './GraphqlResolver';
import { GraphqlResolver } from './GraphqlResolver';
import { GraphqlType } from './GraphqlType';
import { AgentCall, WorkflowCall } from './WorkflowCall';

// The listener serves on a free port, and the tests call it with fetch, as
// a client does (NFR-017), or give it requests with inject. The runtime is a
// stand-in, which starts executions as it does.

const SCHEMA = `
  type Query {
    order(id: ID!): Order
    orders(first: Int = 10): [Order!]!
    search(text: String!): [SearchResult!]!
    node(id: ID!): Node
    health: String
  }
  type Mutation {
    placeOrder(input: PlaceOrderInput!): PlacedOrder!
    cancelOrder(id: ID!): Boolean
  }
  type Subscription {
    orderPlaced: Order!
  }
  interface Node {
    id: ID!
  }
  type Order implements Node {
    id: ID!
    status: OrderStatus!
    total: Float!
    customer: Customer
    tags: [String!]
  }
  type Customer implements Node {
    id: ID!
    name: String!
  }
  union SearchResult = Order | Customer
  enum OrderStatus {
    PLACED
    SHIPPED
  }
  input PlaceOrderInput {
    items: [OrderItem!]!
  }
  input OrderItem {
    sku: String!
    quantity: Int!
  }
  type PlacedOrder {
    orderId: ID!
    status: OrderStatus!
  }
`;

const ORDER = { id: 'o-17', status: 'PLACED', total: 12.5, customerId: 'c-1' };
const ORDER_QUERY = 'query Order($id: ID!) { order(id: $id) { id status customer { name } } }';
const CLIENT_ACCEPT = 'application/graphql-response+json, application/json;q=0.9';

type Emitted = { name: string; data: Record<string, unknown> };

class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }

  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }

  data(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

type Run = { values: Record<string, unknown> };

// Executions as the runtime starts them: with the request's values, and the
// session the mapping gives. With `brokenStore`, an execution can't keep a
// value: a fault the script did not cause.
function contextOf(resolve: WorkflowResolver, brokenStore = false): ListenerContext & { runs: Run[] } {
  const runs: Run[] = [];
  const execute: ExecutionStarter = async (input, fn) => {
    const id = `s${String(runs.length + 1)}`;
    const base: ExecutionValues = { config: { region: 'eu' }, ...input.values, session: { id } };
    let session: Record<string, unknown> = { id };
    let sessionError: string | undefined;
    try {
      session = { id, ...((await input.session?.resolve(base)) as object | undefined) };
    } catch (error) {
      sessionError = (error as Error).message;
    }
    const run: Run = { values: { ...base, session, workflow: undefined, agent: undefined, vars: {} } };
    runs.push(run);
    return fn({
      session: session as Session,
      ...(sessionError === undefined ? {} : { sessionError }),
      values: () => ({ ...run.values }),
      set: (name, value) => {
        if (brokenStore) {
          throw new Error('The store is gone');
        }
        run.values[name] = value;
      },
    });
  };
  return { config: { region: 'eu' }, execute, workflowResolver: resolve, runs };
}

function resolverOf(answer: (id: string, params: WorkflowRequest) => Promise<unknown>) {
  const calls: [string, WorkflowRequest][] = [];
  const resolve: WorkflowResolver = (id, params) => {
    calls.push([id, params]);
    return answer(id, params);
  };
  return { calls, resolve };
}

// Answers get-order with ORDER, get-customer with Ada, and place-order with
// an order id.
function shop() {
  return resolverOf((id, params) => {
    if (id === 'get-order') {
      return Promise.resolve({ order: (params as { orderId?: string }).orderId === 'o-17' ? ORDER : null });
    }
    if (id === 'get-customer') {
      return Promise.resolve({ customer: { id: 'c-1', name: 'Ada' } });
    }
    return Promise.resolve({ orderId: 'o-18' });
  });
}

// A run-time expression, as the script's compiled ones are.
const expr = (fn: (values: Record<string, unknown>) => unknown): IResolver => ({
  resolve: (context) => Promise.resolve().then(() => fn(context)),
});
const failing = (message: string): IResolver => ({ resolve: () => Promise.reject(new Error(message)) });

type Values = Record<string, Record<string, unknown> | undefined>;

// A resolver whose value an expression of the field's values gives.
const valued = (id: string, fn: (values: Values) => unknown): GraphqlResolver =>
  new GraphqlResolver(id, { value: expr((values) => fn(values as Values)) });

// Query.order: get-order's order, or the error NOT_FOUND.
const orderQuery = (): GraphqlResolver =>
  new GraphqlResolver('order', {
    workflow: new WorkflowCall(
      'get-order',
      expr((values) => ({ orderId: (values as Values).args?.id })),
    ),
    errors: [
      new GraphqlErrorForm({
        id: 'missing',
        condition: expr((values) => (values as Values).workflow?.order === null),
        message: expr((values) => `No order ${String((values as Values).args?.id)}`),
        code: 'NOT_FOUND',
      }),
    ],
    value: expr((values) => (values as Values).workflow?.order),
  });

// Order.customer: get-customer's customer, for the order's customerId.
const customerField = (): GraphqlResolver =>
  new GraphqlResolver('customer', {
    workflow: new WorkflowCall(
      'get-customer',
      expr((values) => ({ customerId: (values as Values).parent?.customerId })),
    ),
    value: expr((values) => (values as Values).workflow?.customer),
  });

const placeMutation = (): GraphqlResolver =>
  new GraphqlResolver('placeOrder', {
    workflow: new WorkflowCall(
      'place-order',
      expr((values) => ({ items: ((values as Values).args?.input as Record<string, unknown> | undefined)?.items })),
    ),
    value: expr((values) => ({ orderId: (values as Values).workflow?.orderId, status: 'PLACED' })),
  });

// What a listener is given: its queries, mutations, types, handlers and
// errors, its session mapping, and where it is written.
type Given = {
  queries?: GraphqlResolver[];
  mutations?: GraphqlResolver[];
  types?: GraphqlType[];
  handlers?: GraphqlHandler[];
  errors?: GraphqlErrorForm[];
  session?: IResolver;
  traced?: Readonly<Record<string, IResolver>>;
  source?: SourceLocation;
};

const resolvers = (): Given => ({
  queries: [orderQuery()],
  mutations: [placeMutation()],
  types: [new GraphqlType('Order', [customerField()])],
});

let events: Events;
let records: [string, string, Record<string, unknown> | undefined][];
let telemetry: RecordingTelemetry;
let started: GraphqlListener[];

function logger(): ILogger {
  const log = (level: string) => (message: string, event?: unknown) => {
    records.push([level, message, event as Record<string, unknown> | undefined]);
  };
  return {
    trace: log('trace'),
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    fatal: log('fatal'),
  };
}

beforeEach(() => {
  events = new Events();
  records = [];
  telemetry = new RecordingTelemetry();
  started = [];
});

afterEach(async () => {
  for (const listener of started) {
    await listener.stop();
  }
});

function listenerOf(config: Partial<GraphqlListenerConfig> = {}, given: Given = resolvers()): GraphqlListener {
  const listener = new GraphqlListener(
    'api',
    { port: 0, host: '127.0.0.1', schema: SCHEMA, ...config },
    logger(),
    events,
    {
      description: 'The orders API',
      session: given.session,
      traced: given.traced,
      telemetry: telemetry.handle('GraphqlListener', 'api'),
      source: given.source,
    },
  );
  listener.setHandlers(given.handlers);
  listener.setErrors(given.errors);
  listener.setQueries(given.queries);
  listener.setMutations(given.mutations);
  listener.setResolvers(given.types);
  return listener;
}

async function startedOf(listener: GraphqlListener, context: ListenerContext): Promise<string> {
  await listener.start(context);
  started.push(listener);
  return `http://127.0.0.1:${String(listener.getPort())}`;
}

function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: CLIENT_ACCEPT, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

// Each span, by name, with its parent's name and how it failed.
function tree(recorded: RecordingTelemetry): [string, string | undefined, unknown][] {
  return recorded.spans.map((span) => [
    span.name,
    recorded.spans.find(({ spanId }) => spanId === span.parentSpanId)?.name,
    span.failure,
  ]);
}

function thrown(make: () => unknown): Error {
  try {
    make();
  } catch (error) {
    return error as Error;
  }
  throw new Error('It did not throw');
}

describe('GraphqlListener', () => {
  describe('constructor', () => {
    it('says what it is', () => {
      const listener = listenerOf();

      expect(listener.getId()).toBe('api');
      expect(listener.getType()).toBe('GraphqlListener');
      expect(listener.getDescription()).toBe('The orders API');
      expect(listener.getConfig()).toEqual({ port: 0, host: '127.0.0.1', schema: SCHEMA });
      expect(listener.getQueries().map((query) => query.getId())).toEqual(['order']);
      expect(listener.getMutations().map((mutation) => mutation.getId())).toEqual(['placeOrder']);
      expect(listener.getResolvers().map((type) => type.getId())).toEqual(['Order']);
      expect(listener.getPort()).toBeUndefined();
    });

    it.each<[Partial<GraphqlListenerConfig>, string]>([
      [{ port: 70000 }, 'port must be a whole number from 1 to 65535, or 0 for any free port'],
      [{ port: 1.5 }, 'port must be a whole number from 1 to 65535, or 0 for any free port'],
      [{ drainTimeout: -1 }, 'drainTimeout must be a whole number, 0 or more'],
      [{ maxBodySize: 0 }, 'maxBodySize must be a whole number, 1 or more'],
      [{ maxDepth: 2.5 }, 'maxDepth must be a whole number, 1 or more'],
      [{ path: 'graphql' }, 'path must be a path, such as /graphql'],
      [{ introspection: 'yes' as unknown as boolean }, 'introspection must be true or false'],
      [{ graphiql: 1 as unknown as boolean }, 'graphiql must be true or false'],
      [
        { graphiql: true, introspection: false },
        "GraphiQL reads the schema by introspection, so introspection can't be false while graphiql is true",
      ],
    ])('refuses %j', (config, message) => {
      expect(() => listenerOf(config)).toThrow(`GraphqlListener 'api': ${message}`);
    });

    it("refuses a schema it can't read", () => {
      const error = thrown(() => listenerOf({ schema: 'type Query { order: Ordr }' }));

      expect(error).toBeInstanceOf(GraphqlError);
      expect(error).toMatchObject({ code: 'GRAPHQL_INVALID_SCHEMA' });
      expect(error.message).toContain("GraphqlListener 'api' can't read its schema: line 1: Unknown type \"Ordr\"");
    });
  });

  describe('resolvers', () => {
    const typeOf = (name: string, ...fields: string[]): GraphqlType =>
      new GraphqlType(
        name,
        (fields.length === 0 ? ['id'] : fields).map((field) => valued(field, () => null)),
      );

    it.each<[string, Given, string]>([
      [
        'a query of a field the query type lacks',
        { queries: [valued('orderz', () => null)] },
        "GraphqlListener 'api', Query(orderz): Query has no field orderz. Its fields: order, orders, search, node, health",
      ],
      [
        "an id that isn't a field's name",
        { queries: [valued('in-stock', () => null)] },
        "GraphqlListener 'api', Query(in-stock): a resolver's id is the name of its field, as the schema writes it, of letters, digits and _, such as inStock",
      ],
      [
        'a mutation of a field the mutation type lacks',
        { mutations: [valued('cancel', () => null)] },
        "GraphqlListener 'api', Mutation(cancel): Mutation has no field cancel. Its fields: placeOrder, cancelOrder",
      ],
      [
        'a type the schema lacks',
        { types: [typeOf('Ordr')] },
        "GraphqlListener 'api', Type(Ordr): the schema has no type Ordr",
      ],
      [
        'an interface',
        { types: [typeOf('Node')] },
        "GraphqlListener 'api', Type(Node): Node is an interface, whose fields are resolved on the object types that implement it: Order, Customer",
      ],
      [
        'a union',
        { types: [typeOf('SearchResult')] },
        "GraphqlListener 'api', Type(SearchResult): SearchResult is a union, which has no fields of its own: its object types' are resolved, Order, Customer",
      ],
      [
        'an enum',
        { types: [typeOf('OrderStatus')] },
        "GraphqlListener 'api', Type(OrderStatus): OrderStatus isn't an object type, whose fields are resolved",
      ],
      [
        'the query type',
        { types: [typeOf('Query', 'health')] },
        "GraphqlListener 'api', Type(Query): Query is the query type, whose fields Queries resolve",
      ],
      [
        'the mutation type',
        { types: [typeOf('Mutation', 'cancelOrder')] },
        "GraphqlListener 'api', Type(Mutation): Mutation is the mutation type, whose fields Mutations resolve",
      ],
      [
        'the subscription type',
        { types: [typeOf('Subscription', 'orderPlaced')] },
        "GraphqlListener 'api', Type(Subscription): Subscription is the subscription type, which the listener can't serve yet",
      ],
      [
        'a field of a type that lacks it',
        { types: [typeOf('Order', 'colour')] },
        "GraphqlListener 'api', Type(Order), Field(colour): Order has no field colour. Its fields: id, status, total, customer, tags",
      ],
      [
        'two resolvers of one field',
        { queries: [orderQuery(), orderQuery()] },
        "GraphqlListener 'api', Query(order): Query.order has two resolvers",
      ],
      [
        'two of a type',
        { types: [typeOf('Order', 'id'), typeOf('Order', 'status')] },
        "GraphqlListener 'api' has two Type(Order): one holds the resolvers of all of the type's fields",
      ],
      [
        "two resolvers of a type's field",
        { types: [typeOf('Order', 'customer', 'customer')] },
        "GraphqlListener 'api', Type(Order), Field(customer): Order.customer has two resolvers",
      ],
    ])('refuses %s', (_name, given, message) => {
      expect(() => listenerOf({}, given)).toThrow(message);
    });

    it('refuses mutations for a schema without a mutation type', () => {
      const schema = 'type Query { a: Int }';

      expect(() => listenerOf({ schema }, { mutations: [valued('a', () => 1)] })).toThrow(
        "GraphqlListener 'api': the schema has no mutation type, so it has no mutations to resolve",
      );
      expect(listenerOf({ schema }, { queries: [valued('a', () => 1)] }).getMutations()).toEqual([]);
    });

    it('refuses a resolver that calls two things, or that calls nothing and has no value', () => {
      expect(
        () =>
          new GraphqlResolver('order', {
            workflow: new WorkflowCall('a', undefined),
            agent: new AgentCall('b', undefined),
          }),
      ).toThrow("The resolver 'order' calls a workflow and an agent: a resolver calls at most one");
      const needs =
        "The resolver 'total' calls nothing, so it needs a value, such as value = {{ parent.totalCents / 100 }}, or an error without a condition";
      expect(() => new GraphqlResolver('total')).toThrow(needs);
      expect(
        () =>
          new GraphqlResolver('total', {
            errors: [new GraphqlErrorForm({ condition: expr(() => true), message: expr(() => 'x') })],
          }),
      ).toThrow(needs);
      const stub = new GraphqlResolver('total', {
        description: 'Not there yet',
        errors: [new GraphqlErrorForm({ message: expr(() => 'Not yet') })],
      });
      expect(stub.getDescription()).toBe('Not there yet');
      expect(stub.getCall()).toBeUndefined();
    });

    it('refuses a type without fields', () => {
      expect(() => new GraphqlType('Order', [])).toThrow(
        "The type 'Order' resolves no fields: it holds a Field for each field it resolves",
      );
      expect(new GraphqlType('Order', [customerField()], { description: 'Orders' }).getDescription()).toBe('Orders');
    });

    it.each<[GraphqlHandlerOptions, string]>([
      [
        { id: 'h', workflow: new WorkflowCall('a', undefined), agent: new AgentCall('b', undefined) },
        "The handler 'h' calls a workflow and an agent: a handler calls at most one",
      ],
      [
        { errors: [] },
        'A handler does nothing: a handler calls a workflow or an agent, keeps values with its store, or answers with an error',
      ],
    ])('refuses a handler of %j', (options, message) => {
      expect(() => new GraphqlHandler(options)).toThrow(message);
    });

    it('says what a handler is', () => {
      const handler = new GraphqlHandler({ id: 'check', description: 'Checks a token', store: expr(() => ({})) });

      expect([handler.getId(), handler.getDescription(), handler.getCall(), handler.getErrors()]).toEqual([
        'check',
        'Checks a token',
        undefined,
        [],
      ]);
    });

    it.each<[GraphqlErrorFormOptions, string]>([
      [{ id: 'e', code: '', message: expr(() => 'x') }, "The error 'e': code must be a text, such as FORBIDDEN"],
      [
        { id: 'e', code: 'FORBIDDEN' },
        "The error 'e' has no message: only the errors that replace the listener's own, internal and not-implemented, may leave it out",
      ],
      [
        {},
        "An error has no message: only the errors that replace the listener's own, internal and not-implemented, may leave it out",
      ],
    ])('refuses an error of %j', (options, message) => {
      expect(() => new GraphqlErrorForm(options)).toThrow(message);
    });

    it("takes a code without a message for an error that replaces the listener's own", () => {
      expect(new GraphqlErrorForm({ id: 'internal', code: 'OOPS' }).getId()).toBe('internal');
    });

    it('refuses errors of the listener without an id, or with one id', () => {
      expect(() =>
        listenerOf({}, { ...resolvers(), errors: [new GraphqlErrorForm({ message: expr(() => 'x') })] }),
      ).toThrow("GraphqlListener 'api': an error of the listener needs an id");
      expect(() =>
        listenerOf(
          {},
          {
            ...resolvers(),
            errors: [new GraphqlErrorForm({ id: 'internal' }), new GraphqlErrorForm({ id: 'internal' })],
          },
        ),
      ).toThrow("GraphqlListener 'api' has two errors with the id 'internal'");
    });
  });

  describe('serving', () => {
    it('answers a query, running the resolver of each field it reads, with its own values', async () => {
      const { calls, resolve } = shop();
      const url = await startedOf(listenerOf(), contextOf(resolve));

      const response = await post(url, { query: ORDER_QUERY, variables: { id: 'o-17' } });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/graphql-response+json; charset=utf-8');
      expect(await response.json()).toEqual({
        data: { order: { id: 'o-17', status: 'PLACED', customer: { name: 'Ada' } } },
      });
      expect(calls).toEqual([
        ['get-order', { orderId: 'o-17' }],
        ['get-customer', { customerId: 'c-1' }],
      ]);
      expect(events.emitted).toEqual([
        { name: 'field.unimplemented', data: { field: 'Query.orders' } },
        { name: 'field.unimplemented', data: { field: 'Query.search' } },
        { name: 'field.unimplemented', data: { field: 'Query.node' } },
        { name: 'field.unimplemented', data: { field: 'Query.health' } },
        { name: 'field.unimplemented', data: { field: 'Mutation.cancelOrder' } },
        { name: 'request.received', data: { operation: 'query', operationName: 'Order' } },
        {
          name: 'request.completed',
          data: {
            operation: 'query',
            operationName: 'Order',
            status: 200,
            errors: 0,
            duration: expect.any(Number),
          },
        },
      ]);
      expect(records.map(([level, message]) => [level, message])).toEqual([['info', 'The GraphQL listener started']]);
    });

    it("doesn't run a resolver of a field the request doesn't read", async () => {
      const { calls, resolve } = shop();

      const reply = await listenerOf().inject(contextOf(resolve), { query: '{ order(id: "o-17") { total } }' });

      expect(reply).toEqual({ status: 200, data: { order: { total: 12.5 } } });
      expect(calls.map(([id]) => id)).toEqual(['get-order']);
    });

    it("runs a mutation with its input object, and gives resolvers the request's operation", async () => {
      const { calls, resolve } = shop();
      const seen: unknown[] = [];
      const place = new GraphqlResolver('placeOrder', {
        workflow: new WorkflowCall(
          'place-order',
          expr((values) => ({ items: ((values as Values).args?.input as Record<string, unknown>).items })),
        ),
        value: expr((given) => {
          const values = given as Values;
          seen.push(values.request?.operation, values.request?.operationName, values.parent, values.vars);
          return { orderId: values.workflow?.orderId, status: 'PLACED' };
        }),
      });

      const reply = await listenerOf({}, { queries: [orderQuery()], mutations: [place] }).inject(contextOf(resolve), {
        query: 'mutation Place($input: PlaceOrderInput!) { placeOrder(input: $input) { orderId status } }',
        variables: { input: { items: [{ sku: 'tea', quantity: 2 }] } },
      });

      expect(reply).toEqual({ status: 200, data: { placeOrder: { orderId: 'o-18', status: 'PLACED' } } });
      expect(calls).toEqual([['place-order', { items: [{ sku: 'tea', quantity: 2 }] }]]);
      expect(seen).toEqual(['mutation', 'Place', null, {}]);
    });

    it('gives the result of the call as the value of a resolver without one', async () => {
      const { calls, resolve } = resolverOf((id) =>
        Promise.resolve(id === 'get-order' ? { order: ORDER } : { id: 'c-1', name: 'Ada' }),
      );
      const customer = new GraphqlResolver('customer', {
        workflow: new WorkflowCall(
          'get-customer',
          expr((values) => ({ customerId: (values as Values).parent?.customerId })),
        ),
      });
      const listener = listenerOf({}, { queries: [orderQuery()], types: [new GraphqlType('Order', [customer])] });

      const reply = await listener.inject(contextOf(resolve), { query: ORDER_QUERY, variables: { id: 'o-17' } });

      expect(reply).toEqual({
        status: 200,
        data: { order: { id: 'o-17', status: 'PLACED', customer: { name: 'Ada' } } },
      });
      expect(calls).toEqual([
        ['get-order', { orderId: 'o-17' }],
        ['get-customer', { customerId: 'c-1' }],
      ]);
    });

    it('resolves a field without a call, from its value alone', async () => {
      const { calls, resolve } = shop();
      const total = valued('total', (values) => Number(values.parent?.total) * 2);
      const listener = listenerOf({}, { queries: [orderQuery()], types: [new GraphqlType('Order', [total])] });

      const reply = await listener.inject(contextOf(resolve), { query: '{ order(id: "o-17") { total } }' });

      expect(reply).toEqual({ status: 200, data: { order: { total: 25 } } });
      expect(calls.map(([id]) => id)).toEqual(['get-order']);
    });

    it("answers with an error of the resolver's: the field is null, and the error has its path and code", async () => {
      const { resolve } = shop();
      const url = await startedOf(listenerOf(), contextOf(resolve));

      const response = await post(url, { query: ORDER_QUERY, variables: { id: 'o-99' } });

      expect(response.status).toBe(294);
      expect(await response.json()).toEqual({
        errors: [
          {
            message: 'No order o-99',
            locations: [{ line: 1, column: 25 }],
            path: ['order'],
            extensions: { code: 'NOT_FOUND' },
          },
        ],
        data: { order: null },
      });
      expect(events.data('request.completed')).toEqual([
        expect.objectContaining({ status: 294, errors: 1 }) as unknown,
      ]);
      expect(events.names()).not.toContain('field.failed');
    });

    it('answers a response with errors 200 with application/json, for the clients that predate the draft', async () => {
      const { resolve } = shop();
      const url = await startedOf(listenerOf(), contextOf(resolve));

      const response = await post(
        url,
        { query: ORDER_QUERY, variables: { id: 'o-99' } },
        { accept: 'application/json' },
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(((await response.json()) as GraphqlReply).errors).toHaveLength(1);
    });

    it('gives an error its extensions, which its code takes the place of', async () => {
      const order = new GraphqlResolver('order', {
        errors: [
          new GraphqlErrorForm({
            message: expr(() => 'Slow down'),
            code: 'RATE_LIMITED',
            extensions: expr(() => ({ retryAfter: 30, code: 'IGNORED' })),
          }),
        ],
      });

      const reply = await listenerOf({}, { queries: [order] }).inject(contextOf(shop().resolve), {
        query: '{ order(id: 1) { id } }',
      });

      expect(reply.errors).toEqual([
        {
          message: 'Slow down',
          locations: [{ line: 1, column: 3 }],
          path: ['order'],
          extensions: { retryAfter: 30, code: 'RATE_LIMITED' },
        },
      ]);
    });

    it("reads a field without a resolver from its object's property, and lists, and abstract types by __typename", async () => {
      const orders = valued('orders', (values) => [
        { ...ORDER, tags: ['gift'], first: values.args?.first },
        { id: 'o-18', status: 'SHIPPED', total: 3 },
      ]);
      const search = valued('search', () => [
        { __typename: 'Order', ...ORDER },
        { __typename: 'Customer', id: 'c-1', name: 'Ada' },
      ]);
      const node = valued('node', () => ({ __typename: 'Customer', id: 'c-2', name: 'Bo' }));

      const reply = await listenerOf({}, { queries: [orders, search, node] }).inject(contextOf(shop().resolve), {
        query: `{
          orders { id status tags }
          search(text: "a") { __typename ... on Order { total } ... on Customer { name } }
          node(id: "c-2") { id ... on Customer { name } }
        }`,
      });

      expect(reply).toEqual({
        status: 200,
        data: {
          orders: [
            { id: 'o-17', status: 'PLACED', tags: ['gift'] },
            { id: 'o-18', status: 'SHIPPED', tags: null },
          ],
          search: [
            { __typename: 'Order', total: 12.5 },
            { __typename: 'Customer', name: 'Ada' },
          ],
          node: { id: 'c-2', name: 'Bo' },
        },
      });
    });

    it('gives a resolver the arguments with their defaults, and a root field a null parent', async () => {
      const seen: unknown[] = [];
      const orders = valued('orders', (values) => {
        seen.push(values.args, values.parent);
        return [];
      });

      await listenerOf({}, { queries: [orders] }).inject(contextOf(shop().resolve), { query: '{ orders { id } }' });

      expect(seen).toEqual([{ first: 10 }, null]);
    });

    it('answers a field of the query or mutation type without a resolver with "Not implemented"', async () => {
      const reply = await listenerOf().inject(contextOf(shop().resolve), { query: '{ health }' });

      expect(reply).toEqual({
        status: 294,
        errors: [
          {
            message: 'Not implemented',
            locations: [{ line: 1, column: 3 }],
            path: ['health'],
            extensions: { code: 'NOT_IMPLEMENTED' },
          },
        ],
        data: { health: null },
      });
      expect(events.names()).not.toContain('field.failed');
    });

    it("maps the session from the request's headers, and warns when the mapping fails", async () => {
      const context = contextOf(shop().resolve);
      const session = expr((values) => ({
        requestId: ((values as Values).request?.headers as Record<string, string>)['x-request-id'],
      }));

      await listenerOf({}, { ...resolvers(), session }).inject(context, {
        query: '{ order(id: "o-17") { id } }',
        headers: { 'X-Request-Id': 'r-1' },
      });
      await listenerOf({}, { ...resolvers(), session: failing('No header') }).inject(context, {
        query: '{ order(id: "o-17") { id } }',
      });

      expect(context.runs[0]?.values.session).toEqual({ id: 's1', requestId: 'r-1' });
      expect(events.data('session.unmapped')).toEqual([{ error: 'No header' }]);
    });

    it("runs a listener's handler where resolvers refer to it, before their calls, with each field's own vars", async () => {
      const { calls, resolve } = shop();
      const checkToken = new GraphqlHandler({
        id: 'check-token',
        store: expr((values) => ({
          token: ((values as Values).request?.headers as Record<string, string | undefined>).authorization,
          unused: undefined,
        })),
        errors: [
          new GraphqlErrorForm({
            id: 'unauthenticated',
            condition: expr((values) => (values as Values).vars?.token === undefined),
            message: expr(() => 'A token is required'),
            code: 'UNAUTHENTICATED',
          }),
        ],
      });
      const seen: unknown[] = [];
      const guarded = (id: string, value: unknown): GraphqlResolver =>
        new GraphqlResolver(id, {
          handlers: [checkToken],
          workflow: new WorkflowCall(
            'get-order',
            expr((values) => ({ orderId: 'o-17', token: (values as Values).vars?.token })),
          ),
          value: expr((values) => {
            seen.push((values as Values).vars);
            return value;
          }),
        });
      const listener = listenerOf({}, { queries: [guarded('order', ORDER), guarded('orders', [])] });
      const query = '{ order(id: "o-17") { id } orders { id } }';

      const without = await listener.inject(contextOf(resolve), { query });
      const withToken = await listener.inject(contextOf(resolve), { query, headers: { authorization: 't' } });

      expect(without.errors?.map((error) => [error.path, error.extensions?.code])).toEqual([
        [['order'], 'UNAUTHENTICATED'],
        [['orders'], 'UNAUTHENTICATED'],
      ]);
      expect(without.data).toBeNull();
      expect(withToken).toEqual({ status: 200, data: { order: { id: 'o-17' }, orders: [] } });
      expect(seen).toEqual([{ token: 't' }, { token: 't' }]);
      expect(calls).toEqual([
        ['get-order', { orderId: 'o-17', token: 't' }],
        ['get-order', { orderId: 'o-17', token: 't' }],
      ]);
    });

    it("runs handlers in order, until one answers, each reading only its own call's result", async () => {
      const { calls, resolve } = resolverOf((id, params) =>
        Promise.resolve(id === 'check' ? { allowed: (params as { who?: string }).who === 'ada' } : { order: ORDER }),
      );
      const seen: unknown[] = [];
      const check = new GraphqlHandler({
        workflow: new WorkflowCall(
          'check',
          expr((values) => ({ who: ((values as Values).request?.headers as Record<string, string>)['x-user'] })),
        ),
        store: expr((values) => ({ allowed: (values as Values).workflow?.allowed })),
        errors: [
          new GraphqlErrorForm({
            condition: expr((values) => (values as Values).workflow?.allowed === false),
            message: expr(() => 'Not allowed'),
            code: 'FORBIDDEN',
          }),
        ],
      });
      const never = new GraphqlHandler({
        errors: [new GraphqlErrorForm({ condition: expr(() => false), message: expr(() => 'Never') })],
      });
      const order = new GraphqlResolver('order', {
        handlers: [check, never],
        workflow: new WorkflowCall(
          'get-order',
          expr(() => ({ orderId: 'o-17' })),
        ),
        value: expr((given) => {
          const values = given as Values;
          seen.push(values.vars, Object.keys(values.workflow ?? {}));
          return values.workflow?.order;
        }),
      });
      const listener = listenerOf({}, { queries: [order] });
      const query = '{ order(id: "o-17") { id } }';

      const allowed = await listener.inject(contextOf(resolve), { query, headers: { 'x-user': 'ada' } });
      const refused = await listener.inject(contextOf(resolve), { query, headers: { 'x-user': 'bo' } });

      expect(allowed).toEqual({ status: 200, data: { order: { id: 'o-17' } } });
      expect(refused.errors?.map(({ message, extensions }) => [message, extensions])).toEqual([
        ['Not allowed', { code: 'FORBIDDEN' }],
      ]);
      expect(seen).toEqual([{ allowed: true }, ['order']]);
      expect(calls.map(([id]) => id)).toEqual(['check', 'get-order', 'check']);
    });

    it('calls an agent, whose result its value reads as agent', async () => {
      const { calls, resolve } = resolverOf(() => Promise.resolve({ answer: 'Tea' }));
      const health = new GraphqlResolver('health', {
        agent: new AgentCall(
          'helper',
          expr(() => ({ question: 'What?' })),
        ),
        value: expr((values) => (values as Values).agent?.answer),
      });

      const reply = await listenerOf({}, { queries: [health] }).inject(contextOf(resolve), { query: '{ health }' });

      expect(reply).toEqual({ status: 200, data: { health: 'Tea' } });
      expect(calls).toEqual([['helper', { question: 'What?' }]]);
    });
  });

  describe('a field that fails', () => {
    const failsWith = async (
      order: GraphqlResolver,
      resolve: WorkflowResolver = shop().resolve,
      query = '{ order(id: "o-17") { id } }',
    ): Promise<GraphqlReply> =>
      listenerOf({}, { queries: [order], types: [new GraphqlType('Order', [customerField()])] }).inject(
        contextOf(resolve),
        { query },
      );

    const internal = (path: (string | number)[], column = 3) => ({
      message: 'Internal error',
      locations: [{ line: 1, column }],
      path,
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    });

    const withValue = (options: GraphqlResolverOptions): GraphqlResolver =>
      new GraphqlResolver('order', { value: expr(() => ORDER), ...options });

    it("is null, with the error 'Internal error', and field.failed says why: a workflow that failed", async () => {
      const failingRun = resolverOf(() => Promise.reject(new Error('The database is down')));
      const reply = await failsWith(orderQuery(), failingRun.resolve);

      expect(reply).toEqual({ status: 294, errors: [internal(['order'])], data: { order: null } });
      expect(events.data('field.failed')).toEqual([
        { field: 'Query.order', path: 'order', workflow: 'get-order', reason: 'workflow' },
      ]);
      expect(JSON.stringify(reply)).not.toContain('database');
    });

    it('parameters the workflow rejects', async () => {
      const rejecting = resolverOf(() =>
        Promise.reject(new WorkflowParamsError('get-order', [{ path: 'orderId', message: 'must be a text' }])),
      );

      await failsWith(orderQuery(), rejecting.resolve);

      expect(events.data('field.failed')).toEqual([
        expect.objectContaining({
          reason: 'parameters',
          problems: [{ path: 'orderId', message: 'must be a text' }],
        }) as unknown,
      ]);
    });

    it.each<[string, () => GraphqlResolver, Record<string, unknown>]>([
      [
        "parameters that can't be mapped",
        () => withValue({ workflow: new WorkflowCall('get-order', failing('args.nope is undefined')) }),
        { reason: 'mapping', workflow: 'get-order', error: 'args.nope is undefined' },
      ],
      [
        "a handler's parameters that can't be mapped",
        () =>
          withValue({
            handlers: [new GraphqlHandler({ id: 'h', workflow: new WorkflowCall('check', failing('No token')) })],
          }),
        { handler: 'h', workflow: 'check', reason: 'mapping', error: 'No token' },
      ],
      [
        'a store that fails',
        () => withValue({ handlers: [new GraphqlHandler({ id: 'h', store: failing('No vars') })] }),
        { handler: 'h', reason: 'store', error: 'No vars' },
      ],
      [
        "a store that doesn't give an object",
        () => withValue({ handlers: [new GraphqlHandler({ store: expr(() => 7) })] }),
        { reason: 'store', error: 'The store of a handler must give an object' },
      ],
      [
        'a value that fails',
        () => new GraphqlResolver('order', { value: failing('No order') }),
        { reason: 'value', error: 'No order' },
      ],
      [
        'an error whose condition fails',
        () =>
          withValue({
            errors: [new GraphqlErrorForm({ id: 'e', condition: failing('No condition'), message: expr(() => 'x') })],
          }),
        { errorId: 'e', reason: 'error', error: 'No condition' },
      ],
      [
        'a message that is no text',
        () => withValue({ errors: [new GraphqlErrorForm({ message: expr(() => 7) })] }),
        { reason: 'error', error: 'The message of an error must be a text' },
      ],
      [
        'extensions that are no object',
        () =>
          withValue({
            errors: [new GraphqlErrorForm({ id: 'e', message: expr(() => 'x'), extensions: expr(() => 'x') })],
          }),
        { errorId: 'e', reason: 'error', error: "The extensions of the error 'e' must be an object" },
      ],
      [
        "a value that doesn't fit the field's type",
        () => valued('order', () => 'o-17'),
        { reason: 'data', problems: ['order: must be an object, of the type Order'] },
      ],
    ])('%s', async (_name, order, said) => {
      const reply = await failsWith(order());

      expect(reply).toEqual({ status: 294, errors: [internal(['order'])], data: { order: null } });
      expect(events.data('field.failed')).toEqual([{ field: 'Query.order', path: 'order', ...said }]);
    });

    it("a property that doesn't fit its field's type, naming where, and null that makes its parent null", async () => {
      const orders = valued('orders', () => [
        { ...ORDER, total: '12.5', tags: ['a', 7] },
        { ...ORDER, id: 'o-18', status: null },
      ]);

      const reply = await listenerOf({}, { queries: [orders] }).inject(contextOf(shop().resolve), {
        query: '{ orders { id total tags status } }',
      });

      expect(reply.data).toBeNull();
      expect(events.data('field.failed')).toEqual([
        {
          field: 'Order.total',
          path: 'orders[0].total',
          reason: 'data',
          problems: ['orders[0].total: must be a Float'],
        },
        {
          field: 'Order.tags',
          path: 'orders[0].tags',
          reason: 'data',
          problems: ['orders[0].tags[1]: must be a String'],
        },
        {
          field: 'Order.status',
          path: 'orders[1].status',
          reason: 'data',
          problems: ["orders[1].status: can't be null"],
        },
      ]);
    });

    it('a value of an interface or a union without __typename', async () => {
      const search = valued('search', () => [ORDER]);

      await listenerOf({}, { queries: [search] }).inject(contextOf(shop().resolve), {
        query: '{ search(text: "a") { __typename } }',
      });

      expect(events.data('field.failed')).toEqual([
        {
          field: 'Query.search',
          path: 'search',
          reason: 'data',
          problems: ["search[0]: must name its type with __typename, one of SearchResult's: Order, Customer"],
        },
      ]);
    });

    it('something that fails unexpectedly, whose error goes to the system log', async () => {
      class BrokenResolver extends GraphqlResolver {
        override getHandlers(): never {
          throw new Error('The handlers are gone');
        }
      }

      const reply = await failsWith(new BrokenResolver('order', { value: expr(() => null) }));

      expect(reply.errors).toEqual([internal(['order'])]);
      expect(events.data('field.failed')).toEqual([{ field: 'Query.order', path: 'order', reason: 'internal' }]);
      expect(records).toEqual([
        [
          'error',
          'A GraphQL request failed unexpectedly',
          expect.objectContaining({
            listener: 'api',
            field: 'Query.order',
            error: 'The handlers are gone',
          }) as unknown,
        ],
      ]);
    });

    it('a field of a list, each value of which fails on its own', async () => {
      const failingCustomer = resolverOf((id) =>
        id === 'get-customer' ? Promise.reject(new Error('No')) : Promise.resolve({}),
      );
      const orders = valued('orders', () => [ORDER, { ...ORDER, id: 'o-18' }]);

      const reply = await listenerOf(
        {},
        { queries: [orders], types: [new GraphqlType('Order', [customerField()])] },
      ).inject(contextOf(failingCustomer.resolve), { query: '{ orders { id customer { name } } }' });

      expect(reply.data).toEqual({
        orders: [
          { id: 'o-17', customer: null },
          { id: 'o-18', customer: null },
        ],
      });
      expect(events.data('field.failed').map(({ path }) => path)).toEqual(['orders[0].customer', 'orders[1].customer']);
    });
  });

  describe("the listener's errors", () => {
    it('replace the errors it gives itself, with their messages and codes unless they give their own', async () => {
      const errors = [
        new GraphqlErrorForm({ id: 'internal', message: expr(() => 'Something broke'), code: 'BROKEN' }),
        new GraphqlErrorForm({ id: 'not-implemented', extensions: expr(() => ({ docs: 'https://example.com' })) }),
      ];
      const broken = new GraphqlResolver('order', { value: failing('x') });

      const reply = await listenerOf({}, { queries: [broken], errors }).inject(contextOf(shop().resolve), {
        query: '{ order(id: 1) { id } health }',
      });

      // In the order the fields ended, which graphql-js gives.
      expect(reply.errors?.map(({ message, extensions }) => [message, extensions])).toEqual([
        ['Not implemented', { docs: 'https://example.com', code: 'NOT_IMPLEMENTED' }],
        ['Something broke', { code: 'BROKEN' }],
      ]);
      expect(events.data('field.failed')).toEqual([
        { field: 'Query.order', path: 'order', reason: 'value', error: 'x', errorId: 'internal' },
      ]);
    });

    it("leave the listener's own error when their condition doesn't hold", async () => {
      const errors = [new GraphqlErrorForm({ id: 'not-implemented', condition: expr(() => false), code: 'X' })];

      const reply = await listenerOf({}, { ...resolvers(), errors }).inject(contextOf(shop().resolve), {
        query: '{ health }',
      });

      expect(reply.errors?.[0]?.extensions).toEqual({ code: 'NOT_IMPLEMENTED' });
    });

    it("fail the field with the plain 'Internal error' when they fail", async () => {
      const errors = [new GraphqlErrorForm({ id: 'not-implemented', message: failing('No message') })];

      const reply = await listenerOf({}, { ...resolvers(), errors }).inject(contextOf(shop().resolve), {
        query: '{ health }',
      });

      expect(reply.errors?.map(({ message, extensions }) => [message, extensions])).toEqual([
        ['Internal error', { code: 'INTERNAL_SERVER_ERROR' }],
      ]);
      expect(events.data('field.failed')).toEqual([
        { field: 'Query.health', path: 'health', reason: 'error', errorId: 'not-implemented', error: 'No message' },
      ]);
    });

    it.each<[string, () => GraphqlResolver, WorkflowResolver, Record<string, unknown>]>([
      [
        'parameters the workflow rejected',
        orderQuery,
        resolverOf(() =>
          Promise.reject(new WorkflowParamsError('get-order', [{ path: 'orderId', message: 'is missing' }])),
        ).resolve,
        { workflow: 'get-order' },
      ],
      ["a value that doesn't fit its type", () => valued('order', () => 'o-17'), shop().resolve, {}],
    ])('leave out the problems of the failure they replace when they fail: %s', async (_name, order, resolve, ids) => {
      const errors = [new GraphqlErrorForm({ id: 'internal', condition: failing('broken replacement') })];

      const reply = await listenerOf({}, { queries: [order()], errors }).inject(contextOf(resolve), {
        query: '{ order(id: "o-17") { id } }',
      });

      expect(reply.errors?.map(({ message, extensions }) => [message, extensions])).toEqual([
        ['Internal error', { code: 'INTERNAL_SERVER_ERROR' }],
      ]);
      expect(events.data('field.failed')).toEqual([
        {
          field: 'Query.order',
          path: 'order',
          ...ids,
          reason: 'error',
          errorId: 'internal',
          error: 'broken replacement',
        },
      ]);
    });

    it('answer for the resolvers and handlers that reuse them', async () => {
      const forbidden = new GraphqlErrorForm({
        id: 'forbidden',
        message: expr(() => 'Not allowed'),
        code: 'FORBIDDEN',
      });
      const order = new GraphqlResolver('order', { value: expr(() => ORDER), errors: [forbidden] });
      const health = new GraphqlResolver('health', {
        handlers: [new GraphqlHandler({ errors: [forbidden] })],
        value: expr(() => 'ok'),
      });

      const reply = await listenerOf({}, { queries: [order, health], errors: [forbidden] }).inject(
        contextOf(shop().resolve),
        { query: '{ order(id: 1) { id } health }' },
      );

      expect(reply.errors?.map(({ path, extensions }) => [path, extensions])).toEqual([
        [['order'], { code: 'FORBIDDEN' }],
        [['health'], { code: 'FORBIDDEN' }],
      ]);
    });

    it("give an error of a resolver's own with the id internal the listener's message, without one of its own", async () => {
      const order = new GraphqlResolver('order', { errors: [new GraphqlErrorForm({ id: 'internal' })] });

      const reply = await listenerOf({}, { queries: [order] }).inject(contextOf(shop().resolve), {
        query: '{ order(id: 1) { id } }',
      });

      expect(reply.errors?.map(({ message, extensions }) => [message, extensions])).toEqual([
        ['Internal error', { code: 'INTERNAL_SERVER_ERROR' }],
      ]);
    });
  });

  describe('GraphiQL', () => {
    const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

    it("serves GraphiQL's page to a browser that opens its path, with graphiql on", async () => {
      const url = await startedOf(listenerOf({ graphiql: true }), contextOf(shop().resolve));

      const response = await fetch(`${url}/graphql`, { headers: { accept: BROWSER } });
      const page = await response.text();

      expect(response.status).toBe(200);
      expect(Object.fromEntries(response.headers)).toMatchObject({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
      });
      expect(page).toContain('<title>GraphiQL: api</title>');
      expect(page).toContain('"graphiql": "https://esm.sh/graphiql@6.0.1?standalone');
      expect(page).toContain(
        '"https://esm.sh/graphql@17.1.0": "sha384-hdUYl3n29QjYvHsW+Ytx5SmSpSVSoLFp2IN/zVmKJCSWHtHWJuoxez3Az1mFbBTC"',
      );
      expect(page).toContain('createTransport({ url: location.origin + location.pathname })');
      expect(events.emitted.slice(-1)).toEqual([
        { name: 'graphiql.served', data: { status: 200, duration: expect.any(Number) } },
      ]);
      expect(telemetry.spans.map(({ name, attributes }) => [name, attributes['http.response.status_code']])).toEqual([
        ['GraphqlListener(api)', 200],
      ]);
    });

    it("turns introspection on, which it needs, and answers GraphQL's requests as before", async () => {
      const reply = await listenerOf({ graphiql: true }).inject(contextOf(shop().resolve), {
        query: '{ __schema { queryType { name } } order(id: "o-17") { id } }',
      });

      expect(reply).toEqual({
        status: 200,
        data: { __schema: { queryType: { name: 'Query' } }, order: { id: 'o-17' } },
      });
    });

    it("answers 405 to a GET that doesn't take HTML, and serves no page with graphiql off", async () => {
      const on = await startedOf(listenerOf({ graphiql: true }), contextOf(shop().resolve));
      const off = await startedOf(listenerOf(), contextOf(shop().resolve));

      const json = await fetch(`${on}/graphql`, { headers: { accept: 'application/json' } });
      const none = await fetch(`${off}/graphql`, { headers: { accept: BROWSER } });

      expect([json.status, json.headers.get('allow')]).toEqual([405, 'GET, POST']);
      expect([none.status, none.headers.get('allow')]).toEqual([405, 'POST']);
      expect(events.names()).not.toContain('graphiql.served');
    });

    it.each<[string | undefined, boolean]>([
      [BROWSER, true],
      ['TEXT/HTML; q=0.5', true],
      ['application/json, text/html', true],
      ['text/html;q=0', false],
      ['text/plain, */*', false],
      [undefined, false],
    ])('takes %j as asking for HTML: %j', (accept, html) => {
      expect(acceptsHtml(accept)).toBe(html);
    });

    it('escapes the title of its page', () => {
      expect(graphiqlPage('<a & "b">')).toContain('<title>GraphiQL: &#60;a &#38; &#34;b&#34;&#62;</title>');
    });

    it("carries the example's copyright notice and GraphiQL's licence, in a comment before its markup", () => {
      const page = graphiqlPage('api');
      const comment = /^<!doctype html>\n<!--([\s\S]*?)-->\n<html lang="en">/.exec(page)?.[1] ?? '';
      expect(comment).toContain('Copyright (c) 2025 GraphQL Contributors');
      expect(comment).toContain('MIT License');
      expect(comment).toContain('The above copyright notice and this permission notice shall be included in all');
      expect(comment).toContain('OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE');
      // A comment ends at its first --, which would show the rest as text.
      expect(comment).not.toContain('--');
    });
  });

  describe('a request it rejects', () => {
    const rejectedWith = async (
      body: unknown,
      headers: Record<string, string> = {},
      config: Partial<GraphqlListenerConfig> = {},
    ): Promise<{ status: number; body: unknown; type: string | null; allow: string | null }> => {
      const url = await startedOf(listenerOf(config), contextOf(shop().resolve));
      const response = await post(url, body, headers);
      return {
        status: response.status,
        body: await response.json(),
        type: response.headers.get('content-type'),
        allow: response.headers.get('allow'),
      };
    };

    it('of another path, 404', async () => {
      const url = await startedOf(listenerOf(), contextOf(shop().resolve));

      const response = await fetch(`${url}/other?token=x`);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ errors: [{ message: 'Not found' }] });
      expect(events.data('request.unmatched')).toEqual([
        { method: 'GET', path: '/other', status: 404, duration: expect.any(Number) },
      ]);
    });

    it('of another method, 405, with Allow', async () => {
      const url = await startedOf(listenerOf(), contextOf(shop().resolve));

      const response = await fetch(`${url}/graphql?query=%7Bhealth%7D`);

      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
      expect(await response.json()).toEqual({ errors: [{ message: 'Only POST is served' }] });
      expect(events.data('request.rejected')).toEqual([
        { reason: 'method', problems: ['Only POST is served'], status: 405, duration: expect.any(Number) },
      ]);
    });

    it.each<[string, unknown, Record<string, string>, Partial<GraphqlListenerConfig>, number, string, unknown]>([
      [
        'whose Accept takes neither media type, 406',
        { query: '{ health }' },
        { accept: 'text/html' },
        {},
        406,
        'accept',
        { errors: [{ message: 'Accept must take application/graphql-response+json or application/json' }] },
      ],
      [
        "whose body isn't JSON's media type, 415",
        '{ health }',
        { 'content-type': 'application/graphql' },
        {},
        415,
        'media-type',
        { errors: [{ message: 'The body must be application/json' }] },
      ],
      [
        'whose body is too large, 413',
        { query: `{ health ${' '.repeat(100)} }` },
        {},
        { maxBodySize: 64 },
        413,
        'size',
        { errors: [{ message: 'The body is too large' }] },
      ],
      [
        "whose body isn't JSON, 400",
        '{"query": ',
        {},
        {},
        400,
        'body',
        { errors: [{ message: 'The body must be JSON' }] },
      ],
    ])('%s', async (_name, body, headers, config, status, reason, answer) => {
      const got = await rejectedWith(body, headers, config);

      expect(got).toEqual({ status, body: answer, type: 'application/json; charset=utf-8', allow: null });
      expect(events.data('request.rejected')).toEqual([expect.objectContaining({ reason, status }) as unknown]);
    });

    it('whose body is too large, though it says nothing of its length', async () => {
      const url = await startedOf(listenerOf({ maxBodySize: 64 }), contextOf(shop().resolve));
      const chunks = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`{"query": "{ health ${' '.repeat(100)} }"}`));
          controller.close();
        },
      });

      const response = await fetch(`${url}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: chunks,
        duplex: 'half',
      });

      expect(response.status).toBe(413);
    });

    it.each<[string, unknown, Partial<GraphqlListenerConfig>, number, string, string[]]>([
      [
        "that isn't a GraphQL request, 422",
        { query: 7, variables: [] },
        {},
        422,
        'parameters',
        ['query must be a text, the GraphQL document', 'variables must be an object, or null'],
      ],
      [
        "whose document can't be parsed, 400",
        { query: '{ order(' },
        {},
        400,
        'syntax',
        ['Syntax Error: Expected Name, found <EOF>.'],
      ],
      [
        "whose document doesn't pass validation, 422, without suggesting names",
        { query: '{ order(id: 1) { id colour } }' },
        {},
        422,
        'validation',
        ['Cannot query field "colour" on type "Order".'],
      ],
      [
        'that asks for introspection, while it is off',
        { query: '{ __schema { types { name } } }' },
        {},
        422,
        'validation',
        [
          'GraphQL introspection has been disabled, but the requested query contained the field "__schema".',
          'GraphQL introspection has been disabled, but the requested query contained the field "types".',
        ],
      ],
      [
        'whose fields nest too deep',
        { query: 'query Deep { orders { customer { name } } }' },
        { maxDepth: 2 },
        422,
        'validation',
        ['The operation "Deep" nests fields 3 deep: fields may nest only 2 deep.'],
      ],
      [
        "whose operation can't be told",
        { query: '{ health }', operationName: 'Nope' },
        {},
        422,
        'operation',
        ['Unknown operation named "Nope".'],
      ],
    ])('%s', async (_name, body, config, status, reason, problems) => {
      const got = await rejectedWith(body, {}, config);

      expect(got.status).toBe(status);
      expect(got.type).toBe('application/graphql-response+json; charset=utf-8');
      expect((got.body as GraphqlReply).errors?.map(({ message }) => message)).toEqual(problems);
      expect(got.body).not.toHaveProperty('data');
      expect(events.data('request.rejected')).toEqual([{ reason, problems, status, duration: expect.any(Number) }]);
    });

    it('that asks for a subscription, 422, once its operation is known', async () => {
      const reply = await listenerOf().inject(contextOf(shop().resolve), {
        query: 'subscription Placed { orderPlaced { id } }',
      });

      expect(reply).toEqual({
        status: 422,
        errors: [{ message: 'Subscriptions are not served', locations: [{ line: 1, column: 1 }] }],
      });
      expect(events.emitted).toEqual([
        { name: 'request.received', data: { operation: 'subscription', operationName: 'Placed' } },
        {
          name: 'request.rejected',
          data: {
            reason: 'operation',
            problems: ['Subscriptions are not served'],
            operation: 'subscription',
            operationName: 'Placed',
            status: 422,
            duration: expect.any(Number),
          },
        },
      ]);
    });

    it("whose variables don't fit their types, naming where, never the value, nor an enum's values", async () => {
      const reply = await listenerOf().inject(contextOf(shop().resolve), {
        query: 'mutation Place($input: PlaceOrderInput!) { placeOrder(input: $input) { orderId } }',
        variables: { input: { items: [{ sku: 'tea', quantity: 'two-thousand' }, { sku: 7 }] } },
      });

      expect(reply.status).toBe(422);
      expect(reply.errors?.map(({ message }) => message)).toEqual([
        'Variable "$input" at "items[0].quantity": must be an Int',
        'Variable "$input" at "items[1].sku": must be a String',
        'Variable "$input" at "items[1].quantity": is required',
      ]);
      expect(JSON.stringify(reply)).not.toContain('two-thousand');
      expect(events.data('request.rejected')).toEqual([
        expect.objectContaining({ reason: 'variables', operation: 'mutation', operationName: 'Place' }) as unknown,
      ]);
    });

    it('answers introspection when it is on', async () => {
      const reply = await listenerOf({ introspection: true }).inject(contextOf(shop().resolve), {
        query: '{ __schema { queryType { name } } }',
      });

      expect(reply).toEqual({ status: 200, data: { __schema: { queryType: { name: 'Query' } } } });
    });

    it('suggests names when introspection is on', async () => {
      const reply = await listenerOf({ introspection: true }).inject(contextOf(shop().resolve), {
        query: '{ order(id: 1) { stats } }',
      });

      expect(reply.errors?.[0]?.message).toBe(
        'Cannot query field "stats" on type "Order". Did you mean "status" or "tags"?',
      );
    });
  });

  describe('a fault the script did not cause', () => {
    it('answers 500, and goes to the system log', async () => {
      const context = contextOf(shop().resolve, true);

      const reply = await listenerOf().inject(context, { query: 'query Order { order(id: 1) { id } }' });

      expect(reply).toEqual({ status: 500, errors: [{ message: 'Internal error' }] });
      expect(events.data('request.failed')).toEqual([
        { operation: 'query', operationName: 'Order', status: 500, duration: expect.any(Number) },
      ]);
      expect(records).toEqual([
        [
          'error',
          'A GraphQL request failed unexpectedly',
          expect.objectContaining({ listener: 'api', method: 'POST', error: 'The store is gone' }) as unknown,
        ],
      ]);
    });

    it('answers 500 with Connection: close while the listener stops, and stops with the answer', async () => {
      let arrive: () => void = () => undefined;
      let release: () => void = () => undefined;
      const arrived = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const execute: ExecutionStarter = async () => {
        arrive();
        await released;
        throw new Error('The runtime is gone');
      };
      const listener = listenerOf({ drainTimeout: 60_000 });
      const url = await startedOf(listener, { ...contextOf(shop().resolve), execute });
      // fetch keeps a connection for its next request, unless told not to.
      const response = post(url, { query: '{ health }' });
      await arrived;

      const stopped = listener.stop();
      release();
      const answer = await response;

      expect(answer.status).toBe(500);
      expect(answer.headers.get('connection')).toBe('close');
      expect(await answer.json()).toEqual({ errors: [{ message: 'Internal error' }] });
      expect(
        await Promise.race([
          stopped.then(() => 'stopped'),
          new Promise((resolve) => setTimeout(resolve, 2_000, 'still draining').unref()),
        ]),
      ).toBe('stopped');
      expect(records.map(([level, message]) => [level, message])).toEqual([
        ['info', 'The GraphQL listener started'],
        ['error', 'A GraphQL request failed unexpectedly'],
        ['info', 'The GraphQL listener stopped'],
      ]);
    });
  });

  describe('inject', () => {
    it('refuses an event without a query, or with headers that are no texts', async () => {
      const listener = listenerOf();
      const context = contextOf(shop().resolve);

      await expect(listener.inject(context, { document: '{ health }' })).rejects.toThrow(
        "GraphqlListener 'api' takes a request with its query",
      );
      await expect(listener.inject(context, { query: '{ health }', headers: { a: 1 } })).rejects.toThrow(
        "GraphqlListener 'api': the request's headers must be an object of texts, by name",
      );
    });

    it('takes another Accept, and a body too large for maxBodySize', async () => {
      const context = contextOf(shop().resolve);

      const json = await listenerOf().inject(context, { query: '{ health }', headers: { Accept: 'application/json' } });
      const large = await listenerOf({ maxBodySize: 10 }).inject(context, { query: '{ health }' });

      expect(json.status).toBe(200);
      expect(large).toEqual({ status: 413, errors: [{ message: 'The body is too large' }] });
    });
  });

  describe('starting and stopping', () => {
    it('refuses to start twice, or where it can’t listen', async () => {
      const listener = listenerOf();
      const url = await startedOf(listener, contextOf(shop().resolve));
      const port = Number(new URL(url).port);

      await expect(listener.start(contextOf(shop().resolve))).rejects.toThrow(
        "GraphqlListener 'api' is already started",
      );
      await expect(listenerOf({ port }).start(contextOf(shop().resolve))).rejects.toThrow(
        `GraphqlListener 'api' can't listen on 127.0.0.1:${String(port)}`,
      );
    });

    it('stops, letting the requests in progress finish (LSN-002)', async () => {
      let release: () => void = () => undefined;
      const slow = resolverOf(
        () =>
          new Promise((resolve) => {
            release = () => {
              resolve({ order: ORDER });
            };
          }),
      );
      const listener = listenerOf();
      const url = await startedOf(listener, contextOf(slow.resolve));
      const response = post(url, { query: '{ order(id: "o-17") { id } }' });
      while (slow.calls.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      const stopped = listener.stop();
      release();
      await stopped;

      expect(await (await response).json()).toEqual({ data: { order: { id: 'o-17' } } });
      expect(records.map(([, message]) => message)).toEqual([
        'The GraphQL listener started',
        'The GraphQL listener stopped',
      ]);
      expect(listener.getPort()).toBeUndefined();
      await listener.stop();
    });

    it('closes a connection that has carried no request when it stops, rather than wait for it', async () => {
      const listener = listenerOf({ drainTimeout: 60_000 });
      const url = await startedOf(listener, contextOf(resolverOf(() => Promise.resolve({ order: ORDER })).resolve));
      // One kept alive after a request, and one that has carried none, as a
      // browser's spare connection.
      expect((await post(url, { query: '{ order(id: "o-17") { id } }' })).status).toBe(200);
      const spare = connect(listener.getPort() ?? 0, '127.0.0.1');
      spare.on('error', () => undefined);
      const closed = new Promise((resolve) => spare.once('close', resolve));
      await new Promise((resolve) => spare.once('connect', resolve));
      await new Promise((resolve) => setImmediate(resolve));
      const stopped = listener.stop();
      const draining = new Promise((resolve) => setTimeout(resolve, 2_000, 'still draining').unref());
      expect(await Promise.race([stopped.then(() => 'stopped'), draining])).toBe('stopped');
      await closed;
      expect(records.filter(([level]) => level === 'warn')).toEqual([]);
    });

    it('cuts off the requests still in progress after the drain timeout, with a warning', async () => {
      const hanging = resolverOf(() => new Promise(() => undefined));
      const listener = listenerOf({ drainTimeout: 20 });
      const url = await startedOf(listener, contextOf(hanging.resolve));
      const response = post(url, { query: '{ order(id: "o-17") { id } }' });
      while (hanging.calls.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      await listener.stop();

      await expect(response).rejects.toThrow();
      expect(records.map(([level, message]) => [level, message])).toContainEqual([
        'warn',
        'Requests still in progress were cut off after the drain timeout',
      ]);
    });

    it('ends a request whose client went away as cancelled, and starts no more runs for it', async () => {
      let release: () => void = () => undefined;
      const { calls, resolve } = resolverOf((id) =>
        id === 'get-order'
          ? new Promise((done) => {
              release = () => {
                done({ order: ORDER });
              };
            })
          : Promise.resolve({ customer: { id: 'c-1', name: 'Ada' } }),
      );
      const url = await startedOf(listenerOf(), contextOf(resolve));
      const controller = new AbortController();
      const response = fetch(`${url}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: ORDER_QUERY, variables: { id: 'o-17' } }),
        signal: controller.signal,
      });
      while (calls.length === 0) {
        await new Promise((done) => setTimeout(done, 5));
      }

      controller.abort();
      await expect(response).rejects.toThrow();
      // The server sees the connection close.
      await new Promise((done) => setTimeout(done, 20));
      release();
      while (!events.names().includes('request.cancelled')) {
        await new Promise((done) => setTimeout(done, 5));
      }

      expect(calls.map(([id]) => id)).toEqual(['get-order']);
      expect(events.data('request.cancelled')).toEqual([
        { operation: 'query', operationName: 'Order', duration: expect.any(Number) },
      ]);
      expect(events.names()).not.toContain('request.completed');
      // The spans of its fields end with it: none starts after it.
      expect(tree(telemetry).map(([name, parent]) => [name, parent])).toEqual([
        ['GraphqlListener(api)', undefined],
        ['Query(order)', 'GraphqlListener(api)'],
      ]);
      expect(telemetry.spans.filter(({ endTime }) => endTime === undefined)).toEqual([]);
      // Its item was still running when the request ended.
      expect(telemetry.named('Query(order)')[0]?.attributes['tessere.field.count']).toBe(0);
    });

    it('serves after a stop, when started again', async () => {
      const listener = listenerOf();
      await startedOf(listener, contextOf(shop().resolve));
      await listener.stop();

      const url = await startedOf(listener, contextOf(shop().resolve));

      expect((await post(url, { query: '{ order(id: "o-17") { id } }' })).status).toBe(200);
    });
  });

  describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
    it("records a server span named for the listener, continuing its client's trace, with the operation in its attributes", async () => {
      const at = { file: 'index.tess', importChain: [], line: 4, column: 3 };
      const url = await startedOf(listenerOf({}, { ...resolvers(), source: at }), contextOf(shop().resolve));
      const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

      await post(url, { query: ORDER_QUERY, variables: { id: 'o-17' } }, { traceparent });

      const [request] = telemetry.spans;
      expect(request).toEqual(
        expect.objectContaining({
          name: 'GraphqlListener(api)',
          kind: 'server',
          traceId: '0af7651916cd43dd8448eb211c80319c',
          parentSpanId: 'b7ad6b7169203331',
          attributes: expect.objectContaining({
            'tessere.component.type': 'GraphqlListener',
            'tessere.component.id': 'api',
            'tessere.block.type': 'GraphqlListener',
            'tessere.block.id': 'api',
            'code.file.path': 'index.tess',
            'code.line.number': 5,
            'http.request.method': 'POST',
            'http.route': '/graphql',
            'url.path': '/graphql',
            'graphql.operation.type': 'query',
            'graphql.operation.name': 'Order',
            'http.response.status_code': 200,
            'tessere.session.id': 's1',
          }) as unknown,
          failure: undefined,
        }),
      );
      // The fields that resolvers resolve have spans inside it.
      expect(tree(telemetry)).toEqual([
        ['GraphqlListener(api)', undefined, undefined],
        ['Query(order)', 'GraphqlListener(api)', undefined],
        ['Error(missing)', 'Query(order)', undefined],
        ['Field(Order.customer)', 'Query(order)', undefined],
      ]);
      expect(telemetry.measurements).toEqual([
        expect.objectContaining({
          instrument: 'http.server.request.duration',
          attributes: expect.objectContaining({
            'http.request.method': 'POST',
            'http.route': '/graphql',
            'http.response.status_code': 200,
            'graphql.operation.type': 'query',
          }) as unknown,
        }),
      ]);
    });

    it('starts the span of a request on the performance clock, which the spans under it start by', async () => {
      // A wall clock a minute ahead of the performance clock, as after its
      // host was suspended.
      const wall = jest
        .spyOn(Date, 'now')
        .mockImplementation(() => performance.timeOrigin + performance.now() + 60_000);
      try {
        const url = await startedOf(listenerOf({}, resolvers()), contextOf(shop().resolve));
        const before = performance.timeOrigin + performance.now();
        await post(url, { query: ORDER_QUERY, variables: { id: 'o-17' } });

        const [request] = telemetry.named('GraphqlListener(api)');
        const [order] = telemetry.named('Query(order)');
        expect(request?.startTime).toBeGreaterThanOrEqual(before);
        expect(request?.startTime).toBeLessThanOrEqual(order?.startTime ?? -Infinity);
      } finally {
        wall.mockRestore();
      }
    });

    it("gives the span the session's id, and leaves its values to the provider (LSN-011, OBS-017)", async () => {
      const session = expr((values) => ({
        correlationId: (values.request as { headers: Record<string, string> }).headers['x-correlation-id'],
        customer: 'Ada',
      }));
      const listener = listenerOf({}, { ...resolvers(), session });
      const url = await startedOf(listener, contextOf(shop().resolve));

      await post(url, { query: ORDER_QUERY, variables: { id: 'o-17' } }, { 'x-correlation-id': 'c-1' });

      const [span] = telemetry.spans;
      expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1' });
      expect(span?.attributes).not.toHaveProperty(['tessere.session.correlationId']);
      expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
      expect(
        telemetry.measurements
          .flatMap(({ attributes }) => Object.keys(attributes))
          .filter((name) => name.startsWith('tessere.session.')),
      ).toEqual([]);
    });

    it("names the span for the listener whatever the request, and doesn't rename it for the operation", async () => {
      const url = await startedOf(listenerOf(), contextOf(shop().resolve));

      await fetch(`${url}/other`);
      await post(url, { query: '{ health }' });
      await post(url, { query: '{' });

      const requests = telemetry.named('GraphqlListener(api)');
      expect(
        requests.map(({ attributes }) => [attributes['http.route'], attributes['graphql.operation.type']]),
      ).toEqual([
        [undefined, undefined],
        ['/graphql', 'query'],
        ['/graphql', undefined],
      ]);
      expect(requests[1]?.attributes).not.toHaveProperty(['graphql.operation.name']);
      // Query.health has no resolver: no span of its own.
      expect(telemetry.spans).toHaveLength(3);
    });

    it('fails the span of a request with a field that failed, and of a 500', async () => {
      const broken = new GraphqlResolver('order', { value: failing('x') });

      await listenerOf({}, { queries: [broken] }).inject(contextOf(shop().resolve), {
        query: '{ order(id: 1) { id } }',
      });
      await listenerOf().inject(contextOf(shop().resolve, true), { query: '{ order(id: 1) { id } }' });

      expect(telemetry.named('GraphqlListener(api)').map(({ failure }) => failure?.type)).toEqual([
        'INTERNAL_SERVER_ERROR',
        '500',
      ]);
    });

    it('records nothing when telemetry is off (OBS-006)', async () => {
      telemetry = new RecordingTelemetry(false);
      const check = new GraphqlHandler({
        id: 'check',
        store: expr(() => ({ ok: true })),
        errors: [new GraphqlErrorForm({ condition: expr(() => false), message: expr(() => 'No') })],
      });
      const internal = new GraphqlErrorForm({ id: 'internal', condition: expr(() => true) });
      const order = new GraphqlResolver('order', { handlers: [check], value: failing('x') });

      await listenerOf().inject(contextOf(shop().resolve), { query: '{ health }' });
      await listenerOf({}, { ...resolvers(), handlers: [check] }).inject(contextOf(shop().resolve), {
        query: ORDER_QUERY,
        variables: { id: 'o-17' },
      });
      await listenerOf({}, { queries: [order], handlers: [check], errors: [internal] }).inject(
        contextOf(shop().resolve),
        { query: '{ order(id: 1) { id } health }' },
      );

      expect(telemetry.spans).toEqual([]);
      expect(telemetry.measurements).toEqual([]);
    });
  });
});

describe('GraphqlListener, beside a port in use by another server', () => {
  it('names the address it could not listen on', async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { port } = other.address() as AddressInfo;
    try {
      await expect(listenerOf({ port }).start(contextOf(shop().resolve))).rejects.toThrow(
        `GraphqlListener 'api' can't listen on 127.0.0.1:${String(port)}: listen EADDRINUSE: address already in use`,
      );
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });
});

describe('spans that mirror the script (OBS-011)', () => {
  const at = (line: number): SourceLocation => ({ file: 'index.tess', importChain: [], line, column: 3 });

  // A shop whose orders hold items, each of a product, for fields of lists
  // inside lists.
  const NESTED = `
    type Query {
      orders: [Order!]!
      order(id: ID!): Order
      health: String
    }
    type Order {
      id: ID!
      status: String
      customer: Customer
      items: [Item!]!
    }
    type Item {
      sku: String!
      product: Product
    }
    type Product {
      name: String!
    }
    type Customer {
      name: String!
    }
  `;
  const ORDERS = [
    { id: 'o-1', customerId: 'c-1', items: [{ sku: 'a' }, { sku: 'b' }] },
    { id: 'o-2', customerId: 'c-2', items: [{ sku: 'c' }] },
  ];

  // The runtime's workflows, which give the shop's data after the delay
  // each call is given, by workflow and key, and note the span that is
  // current when each is called, of which the span of its run is the child.
  // get-customer fails for c-2.
  function nested(delays: Record<string, number> = {}) {
    const called: [string, string | undefined][] = [];
    const resolve: WorkflowResolver = async (id, params) => {
      called.push([id, telemetry.current()?.spanId]);
      const { key } = params as { key?: string };
      await new Promise((resolve_) => setTimeout(resolve_, delays[`${id} ${String(key)}`] ?? 0));
      switch (id) {
        case 'list-orders':
          return { orders: ORDERS };
        case 'get-items':
          return { items: ORDERS.find((order) => order.id === key)?.items ?? [] };
        case 'get-product':
          return { product: { name: `Product ${String(key)}` } };
        case 'get-customer':
          if (key === 'c-2') {
            throw new Error('No customer c-2');
          }
          return { customer: { name: 'Ada' } };
        default:
          return {};
      }
    };
    return { called, resolve };
  }

  // A resolver of a field, which calls a workflow with the key that `key`
  // gives, and answers with the field of the workflow's result named as its
  // own field.
  const calling = (
    id: string,
    workflow: string,
    key: (values: Values) => unknown,
    options: Partial<GraphqlResolverOptions> = {},
  ): GraphqlResolver =>
    new GraphqlResolver(id, {
      workflow: new WorkflowCall(
        workflow,
        expr((values) => ({ key: key(values as Values) })),
      ),
      value: expr((values) => (values as Values).workflow?.[id]),
      ...options,
    });

  const ordersQuery = (options: Partial<GraphqlResolverOptions> = {}): GraphqlResolver =>
    calling('orders', 'list-orders', () => undefined, options);
  const itemsField = (): GraphqlResolver =>
    calling('items', 'get-items', ({ parent }) => parent?.id, { source: at(9) });
  const productField = (): GraphqlResolver =>
    calling('product', 'get-product', ({ parent }) => parent?.sku, { source: at(13) });
  const customerField = (options: Partial<GraphqlResolverOptions> = {}): GraphqlResolver =>
    calling('customer', 'get-customer', ({ parent }) => parent?.customerId, options);

  // An error with an id, whose condition, if it has one, the field's values
  // decide, and whose message names it.
  const error = (
    id: string,
    condition?: (values: Values) => boolean,
    options: GraphqlErrorFormOptions = {},
  ): GraphqlErrorForm =>
    new GraphqlErrorForm({
      id,
      condition: condition === undefined ? undefined : expr((values) => condition(values as Values)),
      message: expr(() => `Error ${id}`),
      ...options,
    });

  it('has a span for each field a resolver resolves, which the items of a list share, nested as the response nests', async () => {
    // o-1's items come after o-2's product has resolved.
    const runtime = nested({ 'get-items o-1': 30 });
    const listener = listenerOf(
      { schema: NESTED },
      {
        queries: [
          ordersQuery({ errors: [error('empty', ({ workflow }) => workflow?.orders === undefined)], source: at(3) }),
        ],
        types: [new GraphqlType('Order', [itemsField()]), new GraphqlType('Item', [productField()])],
      },
    );

    const reply = await listener.inject(contextOf(runtime.resolve), {
      query: '{ orders { id items { sku product { name } } } }',
    });

    expect(reply.data).toEqual({
      orders: [
        {
          id: 'o-1',
          items: [
            { sku: 'a', product: { name: 'Product a' } },
            { sku: 'b', product: { name: 'Product b' } },
          ],
        },
        { id: 'o-2', items: [{ sku: 'c', product: { name: 'Product c' } }] },
      ],
    });
    // Order.id and Item.sku have no resolver, so no span.
    expect(tree(telemetry)).toEqual([
      ['GraphqlListener(api)', undefined, undefined],
      ['Query(orders)', 'GraphqlListener(api)', undefined],
      ['Error(empty)', 'Query(orders)', undefined],
      ['Field(Order.items)', 'Query(orders)', undefined],
      ['Field(Item.product)', 'Field(Order.items)', undefined],
    ]);
    const [request, orders, empty, items, product] = telemetry.spans;
    const component = { 'tessere.component.type': 'GraphqlListener', 'tessere.component.id': 'api' };
    expect(orders).toMatchObject({
      kind: 'internal',
      attributes: {
        ...component,
        'tessere.block.type': 'Query',
        'tessere.block.id': 'orders',
        'code.file.path': 'index.tess',
        'code.line.number': 4,
        'tessere.field.count': 1,
      },
    });
    expect(empty).toMatchObject({
      kind: 'internal',
      attributes: { 'tessere.block.type': 'Error', 'tessere.block.id': 'empty', 'tessere.condition': false },
    });
    expect(items).toMatchObject({
      kind: 'internal',
      attributes: {
        'tessere.block.type': 'Field',
        'tessere.block.id': 'Order.items',
        'code.line.number': 10,
        'tessere.field.count': 2,
      },
    });
    expect(product).toMatchObject({
      kind: 'internal',
      attributes: { 'tessere.block.id': 'Item.product', 'code.line.number': 14, 'tessere.field.count': 3 },
    });
    // The protocol's attributes stay on the request's span.
    expect(product?.attributes).not.toHaveProperty(['graphql.operation.type']);
    expect(product?.attributes).not.toHaveProperty(['tessere.field.failed']);
    // Each item's call runs in its field's span, of which the span of the
    // run it starts is the child.
    expect(runtime.called).toEqual([
      ['list-orders', orders?.spanId],
      ['get-items', items?.spanId],
      ['get-items', items?.spanId],
      ['get-product', product?.spanId],
      ['get-product', product?.spanId],
      ['get-product', product?.spanId],
    ]);
    // Each span ends at the time its last item ended: a field's may start
    // after the span of the field above it has ended.
    for (const span of telemetry.spans) {
      expect(span.endTime).toBeGreaterThanOrEqual(span.startTime);
    }
    expect(product?.endTime).toBeGreaterThanOrEqual(items?.endTime ?? Infinity);
    expect(items?.startTime).toBeGreaterThanOrEqual(orders?.endTime ?? Infinity);
    expect(request?.endTime).toBeGreaterThanOrEqual(product?.endTime ?? Infinity);
  });

  it('keeps apart the spans of two fields at two paths, and of two types at one path', async () => {
    const id = (): GraphqlResolver => valued('id', ({ parent }) => parent?.id);
    const search = valued('search', () => [
      { __typename: 'Order', id: 'o-1', status: 'PLACED', total: 1 },
      { __typename: 'Customer', id: 'c-1', name: 'Ada' },
      { __typename: 'Order', id: 'o-2', status: 'PLACED', total: 2 },
    ]);
    const listener = listenerOf(
      {},
      {
        queries: [orderQuery(), search],
        types: [new GraphqlType('Order', [id()]), new GraphqlType('Customer', [id()])],
      },
    );

    await listener.inject(contextOf(shop().resolve), {
      query: `{
        first: order(id: "o-17") { status }
        second: order(id: "o-17") { status }
        search(text: "a") { ... on Order { id } ... on Customer { id } }
      }`,
    });

    expect(tree(telemetry)).toEqual([
      ['GraphqlListener(api)', undefined, undefined],
      ['Query(order)', 'GraphqlListener(api)', undefined],
      ['Query(order)', 'GraphqlListener(api)', undefined],
      ['Query(search)', 'GraphqlListener(api)', undefined],
      ['Error(missing)', 'Query(order)', undefined],
      ['Error(missing)', 'Query(order)', undefined],
      ['Field(Order.id)', 'Query(search)', undefined],
      ['Field(Customer.id)', 'Query(search)', undefined],
    ]);
    expect(telemetry.spans.map(({ attributes }) => attributes['tessere.field.count'])).toEqual([
      undefined,
      1,
      1,
      1,
      undefined,
      undefined,
      2,
      1,
    ]);
    // The error of each field at its own path.
    const [first, second] = telemetry.named('Query(order)');
    expect(telemetry.named('Error(missing)').map(({ parentSpanId }) => parentSpanId)).toEqual([
      first?.spanId,
      second?.spanId,
    ]);
  });

  it("fails a field's span if any of its items failed, with how many", async () => {
    const listener = listenerOf(
      { schema: NESTED },
      { queries: [ordersQuery()], types: [new GraphqlType('Order', [customerField()])] },
    );

    const reply = await listener.inject(contextOf(nested().resolve), { query: '{ orders { id customer { name } } }' });

    expect(reply.data).toEqual({
      orders: [
        { id: 'o-1', customer: { name: 'Ada' } },
        { id: 'o-2', customer: null },
      ],
    });
    expect(tree(telemetry)).toEqual([
      ['GraphqlListener(api)', undefined, { type: 'INTERNAL_SERVER_ERROR' }],
      ['Query(orders)', 'GraphqlListener(api)', undefined],
      ['Field(Order.customer)', 'Query(orders)', { type: 'Error', message: 'No customer c-2' }],
    ]);
    expect(telemetry.named('Field(Order.customer)')[0]?.attributes).toMatchObject({
      'tessere.field.count': 2,
      'tessere.field.failed': 1,
    });
  });

  it('records an error on the span of the block where it occurred, and fails the spans it passes through', async () => {
    const rejected = new WorkflowParamsError('refused', []);
    const order = (options: Partial<GraphqlResolverOptions>): GraphqlResolver =>
      new GraphqlResolver('order', { value: expr(() => ({ id: 'o-1' })), ...options });
    const condition = new GraphqlErrorForm({ condition: failing('condition'), message: expr(() => 'x') });
    const cases: [string, GraphqlResolver, unknown, [string, string][]][] = [
      ["a resolver's value", order({ value: failing('value') }), { type: 'Error', message: 'value' }, []],
      [
        'a value that does not fit',
        order({ value: expr(() => 7) }),
        { type: 'Error', message: 'order: must be an object, of the type Order' },
        [],
      ],
      [
        "a call's parameters",
        order({ workflow: new WorkflowCall('get-order', failing('params')) }),
        { type: 'Error', message: 'params' },
        [],
      ],
      [
        'a run that fails',
        order({ workflow: new WorkflowCall('broken', undefined) }),
        { type: 'WORKFLOW_FAILED', message: 'The run failed' },
        [],
      ],
      [
        'parameters the run refuses',
        order({ workflow: new WorkflowCall('refused', undefined) }),
        { type: 'WORKFLOW_INVALID_PARAMS', message: rejected.message },
        [],
      ],
      [
        "a handler's store",
        order({ handlers: [new GraphqlHandler({ store: failing('store') })] }),
        { type: 'Error', message: 'store' },
        [['Handler', 'Query(order)']],
      ],
      [
        "an error's condition, in a handler",
        order({ handlers: [new GraphqlHandler({ id: 'check', errors: [condition] })] }),
        { type: 'Error', message: 'condition' },
        [
          ['Handler(check)', 'Query(order)'],
          ['Error', 'Handler(check)'],
        ],
      ],
    ];
    const runs: WorkflowResolver = (id) =>
      Promise.reject(
        id === 'refused' ? rejected : Object.assign(new Error('The run failed'), { code: 'WORKFLOW_FAILED' }),
      );
    for (const [what, resolver, failure, inside] of cases) {
      telemetry = new RecordingTelemetry();
      const reply = await listenerOf({ schema: NESTED }, { queries: [resolver] }).inject(contextOf(runs), {
        query: '{ order(id: "o-1") { id } }',
      });
      expect([what, reply.errors?.map(({ message }) => message)]).toEqual([what, ['Internal error']]);
      expect([what, tree(telemetry)]).toEqual([
        what,
        [
          ['GraphqlListener(api)', undefined, { type: 'INTERNAL_SERVER_ERROR' }],
          ['Query(order)', 'GraphqlListener(api)', failure],
          ...inside.map(([name, parent]) => [name, parent, failure]),
        ],
      ]);
      expect([what, telemetry.named('Query(order)')[0]?.attributes['tessere.field.failed']]).toEqual([what, 1]);
    }
  });

  it('has a span for each error tried, with the result of its condition, and none for those never tried', async () => {
    const order = new GraphqlResolver('order', {
      errors: [
        error('gone', ({ args }) => args?.id === 'o-0'),
        error('missing', ({ args }) => args?.id !== 'o-1'),
        error('never'),
      ],
      value: expr(() => ({ id: 'o-1' })),
    });
    // The items of a list share an error's span, whose condition held for
    // o-2's customer.
    const customer = new GraphqlResolver('customer', {
      errors: [error('no-customer', ({ parent }) => parent?.customerId === 'c-2'), error('always')],
      value: expr(() => ({ name: 'Ada' })),
    });
    const listener = listenerOf(
      { schema: NESTED },
      { queries: [order, ordersQuery()], types: [new GraphqlType('Order', [customer])] },
    );

    const reply = await listener.inject(contextOf(nested().resolve), {
      query: '{ order(id: "o-9") { id } orders { customer { name } } }',
    });

    expect(reply.errors?.map(({ message }) => message).sort()).toEqual([
      'Error always',
      'Error missing',
      'Error no-customer',
    ]);
    // An error of the script's that answers a field fails nothing.
    expect(tree(telemetry)).toEqual([
      ['GraphqlListener(api)', undefined, undefined],
      ['Query(order)', 'GraphqlListener(api)', undefined],
      ['Error(gone)', 'Query(order)', undefined],
      ['Query(orders)', 'GraphqlListener(api)', undefined],
      ['Error(missing)', 'Query(order)', undefined],
      ['Field(Order.customer)', 'Query(orders)', undefined],
      ['Error(no-customer)', 'Field(Order.customer)', undefined],
      ['Error(always)', 'Field(Order.customer)', undefined],
    ]);
    expect(telemetry.spans.map(({ attributes }) => attributes['tessere.condition'])).toEqual([
      undefined,
      undefined,
      false,
      undefined,
      true,
      undefined,
      true,
      // Without a condition, it has no tessere.condition.
      undefined,
    ]);
  });

  it("names the listener's handlers and errors that a resolver reaches through an alias with their @, where they are defined", async () => {
    const inside: (string | undefined)[] = [];
    const runtime = resolverOf(() => {
      inside.push(telemetry.current()?.spanId);
      return Promise.resolve({ ok: true });
    });
    const denied = error('denied', ({ workflow }) => workflow?.ok === false, { source: at(30) });
    const check = new GraphqlHandler({
      id: 'check',
      workflow: new WorkflowCall('check-token', undefined),
      errors: [denied],
      source: at(20),
    });
    const store = new GraphqlHandler({ store: expr(() => ({ seen: true })) });
    const order = new GraphqlResolver('order', {
      handlers: [check, store],
      errors: [denied, error('missing', () => false)],
      value: expr(() => ({ id: 'o-1' })),
    });
    const customer = new GraphqlResolver('customer', { handlers: [check], value: expr(() => ({ name: 'Ada' })) });
    const listener = listenerOf(
      { schema: NESTED },
      { queries: [order], types: [new GraphqlType('Order', [customer])], handlers: [check], errors: [denied] },
    );

    await listener.inject(contextOf(runtime.resolve), { query: '{ order(id: "o-1") { customer { name } } }' });

    // One name and one line for each alias, in each field that reaches it.
    expect(tree(telemetry)).toEqual([
      ['GraphqlListener(api)', undefined, undefined],
      ['Query(order)', 'GraphqlListener(api)', undefined],
      ['Handler(@check)', 'Query(order)', undefined],
      ['Error(@denied)', 'Handler(@check)', undefined],
      ['Handler', 'Query(order)', undefined],
      ['Error(@denied)', 'Query(order)', undefined],
      ['Error(missing)', 'Query(order)', undefined],
      ['Field(Order.customer)', 'Query(order)', undefined],
      ['Handler(@check)', 'Field(Order.customer)', undefined],
      ['Error(@denied)', 'Handler(@check)', undefined],
    ]);
    const handlers = telemetry.named('Handler(@check)');
    expect(handlers.map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ 'tessere.block.type': 'Handler', 'tessere.block.id': 'check', 'code.line.number': 21 }),
      expect.objectContaining({ 'tessere.block.type': 'Handler', 'tessere.block.id': 'check', 'code.line.number': 21 }),
    ]);
    expect(telemetry.named('Error(@denied)')[0]?.attributes).toMatchObject({
      'tessere.block.type': 'Error',
      'tessere.block.id': 'denied',
      'code.line.number': 31,
      'tessere.condition': false,
    });
    // The handler's call runs in the handler's span.
    expect(inside).toEqual(handlers.map(({ spanId }) => spanId));
  });

  it("has a span for an error of the listener's that replaces its own where the listener builds it, named without @", async () => {
    const internal = new GraphqlErrorForm({
      id: 'internal',
      condition: expr((values) => (values as Values).args?.id !== 'o-3'),
      source: at(40),
    });
    const notImplemented = new GraphqlErrorForm({ id: 'not-implemented', source: at(50) });
    const order = new GraphqlResolver('order', {
      // Its store fails for o-2.
      handlers: [new GraphqlHandler({ store: expr((values) => ((values as Values).args?.id === 'o-2' ? 7 : {})) })],
      value: failing('value'),
    });
    const orders = valued('orders', () => [
      { id: 'o-1', status: 7 },
      { id: 'o-2', status: 8 },
    ]);
    const listener = listenerOf({ schema: NESTED }, { queries: [order, orders], errors: [internal, notImplemented] });

    const reply = await listener.inject(contextOf(shop().resolve), {
      query: `{
        one: order(id: "o-1") { id }
        two: order(id: "o-2") { id }
        three: order(id: "o-3") { id }
        health
        orders { status }
      }`,
    });

    expect(reply.errors?.map(({ message, path }) => [path?.join('.'), message]).sort()).toEqual([
      ['health', 'Not implemented'],
      ['one', 'Internal error'],
      ['orders.0.status', 'Internal error'],
      ['orders.1.status', 'Internal error'],
      ['three', 'Internal error'],
      ['two', 'Internal error'],
    ]);
    // Each span inside another, with how it failed and the result of its condition.
    const inside = (parent: RecordedSpan | undefined): [string, unknown, unknown][] =>
      parent === undefined
        ? []
        : telemetry
            .childrenOf(parent)
            .map(({ name, failure, attributes }) => [name, failure, attributes['tessere.condition']]);
    const [request] = telemetry.named('GraphqlListener(api)');
    const [one, two, three] = telemetry.named('Query(order)');
    const [listed] = telemetry.named('Query(orders)');
    const value = { type: 'Error', message: 'value' };
    const store = { type: 'Error', message: 'The store of a handler must give an object' };
    // Where the field failed: in its span, or its handler's. Its condition
    // doesn't hold for o-3, whose field the listener's own error answers.
    expect(inside(one)).toEqual([
      ['Handler', undefined, undefined],
      ['Error(internal)', undefined, true],
    ]);
    expect(inside(two)).toEqual([['Handler', store, undefined]]);
    const [twoHandler] = telemetry.spans.filter(({ parentSpanId }) => parentSpanId === two?.spanId);
    expect(inside(twoHandler)).toEqual([['Error(internal)', undefined, true]]);
    expect(inside(three)).toEqual([
      ['Handler', undefined, undefined],
      ['Error(internal)', undefined, false],
    ]);
    // For a field without a resolver, which has no span, the span of the
    // nearest field above it holds it, or the request's for a root field:
    // Query.health, which none resolves, in the request's, and Order.status,
    // whose value doesn't fit, in Query(orders)'s, one span for both orders.
    expect(inside(request)).toEqual([
      ['Query(order)', value, undefined],
      ['Query(order)', store, undefined],
      ['Query(order)', value, undefined],
      ['Error(not-implemented)', undefined, undefined],
      ['Query(orders)', undefined, undefined],
    ]);
    expect(inside(listed)).toEqual([['Error(internal)', undefined, true]]);
    expect(telemetry.named('Error(internal)')[0]?.attributes).toMatchObject({
      'tessere.block.type': 'Error',
      'tessere.block.id': 'internal',
      'code.line.number': 41,
    });
    expect(telemetry.named('Error(not-implemented)')[0]?.attributes).toMatchObject({ 'code.line.number': 51 });

    // A resolver that reuses it, through an alias, names it with its @.
    telemetry = new RecordingTelemetry();
    const reusing = new GraphqlResolver('order', { errors: [notImplemented] });
    await listenerOf({ schema: NESTED }, { queries: [reusing], errors: [notImplemented] }).inject(
      contextOf(shop().resolve),
      { query: '{ order(id: "o-1") { id } health }' },
    );
    expect(tree(telemetry)).toEqual([
      ['GraphqlListener(api)', undefined, undefined],
      ['Query(order)', 'GraphqlListener(api)', undefined],
      ['Error(@not-implemented)', 'Query(order)', undefined],
      ['Error(not-implemented)', 'GraphqlListener(api)', undefined],
    ]);
  });

  it('fails the span of a replacement that fails', async () => {
    const internal = new GraphqlErrorForm({ id: 'internal', message: failing('Nor this') });
    const order = new GraphqlResolver('order', { value: failing('value') });

    await listenerOf({ schema: NESTED }, { queries: [order], errors: [internal] }).inject(contextOf(shop().resolve), {
      query: '{ order(id: "o-1") { id } }',
    });

    expect(tree(telemetry)).toEqual([
      ['GraphqlListener(api)', undefined, { type: 'INTERNAL_SERVER_ERROR' }],
      ['Query(order)', 'GraphqlListener(api)', { type: 'Error', message: 'value' }],
      ['Error(internal)', 'Query(order)', { type: 'Error', message: 'Nor this' }],
    ]);
  });

  it("emits the listener's own events in the request's span, and what the fields do in theirs", async () => {
    const runtime = nested();
    // The span each event is emitted in, which its record carries.
    const emittedIn: [string, string | undefined][] = [];
    const emit = events.emit.bind(events);
    events.emit = (name, data) => {
      emittedIn.push([name, telemetry.current()?.spanId]);
      emit(name, data);
    };
    const listener = listenerOf(
      { schema: NESTED },
      { queries: [ordersQuery()], types: [new GraphqlType('Order', [customerField()])] },
    );

    await listener.inject(contextOf(runtime.resolve), { query: 'query Orders { orders { customer { name } } }' });

    const [request] = telemetry.named('GraphqlListener(api)');
    const [customer] = telemetry.named('Field(Order.customer)');
    expect(emittedIn).toEqual([
      ['request.received', request?.spanId],
      ['field.failed', request?.spanId],
      ['request.completed', request?.spanId],
    ]);
    expect(runtime.called.filter(([id]) => id === 'get-customer')).toEqual([
      ['get-customer', customer?.spanId],
      ['get-customer', customer?.spanId],
    ]);
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });

  // Query.order at line 3, its call at 4 and its error at 6.
  const order = (options: Partial<GraphqlResolverOptions> = {}): GraphqlResolver =>
    new GraphqlResolver('order', {
      workflow: new WorkflowCall(
        'get-order',
        expr((values) => ({ orderId: (values as Values).args?.id })),
        at(4),
      ),
      errors: [
        new GraphqlErrorForm({
          id: 'missing',
          condition: expr((values) => (values as Values).workflow?.order === null),
          message: expr((values) => `No order ${String((values as Values).args?.id)}`),
          code: 'NOT_FOUND',
          source: at(6),
        }),
      ],
      value: expr((values) => (values as Values).workflow?.order),
      source: at(3),
      ...options,
    });
  // Order.customer at line 10, its call at 11.
  const customer = (): GraphqlResolver =>
    new GraphqlResolver('customer', {
      workflow: new WorkflowCall(
        'get-customer',
        expr((values) => ({ customerId: (values as Values).parent?.customerId })),
        at(11),
      ),
      value: expr((values) => (values as Values).workflow?.customer),
      source: at(10),
    });

  function debugged(recording: RecordingDebugger, given: Given): GraphqlListener {
    const listener = new GraphqlListener('api', { port: 0, host: '127.0.0.1', schema: SCHEMA }, logger(), events, {
      debug: recording.handle('GraphqlListener', 'api'),
    });
    listener.setErrors(given.errors);
    listener.setQueries(given.queries);
    listener.setMutations(given.mutations);
    listener.setResolvers(given.types);
    return listener;
  }

  it('runs each field a resolver resolves in a frame at the resolver, with points at the field, its call and its value', async () => {
    const recording = new RecordingDebugger();
    const listener = debugged(recording, { queries: [order()], types: [new GraphqlType('Order', [customer()])] });
    const reply = await listener.inject(contextOf(shop().resolve), { query: ORDER_QUERY, variables: { id: 'o-17' } });
    expect(reply.data).toEqual({ order: { id: 'o-17', status: 'PLACED', customer: { name: 'Ada' } } });

    // A field without a resolver, such as Order.id, runs nothing of the script, and has no frame.
    expect(recording.frames).toMatchObject([
      { name: 'Query(order)', source: at(3), parent: undefined, threadName: 'Order order' },
      { name: 'Field(Order.customer)', source: at(10), parent: undefined, threadName: 'Order order.customer' },
    ]);
    expect(recording.trace()).toEqual([
      'event Query(order)',
      'call Query(order)',
      'reply Query(order)',
      'event Field(Order.customer)',
      'call Field(Order.customer)',
      'reply Field(Order.customer)',
    ]);
    const [event, call, answered, nested] = recording.points;
    expect(event).toMatchObject({
      source: at(3),
      values: { request: { operation: 'query', operationName: 'Order' }, args: { id: 'o-17' }, parent: null },
    });
    expect(call).toMatchObject({ source: at(4), values: { args: { id: 'o-17' }, params: { orderId: 'o-17' } } });
    expect(call?.values).not.toHaveProperty('config');
    expect(answered).toMatchObject({
      source: at(3),
      values: { workflow: { order: ORDER }, response: { value: ORDER } },
    });
    expect(nested?.values).toMatchObject({ parent: ORDER });
  });

  it("gives the reply at the error that answers a field, and reports a failure of the script's where it is written", async () => {
    const recording = new RecordingDebugger();
    await debugged(recording, { queries: [order()] }).inject(contextOf(shop().resolve), {
      query: '{ order(id: "o-1") { id } }',
    });
    expect(recording.named('reply')).toMatchObject([
      {
        source: at(6),
        values: { response: { error: { message: 'No order o-1', extensions: { code: 'NOT_FOUND' } } } },
      },
    ]);

    const rejected = new WorkflowParamsError('get-order', []);
    const cases: [string, Given, string, number][] = [
      [
        'mapping',
        { queries: [order({ workflow: new WorkflowCall('get-order', failing('No id'), at(4)) })] },
        'order',
        4,
      ],
      ['parameters', { queries: [order()] }, 'order', 4],
      [
        'store',
        { queries: [order({ handlers: [new GraphqlHandler({ store: failing('No store'), source: at(8) })] })] },
        'order',
        8,
      ],
      [
        'error',
        { queries: [order({ errors: [new GraphqlErrorForm({ message: failing('No message'), source: at(6) })] })] },
        'order',
        6,
      ],
      ['value', { queries: [order({ value: failing('No value') })] }, 'order', 3],
      ['data', { queries: [new GraphqlResolver('health', { value: expr(() => 7), source: at(3) })] }, 'health', 3],
    ];
    for (const [reason, given, field, line] of cases) {
      const failures = new RecordingDebugger();
      const answer = reason === 'parameters' ? () => Promise.reject(rejected) : shop().resolve;
      const query = field === 'health' ? '{ health }' : '{ order(id: "o-17") { id } }';
      await debugged(failures, given).inject(contextOf(resolverOf((id, params) => answer(id, params)).resolve), {
        query,
      });
      const [failure] = failures.named('failure');
      expect([reason, failure?.source]).toEqual([reason, at(line)]);
      // The listener's own error answers the field, at the resolver.
      expect([reason, failures.trace().at(-1), failures.named('reply')[0]?.source]).toEqual([
        reason,
        `reply ${field === 'health' ? 'Query(health)' : 'Query(order)'}`,
        at(3),
      ]);
      if (reason === 'parameters') {
        expect(failure).toMatchObject({ error: rejected, values: { params: { orderId: 'o-17' } } });
      }
      if (reason === 'data') {
        expect(failure?.values).toMatchObject({ value: 7 });
      }
    }

    // An error of the listener's that replaces its own, and fails, is a failure too, where it is written.
    const replaced = new RecordingDebugger();
    await debugged(replaced, {
      queries: [order({ value: failing('No value') })],
      errors: [new GraphqlErrorForm({ id: 'internal', message: failing('Nor this'), source: at(20) })],
    }).inject(contextOf(shop().resolve), { query: '{ order(id: "o-17") { id } }' });
    expect(replaced.named('failure').map(({ source }) => source)).toEqual([at(3), at(20)]);
  });

  it('gives each field a thread of its own, so that one that is paused holds no other', async () => {
    const recording = new RecordingDebugger();
    recording.pauseAt(({ name, values }) => name === 'event' && (values.args as { id?: string }).id === 'o-17');
    const listener = debugged(recording, { queries: [order()] });
    const replying = listener.inject(contextOf(shop().resolve), {
      query: '{ first: order(id: "o-17") { id } second: order(id: "o-1") { id } }',
    });
    await recording.nextPause();
    for (let waited = 0; recording.named('reply').length === 0 && waited < 100; waited += 1) {
      await new Promise((resolve_) => setTimeout(resolve_, 5));
    }
    expect(recording.named('reply')).toMatchObject([{ frame: { threadName: 'query second' } }]);
    recording.resume();
    await replying;
    const [first, second] = recording.frames;
    expect([first?.threadName, second?.threadName]).toEqual(['query first', 'query second']);
    expect(first?.threadId).not.toBe(second?.threadId);
  });

  it('reports nothing for a request that runs no resolver, or while debugging is off', async () => {
    const recording = new RecordingDebugger();
    await debugged(recording, { queries: [order()] }).inject(contextOf(shop().resolve), { query: '{ order(' });
    expect(recording.frames).toEqual([]);

    const off = new RecordingDebugger(false);
    await debugged(off, { queries: [order()] }).inject(contextOf(shop().resolve), {
      query: ORDER_QUERY,
      variables: { id: 'o-17' },
    });
    expect(off.points).toEqual([]);
  });
});

// A resolver that says what it reads, as the builder's do, for a Telemetry value
// whose masks depend on it.
const reading = (reads: readonly string[], fn: (values: Record<string, unknown>) => unknown): IResolver => ({
  ...expr(fn),
  reads,
  readsComplete: true,
});

describe('detail in traces (OBS-012 to OBS-014)', () => {
  // What a request carries that its span may capture: a header the operator
  // names, and one that holds credentials.
  const HEADERS = { 'x-request-id': 'r-1', authorization: 'Bearer s3cret' };

  function postTo(url: string, body: unknown, target = '/graphql'): Promise<Response> {
    return fetch(`${url}${target}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: CLIENT_ACCEPT, ...HEADERS },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  it("captures what a request that the script's error refuses received and answered, under 'failed', and refuses its spans, which it doesn't fail", async () => {
    telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      headers: ['X-Request-Id', 'authorization', 'content-type'],
    });
    const url = await startedOf(listenerOf(), contextOf(shop().resolve));

    const response = await postTo(url, { query: ORDER_QUERY, variables: { id: 'o-9' } }, '/graphql?token=abc&page=2');
    expect(response.status).toBe(294);

    const [request] = telemetry.named('GraphqlListener(api)');
    expect(request?.failure).toBeUndefined();
    expect(request?.refused).toBe(true);
    expect(telemetry.named('Query(order)')[0]?.refused).toBe(true);
    expect(telemetry.named('Query(order)')[0]?.failure).toBeUndefined();
    expect(request?.attributes).toMatchObject({
      'url.query': 'token=REDACTED&page=2',
      'http.request.header.x-request-id': ['r-1'],
      'http.request.header.content-type': ['application/json'],
      'graphql.document': ORDER_QUERY,
      'tessere.graphql.variables': '{"id":"o-9"}',
      'http.response.header.content-type': ['application/graphql-response+json; charset=utf-8'],
      'http.response.body.content': expect.stringContaining('No order o-9') as unknown,
    });
    // The document and its variables, not the body again.
    expect(request?.attributes).not.toHaveProperty(['http.request.body.content']);
    // Credentials never, even when the operator names them (OBS-012).
    expect(JSON.stringify(request?.attributes)).not.toMatch(/s3cret|authorization/);
    // The field's span captures nothing of its own.
    expect(telemetry.named('Query(order)')[0]?.captured).toEqual([]);
  });

  it("refuses the span of a handler whose error answers the field, and a request whose variables don't fit, but not one that fails", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    const check = new GraphqlHandler({
      id: 'check',
      errors: [new GraphqlErrorForm({ message: expr(() => 'No token'), code: 'UNAUTHENTICATED' })],
    });
    const guarded = new GraphqlResolver('order', { handlers: [check], value: expr(() => ORDER) });
    await listenerOf({}, { queries: [guarded] }).inject(contextOf(shop().resolve), {
      query: '{ order(id: 1) { id } }',
    });
    await listenerOf().inject(contextOf(shop().resolve), { query: ORDER_QUERY, variables: { id: 3.5 } });
    await listenerOf({}, { queries: [new GraphqlResolver('order', { value: failing('x') })] }).inject(
      contextOf(shop().resolve),
      { query: '{ order(id: 1) { id } }' },
    );

    const [denied, variables, failed] = telemetry.named('GraphqlListener(api)');
    expect(telemetry.named('Handler(check)')[0]?.refused).toBe(true);
    expect(denied?.refused).toBe(true);
    expect(variables?.refused).toBe(true);
    expect(variables?.attributes['http.response.status_code']).toBe(422);
    expect(variables?.attributes['tessere.graphql.variables']).toBe('{"id":3.5}');
    // A field that failed fails its span, which captures as a failure.
    expect(failed?.refused).toBe(false);
    expect(failed?.failure).toBeDefined();
    expect(failed?.attributes['graphql.document']).toBe('{ order(id: 1) { id } }');
  });

  it("captures nothing of a request answered without errors under 'failed', and builds nothing for it", async () => {
    telemetry = new RecordingTelemetry(true, { capture: 'all' });
    const url = await startedOf(listenerOf(), contextOf(shop().resolve));
    expect((await postTo(url, { query: ORDER_QUERY, variables: { id: 'o-17' } })).status).toBe(200);

    expect(telemetry.spans[0]?.refused).toBe(false);
    // The request's, and what the condition of the error it tried read.
    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
  });

  it("captures a request answered without errors under 'always', with the response as it was sent", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'], when: 'always' });
    const url = await startedOf(listenerOf(), contextOf(shop().resolve));
    await postTo(url, { query: ORDER_QUERY, variables: { id: 'o-17' } });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'graphql.document': ORDER_QUERY,
      'http.response.body.content': '{"data":{"order":{"id":"o-17","status":"PLACED","customer":{"name":"Ada"}}}}',
    });
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['url.query']);
  });

  it("captures a request that no operation of the schema takes only under 'always', since anyone can send one", async () => {
    for (const when of ['failed', 'always'] as const) {
      telemetry = new RecordingTelemetry(true, { capture: ['requests'], when });
      const url = await startedOf(listenerOf(), contextOf(shop().resolve));
      expect((await fetch(`${url}/other?key=k`)).status).toBe(404);
      expect((await postTo(url, { query: '{ nothing }' })).status).toBe(422);
      expect((await postTo(url, '{')).status).toBe(400);

      const [other, invalid, malformed] = telemetry.spans;
      expect([other, invalid, malformed].map((span) => span?.refused)).toEqual([false, false, false]);
      if (when === 'failed') {
        expect(telemetry.capturesBuilt).toBe(0);
      } else {
        expect(other?.attributes).toMatchObject({
          'url.query': 'key=REDACTED',
          'http.response.body.content': '{"errors":[{"message":"Not found"}]}',
        });
        expect(invalid?.attributes).toMatchObject({ 'graphql.document': '{ nothing }' });
        // A body that isn't JSON, by its type and size.
        expect(malformed?.attributes).toMatchObject({
          'http.request.body.content': '‹binary application/json, 1 byte›',
        });
      }
    }
  });

  it("keeps nothing, and makes no closure, while it doesn't capture requests, or telemetry is off", async () => {
    for (const recording of [
      new RecordingTelemetry(true, { capture: ['params', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      telemetry = recording;
      const url = await startedOf(listenerOf(), contextOf(shop().resolve));
      await postTo(url, { query: ORDER_QUERY, variables: { id: 'o-9' } });
      expect(recording.captureCalls).toBe(0);
    }
  });

  it("puts the values of the listener's Telemetry on its span, from the request as it came in and the session, and of a resolver's on its field's span, once", async () => {
    let evaluated = 0;
    const orders = new GraphqlResolver('orders', {
      value: expr(() => [ORDER, { ...ORDER, id: 'o-18', customerId: 'c-2' }]),
      traced: { first: reading(['args.first'], (values) => (values as Values).args?.first) },
    });
    const customer = new GraphqlResolver('customer', {
      value: expr(() => ({ id: 'c-1', name: 'Ada' })),
      traced: {
        customer: reading(['parent.customerId'], (values) => {
          evaluated += 1;
          return (values as Values).parent?.customerId;
        }),
        keys: reading(['args', 'config', 'parent', 'session', 'vars'], (values) =>
          Object.keys(values).sort().join(','),
        ),
        vars: reading(['vars'], (values) => values.vars === undefined),
      },
    });
    const url = await startedOf(
      listenerOf(
        {},
        {
          queries: [orders],
          types: [new GraphqlType('Order', [customer])],
          session: expr(() => ({ requestId: 'r-1' })),
          traced: {
            requestId: reading(['session.requestId'], (values) => (values.session as Session).requestId),
            client: reading(
              ['request.headers.x-client'],
              (values) => (values.request as { headers: Record<string, string> }).headers['x-client'],
            ),
            operation: reading(
              ['request.operation'],
              (values) => (values.request as { operation?: string }).operation ?? 'none',
            ),
          },
        },
      ),
      contextOf(shop().resolve),
    );
    await post(url, { query: '{ orders(first: 2) { customer { name } } }' }, { 'x-client': 'shop' });
    await fetch(`${url}/other`);

    const [request, other] = telemetry.named('GraphqlListener(api)');
    expect(request?.attributes).toMatchObject({
      'tessere.telemetry.requestId': 'r-1',
      'tessere.telemetry.client': 'shop',
      // The request as it came in, before its operation was known.
      'tessere.telemetry.operation': 'none',
    });
    // The session's values are the provider's to add (OBS-017).
    expect(request?.attributes).not.toHaveProperty(['tessere.session.requestId']);
    expect(telemetry.named('Query(orders)')[0]?.attributes).toMatchObject({ 'tessere.telemetry.first': 2 });
    expect(telemetry.named('Field(Order.customer)')[0]?.attributes).toMatchObject({
      'tessere.telemetry.customer': 'c-1',
      // What its errors and its value read, without what vars holds.
      'tessere.telemetry.keys': 'agent,args,config,parent,request,session,vars,workflow',
      'tessere.telemetry.vars': true,
    });
    // Once for the field's span, which its two values share.
    expect(evaluated).toBe(1);
    // A request off the listener's path has the listener's values too.
    expect(other?.attributes['tessere.telemetry.requestId']).toBe('r-1');
    expect(events.names()).not.toContain('telemetry.failed');
  });

  describe("masks what a field's Telemetry reads of its parent that the Result of the call that gave it marks sensitive (OBS-013)", () => {
    // get-order's result, the order, whose total is sensitive.
    const ORDER_RESULT: Schema = {
      type: 'object',
      properties: [
        { name: 'id', schema: { type: 'string' } },
        { name: 'total', schema: { type: 'number', sensitive: true } },
        { name: 'customerId', schema: { type: 'string' } },
      ],
    };
    const target = (result: Schema | undefined, holdsSensitive?: boolean): IWorkflow => ({
      getId: () => 'get-order',
      getDescription: () => undefined,
      getSignature: () => ({ id: 'get-order', result, holdsSensitive }),
      run: () => Promise.resolve({}),
    });
    // The parent's values that Order.customer's Telemetry reads.
    const parent = (field: string) => reading([`parent.${field}`], (values) => (values as Values).parent?.[field]);

    async function traced(order: GraphqlResolver, query = '{ order(id: 1) { customer { name } } }') {
      const customer = new GraphqlResolver('customer', {
        value: expr(() => ({ id: 'c-1', name: 'Ada' })),
        traced: { id: parent('id'), total: parent('total'), all: reading(['parent'], () => 'the order') },
      });
      const url = await startedOf(
        listenerOf({}, { queries: [order], types: [new GraphqlType('Order', [customer])] }),
        contextOf(resolverOf(() => Promise.resolve(ORDER)).resolve),
      );
      await post(url, { query });
      return telemetry.named('Field(Order.customer)')[0]?.attributes ?? {};
    }

    it("by the Result, where the parent's resolver gives its call's result", async () => {
      const order = new GraphqlResolver('order', {
        workflow: new WorkflowCall('get-order', undefined, undefined, target(ORDER_RESULT)),
      });
      expect(await traced(order)).toMatchObject({
        'tessere.telemetry.id': 'o-17',
        'tessere.telemetry.total': SENSITIVE_MASK,
        'tessere.telemetry.all': SENSITIVE_MASK,
      });
    });

    it('by an item of the Result, for a list', async () => {
      const orders = new GraphqlResolver('orders', {
        workflow: new WorkflowCall('get-order', undefined, undefined, target({ type: 'array', items: ORDER_RESULT })),
      });
      // The stand-in gives one order, as a list.
      const url = await startedOf(
        listenerOf(
          {},
          {
            queries: [orders],
            types: [
              new GraphqlType('Order', [
                new GraphqlResolver('customer', {
                  value: expr(() => ({ id: 'c-1', name: 'Ada' })),
                  traced: { id: parent('id'), total: parent('total') },
                }),
              ]),
            ],
          },
        ),
        contextOf(resolverOf(() => Promise.resolve([ORDER])).resolve),
      );
      await post(url, { query: '{ orders { customer { name } } }' });
      expect(telemetry.named('Field(Order.customer)')[0]?.attributes).toMatchObject({
        'tessere.telemetry.id': 'o-17',
        'tessere.telemetry.total': SENSITIVE_MASK,
      });
    });

    it("whole, where the parent's resolver gives a value of its own, which may copy what its call holds", async () => {
      const order = new GraphqlResolver('order', {
        workflow: new WorkflowCall('get-order', undefined, undefined, target(ORDER_RESULT)),
        value: expr((values) => (values as Values).workflow),
      });
      expect(await traced(order)).toMatchObject({
        'tessere.telemetry.id': SENSITIVE_MASK,
        'tessere.telemetry.total': SENSITIVE_MASK,
      });
    });

    it('nothing where what was called holds nothing sensitive', async () => {
      const order = new GraphqlResolver('order', {
        workflow: new WorkflowCall('get-order', undefined, undefined, target(undefined, false)),
        value: expr((values) => (values as Values).workflow),
      });
      expect(await traced(order)).toMatchObject({ 'tessere.telemetry.id': 'o-17', 'tessere.telemetry.total': 12.5 });
    });
  });

  it('records a header that holds credentials, or all of them, that a Telemetry value reads as REDACTED', async () => {
    const header = (name: string) => (values: Record<string, unknown>) =>
      (values.request as { headers: Record<string, string> }).headers[name];
    const order = new GraphqlResolver('order', {
      value: expr(() => ORDER),
      traced: { auth: reading(['request.headers.authorization'], header('authorization')) },
    });
    const url = await startedOf(
      listenerOf(
        {},
        {
          queries: [order],
          traced: {
            auth: reading(['request.headers.Authorization'], header('authorization')),
            all: reading(['request.headers'], (values) => (values.request as { headers: unknown }).headers),
            client: reading(['request.headers.x-client'], header('x-client')),
          },
        },
      ),
      contextOf(shop().resolve),
    );
    await post(url, { query: '{ order(id: 1) { id } }' }, { authorization: 'Bearer s3cret', 'x-client': 'shop' });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.telemetry.auth': 'REDACTED',
      'tessere.telemetry.all': 'REDACTED',
      'tessere.telemetry.client': 'shop',
    });
    expect(telemetry.named('Query(order)')[0]?.attributes['tessere.telemetry.auth']).toBe('REDACTED');
    expect(JSON.stringify(telemetry.spans)).not.toContain('s3cret');
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name, counting each', async () => {
    const order = new GraphqlResolver('order', { value: expr(() => ORDER), traced: { order: failing('no such') } });
    const listener = listenerOf({}, { queries: [order], traced: { client: failing('no such') } });
    for (let count = 0; count < 2; count += 1) {
      await listener.inject(contextOf(shop().resolve), { query: '{ order(id: 1) { id } }' });
    }

    expect(events.data('telemetry.failed').map((data) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Query(order)', name: 'order', error: { message: 'no such' } },
      { block: 'GraphqlListener(api)', name: 'client', error: { message: 'no such' } },
    ]);
    expect(telemetry.values('tessere.telemetry.failures').map(({ attributes }) => attributes)).toEqual([
      { 'tessere.block.type': 'Query', 'tessere.block.id': 'order', 'tessere.telemetry_name': 'order' },
      { 'tessere.block.type': 'GraphqlListener', 'tessere.block.id': 'api', 'tessere.telemetry_name': 'client' },
      { 'tessere.block.type': 'Query', 'tessere.block.id': 'order', 'tessere.telemetry_name': 'order' },
      { 'tessere.block.type': 'GraphqlListener', 'tessere.block.id': 'api', 'tessere.telemetry_name': 'client' },
    ]);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  describe("what an error's condition read (OBS-014)", () => {
    // The order, whose total has more decimals than a span's times, so that
    // neither they nor its IDs hold it by chance.
    const PRICED = { ...ORDER, total: 12.345678 };
    // get-order's result, the order, whose total is sensitive.
    const target: IWorkflow = {
      getId: () => 'get-order',
      getDescription: () => undefined,
      getSignature: () => ({
        id: 'get-order',
        result: {
          type: 'object',
          properties: [
            { name: 'id', schema: { type: 'string' } },
            { name: 'total', schema: { type: 'number', sensitive: true } },
          ],
        },
      }),
      run: () => Promise.resolve({}),
    };
    // Query.order, which calls get-order and answers with the error `found`
    // when its condition, which reads `reads`, gives true.
    const answering = (condition: IResolver) =>
      new GraphqlResolver('order', {
        workflow: new WorkflowCall('get-order', undefined, undefined, target),
        errors: [new GraphqlErrorForm({ id: 'found', condition, message: expr(() => 'Found'), code: 'FOUND' })],
        value: expr(() => PRICED),
      });
    const order = () => contextOf(resolverOf(() => Promise.resolve(PRICED)).resolve);
    const READS = [
      'workflow.total',
      'workflow.id',
      'args.id',
      'vars.token',
      'request.headers.authorization',
      'request.headers.x-client',
    ];

    it("captures it on the error's span, masked by the call's Result, vars and the headers of OBS-012, under 'always'", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const url = await startedOf(
        listenerOf(
          {},
          { queries: [answering(reading(READS, (values) => (values as Values).workflow?.id === 'o-17'))] },
        ),
        order(),
      );
      await post(url, { query: '{ order(id: 1) { id } }' }, { authorization: 'Bearer s3cret', 'x-client': 'shop' });

      const [found] = telemetry.named('Error(found)');
      expect(JSON.parse(String(found?.attributes['tessere.condition.reads']))).toEqual({
        'workflow.total': SENSITIVE_MASK,
        'workflow.id': 'o-17',
        'args.id': '1',
        'vars.token': 'REDACTED',
        'request.headers.authorization': 'REDACTED',
        'request.headers.x-client': 'shop',
      });
      expect(found?.captured.map(({ kind }) => kind)).toEqual(['conditions']);
      expect(JSON.stringify(telemetry.spans)).not.toContain('s3cret');
      expect(JSON.stringify(telemetry.spans)).not.toContain('12.345678');
    });

    it('records REDACTED, whole, for a condition whose reads are incomplete', async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const incomplete: IResolver = { ...reading(['args.id'], () => true), readsComplete: false };
      await listenerOf({}, { queries: [answering(incomplete)] }).inject(order(), { query: '{ order(id: 1) { id } }' });

      expect(telemetry.named('Error(found)')[0]?.attributes['tessere.condition.reads']).toBe('REDACTED');
    });

    it("captures it once for the span that a field's items share, the first item's", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const customer = new GraphqlResolver('customer', {
        errors: [
          new GraphqlErrorForm({
            id: 'none',
            condition: reading(['parent.id'], () => false),
            message: expr(() => 'None'),
          }),
        ],
        value: expr(() => ({ id: 'c-1', name: 'Ada' })),
      });
      const orders = valued('orders', () => [ORDER, { ...ORDER, id: 'o-18' }]);
      await listenerOf({}, { queries: [orders], types: [new GraphqlType('Order', [customer])] }).inject(
        contextOf(shop().resolve),
        { query: '{ orders { customer { name } } }' },
      );

      const spans = telemetry.named('Error(none)');
      expect(spans).toHaveLength(1);
      expect(spans[0]?.attributes['tessere.condition.reads']).toBe('{"parent.id":"o-17"}');
      expect(telemetry.captureCalls).toBe(1);
    });

    it("masks what an error of the listener's reads by what any call may give back", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const broken = new GraphqlResolver('order', {
        workflow: new WorkflowCall('get-order', undefined, undefined, target),
        value: failing('x'),
      });
      const internal = new GraphqlErrorForm({
        id: 'internal',
        condition: reading(['workflow.total', 'workflow.id'], () => true),
        code: 'BROKEN',
      });
      await listenerOf({}, { queries: [broken], errors: [internal] }).inject(order(), {
        query: '{ order(id: 1) { id } }',
      });

      expect(telemetry.named('Error(internal)')[0]?.attributes['tessere.condition.reads']).toBe(
        `{"workflow.total":"${SENSITIVE_MASK}","workflow.id":"o-17"}`,
      );
    });

    it("captures it under 'failed' only on an error's span that answered the field, refused, or failed, such as one whose condition fails", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await listenerOf({}, { queries: [answering(reading(['args.id'], () => false))] }).inject(order(), {
        query: '{ order(id: 1) { id } }',
      });
      expect(telemetry.captureCalls).toBe(1);
      expect(telemetry.capturesBuilt).toBe(0);

      // An error that answers the field is the client's: its span is
      // refused, as the field's is, and captures.
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await listenerOf({}, { queries: [answering(reading(['args.id'], () => true))] }).inject(order(), {
        query: '{ order(id: 1) { id } }',
      });
      const [answered] = telemetry.named('Error(found)');
      expect(answered?.refused).toBe(true);
      expect(answered?.failure).toBeUndefined();
      expect(answered?.attributes['tessere.condition.reads']).toBe('{"args.id":"1"}');

      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      const broken: IResolver = {
        ...reading(['args.id'], () => true),
        resolve: () => Promise.reject(new Error('broken')),
      };
      await listenerOf({}, { queries: [answering(broken)] }).inject(order(), { query: '{ order(id: 1) { id } }' });
      const [found] = telemetry.named('Error(found)');
      expect(found?.failure).toBeDefined();
      expect(found?.attributes['tessere.condition.reads']).toBe('{"args.id":"1"}');
    });

    it("keeps nothing while it doesn't capture conditions, or telemetry is off", async () => {
      for (const recording of [
        new RecordingTelemetry(true, { capture: ['params', 'calls'], when: 'always' }),
        new RecordingTelemetry(false, { capture: 'all', when: 'always' }),
      ]) {
        telemetry = recording;
        await listenerOf({}, { queries: [answering(reading(['args.id'], () => true))] }).inject(order(), {
          query: '{ order(id: 1) { id } }',
        });
        expect(recording.captureCalls).toBe(0);
      }
    });
  });

  it('evaluates no Telemetry while telemetry is off (OBS-006)', async () => {
    telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const counting = expr(() => {
      evaluated += 1;
      return 1;
    });
    const order = new GraphqlResolver('order', { value: expr(() => ORDER), traced: { order: counting } });
    await listenerOf({}, { queries: [order], traced: { client: counting } }).inject(contextOf(shop().resolve), {
      query: '{ order(id: 1) { id } }',
    });
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});
