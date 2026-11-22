import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join, posix, relative, resolve, sep } from 'node:path';
import { DomainError } from '@tessere/core';

/**
 * Why the sandbox refused a path: it is not a path it takes (`invalid-path`),
 * it names a place outside the root (`outside-root`), or it leads out of the
 * root through a link (`link-outside-root`).
 */
export type Refusal = 'invalid-path' | 'outside-root' | 'link-outside-root';

/** A path that the sandbox refused, with the reason. */
export class SandboxError extends DomainError {
  constructor(
    message: string,
    public readonly reason: Refusal,
  ) {
    super(message);
  }
}

/**
 * What an entry is, as the system says: the part of Node's `Stats` that the
 * sandbox's users read.
 */
export type EntryStats = {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  /** Bytes. */
  readonly size: number;
  /** The type and permissions, as `stat(2)` gives them. */
  readonly mode: number;
  readonly mtime: Date;
};

/**
 * Where a path is, once resolved through any links on the way: the place
 * itself if it exists, or else its nearest ancestor that does, and the names
 * below that ancestor that don't exist yet.
 */
export type Location =
  | {
      readonly exists: true;
      /** The path, relative to the root, as `Sandbox.normalize` gives it. */
      readonly path: string;
      /** Where it really is: absolute, without links, inside the root. */
      readonly real: string;
      /** What it is. `real` holds no link, so these are its own stats. */
      readonly stats: EntryStats;
    }
  | {
      readonly exists: false;
      readonly path: string;
      /** Where its nearest ancestor that exists really is, inside the root. */
      readonly ancestor: string;
      /** The names below `ancestor` that don't exist, the last the path's own. */
      readonly missing: readonly string[];
    };

// The longest a path may be in a message, so that a path sent to get out
// can't fill a log.
const SHOWN = 200;

/** A path as messages show it: quoted, without control characters, and cut short if it is long. */
export function shown(path: string): string {
  // Everything but printable ASCII and what lies beyond it: the control
  // characters, which are written as escapes.
  const clean = path.replace(/[^ -~\u0080-￿]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `'${clean.length > SHOWN ? `${clean.slice(0, SHOWN)}…` : clean}'`;
}

// The code of an error of the system, such as ENOENT. Errors are told by
// their shape, since those of Node's own modules may come from another realm.
function codeOf(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : undefined;
}

// Whether an error of the system means that a path, or a directory on the
// way to it, doesn't exist.
function isMissing(error: unknown): boolean {
  const code = codeOf(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * A root directory, and the rules that keep paths inside it. The filesystem
 * connector resolves every path it is given through it, and the filesystem
 * listener checks its patterns with it, so that a path the listener gives is
 * one the connector takes.
 *
 * A path is relative to the root, with `/` between its parts. It is resolved
 * through the links on its way before it is used, and refused when it leads
 * outside the root. This protects against paths that come from data, such as
 * a request's parameters or a model's answer, not against another program
 * that changes the directories inside the root at the same time.
 */
export class Sandbox {
  // The root with a separator after it, for telling what is inside.
  private readonly prefix: string;

  // The root is where it really is: absolute, and without links.
  private constructor(public readonly root: string) {
    this.prefix = root.endsWith(sep) ? root : root + sep;
  }

  /**
   * The sandbox of a root directory, resolved where it really is, through
   * any links in it. A relative root is relative to the working directory.
   *
   * @throws Error if the root doesn't exist, unless `create` is set, or is
   *   not a directory.
   */
  static open(root: string, options: { create?: boolean } = {}): Sandbox {
    if (typeof root !== 'string' || root === '') {
      throw new Error('The root must be the path of a directory');
    }
    const absolute = resolve(root);
    if (options.create === true) {
      mkdirSync(absolute, { recursive: true });
    }
    let real: string;
    try {
      real = realpathSync(absolute);
    } catch (error) {
      if (isMissing(error)) {
        throw new Error(`The root '${root}' does not exist`, { cause: error });
      }
      throw new Error(`The root '${root}' cannot be resolved: ${codeOf(error) ?? String(error)}`, { cause: error });
    }
    if (!statSync(real).isDirectory()) {
      throw new Error(`The root '${root}' is not a directory`);
    }
    return new Sandbox(real);
  }

  /**
   * A path as the sandbox takes it: relative to the root, with `/` between
   * its parts, and without `.` parts or repeated slashes. `.` is the root
   * itself, which an empty path is too. Nothing is looked at on disk.
   *
   * @throws SandboxError if the path holds a NUL character or a `\`, is
   *   absolute, or has a `..` part.
   */
  static normalize(path: string): string {
    if (path.includes('\u0000')) {
      throw new SandboxError(`The path ${shown(path)} contains a NUL character`, 'invalid-path');
    }
    if (path.includes('\\')) {
      throw new SandboxError(
        `The path ${shown(path)} contains '\\': the parts of a path are separated by '/'`,
        'invalid-path',
      );
    }
    if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
      throw new SandboxError(`The path ${shown(path)} is absolute: paths are relative to the root`, 'outside-root');
    }
    const parts = path.split('/').filter((part) => part !== '' && part !== '.');
    if (parts.includes('..')) {
      const lexical = posix.normalize(parts.join('/'));
      if (lexical === '..' || lexical.startsWith('../')) {
        throw new SandboxError(`The path ${shown(path)} leaves the root`, 'outside-root');
      }
      throw new SandboxError(`The path ${shown(path)} contains '..'`, 'invalid-path');
    }
    return parts.length === 0 ? '.' : parts.join('/');
  }

  /** Whether a real, absolute path is the root or inside it. */
  contains(real: string): boolean {
    return real === this.root || real.startsWith(this.prefix);
  }

  /** A real path inside the root, relative to it with `/`; `.` for the root. Undefined for one outside. */
  relative(real: string): string | undefined {
    if (!this.contains(real)) {
      return undefined;
    }
    const path = relative(this.root, real);
    return path === '' ? '.' : path.split(sep).join('/');
  }

  /** Where a normalized path is under the root, before any link on its way is resolved. */
  absolute(path: string): string {
    return path === '.' ? this.root : join(this.root, ...path.split('/'));
  }

  /**
   * Where a normalized path really is, through any links on its way, or its
   * nearest ancestor that exists, if it doesn't.
   *
   * @throws SandboxError if the path, or its nearest ancestor that exists,
   *   is outside the root, which only a link can make it.
   * @throws Error of the system, such as `EACCES` or `ELOOP`, if the path
   *   can't be resolved.
   */
  async locate(path: string): Promise<Location> {
    try {
      const real = await realpath(this.absolute(path));
      this.check(real, path);
      return { exists: true, path, real, stats: await lstat(real) };
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }

    // It doesn't exist: find the nearest ancestor that does, which must be
    // inside the root too, so that a path that leads out through a link
    // isn't answered as missing, which would tell what is outside.
    const parts = path === '.' ? [] : path.split('/');
    for (let count = parts.length - 1; count >= 0; count -= 1) {
      try {
        const real = await realpath(join(this.root, ...parts.slice(0, count)));
        this.check(real, path);
        return { exists: false, path, ancestor: real, missing: parts.slice(count) };
      } catch (error) {
        if (!isMissing(error)) {
          throw error;
        }
      }
    }
    throw new Error('The root no longer exists');
  }

  /**
   * Creates the directories `names` below `ancestor`, one at a time, and
   * gives where the last really is. A directory that something else made
   * meanwhile is used only if it really is a directory inside the root.
   *
   * @throws SandboxError if a directory on the way leads out of the root.
   * @throws Error of the system, such as `ENOTDIR` if something on the way is
   *   a file.
   */
  async createDirectories(ancestor: string, names: readonly string[], path: string): Promise<string> {
    let directory = ancestor;
    for (const name of names) {
      const next = join(directory, name);
      try {
        await mkdir(next);
        directory = next;
        continue;
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') {
          throw error;
        }
      }
      const real = await realpath(next);
      this.check(real, path);
      if (!(await lstat(real)).isDirectory()) {
        throw Object.assign(new Error(`'${name}' is not a directory`), { code: 'ENOTDIR' });
      }
      directory = real;
    }
    return directory;
  }

  // Refuses a real path outside the root. A normalized path can only get
  // there through a link.
  private check(real: string, path: string): void {
    if (!this.contains(real)) {
      throw new SandboxError(`The path ${shown(path)} leads outside the root through a link`, 'link-outside-root');
    }
  }
}
