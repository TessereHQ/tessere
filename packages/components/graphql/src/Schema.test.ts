import { GraphqlError } from './Errors';
import { findField, findObjectType, loadSchema } from './Schema';

const ORDERS = `
type Query {
  order(id: ID!): Order
}

type Order {
  id: ID!
  customer: Customer
}

interface Node {
  id: ID!
}
`;

const CUSTOMERS = `
type Customer implements Node {
  id: ID!
  name: String!
}

extend type Query {
  customer(id: ID!): Customer
}
`;

// The error a function throws, which must be a GraphqlError.
function failureOf(fn: () => unknown): GraphqlError {
  try {
    fn();
  } catch (error) {
    if (error instanceof GraphqlError) {
      return error;
    }
    throw error;
  }
  throw new Error('It did not fail');
}

describe('loadSchema', () => {
  it('reads a schema of one text', () => {
    const schema = loadSchema(ORDERS + 'type Customer { name: String }', 'The test');

    expect(Object.keys(schema.getQueryType()?.getFields() ?? {})).toEqual(['order']);
  });

  it('reads the texts of a list as one schema, whose types refer to and extend each other', () => {
    const schema = loadSchema([ORDERS, CUSTOMERS], 'The test');

    expect(Object.keys(schema.getQueryType()?.getFields() ?? {})).toEqual(['order', 'customer']);
    expect(schema.getType('Customer')?.toString()).toBe('Customer');
  });

  it.each([
    ['a number', 7],
    ['an empty list', []],
    ['a list with a number', [ORDERS, 7]],
    ['nothing', undefined],
  ])('refuses %s', (_name, sdl) => {
    const error = failureOf(() => loadSchema(sdl, "GraphqlListener 'api'"));

    expect(error.code).toBe('GRAPHQL_INVALID_SCHEMA');
    expect(error.message).toBe(
      `GraphqlListener 'api': schema must be the text of a GraphQL schema, as %file("schema.graphql")% reads it, or a list of them`,
    );
  });

  it("names the line of a text that can't be parsed", () => {
    const error = failureOf(() => loadSchema('type Query {\n  order: \n}', "GraphqlListener 'api'"));

    expect(error.code).toBe('GRAPHQL_INVALID_SCHEMA');
    expect(error.message).toBe(
      "GraphqlListener 'api' can't read its schema: line 3: Syntax Error: Expected Name, found \"}\".",
    );
  });

  it('names the file of a list, by its place, and the line', () => {
    const error = failureOf(() => loadSchema([ORDERS, 'type Customer {\n  name: Strin\n}'], 'The test'));

    expect(error.problems).toEqual(['file 2, line 2: Unknown type "Strin". Did you mean "String"?']);
  });

  it('lists every problem of a schema that is not valid', () => {
    const error = failureOf(() =>
      loadSchema('type Query { a: Missing }\ntype Order { id: ID }\ntype Order { id: ID }', 'The test'),
    );

    expect(error.problems).toEqual([
      'line 1: Unknown type "Missing".',
      'line 2: There can be only one type named "Order".',
      'line 2: Field "Order.id" can only be defined once.',
    ]);
    expect(error.message).toBe(
      [
        "The test can't read its schema:",
        '- line 1: Unknown type "Missing".',
        '- line 2: There can be only one type named "Order".',
        '- line 2: Field "Order.id" can only be defined once.',
      ].join('\n'),
    );
  });

  it('refuses a schema without a query type', () => {
    const error = failureOf(() => loadSchema('type Order { id: ID }', 'The test'));

    expect(error.problems).toEqual(['Query root type must be provided.']);
  });

  it('refuses a type that implements an interface without its fields', () => {
    const error = failureOf(() =>
      loadSchema('type Query { a: A }\ninterface Node { id: ID! }\ntype A implements Node { b: Int }', 'The test'),
    );

    expect(error.problems).toEqual(['line 2: Interface field Node.id expected but A does not provide it.']);
  });
});

describe('findField', () => {
  const schema = loadSchema([ORDERS, CUSTOMERS], 'The test');

  it('finds a field of the query type, and of any other object type', () => {
    const order = findField(schema, 'Query.order');
    const customer = findField(schema, 'Order.customer');

    expect(typeof order === 'string' ? order : `${order.type.name}.${order.field.name}`).toBe('Query.order');
    expect(typeof customer === 'string' ? customer : customer.field.type.toString()).toBe('Customer');
  });

  it.each([
    ['order', `"order" isn't a field's coordinate, <Type>.<field>, such as Query.order`],
    ['Query.order.id', `"Query.order.id" isn't a field's coordinate, <Type>.<field>, such as Query.order`],
    ['Query.order(id:)', `"Query.order(id:)" isn't a field's coordinate, <Type>.<field>, such as Query.order`],
    ['Shop.order', 'the schema has no type Shop'],
    ['Node.id', "Node isn't an object type, whose fields are resolved"],
    ['ID.id', "ID isn't an object type, whose fields are resolved"],
    ['Order.total', 'Order has no field total. Its fields: id, customer'],
  ])('says what is wrong with %s', (coordinate, problem) => {
    expect(findField(schema, coordinate)).toBe(problem);
  });
});

describe('findObjectType', () => {
  const schema = loadSchema(
    [ORDERS, CUSTOMERS, 'union Result = Order | Customer\ninterface Named { name: String! }\nenum Status { PLACED }'],
    'The test',
  );

  it('finds an object type', () => {
    const order = findObjectType(schema, 'Order');

    expect(typeof order === 'string' ? order : order.name).toBe('Order');
  });

  it.each([
    ['Shop', 'the schema has no type Shop'],
    ['Node', 'Node is an interface, whose fields are resolved on the object types that implement it: Customer'],
    [
      'Named',
      'Named is an interface, whose fields are resolved on the object types that implement it, of which it has none',
    ],
    ['Result', "Result is a union, which has no fields of its own: its object types' are resolved, Order, Customer"],
    ['Status', "Status isn't an object type, whose fields are resolved"],
    ['ID', "ID isn't an object type, whose fields are resolved"],
  ])('says what is wrong with %s', (name, problem) => {
    expect(findObjectType(schema, name)).toBe(problem);
  });
});
