import { readFileSync } from 'node:fs';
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
  return parse(`Project {\n  value = ${source}\n}`)[0]?.attributes[0]?.value;
}

describe('Parser blocks', () => {
  it('parses instances with and without ids', () => {
    expect(
      parse(`Person { name = "John" }
Person(john) {
  name = "John"
  age = 30
}`),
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
    expect(parse('Person(john) {\r\n  name = "John"\r\n}\r\n')).toMatchObject([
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
      parse(`Settings(settings) {
  title = "My App"
  description = 'A simple application'
  count = 42
  ratio = 3.14
  enabled = true
}`),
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
      parse(`Organization(org) {
  name = "Tech Corp"
  Department(engineering) {
    Team(backend) {
      Employee(dev1) { name = "Developer One" }

      Employee(dev2) { name = "Developer Two" }
    }
  }
}`),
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

  it('allows a newline after the assignment operator', () => {
    expect(parse('Foo {\n  a =\n    1\n}')).toMatchObject([{ attributes: [{ name: 'a', value: '1' }] }]);
  });

  it.each(['', '   \n  \t  \n  '])('parses empty or whitespace-only input', (source) => {
    expect(parse(source)).toEqual([]);
  });

  it('ignores comments', () => {
    expect(
      parse(`
// This is a comment
/* Multi-line
   comment */
Person(john) {
  // Another comment
  name = "John" // inline comment
}`),
    ).toMatchObject([{ kind: NodeKind.Instance, name: 'Person', id: 'john' }]);
  });

  it.each([
    'Person(john { name = "John" }',
    'Component("string-id") { name = "test" }',
    'Service(\'single-quoted\') { version = "1.0" }',
    'Foo { a }',
    'Foo {',
  ])('rejects invalid syntax: %s', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
  });
});

describe('Parser separators', () => {
  it('separates root blocks with newlines', () => {
    expect(parse('A {}\n\nB {}\n')).toMatchObject([{ name: 'A' }, { name: 'B' }]);
  });

  it('separates block entries with newlines', () => {
    expect(parse('Foo {\n  a = 1\n\n  b = "x"\n  Child {}\n  Items []\n}')).toMatchObject([
      {
        attributes: [{ name: 'a' }, { name: 'b' }],
        children: [{ name: 'Child' }, { name: 'Items' }],
      },
    ]);
  });

  it('allows a single entry on the same line as its braces', () => {
    expect(parse('Foo { a = 1 }')).toMatchObject([{ attributes: [{ name: 'a' }] }]);
  });

  it.each([
    'A {} B {}',
    'A {},\nB {}',
    'Foo { a = 1 b = 2 }',
    'Foo { a = 1, b = 2 }',
    'Foo { a = 1, }',
    'Foo {\n  a = 1,\n  b = 2\n}',
    'Foo {\n  a = 1\n  , b = 2\n}',
    'Foo { Bar {} Baz {} }',
    'Foo { A [ X(x) {} Y(y) {} ] }',
    'Foo { A [ X(x) {}, Y(y) {} ] }',
    'Foo { A [ X(x) {}, ] }',
    'Foo { A [\n  X(x) {},\n  Y(y) {}\n] }',
  ])('rejects %j', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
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
    expect(parseValue('{ a = null }')).toMatchObject({
      entries: [{ name: 'a', value: 'null' }],
    });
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
  ])('parses the list %j', (source, items) => {
    const value = parseValue(source);
    expect(value).toBeInstanceOf(ListValue);
    expect(value).toMatchObject({ items });
  });

  it('parses a list of references and of objects', () => {
    expect(parseValue('[@a, @b-c]')).toMatchObject({
      items: [{ id: 'a' }, { id: 'b-c' }],
    });
    expect(parseValue('[\n{\n a = 1\n},\n{ a = 2 }\n]')).toMatchObject({
      items: [{ entries: [{ name: 'a', value: '1' }] }, { entries: [{ name: 'a', value: '2' }] }],
    });
  });

  it.each([
    ['{}', []],
    ['{ a = 1 }', ['a']],
    ['{ a = "x"\nb = "y" }', ['a', 'b']],
    ['{\n  a = "x"\n\n  b = "y"\n}', ['a', 'b']],
    ['{\n  x-custom = 1\n  Authorization = 2\n  type = 3\n}', ['x-custom', 'Authorization', 'type']],
  ])('parses the object %j', (source, keys) => {
    const value = parseValue(source);
    expect(value).toBeInstanceOf(ObjectValue);
    expect((value as ObjectValue).entries.map(({ name }) => name)).toEqual(keys);
  });

  it('parses quoted keys as the text they stand for', () => {
    const value = parseValue(
      `{
  "$ref" = 1
  'application/json' = 2
  "200" = 3
  "null" = 4
  "a\\u0062" = 5
  "a \\{{ b }}" = 6
  Content-Type = 7
}`,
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
    expect(() => parseValue('{\n  "a {{ b }}" = 1\n}')).toThrow(
      'A key cannot contain an expression: write \\{{ for a literal {{ at line 3, position 6',
    );
  });

  it('rejects $ in an unquoted key', () => {
    expect(() => parseValue('{\n  $ref = 1\n}')).toThrow(UnexpectedTokenException);
  });

  it('tells the author to use a new line instead of a comma', () => {
    expect(() => parseValue('{ a = 1, b = 2 }')).toThrow("Unexpected ',': put each entry on its own line");
  });

  it('parses nested objects', () => {
    expect(parseValue('{ a = { b = { c = 1 }} }')).toMatchObject({
      entries: [
        {
          name: 'a',
          value: {
            entries: [{ name: 'b', value: { entries: [{ name: 'c', value: '1' }] } }],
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
    '{ a = 1 b = 2 }',
    '{ a = 1, b = 2 }',
    '{ a = 1, }',
    '{ a = 1,\n}',
    '{\n  a = 1,\n  b = 2\n}',
    '{ a = 1\n, b = 2 }',
    '{ a }',
    '{ a = "x" "y" }',
    '{ a = 1',
    '%env()%',
    '%other(A)%',
    '@',
    'MIT',
    'A.b',
    'A(x).B',
    '"x"\n"y"',
  ])('rejects the value %j', (source) => {
    expect(() => parseValue(source)).toThrow(UnexpectedTokenException);
  });
});

describe('Parser ids', () => {
  it.each([
    'null { }',
    'Foo(null) { }',
    'Foo { null = 1 }',
    'Foo { null { } }',
    'Foo { a = { null = 1 } }',
    'Foo { A [ null { } ] }',
  ])('rejects the reserved word null as a name: %s', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
  });

  it('accepts names that only start with null', () => {
    expect(parse('Foo(nullable) { null_value = 1 }')).toMatchObject([
      { id: 'nullable', attributes: [{ name: 'null_value', value: '1' }] },
    ]);
  });

  it.each(['my-http-api', 'a_b-c', 'trailing-', 'true-x', 'null-x'])('accepts the hyphenated id %s', (id) => {
    expect(parse(`Foo(${id}) {}`)).toMatchObject([{ id }]);
  });

  it.each([
    'Foo-Bar { }',
    'Foo { Bar-Baz { } }',
    'Foo { my-attr = 1 }',
    'Foo { my-list [ ] }',
    'Foo(-a) { }',
    'Foo { a = some-word }',
  ])('rejects a hyphen outside an id or object key: %s', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
  });
});

describe('Parser collections and imports', () => {
  it('parses a collection of blocks in order', () => {
    const [root] = parse(`Project {
  Items [
    A(a) { x = 1 }

    B(b-c) {}
  ]
}`);
    expect(root?.children).toMatchObject([
      {
        kind: NodeKind.Collection,
        name: 'Items',
        children: [
          { kind: NodeKind.Instance, name: 'A', id: 'a' },
          { kind: NodeKind.Instance, name: 'B', id: 'b-c' },
        ],
      },
    ]);
  });

  it('parses an empty collection', () => {
    expect(parse('P { A [] }')[0]?.children).toMatchObject([{ kind: NodeKind.Collection, name: 'A', children: [] }]);
  });

  it('parses an import in its position', () => {
    const [root] = parse(`Project {
  Items [
    A(a) {}
    import "./b.tess"
    import './c.tess'
  ]
}`);
    expect(root?.children[0]?.children).toMatchObject([
      { kind: NodeKind.Instance, name: 'A' },
      { kind: NodeKind.Import, path: './b.tess' },
      { kind: NodeKind.Import, path: './c.tess' },
    ]);
  });

  it('parses an import as an entry of a block body, in order with its other entries', () => {
    const [root] = parse(`P {
  x = 1
  A(a) {}
  import "./b.tess"
  Items [
    import "./c.tess"
  ]
}`);
    expect(root?.children).toMatchObject([
      { kind: NodeKind.Instance, name: 'A' },
      { kind: NodeKind.Import, path: './b.tess' },
      { kind: NodeKind.Collection, name: 'Items', children: [{ kind: NodeKind.Import, path: './c.tess' }] },
    ]);
  });

  it.each([
    'import "./a.tess"',
    'P { import }',
    'P { import foo }',
    'P { import = "./a.tess" }',
    'P { A [ import ] }',
    'P { A [ import foo ] }',
    'P { A [ x = 1 ] }',
    'P { A [ "x" ] }',
    'P { A [ X(x) {}',
  ])('rejects %s', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
  });
});

describe('Parser removed syntax', () => {
  it.each([
    'type Person { name: string }',
    'type Person { name?: string }',
    'type Person { items: Item[] }',
    'Foo { a = Actor(customer) }',
    'Foo { a = System.main }',
    'Foo { a = word }',
  ])('rejects %s', (source) => {
    expect(() => parse(source)).toThrow(UnexpectedTokenException);
  });
});

describe('Parser examples', () => {
  const read = (name: string): string =>
    readFileSync(new URL(`../../../../examples/extended/${name}`, import.meta.url), 'utf8');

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

  it('tokenizes the extended example without unknown tokens', () => {
    const tokenizer = new Tokenizer(read('index.tess'));
    for (;;) {
      const token = tokenizer.getNextToken();
      expect(token.type).not.toBe(TokenType.UNKNOWN);
      if (token.type === TokenType.NULL) {
        break;
      }
    }
    expect(tokenizer.isEOF()).toBe(true);
  });

  it('parses the extended example', () => {
    const nodes = parse(read('index.tess'));
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      kind: NodeKind.Instance,
      name: 'Project',
    });
    expect(collect(nodes, NodeKind.Collection).map(({ name }) => name)).toEqual(
      expect.arrayContaining(['Sinks', 'Routes', 'Handlers', 'Responders', 'Steps']),
    );
    // The project's definitions are written directly in it.
    expect(nodes[0]?.children.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['Config', 'Logger', 'AnthropicModel', 'HttpConnector', 'HttpListener', 'Workflow']),
    );
    expect(collect(nodes, NodeKind.Import).map(({ path }) => path)).toEqual(['./server-error.responder.tess']);

    const config = nodes[0]?.children.find(({ name }) => name === 'Config');
    expect(config?.attributes.map(({ value }) => value.constructor)).toEqual([
      EnvPlaceholder,
      SecretPlaceholder,
      String,
      Expression,
      EnvPlaceholder,
      EnvPlaceholder,
      EnvPlaceholder,
      EnvPlaceholder,
      String,
      SecretPlaceholder,
      SecretPlaceholder,
      SecretPlaceholder,
      EnvPlaceholder,
      FilePlaceholder,
      ObjectValue,
      ObjectValue,
      ObjectValue,
    ]);
    const sinks = find(nodes, 'Logger')?.children.find(({ name }) => name === 'Sinks');
    expect(sinks?.kind).toBe(NodeKind.Collection);
    expect(sinks?.children.map(({ name, id }) => [name, id])).toEqual([
      ['ConsoleSink', null],
      ['SplunkSink', null],
    ]);
    // The listener's handlers, and the aliases of them in a route.
    const handlers = collect(nodes, NodeKind.Instance).filter(({ name }) => name === 'Handler');
    expect(handlers.slice(0, 4).map(({ id, reference, hasBody }) => [id, reference, hasBody])).toEqual([
      ['validate-auth-header', false, true],
      ['validate-request-id', false, true],
      ['validate-auth-header', true, false],
      ['validate-request-id', true, false],
    ]);
    expect(find(handlers, 'Workflow')).toMatchObject({ id: 'validate-auth-header', reference: true, hasBody: true });
  });

  it('parses the imported responder', () => {
    expect(parse(read('server-error.responder.tess'))).toMatchObject([
      { name: 'HttpResponder', id: 'my-error-responder' },
    ]);
  });
});
