import { describe, expect, it } from '@jest/globals';
import {
  EnvPlaceholder,
  Expression,
  FilePlaceholder,
  IdReference,
  ListValue,
  NodeKind,
  ObjectValue,
  SecretPlaceholder,
} from './Node';
import type { AttributeValue, Node } from './Node';
import { Parser } from './Parser';
import { Tokenizer, TokenType, UnexpectedTokenException } from './Tokenizer';

function parse(source: string) {
  return new Parser(source).parse();
}

function parseValue(source: string): AttributeValue | undefined {
  return parse(`Project
  value = ${source}`)[0]?.attributes[0]?.value;
}

// The value of `value`, written alone on its line with these lines below it.
function parseNested(lines: string): AttributeValue | undefined {
  const below = lines
    .split('\n')
    .map((line) => (line === '' ? line : `    ${line}`))
    .join('\n');
  return parse(`Project
  value
${below}`)[0]?.attributes[0]?.value;
}

describe('Parser blocks', () => {
  it('parses instances with and without ids', () => {
    expect(
      parse(`Person
  name = "John"
Person(john)
  name = "John"
  age = 30`),
    ).toMatchObject([
      {
        kind: NodeKind.Instance,
        name: 'Person',
        id: null,
        attributes: [{ name: 'name', value: '"John"' }],
      },
      {
        kind: NodeKind.Instance,
        name: 'Person',
        id: 'john',
        attributes: [
          { name: 'name', value: '"John"' },
          { name: 'age', value: '30' },
        ],
      },
    ]);
  });

  it('parses a CRLF document', () => {
    expect(parse('Person(john)\r\n  name = "John"\r\n')).toMatchObject([
      {
        kind: NodeKind.Instance,
        name: 'Person',
        id: 'john',
        attributes: [{ name: 'name', value: '"John"' }],
      },
    ]);
  });

  it('preserves string, numeric and boolean literals', () => {
    expect(
      parse(`Settings(settings)
  title = "My App"
  description = 'A simple application'
  count = 42
  ratio = 3.14
  enabled = true`),
    ).toMatchObject([
      {
        attributes: [
          { name: 'title', value: '"My App"' },
          { name: 'description', value: "'A simple application'" },
          { name: 'count', value: '42' },
          { name: 'ratio', value: '3.14' },
          { name: 'enabled', value: 'true' },
        ],
      },
    ]);
  });

  it('parses deeply nested instances', () => {
    expect(
      parse(`Organization(org)
  name = "Tech Corp"
  Department(engineering)
    Team(backend)
      Employee(dev1)
        name = "Developer One"

      Employee(dev2)
        name = "Developer Two"`),
    ).toMatchObject([
      {
        name: 'Organization',
        id: 'org',
        attributes: [{ name: 'name', value: '"Tech Corp"' }],
        children: [
          {
            name: 'Department',
            children: [
              {
                name: 'Team',
                children: [
                  { kind: NodeKind.Instance, name: 'Employee', id: 'dev1' },
                  { kind: NodeKind.Instance, name: 'Employee', id: 'dev2' },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });

  it('reads a block with nothing below it as one without entries', () => {
    expect(parse('Foo\n  Bar\nBaz(b)')).toMatchObject([
      { name: 'Foo', children: [{ name: 'Bar', attributes: [], children: [], hasBody: true }] },
      { name: 'Baz', id: 'b', attributes: [], children: [] },
    ]);
  });

  it.each(['', '   \n  \t  \n  '])('parses empty or whitespace-only input', (source) => {
    expect(parse(source)).toEqual([]);
  });

  it('ignores comments', () => {
    expect(
      parse(`// This is a comment
/* Multi-line
   comment */
Person(john)
  // Another comment
  name = "John" // inline comment`),
    ).toMatchObject([{ kind: NodeKind.Instance, name: 'Person', id: 'john' }]);
  });

  it.each([
    'Person(john\n  name = "John"',
    'Component("string-id")',
    "Service('single-quoted')",
    'Foo\n  a b',
    'Foo {',
    'Foo\n  a =\n    1',
  ])('rejects invalid syntax: %s', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
  });

  it('asks for a value on the line of its name', () => {
    expect(() => parse('Foo\n  a =\n  b = 1')).toThrow('Expected a value after =: write it on the same line');
  });
});

describe('Parser indentation', () => {
  it('reads the entries of a block from the lines below it, two spaces deeper, up to a line indented less', () => {
    expect(parse('A\n  B\n    x = 1\n  y = 2\nC\n\nD')).toMatchObject([
      { name: 'A', attributes: [{ name: 'y' }], children: [{ name: 'B', attributes: [{ name: 'x' }] }] },
      { name: 'C' },
      { name: 'D' },
    ]);
  });

  it('does not count blank lines and comment lines, however they are indented', () => {
    expect(
      parse('Foo\n\n      // a comment\n  a = 1\n// another\n\n  b = 2\n   /* a\n  block */\n  c = 3'),
    ).toMatchObject([{ attributes: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }]);
  });

  it('lets an expression and a list of values span lines, whatever their indentation', () => {
    expect(parse('Foo\n  a = {{\nreturn 1\n        }}\n  b = [1,\n2]\n  c = 3')).toMatchObject([
      {
        attributes: [
          { name: 'a', value: { source: 'return 1' } },
          { name: 'b', value: { items: ['1', '2'] } },
          { name: 'c' },
        ],
      },
    ]);
  });

  it.each([
    ['Foo\n   a = 1', 'This line is indented by 3 spaces: each level of indentation is 2 spaces at line 2'],
    ['Foo\n\ta = 1', 'Indent with spaces, not tabs: each level of indentation is 2 spaces'],
    ['Foo\n    a = 1', 'This line is indented by 4 spaces, but the entries of Foo are indented by 2'],
    ['Foo(f)\n  A\n      a = 1', 'This line is indented by 6 spaces, but the entries of A are indented by 4'],
    ['  Foo', 'This line is indented by 2 spaces, but the entries of the file start at column 1'],
    ['Foo\n  a = 1\n    b = 2', 'A value written after = has nothing below it'],
    ['Foo {\n  a = 1\n}', 'Blocks and objects are written by indentation, without braces'],
    ['Foo\n  a = { b = 1 }', 'Blocks and objects are written by indentation, without braces'],
    ['Foo\n  a = 1 b = 2', "Unexpected 'b': each entry is on a line of its own"],
    ['Foo\n  a = 1, b = 2', "Unexpected ',': each entry is on a line of its own"],
    ['Foo\nBar }', 'Blocks and objects are written by indentation, without braces'],
  ])('rejects %j', (source, message) => {
    expect(() => parse(source)).toThrow(message);
  });
});

describe('Parser values', () => {
  it('keeps an expression unparsed', () => {
    const value = parseValue("{{ config.a === 'F' ? 'F' : 'B' }}");
    expect(value).toBeInstanceOf(Expression);
    expect(value).toMatchObject({ source: "config.a === 'F' ? 'F' : 'B'" });
  });

  it('keeps a multi-line expression', () => {
    expect(parseValue("{{\n  a.b = 'c'\n  d.e = 'f'\n}}")).toMatchObject({
      source: "a.b = 'c'\n  d.e = 'f'",
    });
  });

  it('distinguishes env and secret placeholders', () => {
    const env = parseValue('%env(MODE)%');
    const secret = parseValue('%secret(SECRET)%');
    expect(env).toBeInstanceOf(EnvPlaceholder);
    expect(env).toMatchObject({ name: 'MODE' });
    expect(secret).toBeInstanceOf(SecretPlaceholder);
    expect(secret).toMatchObject({ name: 'SECRET' });
  });

  it('records where a placeholder is', () => {
    expect(parseValue('%env(MODE)%')).toMatchObject({ location: { line: 1, column: 10 } });
    expect(parseValue('%secret(SECRET)%')).toMatchObject({ location: { line: 1, column: 10 } });
  });

  it.each([
    ['%env(PORT, "8080")%', 'PORT', '8080'],
    ["%env(A,'x')%", 'A', 'x'],
    ['%env(A , "a)%b" )%', 'A', 'a)%b'],
    ['%env(A, "a\\"b")%', 'A', 'a"b'],
    ['%env(A, "")%', 'A', ''],
    ['%env(A, "\\{{ x }}")%', 'A', '{{ x }}'],
  ])('parses the default of %s', (source, name, defaultValue) => {
    const value = parseValue(source);
    expect(value).toBeInstanceOf(EnvPlaceholder);
    expect(value).toMatchObject({ name, defaultValue });
  });

  it('writes a placeholder with its default as it reads it', () => {
    expect(String(parseValue('%env(A, "x")%'))).toBe('%env(A, "x")%');
    expect(String(parseValue('%env(A)%'))).toBe('%env(A)%');
  });

  it.each([
    ['%secret(A, "x")%', 'A secret cannot have a default'],
    ['%env(A, "{{ x }}")%', 'A default cannot contain an expression'],
    ['%env(A, 8080)%', 'The default of a placeholder must be a string'],
    ['%env(A, "x"', 'Expected )% to close the placeholder'],
    ['%env(A)', 'Expected )% to close the placeholder'],
  ])('rejects the placeholder %s', (source, message) => {
    expect(() => parseValue(source)).toThrow(message);
  });

  it.each([
    ['30__000', "Invalid number '30__000': an underscore can only separate two digits, as in 30_000"],
    ['30_', "Invalid number '30_': an underscore can only separate two digits, as in 30_000"],
    ['0x_FF', "Invalid number '0x_FF': an underscore can only separate two digits, as in 30_000"],
    ['1.5.2', "Invalid number '1.5.2'"],
    ['30abc', "Invalid number '30abc'"],
  ])('rejects the number %s', (source, message) => {
    expect(() => parseValue(source)).toThrow(message);
  });

  it('keeps a number with separators as it is written', () => {
    expect(parseValue('30_000')).toBe('30_000');
  });

  it('parses an id reference', () => {
    const value = parseValue('@my-workflow_2');
    expect(value).toBeInstanceOf(IdReference);
    expect(value).toMatchObject({ id: 'my-workflow_2' });
  });

  it('parses null, distinct from the string "null"', () => {
    expect(parseValue('null')).toBe('null');
    expect(parseValue('"null"')).toBe('"null"');
    expect(parseNested('a = null')).toMatchObject({ entries: [{ name: 'a', value: 'null' }] });
  });

  it('parses a string containing an expression as a template', () => {
    expect(parseValue('"Bearer {{ config.key }}"')).toMatchObject({
      raw: '"Bearer {{ config.key }}"',
      parts: ['Bearer ', { source: 'config.key', engine: null }],
    });
  });

  it.each([
    ['[]', []],
    ['["a", "b"]', ['"a"', '"b"']],
    ['["a",\n"b"]', ['"a"', '"b"']],
    ['[\n  "a",\n  "b"\n]', ['"a"', '"b"']],
    ['[1\n, 2]', ['1', '2']],
    ['[\n  1\n  ,\n\n  2\n\n]', ['1', '2']],
    ['[1, true]', ['1', 'true']],
    ['[null, 1]', ['null', '1']],
    ['[@a, @b-c]', [{ id: 'a' }, { id: 'b-c' }]],
  ])('parses the list %j', (source, items) => {
    const value = parseValue(source);
    expect(value).toBeInstanceOf(ListValue);
    expect(value).toMatchObject({ items });
  });

  it.each([
    ['', []],
    ['// only a comment', []],
    ['a = 1', ['a']],
    ['a = "x"\n\nb = "y"', ['a', 'b']],
    ['x-custom = 1\nAuthorization = 2\ntype = 3', ['x-custom', 'Authorization', 'type']],
  ])('parses the object %j, written below its name', (lines, keys) => {
    const value = parseNested(lines);
    expect(value).toBeInstanceOf(ObjectValue);
    expect((value as ObjectValue).entries.map(({ name }) => name)).toEqual(keys);
  });

  it('parses quoted keys as the text they stand for', () => {
    const value = parseNested(
      `"$ref" = 1
'application/json' = 2
"200" = 3
"null" = 4
"a\\u0062" = 5
"a \\{{ b }}" = 6
Content-Type = 7`,
    );
    expect((value as ObjectValue).entries.map(({ name }) => name)).toEqual([
      '$ref',
      'application/json',
      '200',
      'null',
      'ab',
      'a {{ b }}',
      'Content-Type',
    ]);
  });

  it('rejects an expression in a quoted key', () => {
    expect(() => parseNested('"a {{ b }}" = 1')).toThrow(
      'A key cannot contain an expression: write \\{{ for a literal {{ at line 3, position 8',
    );
  });

  it('rejects $ in an unquoted key', () => {
    expect(() => parseNested('$ref = 1')).toThrow(UnexpectedTokenException);
  });

  it('parses nested objects, each key alone on its line with its entries below it', () => {
    expect(parseNested('a\n  b\n    c = 1\n  d = 2')).toMatchObject({
      entries: [
        {
          name: 'a',
          value: {
            entries: [
              { name: 'b', value: { entries: [{ name: 'c', value: '1' }] } },
              { name: 'd', value: '2' },
            ],
          },
        },
      ],
    });
  });

  it.each([
    '[1 2]',
    '[,]',
    '[1,,2]',
    '[1,]',
    '[1,\n]',
    '["a" "b"]',
    '[\n"a"\n"b"\n]',
    '[1',
    '[{ a = 1 }]',
    '{}',
    '%env()%',
    '%other(A)%',
    '@',
    'MIT',
    'A.b',
    'A(x).B',
    '"x"\n"y"',
    '- 1',
  ])('rejects the value %j', (source) => {
    expect(() => parseValue(source)).toThrow(UnexpectedTokenException);
  });

  it('asks for a list of objects to be written with items', () => {
    expect(() => parseValue('[{ a = 1 }]')).toThrow('A list of objects is written with - items');
  });

  it.each([
    ['a = 1 b = 2', "Unexpected 'b': each entry is on a line of its own"],
    ['a = 1, b = 2', "Unexpected ',': each entry is on a line of its own"],
    ['a: string', 'In an object, write a = value'],
    ['a = 1\n- b = 2', 'value is an object, so its entries are written as key = value, not as - items'],
  ])('rejects the object entries %j', (lines, message) => {
    expect(() => parseNested(lines)).toThrow(message);
  });
});

describe('Parser items', () => {
  it('parses a list of values written as items', () => {
    expect(parseNested('- "a"\n- 1\n- {{ x }}\n- @b\n- [1, 2]')).toMatchObject({
      items: ['"a"', '1', { source: 'x' }, { id: 'b' }, { items: ['1', '2'] }],
    });
  });

  it('parses a list of objects, whose first entry follows the dash and the rest align with it', () => {
    expect(parseNested('- name = "Ada"\n  email = "a"\n- name = "Grace"')).toMatchObject({
      items: [{ entries: [{ name: 'name' }, { name: 'email' }] }, { entries: [{ name: 'name', value: '"Grace"' }] }],
    });
  });

  it('parses an item whose first key has an object or a list below it, as MongoDB documents do', () => {
    const value = parseNested(`- "$match"
    _id
      "$oid" = ":id"
- "$or"
    - "$expr"
        "$eq" = [":status", null]
    - status = ":status"
- "$unset" = "buyer"`);
    expect(value).toMatchObject({
      items: [
        {
          entries: [{ name: '$match', value: { entries: [{ name: '_id', value: { entries: [{ name: '$oid' }] } }] } }],
        },
        {
          entries: [
            {
              name: '$or',
              value: {
                items: [
                  {
                    entries: [
                      { name: '$expr', value: { entries: [{ name: '$eq', value: { items: ['":status"', 'null'] } }] } },
                    ],
                  },
                  { entries: [{ name: 'status' }] },
                ],
              },
            },
          ],
        },
        { entries: [{ name: '$unset', value: '"buyer"' }] },
      ],
    });
  });

  it.each([
    ['- a = 1\nb = 2', 'value is a list, so each of its entries is an item, starting with -'],
    ['-  a = 1', 'Write an item on the line of its dash, after one space'],
    ['- word', "'word' is not a value: quote a string"],
    ['- "a"\n  b = 1', 'A value written after = has nothing below it'],
  ])('rejects the items %j', (lines, message) => {
    expect(() => parseNested(lines)).toThrow(message);
  });
});

describe('Parser declarations', () => {
  const declared = (lines: string): Node[] =>
    parse(
      `Params\n${lines
        .split('\n')
        .map((line) => (line === '' ? line : `  ${line}`))
        .join('\n')}`,
    )[0]?.children ?? [];

  it('reads a property as its name, ? if it may be left out, its type and its default', () => {
    expect(declared('name: string\nlastname?: string\nshout: boolean = false\n"@type": string')).toMatchObject([
      { name: 'name', declaration: { optional: false, type: { kind: 'word', name: 'string' } } },
      { name: 'lastname', declaration: { optional: true, type: { kind: 'word', name: 'string' } } },
      { name: 'shout', declaration: { optional: false, defaultValue: 'false' } },
      { name: '@type', declaration: { type: { kind: 'word', name: 'string' } } },
    ]);
  });

  it('reads the types of the notation', () => {
    const [a, b, c, d, e, f] = declared(
      'a: @address\nb: [string]\nc: map(number)\nd: "NL" | "DE" |\n  "FR"\ne: date-time\nf: [@error]',
    );
    expect(a?.declaration?.type).toMatchObject({ kind: 'reference', reference: { id: 'address' } });
    expect(b?.declaration?.type).toMatchObject({ kind: 'list', items: { kind: 'word', name: 'string' } });
    expect(c?.declaration?.type).toMatchObject({ kind: 'map', values: { kind: 'word', name: 'number' } });
    expect(d?.declaration?.type).toMatchObject({ kind: 'enum', values: ['"NL"', '"DE"', '"FR"'] });
    expect(e?.declaration?.type).toMatchObject({ kind: 'word', name: 'date-time' });
    expect(f?.declaration?.type).toMatchObject({ kind: 'list', items: { kind: 'reference' } });
  });

  it('reads the keywords and properties below a property, and leaves out its type when they give it', () => {
    expect(declared('weight: number\n  exclusiveMinimum = 0\npayment?:\n  id: string')).toMatchObject([
      { name: 'weight', attributes: [{ name: 'exclusiveMinimum' }] },
      { name: 'payment', declaration: { optional: true, type: undefined }, children: [{ name: 'id' }] },
    ]);
  });

  it('reads the item of a list, a type with keywords below it, or the properties of an object', () => {
    const [tags, items] = declared(
      'tags:\n  - string\n    minLength = 1\nitems:\n  minItems = 1\n  - sku: string\n    quantity: integer',
    );
    expect(tags?.children).toMatchObject([
      { item: true, declaration: { type: { kind: 'word', name: 'string' } }, attributes: [{ name: 'minLength' }] },
    ]);
    expect(items).toMatchObject({
      attributes: [{ name: 'minItems' }],
      children: [{ item: true, children: [{ name: 'sku' }, { name: 'quantity' }] }],
    });
  });

  it('reads a type after the header of a block', () => {
    expect(parse('Workflow(w)\n  Params: string\n    description = "x"\nSchema(code): string')).toMatchObject([
      { children: [{ name: 'Params', declaration: { type: { kind: 'word', name: 'string' } } }] },
      { name: 'Schema', id: 'code', declaration: { type: { kind: 'word', name: 'string' } } },
    ]);
  });

  it.each([
    ['a: string | integer', "'|' lists the values a property may take"],
    ['a: "x" | string', "'|' lists the values a property may take"],
    ['a? string', "Expected ':' after a?, as in a?: string"],
    ['a: map(', 'Expected a type'],
    ['a: [string', 'Unexpected end of the file'],
    ['a: =', 'Expected a value after ='],
    ['"a" = 1', 'A quoted name is the name of a property'],
  ])('rejects %j', (lines, message) => {
    expect(() => declared(lines)).toThrow(message);
  });
});

describe('Parser ids', () => {
  it.each(['null', 'Foo(null)', 'Foo\n  null = 1', 'Foo\n  null', 'Foo\n  a\n    null = 1', 'Foo\n  A\n    null'])(
    'rejects the reserved word null as a name: %s',
    (source) => {
      expect(() => parse(source)).toThrow(UnexpectedTokenException);
    },
  );

  it('accepts names that only start with null', () => {
    expect(parse('Foo(nullable)\n  null_value = 1')).toMatchObject([
      { id: 'nullable', attributes: [{ name: 'null_value', value: '1' }] },
    ]);
  });

  it.each(['my-http-api', 'a_b-c', 'trailing-', 'true-x', 'null-x'])('accepts the hyphenated id %s', (id) => {
    expect(parse(`Foo(${id})`)).toMatchObject([{ id }]);
  });

  it.each(['Foo-Bar', 'Foo\n  Bar-Baz', 'Foo\n  my-attr = 1', 'Foo\n  my-list', 'Foo(-a)', 'Foo\n  a = some-word'])(
    'rejects a hyphen outside an id or object key: %s',
    (source) => {
      expect(() => parse(source)).toThrow(UnexpectedTokenException);
    },
  );
});

describe('Parser blocks below blocks, and imports', () => {
  it('parses the blocks below a block in order, as blocks', () => {
    const [root] = parse(`Project
  Items
    A(a)
      x = 1

    B(b-c)`);
    // Whether Items is a collection or a child, the DSL learns from the
    // manifests (DSL-043).
    expect(root?.children).toMatchObject([
      {
        kind: NodeKind.Instance,
        name: 'Items',
        children: [
          { kind: NodeKind.Instance, name: 'A', id: 'a' },
          { kind: NodeKind.Instance, name: 'B', id: 'b-c' },
        ],
      },
    ]);
  });

  it('parses an import in its position', () => {
    const [root] = parse(`Project
  Items
    A(a)
    import "./b.tess"
    import './c.tess'`);
    expect(root?.children[0]?.children).toMatchObject([
      { kind: NodeKind.Instance, name: 'A' },
      { kind: NodeKind.Import, path: './b.tess' },
      { kind: NodeKind.Import, path: './c.tess' },
    ]);
  });

  it('parses an import as an entry of a block body, in order with its other entries', () => {
    const [root] = parse(`P
  x = 1
  A(a)
  import "./b.tess"
  Items
    import "./c.tess"`);
    expect(root?.children).toMatchObject([
      { kind: NodeKind.Instance, name: 'A' },
      { kind: NodeKind.Import, path: './b.tess' },
      { kind: NodeKind.Instance, name: 'Items', children: [{ kind: NodeKind.Import, path: './c.tess' }] },
    ]);
  });

  it.each([
    ['import "./a.tess"', 'A file holds blocks'],
    ['P\n  import', 'An import names the file it brings in'],
    ['P\n  import foo', 'An import names the file it brings in'],
    ['P\n  import = "./a.tess"', 'An import names the file it brings in'],
    ['P\n  A\n    import foo', 'An import names the file it brings in'],
    ['P\n  import "./a.tess"\n    x = 1', 'A value written after = has nothing below it'],
    ['P\n  A\n    "x"', 'A quoted name is the name of a property'],
  ])('rejects %j', (source, message) => {
    expect(() => parse(source)).toThrow(message);
  });
});

describe('Parser removed syntax', () => {
  it.each([
    'type Person { name: string }',
    'type Person { name?: string }',
    'type Person { items: Item[] }',
    'Foo\n  a = Actor(customer)',
    'Foo\n  a = System.main',
    'Foo\n  a = word',
    'Foo { a = 1 }',
    'Foo\n  Items [\n    A(a)\n  ]',
  ])('rejects %s', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
  });
});

describe('Parser, on a whole script', () => {
  // A script of the test's own that uses most of the syntax: comments,
  // metadata with a list of objects, every kind of placeholder, expressions
  // of several engines on one line and on many, numbers with separators,
  // nested blocks and collections, references, aliases and an import.
  const SCRIPT = `/*
A service that uses most of the syntax.
*/
Project
  title = "Everything"
  version = "1.0.0"
  authors
    - name = "Ada"
      email = "ada@example.com"
    - name = "Grace"
      email = "grace@example.com"
  license = "MIT"

  Config
    env = %env(MODE)%
    key_a = %secret(SECRET)%
    key_b = "a literal string value"
    key_c = {{ config.key_a == 'FOO' ? 'FOO' : 'BAR' }}
    files_root = %env(FILES_ROOT, "/var/spool/my-service")%
    retries = 3
    debug = false
    rates = %yaml("data/rates.yaml")%
    pg
      host = %env(PG_HOST, "localhost")%
      pass = %secret(PG_PASS)%

  // The app log.
  Logger
    level = "info"

    layout
      "@timestamp" = {{ log.timestamp }}
      message = {{ log.message }}

    Sinks
      ConsoleSink
        enabled = {{ config.env !== 'PROD' }}

      SplunkSink
        enabled = {{ config.env == 'PROD' }}
        Config
          token = {{ config.key_a }}

  AnthropicModel(claude)
    Config
      apiKey = {{ config.key_a }}
      maxTokens = 16_000

  HttpConnector(backend)
    Config
      baseUrl = "https://api.example.com"
      timeout = 30_000
      headers
        Authorization = "Bearer {{ config.key_a }}"

  HttpListener(api)
    Config
      port = 8080

    Handlers
      Handler(validate-auth-header)
        Workflow(@validate-auth-header)
          params
            auth = {{ request.headers.authorization }}

        Responders
          Responder
            condition = {{ !workflow }}
            statusCode = 401

      Handler(validate-request-id)
        Workflow(@validate-request-id)
          params = {{ request.headers['x-request-id'] }}

    Routes
      Route(resource)
        method = "POST"
        path = "/api/v1/resource"

        Handlers
          Handler(@validate-auth-header)
          Handler(@validate-request-id)

          Handler
            Workflow(@update)
              params
                name = {{ request.body?.name }}

            Responders
              Responder
                condition = {{ workflow.ok }}
                body
                  message = {{ workflow.message }}

              import "./server-error.responder.tess"

  Agent(assistant)
    model = @claude
    instructions = (mus){{
      You answer questions about the resource. Never guess.
    }}
    prompt = {{ params.question }}

  Workflow(update)
    Params
      name: string
        description = "Who to update"
      email?: email

    Result
      ok: boolean
      message?: string

    Steps
      ConnectorStep(fetch)
        connector = @backend
        options
          method = "GET"
          path = "/test"

      DataStep(total)
        resolver = (pour){{
            {base, perKg} = config.rates.NL
            base + perKg
          }}

      DataStep(result)
        resolver = {{
          return { ok: state.fetch.status === 200, message: \`Updated \${params.name}\` }
        }}
`;

  // The responder the script imports.
  const RESPONDER = `// Shared by the routes that import it.
Responder(my-error-responder)
  statusCode = 500
  body
    message = "Something went wrong"
`;

  function find(nodes: Node[], name: string): Node | undefined {
    for (const node of nodes) {
      if (node.name === name) {
        return node;
      }
      const nested = find(node.children, name);
      if (nested !== undefined) {
        return nested;
      }
    }
    return undefined;
  }

  function collect(nodes: Node[], kind: NodeKind): Node[] {
    return nodes.flatMap((node) => [...(node.kind === kind ? [node] : []), ...collect(node.children, kind)]);
  }

  it('tokenizes it without unknown tokens', () => {
    const tokenizer = new Tokenizer(SCRIPT);
    for (;;) {
      const token = tokenizer.getNextToken();
      expect(token.type).not.toBe(TokenType.UNKNOWN);
      if (token.type === TokenType.NULL) {
        break;
      }
    }
    expect(tokenizer.isEOF()).toBe(true);
  });

  it('parses it', () => {
    const nodes = parse(SCRIPT);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      kind: NodeKind.Instance,
      name: 'Project',
    });
    const instances = collect(nodes, NodeKind.Instance);
    expect(instances.map(({ name }) => name)).toEqual(expect.arrayContaining(['Handlers', 'Responders', 'Steps']));
    // The project's definitions are written directly in it.
    expect(nodes[0]?.children.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['Config', 'Logger', 'AnthropicModel', 'HttpConnector', 'HttpListener', 'Workflow']),
    );
    expect(collect(nodes, NodeKind.Import).map(({ path }) => path)).toEqual(['./server-error.responder.tess']);

    // A number and a boolean keep their text, as a string does, until the
    // manifests give them a type.
    const config = nodes[0]?.children.find(({ name }) => name === 'Config');
    expect(config?.attributes.map(({ value }) => value.constructor)).toEqual([
      EnvPlaceholder,
      SecretPlaceholder,
      String,
      Expression,
      EnvPlaceholder,
      String,
      String,
      FilePlaceholder,
      ObjectValue,
    ]);
    // The sinks are written below Sinks, which the parser reads as a block:
    // only the manifests say it is a collection (DSL-043).
    const sinks = find(nodes, 'Sinks');
    expect(sinks?.children.map(({ name, id }) => [name, id])).toEqual([
      ['ConsoleSink', null],
      ['SplunkSink', null],
    ]);
    // The listener's handlers, and the aliases of them in a route.
    const handlers = instances.filter(({ name }) => name === 'Handler');
    expect(handlers.slice(0, 4).map(({ id, reference, hasBody }) => [id, reference, hasBody])).toEqual([
      ['validate-auth-header', false, true],
      ['validate-request-id', false, true],
      ['validate-auth-header', true, false],
      ['validate-request-id', true, false],
    ]);
    expect(find(handlers, 'Workflow')).toMatchObject({ id: 'validate-auth-header', reference: true, hasBody: true });
  });

  it('parses the responder it imports', () => {
    expect(parse(RESPONDER)).toMatchObject([{ name: 'Responder', id: 'my-error-responder' }]);
  });
});

describe('Parser, recovering from syntax errors (DSL-101)', () => {
  function parseAll(source: string) {
    return new Parser(source, undefined, { file: 'main.tess', importChain: [] }).parseAll();
  }

  // Each syntax error, as its message and where it starts.
  function errors(source: string): string[] {
    return parseAll(source).diagnostics.map(
      ({ code, message, location }) => `${location?.line ?? -1}:${location?.column ?? -1} ${code} ${message}`,
    );
  }

  it('reports every syntax error of a file, once each, and reads the rest', () => {
    const source = `A
  a = ?
  b = 1
B
  c = "unterminated
  d = 2`;
    expect(errors(source)).toEqual([
      "1:6 DSL_SYNTAX Unexpected token: '?'",
      '4:6 DSL_SYNTAX Unterminated string literal: unterminated',
    ]);
    expect(parseAll(source).nodes).toMatchObject([
      { name: 'A', incomplete: true, attributes: [{ name: 'b' }] },
      { name: 'B', incomplete: true, attributes: [{ name: 'd' }] },
    ]);
  });

  it('skips the lines below an entry it cannot read', () => {
    const source = `A
  a = = 1
    deeper = 1
      deepest
  b = 2`;
    expect(errors(source)).toEqual(["1:6 DSL_SYNTAX Unexpected token: '='"]);
    expect(parseAll(source).nodes[0]?.attributes.map(({ name }) => name)).toEqual(['b']);
  });

  it('goes on in the body around the entry, at the next line indented no deeper than it', () => {
    const source = `A
  B
    c = ?
  d = 1
e = 2
F`;
    expect(errors(source)).toEqual([
      "2:8 DSL_SYNTAX Unexpected token: '?'",
      '4:0 DSL_SYNTAX A file holds blocks, each starting with its type, such as Project or Workflow(greet)',
    ]);
    const { nodes, incomplete } = parseAll(source);
    expect(nodes).toMatchObject([
      { name: 'A', incomplete: false, attributes: [{ name: 'd' }], children: [{ name: 'B', incomplete: true }] },
      { name: 'F' },
    ]);
    expect(incomplete).toBe(true);
  });

  it('keeps a block whose header it cannot read, with what it read of it, and its body', () => {
    const source = `A
  B(x
    c = 1
  D(@y) z
    e = 1`;
    expect(errors(source)).toEqual([
      "1:5 DSL_SYNTAX Expected ')' after the id, as in B(x)",
      "3:8 DSL_SYNTAX Unexpected 'z': each entry is on a line of its own",
    ]);
    expect(parseAll(source).nodes[0]?.children).toMatchObject([
      { name: 'B', id: 'x', incomplete: true, attributes: [{ name: 'c' }] },
      { name: 'D', id: 'y', reference: true, incomplete: true, hasBody: true, attributes: [{ name: 'e' }] },
    ]);
  });

  it('reports a line indented too deep, and goes on below it', () => {
    const source = `A
    b = 2
  c = 3
  d = 4
      e = 5
  f = 6`;
    expect(errors(source)).toEqual([
      '1:4 DSL_SYNTAX This line is indented by 4 spaces, but the entries of A are indented by 2',
      '4:6 DSL_SYNTAX A value written after = has nothing below it: write d alone on its line, with its entries below it, or leave out what is below it',
    ]);
    expect(parseAll(source).nodes[0]?.attributes.map(({ name }) => name)).toEqual(['c', 'd', 'f']);
  });

  it('reports a line indented by an odd number of spaces, or with a tab, and goes on', () => {
    const source = 'A\n   b = 1\n\tc = 2\n  d = 3';
    expect(errors(source)).toEqual([
      '1:3 DSL_SYNTAX This line is indented by 3 spaces: each level of indentation is 2 spaces',
      '2:1 DSL_SYNTAX Indent with spaces, not tabs: each level of indentation is 2 spaces',
    ]);
    expect(parseAll(source).nodes[0]?.attributes.map(({ name }) => name)).toEqual(['d']);
  });

  it('skips a line whose first token it cannot read', () => {
    const source = 'A\n  "unterminated: string\n  b = 1\n  c = {{ never closed\n  d = 1';
    expect(errors(source)).toEqual([
      '1:2 DSL_SYNTAX Unterminated string literal: unterminated: string',
      '3:6 DSL_SYNTAX Unterminated expression',
    ]);
    expect(parseAll(source).nodes[0]?.attributes.map(({ name }) => name)).toEqual(['b', 'd']);
  });

  it('reads a file that starts with a token it cannot read', () => {
    expect(errors('"oops\nA')).toEqual(['0:0 DSL_SYNTAX Unterminated string literal: oops']);
    expect(parseAll('"oops\nA').nodes).toMatchObject([{ name: 'A' }]);
  });

  it('marks an object or a list that loses an entry incomplete, rather than the block that holds it', () => {
    const { nodes } = parseAll(`A
  headers
    accept = ?
    host = "h"
  tags
    - "a"
    - ?
  b = 1`);
    const [headers, tags] = nodes[0]?.attributes.map(({ value }) => value) ?? [];
    expect(nodes[0]?.incomplete).toBe(false);
    expect(headers).toMatchObject({ incomplete: true, entries: [{ name: 'host' }] });
    expect(tags).toMatchObject({ incomplete: true, items: ['"a"'] });
  });

  it('marks the file incomplete when a block at its top cannot be read', () => {
    expect(parseAll('a = 1\nB').incomplete).toBe(true);
    expect(parseAll('A\n  a = ?').incomplete).toBe(false);
  });

  it('says when a line or the file ends too soon', () => {
    expect(errors('A\n  a = [1,')).toEqual(["1:8 DSL_SYNTAX Unexpected token: ','"]);
    expect(errors('A(')).toEqual(['0:2 DSL_SYNTAX Unexpected end of the file']);
    expect(errors('A(\n  b = 1')).toEqual(['0:2 DSL_SYNTAX Unexpected end of the line']);
  });

  it('still throws the first syntax error from parse(), for a file that must be valid', () => {
    expect(() => parse('A\n  a = ?\n  b = ?')).toThrow("Unexpected token: '?' at line 2, position 7");
  });
});

describe('Parser, ranges (DSL-100)', () => {
  const at = (line: number, column: number, endLine: number, endColumn: number) => ({
    line,
    column,
    end: { line: endLine, column: endColumn },
  });

  it('gives a block the range of its header, and the end of its body', () => {
    const [route] = parse('Route(a)\n  path = "/"\n\n  Items\n    Item\n');
    expect(route?.location).toMatchObject(at(0, 0, 0, 8));
    expect(route?.end).toEqual({ line: 4, column: 8 });
    expect(route?.children[0]).toMatchObject({ location: at(3, 2, 3, 7), end: { line: 4, column: 8 } });
  });

  it('gives an attribute the range of its entry, and one with entries below it the range of its name', () => {
    const [block] = parse('A\n  path = "/" // the root\n  headers\n    accept = "*"');
    expect(block?.attributes.map(({ location }) => location)).toMatchObject([at(1, 2, 1, 12), at(2, 2, 2, 9)]);
    expect((block?.attributes[1]?.value as ObjectValue).entries[0]?.location).toMatchObject(at(3, 4, 3, 16));
  });

  it('gives values, imports and types their ranges', () => {
    const [block] = parse(
      'A\n  a = @target\n  b = %env(PORT, "80")%\n  c = %file("x.md")%\n  import "./b.tess"\n  d?: [string] = "x"',
    );
    const values = block?.attributes.map(({ value }) => value) ?? [];
    expect(values.map((value) => (value as IdReference).location)).toMatchObject([
      at(1, 6, 1, 13),
      at(2, 6, 2, 23),
      at(3, 6, 3, 20),
    ]);
    expect(block?.children[0]).toMatchObject({ kind: NodeKind.Import, location: at(4, 2, 4, 19) });
    expect(block?.children[1]).toMatchObject({
      location: at(5, 2, 5, 20),
      declaration: { type: { kind: 'list', location: at(5, 6, 5, 14), items: { location: at(5, 7, 5, 13) } } },
    });
  });

  it('gives an expression over several lines its range', () => {
    const [block] = parse('A\n  a = {{\n    x\n  }}');
    expect(block?.attributes[0]?.value).toMatchObject({
      location: at(1, 6, 3, 4),
      sourceStart: { line: 2, column: 4 },
    });
  });

  it('gives a syntax error the range of the token it is at, or none at the end of a line', () => {
    const { diagnostics } = new Parser('A\n  a = nope\n  b =').parseAll();
    expect(diagnostics.map(({ location }) => location)).toMatchObject([
      at(1, 6, 1, 10),
      { line: 2, column: 5, end: undefined },
    ]);
  });
});
