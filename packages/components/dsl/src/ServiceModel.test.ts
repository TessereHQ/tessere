import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import type {
  ExpressionCheck,
  ExpressionEngines,
  IResolver,
  ServiceModelNode,
  ServiceModelObject,
  ServiceModelReference,
} from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Dsl } from './Dsl';

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

function check(source: string): ExpressionCheck {
  return {
    errors: source.includes('?') ? [{ message: 'bad', line: 0, column: 0 }] : [],
    warnings: source.includes('~') ? [{ message: 'careful', line: 0, column: 0 }] : [],
    reads: [],
    readsComplete: true,
    deterministic: true,
  };
}

function compile(): IResolver {
  throw new Error('not used');
}

const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: { scan: 'code', check, compile },
    mus: { scan: 'text', check, compile },
  },
};

const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          level: { type: 'string', default: 'info' },
          value: { 'x-tessere': { expression: 'runtime' } },
          data: {},
          shaped: {
            properties: {
              given: {},
              missing: { default: { nested: [1] } },
            },
          },
          secret: { 'x-tessere': { placeholders: true } },
          Settings: {
            type: 'object',
            properties: { port: {}, host: { default: 'localhost' } },
          },
          Main: { 'x-tessere': { component: { kind: 'main' } } },
          Holders: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'holder' } } },
          },
          Targets: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'target' } } },
          },
        },
      },
    },
    Main: { kind: 'main', id: 'none', schema: {} },
    Target: { kind: 'target', id: 'required', schema: {} },
    Holder: {
      kind: 'holder',
      id: 'required',
      schema: {
        properties: {
          to: { 'x-tessere': { reference: 'target' } },
          many: { items: { 'x-tessere': { reference: 'target' } } },
          Inners: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'inner' } } },
          },
        },
      },
      types: {
        Inner: {
          kind: 'inner',
          id: 'required',
          schema: {
            properties: {
              Deepers: {
                type: 'array',
                items: { 'x-tessere': { component: { kind: 'deeper' } } },
              },
            },
          },
          types: { Deeper: { kind: 'deeper', id: 'required', schema: {} } },
        },
      },
    },
  },
};

function dsl(files: Record<string, string>): Dsl {
  return new Dsl({
    read: (path) => {
      const source = files[path];
      return source === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(source);
    },
    manifests: [manifest],
    engines,
    rootType: 'Project',
  });
}

async function build(body: string): Promise<ServiceModelNode> {
  const { model, diagnostics } = await dsl({
    'main.tess': `Project
  title = "t"
${indent(body, 2)}`,
  }).process('main.tess');
  if (model === null) {
    throw new Error(diagnostics.map(String).join('\n'));
  }
  return model;
}

function collection(node: ServiceModelNode, name: string): ServiceModelNode[] {
  return node.children[name] as ServiceModelNode[];
}

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value');
  }
  return value;
}

function holder(model: ServiceModelNode): ServiceModelNode {
  return defined(collection(model, 'Holders')[0]);
}

describe('nodes', () => {
  it('records the type, kind and source of the root', async () => {
    expect(await build('')).toMatchObject({
      type: 'Project',
      kind: 'project',
      source: { file: 'main.tess', line: 0, column: 0 },
    });
  });

  it('leaves out the id of a block without one', async () => {
    expect(await build('')).not.toHaveProperty('id');
  });

  it('records the id of a block', async () => {
    expect(holder(await build('Holders\n  Holder(a)'))).toMatchObject({
      type: 'Holder',
      kind: 'holder',
      id: 'a',
    });
  });

  it('records component children by name', async () => {
    expect((await build('Main')).children.Main).toMatchObject({
      type: 'Main',
      kind: 'main',
    });
  });

  it('keeps collections in order', async () => {
    const model = await build('Holders\n  Holder(b)\n  Holder(a)\n  Holder(c)');
    expect(collection(model, 'Holders').map(({ id }) => id)).toEqual(['b', 'a', 'c']);
  });

  it('qualifies a nested type with the types that declare it', async () => {
    const model = await build('Holders\n  Holder(h)\n    Inners\n      Inner(i)\n        Deepers\n          Deeper(d)');
    const inner = defined(collection(holder(model), 'Inners')[0]);
    expect(inner.type).toBe('Holder/Inner');
    expect(collection(inner, 'Deepers')[0]?.type).toBe('Holder/Inner/Deeper');
  });

  it('records a data child as an object attribute', async () => {
    const model = await build('Settings\n  port = 1');
    expect(model.attributes.Settings).toEqual({ port: 1, host: 'localhost' });
    expect(model.children).toEqual({});
  });

  it('gives each import its own copy', async () => {
    const { model } = await dsl({
      'main.tess':
        'Project\n  title = "t"\n  Holders\n    Holder(a)\n      Inners\n        import "./i.tess"\n    Holder(b)\n      Inners\n        import "./i.tess"',
      'i.tess': 'Inner(shared)',
    }).process('main.tess');
    const [a, b] = collection(defined(model), 'Holders');
    const first = collection(defined(a), 'Inners')[0];
    const second = collection(defined(b), 'Inners')[0];
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first?.source).toMatchObject({
      file: 'i.tess',
      importChain: ['main.tess'],
    });
  });
});

describe('values', () => {
  it.each([
    ['"a"', 'a'],
    ["'a'", 'a'],
    ['"a\\nb"', 'a\nb'],
    ['"a \\{{ b }}"', 'a {{ b }}'],
    ['1', 1],
    ['-1.5', -1.5],
    ['2e3', 2000],
    ['0x10', 16],
    ['30_000', 30_000],
    ['-1_000.5', -1000.5],
    ['1e1_0', 1e10],
    ['0xFF_FF', 0xffff],
    ['true', true],
    ['false', false],
    ['null', null],
    ['"null"', 'null'],
  ])('reads %s', async (source, value) => {
    expect((await build(`data = ${source}`)).attributes.data).toBe(value);
  });

  it('reads lists and objects', async () => {
    const model = await build('data\n  a = [1, "b", null]\n  c\n    d = true');
    expect(model.attributes.data).toEqual({
      a: [1, 'b', null],
      c: { d: true },
    });
  });

  it('reads quoted keys as plain keys', async () => {
    const model = await build('data\n  "$ref" = "#/x"\n  Content-Type = "text/plain"');
    expect(model.attributes.data).toEqual({
      $ref: '#/x',
      'Content-Type': 'text/plain',
    });
  });

  it('refuses a default that uses the reserved key', async () => {
    const marked: Manifest = {
      types: {
        Project: {
          kind: 'project',
          id: 'none',
          schema: {
            properties: {
              data: { default: { nested: [{ $__value__: 'expression' }] } },
            },
          },
        },
      },
    };
    const result = new Dsl({
      read: () => Promise.resolve('Project'),
      manifests: [marked],
      engines,
      rootType: 'Project',
    }).process('main.tess');
    await expect(result).rejects.toThrow("the default of 'data' uses the reserved key '$__value__'");
  });

  it('keeps __proto__ as an ordinary key', async () => {
    const model = await build('data\n  __proto__\n    polluted = true');
    const data = model.attributes.data as ServiceModelObject;
    expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
    expect(Object.keys(data)).toEqual(['__proto__']);
  });

  it('records the default engine on an expression', async () => {
    expect((await build('value = {{ a.b }}')).attributes.value).toMatchObject({
      $__value__: 'expression',
      source: 'a.b',
      engine: 'js',
      location: { file: 'main.tess', line: 2, column: 10 },
    });
  });

  it('records a selected engine on an expression', async () => {
    expect((await build('value = (mus){{ a }}')).attributes.value).toMatchObject({
      $__value__: 'expression',
      engine: 'mus',
    });
  });

  it('records a template as cooked text and expressions', async () => {
    expect((await build('value = "a\\t{{ b }} \\{{ c"')).attributes.value).toMatchObject({
      $__value__: 'template',
      parts: ['a\t', { $__value__: 'expression', source: 'b', engine: 'js' }, ' {{ c'],
    });
  });

  it('keeps expressions nested in data', async () => {
    const model = await build('value\n  a = [{{ b }}]');
    expect(model.attributes.value).toMatchObject({
      a: [{ $__value__: 'expression', source: 'b' }],
    });
  });

  // Where `build` puts the value of its first attribute.
  const location = { file: 'main.tess', importChain: [], line: 2, column: 11 };

  it('records an environment placeholder, and where it is', async () => {
    expect((await build('secret = %env(A)%')).attributes.secret).toEqual({
      $__value__: 'placeholder',
      source: 'env',
      name: 'A',
      secret: false,
      location,
    });
  });

  it("records an environment placeholder's default", async () => {
    expect((await build('secret = %env(A, "fallback")%')).attributes.secret).toEqual({
      $__value__: 'placeholder',
      source: 'env',
      name: 'A',
      default: 'fallback',
      secret: false,
      location,
    });
  });

  it('marks a secret placeholder as secret', async () => {
    expect((await build('secret = %secret(A)%')).attributes.secret).toEqual({
      $__value__: 'placeholder',
      source: 'secret',
      name: 'A',
      secret: true,
      location,
    });
  });
});

describe('references', () => {
  it('points at the node it resolves to', async () => {
    const model = await build('Targets\n  Target(t)\nHolders\n  Holder(h)\n    to = @t');
    const reference = holder(model).attributes.to as ServiceModelReference;
    expect(reference.$__value__).toBe('reference');
    expect(reference.id).toBe('t');
    expect(reference.target).toBe(collection(model, 'Targets')[0]);
  });

  it('points at a definition written later', async () => {
    const model = await build('Holders\n  Holder(h)\n    to = @t\nTargets\n  Target(t)');
    const reference = holder(model).attributes.to as ServiceModelReference;
    expect(reference.target).toBe(collection(model, 'Targets')[0]);
    expect(reference.target.type).toBe('Target');
  });

  it('resolves references in lists', async () => {
    const model = await build('Targets\n  Target(t)\nHolders\n  Holder(h)\n    many = [@t, @t]');
    expect(holder(model).attributes.many).toMatchObject([{ id: 't' }, { id: 't' }]);
  });

  it('does not confuse a nested id with a definition', async () => {
    const model = await build(
      'Targets\n  Target(same)\nHolders\n  Holder(h)\n    to = @same\n    Inners\n      Inner(same)',
    );
    const reference = holder(model).attributes.to as ServiceModelReference;
    expect(reference.target.type).toBe('Target');
    expect(collection(holder(model), 'Inners')[0]?.type).toBe('Holder/Inner');
  });
});

describe('defaults', () => {
  it('applies a default to an attribute left out', async () => {
    expect((await build('')).attributes.level).toBe('info');
  });

  it('does not replace a value that is given', async () => {
    expect((await build('level = "debug"')).attributes.level).toBe('debug');
  });

  it('does not invent an object that was left out', async () => {
    expect(await build('')).not.toHaveProperty('attributes.shaped');
  });

  it('applies defaults inside an object that is given', async () => {
    expect((await build('shaped\n  given = 1')).attributes.shaped).toEqual({
      given: 1,
      missing: { nested: [1] },
    });
  });

  it('gives each model its own copy of a default', async () => {
    const first = await build('shaped\n  given = 1');
    const second = await build('shaped\n  given = 1');
    expect((first.attributes.shaped as ServiceModelObject).missing).not.toBe(
      (second.attributes.shaped as ServiceModelObject).missing,
    );
  });
});

describe('Dsl.process', () => {
  it('returns no diagnostics and a model for a valid script', async () => {
    const result = await dsl({
      'main.tess': 'Project\n  title = "t"',
    }).process('main.tess');
    expect(result.diagnostics).toEqual([]);
    expect(result.model).not.toBeNull();
  });

  it('returns a model alongside warnings', async () => {
    const result = await dsl({
      'main.tess': 'Project\n  title = "t"\n  value = {{ ~ }}',
    }).process('main.tess');
    expect(result.diagnostics.map(({ severity }) => severity)).toEqual(['warning']);
    expect(result.model).not.toBeNull();
  });

  it('returns no model when there are errors', async () => {
    const result = await dsl({
      'main.tess': 'Project\n  nope = 1',
    }).process('main.tess');
    expect(result.model).toBeNull();
    expect(result.diagnostics.map(({ code }) => code)).toEqual(['DSL_UNKNOWN_ATTRIBUTE']);
  });

  it('reports a syntax error as a diagnostic', async () => {
    const { model, diagnostics } = await dsl({
      'main.tess': 'Project\n  title = = 1',
    }).process('main.tess');
    expect(model).toBeNull();
    expect(diagnostics).toMatchObject([
      {
        severity: 'error',
        code: 'DSL_SYNTAX',
        message: "Unexpected token: '='",
        location: { file: 'main.tess', line: 1, column: 10 },
      },
    ]);
  });

  it('reports a syntax error in an import with where it came from', async () => {
    const { diagnostics } = await dsl({
      'main.tess': 'Project\n  title = "t"\n  Holders\n    import "./a.tess"',
      'a.tess': 'Holder(a)\n  x = = 1',
    }).process('main.tess');
    expect(diagnostics).toMatchObject([
      {
        code: 'DSL_SYNTAX',
        location: { file: 'a.tess', importChain: ['main.tess'], line: 1 },
      },
    ]);
  });

  it('reports an invalid expression as a diagnostic', async () => {
    const { diagnostics } = await dsl({
      'main.tess': 'Project\n  title = "t"\n  value = {{ ? }}',
    }).process('main.tess');
    expect(diagnostics).toMatchObject([
      {
        code: 'DSL_INVALID_EXPRESSION',
        message: 'Invalid expression: bad',
        location: { line: 2 },
      },
    ]);
  });

  it('reports an unknown engine as a diagnostic', async () => {
    const { diagnostics } = await dsl({
      'main.tess': 'Project\n  title = "t"\n  value = (nope){{ a }}',
    }).process('main.tess');
    expect(diagnostics).toMatchObject([{ code: 'DSL_INVALID_EXPRESSION' }]);
  });

  it('reports a script that cannot be read as a diagnostic, without a location (DSL-131)', async () => {
    const { model, diagnostics } = await dsl({}).process('main.tess');
    expect(model).toBeNull();
    expect(diagnostics).toMatchObject([
      {
        code: 'DSL_SCRIPT_NOT_FOUND',
        message: `Cannot read the script ${resolve('main.tess')}: missing`,
        location: null,
      },
    ]);
  });

  it('reports a circular import as a diagnostic', async () => {
    const { diagnostics } = await dsl({
      'main.tess': 'Project\n  title = "t"\n  Holders\n    import "./main.tess"',
    }).process('main.tess');
    expect(diagnostics).toMatchObject([
      {
        code: 'DSL_IMPORT',
        message: 'Circular import: ./main.tess imports this file, directly or through others',
        location: { file: 'main.tess', line: 3, column: 4 },
      },
    ]);
  });
});
