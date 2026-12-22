import { matchesGlob } from 'node:path';
import type { IResolver, SourceLocation } from '@tessere/core';
import { Sandbox, SandboxError } from '@tessere/connector-filesystem';
import type { WorkflowCall } from './WorkflowCall';

/** A kind of change to a file. */
export type ChangeKind = 'created' | 'changed' | 'deleted';

const KINDS: readonly ChangeKind[] = ['created', 'changed', 'deleted'];
const DEFAULT_KINDS: readonly ChangeKind[] = ['created', 'changed'];

// The characters that make a part of a pattern more than a name.
const MAGIC = /[*?[\]{}()!+@]/;

// A pattern as the sandbox takes paths: relative to the root, without `..`,
// `\` or a NUL. A leading `!`, which negates a glob, is refused: what to
// leave out goes in `ignore`.
function patternOf(pattern: unknown, watcher: string, list: string): string {
  if (typeof pattern !== 'string') {
    throw new Error(`The ${list} of the watcher '${watcher}' must be strings, such as 'inbox/*.json'`);
  }
  if (pattern.startsWith('!')) {
    throw new Error(
      `The pattern '${pattern}' of the watcher '${watcher}' starts with '!': put what to leave out in ignore`,
    );
  }
  let normalized: string;
  try {
    normalized = Sandbox.normalize(pattern);
  } catch (error) {
    if (error instanceof SandboxError) {
      throw new Error(`${error.message.replace(/^The path/, 'The pattern')}, in the watcher '${watcher}'`, {
        cause: error,
      });
    }
    throw error;
  }
  if (normalized === '.') {
    throw new Error(`The pattern '${pattern}' of the watcher '${watcher}' names no file: give one such as '**'`);
  }
  return normalized;
}

/**
 * Where the listener watches for a pattern: its directory part, up to the
 * first part with a wildcard, or the file itself for a pattern without one.
 * `.` for the root.
 */
export function baseOf(pattern: string): string {
  const parts = pattern.split('/');
  const first = parts.findIndex((part) => MAGIC.test(part));
  if (first === -1) {
    return pattern;
  }
  return first === 0 ? '.' : parts.slice(0, first).join('/');
}

/**
 * One kind of file a filesystem listener reacts to: the script type
 * `FilesystemListener/Watcher`. Its `paths` are patterns relative to the
 * listener's root, such as `inbox/*.json`, one file's path, or `**` for any
 * file, and each change to a file they match, of a kind it takes, runs its
 * one workflow or agent.
 */
export class Watcher {
  private readonly call: WorkflowCall;
  private readonly paths: readonly string[];
  private readonly ignore: readonly string[];
  private readonly kinds: readonly ChangeKind[];
  private readonly existing: boolean;
  private readonly enabled: boolean;

  /**
   * @param paths Patterns of the files it matches, relative to the root.
   * @param ignore Patterns of the files it leaves out. Undefined for none.
   * @param on The kinds of change it takes. Undefined for `created` and `changed`.
   * @param existing Whether the files there when the listener starts are
   *   `created`. Undefined for false.
   * @param enabled Whether it matches anything. Undefined for true.
   * @param workflow The call of a workflow, if the watcher calls one.
   * @param agent The call of an agent, if it calls one.
   * @param source Where the watcher is written, which the debug points of the
   *   changes it handles are at (`$source`).
   * @param traced Values, by name, that the watcher's span records as
   *   `tessere.telemetry.<name>`, once a change it handles is handled (OBS-013).
   *   Undefined for none.
   * @throws Error unless exactly one of `workflow` and `agent` is given, or
   *   if a pattern is not one, or a kind of change is not one.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    paths: readonly string[],
    ignore: readonly string[] | undefined,
    on: readonly ChangeKind[] | undefined,
    existing: boolean | undefined,
    enabled: boolean | undefined,
    workflow: WorkflowCall | undefined,
    agent: WorkflowCall | undefined,
    private readonly source?: SourceLocation,
    private readonly traced?: Readonly<Record<string, IResolver>>,
  ) {
    const call = workflow ?? agent;
    if (call === undefined || (workflow !== undefined && agent !== undefined)) {
      throw new Error(`The watcher '${id}' calls exactly one workflow or agent`);
    }
    if (!Array.isArray(paths) || paths.length === 0) {
      throw new Error(`The watcher '${id}' needs at least one pattern in paths`);
    }
    this.call = call;
    this.paths = paths.map((pattern) => patternOf(pattern, id, 'paths'));
    this.ignore = (ignore ?? []).map((pattern) => patternOf(pattern, id, 'ignore'));
    this.kinds = on ?? DEFAULT_KINDS;
    for (const kind of this.kinds) {
      if (!KINDS.includes(kind)) {
        throw new Error(`The watcher '${id}' takes '${kind}', which is not one of ${KINDS.join(', ')}`);
      }
    }
    this.existing = existing ?? false;
    this.enabled = enabled ?? true;
  }

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  /** Its patterns, normalized. */
  getPaths(): readonly string[] {
    return this.paths;
  }

  /** The kinds of change it takes. */
  getKinds(): readonly ChangeKind[] {
    return this.kinds;
  }

  /** The call of the workflow or agent the watcher runs. */
  getCall(): WorkflowCall {
    return this.call;
  }

  /** Its `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.traced;
  }

  takesExisting(): boolean {
    return this.existing;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Where the listener watches for its patterns, relative to the root. */
  bases(): string[] {
    return [...new Set(this.paths.map(baseOf))];
  }

  /**
   * Whether it handles a change: it is enabled, it takes the kind, and its
   * patterns match the path and its ignore doesn't. A file that was there
   * when the listener started is a change only for a watcher that takes the
   * files that exist.
   */
  handles(kind: ChangeKind, path: string, existing: boolean): boolean {
    return (
      this.enabled &&
      this.kinds.includes(kind) &&
      (!existing || this.existing) &&
      this.paths.some((pattern) => matchesGlob(path, pattern)) &&
      !this.ignore.some((pattern) => matchesGlob(path, pattern))
    );
  }
}
