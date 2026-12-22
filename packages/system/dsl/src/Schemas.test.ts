import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver } from '@tessere/core';
import { completeManifest } from '@tessere/manifest';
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

// The workflow, service and handler types, as their manifests declare the
// schema blocks, completed as a reader of manifests completes them, with
// the Telemetry of each type marked span (CORE-056).
const manifest = completeManifest(
  {
    formats: {
      sku: { type: 'string', pattern: '[A-Z]{3}-[0-9]{4}' },
      iban: { type: 'string', export: 'isIban' },
    },
    types: {
      Service: {
        kind: 'service',
        id: 'none',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            Schemas: { type: 'array', items: { 'x-tessere': { schema: true, id: 'required' } } },
            Workflows: { type: 'array', items: { 'x-tessere': { component: { kind: 'workflow' } } } },
            Handlers: { type: 'array', items: { 'x-tessere': { component: { kind: 'handler' } } } },
            Listeners: { type: 'array', items: { 'x-tessere': { component: { kind: 'listener' } } } },
          },
        },
      },
      // A listener whose Telemetry reads the request and the session (OBS-013),
      // as the HTTP listener's, with a route's that reads its parsed cookies.
      Listener: {
        kind: 'listener',
        id: 'required',
        span: { scope: ['request', 'session'], headers: ['request.headers'], query: ['request.query'] },
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            Routes: {
              type: 'array',
              items: { 'x-tessere': { component: { type: 'Route' } } },
              'x-tessere': { scope: ['request', 'session', 'vars'] },
            },
          },
        },
        types: {
          // As an OpenAPI route's, whose request holds its cookies, parsed.
          Route: {
            kind: 'route',
            id: 'required',
            span: { headers: ['request.headers'], query: ['request.query'], credentials: ['request.cookies'] },
            schema: { type: 'object', additionalProperties: false, properties: {} },
          },
        },
      },
      Workflow: {
        kind: 'workflow',
        id: 'required',
        span: { scope: ['params', 'state'] },
        schema: {
          type: 'object',
          additionalProperties: false,
          'x-tessere': {
            schemas: { params: { child: 'Params' }, state: { child: 'Result', each: 'Steps', copies: true } },
          },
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
            span: true,
            schema: {
              type: 'object',
              properties: {
                source: { 'x-tessere': { expression: 'runtime' } },
                Result: { 'x-tessere': { schema: true } },
              },
            },
          },
          // A step that runs its steps for each item, which read it as `item`,
          // whose shape its Item gives.
          Each: {
            kind: 'step',
            id: 'required',
            schema: {
              type: 'object',
              'x-tessere': { schemas: { item: { child: 'Item', copies: true } } },
              properties: {
                Item: { 'x-tessere': { schema: true } },
                Steps: {
                  type: 'array',
                  items: { 'x-tessere': { component: { kind: 'step' } } },
                  'x-tessere': { scope: ['item'] },
                },
              },
            },
          },
        },
      },
      // Its Telemetry reads the result of what the block calls, as an app's
      // command's does.
      Handler: {
        kind: 'handler',
        id: 'required',
        span: { scope: ['workflow'], schemas: { workflow: { child: 'Workflow', of: 'Result' } } },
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
  },
  '@acme/test',
);

const validator = new Validator([manifest], engines, 'Service');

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

// A service whose workflow `w` has these entries.
function workflow(body: string, more = ''): string {
  return `Service
  Workflows
    Workflow(w)
${indent(body, 6)}
${indent(more, 2)}`;
}

// A service whose workflow `w` has a Params with these entries.
function params(body: string, more = ''): string[] {
  return diagnostics(
    workflow(
      `Params
${indent(body, 2)}`,
      more,
    ),
  );
}

const valid = `Service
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

  it('give an id no other definition of the service has', () => {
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
      diagnostics(`Service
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

describe('Telemetry (DSL-140)', () => {
  const PARAMS = `Params
  id: integer
  name: string
  card?: string
    sensitive = true
  login?:
    user?: string
    password?: string
      sensitive = true`;
  const traced = (entries: string, steps = '') =>
    diagnostics(
      workflow(`${PARAMS}
Telemetry
${indent(entries, 2)}${steps === '' ? '' : `\nSteps\n${indent(steps, 2)}`}`),
    );

  it('takes names without a dot, whose expressions read the scope of the block', () => {
    expect(
      traced(
        'order = {{ params.id }}\nwho = {{ params.login.user }}\nstage = "x"',
        'Step(s)\n  Telemetry\n    s = {{ state }}',
      ),
    ).toEqual([]);
  });

  it('takes no name with a dot, which is a name of the language (DSL-033)', () => {
    expect(() => traced('"order.id" = {{ params.id }}')).toThrow('A quoted name is the name of a property');
  });

  it('refuses an expression that reads vars, once', () => {
    expect(traced('token = {{ vars.token }}')).toEqual([
      'DSL_NOT_ALLOWED: A Telemetry value never reads vars, which holds what a script keeps of an event, such as a token: name what identifies the work instead',
    ]);
  });

  it('warns of an expression that reads a sensitive value, is inside one, or holds one', () => {
    const warning = (reads: string) =>
      `DSL_EXPRESSION_WARNING: This expression reads ${reads}, which is or holds a value marked sensitive, so its span records it as ‹sensitive›`;
    expect(traced('card = {{ params.card }}')).toEqual([warning('params.card')]);
    expect(traced('login = {{ params.login }}')).toEqual([warning('params.login')]);
    expect(traced('all = {{ params }}')).toEqual([warning('params')]);
    // Not in a value that isn't Telemetry's.
    expect(diagnostics(workflow(`${PARAMS}\nSteps\n  Step(s)\n    source = {{ params.card }}`))).toEqual([]);
  });

  it("warns of an expression whose reads can't be told, where a sensitive value is in scope", () => {
    expect(traced('some = {{ params.id partial }}')).toEqual([
      "DSL_EXPRESSION_WARNING: What this expression reads can't be told, and params holds a value marked sensitive, so its span records it as ‹sensitive›",
    ]);
  });

  it('warns of an expression that reads a value no schema describes, which may hold a copy of a sensitive one', () => {
    const each = (item: string, read: string) =>
      `Each(e)\n${item === '' ? '' : `  Item\n${indent(item, 4)}\n`}  Steps\n    Step(s)\n      Telemetry\n        n = {{ ${read} }}`;
    const copy = (reads: string, around = 'params holds') =>
      `DSL_EXPRESSION_WARNING: This expression reads ${reads}, whose schema doesn't say what it holds, none or any, and ${around} a value marked sensitive that it may hold a copy of, so its span records it as ‹sensitive›`;
    expect(traced('id = {{ params.id }}', each('', 'item.number'))).toEqual([copy('item.number')]);
    expect(traced('id = {{ params.id }}', each('number: any', 'item.number'))).toEqual([copy('item.number')]);
    // An Item says what the item holds.
    expect(traced('id = {{ params.id }}', each('number: string', 'item.number'))).toEqual([]);
    expect(traced('id = {{ params.id }}', each('number: string\n  sensitive = true', 'item.number'))).toEqual([
      'DSL_EXPRESSION_WARNING: This expression reads item.number, which is or holds a value marked sensitive, so its span records it as ‹sensitive›',
    ]);
    // Nothing around it is sensitive.
    expect(diagnostics(workflow(`Params\n  id: integer\nSteps\n${indent(each('', 'item.number'), 2)}`))).toEqual([]);
  });

  it("warns of an expression that reads a step's value as its Result marks it, at any depth, where it can tell", () => {
    const steps = `Step(charge)
  Result
    id: integer
    card: string
      sensitive = true
Step(order)
  Result
    id: integer
    details: any
Each(e)
  Steps
    Step(inner)
      Result
        token: string
          sensitive = true
Step(plain)`;
    const warning = (reads: string) =>
      `DSL_EXPRESSION_WARNING: This expression reads ${reads}, which is or holds a value marked sensitive, so its span records it as ‹sensitive›`;
    const around = 'params, state.charge, state.inner hold';
    const read = (expression: string) =>
      diagnostics(workflow(`${PARAMS}\nTelemetry\n  v = {{ ${expression} }}\nSteps\n${indent(steps, 2)}`)).filter(
        (diagnostic) => diagnostic.includes('This expression'),
      );
    expect(read('state.charge.card')).toEqual([warning('state.charge.card')]);
    expect(read('state.charge')).toEqual([warning('state.charge')]);
    expect(read('state.inner.token')).toEqual([warning('state.inner.token')]);
    expect(read('state')).toEqual([warning('state')]);
    expect(read('state.order.details')).toEqual([
      `DSL_EXPRESSION_WARNING: This expression reads state.order.details, whose schema doesn't say what it holds, none or any, and ${around} a value marked sensitive that it may hold a copy of, so its span records it as ‹sensitive›`,
    ]);
    // Neither: what its Result describes, and a step without one, whose
    // value may take the shape of what it calls, which is checked at run time.
    expect(read('state.charge.id')).toEqual([]);
    expect(read('state.order.id')).toEqual([]);
    expect(read('state.plain.x')).toEqual([]);
  });

  it('warns of an expression that reads what the Result of the workflow a block calls marks sensitive', () => {
    const read = (expression: string) =>
      diagnostics(`Service
  Workflows
    Workflow(w)
      Result
        id: integer
        card: string
          sensitive = true
        resolver = {{ config }}
  Handlers
    Handler(h)
      Workflow(@w)
      Telemetry
        v = {{ ${expression} }}
      Responders
        Responder
          body = {{ workflow.id }}`);
    expect(read('workflow.card')).toEqual([
      'DSL_EXPRESSION_WARNING: This expression reads workflow.card, which is or holds a value marked sensitive, so its span records it as ‹sensitive›',
    ]);
    expect(read('workflow')).toHaveLength(1);
    expect(read('workflow.id')).toEqual([]);
  });

  it("warns of an expression whose reads can't be told where a workflow's Result marks a value sensitive", () => {
    expect(
      diagnostics(
        workflow(
          'Params\n  id: integer\nResult\n  token: string\n    sensitive = true\nTelemetry\n  v = {{ params partial }}',
        ),
      ),
    ).toEqual([
      "DSL_EXPRESSION_WARNING: What this expression reads can't be told, and Result holds a value marked sensitive, so its span records it as ‹sensitive›",
    ]);
  });

  it('warns where a name gives two types, where it can tell', () => {
    expect(
      traced(
        'order = {{ params.id }}\nwho = {{ params.name }}',
        'Step(s)\n  Telemetry\n    order = "3"\n    who = "{{ params.name }}"\nStep(t)\n  Telemetry\n    order = 4\n    who = {{ state.s }}',
      ),
    ).toEqual([
      "DSL_EXPRESSION_WARNING: The Telemetry value 'order' gives text here, and a number at <script>:14:9: a trace view finds a name by its type, so give it one type everywhere",
    ]);
  });
});

describe("listeners' Telemetry (DSL-140)", () => {
  // A service with a listener, whose Telemetry and whose route's are these.
  const listener = (traced: string, route = '') =>
    diagnostics(`Service
  Listeners
    Listener(api)
${indent(traced, 6)}
      Routes
        Route(order)
${route === '' ? '          Telemetry\n            id = {{ request.params.id }}' : indent(route, 10)}`);

  it('takes a Telemetry whose values read the request and the session', () => {
    expect(listener('Telemetry\n  client = {{ request.headers.x-client }}\n  rid = {{ session.requestId }}')).toEqual(
      [],
    );
  });

  it('refuses a value that reads a header that holds credentials, in any case, or all of them', () => {
    const refused = (reads: string) =>
      `DSL_NOT_ALLOWED: This expression reads ${reads}, which is or holds a header that holds credentials or a client's address, such as authorization: a Telemetry value never reads one, nor all of request.headers, so name another header, such as x-request-id`;
    expect(listener('Telemetry\n  auth = {{ request.headers.Authorization }}')).toEqual([
      refused('request.headers.Authorization'),
    ]);
    expect(listener('Telemetry\n  all = {{ request.headers }}\n  whole = {{ request }}')).toEqual([
      refused('request.headers'),
      refused('request'),
    ]);
    expect(listener('', 'Telemetry\n  key = {{ request.headers.X-API-KEY }}')).toEqual([
      refused('request.headers.X-API-KEY'),
    ]);
    // A method of its value, as authorization.trim() reads it.
    expect(listener('Telemetry\n  auth = {{ request.headers.authorization.trim }}')).toEqual([
      refused('request.headers.authorization.trim'),
    ]);
  });

  it('refuses a value that reads a query parameter that holds credentials, in any case, or all of them', () => {
    const refused = (reads: string) =>
      `DSL_NOT_ALLOWED: This expression reads ${reads}, which is or holds a query parameter that holds credentials or a signature, such as token: a Telemetry value never reads one, nor all of request.query, so name another parameter, such as page`;
    expect(listener('Telemetry\n  token = {{ request.query.token }}')).toEqual([refused('request.query.token')]);
    expect(listener('', 'Telemetry\n  at = {{ request.query.Access_Token }}')).toEqual([
      refused('request.query.Access_Token'),
    ]);
    expect(listener('Telemetry\n  all = {{ request.query }}')).toEqual([refused('request.query')]);
    // A method of its value, as token.slice(0, 4) reads it.
    expect(listener('Telemetry\n  start = {{ request.query.token.slice }}')).toEqual([
      refused('request.query.token.slice'),
    ]);
    // What holds the headers and the query is refused once, for its headers.
    expect(listener('Telemetry\n  whole = {{ request }}')).toHaveLength(1);
    expect(listener('Telemetry\n  page = {{ request.query.page }}')).toEqual([]);
  });

  it("refuses a value whose reads can't be told, which may read a header or a query parameter", () => {
    const refused = (paths: string) =>
      `DSL_NOT_ALLOWED: What this expression reads can't be told, as inside a template's section, so it may read what holds credentials at ${paths}, and its span would record it as REDACTED: read each value where it can be told, such as outside a section`;
    expect(listener('Telemetry\n  id = {{ request.params.id partial }}')).toEqual([
      refused('request.headers, request.query'),
    ]);
    expect(listener('', 'Telemetry\n  id = {{ request.params.id partial }}')).toEqual([
      refused('request.headers, request.query, request.cookies'),
    ]);
  });

  it('refuses a value that reads where every value holds credentials, such as a cookie, or all of them', () => {
    const refused = (reads: string) =>
      `DSL_NOT_ALLOWED: This expression reads ${reads}, which is or holds a value that holds credentials, such as a cookie: a Telemetry value never reads one at request.cookies, nor all of them`;
    const route = (read: string) => listener('', `Telemetry\n  v = {{ ${read} }}`);
    expect(route('request.cookies.session')).toEqual([refused('request.cookies.session')]);
    expect(route('request.cookies.session.trim')).toEqual([refused('request.cookies.session.trim')]);
    expect(route('request.cookies')).toEqual([refused('request.cookies')]);
    // What holds them is refused once, for its headers.
    expect(route('request')).toHaveLength(1);
    expect(route('request.params.id')).toEqual([]);
  });

  it("refuses what it refuses of a workflow's on a listener's and a route's: vars, out of scope or not", () => {
    expect(listener('', 'Telemetry\n  token = {{ vars.token }}')).toEqual([
      'DSL_NOT_ALLOWED: A Telemetry value never reads vars, which holds what a script keeps of an event, such as a token: name what identifies the work instead',
    ]);
  });
});

describe('the old traced (DSL-141)', () => {
  // The diagnostics of a service whose listener and route write these, with
  // their fixes, as their titles and edits.
  const old = (listener: string, route = 'Telemetry\n  id = {{ request.params.id }}') =>
    validator
      .validate(
        parse(`Service
  Listeners
    Listener(api)
${indent(listener, 6)}
      Routes
        Route(order)
${indent(route, 10)}`),
      )
      .map(({ code, message, fixes }) => ({
        code,
        message,
        fixes: (fixes ?? []).map(({ title, edits }) => ({
          title,
          edits: edits.map(({ location, text }) => ({
            from: [location.line, location.column],
            to: [location.end?.line, location.end?.column],
            text,
          })),
        })),
      }));
  const renamed = (owner: string, line: number, column: number) => ({
    code: 'DSL_UNKNOWN_ATTRIBUTE',
    message: `${owner} has no 'traced': it is now written Telemetry, a block of Tessere's, as Session is, with the same values below it`,
    fixes: [
      { title: "Change to 'Telemetry'", edits: [{ from: [line, column], to: [line, column + 6], text: 'Telemetry' }] },
    ],
  });
  const removed = (from: number, to: number) => ({
    code: 'DSL_UNKNOWN_ATTRIBUTE',
    message:
      "Listener has no 'traced': its span no longer names the session's values, since every span of its run holds them all, as tessere.session.<name>. Remove it",
    fixes: [{ title: "Remove 'traced'", edits: [{ from: [from, 0], to: [to, 0], text: '' }] }],
  });

  it('refuses a map, and renames its line to Telemetry, an empty one too', () => {
    expect(old('traced\n  rid = {{ session.requestId }}', 'traced\n  id = {{ request.params.id }}')).toEqual([
      renamed('Listener', 3, 6),
      renamed('Route', 7, 10),
    ]);
    expect(old('traced')).toEqual([renamed('Listener', 3, 6)]);
  });

  it('refuses a list, and deletes it with its items', () => {
    expect(old('traced = ["requestId"]')).toEqual([removed(3, 4)]);
    expect(old('traced\n  - "requestId"\n  - "tenant"')).toEqual([removed(3, 6)]);
  });

  it("leaves a type's own traced, and one of a type that takes no Telemetry, to the other checks", () => {
    const own = new Validator(
      [
        completeManifest(
          {
            types: {
              Service: {
                kind: 'service',
                id: 'none',
                span: true,
                schema: { type: 'object', additionalProperties: false, properties: { traced: { type: 'boolean' } } },
              },
            },
          },
          '@acme/own',
        ),
      ],
      engines,
      'Service',
    );
    expect(own.validate(parse('Service\n  traced = true'))).toEqual([]);
    expect(diagnostics('Service\n  traced = true')).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: Service has no 'traced'. Available: Schemas, Workflows, Handlers, Listeners",
    ]);
  });

  it('refuses it on a type that takes other attributes too', () => {
    expect(diagnostics(workflow('Steps\n  Step(s)\n    traced\n      n = 1'))).toEqual([
      "DSL_UNKNOWN_ATTRIBUTE: Step has no 'traced': it is now written Telemetry, a block of Tessere's, as Session is, with the same values below it",
    ]);
  });
});
