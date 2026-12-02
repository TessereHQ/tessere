import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { readExport } from '@tessere/dsl';
import type { DistributionExport } from '@tessere/dsl';
import { Checker } from './Checker';
import type { CheckingDistribution, CheckResult, Problem } from './Checker';

// Checking script files as tessere validate and tessere test check them,
// against the export of a distribution of the test's own (NFR-018), with the
// extension's own JavaScript engine, in projects written to a directory of
// their own.

function exportOf(projectProperties: Record<string, unknown>): DistributionExport {
  return readExport({
    format: 1,
    distribution: { name: '@acme/tessere', version: '1.0.0' },
    dsl: '0.1.0',
    root: 'Project',
    testRoot: 'TestSuite',
    components: [
      {
        package: '@acme/components',
        manifest: {
          types: {
            Project: {
              kind: 'project',
              id: 'none',
              schema: {
                type: 'object',
                properties: {
                  ...projectProperties,
                  Workflows: {
                    type: 'array',
                    items: { 'x-tessere': { component: { kind: 'workflow' } } },
                    'x-tessere': { inline: true },
                  },
                },
                additionalProperties: false,
              },
            },
            Workflow: {
              kind: 'workflow',
              id: 'required',
              schema: {
                type: 'object',
                properties: {
                  size: { type: 'integer', 'x-tessere': { expression: 'instantiation' } },
                  query: { type: 'string', 'x-tessere': { expression: 'instantiation' } },
                },
                additionalProperties: false,
              },
            },
            TestSuite: {
              kind: 'test',
              id: 'none',
              schema: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false },
            },
          },
        },
      },
    ],
    expressions: {
      default: 'js',
      engines: {
        js: { package: '@tessere/expression-javascript', scan: 'code' },
        xq: { package: '@acme/expression-xquery', scan: 'text' },
      },
    },
  });
}

const STANDARD = exportOf({ title: { type: 'string' } });
// Another distribution, whose Project has no title.
const OTHER = exportOf({ name: { type: 'string' } });

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tessere-checker-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function write(files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

function checker(lookup?: (directory: string) => CheckingDistribution, root?: string): Checker {
  const distributionOf = (directory: string): Promise<CheckingDistribution> =>
    Promise.resolve(lookup?.(directory) ?? { key: 'standard', exported: STANDARD, root });
  return new Checker(
    (path) => readFile(path, 'utf8'),
    distributionOf,
    () => [dir],
  );
}

// The problems of a result, as [script, file, line, code] for each, relative to the project.
function summary(result: CheckResult): [string, string, number, string | undefined][] {
  const rows: [string, string, number, string | undefined][] = [];
  for (const [script, byFile] of result) {
    for (const [file, problems] of byFile) {
      for (const { line, code } of problems) {
        rows.push([script.replaceAll(dir, '.'), file.replaceAll(dir, '.'), line, code]);
      }
    }
  }
  return rows;
}

describe('Checker', () => {
  it('checks a main file as tessere validate does', async () => {
    await write({ 'index.tess': 'Project\n  title = "Shop"\n  colour = "blue"\n\n  Workflow(a)\n    size = 3\n' });
    const result = await checker().check(join(dir, 'index.tess'));
    expect(summary(result)).toEqual([['./index.tess', './index.tess', 2, 'DSL_UNKNOWN_ATTRIBUTE']]);
  });

  it('checks an imported file as part of the scripts that import it, with every file of each', async () => {
    await write({
      'index.tess': 'Project\n  title = "Shop"\n  import "workflows/quote.tess"\n',
      'workflows/quote.tess': 'Workflow(quote)\n  size = "large"\n',
    });
    const result = await checker().check(join(dir, 'workflows/quote.tess'));
    expect([...(result.get(join(dir, 'index.tess'))?.keys() ?? [])]).toEqual([
      join(dir, 'index.tess'),
      join(dir, 'workflows/quote.tess'),
    ]);
    expect(summary(result)).toEqual([['./index.tess', './workflows/quote.tess', 1, 'DSL_INVALID_VALUE']]);
  });

  it('shows the problem of an import that fails at the file that imports it', async () => {
    await write({ 'index.tess': 'Project\n  title = "Shop"\n  import "missing.tess"\n' });
    const result = await checker().check(join(dir, 'index.tess'));
    const [problem] = result.get(join(dir, 'index.tess'))?.get(join(dir, 'index.tess')) ?? [];
    expect(problem).toMatchObject({
      code: 'DSL_IMPORT',
      file: join(dir, 'index.tess'),
      line: 2,
      column: 2,
      end: { line: 2, column: 23 },
    });
  });

  it('checks the expressions of the standard engines, and not those of an engine it does not have', async () => {
    await write({
      'index.tess': 'Project\n  Workflow(a)\n    size = {{ 2 * }}\n',
      'other/index.tess': 'Project\n  Workflow(b)\n    query = (xq){{ !!! not checked }}\n',
    });
    expect(summary(await checker().check(join(dir, 'index.tess')))).toEqual([
      ['./index.tess', './index.tess', 2, 'DSL_INVALID_EXPRESSION'],
    ]);
    expect(summary(await checker().check(join(dir, 'other/index.tess')))).toEqual([]);
    expect(checker().uncheckedOf({ key: 'standard', exported: STANDARD })).toEqual(['xq']);
  });

  it('checks a file that no script holds for its syntax only, its expressions included', async () => {
    await write({
      'index.tess': 'Project\n',
      'loose.tess': 'Workflow(a)\n  size = = 3\n  query = {{ 2 * }}\n  other = ?\n',
    });
    const result = await checker().check(join(dir, 'loose.tess'));
    expect(summary(result)).toEqual([
      [`syntax:./loose.tess`, './loose.tess', 1, 'DSL_SYNTAX'],
      [`syntax:./loose.tess`, './loose.tess', 3, 'DSL_SYNTAX'],
      [`syntax:./loose.tess`, './loose.tess', 2, 'DSL_INVALID_EXPRESSION'],
    ]);
  });

  it('checks every file of a script that has a syntax error, as far as it can be read', async () => {
    await write({
      'index.tess': 'Project\n  title = ?\n  import "workflows/quote.tess"\n',
      'workflows/quote.tess': 'Workflow(quote)\n  size = "big"\n',
    });
    expect(summary(await checker().check(join(dir, 'workflows/quote.tess')))).toEqual([
      ['./index.tess', './index.tess', 1, 'DSL_SYNTAX'],
      ['./index.tess', './workflows/quote.tess', 1, 'DSL_INVALID_VALUE'],
    ]);
  });

  it('gives the definitions of the scripts that hold a file, and of the scripts a test file is checked against', async () => {
    await write({
      'index.tess': 'Project\n  Workflow(a)\n  import "workflows/b.tess"\n',
      'workflows/b.tess': 'Workflow(b)\n',
      'index.test.tess': 'TestSuite\n',
    });
    const ids = async (file: string) =>
      (await checker().definitionsOf(join(dir, file))).map(({ id, kind }) => `${id} ${kind ?? ''}`);
    expect(await ids('workflows/b.tess')).toEqual(['a workflow', 'b workflow']);
    expect(await ids('index.test.tess')).toEqual(['a workflow', 'b workflow']);
  });

  it('gives the script files an import can name, relative to the file, as an import writes them', async () => {
    await write({
      'index.tess': 'Project\n',
      'index.test.tess': 'TestSuite\n',
      'workflows/b.tess': 'Workflow(b)\n',
      'shared/c.tess': 'Workflow(c)\n',
    });
    expect(await checker().importableFrom(join(dir, 'workflows/b.tess'))).toEqual([
      '../index.tess',
      '../shared/c.tess',
    ]);
    expect(await checker().importableFrom(join(dir, 'index.tess'))).toEqual(['./shared/c.tess', './workflows/b.tess']);
  });

  it('checks a test file attached to the script that holds the file it tests, with only its own problems', async () => {
    await write({
      'index.tess': 'Project\n  colour = "blue"\n',
      'index.test.tess': 'TestSuite\n  name = 42\n',
      'orphan.test.tess': 'TestSuite\n',
    });
    const result = await checker().check(join(dir, 'index.test.tess'));
    expect(summary(result)).toEqual([
      [`test:./index.test.tess:./index.tess`, './index.test.tess', 1, 'DSL_INVALID_VALUE'],
    ]);
    const orphan = await checker().check(join(dir, 'orphan.test.tess'));
    expect([...(orphan.get(`test:${join(dir, 'orphan.test.tess')}`)?.values() ?? [])].flat()).toEqual([]);
  });

  it("checks each script against its own project's distribution", async () => {
    await write({ 'a/index.tess': 'Project\n  title = "A"\n', 'b/index.tess': 'Project\n  title = "B"\n' });
    const lookup = (directory: string): CheckingDistribution =>
      directory.endsWith('b') ? { key: 'other', exported: OTHER } : { key: 'standard', exported: STANDARD };
    const check = checker(lookup);
    expect(summary(await check.check(join(dir, 'a/index.tess')))).toEqual([]);
    expect(summary(await check.check(join(dir, 'b/index.tess')))).toEqual([
      ['./b/index.tess', './b/index.tess', 1, 'DSL_UNKNOWN_ATTRIBUTE'],
    ]);
  });

  it('finds the scripts that import a file from beside them, in the workspace folder', async () => {
    await write({
      'services/orders/index.tess': 'Project\n  import "../../shared/common.tess"\n',
      'shared/common.tess': 'Workflow(common)\n  size = "big"\n',
    });
    const result = await checker(undefined, dir).check(join(dir, 'shared/common.tess'));
    expect(summary(result)).toEqual([['./services/orders/index.tess', './shared/common.tess', 1, 'DSL_INVALID_VALUE']]);
  });

  it('notes why a test file without a script is checked for its syntax only', async () => {
    await write({ 'alone.test.tess': 'TestSuite\n' });
    const result = await checker().check(join(dir, 'alone.test.tess'));
    const problems: readonly Problem[] =
      result.get(`test:${join(dir, 'alone.test.tess')}`)?.get(join(dir, 'alone.test.tess')) ?? [];
    expect(problems).toEqual([
      {
        severity: 'information',
        message: 'No main file is in its directory or above, so it is checked for its syntax only',
        file: join(dir, 'alone.test.tess'),
        line: 0,
        column: 0,
      },
    ]);
  });
});
