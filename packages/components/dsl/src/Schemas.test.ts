import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Parser } from './Parser';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { Validator } from './Validator';

// An engine whose expressions read the words they are made of.
const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      check(source: string): ExpressionCheck {
        return {
          errors: [],
          warnings: [],
          reads: source.split(/\s+/).filter((part) => /^[a-z]/.test(part) && part !== 'partial'),
          readsComplete: !source.includes('partial'),
          deterministic: true,
        };
      },
      compile(): IResolver {
        throw new Error('not used');
      },
    },
  },
};

// The workflow, project and handler types, as their manifests declare the
// schema blocks.
const manifest: Manifest = {
  formats: {
    sku: { type: 'string', pattern: '[A-Z]{3}-[0-9]{4}' },
    iban: { type: 'string', export: 'isIban' },
  },
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          Schemas: { type: 'array', items: { 'x-tessere': { schema: true, id: 'required' } } },
          Workflows: { type: 'array', items: { 'x-tessere': { component: { kind: 'workflow' } } } },
          Handlers: { type: 'array', items: { 'x-tessere': { component: { kind: 'handler' } } } },
        },
      },
    },
    Workflow: {
      kind: 'workflow',
      id: 'required',
      schema: {
        type: 'object',
        additionalProperties: false,
        'x-tessere': { schemas: { params: { child: 'Params' } } },
        properties: {
          Params: { 'x-tessere': { schema: { rules: true }, scope: ['params'], deterministic: true } },
          Result: {
            properties: { resolver: { 'x-tessere': { expression: 'runtime' } } },
            'x-tessere': { schema: { optional: true }, scope: ['params', 'state'] },
          },
          Steps: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'step' } } },
            'x-tessere': { scope: ['params', 'state'] },
          },
        },
      },
      types: {
        Step: {
          kind: 'step',
          id: 'required',
          schema: { type: 'object', properties: { source: { 'x-tessere': { expression: 'runtime' } } } },
        },
      },
    },
    Handler: {
      kind: 'handler',
      id: 'required',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          Workflow: { 'x-tessere': { component: { type: 'Workflow' } } },
          Responders: {
            type: 'array',
            items: { 'x-tessere': { component: { type: 'Responder' } } },
            'x-tessere': { scope: ['workflow'], schemas: { workflow: { child: 'Workflow', of: 'Result' } } },
          },
        },
      },
      types: {
        Workflow: {
          kind: 'call',
          id: { reference: 'workflow' },
          schema: {
            type: 'object',
            properties: {
              params: { 'x-tessere': { expression: 'runtime', keysOf: { reference: '$id', schema: 'Params' } } },
            },
          },
        },
        Responder: {
          kind: 'responder',
          id: 'none',
          schema: { type: 'object', properties: { body: { 'x-tessere': { expression: 'runtime' } } } },
        },
      },
    },
  },
};

const validator = new Validator([manifest], engines, 'Project');

function parse(source: string) {
  const [root] = new Parser(source, engines).parse();
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  return root;
}

function diagnostics(source: string): string[] {
  return validator.validate(parse(source)).map(({ code, message }) => `${code}: ${message}`);
}

// A project whose workflow `w` has these entries.
function workflow(body: string, more = ''): string {
  return `Project {\n Workflows [\n Workflow(w) {\n ${body}\n }\n ]\n ${more}\n}`;
}

// A project whose workflow `w` has a Params with these entries.
function params(body: string, more = ''): string[] {
  return diagnostics(workflow(`Params {\n ${body}\n }`, more));
}

// The same, for one property `p` with these entries.
function property(body: string): string[] {
  return params(`Properties [\n Property(p) {\n ${body}\n }\n ]`);
}

const valid = `Project {
  Schemas [
    Schema(address) {
      Properties [
        Property(city) {
          type = "string"
          required = true
        }
      ]
    }
  ]
  Workflows [
    Workflow(order) {
      Params {
        description = "An order"
        Properties [
          Property(sku) {
            format = "sku"
            required = true
          }
          Property(quantity) {
            type = "integer"
            minimum = 1
            default = 24
            examples = [24, 48]
          }
          Property(to) {
            type = @address
            description = "Where it goes"
            nullable = true
          }
          Property(tags) {
            Items {
              type = "string"
              minLength = 1
            }
            uniqueItems = true
          }
          Property(rates) {
            Values {
              type = "number"
            }
          }
          Property(json_type) {
            name = "@type"
            enum = ["order"]
          }
          Property(secret) {
            type = "string"
            sensitive = true
          }
        ]
        Rules [
          Rule(boxes) {
            when = "tags"
            path = "quantity"
            condition = {{ params.quantity }}
            error = {
              message = "quantity must be a multiple of 24"
              path = "quantity"
            }
          }
        ]
      }
      Result {
        Properties [
          Property(status) {
            enum = ["ok", "error"]
            required = true
          }
        ]
        resolver = {{ params.sku }}
      }
      Steps [
        Step(s) {
          source = {{ params.to.city params.rates.NL params.tags.length }}
        }
      ]
    }
  ]
  Handlers [
    Handler(h) {
      Workflow(@order) {
        params = {
          sku = "ABC-1234"
          to = {
            city = "Utrecht"
          }
        }
      }
      Responders [
        Responder {
          body = {{ workflow.status }}
        }
      ]
    }
  ]
}`;

describe('schema blocks', () => {
  it('accept every entry of the schema language', () => {
    expect(diagnostics(valid)).toEqual([]);
  });

  it('report a keyword the language does not have, with those it has', () => {
    expect(property('type = "string"\n maxLenght = 3')).toEqual([
      expect.stringMatching(
        /^DSL_UNKNOWN_ATTRIBUTE: Property\(p\) has no 'maxLenght'\. Available: type, title, .*required, default, name, Properties, Items, Values$/,
      ),
    ]);
    expect(params('type = "string"\n required = true')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: Only a Property takes 'required', not Params",
    ]);
    expect(property('type = "string"\n Other {}')).toEqual([
      expect.stringMatching(/^DSL_UNKNOWN_ATTRIBUTE: Property\(p\) has no 'Other'/),
    ]);
  });

  it('report a type that does not exist, and keywords of another type', () => {
    expect(property('type = "strng"')).toEqual([
      "DSL_INVALID_VALUE: 'type' must be one of string, number, integer, boolean, object, array, map, any, or a named schema, as in @address",
    ]);
    expect(property('type = "number"\n maxLength = 3')).toEqual([
      "DSL_INVALID_VALUE: 'maxLength' applies to strings, not to numbers",
    ]);
    expect(property('maxLength = 3\n minimum = 1')).toEqual([
      "DSL_INVALID_VALUE: 'maxLength' applies to strings and 'minimum' to numbers, so Property(p) can't have both",
    ]);
    expect(property('type = "any"\n Items {\n type = "string"\n }')).toEqual([
      "DSL_INVALID_VALUE: 'Items' applies to lists, not to any value",
    ]);
    expect(property('type = "boolean"\n uniqueItems = true')).toEqual([
      "DSL_INVALID_VALUE: 'uniqueItems' applies to lists, not to true and false",
    ]);
  });

  it('take an integer where a number is implied', () => {
    expect(property('type = "integer"\n minimum = 1\n enum = [1, 2]')).toEqual([]);
  });

  it('report a schema without a type', () => {
    expect(property('description = "No type"')).toEqual([
      'DSL_MISSING_REQUIRED: Property(p) needs a type, as in type = "string"',
    ]);
    expect(params('')).toEqual([
      'DSL_MISSING_REQUIRED: Params needs a type, as in type = "object", or the Properties of an object',
    ]);
    expect(property('Items {}')).toEqual(['DSL_MISSING_REQUIRED: Items needs a type, as in type = "string"']);
  });

  it('let a workflow Result only resolve, without a schema', () => {
    expect(diagnostics(workflow('Result {\n resolver = {{ params }}\n }'))).toEqual([]);
  });

  it('report the values a keyword does not take', () => {
    expect(property('type = "string"\n minLength = -1\n description = ""')).toEqual([
      "DSL_INVALID_VALUE: 'minLength' must be an integer, 0 or more",
      "DSL_INVALID_VALUE: 'description' must be a string that is not empty",
    ]);
    expect(property('type = "number"\n minimum = "1"\n nullable = 1')).toEqual([
      "DSL_INVALID_VALUE: 'minimum' must be a number",
      "DSL_INVALID_VALUE: 'nullable' must be true or false",
    ]);
    expect(property('enum = ["a", 1]')).toEqual([
      "DSL_INVALID_VALUE: 'enum' must be a list of strings, or of integers, all of one type",
      'DSL_MISSING_REQUIRED: Property(p) needs a type, as in type = "string"',
    ]);
    expect(property('type = "string"\n examples = "a"')).toEqual([
      "DSL_INVALID_VALUE: 'examples' must be a list of values",
    ]);
    expect(property('type = "string"\n format = "nope"')).toEqual([
      expect.stringMatching(
        /^DSL_INVALID_VALUE: 'format' must be one of the formats there are: date, .*, uuid, sku, iban$/,
      ),
    ]);
    expect(property('pattern = "("')).toEqual([
      expect.stringMatching(/^DSL_INVALID_VALUE: 'pattern' is not a valid regular expression/),
    ]);
  });

  it('take only plain values', () => {
    expect(property('type = "string"\n description = {{ config }}')).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'description': a schema is written as plain values",
    ]);
    expect(property('type = "string"\n description = %env(A)%')).toEqual([
      "DSL_NOT_ALLOWED: A placeholder is not allowed in 'description': a schema is written as plain values",
    ]);
    expect(property('type = "string"\n description = @w')).toEqual([
      "DSL_NOT_ALLOWED: A reference is not allowed in 'description': a schema is written as plain values",
    ]);
    expect(property('type = "any"\n examples = [{{ config }}]')).toEqual([
      "DSL_NOT_ALLOWED: An expression, placeholder or reference is not allowed in 'examples': a schema is written as plain values",
    ]);
    expect(property('type = "any"\n default = {\n "$__value__" = 1\n }')).toEqual([
      "DSL_NOT_ALLOWED: '$__value__' is reserved by Tessere and cannot be used as a key",
    ]);
  });

  it('check defaults and examples against the schema, and a default is never required', () => {
    expect(property('type = "integer"\n default = "x"')).toEqual(["DSL_INVALID_VALUE: 'default' must be an integer"]);
    expect(property('type = "integer"\n examples = [1, "x"]')).toEqual([
      'DSL_INVALID_VALUE: Example 2 must be an integer',
    ]);
    expect(property('type = "integer"\n default = 1\n required = true')).toEqual([
      "DSL_INVALID_VALUE: 'p' has a default, so it can't be required: a caller never has to give it",
    ]);
    // Pattern-based formats of the distribution check literals; formats in
    // code only their name.
    expect(property('format = "sku"\n default = "abc"')).toEqual([
      "DSL_INVALID_VALUE: 'default' must be in the format 'sku'",
    ]);
    expect(property('format = "iban"\n default = "anything"')).toEqual([]);
  });

  it('write each child in its own form', () => {
    expect(params('Properties {}')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: 'Properties' must be written as Properties [ ... ]",
    ]);
    expect(property('Items [\n ]')).toEqual(["DSL_UNKNOWN_ATTRIBUTE: 'Items' must be written as Items { ... }"]);
    expect(property('Items(i) {\n type = "string"\n }')).toEqual(['DSL_ID_REQUIRED: Items does not take an id']);
    expect(property('type = "string"\n type = "number"')).toEqual([
      "DSL_DUPLICATE_NAME: 'type' appears more than once in Property(p)",
    ]);
  });

  it('need Property blocks, each with a name of its own', () => {
    expect(params('Properties [\n Field(a) {}\n ]')).toEqual([
      'DSL_UNKNOWN_TYPE: Properties holds Property blocks, as in Property(name) { ... }, not Field',
    ]);
    expect(params('Properties [\n Property {}\n ]')).toEqual([
      'DSL_ID_REQUIRED: A property needs a name, as in Property(name) { ... }',
    ]);
    expect(params('Properties [\n Property(@a)\n ]')).toEqual([
      "DSL_NOT_ALLOWED: Property(@a) can't stand for another property: write the property, or give it type = @a",
    ]);
    expect(
      params(
        'Properties [\n Property(a) {\n type = "string"\n }\n Property(b) {\n name = "a"\n type = "string"\n }\n ]',
      ),
    ).toEqual(["DSL_DUPLICATE_ID: The property 'a' is declared more than once in Params"]);
  });

  it('give an id no other definition of the project has', () => {
    expect(diagnostics(workflow('', 'Schemas [\n Schema(w) {\n type = "string"\n }\n ]'))).toEqual([
      "DSL_DUPLICATE_ID: The id 'w' is already used by another definition",
    ]);
  });
});

describe('named schemas', () => {
  const named = (schemas: string, use: string) =>
    params(`Properties [\n Property(p) {\n ${use}\n }\n ]`, `Schemas [\n ${schemas}\n ]`);

  it('are referred to by type = @name, and must exist', () => {
    expect(named('Schema(a) {\n type = "string"\n }', 'type = @a')).toEqual([]);
    expect(named('Schema(a) {\n type = "string"\n }', 'type = @b')).toEqual([
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'b'. Available: a",
    ]);
    expect(named('Schema(a) {\n type = "string"\n }', 'type = @w')).toEqual([
      "DSL_UNRESOLVED_REFERENCE: '@w' is a workflow, but a schema is expected here",
    ]);
  });

  it('can only be added to with documentation, nullable and sensitive', () => {
    expect(
      named('Schema(a) {\n type = "string"\n }', 'type = @a\n maxLength = 3\n Items {\n type = "string"\n }'),
    ).toEqual([
      "DSL_INVALID_VALUE: A schema that refers to @a can only add title, description, examples, nullable, sensitive: 'maxLength' belongs in the named schema",
      "DSL_INVALID_VALUE: A schema that refers to @a can't add Items: it belongs in the named schema",
    ]);
  });

  it('cannot refer to each other in a cycle', () => {
    expect(named('Schema(a) {\n type = @b\n }\n Schema(b) {\n Items {\n type = @a\n }\n }', 'type = @a')).toEqual([
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @a → @b → @a',
    ]);
  });

  it('are Schema blocks with a name', () => {
    expect(named('Other(a) {\n type = "string"\n }', 'type = "string"')).toEqual([
      'DSL_UNKNOWN_TYPE: Schemas holds Schema blocks, as in Schema(address) { ... }, not Other',
    ]);
    expect(named('Schema {\n type = "string"\n }', 'type = "string"')).toEqual([
      'DSL_ID_REQUIRED: A named schema needs a name, as in Schema(address) { ... }',
    ]);
    expect(named('Schema(@a)', 'type = "string"')).toEqual([
      "DSL_NOT_ALLOWED: Schema(@a) can't stand for another schema: refer to it with type = @a",
    ]);
  });
});

describe('rules', () => {
  const rules = (body: string) => params(`type = "object"\n Rules [\n ${body}\n ]`);

  it('need a condition and an error of plain values', () => {
    expect(rules('Rule(r) {\n condition = {{ params }}\n error = {\n code = "R1"\n }\n }')).toEqual([]);
    expect(rules('Rule(r) {}')).toEqual([
      "DSL_MISSING_REQUIRED: Rule(r) is missing 'condition'",
      "DSL_MISSING_REQUIRED: Rule(r) is missing 'error'",
    ]);
    expect(rules('Rule(r) {\n condition = {{ params }}\n error = "no"\n }')).toEqual([
      "DSL_INVALID_VALUE: A rule's 'error' must be an object, as in error = { message = \"...\" }",
    ]);
    expect(rules('Rule(r) {\n condition = {{ params }}\n error = {\n code = {{ params }}\n }\n }')).toEqual([
      "DSL_NOT_ALLOWED: An expression, placeholder or reference is not allowed in 'error': a schema is written as plain values",
    ]);
  });

  it('read only the names in scope, and nothing else', () => {
    expect(rules('Rule(r) {\n condition = {{ request }}\n error = {}\n other = 1\n Child {}\n }')).toEqual([
      "DSL_UNKNOWN_NAME: The name 'request' is not available here. Available: config, params",
      "DSL_UNKNOWN_ATTRIBUTE: Rule(r) has no 'other'. Available: condition, error, when, path",
      "DSL_UNKNOWN_ATTRIBUTE: Rule(r) has no 'Child'. Available: condition, error, when, path",
    ]);
  });

  it('run when the parameters their when names are given, and report the path they name', () => {
    const account = `Properties [
      Property(account) {
        Properties [
          Property(country) {
            type = "string"
            required = true
          }
          Property(number) {
            type = "string"
          }
          Property(tags) {
            Items {
              type = "string"
            }
          }
          Property(extra) {
            type = "object"
            additionalProperties = true
          }
        ]
      }
      Property(id) {
        type = "string"
        required = true
      }
    ]`;
    const rule = (entries: string) =>
      params(`${account}\n Rules [\n Rule(r) {\n condition = {{ params }}\n error = {}\n ${entries}\n }\n ]`);
    expect(rule('when = "account"\n path = "account.number"')).toEqual([]);
    expect(rule('when = ["account.number", "account.extra.anything"]')).toEqual([]);
    expect(rule('when = "account.nmber"\n path = "acount"')).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'when' names 'account.nmber', but params.account has no 'nmber'. Available: country, number, tags, extra",
      "DSL_UNKNOWN_PROPERTY: 'path' names 'acount', but params has no 'acount'. Available: account, id",
    ]);
    expect(rule('when = "account.tags.first"')).toEqual([
      "DSL_INVALID_VALUE: 'when' names 'account.tags.first', but params.account.tags is not an object, so it has no 'first'",
    ]);
    expect(rule('when = "account[0]"\n path = 1')).toEqual([
      expect.stringContaining("DSL_INVALID_VALUE: 'account[0]' in 'when' is not a path"),
      `DSL_INVALID_VALUE: 'path' must be the path of a parameter, as in path = "account.number"`,
    ]);
    expect(rule('when = []')).toEqual([
      `DSL_INVALID_VALUE: 'when' must be the path of a parameter, as in when = "account.number", or a list of them`,
    ]);
    expect(rule('when = {{ params }}')).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'when': a schema is written as plain values",
    ]);
  });

  it('warn that a when naming a parameter always given has no effect', () => {
    const diagnostics = validator
      .validate(
        parse(
          workflow(
            'Params {\n Properties [\n Property(id) {\n type = "string"\n required = true\n }\n ]\n Rules [\n Rule(r) {\n when = "id"\n condition = {{ params }}\n error = {}\n }\n ]\n }',
          ),
        ),
      )
      .map(({ severity, code, message }) => `${severity} ${code}: ${message}`);
    expect(diagnostics).toEqual([
      "warning DSL_NO_EFFECT: 'id' is always given by the time rules run, since it is required or has a default, so 'when' has no effect",
    ]);
  });

  it('are Rule blocks with names of their own, in a Rules collection of Params', () => {
    expect(rules('Check(r) {}')).toEqual([
      'DSL_UNKNOWN_TYPE: Rules holds Rule blocks, as in Rule(name) { condition = {{ ... }} error = { ... } }, not Check',
    ]);
    const rule = 'Rule(r) {\n condition = {{ params }}\n error = {}\n }';
    expect(rules(`${rule}\n ${rule}`)).toEqual(["DSL_DUPLICATE_ID: The rule 'r' is declared more than once in Rules"]);
    expect(rules('Rule {\n condition = {{ params }}\n error = {}\n }')).toEqual([
      'DSL_ID_REQUIRED: A rule needs a name, as in Rule(in-order) { ... }',
    ]);
    expect(params('type = "object"\n Rules {}')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: 'Rules' must be written as Rules [ ... ]",
    ]);
    expect(diagnostics(workflow(`Result {\n type = "string"\n Rules [\n ${rule}\n ]\n }`))).toEqual([
      'DSL_UNKNOWN_ATTRIBUTE: Result takes no Rules: only the Params of a workflow or an agent do',
    ]);
  });
});

describe('expressions read what a schema declares', () => {
  const step = (source: string, more = '') =>
    diagnostics(
      workflow(
        `Params {\n Properties [\n Property(name) {\n type = "string"\n }\n Property(address) {\n Properties [\n Property(city) {\n type = "string"\n }\n ]\n }\n Property(extra) {\n type = "object"\n additionalProperties = true\n }\n ]\n }\n Steps [\n Step(s) {\n source = {{ ${source} }}\n }\n ]`,
        more,
      ),
    );

  it('report a property the schema does not have', () => {
    expect(step('params.name params.address.city params.extra.anything params.name.length')).toEqual([]);
    expect(step('params.nmae')).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'params.nmae' reads 'nmae', which params doesn't have. Available: name, address, extra",
    ]);
    expect(step('params.address.town')).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'params.address.town' reads 'town', which params.address doesn't have. Available: city",
    ]);
  });

  it('check only what an engine can tell an expression reads', () => {
    expect(step('params.nmae partial')).toEqual([]);
  });

  it("check a handler's responders against the Result of what it calls", () => {
    const handler = (body: string) =>
      diagnostics(`Project {
  Workflows [
    Workflow(w) {
      Result {
        Properties [
          Property(status) {
            type = "string"
          }
        ]
        resolver = {{ config }}
      }
    }
  ]
  Handlers [
    Handler(h) {
      Workflow(@w)
      Responders [
        Responder {
          body = {{ ${body} }}
        }
      ]
    }
  ]
}`);
    expect(handler('workflow.status')).toEqual([]);
    expect(handler('workflow.state')).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'workflow.state' reads 'state', which workflow doesn't have. Available: status",
    ]);
  });
});

describe('the service model', () => {
  it('holds each schema block as its schema, its rules and its own entries, with named schemas written out', () => {
    const model = new ServiceModelBuilder([manifest], 'js').build(parse(valid));
    const order = (model.children.Workflows as { attributes: Record<string, unknown> }[])[0];
    const params = order?.attributes.Params as { schema: Record<string, unknown>; rules: unknown[] };
    expect(params.schema).toMatchObject({
      type: 'object',
      description: 'An order',
      properties: [
        { name: 'sku', schema: { type: 'string', format: 'sku' }, required: true },
        { name: 'quantity', schema: { type: 'integer', minimum: 1, examples: [24, 48] }, default: 24 },
        {
          name: 'to',
          schema: {
            type: 'object',
            description: 'Where it goes',
            nullable: true,
            properties: [{ name: 'city', schema: { type: 'string' }, required: true }],
          },
        },
        { name: 'tags', schema: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } } },
        { name: 'rates', schema: { type: 'map', values: { type: 'number' } } },
        { name: '@type', schema: { type: 'string', enum: ['order'] } },
        { name: 'secret', schema: { type: 'string', sensitive: true } },
      ],
    });
    expect(params.rules).toEqual([
      {
        id: 'boxes',
        when: ['tags'],
        path: 'quantity',
        condition: { $__value__: 'expression', source: 'params.quantity', engine: 'js', location: expect.anything() },
        error: { message: 'quantity must be a multiple of 24', path: 'quantity' },
      },
    ]);
    expect(order?.attributes.Result).toMatchObject({
      schema: { type: 'object' },
      resolver: { $__value__: 'expression', source: 'params.sku' },
    });
    expect(model.attributes.Schemas).toEqual([
      {
        id: 'address',
        schema: { type: 'object', properties: [{ name: 'city', schema: { type: 'string' }, required: true }] },
      },
    ]);
  });

  it('gives a block without a schema none', () => {
    const model = new ServiceModelBuilder([manifest], 'js').build(
      parse(workflow('Result {\n resolver = {{ params }}\n }')),
    );
    const flow = (model.children.Workflows as { attributes: Record<string, unknown> }[])[0];
    expect(flow?.attributes.Result).toEqual({ resolver: expect.objectContaining({ source: 'params' }) });
  });
});
