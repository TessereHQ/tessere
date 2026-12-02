import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { ExpressionEngines } from '@tessere/core';
import {
  Dsl,
  dslOptionsOf,
  InvalidExpressionException,
  isTestFile,
  LanguageService,
  Parser,
  ScriptFinder,
  UnexpectedTokenException,
} from '@tessere/dsl';
import type { Diagnostic, DistributionExport, SourceReader } from '@tessere/dsl';
import { enginesFor } from './Engines';

/** The distribution that checks the scripts of a directory. */
export type CheckingDistribution = {
  /** Changes whenever the export does. */
  readonly key: string;
  readonly exported: DistributionExport;
  /** The project root of the directory's scripts, when its folder sets one (DSL-123). */
  readonly root?: string | undefined;
};

/** Finds the distribution that checks the scripts of a directory. */
export type DistributionLookup = (directory: string) => Promise<CheckingDistribution>;

/** A problem in a file, as the editor shows it. */
export type Problem = {
  readonly severity: 'error' | 'warning' | 'information' | 'hint';
  /** The DSL's code (DSL-100), or undefined for a note of the extension's own. */
  readonly code?: string | undefined;
  readonly message: string;
  readonly file: string;
  /** Zero-based, as the DSL counts them. */
  readonly line: number;
  readonly column: number;
  /**
   * For a problem with an import: the file it imports, as an absolute path,
   * so that the problem is shown at the import, which the DSL doesn't
   * locate.
   */
  readonly imports?: string | undefined;
};

/**
 * What a check found: for each script it checked, the problems of each of
 * its files, with an empty list for a file that has none, so that problems
 * a file no longer has are cleared.
 */
export type CheckResult = ReadonlyMap<string, ReadonlyMap<string, readonly Problem[]>>;

// The DSL of one export: for scripts, for test files attached to them, and
// for what an editor asks of a position, such as a hover.
type Checking = {
  readonly engines: ExpressionEngines;
  readonly unchecked: readonly string[];
  readonly scripts: Dsl;
  readonly tests: Dsl | undefined;
  readonly language: LanguageService;
};

// The most files the search for the scripts that hold a file reads in a
// workspace folder.
const SCAN_LIMIT = 5000;

function isInside(path: string, folder: string): boolean {
  const between = relative(folder, path);
  return between === '' || (!between.startsWith('..') && !isAbsolute(between));
}

// The script files of a folder, at any depth, without those in
// node_modules or in folders whose names start with a dot.
async function scriptFilesIn(folder: string): Promise<string[]> {
  const found: string[] = [];
  const queue = [folder];
  for (let dir = queue.shift(); dir !== undefined && found.length < SCAN_LIMIT; dir = queue.shift()) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
        queue.push(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.tess')) {
        found.push(join(dir, entry.name));
      }
    }
  }
  return found;
}

// A DSL diagnostic as a problem of the file it belongs in. The problem of an
// import that can't be loaded is the importer's: the DSL places a file that
// can't be read, holds no blocks or is imported in a cycle at the start of
// that file, and a path that isn't allowed at the start of the importer.
function problemOf(diagnostic: Diagnostic, script: string): Problem {
  const { severity, code, message, location } = diagnostic;
  const file = location?.file ?? script;
  const [importer] = location?.importChain ?? [];
  const base = { severity, code, message, line: location?.line ?? 0, column: location?.column ?? 0 };
  if (code !== 'DSL_IMPORT') {
    return { ...base, file };
  }
  const path = /^Import path [^:]*: (.*)$/.exec(message)?.[1];
  if (path !== undefined) {
    return { ...base, file, imports: isAbsolute(path) ? path : join(dirname(file), path) };
  }
  return importer === undefined ? { ...base, file } : { ...base, file: importer, line: 0, column: 0, imports: file };
}

// The problems of the files of a script, with an empty list for each file
// that has none.
function byFile(problems: readonly Problem[], files: Iterable<string>): Map<string, Problem[]> {
  const found = new Map<string, Problem[]>();
  for (const file of files) {
    found.set(file, []);
  }
  for (const problem of problems) {
    const list = found.get(problem.file) ?? [];
    list.push(problem);
    found.set(problem.file, list);
  }
  return found;
}

/**
 * Checks the files of scripts as `tessere validate` and `tessere test` check
 * them, against the distribution of each script's project, from its export:
 * a file as part of the scripts that hold it (DSL-086), a test file attached
 * to the scripts that hold the file it tests, and a file that no script
 * holds for its syntax only.
 */
export class Checker {
  private readonly checkings = new Map<string, Checking>();

  /**
   * @param read Reads a file, as the editor has it.
   * @param distributionOf The distribution that checks a directory's scripts.
   * @param folders The workspace folders, in which the scripts that hold a
   *   file that the nearest don't are looked for.
   */
  constructor(
    private readonly read: SourceReader,
    private readonly distributionOf: DistributionLookup,
    private readonly folders: () => readonly string[] = () => [],
  ) {}

  /** Forgets what was built from the exports, after they changed. */
  forget(): void {
    this.checkings.clear();
  }

  /** The language service of the distribution that checks the scripts of a directory, for hovers. */
  async languageOf(directory: string): Promise<LanguageService> {
    return this.checkingOf(await this.distributionOf(directory)).language;
  }

  /** The selectors of the engines whose expressions aren't checked, in a distribution. */
  uncheckedOf(distribution: CheckingDistribution): readonly string[] {
    return this.checkingOf(distribution).unchecked;
  }

  /**
   * Checks a file: the problems of every file of each script that holds it,
   * by script.
   */
  async check(path: string): Promise<CheckResult> {
    const file = resolve(path);
    const first = await this.distributionOf(dirname(file));
    const finder = new ScriptFinder(this.checkingOf(first).scripts, { root: first.root });
    return isTestFile(file) ? this.checkTest(file, first, finder) : this.checkScript(file, first, finder);
  }

  private async checkScript(file: string, first: CheckingDistribution, finder: ScriptFinder): Promise<CheckResult> {
    let { found } = await finder.holdersOf(file);
    if (found.length === 0) {
      found = await this.holdersInFolder(file, finder);
    }
    if (found.length === 0) {
      const problems = await this.syntaxOf(file, this.checkingOf(first));
      return new Map([[`syntax:${file}`, byFile(problems, [file])]]);
    }
    const results = new Map<string, Map<string, Problem[]>>();
    for (const main of found) {
      const projectRoot = first.root ?? dirname(main);
      const checking = this.checkingOf(await this.distributionOf(projectRoot));
      const { diagnostics } = await checking.scripts.process(main, { projectRoot });
      const { files } = await finder.filesOf(main);
      results.set(
        main,
        byFile(
          diagnostics.map((diagnostic) => problemOf(diagnostic, main)),
          [main, ...files, file],
        ),
      );
    }
    return results;
  }

  private async checkTest(file: string, first: CheckingDistribution, finder: ScriptFinder): Promise<CheckResult> {
    const { scripts, problem } = await finder.scriptsOfTest(file);
    if (scripts.length === 0) {
      const problems = await this.syntaxOf(file, this.checkingOf(first));
      problems.push({
        severity: 'information',
        message: `${problem ?? 'No script holds it'}, so it is checked for its syntax only`,
        file,
        line: 0,
        column: 0,
      });
      return new Map([[`test:${file}`, byFile(problems, [file])]]);
    }
    const results = new Map<string, Map<string, Problem[]>>();
    for (const script of scripts) {
      const projectRoot = first.root ?? dirname(script);
      const checking = this.checkingOf(await this.distributionOf(projectRoot));
      const key = `test:${file}:${script}`;
      if (checking.tests === undefined) {
        results.set(key, byFile(await this.syntaxOf(file, checking), [file]));
        continue;
      }
      // The problems that are the test file's own: in it, or in a file that
      // only it imports, as tessere test reports them.
      const { diagnostics } = await checking.tests.process(script, { projectRoot, attach: [file] });
      const own = diagnostics.filter(
        ({ location }) => location?.file === file || (location?.importChain ?? []).includes(file),
      );
      results.set(
        key,
        byFile(
          own.map((diagnostic) => problemOf(diagnostic, file)),
          [file],
        ),
      );
    }
    return results;
  }

  // The main files of the file's workspace folder that hold it, for a file
  // that the nearest main files don't, such as one that sibling services
  // import from a folder of its own.
  private async holdersInFolder(file: string, finder: ScriptFinder): Promise<string[]> {
    const [folder] = this.folders()
      .filter((candidate) => isInside(file, candidate))
      .sort((a, b) => b.length - a.length);
    if (folder === undefined) {
      return [];
    }
    const holders: string[] = [];
    for (const candidate of await scriptFilesIn(folder)) {
      if (isTestFile(candidate) || !(await finder.mainsIn(dirname(candidate))).includes(candidate)) {
        continue;
      }
      const { diagnostics, files } = await finder.filesOf(candidate);
      if (diagnostics.length === 0 && files.includes(file)) {
        holders.push(candidate);
      }
    }
    return holders;
  }

  // The syntax errors of a file read on its own, as a file of blocks.
  private async syntaxOf(file: string, checking: Checking): Promise<Problem[]> {
    let source: string;
    try {
      source = await this.read(file);
    } catch {
      return [];
    }
    try {
      new Parser(source, checking.engines, { file, importChain: [] }).parse();
      return [];
    } catch (error) {
      if (!(error instanceof UnexpectedTokenException)) {
        throw error;
      }
      const { line, cursor } = error.getToken();
      const code = error instanceof InvalidExpressionException ? 'DSL_INVALID_EXPRESSION' : 'DSL_SYNTAX';
      return [{ severity: 'error', code, message: error.reason, file, line, column: cursor }];
    }
  }

  private checkingOf({ key, exported }: CheckingDistribution): Checking {
    let checking = this.checkings.get(key);
    if (checking === undefined) {
      const { engines, unchecked } = enginesFor(exported);
      checking = {
        engines: { default: exported.expressions.default, engines },
        unchecked,
        scripts: new Dsl(dslOptionsOf(exported, engines, this.read)),
        tests:
          exported.testRoot === undefined
            ? undefined
            : new Dsl(dslOptionsOf(exported, engines, this.read, { tests: true })),
        language: LanguageService.fromExport(exported),
      };
      this.checkings.set(key, checking);
    }
    return checking;
  }
}
