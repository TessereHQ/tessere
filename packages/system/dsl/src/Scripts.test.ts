import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from '@jest/globals';
import type { ExpressionEngines } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Dsl } from './Dsl';
import { isTestFile, ScriptFinder, subjectOf } from './Scripts';

// Finding the scripts a file belongs to (DSL-086), in projects of the test's
// own, written to a directory of their own (NFR-018), since the finder reads
// directories from disk.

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

const dsl = new Dsl({
  read: (path) => readFile(path, 'utf8'),
  manifests: [manifest],
  engines,
  rootType: 'Project',
});

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-scripts-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

describe('test files', () => {
  it('are named after the file they test', () => {
    expect(isTestFile('/p/quote.test.tess')).toBe(true);
    expect(isTestFile('/p/quote.tess')).toBe(false);
    expect(subjectOf('/p/quote.test.tess')).toBe('/p/quote.tess');
  });
});

describe('ScriptFinder', () => {
  it('finds the nearest main files that hold a file: itself, or those that import it', async () => {
    const dir = await project({
      'index.tess': 'Project\n  import "workflows/quote.tess"\n',
      'other.tess': 'Project\n',
      'workflows/quote.tess': 'Workflow(quote)\n',
      'workflows/unused.tess': 'Workflow(unused)\n',
    });
    const finder = new ScriptFinder(dsl);
    expect(await finder.holdersOf(join(dir, 'workflows/quote.tess'))).toEqual({
      mains: [join(dir, 'index.tess'), join(dir, 'other.tess')],
      found: [join(dir, 'index.tess')],
    });
    expect((await finder.holdersOf(join(dir, 'workflows/unused.tess'))).found).toEqual([]);
    expect((await finder.holdersOf(join(dir, 'other.tess'))).found).toEqual([join(dir, 'other.tess')]);
  });

  it('takes a main file an import of which fails as holding the file, so that its problems are reported', async () => {
    const dir = await project({ 'index.tess': 'Project\n  import "missing.tess"\n', 'quote.tess': 'Workflow(q)\n' });
    expect((await new ScriptFinder(dsl).holdersOf(join(dir, 'quote.tess'))).found).toEqual([join(dir, 'index.tess')]);
  });

  it('takes a main file it can no longer read as holding the file, so that its problem is reported', async () => {
    const dir = await project({ 'index.tess': 'Project\n', 'quote.tess': 'Workflow(q)\n' });
    const finder = new ScriptFinder(dsl);
    expect(await finder.mainsIn(dir)).toEqual([join(dir, 'index.tess')]);
    // Gone once the finder has listed it, as when it is deleted meanwhile.
    await rm(join(dir, 'index.tess'));
    expect((await finder.holdersOf(join(dir, 'quote.tess'))).found).toEqual([join(dir, 'index.tess')]);
    expect((await finder.filesOf(join(dir, 'index.tess'))).diagnostics.map(({ code }) => code)).toEqual([
      'DSL_SCRIPT_NOT_FOUND',
    ]);
  });

  it('reads past a syntax error of a main file to find the files it holds', async () => {
    const dir = await project({
      'index.tess': 'Project\n  a = ?\n  import "quote.tess"\n',
      'other.tess': 'Project\n  a = ?\n',
      'quote.tess': 'Workflow(q)\n',
    });
    expect((await new ScriptFinder(dsl).holdersOf(join(dir, 'quote.tess'))).found).toEqual([join(dir, 'index.tess')]);
  });

  it('never counts a test file, or a file of blocks, as a main file', async () => {
    const dir = await project({
      'index.tess': 'Project\n',
      'index.test.tess': 'Project\n',
      'quote.tess': 'Workflow(quote)\n',
    });
    expect(await new ScriptFinder(dsl).mainsIn(dir)).toEqual([join(dir, 'index.tess')]);
    expect(await new ScriptFinder(dsl).mainsIn(join(dir, 'missing'))).toEqual([]);
  });

  it('finds the scripts a test file is checked against', async () => {
    const dir = await project({
      'index.tess': 'Project\n  import "quote.tess"\n',
      'quote.tess': 'Workflow(quote)\n',
      'quote.test.tess': 'TestSuite\n',
      'alone.tess': 'Workflow(alone)\n',
      'alone.test.tess': 'TestSuite\n',
      'general.test.tess': 'TestSuite\n',
    });
    const finder = new ScriptFinder(dsl);
    expect(await finder.scriptsOfTest(join(dir, 'quote.test.tess'))).toEqual({ scripts: [join(dir, 'index.tess')] });
    expect(await finder.scriptsOfTest(join(dir, 'general.test.tess'))).toEqual({ scripts: [join(dir, 'index.tess')] });
    expect(await finder.scriptsOfTest(join(dir, 'alone.test.tess'))).toEqual({
      scripts: [],
      problem:
        "No script holds alone.tess, the file it tests: it isn't a main file, and the main files nearest to it don't import it: index.tess",
    });
  });

  it('does not search above the project root', async () => {
    const dir = await project({ 'index.tess': 'Project\n', 'src/quote.tess': 'Workflow(q)\n', 'src/x.test.tess': '' });
    const finder = new ScriptFinder(dsl, { root: join(dir, 'src') });
    expect(await finder.holdersOf(join(dir, 'src/quote.tess'))).toEqual({ mains: [], found: [] });
    expect(await finder.scriptsOfTest(join(dir, 'src/x.test.tess'))).toEqual({
      scripts: [],
      problem: 'No main file is in its directory or above',
    });
  });
});
