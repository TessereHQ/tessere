import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Parser } from './Parser';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { Validator } from './Validator';

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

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
  return `Project
  Workflows
    Workflow(w)
${indent(body, 6)}
${indent(more, 2)}`;
}

// A project whose workflow `w` has a Params with these entries.
function params(body: string, more = ''): string[] {
  return diagnostics(
    workflow(
      `Params
${indent(body, 2)}`,
      more,
    ),
  );
}

const valid = `Project
  Schemas
    Schema(address)
      city: string
  Workflows
    Workflow(order)
      Params
        description = "An order"
        sku: sku
        quantity: integer = 24
          minimum = 1
          examples = [24, 48]
        to?: @address
          description = "Where it goes"
          nullable = true
        tags?:
          - string
            minLength = 1
          uniqueItems = true
        rates?: map(number)
        "@type"?: "order"
        secret?: string
          sensitive = true
        Rules
          Rule(boxes)
            when = "tags"
            path = "quantity"
            condition = {{ params.quantity }}
            error
              message = "quantity must be a multiple of 24"
              path = "quantity"
      Result
        status: "ok" | "error"
        resolver = {{ params.sku }}
      Steps
        Step(s)
          source = {{ params.to.city params.rates.NL params.tags.length }}
  Handlers
    Handler(h)
      Workflow(@order)
        params
          sku = "ABC-1234"
          to
            city = "Utrecht"
      Responders
        Responder
          body = {{ workflow.status }}`;

describe('schema blocks', () => {
  it('accept every entry of the schema language', () => {
    expect(diagnostics(valid)).toEqual([]);
  });

  it('report a keyword the language does not have, with those it has', () => {
    expect(params('p: string\n  maxLenght = 3')).toEqual([
      expect.stringMatching(
        /^DSL_UNKNOWN_ATTRIBUTE: 'p' has no 'maxLenght'\. Available: title, description, .*additionalProperties, Values$/,
      ),
    ]);
    expect(params('p: string\n  Other')).toEqual([expect.stringMatching(/^DSL_UNKNOWN_ATTRIBUTE: 'p' has no 'Other'/)]);
  });

  it('report what the notation writes itself, written as keywords or blocks, with what to write instead', () => {
    expect(params('p: string\n  required = true')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: A property is required unless a ? follows its name, as in name?: string, so it takes no 'required'",
    ]);
    expect(params('p: string\n  default = "a"\n  format = "email"\n  enum = ["a"]\n  name = "q"')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: A property's default follows its type, as in shout: boolean = false, not 'default'",
      "DSL_UNKNOWN_ATTRIBUTE: A schema writes a format as its type, after a colon, as in email: email, not as 'format'",
      `DSL_UNKNOWN_ATTRIBUTE: A schema writes the values of an enum as its type, after a colon, as in country: "NL" | "DE", not as 'enum'`,
      `DSL_UNKNOWN_ATTRIBUTE: A property is named by its key, quoted if need be, as in "@type": string, not by 'name'`,
    ]);
    expect(params('type = "string"')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: A schema writes its type after a colon, as in name: string or Params: string, not as 'type'",
      'DSL_MISSING_REQUIRED: Params needs a type: properties below it, as in name: string, or a type after it, as in Params: string',
    ]);
    expect(params('Properties\n  Property(p)\n    type = "string"')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: A schema's properties are written below it, one on each line, as in name: string, not in Properties",
      'DSL_MISSING_REQUIRED: Params needs a type: properties below it, as in name: string, or a type after it, as in Params: string',
    ]);
    expect(params('p:\n  Items\n    type = "string"')).toEqual([
      'DSL_UNKNOWN_ATTRIBUTE: The items of a list are written as a - item below it, as in - string, or as [string], not in Items',
      "DSL_MISSING_REQUIRED: 'p' needs a type, as in p: string",
    ]);
  });

  it('report a type that does not exist, and keywords of another type', () => {
    expect(params('p: strng')).toEqual([
      expect.stringMatching(
        /^DSL_INVALID_VALUE: 'strng' is not a type\. Types: string, number, integer, boolean, object, map, any; formats: date, .*, sku, iban; or a named schema, as in @address$/,
      ),
    ]);
    expect(params('p: array')).toEqual([
      expect.stringMatching(
        /^DSL_INVALID_VALUE: 'array' is not a type: a list is written with a - item below it, or as \[string\]\./,
      ),
    ]);
    expect(params('p: number\n  maxLength = 3')).toEqual([
      "DSL_INVALID_VALUE: 'maxLength' applies to strings, not to numbers",
    ]);
    expect(params('p:\n  maxLength = 3\n  minimum = 1')).toEqual([
      "DSL_INVALID_VALUE: 'maxLength' applies to strings and 'minimum' to numbers, so 'p' can't have both",
    ]);
    expect(params('p: any\n  - string')).toEqual(["DSL_INVALID_VALUE: 'Items' applies to lists, not to any value"]);
    expect(params('p: boolean\n  uniqueItems = true')).toEqual([
      "DSL_INVALID_VALUE: 'uniqueItems' applies to lists, not to true and false",
    ]);
  });

  it('take an integer where a number is implied', () => {
    expect(params('p: 1 | 2\n  minimum = 1')).toEqual([]);
  });

  it('report a schema without a type', () => {
    expect(params('p:\n  description = "No type"')).toEqual([
      "DSL_MISSING_REQUIRED: 'p' needs a type, as in p: string",
    ]);
    expect(params('')).toEqual([
      'DSL_MISSING_REQUIRED: Params needs a type: properties below it, as in name: string, or a type after it, as in Params: string',
    ]);
    expect(params('p:\n  - description = "No type"')).toEqual([
      "DSL_MISSING_REQUIRED: The items of 'p' need a type, as in - string, or [string]",
    ]);
  });

  it('let a workflow Result only resolve, without a schema', () => {
    expect(diagnostics(workflow('Result\n  resolver = {{ params }}'))).toEqual([]);
  });

  it('report the values a keyword does not take', () => {
    expect(params('p: string\n  minLength = -1\n  description = ""')).toEqual([
      "DSL_INVALID_VALUE: 'minLength' must be an integer, 0 or more",
      "DSL_INVALID_VALUE: 'description' must be a string that is not empty",
    ]);
    expect(params('p: number\n  minimum = "1"\n  nullable = 1')).toEqual([
      "DSL_INVALID_VALUE: 'minimum' must be a number",
      "DSL_INVALID_VALUE: 'nullable' must be true or false",
    ]);
    expect(params('p: "a" | 1')).toEqual([
      'DSL_INVALID_VALUE: The values of an enum, joined by |, must all be strings, or all integers',
      "DSL_MISSING_REQUIRED: 'p' needs a type, as in p: string",
    ]);
    expect(params('p: string\n  examples = "a"')).toEqual(["DSL_INVALID_VALUE: 'examples' must be a list of values"]);
    expect(params('p: string\n  pattern = "("')).toEqual([
      expect.stringMatching(/^DSL_INVALID_VALUE: 'pattern' is not a valid regular expression/),
    ]);
  });

  it('take only plain values', () => {
    expect(params('p: string\n  description = {{ config }}')).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'description': a schema is written as plain values",
    ]);
    expect(params('p: string\n  description = %env(A)%')).toEqual([
      "DSL_NOT_ALLOWED: A placeholder is not allowed in 'description': a schema is written as plain values",
    ]);
    expect(params('p: string\n  description = @w')).toEqual([
      "DSL_NOT_ALLOWED: A reference is not allowed in 'description': a schema is written as plain values",
    ]);
    expect(params('p: any\n  examples = [{{ config }}]')).toEqual([
      "DSL_NOT_ALLOWED: An expression, placeholder or reference is not allowed in 'examples': a schema is written as plain values",
    ]);
    expect(params('p: any\n  examples\n    - "$__value__" = 1')).toEqual([
      "DSL_NOT_ALLOWED: '$__value__' is reserved by Tessere and cannot be used as a key",
    ]);
  });

  it('check defaults and examples against the schema, and a default needs no ?', () => {
    expect(params('p: integer = "x"')).toEqual(["DSL_INVALID_VALUE: 'default' must be an integer"]);
    expect(params('p: integer\n  examples = [1, "x"]')).toEqual(['DSL_INVALID_VALUE: Example 2 must be an integer']);
    expect(params('p?: integer = 1')).toEqual([
      "DSL_INVALID_VALUE: 'p' has a default, which makes it optional already: leave out the ?",
    ]);
    // Pattern-based formats of the distribution check literals; formats in
    // code only their name.
    expect(params('p: sku = "abc"')).toEqual(["DSL_INVALID_VALUE: 'default' must be in the format 'sku'"]);
    expect(params('p: iban = "anything"')).toEqual([]);
  });

  it('write each entry once, and the items of a list once', () => {
    expect(params('p: string\n  description = "a"\n  description = "b"')).toEqual([
      "DSL_DUPLICATE_NAME: 'description' appears more than once in 'p'",
    ]);
    expect(params('p:\n  - string\n  - number')).toEqual([
      "DSL_INVALID_VALUE: A list has one schema for its items, but 'p' gives more than one: a - item, or [T], not both or two",
    ]);
    expect(params('p: [string]\n  - number')).toEqual([
      "DSL_INVALID_VALUE: A list has one schema for its items, but 'p' gives more than one: a - item, or [T], not both or two",
    ]);
    expect(params('p: map\n  Values(v): string')).toEqual(['DSL_ID_REQUIRED: Values does not take an id']);
  });

  it('name each property once, quoted if need be', () => {
    expect(params('a: string\n"@type": string')).toEqual([]);
    expect(params('a: string\n"a": string')).toEqual([
      "DSL_DUPLICATE_NAME: The property 'a' is declared more than once in Params",
    ]);
  });

  it('can be optional only as a property', () => {
    expect(diagnostics(workflow('Params?: string'))).toEqual([
      "DSL_INVALID_VALUE: Params can't be optional: only a property can, as in name?: string",
    ]);
  });

  it('give an id no other definition of the project has', () => {
    expect(diagnostics(workflow('', 'Schemas\n  Schema(w): string'))).toEqual([
      "DSL_DUPLICATE_ID: The id 'w' is already used by another definition",
    ]);
  });
});

describe('the notation outside a schema', () => {
  it('reports a property declared in a block that is not a schema, and a type after a block that takes none', () => {
    expect(diagnostics(workflow('Steps\n  Step(s)\n    source: string'))).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: 'source:' declares a property, which only a schema block, such as Params, does: a value is written source = ...",
    ]);
    expect(diagnostics(workflow('Steps: string'))).toEqual([
      'DSL_UNKNOWN_ATTRIBUTE: Steps takes no type after a colon: only a schema block, such as Params, does',
    ]);
  });

  it('reports a - item in a block that is not a schema', () => {
    expect(diagnostics(workflow('Steps\n  Step(s)\n    - x = 1'))).toEqual([
      'DSL_UNKNOWN_ATTRIBUTE: Step takes no - item: an item is written below the name of a list, or in a schema',
    ]);
  });
});

describe('named schemas', () => {
  const named = (schemas: string, use: string) =>
    params(
      use,
      `Schemas
${indent(schemas, 2)}`,
    );

  it('are referred to by their id, as a type, and must exist', () => {
    expect(named('Schema(a): string', 'p: @a')).toEqual([]);
    expect(named('Schema(a): string', 'p: @b')).toEqual([
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'b'. Available: a",
    ]);
    expect(named('Schema(a): string', 'p: @w')).toEqual([
      "DSL_UNRESOLVED_REFERENCE: '@w' is a workflow, but a schema is expected here",
    ]);
  });

  it('can only be added to with documentation, nullable and sensitive', () => {
    expect(named('Schema(a): string', 'p: @a\n  maxLength = 3\n  - string')).toEqual([
      "DSL_INVALID_VALUE: A schema that refers to @a can only add title, description, examples, nullable, sensitive: 'maxLength' belongs in the named schema",
      "DSL_INVALID_VALUE: A schema that refers to @a can't add Items: it belongs in the named schema",
    ]);
  });

  it('cannot refer to each other in a cycle', () => {
    expect(named('Schema(a): @b\nSchema(b): [@a]', 'p: @a')).toEqual([
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @a → @b → @a',
    ]);
  });

  it('are Schema blocks with a name', () => {
    expect(named('Other(a): string', 'p: string')).toEqual([
      'DSL_UNKNOWN_TYPE: Schemas holds Schema blocks, as in Schema(address), not Other',
    ]);
    expect(named('Schema: string', 'p: string')).toEqual([
      'DSL_ID_REQUIRED: A named schema needs a name, as in Schema(address)',
    ]);
    expect(named('Schema(@a)', 'p: string')).toEqual([
      "DSL_NOT_ALLOWED: Schema(@a) can't stand for another schema: refer to it as its type, as in name: @a",
    ]);
  });
});

describe('rules', () => {
  const rules = (body: string) =>
    diagnostics(
      workflow(`Params: object
  Rules
${indent(body, 4)}`),
    );

  it('need a condition and an error of plain values', () => {
    expect(rules('Rule(r)\n  condition = {{ params }}\n  error\n    code = "R1"')).toEqual([]);
    expect(rules('Rule(r)')).toEqual([
      "DSL_MISSING_REQUIRED: Rule(r) is missing 'condition'",
      "DSL_MISSING_REQUIRED: Rule(r) is missing 'error'",
    ]);
    expect(rules('Rule(r)\n  condition = {{ params }}\n  error = "no"')).toEqual([
      "DSL_INVALID_VALUE: A rule's 'error' must be an object: write error alone on its line, with its entries below it",
    ]);
    expect(rules('Rule(r)\n  condition = {{ params }}\n  error\n    code = {{ params }}')).toEqual([
      "DSL_NOT_ALLOWED: An expression, placeholder or reference is not allowed in 'error': a schema is written as plain values",
    ]);
  });

  it('read only the names in scope, and nothing else', () => {
    expect(rules('Rule(r)\n  condition = {{ request }}\n  error\n  other = 1\n  Child')).toEqual([
      "DSL_UNKNOWN_NAME: The name 'request' is not available here. Available: config, params",
      "DSL_UNKNOWN_ATTRIBUTE: Rule(r) has no 'other'. Available: condition, error, when, path",
      "DSL_UNKNOWN_ATTRIBUTE: Rule(r) has no 'Child'. Available: condition, error, when, path",
    ]);
  });

  it('run when the parameters their when names are given, and report the path they name', () => {
    const account = `account?:
  country: string
  number?: string
  tags?: [string]
  extra?: object
    additionalProperties = true
id: string`;
    const rule = (entries: string) =>
      params(`${account}
Rules
  Rule(r)
    condition = {{ params }}
    error
${indent(entries, 4)}`);
    expect(rule('when = "account"\npath = "account.number"')).toEqual([]);
    expect(rule('when = ["account.number", "account.extra.anything"]')).toEqual([]);
    expect(rule('when = "account.nmber"\npath = "acount"')).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'when' names 'account.nmber', but params.account has no 'nmber'. Available: country, number, tags, extra",
      "DSL_UNKNOWN_PROPERTY: 'path' names 'acount', but params has no 'acount'. Available: account, id",
    ]);
    expect(rule('when = "account.tags.first"')).toEqual([
      "DSL_INVALID_VALUE: 'when' names 'account.tags.first', but params.account.tags is not an object, so it has no 'first'",
    ]);
    expect(rule('when = "account[0]"\npath = 1')).toEqual([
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
            'Params\n  id: string\n  Rules\n    Rule(r)\n      when = "id"\n      condition = {{ params }}\n      error',
          ),
        ),
      )
      .map(({ severity, code, message }) => `${severity} ${code}: ${message}`);
    expect(diagnostics).toEqual([
      "warning DSL_NO_EFFECT: 'id' is always given by the time rules run, since it is required or has a default, so 'when' has no effect",
    ]);
  });

  it('are Rule blocks with names of their own, in the Rules of Params', () => {
    expect(rules('Check(r)')).toEqual([
      'DSL_UNKNOWN_TYPE: Rules holds Rule blocks, each with a condition and an error, not Check',
    ]);
    const rule = 'Rule(r)\n  condition = {{ params }}\n  error';
    expect(rules(`${rule}\n${rule}`)).toEqual(["DSL_DUPLICATE_ID: The rule 'r' is declared more than once in Rules"]);
    expect(rules('Rule\n  condition = {{ params }}\n  error')).toEqual([
      'DSL_ID_REQUIRED: A rule needs a name, as in Rule(in-order)',
    ]);
    expect(
      diagnostics(
        workflow(`Result: string
  Rules
${indent(rule, 4)}`),
      ),
    ).toEqual(['DSL_UNKNOWN_ATTRIBUTE: Result takes no Rules: only the Params of a workflow or an agent do']);
  });
});

describe('expressions read what a schema declares', () => {
  const step = (source: string, more = '') =>
    diagnostics(
      workflow(
        `Params
  name?: string
  address?:
    city?: string
  extra?: object
    additionalProperties = true
Steps
  Step(s)
    source = {{ ${source} }}`,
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
      diagnostics(`Project
  Workflows
    Workflow(w)
      Result
        status?: string
        resolver = {{ config }}
  Handlers
    Handler(h)
      Workflow(@w)
      Responders
        Responder
          body = {{ ${body} }}`);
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
    const model = new ServiceModelBuilder([manifest], 'js').build(parse(workflow('Result\n  resolver = {{ params }}')));
    const flow = (model.children.Workflows as { attributes: Record<string, unknown> }[])[0];
    expect(flow?.attributes.Result).toEqual({ resolver: expect.objectContaining({ source: 'params' }) });
  });
});
