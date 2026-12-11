import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { Dsl, FilesResult } from './Dsl';

/** What a test file's name ends with: `quote.test.tess` tests `quote.tess` (CLI-004). */
export const TEST_SUFFIX = '.test.tess';

/** Whether a file is a test file, by its name. */
export function isTestFile(path: string): boolean {
  return path.endsWith(TEST_SUFFIX);
}

/** The file a test file tests: `quote.test.tess` tests `quote.tess`. */
export function subjectOf(testFile: string): string {
  return `${testFile.slice(0, -TEST_SUFFIX.length)}.tess`;
}

/**
 * The main files of the nearest directory that has any, and those of them
 * that fit, such as those that hold a file.
 */
export type NearestScripts = {
  readonly mains: readonly string[];
  readonly found: readonly string[];
};

/** The scripts a test file is checked against, or why it has none. */
export type TestScripts = {
  readonly scripts: readonly string[];
  /** Why no script was found for it, as a sentence. `scripts` is then empty. */
  readonly problem?: string;
};

export type ScriptFinderOptions = {
  /** The project root of every script, which the search for them doesn't go above. */
  root?: string | undefined;
};

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

// Why no script holds a file: no main file is near it, or those nearest to
// it, named relative to the file, don't import it.
function unheld(file: string, { mains }: NearestScripts): string {
  if (mains.length === 0) {
    return "it isn't a main file, and no directory from its own up has one";
  }
  const names = mains.map((main) => relative(dirname(file), main)).join(', ');
  return `it isn't a main file, and the main files nearest to it don't import it: ${names}`;
}

/**
 * Finds the scripts a file belongs to (DSL-086), for the tools that check a
 * file as part of a script, such as `tessere test` and an editor. A file's
 * candidates are the main files of the nearest directory that has any, from
 * the file's own up. It belongs to those of them that hold it: itself, if it
 * is a main file, or those that import it, at any depth. Directories are read
 * from disk, and files with the DSL's reader. What it finds is kept, so a
 * finder serves one search, or a run of them over files that don't change.
 */
export class ScriptFinder {
  // The main files directly in each directory, and the files of each script.
  private readonly mains = new Map<string, Promise<string[]>>();
  private readonly loaded = new Map<string, Promise<FilesResult>>();
  private readonly root: string | undefined;

  constructor(
    private readonly dsl: Dsl,
    options: ScriptFinderOptions = {},
  ) {
    this.root = options.root === undefined ? undefined : resolve(options.root);
  }

  /**
   * The nearest main files that hold a file, by being it or by importing it,
   * at any depth. One that can't be read, or an import of which fails, might
   * hold any, so it does: its problems are then reported, rather than that no
   * script holds the file. A syntax error doesn't hide a file, since what
   * follows it is read all the same (DSL-101).
   */
  holdersOf(file: string): Promise<NearestScripts> {
    const target = resolve(file);
    return this.nearest(dirname(target), async (main) => {
      const { diagnostics, files } = await this.filesOf(main);
      return (
        files.includes(target) ||
        diagnostics.some(({ code }) => code === 'DSL_SCRIPT_NOT_FOUND' || code === 'DSL_IMPORT')
      );
    });
  }

  /**
   * The scripts a test file is checked against: those of the nearest main
   * files that hold the file it tests, `quote.tess` beside `quote.test.tess`,
   * if there is one, or all of them for a test file that tests no file.
   */
  async scriptsOfTest(testFile: string): Promise<TestScripts> {
    const file = resolve(testFile);
    const subject = subjectOf(file);
    if (await isFile(subject)) {
      const nearest = await this.holdersOf(subject);
      return nearest.found.length > 0
        ? { scripts: nearest.found }
        : {
            scripts: [],
            problem: `No script holds ${basename(subject)}, the file it tests: ${unheld(subject, nearest)}`,
          };
    }
    const { found } = await this.nearest(dirname(file), () => Promise.resolve(true));
    return found.length > 0
      ? { scripts: found }
      : { scripts: [], problem: 'No main file is in its directory or above' };
  }

  /**
   * The main files of the nearest directory, from `dir` up, that has any,
   * and those of them that fit. The search stops there, so that it never
   * leaves a project that has main files, and doesn't go above the project
   * root, if one is given.
   */
  async nearest(dir: string, fits: (main: string) => Promise<boolean>): Promise<NearestScripts> {
    for (let current = resolve(dir); ; current = dirname(current)) {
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

  /**
   * The main files directly in a directory, in order. Test files are never
   * main files, and a directory that can't be read has none.
   */
  mainsIn(dir: string): Promise<string[]> {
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
          if (name.endsWith('.tess') && !isTestFile(name) && (await this.dsl.isMainFile(file))) {
            found.push(file);
          }
        }
        return found;
      })();
      this.mains.set(dir, mains);
    }
    return mains;
  }

  /** The files of a script: its main file and those it imports, at any depth. */
  filesOf(main: string): Promise<FilesResult> {
    let files = this.loaded.get(main);
    if (files === undefined) {
      files = this.dsl.files(main, { projectRoot: this.root ?? dirname(main) });
      this.loaded.set(main, files);
    }
    return files;
  }
}
