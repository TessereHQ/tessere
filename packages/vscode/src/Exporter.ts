import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Source } from './Distribution';
import { BUNDLED_ENGINES } from './Protocol';

// Gets the export of a distribution, `tessere export components --json`, from
// its command or its image, and keeps it in the extension's storage, so that a
// distribution runs only to export, and a folder opened again has its export
// at once. Nothing here uses VS Code.

/** What a command wrote, and how it ended. */
export type RunResult = {
  /** The exit code, or null for a command that couldn't be started or was stopped. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

export type RunOptions = {
  readonly cwd: string;
  /** In milliseconds. */
  readonly timeout: number;
};

/** Runs a command, with its arguments, and collects what it writes. */
export type Runner = (command: string, args: readonly string[], options: RunOptions) => Promise<RunResult>;

/** What the client reads of an export: what names the distribution, and what it warns about. */
export type ExportSummary = {
  readonly distribution: { readonly name: string; readonly version: string };
  /** The version of the DSL that the distribution checks scripts with. */
  readonly dsl: string;
  /** The package of each expression engine, by its selector. */
  readonly engines: Readonly<Record<string, string>>;
};

/** A distribution's export, as a file that the language server reads. */
export type Exported = {
  readonly file: string;
  /** Changes whenever the export does. */
  readonly key: string;
  readonly summary: ExportSummary;
};

/** Why a distribution can't export, for the author. */
export class ExportFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportFailure';
  }
}

/** An image that isn't on the machine, which the author can choose to pull. */
export class MissingImage extends ExportFailure {
  constructor(readonly image: string) {
    super(`The image ${image} isn't on this machine`);
    this.name = 'MissingImage';
  }
}

export type ExporterOptions = {
  /** A folder of the extension's own, which keeps the exports, and in which commands run. */
  readonly storage: string;
  /** The Standard Distribution's export, built into the extension. */
  readonly builtin: string;
  readonly run: Runner;
  /** The Docker command, `tessere.docker.command`. */
  readonly docker: () => string;
  /**
   * Called when an export that was kept from an earlier session, and used at
   * once, turns out to have changed when it was made again.
   */
  readonly changed?: () => void;
};

/**
 * The options of `docker run` for an export: nothing mounted, no network, no capabilities and nothing written. Not
 * `--security-opt no-new-privileges`, which Docker installed as a snap refuses, since AppArmor then won't let its
 * confined daemon start the container's program; with no capabilities, a set-user-ID program gains none anyway.
 */
export const DOCKER_RUN_OPTIONS: readonly string[] = [
  '--rm',
  '--pull',
  'never',
  '--network',
  'none',
  '--read-only',
  '--tmpfs',
  '/tmp',
  '--cap-drop',
  'ALL',
];

const EXPORT_ARGS = ['export', 'components', '--json'];
const EXPORT_TIMEOUT = 120_000;

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The first lines of what a command wrote to stderr, without colors.
function reasonOf({ code, stderr }: RunResult): string {
  const lines = stripVTControlCharacters(stderr).trim().split(/\r?\n/).slice(0, 3).join(' ');
  return lines === '' ? `it ended with ${code === null ? 'no exit code' : `exit code ${code}`}` : lines;
}

// Why a distribution didn't export, to follow the sentence that says so. One
// that doesn't know `export` is older than `export components`, whether it
// has the `components` of earlier releases or not.
function whyNot(result: RunResult): string {
  return result.stderr.includes("Unknown command: 'export'")
    ? ': it is older than tessere export components, so its distribution needs a newer @tessere/distro'
    : `: ${reasonOf(result)}`;
}

/** What the client reads of an export, as `JSON.parse` gives it. */
export function summaryOf(value: unknown): ExportSummary {
  if (!isRecord(value) || typeof value.format !== 'number') {
    throw new ExportFailure(
      "What it printed isn't the export of a distribution, as tessere export components --json prints it",
    );
  }
  const { distribution, dsl, expressions } = value;
  const engines = isRecord(expressions) && isRecord(expressions.engines) ? expressions.engines : undefined;
  if (
    !isRecord(distribution) ||
    typeof distribution.name !== 'string' ||
    typeof distribution.version !== 'string' ||
    typeof dsl !== 'string' ||
    engines === undefined
  ) {
    throw new ExportFailure("The distribution's export doesn't name the distribution, its DSL and its engines");
  }
  return {
    distribution: { name: distribution.name, version: distribution.version },
    dsl,
    engines: Object.fromEntries(
      Object.entries(engines).map(([selector, engine]) => [
        selector,
        isRecord(engine) && typeof engine.package === 'string' ? engine.package : '',
      ]),
    ),
  };
}

function exportedOf(file: string, text: string): Exported {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ExportFailure("What it printed isn't JSON, as tessere export components --json prints it");
  }
  return { file, key: hashOf(text), summary: summaryOf(value) };
}

/**
 * The line of a version that compatible versions share: its major version,
 * and before 1.0 its minor one too (VER-008).
 */
export function lineOf(version: string): string {
  const [major = '0', minor = '0'] = version.split('.');
  return major === '0' ? `0.${minor}` : major;
}

/**
 * What the author should know about checking scripts against an export
 * in the editor: a DSL of another line than the extension's (VER-007), and
 * engines that the extension doesn't have, whose expressions aren't checked.
 *
 * @param dsl The version of the DSL that the extension checks scripts with.
 * @param command The name of the distribution's command, if it isn't `tessere`.
 */
export function warningsOf(summary: ExportSummary, dsl: string | undefined, command = 'tessere'): string[] {
  const warnings: string[] = [];
  const { name, version } = summary.distribution;
  if (dsl !== undefined && lineOf(dsl) !== lineOf(summary.dsl)) {
    warnings.push(
      `${name} ${version} checks scripts with version ${summary.dsl} of the DSL, and the editor with version ${dsl}, so they may disagree: ${command} validate decides`,
    );
  }
  for (const [selector, engine] of Object.entries(summary.engines)) {
    if (!BUNDLED_ENGINES.includes(engine)) {
      warnings.push(
        `Expressions of the engine '${selector}', ${engine === '' ? 'of no package' : engine}, aren't checked in the editor, which doesn't have it: ${command} validate checks them`,
      );
    }
  }
  return warnings;
}

/** A key for a source, under which its export is kept for the session. */
function idOf(source: Source): string {
  switch (source.kind) {
    case 'command':
      return `command:${source.command}`;
    case 'image':
      return `image:${source.image}`;
    case 'builtin':
      return 'builtin';
  }
}

/**
 * Gets the exports of distributions, once for each source in a session, and
 * keeps them in the extension's storage.
 */
export class Exporter {
  private readonly session = new Map<string, Promise<Exported>>();
  // The commands whose kept export has been made again in this session.
  private readonly refreshed = new Set<string>();
  // Whether an export kept from an earlier session may be given at once, as
  // it may until something changes in this one.
  private trustKept = true;

  constructor(private readonly options: ExporterOptions) {}

  /**
   * Forgets the exports of the session, after a distribution may have
   * changed, so that each is got again. A command is then run again before
   * its export is given, rather than its kept export given meanwhile.
   */
  forget(): void {
    this.session.clear();
    this.refreshed.clear();
    this.trustKept = false;
  }

  /**
   * The export of a source.
   *
   * @throws MissingImage for an image that isn't on the machine.
   * @throws ExportFailure for a source that can't export, saying why.
   */
  exportOf(source: Source): Promise<Exported> {
    const id = idOf(source);
    let exported = this.session.get(id);
    if (exported === undefined) {
      exported = this.load(source);
      this.session.set(id, exported);
      exported.catch(() => {
        this.session.delete(id);
      });
    }
    return exported;
  }

  /**
   * Pulls an image.
   *
   * @throws ExportFailure if Docker can't pull it.
   */
  async pull(image: string): Promise<void> {
    const result = await this.run(this.options.docker(), ['pull', image], 30 * 60_000);
    if (result.code !== 0) {
      throw new ExportFailure(`Docker can't pull ${image}: ${reasonOf(result)}`);
    }
  }

  private load(source: Source): Promise<Exported> {
    switch (source.kind) {
      case 'command':
        return this.fromCommand(source.command);
      case 'image':
        return this.fromImage(source.image);
      case 'builtin':
        return readFile(this.options.builtin, 'utf8').then((text) => exportedOf(this.options.builtin, text));
    }
  }

  // A command's export: the one kept from an earlier session, at once, made
  // again in the background, until something changes in this session, or
  // else made now.
  private async fromCommand(command: string): Promise<Exported> {
    const file = join(this.options.storage, 'exports', `command-${hashOf(command)}.json`);
    const kept = this.trustKept ? await readFile(file, 'utf8').catch(() => undefined) : undefined;
    if (kept !== undefined) {
      let exported: Exported | undefined;
      try {
        exported = exportedOf(file, kept);
      } catch {
        // An export that can't be read is made again.
      }
      if (exported !== undefined) {
        if (!this.refreshed.has(command)) {
          this.refreshed.add(command);
          void this.refresh(command, file, kept);
        }
        return exported;
      }
    }
    return this.keep(file, await this.runCommand(command));
  }

  private async refresh(command: string, file: string, kept: string): Promise<void> {
    try {
      const text = await this.runCommand(command);
      if (text !== kept) {
        await this.keep(file, text);
        this.session.delete(`command:${command}`);
        this.options.changed?.();
      }
    } catch {
      // The kept export stays, and the next time the command is asked for,
      // it fails as it does now.
    }
  }

  private async runCommand(command: string): Promise<string> {
    const result = await this.run(command, EXPORT_ARGS, EXPORT_TIMEOUT);
    if (result.code !== 0) {
      throw new ExportFailure(`${command} can't export its distribution${whyNot(result)}`);
    }
    return result.stdout;
  }

  // An image's export, kept by the image's id, so that a new image under the
  // same tag, after a pull, is exported again.
  private async fromImage(image: string): Promise<Exported> {
    const docker = this.options.docker();
    const inspected = await this.run(docker, ['image', 'inspect', '--format', '{{.Id}}', image], 30_000);
    if (inspected.code !== 0) {
      if (/no such (?:image|object)/i.test(inspected.stderr)) {
        throw new MissingImage(image);
      }
      throw new ExportFailure(`Docker can't inspect ${image}: ${reasonOf(inspected)}`);
    }
    const file = join(this.options.storage, 'exports', `image-${hashOf(inspected.stdout.trim())}.json`);
    const kept = await readFile(file, 'utf8').catch(() => undefined);
    if (kept !== undefined) {
      try {
        return exportedOf(file, kept);
      } catch {
        // An export that can't be read is made again.
      }
    }
    const result = await this.run(docker, ['run', ...DOCKER_RUN_OPTIONS, image, ...EXPORT_ARGS], EXPORT_TIMEOUT);
    if (result.code !== 0) {
      throw new ExportFailure(`The image ${image} can't export its distribution${whyNot(result)}`);
    }
    return this.keep(file, result.stdout);
  }

  private async keep(file: string, text: string): Promise<Exported> {
    const exported = exportedOf(file, text);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    return exported;
  }

  // Runs a command in the extension's own folder, so that no file of a
  // project, such as its .env, is read.
  private async run(command: string, args: readonly string[], timeout: number): Promise<RunResult> {
    await mkdir(this.options.storage, { recursive: true });
    return this.options.run(command, args, { cwd: this.options.storage, timeout });
  }
}
