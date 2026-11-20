import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver } from '@tessere/core';
import type { Manifest, ManifestSchema } from '@tessere/manifest';
import type { Node } from './Node';
import { Parser } from './Parser';
import { ParserLoader } from './ParserLoader';
import { Validator } from './Validator';

const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      check(source: string): ExpressionCheck {
        const reads = source.split(/\s+/).filter((part) => part !== '');
        return {
          errors: [],
          warnings: [],
          reads,
          readsComplete: true,
          deterministic: true,
        };
      },
      compile(): IResolver {
        throw new Error('not used');
      },
    },
  },
};

const component = (kind: string): ManifestSchema => ({
  'x-tessere': { component: { kind } },
});

const collection = (kind: string, more = {}): ManifestSchema => ({
  type: 'array',
  items: component(kind),
  ...more,
});

const manifest: Manifest = {
  $defs: {
    shared: { type: 'integer', maximum: 3 },
    chained: { $ref: '#/$defs/shared' },
    tree: {
      type: 'object',
      properties: { child: { $ref: '#/$defs/tree' }, leaf: { type: 'string' } },
      additionalProperties: false,
    },
  },
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        type: 'object',
        required: ['title'],
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          count: { type: 'integer', minimum: 1, maximum: 5 },
          ratio: { type: 'number' },
          flag: { type: 'boolean' },
          nothing: { type: 'null' },
          either: { type: ['string', 'null'] },
          mode: { enum: ['a', 'b'] },
          fixed: { const: 'x' },
          shape: { enum: [{ a: 1 }] },
          code: { type: 'string', minLength: 2, maxLength: 3 },
          upper: { type: 'string', pattern: '^[A-Z]+$' },
          site: { type: 'string', format: 'uri' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 2,
          },
          info: {
            type: 'object',
            required: ['name'],
            additionalProperties: false,
            properties: { name: { type: 'string' } },
          },
          free: {},
          linked: { $ref: '#/$defs/chained' },
          overridden: {
            $ref: '#/$defs/shared',
            'x-tessere': { expression: 'runtime' },
          },
          tree: { $ref: '#/$defs/tree' },
          later: { type: 'integer', 'x-tessere': { expression: 'runtime' } },
          text: { type: 'string', 'x-tessere': { expression: 'runtime' } },
          secret: { 'x-tessere': { placeholders: true } },
          target: { 'x-tessere': { reference: 'item' } },
          Data: {
            type: 'object',
            required: ['port'],
            additionalProperties: false,
            properties: { port: { type: 'integer' } },
          },
          Comp: component('comp'),
          Any: { type: 'object' },
          Items: collection('item', { minItems: 1, maxItems: 2 }),
          Others: collection('other'),
          Flows: collection('flow'),
          Handlers: collection('handler'),
          Shadow: collection('shadow'),
        },
      },
    },
    Comp: { kind: 'comp', id: 'none', schema: { type: 'object' } },
    Item: { kind: 'item', id: 'required', schema: { type: 'object' } },
    Maybe: { kind: 'item', id: 'optional', schema: { type: 'object' } },
    Other: { kind: 'other', id: 'none', schema: { type: 'object' } },
    Flow: {
      kind: 'flow',
      id: 'required',
      schema: {
        type: 'object',
        properties: {
          Params: { 'x-tessere': { schema: true } },
          Steps: { type: 'array', items: component('field') },
          // Ids anywhere inside Trees must differ; inside Forests, only
          // those side by side.
          Trees: collection('tree', { 'x-tessere': { uniqueIds: true } }),
          Forests: collection('tree'),
        },
      },
      types: {
        Field: {
          kind: 'field',
          id: 'required',
          schema: { type: 'object' },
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
          flow: { 'x-tessere': { reference: 'flow' } },
          params: {
            type: 'object',
            additionalProperties: { 'x-tessere': { expression: 'runtime' } },
            'x-tessere': {
              keysOf: { reference: 'flow', schema: 'Params' },
            },
          },
        },
      },
    },
    ShadowOuter: {
      kind: 'shadow',
      id: 'none',
      schema: {
        type: 'object',
        properties: {
          Inner: component('shadow-inner'),
          Nested: { 'x-tessere': { component: { kind: 'x' } } },
        },
      },
      types: {
        // Hides the top-level Item, so a block here finds this one.
        Item: { kind: 'nested', id: 'none', schema: { type: 'object' } },
        Inner: { kind: 'shadow-inner', id: 'none', schema: { type: 'object' } },
      },
    },
    Nested: { kind: 'x', id: 'none', schema: { type: 'object' } },
    Tree: {
      kind: 'tree',
      id: 'optional',
      schema: {
        type: 'object',
        properties: { Branches: collection('tree') },
      },
    },
  },
};

const validator = new Validator([manifest], engines, 'Project');

function diagnostics(source: string): string[] {
  const [root] = new Parser(source, engines).parse();
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  return validator.validate(root).map(({ code, message }) => `${code}: ${message}`);
}

function rootOf(root: Node | undefined): Node {
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  return root;
}

// A valid project with `body` added to it, unless `body` sets the title itself.
function project(body: string): string {
  const title = /^title\b/.test(body) ? '' : 'title = "t"';
  return `Project {\n  ${title}\n  ${body}\n}`;
}

function check(body: string): string[] {
  return diagnostics(project(body));
}

describe('types', () => {
  it('accepts a script that matches its manifests', () => {
    expect(check('Items [\n Item(a) {}\n]')).toEqual([]);
  });

  it('rejects a root block of another type', () => {
    expect(diagnostics('Comp {}')).toEqual(['DSL_UNKNOWN_TYPE: The root block must be Project, not Comp']);
  });

  it('rejects an unknown type and lists what is accepted', () => {
    expect(check('Items [\n Nope(a) {}\n]')).toEqual([
      "DSL_UNKNOWN_TYPE: Unknown type 'Nope'. Accepted here: Item, Maybe",
    ]);
  });

  it('rejects a type of a kind the collection does not accept', () => {
    expect(check('Items [\n Other {}\n]')).toEqual([
      'DSL_TYPE_NOT_ACCEPTED: Other is not accepted here. Accepted here: Item, Maybe',
    ]);
  });

  it('finds nested types of the enclosing block first', () => {
    expect(check('Flows [\n Flow(f) {\n Steps [\n Field(a) {}\n]\n}\n]\nHandlers []')).toEqual([]);
  });

  it('does not find a nested type outside its parent', () => {
    expect(check('Others [\n Field(a) {}\n]')[0]).toContain('Unknown type');
  });

  it('does not reach a type further out when a nearer one hides it', () => {
    const shadow: Manifest = {
      types: {
        Project: {
          kind: 'project',
          id: 'none',
          schema: { properties: { A: collection('outer') } },
        },
        Holder: {
          kind: 'outer',
          id: 'none',
          schema: { properties: { B: collection('top') } },
          types: { Top: { kind: 'nested', id: 'none', schema: {} } },
        },
        Top: { kind: 'top', id: 'none', schema: {} },
      },
    };
    const [root] = new Parser('Project {\n A [\n Holder {\n B [\n Top {}\n]\n}\n]\n}').parse();
    expect(
      new Validator([shadow], engines, 'Project')
        .validate(rootOf(root))
        .map(({ code, message }) => `${code}: ${message}`),
    ).toEqual(['DSL_TYPE_NOT_ACCEPTED: Top is not accepted here. Accepted here: none']);
  });

  it('reports only the unknown type, not what is inside it', () => {
    expect(check('Items [\n Nope(a) {\n v = {{ anything }}\n x = %env(A)%\n}\n]')).toEqual([
      "DSL_UNKNOWN_TYPE: Unknown type 'Nope'. Accepted here: Item, Maybe",
    ]);
  });

  it('still checks references and config keys inside an unknown type', () => {
    expect(check('Items [\n Nope(a) {\n v = {{ config.x }}\n t = @z\n}\n]')).toEqual([
      "DSL_UNKNOWN_TYPE: Unknown type 'Nope'. Accepted here: Item, Maybe",
      "DSL_UNKNOWN_CONFIG_KEY: 'config.x' is not defined in Config. Defined: none",
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'z'. Available: a",
    ]);
  });
});

describe('ids', () => {
  it('rejects a block that needs an id and has none', () => {
    expect(check('Items [\n Item {}\n]')).toEqual(['DSL_ID_REQUIRED: Item needs an id, as in Item(my-id) { ... }']);
  });

  it('rejects an id on a type that takes none', () => {
    expect(check('Others [\n Other(a) {}\n]')).toEqual(['DSL_ID_REQUIRED: Other does not take an id']);
  });

  it('rejects an id on the root block', () => {
    expect(diagnostics('Project(a) {\n title = "t"\n}')).toEqual(['DSL_ID_REQUIRED: Project does not take an id']);
  });

  it.each(['Maybe {}', 'Maybe(a) {}'])('allows %s when optional', (block) => {
    expect(check(`Items [\n ${block}\n]`)).toEqual([]);
  });

  it('rejects an id on a data child', () => {
    expect(check('Data(a) {\n port = 1\n}')).toEqual(['DSL_ID_REQUIRED: Data does not take an id']);
  });
});

describe('uniqueIds', () => {
  const flow = (collection: string, trees: string) =>
    check(`Flows [\n Flow(f) {\n ${collection} [\n ${trees}\n ]\n }\n]`);

  it('rejects an id used again anywhere inside the collection', () => {
    expect(
      flow(
        'Trees',
        'Tree(a) {\n Branches [\n Tree(b) {}\n Tree {\n Branches [\n Tree(a) {}\n ]\n }\n ]\n }\n Tree(c) {\n Branches [\n Tree(b) {}\n ]\n }',
      ),
    ).toEqual([
      "DSL_DUPLICATE_ID: The id 'a' is already used by another definition",
      "DSL_DUPLICATE_ID: The id 'b' is already used by another definition",
    ]);
  });

  it('reports blocks side by side with the same id once', () => {
    expect(flow('Trees', 'Tree(a) {\n Branches [\n Tree(b) {}\n Tree(b) {}\n ]\n }')).toEqual([
      "DSL_DUPLICATE_ID: The id 'b' is already used by another definition",
    ]);
  });

  it('checks only blocks side by side in a collection without it', () => {
    expect(flow('Forests', 'Tree(a) {\n Branches [\n Tree(a) {}\n ]\n }')).toEqual([]);
  });

  it('accepts ids that differ at every depth', () => {
    expect(
      flow('Trees', 'Tree(a) {\n Branches [\n Tree(b) {}\n Tree {\n Branches [\n Tree(c) {}\n ]\n }\n ]\n }'),
    ).toEqual([]);
  });
});

describe('entries', () => {
  it('rejects an attribute that is not declared', () => {
    expect(check('nope = 1')[0]).toMatch(/^DSL_UNKNOWN_ATTRIBUTE: Project has no 'nope'\. Available: title, count/);
  });

  it('rejects a child that is not declared, and nothing inside it', () => {
    expect(check('Nope {\n a = {{ x }}\n}')).toHaveLength(1);
  });

  it('rejects a collection that is not declared, and nothing inside it', () => {
    expect(check('Nope [\n Mystery(a) {}\n]')).toHaveLength(1);
  });

  it('rejects a missing required attribute', () => {
    expect(diagnostics('Project {}')).toEqual(["DSL_MISSING_REQUIRED: Project is missing 'title'"]);
  });

  it('rejects a missing required entry of a data child', () => {
    expect(check('Data {}')).toEqual(["DSL_MISSING_REQUIRED: Data is missing 'port'"]);
  });

  it('allows undeclared entries when the schema allows them', () => {
    expect(check('Comp {\n anything = 1\n}')).toEqual([]);
  });

  it('allows entries of a data child without additionalProperties', () => {
    expect(check('Any {\n anything = 1\n}')).toEqual([]);
  });

  it.each([
    ['Items = 1', "'Items' must be written as Items [ ... ]"],
    ['Comp = 1', "'Comp' must be written as Comp { ... }"],
    ['Items {\n}', "'Items' must be written as Items [ ... ]"],
    ['Comp [\n]', "'Comp' must be written as Comp { ... }"],
    ['Data [\n]', "'Data' must be written as Data { ... }"],
    ['title {\n}', "'title' must be written as title = ..."],
    ['title [\n]', "'title' must be written as title = ..."],
  ])('rejects %j written in the wrong form', (source, message) => {
    expect(check(source)).toContain(`DSL_UNKNOWN_ATTRIBUTE: ${message}`);
  });

  it('rejects a block inside a data child', () => {
    expect(check('Any {\n Inner {\n a = {{ x }}\n}\n}')).toEqual([
      'DSL_UNKNOWN_ATTRIBUTE: Any holds only attributes, so it cannot contain Inner { ... }',
    ]);
  });

  it('rejects a collection inside a data child', () => {
    expect(check('Any {\n Inner [\n]\n}')).toEqual([
      'DSL_UNKNOWN_ATTRIBUTE: Any holds only attributes, so it cannot contain Inner [ ... ]',
    ]);
  });

  it.each([['count = 1\ncount = 2'], ['Comp {\n}\nComp {\n}'], ['Items [\n Item(a) {}\n]\nItems [\n Item(b) {}\n]']])(
    'rejects a name used twice in a block: %j',
    (source) => {
      expect(check(source)).toContain(
        `DSL_DUPLICATE_NAME: '${source.split(/[ \n]/)[0] ?? ''}' appears more than once in Project`,
      );
    },
  );

  it('rejects a key used twice in an object', () => {
    expect(check('free = {\n a = 1\n a = 2\n}')).toEqual(["DSL_DUPLICATE_NAME: 'a' appears more than once in 'free'"]);
  });

  it('treats a quoted key and the same key unquoted as one key', () => {
    expect(check('free = {\n a = 1\n "a" = 2\n}')).toEqual([
      "DSL_DUPLICATE_NAME: 'a' appears more than once in 'free'",
    ]);
  });

  it('accepts quoted keys that start with $', () => {
    expect(check('free = {\n "$value" = 1\n "$ref" = 2\n}')).toEqual([]);
  });

  it.each([
    ['free = {\n "$__value__" = "expression"\n}'],
    ['free = [{\n "$__value__" = 1\n}]'],
    ['free = {\n a = {\n  "$__value__" = 1\n }\n}'],
  ])('rejects the reserved key: %j', (source) => {
    expect(check(source)).toEqual(["DSL_NOT_ALLOWED: '$__value__' is reserved by Tessere and cannot be used as a key"]);
  });

  it('rejects too few entries in a collection', () => {
    expect(check('Items [\n]')).toEqual(["DSL_INVALID_VALUE: 'Items' needs at least 1 entry"]);
  });

  it('rejects too many entries in a collection', () => {
    expect(check('Items [\n Item(a) {}\n Item(b) {}\n Item(c) {}\n]')).toEqual([
      "DSL_INVALID_VALUE: 'Items' can have at most 2 entries",
    ]);
  });

  it('counts the blocks an import adds to a collection', async () => {
    const files: Record<string, string> = {
      'main.tess': project('Items [\n import "./a.tess"\n]'),
      'a.tess': 'Item(a) {}\nItem(b) {}\nItem(c) {}',
    };
    const [root] = await new ParserLoader((path) => Promise.resolve(files[path] ?? '')).load('main.tess');
    expect(validator.validate(rootOf(root)).map(({ code }) => code)).toEqual(['DSL_INVALID_VALUE']);
  });
});

describe('values', () => {
  it.each([
    ['title = "a"'],
    ["title = 'a'"],
    ['count = 1'],
    ['count = 5'],
    ['count = 2e0'],
    ['count = 0x3'],
    ['ratio = 1.5'],
    ['ratio = -2'],
    ['ratio = -1.5'],
    ['ratio = -2e3'],
    ['ratio = 1'],
    ['flag = true'],
    ['nothing = null'],
    ['either = null'],
    ['either = "a"'],
    ['mode = "a"'],
    ["mode = 'b'"],
    ['fixed = "x"'],
    ['shape = { a = 1 }'],
    ['code = "abc"'],
    ['code = "\\x61\\x62"'],
    ['upper = "ABC"'],
    ['site = "not a uri"'],
    ['tags = ["a"]'],
    ['tags = ["a", "b"]'],
    ['info = { name = "a" }'],
    ['free = { anything = [1, { b = null }] }'],
    ['free = 1'],
  ])('accepts %s', (source) => {
    expect(check(source)).toEqual([]);
  });

  it.each([
    ['count = "1"', "'count' must be of type integer, not string"],
    ['count = 1.5', "'count' must be of type integer, not number"],
    ['count = 0', "'count' must be at least 1"],
    ['count = -1', "'count' must be at least 1"],
    ['count = 6', "'count' must be at most 5"],
    ['ratio = "a"', "'ratio' must be of type number, not string"],
    ['flag = "true"', "'flag' must be of type boolean, not string"],
    ['nothing = 1', "'nothing' must be of type null, not number"],
    ['either = 1', "'either' must be of type string or null, not number"],
    ['title = null', "'title' must be of type string, not null"],
    ['title = [1]', "'title' must be of type string, not array"],
    ['title = { a = 1 }', "'title' must be of type string, not object"],
    ['mode = "c"', '\'mode\' must be one of "a", "b"'],
    ['fixed = "y"', '\'fixed\' must be "x"'],
    ['shape = { a = 2 }', '\'shape\' must be one of {"a":1}'],
    ['code = "a"', "'code' must be at least 2 characters long"],
    ['code = "abcd"', "'code' must be at most 3 characters long"],
    ['upper = "a"', "'upper' must match ^[A-Z]+$"],
    ['tags = []', "'tags' needs at least 1 items"],
    ['tags = ["a", "b", "c"]', "'tags' can have at most 2 items"],
    ['tags = [1]', "'tags[0]' must be of type string, not number"],
    ['info = 1', "'info' must be of type object, not number"],
  ])('rejects %s', (source, message) => {
    expect(check(source)).toEqual([`DSL_INVALID_VALUE: ${message}`]);
  });

  it('rejects a missing key of an object', () => {
    expect(check('info = {\n other = 1\n}')).toEqual([
      "DSL_MISSING_REQUIRED: 'info' is missing 'name'",
      "DSL_INVALID_VALUE: 'info' has no 'other'. Available: name",
    ]);
  });

  it('names nested values', () => {
    expect(check('info = {\n name = 1\n}')).toEqual([
      "DSL_INVALID_VALUE: 'info.name' must be of type string, not number",
    ]);
  });

  it('points at the attribute', () => {
    const [root] = new Parser(project('count = 9'), engines).parse();
    expect(validator.validate(rootOf(root))[0]?.location).toMatchObject({
      line: 2,
      column: 2,
    });
  });

  it('points at the key of a nested value', () => {
    const [root] = new Parser(project('info = {\n    name = 1\n  }'), engines).parse();
    expect(validator.validate(rootOf(root))[0]?.location).toMatchObject({
      line: 3,
      column: 4,
    });
  });

  it('checks the type of an expression only when it runs', () => {
    expect(check('later = {{ config }}')).toEqual([]);
  });

  it('treats a template as a string', () => {
    expect(check('text = "a {{ config }}"')).toEqual([]);
    expect(check('later = "a {{ config }}"')).toEqual([
      "DSL_INVALID_VALUE: 'later' must be of type integer, not string",
    ]);
  });
});

describe('where expressions, placeholders and references are allowed', () => {
  it('rejects an expression where the schema does not permit one', () => {
    expect(check('title = {{ config }}')).toEqual(["DSL_NOT_ALLOWED: An expression is not allowed in 'title'"]);
  });

  it('rejects a template where the schema does not permit one', () => {
    expect(check('title = "a {{ config }}"')).toEqual(["DSL_NOT_ALLOWED: An expression is not allowed in 'title'"]);
  });

  it('allows a literal {{ in a string where expressions are not permitted', () => {
    expect(check('title = "a \\{{ b }}"')).toEqual([]);
  });

  it('rejects an expression nested in a value that does not permit one', () => {
    expect(check('free = { a = [{{ config }}] }')).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'free.a[0]'",
    ]);
  });

  it('does not check the names in an expression that is not allowed', () => {
    expect(check('title = {{ nope }}')).toHaveLength(1);
  });

  it('allows a placeholder where the schema permits one', () => {
    expect(check('secret = %env(A)%')).toEqual([]);
    expect(check('secret = %secret(A)%')).toEqual([]);
  });

  it.each(['%env(A)%', '%secret(A)%'])('rejects %s where the schema does not permit one', (source) => {
    expect(check(`title = ${source}`)).toEqual([
      "DSL_NOT_ALLOWED: A placeholder is not allowed in 'title'. Set it in Config and read it with {{ config.name }}",
    ]);
  });

  it('rejects a reference where the schema does not declare one', () => {
    expect(check('title = @a')).toEqual(["DSL_NOT_ALLOWED: A reference is not allowed in 'title'"]);
  });

  it('rejects anything but a reference where one is declared', () => {
    expect(check('target = "a"')).toEqual(["DSL_INVALID_VALUE: 'target' must be a reference, as in @my-id"]);
  });

  it('accepts a reference where one is declared', () => {
    expect(check('target = @a\nItems [\n Item(a) {}\n]')).toEqual([]);
  });
});

describe('keysOf', () => {
  // A handler of the flow `f`, whose Params have these properties, each with
  // these entries, all of them required unless named in `optional`.
  function handler(params: string, properties: Record<string, string[]>, optional: string[] = []): string {
    const blocks = Object.entries(properties).map(
      ([name, entries]) => `Property(${name}) {
              ${[...entries, ...(optional.includes(name) ? [] : ['required = true'])].join('\n              ')}
            }`,
    );
    return project(`Flows [
      Flow(f) {
        Params {
          Properties [
            ${blocks.join('\n            ')}
          ]
        }
      }
    ]
    Handlers [
      Handler(h) {
        flow = @f
        ${params}
      }
    ]`);
  }

  const one = { a: ['type = "string"'] };

  it('accepts exactly the parameters the schema declares', () => {
    expect(diagnostics(handler('params = {\n a = "x"\n}', one))).toEqual([]);
    expect(diagnostics(handler('params = {\n a = {{ config }}\n}', one))).toEqual([]);
  });

  it('rejects a key the schema does not declare', () => {
    expect(diagnostics(handler('params = {\n a = "x"\n b = 2\n}', one))).toEqual([
      "DSL_INVALID_VALUE: 'b' is not one of the Params of @f. Available: a",
    ]);
  });

  it('rejects a missing required key', () => {
    expect(diagnostics(handler('params = {\n a = "x"\n}', { ...one, c: ['type = "string"'] }))).toEqual([
      "DSL_MISSING_REQUIRED: 'c' is required by the Params of @f",
    ]);
  });

  it('rejects missing keys when the object is left out altogether', () => {
    expect(diagnostics(handler('', one))).toEqual(["DSL_MISSING_REQUIRED: 'a' is required by the Params of @f"]);
  });

  it('does not require a key that is optional, or has a default', () => {
    expect(diagnostics(handler('params = {\n a = "x"\n}', { ...one, c: ['type = "string"'] }, ['c']))).toEqual([]);
    expect(
      diagnostics(handler('params = {\n a = "x"\n}', { ...one, c: ['type = "integer"', 'default = 1'] }, ['c'])),
    ).toEqual([]);
  });

  it('checks values written as literals against their parameters, at any depth', () => {
    const typed = {
      a: ['type = "string"'],
      n: ['type = "integer"', 'minimum = 1'],
      country: ['enum = ["NL", "DE"]'],
    };
    expect(diagnostics(handler('params = {\n a = 1\n n = 0\n country = "BE"\n}', typed))).toEqual([
      "DSL_INVALID_VALUE: 'params.a' must be a string",
      "DSL_INVALID_VALUE: 'params.n' must be at least 1",
      "DSL_INVALID_VALUE: 'params.country' must be one of NL, DE",
    ]);
    // A template gives text, which is checked against what the parameter takes.
    expect(diagnostics(handler('params = {\n a = "x"\n n = "{{ config }}"\n country = "NL"\n}', typed))).toEqual([
      "DSL_INVALID_VALUE: 'params.n' is text, but must be an integer",
    ]);
  });

  it('checks the keys of nested objects, and the items of lists and the values of maps', () => {
    const nested = {
      address: ['Properties [\n Property(city) {\n type = "string"\n required = true\n }\n ]'],
      tags: ['Items {\n type = "string"\n }'],
      rates: ['Values {\n type = "number"\n }'],
    };
    const given = `params = {
      address = {
        town = "Utrecht"
      }
      tags = ["a", 1]
      rates = {
        NL = "high"
      }
    }`;
    expect(diagnostics(handler(given, nested))).toEqual([
      "DSL_INVALID_VALUE: 'address.town' is not a property of the Params of @f. Available: city",
      "DSL_MISSING_REQUIRED: 'address.city' is required by the Params of @f",
      "DSL_INVALID_VALUE: 'params.tags[1]' must be a string",
      "DSL_INVALID_VALUE: 'params.rates.NL' must be a number",
    ]);
  });

  it('checks a value written whole against parameters that are not an object', () => {
    const source = (params: string, type: string) =>
      project(`Flows [
      Flow(f) {
        Params {
          type = "${type}"
        }
      }
    ]
    Handlers [
      Handler(h) {
        flow = @f
        ${params}
      }
    ]`);
    expect(diagnostics(source('params = {\n a = 1\n}', 'string'))).toEqual([
      "DSL_INVALID_VALUE: 'params' must be a string",
    ]);
    expect(diagnostics(source('', 'string'))).toEqual([]);
  });

  it('rejects every key for a definition without the schema, which takes no parameters', () => {
    const source = project(`Flows [
      Flow(f) {}
    ]
    Handlers [
      Handler(h) {
        flow = @f
        params = {
          a = 1
        }
      }
    ]`);
    expect(diagnostics(source)).toEqual(["DSL_INVALID_VALUE: 'a' is not a parameter of @f, which takes none"]);
  });

  it('does not compare keys when the reference did not resolve', () => {
    const source = project(`Handlers [
      Handler(h) {
        flow = @missing
        params = {
          a = 1
        }
      }
    ]`);
    expect(diagnostics(source)).toEqual([
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'missing'. Available: none",
    ]);
  });
});

describe('$ref', () => {
  it('follows a reference, through another', () => {
    expect(check('linked = 3')).toEqual([]);
    expect(check('linked = 4')).toEqual(["DSL_INVALID_VALUE: 'linked' must be at most 3"]);
  });

  it('keeps the keywords written next to it', () => {
    expect(check('overridden = {{ config }}')).toEqual([]);
    expect(check('overridden = 4')).toEqual(["DSL_INVALID_VALUE: 'overridden' must be at most 3"]);
  });

  it('follows a schema that refers to itself', () => {
    expect(check('tree = {\n child = {\n leaf = "a"\n}\n}')).toEqual([]);
    expect(check('tree = {\n child = {\n leaf = 1\n}\n}')).toEqual([
      "DSL_INVALID_VALUE: 'tree.child.leaf' must be of type string, not number",
    ]);
  });
});
