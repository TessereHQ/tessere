import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Dsl } from './Dsl';

// A script with syntax errors is checked as far as it can be read: every
// problem is reported at once, and a block that lost an entry isn't said to
// lack it (DSL-101).

function check(): ExpressionCheck {
  return { errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true };
}

function compile(): IResolver {
  throw new Error('not used');
}

const engines: ExpressionEngines = { default: 'js', engines: { js: { scan: 'code', check, compile } } };

const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        additionalProperties: false,
        required: ['title', 'Config', 'Routes'],
        properties: {
          title: { type: 'string' },
          Config: {
            type: 'object',
            additionalProperties: false,
            required: ['port'],
            properties: { port: { type: 'integer' }, host: { type: 'string' } },
          },
          headers: {
            type: 'object',
            additionalProperties: false,
            required: ['accept'],
            properties: { accept: { type: 'string' }, host: { type: 'string' } },
          },
          tags: { type: 'array', minItems: 2, items: { type: 'string' } },
          Routes: { type: 'array', minItems: 1, items: { 'x-tessere': { component: { kind: 'route' } } } },
        },
      },
    },
    Route: {
      kind: 'route',
      id: 'required',
      schema: {
        additionalProperties: false,
        required: ['path'],
        properties: { path: { type: 'string' }, method: { enum: ['GET', 'POST'] } },
      },
    },
  },
};

function dsl(files: Record<string, string>): Dsl {
  return new Dsl({
    read: (path) => {
      const source = files[path];
      return source === undefined ? Promise.reject(new Error(`No such file: ${path}`)) : Promise.resolve(source);
    },
    manifests: [manifest],
    engines,
    rootType: 'Project',
  });
}

async function problems(files: Record<string, string>): Promise<string[]> {
  const { diagnostics, model } = await dsl(files).process('main.tess');
  expect(model).toBeNull();
  return diagnostics.map(({ code, message, location }) => `${location?.line ?? -1} ${code} ${message}`);
}

describe('checking a script with syntax errors (DSL-101)', () => {
  it('reports every syntax error, and checks the rest of the script', async () => {
    expect(
      await problems({
        'main.tess': `Project
  title = "t"
  Config
    port = 8080
  Routes
    Route(a)
      path = "/a"
      method = "PUT"
    Route(b)
      path = ?
  nope = 1`,
      }),
    ).toEqual([
      "9 DSL_SYNTAX Unexpected token: '?'",
      "10 DSL_UNKNOWN_ATTRIBUTE Project has no 'nope'. Available: title, Config, headers, tags, Routes",
      '7 DSL_INVALID_VALUE \'method\' must be one of "GET", "POST"',
    ]);
  });

  it("doesn't report what a block that lost an entry seems to lack", async () => {
    expect(
      await problems({
        'main.tess': `Project
  title = "t"
  Config
    port =
  Routes
    Route(
      path = "/"`,
      }),
    ).toEqual([
      '3 DSL_SYNTAX Expected a value after =: write it on the same line, or write the name alone, with its entries below it',
      '5 DSL_SYNTAX Unexpected end of the line',
    ]);
  });

  it("doesn't count the blocks of a collection that lost one, nor the entries of an object or a list", async () => {
    expect(
      await problems({
        'main.tess': `Project
  title = "t"
  Config
    port = 1
  headers
    accept = ?
    host = "h"
  tags
    - "a"
    - ?
  Routes
    42`,
      }),
    ).toEqual([
      "5 DSL_SYNTAX Unexpected token: '?'",
      "9 DSL_SYNTAX Unexpected token: '?'",
      "11 DSL_SYNTAX Unexpected token: '42'",
    ]);
  });

  it('reports an import that fails where it is written, and checks the rest', async () => {
    expect(
      await problems({
        'main.tess': `Project
  title = "t"
  Config
    port = "8080"
  Routes
    import "./routes.tess"`,
      }),
    ).toEqual([
      '5 DSL_IMPORT Cannot read file: No such file: routes.tess',
      "3 DSL_INVALID_VALUE 'port' must be of type integer, not string",
    ]);
  });

  it('checks the blocks an imported file with a syntax error gives', async () => {
    const files = {
      'main.tess': `Project
  title = "t"
  Config
    port = 1
  Routes
    import "./routes.tess"`,
      'routes.tess': `Route(a)
  path = 1
Route(b)
  path = ?`,
    };
    const { diagnostics } = await dsl(files).process('main.tess');
    expect(diagnostics.map(({ code, location }) => `${code} ${location?.file ?? ''}:${location?.line ?? -1}`)).toEqual([
      'DSL_SYNTAX routes.tess:3',
      'DSL_INVALID_VALUE routes.tess:1',
    ]);
  });

  it('gives each problem the range of what it concerns', async () => {
    const { diagnostics } = await dsl({
      'main.tess': `Project
  title = "t"
  Config
    port = 1
  Routes
    Rute(a)
  nope = [1, 2]`,
    }).process('main.tess');
    expect(diagnostics.map(({ code, location }) => [code, location])).toMatchObject([
      ['DSL_UNKNOWN_ATTRIBUTE', { line: 6, column: 2, end: { line: 6, column: 15 } }],
      ['DSL_UNKNOWN_TYPE', { line: 5, column: 4, end: { line: 5, column: 11 } }],
    ]);
  });

  it('builds the model of a script without errors, its locations without ends', async () => {
    const { diagnostics, model } = await dsl({
      'main.tess': `Project
  title = "t"
  Config
    port = 1
  Routes
    Route(a)
      path = "/"`,
    }).process('main.tess');
    expect(diagnostics).toEqual([]);
    expect(model?.source).toEqual({ file: 'main.tess', importChain: [], line: 0, column: 0 });
  });
});
