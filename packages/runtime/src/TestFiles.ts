import { glob, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { isTestFile, ScriptFinder, TEST_SUFFIX } from '@tessere/dsl';
import type { Dsl } from '@tessere/dsl';

/** The test files `tessere test` runs in a directory: every one in it, at any depth. */
export const TEST_FILES = '**/*.test.tess';

/** A test file, with the scripts it is checked against, or why it has none. */
export type SelectedTestFile = {
  readonly file: string;
  readonly scripts: readonly string[];
  /** Why no script was found for it. `scripts` is then empty. */
  readonly problem?: string;
};

export type FinderOptions = {
  /** The project root of every script, which the search for them doesn't leave. */
  root?: string;
  /** The script every test file is checked against, in place of those found. */
  script?: string;
};

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function testFileOf(file: string): string {
  return `${file.slice(0, -'.tess'.length)}${TEST_SUFFIX}`;
}

// The test files in a directory, at any depth, outside node_modules, in order.
async function testFilesIn(dir: string): Promise<string[]> {
  const found: string[] = [];
  const exclude = (path: string) => path.split(/[\\/]/).includes('node_modules');
  for await (const path of glob(TEST_FILES, { cwd: dir, exclude })) {
    found.push(resolve(dir, path));
  }
  return found.sort();
}

/**
 * Finds the test files `tessere test` runs, and the scripts each is checked
 * against, with the DSL's search for the scripts a file belongs to
 * (`ScriptFinder`, DSL-086): a test file `quote.test.tess` is checked against
 * the nearest scripts that hold `quote.tess`, or all of the nearest for a
 * test file that tests no file. The editor finds them the same way.
 */
export class TestFileFinder {
  private readonly finder: ScriptFinder;
  private readonly script: string | undefined;

  constructor(dsl: Dsl, options: FinderOptions = {}) {
    this.finder = new ScriptFinder(dsl, { root: options.root });
    this.script = options.script === undefined ? undefined : resolve(options.script);
  }

  /**
   * The test files of a path, each with the scripts it is checked against: a
   * directory's, at any depth, or a test file.
   *
   * @throws Error if the path doesn't exist, or is neither a directory nor a
   *   test file.
   */
  async select(path: string): Promise<SelectedTestFile[]> {
    const target = resolve(path);
    let directory: boolean;
    try {
      directory = (await stat(target)).isDirectory();
    } catch {
      throw new Error(`No such file or directory: ${path}`);
    }
    if (!directory && !isTestFile(target)) {
      // The test file of a file of a script, if it has one, is what was meant.
      const testFile = target.endsWith('.tess') ? testFileOf(target) : undefined;
      const hint =
        testFile !== undefined && (await isFile(testFile))
          ? `: its tests are in ${join(dirname(path), basename(testFile))}`
          : '';
      throw new Error(`${path} is neither a directory nor a test file, *${TEST_SUFFIX}${hint}`);
    }
    const selected: SelectedTestFile[] = [];
    for (const file of directory ? await testFilesIn(target) : [target]) {
      selected.push({ file, ...(await this.scriptsOf(file)) });
    }
    return selected;
  }

  private async scriptsOf(file: string): Promise<Omit<SelectedTestFile, 'file'>> {
    if (this.script !== undefined) {
      return { scripts: [this.script] };
    }
    const { scripts, problem } = await this.finder.scriptsOfTest(file);
    return problem === undefined ? { scripts } : { scripts, problem: `${problem}. Name its script with --script` };
  }
}
