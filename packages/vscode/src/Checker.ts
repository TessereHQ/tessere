import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Dsl, dslOptionsOf, isTestFile, LanguageService, ScriptFinder } from '@tessere/dsl';
import type {
  Diagnostic,
  DistributionExport,
  Fix,
  IdSite,
  Position,
  ScriptDefinition,
  SourceReader,
} from '@tessere/dsl';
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
   * Where what the problem concerns ends, when the DSL knows it (DSL-100).
   * Undefined for a point, such as where an engine finds an error.
   */
  readonly end?: Position | undefined;
  /** The fixes the DSL suggests for it, such as the name that was meant (DSL-100). */
  readonly fixes?: readonly Fix[] | undefined;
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

// A DSL diagnostic as a problem of the file it is in. The DSL reports the
// problem of an import where the import is written.
function problemOf(diagnostic: Diagnostic, script: string): Problem {
  const { severity, code, message, location, fixes } = diagnostic;
  return {
    severity,
    code,
    message,
    file: location?.file ?? script,
    line: location?.line ?? 0,
    column: location?.column ?? 0,
    end: location?.end,
    fixes,
  };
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

  /**
   * The definitions that a file's references can name (DSL-062): those of
   * the scripts that hold it, or, for a test file, of the scripts it is
   * checked against, the first of each id.
   */
  async definitionsOf(path: string): Promise<ScriptDefinition[]> {
    const definitions = new Map<string, ScriptDefinition>();
    for (const { main, projectRoot, checking } of await this.scriptsOf(path)) {
      for (const definition of await checking.scripts.definitions(main, { projectRoot })) {
        if (!definitions.has(definition.id)) {
          definitions.set(definition.id, definition);
        }
      }
    }
    return [...definitions.values()];
  }

  /**
   * Where the ids of the scripts that hold a file are written, in every
   * file of them: the blocks with ids of their own, and the references to
   * ids, each once. A file that no script holds gives its own.
   */
  async idsOf(path: string): Promise<{ blocks: IdSite[]; references: IdSite[] }> {
    const file = resolve(path);
    const scripts = await this.scriptsOf(file);
    const blocks = new Map<string, IdSite>();
    const references = new Map<string, IdSite>();
    const add = (into: Map<string, IdSite>, sites: readonly IdSite[]): void => {
      for (const site of sites) {
        const { file: at, line, column } = site.location;
        into.set(`${at ?? ''}:${line}:${column}`, site);
      }
    };
    for (const { main, projectRoot, checking } of scripts) {
      const ids = await checking.scripts.ids(main, { projectRoot });
      add(blocks, ids.blocks);
      add(references, ids.references);
    }
    if (scripts.length === 0) {
      const first = await this.distributionOf(dirname(file));
      const ids = await this.checkingOf(first).scripts.ids(file, { projectRoot: first.root ?? dirname(file) });
      add(blocks, ids.blocks);
      add(references, ids.references);
    }
    return { blocks: [...blocks.values()], references: [...references.values()] };
  }

  // The scripts that hold a file, or that a test file is checked against,
  // each with its project root and the DSL of its distribution.
  private async scriptsOf(path: string): Promise<{ main: string; projectRoot: string; checking: Checking }[]> {
    const file = resolve(path);
    const first = await this.distributionOf(dirname(file));
    const finder = new ScriptFinder(this.checkingOf(first).scripts, { root: first.root });
    let mains: readonly string[];
    if (isTestFile(file)) {
      mains = (await finder.scriptsOfTest(file)).scripts;
    } else {
      const { found } = await finder.holdersOf(file);
      mains = found.length > 0 ? found : await this.holdersInFolder(file, finder);
    }
    const scripts: { main: string; projectRoot: string; checking: Checking }[] = [];
    for (const main of mains) {
      const projectRoot = first.root ?? dirname(main);
      scripts.push({ main, projectRoot, checking: this.checkingOf(await this.distributionOf(projectRoot)) });
    }
    return scripts;
  }

  /**
   * The script files that an import in a file can name, relative to its
   * directory, as an import writes them: those of its workspace folder, or
   * of its directory outside one, but test files and the file itself.
   */
  async importableFrom(path: string): Promise<string[]> {
    const file = resolve(path);
    const [folder] = this.folders()
      .filter((candidate) => isInside(file, candidate))
      .sort((a, b) => b.length - a.length);
    const files = await scriptFilesIn(folder ?? dirname(file));
    return files
      .filter((candidate) => candidate !== file && !isTestFile(candidate))
      .map((candidate) => {
        const written = relative(dirname(file), candidate).split(sep).join('/');
        return written.startsWith('../') ? written : `./${written}`;
      });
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
      const { files } = await finder.filesOf(candidate);
      if (files.includes(file)) {
        holders.push(candidate);
      }
    }
    return holders;
  }

  // The problems of a file read on its own, as a file of blocks: its syntax
  // errors, and those of its expressions.
  private async syntaxOf(file: string, checking: Checking): Promise<Problem[]> {
    return (await checking.scripts.checkSyntax(file)).map((diagnostic) => problemOf(diagnostic, file));
  }

  private checkingOf({ key, exported }: CheckingDistribution): Checking {
    let checking = this.checkings.get(key);
    if (checking === undefined) {
      const { engines, unchecked } = enginesFor(exported);
      checking = {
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
