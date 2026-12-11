import { describe, expect, it } from '@jest/globals';
import type { ExpressionEngines } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Dsl } from './Dsl';

// The files a script is made of, and which files are main files: what
// `tessere test` needs to find the script that holds the file a test file
// tests.

const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      check: () => ({ errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true }),
      compile: () => {
        throw new Error('not used');
      },
    },
  },
};

const manifest: Manifest = {
  types: {
    Project: { kind: 'project', id: 'none', schema: { type: 'object' } },
    Workflow: { kind: 'workflow', id: 'required', schema: { type: 'object' } },
  },
};

function dslOf(files: Record<string, string>): Dsl {
  const read = (path: string): Promise<string> => {
    const source = files[path];
    return source === undefined ? Promise.reject(new Error(`No such file: ${path}`)) : Promise.resolve(source);
  };
  return new Dsl({ read, manifests: [manifest], engines, rootType: 'Project' });
}

describe('Dsl.isMainFile', () => {
  const dsl = dslOf({
    '/p/index.tess': '// The shop.\n\n/* Its root block. */\nProject\n  title = "Shop"\n',
    '/p/broken.tess': 'Project\n  title = = "Shop"\n',
    '/p/workflow.tess': '// A workflow.\nWorkflow(quote)\n',
    '/p/empty.tess': '// Nothing yet.\n',
  });

  it('tells a main file, whose first block is of the root type, from a file of blocks to import', async () => {
    expect(await dsl.isMainFile('/p/index.tess')).toBe(true);
    expect(await dsl.isMainFile('/p/workflow.tess')).toBe(false);
    expect(await dsl.isMainFile('/p/empty.tess')).toBe(false);
  });

  it('reads only the first block, and nothing of a file that cannot be read', async () => {
    expect(await dsl.isMainFile('/p/broken.tess')).toBe(true);
    expect(await dsl.isMainFile('/p/missing.tess')).toBe(false);
  });
});

describe('Dsl.files', () => {
  it('gives the main file, then each file it imports, at any depth, in the order they are imported', async () => {
    const dsl = dslOf({
      '/p/index.tess': 'Project\n  import "workflow/web.tess"\n  import "workflow/backend.tess"\n',
      '/p/workflow/web.tess': 'Workflow(web)\n\nWorkflow(other)\n',
      '/p/workflow/backend.tess': 'Workflow(backend)\n  import "../steps/shared.tess"\n',
      '/p/steps/shared.tess': 'Workflow(shared)\n',
    });
    expect(await dsl.files('/p/index.tess')).toEqual({
      diagnostics: [],
      files: ['/p/index.tess', '/p/workflow/web.tess', '/p/workflow/backend.tess', '/p/steps/shared.tess'],
    });
  });

  it('gives a file imported in two places once', async () => {
    const dsl = dslOf({
      '/p/index.tess': 'Project\n  import "a.tess"\n  import "b.tess"\n',
      '/p/a.tess': 'Workflow(a)\n  import "shared.tess"\n',
      '/p/b.tess': 'Workflow(b)\n  import "shared.tess"\n',
      '/p/shared.tess': 'Workflow(shared)\n',
    });
    expect((await dsl.files('/p/index.tess')).files).toEqual([
      '/p/index.tess',
      '/p/a.tess',
      '/p/shared.tess',
      '/p/b.tess',
    ]);
  });

  it('gives the files that load, and why the others do not, without checking its blocks', async () => {
    const dsl = dslOf({
      '/p/index.tess': 'Project\n  import "missing.tess"\n  import "broken.tess"\n',
      '/p/broken.tess': 'Workflow(w)\n  a = ?\n',
      '/p/unknown.tess': 'Project\n  Unknown(x)\n',
      '/p/outside.tess': 'Project\n  import "../elsewhere.tess"\n',
    });
    const missing = await dsl.files('/p/index.tess');
    expect(missing.files).toEqual(['/p/index.tess', '/p/broken.tess']);
    expect(missing.diagnostics.map(({ code }) => code)).toEqual(['DSL_IMPORT', 'DSL_SYNTAX']);
    expect(await dsl.files('/p/none.tess')).toMatchObject({
      diagnostics: [{ code: 'DSL_SCRIPT_NOT_FOUND' }],
      files: [],
    });
    // Its blocks aren't checked: an unknown type is the validator's to report.
    expect(await dsl.files('/p/unknown.tess')).toEqual({
      diagnostics: [],
      files: ['/p/unknown.tess'],
    });
    expect((await dsl.files('/p/outside.tess', { projectRoot: '/p' })).diagnostics[0]?.message).toContain(
      'outside the project root',
    );
  });
});
