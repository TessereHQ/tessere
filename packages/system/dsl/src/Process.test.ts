import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IExpressionEngine, IResolver, Schema } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Parser } from './Parser';
import { Validator } from './Validator';

// Reads the whitespace-separated paths in its source, as the engine of
// Validator.test.ts does.
class PathsEngine implements IExpressionEngine {
  readonly scan = 'code';

  check(source: string): ExpressionCheck {
    const reads = source.split(/\s+/).filter((part) => part !== '');
    return { errors: [], warnings: [], reads, readsComplete: true, deterministic: true };
  }

  compile(): IResolver {
    throw new Error('not used');
  }
}

const engines: ExpressionEngines = { default: 'js', engines: { js: new PathsEngine() } };

// A project whose Config reads process, as @tessere/config's does, and a
// connector whose attributes are evaluated at instantiation too, without it.
const manifests: Manifest[] = [
  {
    types: {
      Project: {
        kind: 'project',
        id: 'none',
        schema: {
          additionalProperties: false,
          properties: {
            Config: { 'x-tessere': { component: { kind: 'config' } } },
            Connectors: { items: { 'x-tessere': { component: { kind: 'connector' } } } },
          },
        },
      },
      Config: {
        kind: 'config',
        id: 'none',
        schema: {
          additionalProperties: {
            'x-tessere': { placeholders: true, expression: 'instantiation', instantiationScope: ['process'] },
          },
        },
      },
      Connector: {
        kind: 'connector',
        id: 'required',
        schema: {
          additionalProperties: false,
          properties: { url: { 'x-tessere': { expression: 'instantiation' } } },
        },
      },
    },
  },
];

const processSchema: Schema = {
  type: 'object',
  properties: [
    { name: 'pid', schema: { type: 'integer' }, required: true },
    { name: 'cpus', schema: { type: 'integer' }, required: true },
  ],
};

function diagnostics(source: string, process?: Schema): string[] {
  const [root] = new Parser(source, engines).parse();
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  return new Validator(manifests, engines, 'Project', process)
    .validate(root)
    .map(({ code, message }) => `${code}: ${message}`);
}

function project(config: string, url = '"http://shop"'): string {
  return `Project
  Config
    ${config}
  Connectors
    Connector(shop)
      url = ${url}
`;
}

describe('process in Config (DSL-130)', () => {
  it('lets Config read what the distribution gives as process', () => {
    expect(diagnostics(project('workers = {{ process.cpus process.pid }}'), processSchema)).toEqual([]);
  });

  it('reports a name the distribution does not give, listing those it does', () => {
    expect(diagnostics(project('workers = {{ process.cpu }}'), processSchema)).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'process.cpu' reads 'cpu', which process doesn't have. Available: pid, cpus",
    ]);
  });

  it('gives process no properties in a distribution that gives none', () => {
    expect(diagnostics(project('workers = {{ process.cpus }}'))).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'process.cpus' reads 'cpus', which process doesn't have. Available: none",
    ]);
  });

  it('checks what is read inside an object or a list in Config', () => {
    expect(diagnostics(project('pool\n      size = [{{ process.cores }}]'), processSchema)).toEqual([
      "DSL_UNKNOWN_PROPERTY: 'process.cores' reads 'cores', which process doesn't have. Available: pid, cpus",
    ]);
  });

  it('keeps process out of expressions whose manifest does not name it, reporting it once', () => {
    expect(diagnostics(project('a = 1', '{{ process.cpu }}'), processSchema)).toEqual([
      "DSL_UNKNOWN_NAME: The name 'process' is not available here. Available: config",
    ]);
  });
});
