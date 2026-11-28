import { glob, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { Dsl, FilesResult } from '@tessere/dsl';

/** The test files `tessere test` runs in a directory: every one in it, at any depth. */
export const TEST_FILES = '**/*.test.tess';

const TEST_SUFFIX = '.test.tess';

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

// The main files of the nearest directory that has any, and those of them
// that fit, such as those that hold a file.
type Nearest = { readonly mains: readonly string[]; readonly found: readonly string[] };

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

// The file a test file tests: `quote.test.tess` tests `quote.tess`.
function subjectOf(testFile: string): string {
  return `${testFile.slice(0, -TEST_SUFFIX.length)}.tess`;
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

// Why no script holds a file: no main file is near it, or those nearest to
// it, named relative to the file, don't import it.
function unheld(file: string, { mains }: Nearest): string {
  if (mains.length === 0) {
    return "it isn't a main file, and no directory from its own up has one";
  }
  const names = mains.map((main) => relative(dirname(file), main)).join(', ');
  return `it isn't a main file, and the main files nearest to it don't import it: ${names}`;
}

/**
 * Finds the test files `tessere test` runs, and the scripts each is checked
 * against. The main files of the nearest directory that has any, from the
 * test file's own up, are its candidates. A test file `quote.test.tess`
 * tests `quote.tess` beside it, if there is one, and is checked against
 * those of them that hold that file: it itself, if it is a main file, or
 * those that import it, at any depth (DSL-086). A test file that tests no
 * file is checked against all of them. Files are found on disk, and read
 * with the DSL's reader.
 */
export class TestFileFinder {
  // The main files directly in each directory, and the files of each script.
  private readonly mains = new Map<string, Promise<string[]>>();
  private readonly loaded = new Map<string, Promise<FilesResult>>();
  private readonly root: string | undefined;
  private readonly script: string | undefined;

  constructor(
    private readonly dsl: Dsl,
    options: FinderOptions = {},
  ) {
    this.root = options.root === undefined ? undefined : resolve(options.root);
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
    if (!directory && !target.endsWith(TEST_SUFFIX)) {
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
    const subject = subjectOf(file);
    if (await isFile(subject)) {
      const nearest = await this.holdersOf(subject);
      return nearest.found.length > 0
        ? { scripts: nearest.found }
        : {
            scripts: [],
            problem: `No script holds ${basename(subject)}, the file it tests: ${unheld(subject, nearest)}. Name its script with --script`,
          };
    }
    const { found } = await this.nearest(dirname(file), () => Promise.resolve(true));
    return found.length > 0
      ? { scripts: found }
      : { scripts: [], problem: 'No main file is in its directory or above. Name its script with --script' };
  }

  // The nearest main files that hold a file, by being it or importing it, at
  // any depth. One that can't be loaded might hold any, so it does: its
  // problems are then reported, rather than that no script holds the file.
  private holdersOf(file: string): Promise<Nearest> {
    return this.nearest(dirname(file), async (main) => {
      const { diagnostics, files } = await this.filesOf(main);
      return diagnostics.length > 0 || files.includes(file);
    });
  }

  // The main files of the nearest directory, from `dir` up, that has any,
  // and those of them that fit. The search stops there, so that it never
  // leaves a project that has main files, and doesn't go above the project
  // root, if one is given.
  private async nearest(dir: string, fits: (main: string) => Promise<boolean>): Promise<Nearest> {
    for (let current = dir; ; current = dirname(current)) {
      const mains = await this.mainsIn(current);
      if (mains.length > 0) {
        const found: string[] = [];
        for (const main of mains) {
          if (await fits(main)) {
            found.push(main);
          }
        }
        return { mains, found };
      }
      if (current === this.root || dirname(current) === current) {
        return { mains: [], found: [] };
      }
    }
  }

  // The main files directly in a directory, in order. A directory that can't
  // be read has none.
  private mainsIn(dir: string): Promise<string[]> {
    let mains = this.mains.get(dir);
    if (mains === undefined) {
      mains = (async () => {
        let names: string[];
        try {
          const entries = await readdir(dir, { withFileTypes: true });
          names = entries.filter((entry) => entry.isFile()).map(({ name }) => name);
        } catch {
          return [];
        }
        const found: string[] = [];
        for (const name of names.sort()) {
          const file = join(dir, name);
          if (name.endsWith('.tess') && !name.endsWith(TEST_SUFFIX) && (await this.dsl.isMainFile(file))) {
            found.push(file);
          }
        }
        return found;
      })();
      this.mains.set(dir, mains);
    }
    return mains;
  }

  private filesOf(main: string): Promise<FilesResult> {
    let files = this.loaded.get(main);
    if (files === undefined) {
      files = this.dsl.files(main, { projectRoot: this.root ?? dirname(main) });
      this.loaded.set(main, files);
    }
    return files;
  }
}
