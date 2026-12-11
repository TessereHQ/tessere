import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Dsl } from './Dsl';
import { readExport } from './Export';
import { LanguageService } from './LanguageService';

// A distribution newer than this DSL may give manifests and exports with
// keywords it doesn't know. They are ignored, rather than the manifest
// rejected, and the script is checked as far as the keywords it knows go
// (VER-007, NFR-010).

function check(): ExpressionCheck {
  return { errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true };
}

function compile(): IResolver {
  throw new Error('not used');
}

const engines: ExpressionEngines = { default: 'js', engines: { js: { scan: 'code', check, compile } } };

// A manifest that uses keywords at every level that no version of the DSL
// knows: of the manifest, of a type, of a schema, and among x-tessere's
// options.
const manifest = {
  'x-future': { anything: true },
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      since: '9.0',
      deprecated: false,
      schema: {
        additionalProperties: false,
        required: ['title'],
        'x-docs': 'https://example.com/project',
        'x-tessere': { layout: 'wide' },
        properties: {
          title: { type: 'string', 'x-tessere': { widget: 'text', completion: { snippet: '"$1"' } } },
          Tasks: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'task' }, order: 'any' } },
            'x-tessere': { folding: true },
          },
        },
      },
    },
    Task: {
      kind: 'task',
      id: 'required',
      icon: 'check',
      description: 'Something to do.',
      schema: {
        additionalProperties: false,
        properties: { done: { type: 'boolean', 'x-tessere': { toggles: true } } },
      },
    },
  },
} as unknown as Manifest;

function dsl(source: string): Dsl {
  return new Dsl({
    read: () => Promise.resolve(source),
    manifests: [manifest],
    engines,
    rootType: 'Project',
  });
}

describe('keywords this DSL does not know', () => {
  it('are ignored in a manifest, which checks a script as far as the keywords it knows go', async () => {
    const valid = await dsl('Project\n  title = "t"\n  Tasks\n    Task(a)\n      done = true').process('main.tess');
    expect(valid.diagnostics).toEqual([]);
    expect(valid.model).not.toBeNull();

    const invalid = await dsl('Project\n  Tasks\n    Task\n      done = "yes"').process('main.tess');
    expect(invalid.diagnostics.map(({ code }) => code)).toEqual([
      'DSL_MISSING_REQUIRED',
      'DSL_ID_REQUIRED',
      'DSL_INVALID_VALUE',
    ]);
  });

  it('are ignored by hovers', () => {
    const hover = new LanguageService({ components: [{ manifest }] }).hover('Project\n  Tasks\n    Task(a)', {
      line: 2,
      column: 4,
    });
    expect(hover?.contents).toContain('Something to do.');
  });

  it('are ignored in an export, whose engine with a scan this DSL does not know is scanned as code', () => {
    const exported = readExport({
      format: 1,
      distribution: { name: '@acme/tessere', version: '9.0.0', channel: 'beta' },
      dsl: '9.0.0',
      root: 'Project',
      components: [{ package: '@acme/components', version: '9.0.0', manifest, signature: 'abc' }],
      expressions: { default: 'js', engines: { js: { package: '@acme/js', scan: 'lines', completes: true } } },
      process: { type: 'object', properties: [] },
      views: [],
    });
    expect(exported.expressions.engines.js).toEqual({ package: '@acme/js', version: undefined, scan: 'code' });
    expect(Object.keys(exported.distribution)).toEqual(['name', 'version']);
  });
});
