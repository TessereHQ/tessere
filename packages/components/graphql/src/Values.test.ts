import type { GraphQLOutputType, OperationDefinitionNode } from 'graphql';
import { GraphQLError } from 'graphql';
import { parseDocument, selectOperation } from './Document';
import { loadSchema } from './Schema';
import { checkOutput, checkVariables, formatPath } from './Values';

const SCHEMA = loadSchema(
  `
type Query {
  search(input: SearchInput): [Result!]!
  node(id: ID!): Node
  order(id: ID!): Order
}

enum Status { PLACED SHIPPED }

scalar DateTime

input SearchInput {
  text: String!
  limit: Int = 10
  statuses: [Status!]
  after: DateTime
  price: PriceRange
  by: By
}

input PriceRange {
  min: Float
  max: Float
}

input By @oneOf {
  sku: String
  name: String
}

interface Node {
  id: ID!
}

type Order implements Node {
  id: ID!
  total: Float!
  count: Int
  status: Status!
  paid: Boolean
  note: String
  at: DateTime
  lines: [[Int]!]
  customer: Customer
}

type Customer implements Node {
  id: ID!
}

union Result = Order | Customer
`,
  'The test',
);

function operationOf(text: string): OperationDefinitionNode {
  const operation = selectOperation(parseDocument(text), undefined);
  if (operation instanceof GraphQLError) {
    throw operation;
  }
  return operation;
}

const SEARCH = operationOf(
  'query ($input: SearchInput, $id: ID!, $page: Int = 1) { search(input: $input) { __typename } node(id: $id) { id } }',
);

function variableProblems(variables: Record<string, unknown> | undefined, hideNames = false): string[] {
  return checkVariables(SCHEMA, SEARCH, variables, { hideNames }).map((error) => error.message);
}

// The type of a field of Order, as the schema declares it.
function typeOf(field: string): GraphQLOutputType {
  const type = SCHEMA.getType('Order');
  if (type === undefined || !('getFields' in type)) {
    throw new Error('No Order');
  }
  const found = (type.getFields() as Record<string, { type: GraphQLOutputType }>)[field];
  if (found === undefined) {
    throw new Error(`No Order.${field}`);
  }
  return found.type;
}

describe('formatPath', () => {
  it.each([
    [[], ''],
    [['items'], 'items'],
    [['items', 1, 'quantity'], 'items[1].quantity'],
    [[0, 'id'], '[0].id'],
    [['a', 'b', 2, 3], 'a.b[2][3]'],
  ])('writes %j as %s', (path, text) => {
    expect(formatPath(path)).toBe(text);
  });
});

describe('checkVariables', () => {
  it('passes variables that fit', () => {
    expect(
      variableProblems({
        input: {
          text: 'tea',
          statuses: ['PLACED'],
          after: { any: 'value' },
          price: { min: 1, max: 2.5 },
          by: { sku: 'A' },
        },
        id: 17,
      }),
    ).toEqual([]);
  });

  it('takes a value that is not a list as a list of that one value, as GraphQL does', () => {
    expect(variableProblems({ input: { text: 'tea', statuses: 'SHIPPED' }, id: 'o-1' })).toEqual([]);
  });

  it('takes a variable without a value, or with null, when its type allows it', () => {
    expect(variableProblems({ input: null, id: '1' })).toEqual([]);
    expect(variableProblems({ id: '1', other: 'ignored' })).toEqual([]);
  });

  it('names a required variable that is missing, or null', () => {
    expect(variableProblems(undefined)).toEqual(['Variable "$id": is required']);
    expect(variableProblems({ id: null })).toEqual(['Variable "$id": can\'t be null']);
  });

  it('names the path in the value of each problem, never the value', () => {
    expect(
      variableProblems({
        id: 'o-1',
        input: {
          limit: 2.5,
          statuses: ['PLACED', 'LOST', null],
          price: { min: '1', max: 'cheap' },
          colour: 'green',
        },
      }),
    ).toEqual([
      'Variable "$input": has no field "colour"',
      'Variable "$input" at "text": is required',
      'Variable "$input" at "limit": must be an Int',
      'Variable "$input" at "statuses[1]": must be one of Status\'s values: PLACED, SHIPPED',
      'Variable "$input" at "statuses[2]": can\'t be null',
      'Variable "$input" at "price.min": must be a Float',
      'Variable "$input" at "price.max": must be a Float',
    ]);
  });

  it.each([
    ['a text for an Int', { limit: '5' }, 'Variable "$input" at "limit": must be an Int'],
    [
      'an Int out of range',
      { limit: 2 ** 31 },
      'Variable "$input" at "limit": must be an Int, from -2147483648 to 2147483647',
    ],
    ['a number for a String', { text: 5 }, 'Variable "$input" at "text": must be a String'],
    ['infinity for a Float', { price: { min: Infinity } }, 'Variable "$input" at "price.min": must be a Float'],
    ['a list for an input object', { price: [1, 2] }, 'Variable "$input" at "price": must be an object'],
    [
      'two fields of a @oneOf',
      { by: { sku: 'A', name: 'B' } },
      'Variable "$input" at "by": must have exactly one field, which isn\'t null',
    ],
    [
      'null as the field of a @oneOf',
      { by: { sku: null } },
      'Variable "$input" at "by": must have exactly one field, which isn\'t null',
    ],
  ])('refuses %s', (_name, fields, problem) => {
    expect(variableProblems({ id: '1', input: { text: 'tea', ...fields } })).toEqual([problem]);
  });

  it.each([
    [true, 'Variable "$id": must be an ID, a text or a whole number'],
    [1.5, 'Variable "$id": must be an ID, a text or a whole number'],
  ])('refuses %j for an ID', (id, problem) => {
    expect(variableProblems({ id })).toEqual([problem]);
  });

  it("leaves out an enum's values when told to hide names", () => {
    expect(variableProblems({ id: '1', input: { text: 'tea', statuses: ['LOST'] } }, true)).toEqual([
      'Variable "$input" at "statuses[0]": must be one of Status\'s values',
    ]);
  });

  it('gives each error the location of its variable', () => {
    const [error] = checkVariables(SCHEMA, SEARCH, { input: null });

    expect(error?.locations).toEqual([{ line: 1, column: 29 }]);
  });

  it('takes the default of a variable for one that is missing', () => {
    expect(checkVariables(SCHEMA, operationOf('query ($id: ID! = "1") { node(id: $id) { id } }'), {})).toEqual([]);
  });

  it('stops at 50 problems', () => {
    const statuses = Array.from({ length: 80 }, () => 'LOST');

    expect(variableProblems({ id: '1', input: { text: 'tea', statuses } })).toHaveLength(50);
  });
});

describe('checkOutput', () => {
  function problems(value: unknown, field: string): string[] {
    return checkOutput(SCHEMA, value, typeOf(field), ['order']).map(
      ({ path, message }) => `${formatPath(path)}: ${message}`,
    );
  }

  it.each([
    ['total', 12.5],
    ['total', 12],
    ['count', null],
    ['count', undefined],
    ['status', 'SHIPPED'],
    ['paid', false],
    ['note', ''],
    ['id', 'o-1'],
    ['id', 17],
    ['at', { any: ['value'] }],
    ['lines', [[1, null], []]],
    ['customer', { id: 'c-1' }],
    ['customer', null],
  ])('passes a value of %s that fits', (field, value) => {
    expect(problems(value, field)).toEqual([]);
  });

  it.each([
    ['total', null, "order: can't be null"],
    ['total', '12.5', 'order: must be a Float'],
    ['count', '5', 'order: must be an Int'],
    ['count', 5.5, 'order: must be an Int'],
    ['status', 'LOST', "order: must be one of Status's values: PLACED, SHIPPED"],
    ['paid', 'yes', 'order: must be a Boolean'],
    ['note', 5, 'order: must be a String'],
    ['id', 1.5, 'order: must be an ID, a text or a whole number'],
    ['lines', [1], 'order[0]: must be a list'],
    ['lines', [[1], null], "order[1]: can't be null"],
    ['lines', [['1']], 'order[0][0]: must be an Int'],
    ['lines', { 0: [1] }, 'order: must be a list'],
    ['customer', 'c-1', 'order: must be an object, of the type Customer'],
    ['customer', ['c-1'], 'order: must be an object, of the type Customer'],
  ])('refuses a value of %s that does not fit, naming the path', (field, value, problem) => {
    expect(problems(value, field)).toEqual([problem]);
  });

  it("doesn't check an object's fields, which are checked as they are read", () => {
    expect(problems({ id: 5.5, unknown: true }, 'customer')).toEqual([]);
  });

  it('asks an interface or a union for an object whose __typename names one of its types', () => {
    const node = SCHEMA.getType('Node') as GraphQLOutputType;
    const results = SCHEMA.getQueryType()?.getFields().search?.type;
    if (results === undefined) {
      throw new Error('The schema has no Query.search');
    }

    expect(checkOutput(SCHEMA, { __typename: 'Order', id: '1' }, node)).toEqual([]);
    expect(checkOutput(SCHEMA, [{ __typename: 'Customer' }, { id: '2' }, 'x'], results)).toEqual([
      { path: [1], message: "must name its type with __typename, one of Result's: Order, Customer" },
      { path: [2], message: "must be an object, of one of Result's types" },
    ]);
    expect(checkOutput(SCHEMA, { __typename: 'Line' }, node)).toEqual([
      { path: [], message: "must name its type with __typename, one of Node's: Order, Customer" },
    ]);
  });
});
