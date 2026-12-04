import { GraphQLError } from 'graphql';
import { operationTypeOf, parseDocument, selectOperation, validateDocument } from './Document';
import { loadSchema } from './Schema';

const SCHEMA = loadSchema(
  `
type Query {
  order(id: ID!): Order
  orders: [Order!]!
}

type Mutation {
  cancel(id: ID!): Order
}

type Order {
  id: ID!
  customer: Customer
  lines: [Line!]!
}

type Line {
  sku: String!
  order: Order
}

type Customer {
  name: String!
  orders: [Order!]!
}
`,
  'The test',
);

function messagesOf(errors: readonly GraphQLError[]): string[] {
  return errors.map((error) => error.message);
}

describe('parseDocument', () => {
  it('parses a document', () => {
    expect(parseDocument('{ orders { id } }').definitions).toHaveLength(1);
  });

  it("throws GraphQL's error, with where, for one that can't be parsed", () => {
    expect(() => parseDocument('{ orders { id }')).toThrow(GraphQLError);
    expect(() => parseDocument('{ orders { id }')).toThrow('Syntax Error: Expected Name, found <EOF>.');
  });
});

describe('validateDocument', () => {
  it('passes a document that matches the schema', () => {
    expect(validateDocument(SCHEMA, parseDocument('query { order(id: "1") { id customer { name } } }'))).toEqual([]);
  });

  it("gives GraphQL's errors for one that doesn't, with suggestions while introspection is allowed", () => {
    const errors = validateDocument(SCHEMA, parseDocument('{ order(id: "1") { idd } }'));

    expect(messagesOf(errors)).toEqual(['Cannot query field "idd" on type "Order". Did you mean "id"?']);
    expect(errors[0]?.locations).toEqual([{ line: 1, column: 20 }]);
  });

  it('allows introspection unless told not to', () => {
    const document = parseDocument('{ __schema { queryType { name } } __type(name: "Order") { name } __typename }');

    expect(validateDocument(SCHEMA, document)).toEqual([]);
    // graphql-js refuses each field whose type is one of introspection's.
    expect(messagesOf(validateDocument(SCHEMA, document, { introspection: false }))).toEqual([
      'GraphQL introspection has been disabled, but the requested query contained the field "__schema".',
      'GraphQL introspection has been disabled, but the requested query contained the field "queryType".',
      'GraphQL introspection has been disabled, but the requested query contained the field "__type".',
    ]);
  });

  it("doesn't suggest names while introspection is refused", () => {
    const errors = validateDocument(SCHEMA, parseDocument('{ order(id: "1") { idd } }'), { introspection: false });

    expect(messagesOf(errors)).toEqual(['Cannot query field "idd" on type "Order".']);
  });

  it("limits how deep introspection nests, with graphql-js's recommended rules", () => {
    const deep = '{ __schema { types { fields { type { fields { type { fields { name } } } } } } } }';

    const messages = messagesOf(validateDocument(SCHEMA, parseDocument(deep)));

    expect(messages.length).toBeGreaterThan(0);
    expect(new Set(messages)).toEqual(new Set(['Maximum introspection depth exceeded']));
  });

  describe('with maxDepth', () => {
    it('passes fields nested as deep as it says', () => {
      const document = parseDocument('{ orders { customer { name } } }');

      expect(validateDocument(SCHEMA, document, { maxDepth: 3 })).toEqual([]);
    });

    it('refuses fields nested deeper, naming the operation', () => {
      const document = parseDocument('query Deep { orders { customer { orders { id } } } }');
      const errors = validateDocument(SCHEMA, document, { maxDepth: 3 });

      expect(messagesOf(errors)).toEqual(['The operation "Deep" nests fields 4 deep: fields may nest only 3 deep.']);
      expect(errors[0]?.locations).toEqual([{ line: 1, column: 1 }]);
    });

    it('counts the fields of fragments where they are spread, and not the fragments', () => {
      const document = parseDocument(`
        { orders { ...OrderFields } }
        fragment OrderFields on Order { customer { ... on Customer { orders { id } } } }
      `);

      expect(messagesOf(validateDocument(SCHEMA, document, { maxDepth: 3 }))).toEqual([
        'The operation nests fields 4 deep: fields may nest only 3 deep.',
      ]);
      expect(validateDocument(SCHEMA, document, { maxDepth: 4 })).toEqual([]);
    });

    it('reckons each fragment once, however often it is spread', () => {
      // Each fragment spreads the next twice: walked anew each time, the
      // last would be walked 2^30 times.
      const fragments = Array.from(
        { length: 30 },
        (_, index) => `fragment F${String(index)} on Order { id ...F${String(index + 1)} ...F${String(index + 1)} }`,
      );
      const document = parseDocument(`{ orders { ...F0 } } ${fragments.join(' ')} fragment F30 on Order { id }`);

      expect(validateDocument(SCHEMA, document, { maxDepth: 2 })).toEqual([]);
    });

    it("doesn't count introspection's fields", () => {
      const document = parseDocument('{ __type(name: "Order") { fields { type { name } } } orders { id } }');

      expect(validateDocument(SCHEMA, document, { maxDepth: 2 })).toEqual([]);
    });

    it('checks only documents that pass validation', () => {
      const document = parseDocument('{ orders { customer { orders { idd } } } }');

      expect(messagesOf(validateDocument(SCHEMA, document, { maxDepth: 1 }))).toEqual([
        'Cannot query field "idd" on type "Order". Did you mean "id"?',
      ]);
    });
  });
});

describe('selectOperation', () => {
  const document = parseDocument('query One { orders { id } } mutation Two { cancel(id: "1") { id } }');

  it('gives the operation that operationName names', () => {
    const operation = selectOperation(document, 'Two');

    expect(operation instanceof GraphQLError ? operation.message : operationTypeOf(operation)).toBe('mutation');
  });

  it("gives a document's only operation, without a name", () => {
    const operation = selectOperation(parseDocument('{ orders { id } }'), undefined);

    expect(operation instanceof GraphQLError ? operation.message : operationTypeOf(operation)).toBe('query');
  });

  it.each([
    ['a name no operation has', document, 'Three', 'Unknown operation named "Three".'],
    ['no name, for several', document, undefined, 'Must provide operation name if query contains multiple operations.'],
    [
      'a document without operations',
      parseDocument('fragment F on Order { id }'),
      undefined,
      'Must provide an operation.',
    ],
  ])("gives GraphQL's error for %s", (_name, of, operationName, message) => {
    const operation = selectOperation(of, operationName);

    expect(operation instanceof GraphQLError ? operation.message : 'an operation').toBe(message);
  });
});
