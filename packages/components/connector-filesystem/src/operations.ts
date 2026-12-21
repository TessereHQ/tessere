import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import type { Dirent } from 'node:fs';
import { chmod, copyFile, link, lstat, open, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, matchesGlob, posix } from 'node:path';
import { Problem } from './Errors';
import type {
  CopyResponse,
  DeleteResponse,
  EntryType,
  FileFormat,
  ListEntry,
  ListResponse,
  MkdirResponse,
  MoveResponse,
  ReadResponse,
  StatResponse,
  WriteMode,
  WriteResponse,
} from './Responses';
import type { EntryStats, Location, Sandbox } from './Sandbox';
import { shown } from './Sandbox';

/**
 * What an operation gives, and how many bytes it read or wrote, for its
 * event, and, for a read, the bytes it read, which its span captures in
 * Base64 as their size (OBS-016).
 */
export type Outcome<T> = { readonly response: T; readonly bytes?: number; readonly data?: Uint8Array };

// Flags that are not on every system, such as on Windows, are 0 there.
const optional = constants as { O_NOFOLLOW?: number; O_NONBLOCK?: number };
const O_NOFOLLOW = optional.O_NOFOLLOW ?? 0;
const O_NONBLOCK = optional.O_NONBLOCK ?? 0;

// The errors of the system after which a hard link can't commit a file, and
// a copy does instead.
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK']);

// JSON.stringify, as it is: it gives undefined for a function or undefined,
// which its type doesn't say.
const stringify = JSON.stringify as (value: unknown, replacer: null, space: number) => string | undefined;

// The most entries a listing may give.
export const MAX_LIST_LIMIT = 10_000;

// The code of an error of the system, such as ENOENT. Errors are told by
// their shape, since those of Node's own modules may come from another realm.
function codeOf(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : undefined;
}

function messageOf(error: unknown): string {
  const message = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined;
  return typeof message === 'string' ? message : String(error);
}

function typeOf(stats: EntryStats): 'file' | 'directory' | 'other' {
  return stats.isFile() ? 'file' : stats.isDirectory() ? 'directory' : 'other';
}

// A file the operation needs: it must exist and be a regular file.
function fileAt(location: Location, what = 'it'): Location & { exists: true } {
  if (!location.exists) {
    throw new Problem('FS_NOT_FOUND', `${what} does not exist`);
  }
  if (location.stats.isDirectory()) {
    throw new Problem('FS_NOT_A_FILE', `${what} is a directory`);
  }
  if (!location.stats.isFile()) {
    throw new Problem('FS_NOT_A_FILE', `${what} is not a regular file`);
  }
  return location;
}

/**
 * Runs `fn` with a signal that aborts after `timeout` milliseconds, and fails
 * with `FS_TIMEOUT` then, even if what `fn` started can't be stopped.
 */
export async function withTimeout<T>(timeout: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(timeout);
  let onAbort: () => void = () => undefined;
  const timedOut = new Promise<never>((_, reject) => {
    onAbort = () => {
      reject(new Problem('FS_TIMEOUT', `it took longer than ${timeout} milliseconds`));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([fn(signal), timedOut]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** The bytes of a file's content, written in a format. Without one, a string is text and anything else JSON. */
export function encode(content: unknown, format: FileFormat | undefined): Buffer {
  const chosen = format ?? (typeof content === 'string' ? 'text' : 'json');
  if (chosen === 'json') {
    let text: string | undefined;
    try {
      text = stringify(content, null, 2);
    } catch (error) {
      throw new Problem('FS_INVALID_CONTENT', `the content cannot be written as JSON: ${messageOf(error)}`);
    }
    if (text === undefined) {
      throw new Problem('FS_INVALID_CONTENT', 'the content cannot be written as JSON');
    }
    return Buffer.from(`${text}\n`, 'utf8');
  }
  if (typeof content !== 'string') {
    throw new Problem('FS_INVALID_REQUEST', `a ${chosen} write takes a string as its content`);
  }
  if (chosen === 'base64') {
    const compact = content.replace(/\s/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
      throw new Problem('FS_INVALID_CONTENT', 'the content is not Base64');
    }
    return Buffer.from(compact, 'base64');
  }
  return Buffer.from(content, 'utf8');
}

/** A file's content, read in a format. */
export function decode(bytes: Buffer, format: FileFormat): unknown {
  if (format === 'base64') {
    return bytes.toString('base64');
  }
  const text = bytes.toString('utf8');
  if (format === 'text') {
    return text;
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
  } catch (error) {
    throw new Problem('FS_INVALID_CONTENT', `it is not valid JSON: ${messageOf(error)}`);
  }
}

// A name for a temporary file beside `target`: hidden, so that patterns
// leave it out, and unique.
function temporaryBeside(target: string): string {
  const name = posix.basename(target.split('\\').join('/')).slice(0, 200);
  return join(dirname(target), `.${name}.${randomBytes(4).toString('hex')}.tmp`);
}

// Puts a complete temporary file in place of `target`: by renaming it, which
// replaces what is there, or, when nothing may be replaced, by linking it,
// which fails if something is there, or a copy that fails so, where links
// can't be made. The temporary file is gone after, either way.
async function commit(temporary: string, target: string, overwrite: boolean, what: string): Promise<void> {
  try {
    if (overwrite) {
      await rename(temporary, target);
      return;
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if (codeOf(error) === 'EEXIST') {
        throw new Problem('FS_EXISTS', `${what} exists`);
      }
      if (!NO_LINKS.has(codeOf(error) ?? '')) {
        throw error;
      }
      try {
        await copyFile(temporary, target, constants.COPYFILE_EXCL);
      } catch (copyError) {
        if (codeOf(copyError) === 'EEXIST') {
          throw new Problem('FS_EXISTS', `${what} exists`);
        }
        throw copyError;
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

// Where a file an operation writes goes: where it really is, if it exists,
// else in its directory, which is created if it may be. What exists must be
// a file.
async function target(
  sandbox: Sandbox,
  path: string,
  createDirectories: boolean,
  what = 'it',
): Promise<{ real: string; stats: EntryStats | undefined }> {
  const location = await sandbox.locate(path);
  if (location.exists) {
    if (location.stats.isDirectory()) {
      throw new Problem('FS_NOT_A_FILE', `${what} is a directory`);
    }
    if (!location.stats.isFile()) {
      throw new Problem('FS_NOT_A_FILE', `${what} is not a regular file`);
    }
    return { real: location.real, stats: location.stats };
  }
  const directories = location.missing.slice(0, -1);
  if (directories.length > 0 && !createDirectories) {
    const directory = posix.dirname(path);
    throw new Problem('FS_NOT_FOUND', `its directory ${shown(directory)} does not exist`);
  }
  const name = location.missing.at(-1);
  if (name === undefined) {
    throw new Problem('FS_INVALID_REQUEST', `${what} is the root itself`);
  }
  const directory = await sandbox.createDirectories(location.ancestor, directories, path);
  return { real: join(directory, name), stats: undefined };
}

/** Reads a file, up to `maxSize` bytes. */
export async function read(
  sandbox: Sandbox,
  path: string,
  format: FileFormat,
  maxSize: number,
  signal: AbortSignal,
): Promise<Outcome<ReadResponse>> {
  const location = fileAt(await sandbox.locate(path));
  const tooLarge = () => new Problem('FS_TOO_LARGE', `it is larger than ${maxSize} bytes`);
  if (location.stats.size > maxSize) {
    throw tooLarge();
  }
  // The path is resolved, so the file is opened without following a link:
  // one put in its place meanwhile is refused. Opening without blocking
  // keeps a pipe put there from hanging the read.
  const handle = await open(location.real, constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new Problem('FS_NOT_A_FILE', 'it is not a regular file');
    }
    if (stats.size > maxSize) {
      throw tooLarge();
    }
    const bytes = await handle.readFile({ signal });
    if (bytes.length > maxSize) {
      throw tooLarge();
    }
    return {
      response: { path, content: decode(bytes, format), size: bytes.length, modified: stats.mtime.toISOString() },
      bytes: bytes.length,
      data: bytes,
    };
  } finally {
    await handle.close();
  }
}

/** Writes a file: atomically for `overwrite` and `create`, at its end for `append`. */
export async function write(
  sandbox: Sandbox,
  path: string,
  data: Buffer,
  mode: WriteMode,
  createDirectories: boolean,
  signal: AbortSignal,
): Promise<Outcome<WriteResponse>> {
  const { real, stats } = await target(sandbox, path, createDirectories);
  if (stats !== undefined && mode === 'create') {
    throw new Problem('FS_EXISTS', 'it exists');
  }

  if (mode === 'append') {
    // Not atomic: the file grows where it is. It is opened without
    // following a link, so that one put in its place is refused.
    const handle = await open(
      real,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | O_NOFOLLOW | O_NONBLOCK,
      0o666,
    );
    try {
      if (!(await handle.stat()).isFile()) {
        throw new Problem('FS_NOT_A_FILE', 'it is not a regular file');
      }
      await handle.writeFile(data, { signal });
    } finally {
      await handle.close();
    }
  } else {
    // A whole file beside the target, then put in its place, so that a
    // reader sees the old file or the new one, never part of it. A file that
    // is replaced keeps its permissions.
    const temporary = temporaryBeside(real);
    try {
      await writeFile(temporary, data, { flag: 'wx', signal });
      if (stats !== undefined) {
        await chmod(temporary, stats.mode & 0o7777);
      }
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    await commit(temporary, real, mode === 'overwrite', 'it');
  }
  return { response: { path, size: (await lstat(real)).size, created: stats === undefined }, bytes: data.length };
}

/** Lists the entries of a directory whose paths below it match a pattern. */
export async function list(
  sandbox: Sandbox,
  path: string,
  pattern: string,
  type: EntryType,
  limit: number,
  signal: AbortSignal,
): Promise<Outcome<ListResponse>> {
  const location = await sandbox.locate(path);
  if (!location.exists) {
    throw new Problem('FS_NOT_FOUND', 'it does not exist');
  }
  if (!location.stats.isDirectory()) {
    throw new Problem('FS_NOT_A_DIRECTORY', 'it is not a directory');
  }

  // Only as deep as the pattern can reach, and into hidden directories only
  // when the pattern names a hidden part.
  const parts = pattern.split('/');
  const depth = parts.includes('**') ? Infinity : parts.length;
  const hidden = parts.some((part) => part.startsWith('.'));
  const entries: ListEntry[] = [];
  let truncated = false;

  // Walks one directory, its entries in order of name, and those below them
  // depth first, so that a listing is the same each time. Links are left
  // out, and not looked through.
  const walk = async (directory: string, below: string, level: number): Promise<boolean> => {
    signal.throwIfAborted();
    const names = (await readdir(directory, { withFileTypes: true })).sort((a: Dirent, b: Dirent) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of names) {
      if (entry.isSymbolicLink() || !(entry.isFile() || entry.isDirectory())) {
        continue;
      }
      const relative = below === '' ? entry.name : `${below}/${entry.name}`;
      const kind = entry.isDirectory() ? 'directory' : 'file';
      if (matchesGlob(relative, pattern) && (type === 'any' || type === kind)) {
        if (entries.length === limit) {
          truncated = true;
          return false;
        }
        const stats = await lstat(join(directory, entry.name));
        entries.push({
          path: path === '.' ? relative : `${path}/${relative}`,
          name: entry.name,
          type: kind,
          ...(kind === 'file' ? { size: stats.size } : {}),
          modified: stats.mtime.toISOString(),
        });
      }
      if (kind === 'directory' && level < depth && (hidden || !entry.name.startsWith('.'))) {
        if (!(await walk(join(directory, entry.name), relative, level + 1))) {
          return false;
        }
      }
    }
    return true;
  };
  await walk(location.real, '', 1);
  return { response: { path, entries, truncated } };
}

/** Whether a path exists, and what it is. */
export async function stat(sandbox: Sandbox, path: string): Promise<Outcome<StatResponse>> {
  const location = await sandbox.locate(path);
  if (!location.exists) {
    return { response: { path, exists: false } };
  }
  const { stats } = location;
  const type = typeOf(stats);
  return {
    response: {
      path,
      exists: true,
      type,
      ...(type === 'file' ? { size: stats.size } : {}),
      modified: stats.mtime.toISOString(),
    },
  };
}

/** Moves a file, replacing what is at `to` only with `overwrite`. */
export async function move(
  sandbox: Sandbox,
  from: string,
  to: string,
  overwrite: boolean,
  signal: AbortSignal,
): Promise<Outcome<MoveResponse>> {
  const source = fileAt(await sandbox.locate(from));
  const destination = await target(sandbox, to, true, shown(to));
  if (destination.real === source.real) {
    return { response: { from, to } };
  }
  if (destination.stats !== undefined && !overwrite) {
    throw new Problem('FS_EXISTS', `${shown(to)} exists`);
  }
  try {
    if (overwrite) {
      await rename(source.real, destination.real);
    } else {
      // A link fails if something is there, which a check before a rename
      // couldn't promise.
      try {
        await link(source.real, destination.real);
      } catch (error) {
        if (codeOf(error) === 'EEXIST') {
          throw new Problem('FS_EXISTS', `${shown(to)} exists`);
        }
        throw error;
      }
      await unlink(source.real);
    }
  } catch (error) {
    if (!NO_LINKS.has(codeOf(error) ?? '')) {
      throw error;
    }
    // Across devices, or where links can't be made: a copy, then the
    // source is deleted.
    signal.throwIfAborted();
    const temporary = temporaryBeside(destination.real);
    try {
      await copyFile(source.real, temporary, constants.COPYFILE_EXCL);
    } catch (copyError) {
      await rm(temporary, { force: true });
      throw copyError;
    }
    await commit(temporary, destination.real, overwrite, shown(to));
    await unlink(source.real);
  }
  return { response: { from, to } };
}

/** Copies a file, replacing what is at `to` only with `overwrite`. */
export async function copy(
  sandbox: Sandbox,
  from: string,
  to: string,
  overwrite: boolean,
): Promise<Outcome<CopyResponse>> {
  const source = fileAt(await sandbox.locate(from));
  const destination = await target(sandbox, to, true, shown(to));
  if (destination.real === source.real) {
    throw new Problem('FS_EXISTS', `${shown(to)} is the file itself`);
  }
  if (destination.stats !== undefined && !overwrite) {
    throw new Problem('FS_EXISTS', `${shown(to)} exists`);
  }
  const temporary = temporaryBeside(destination.real);
  try {
    await copyFile(source.real, temporary, constants.COPYFILE_EXCL);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await commit(temporary, destination.real, overwrite, shown(to));
  const size = (await lstat(destination.real)).size;
  return { response: { from, to, size }, bytes: size };
}

/**
 * Deletes a file, a link, or a directory: an empty one, or any with
 * `recursive`. A link is deleted itself, not what it points to.
 */
export async function remove(sandbox: Sandbox, path: string, recursive: boolean): Promise<Outcome<DeleteResponse>> {
  if (path === '.') {
    throw new Problem('FS_INVALID_REQUEST', 'it is the root, which cannot be deleted');
  }
  // The entry itself is what is deleted, so only its directory is resolved.
  const parent = await sandbox.locate(posix.dirname(path));
  const absent = { response: { path, deleted: false } };
  if (!parent.exists || !parent.stats.isDirectory()) {
    return absent;
  }
  const entry = join(parent.real, posix.basename(path));
  let stats: EntryStats;
  try {
    stats = await lstat(entry);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') {
      return absent;
    }
    throw error;
  }
  if (!stats.isDirectory()) {
    await unlink(entry);
  } else if (recursive) {
    // Removes the links inside, not what they point to.
    await rm(entry, { recursive: true });
  } else {
    try {
      await rmdir(entry);
    } catch (error) {
      if (codeOf(error) === 'ENOTEMPTY' || codeOf(error) === 'EEXIST') {
        throw new Problem('FS_NOT_EMPTY', 'it is a directory with entries in it, and recursive is not set');
      }
      throw error;
    }
  }
  return { response: { path, deleted: true } };
}

/** Creates a directory, and those it is in. */
export async function mkdir(sandbox: Sandbox, path: string): Promise<Outcome<MkdirResponse>> {
  const location = await sandbox.locate(path);
  if (location.exists) {
    if (!location.stats.isDirectory()) {
      throw new Problem('FS_EXISTS', 'it exists, and is not a directory');
    }
    return { response: { path, created: false } };
  }
  await sandbox.createDirectories(location.ancestor, location.missing, path);
  return { response: { path, created: true } };
}
