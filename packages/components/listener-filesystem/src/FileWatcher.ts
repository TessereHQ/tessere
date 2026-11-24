import { lstat } from 'node:fs/promises';
import type { Sandbox } from '@tessere/connector-filesystem';
import { watch } from 'chokidar';
import type { ChangeKind } from './Watcher';

/** A change to a regular file under the root, as a file watcher reports it. */
export type Change = {
  readonly kind: ChangeKind;
  /** Relative to the root, with `/` between its parts. */
  readonly path: string;
  /** Bytes, when it was seen. Not given for `deleted`. */
  readonly size?: number;
  /** When it was last modified, ISO 8601 in UTC. Not given for `deleted`. */
  readonly modified?: string;
  /** Whether the file was there when the file watcher started. */
  readonly existing: boolean;
};

/** What a file watcher watches. */
export type FileWatcherOptions = {
  readonly sandbox: Sandbox;
  /** Directories and files to watch, relative to the root, with what is below them. */
  readonly paths: readonly string[];
  /** Milliseconds a file's size must stay the same before it is reported. 0 for at once. */
  readonly settle: number;
  /** Milliseconds between looks at the files. 0 to use the system's notifications. */
  readonly poll: number;
};

/** Where a file watcher reports to. */
export type FileWatcherHandlers = {
  readonly change: (change: Change) => void;
  readonly error: (error: unknown) => void;
};

/** A file watcher that has started. */
export interface IFileWatcher {
  /** Stops watching. */
  close(): Promise<void>;
}

/**
 * Starts watching, and resolves once the files that are there have been
 * reported, each as `created` and `existing`.
 */
export type FileWatcherFactory = (options: FileWatcherOptions, handlers: FileWatcherHandlers) => Promise<IFileWatcher>;

// How often a file whose size must settle is looked at, at most.
const SETTLE_POLL = 100;

/**
 * Watches files with chokidar, and reports changes to regular files only:
 * chokidar reports a link as what it points to, so each entry is looked at
 * itself, and links, directories and the like are left out. A deletion is
 * reported only for a file that was reported before, and a change only when
 * the file's size or modification time differs from those last reported.
 * Changes are reported one after another, in the order they were seen.
 */
export const watchFiles: FileWatcherFactory = async ({ sandbox, paths, settle, poll }, handlers) => {
  const chokidar = watch(
    paths.map((path) => sandbox.absolute(path)),
    {
      persistent: true,
      ignoreInitial: false,
      followSymlinks: false,
      awaitWriteFinish:
        settle > 0 ? { stabilityThreshold: settle, pollInterval: Math.min(SETTLE_POLL, settle) } : false,
      ...(poll > 0 ? { backend: 'polling' as const, pollingInterval: poll, pollingBinaryInterval: poll } : {}),
    },
  );

  // The size and modification time last reported for each regular file seen,
  // by path, so that only their deletions are reported, a file seen again is
  // changed, not created, and a file seen again as it was is left out.
  const known = new Map<string, string>();
  let started = false;
  let chain = Promise.resolve();

  const handle = async (event: 'add' | 'change' | 'unlink', absolute: string, existing: boolean): Promise<void> => {
    const path = sandbox.relative(absolute);
    if (path === undefined || path === '.') {
      return;
    }
    if (event === 'unlink') {
      if (known.delete(path)) {
        handlers.change({ kind: 'deleted', path, existing });
      }
      return;
    }
    let stats;
    try {
      stats = await lstat(absolute);
    } catch {
      // Gone again before it could be looked at: its deletion follows.
      return;
    }
    if (!stats.isFile()) {
      return;
    }
    const seen = `${stats.size}:${stats.mtimeMs}`;
    const previous = known.get(path);
    if (previous === seen) {
      // chokidar can send a change for a write that was already seen here,
      // when it looked at the file before the write and this after it.
      return;
    }
    const kind: ChangeKind = previous === undefined ? 'created' : 'changed';
    known.set(path, seen);
    handlers.change({ kind, path, size: stats.size, modified: stats.mtime.toISOString(), existing });
  };

  chokidar.on('all', (event, absolute) => {
    if (event !== 'add' && event !== 'change' && event !== 'unlink') {
      return;
    }
    const existing = !started;
    chain = chain.then(() => handle(event, absolute, existing)).catch(handlers.error);
  });
  chokidar.on('error', handlers.error);

  await new Promise<void>((resolve) => {
    chokidar.once('ready', () => {
      started = true;
      resolve();
    });
  });
  await chain;
  return { close: () => chokidar.close() };
};
