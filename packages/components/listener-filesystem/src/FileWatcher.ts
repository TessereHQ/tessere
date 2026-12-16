import type { Stats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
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
  /**
   * For a file there at start that was still being written, reported once it
   * settled: true when it changed after the start, so that it is a `changed`
   * for those who don't take the files there at start.
   */
  readonly changedSinceStart?: boolean;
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
  /**
   * Milliseconds after starting, and after a directory appears, to look at the
   * files once more, when using the system's notifications, for the changes
   * they missed while starting. 0 for never. `RESCAN` if not given.
   */
  readonly rescan?: number;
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
 * reported, each as `created` and `existing`, except those still being
 * written, whose size hasn't stayed the same for `settle` milliseconds: it
 * doesn't wait for those, which may never settle, and reports each, still as
 * `existing`, once it has settled, with `changedSinceStart` if it changed
 * meanwhile.
 */
export type FileWatcherFactory = (options: FileWatcherOptions, handlers: FileWatcherHandlers) => Promise<IFileWatcher>;

// How often a file whose size must settle is looked at, at most.
const SETTLE_POLL = 100;

/**
 * Milliseconds after starting, and after a directory appears, that the files
 * are looked at once more. On macOS, the system starts sending notifications
 * a moment after it is asked to, and starts again when a directory is added to
 * those watched, and a change in that moment is never sent.
 */
export const RESCAN = 1000;

// A regular file's size and modification time, to tell whether it changed.
function fingerprint(stats: Stats): string {
  return `${stats.size}:${stats.mtimeMs}`;
}

// Adds the regular files at or below `absolute` to `found`, and the
// directories to `directories`, by absolute path, without looking into links.
// What cannot be looked at is left out: chokidar reports the errors of
// watching it.
async function scan(absolute: string, found: Map<string, Stats>, directories: string[]): Promise<void> {
  let stats;
  try {
    stats = await lstat(absolute);
  } catch {
    return;
  }
  if (stats.isFile()) {
    found.set(absolute, stats);
    return;
  }
  if (!stats.isDirectory()) {
    return;
  }
  directories.push(absolute);
  let names;
  try {
    names = await readdir(absolute);
  } catch {
    return;
  }
  for (const name of names) {
    await scan(join(absolute, name), found, directories);
  }
}

/**
 * Watches files with chokidar, and reports changes to regular files only:
 * chokidar reports a link as what it points to, so each entry is looked at
 * itself, and links, directories and the like are left out. A deletion is
 * reported only for a file that was reported before, and a change only when
 * the file's size or modification time differs from those last reported.
 * Changes are reported one after another, in the order they were seen.
 * chokidar waits for files to settle only once it is ready, so the files there
 * at start are waited for here. Unless it polls, it looks at the files once
 * more `rescan` milliseconds after starting and after a directory appears, and
 * reports the changes it finds that chokidar did not.
 */
export const watchFiles: FileWatcherFactory = async ({ sandbox, paths, settle, poll, rescan = RESCAN }, handlers) => {
  const chokidar = watch(
    paths.map((path) => sandbox.absolute(path)),
    {
      persistent: true,
      ignoreInitial: false,
      followSymlinks: false,
      // chokidar would otherwise, unless it polls, hold a deletion back for
      // 100 ms and join it with the file's creation in that time into one
      // change, and leave out names that editors give their temporary files,
      // such as `name~`. A file replaced before chokidar looks at it is still
      // one change.
      atomic: false,
      awaitWriteFinish:
        settle > 0 ? { stabilityThreshold: settle, pollInterval: Math.min(SETTLE_POLL, settle) } : false,
      ...(poll > 0 ? { backend: 'polling' as const, pollingInterval: poll, pollingBinaryInterval: poll } : {}),
    },
  );

  // The size and modification time last reported for each regular file seen,
  // by path, so that only their deletions are reported, a file seen again is
  // changed, not created, and a file seen again as it was is left out.
  const known = new Map<string, string>();
  // The files there at start that are waited for until they settle, by path,
  // each with a token of its wait, so that a wait that the file's deletion
  // ended reports nothing more. Changes to them are left to the wait, which
  // reports what they are once settled, or their deletion.
  const unsettled = new Map<string, object>();
  let started = false;
  let closed = false;
  let chain = Promise.resolve();
  const enqueue = (step: () => Promise<void>): void => {
    chain = chain.then(() => (closed ? undefined : step())).catch(handlers.error);
  };

  // `atStart` is the fingerprint of a file there at start that was waited
  // for, to tell whether it changed meanwhile.
  const handle = async (
    event: 'add' | 'change' | 'unlink',
    absolute: string,
    existing: boolean,
    atStart?: string,
  ): Promise<void> => {
    const path = sandbox.relative(absolute);
    if (path === undefined || path === '.') {
      return;
    }
    if (event === 'unlink') {
      // A file there at start that hasn't settled is no longer waited for,
      // and is deleted, as it would be had it been reported.
      const waited = unsettled.delete(path);
      if (known.delete(path) || waited) {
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
    const seen = fingerprint(stats);
    const previous = known.get(path);
    if (previous === seen) {
      // chokidar can send a change for a write that was already seen here,
      // when it looked at the file before the write and this after it.
      return;
    }
    const kind: ChangeKind = previous === undefined ? 'created' : 'changed';
    known.set(path, seen);
    handlers.change({
      kind,
      path,
      size: stats.size,
      modified: stats.mtime.toISOString(),
      existing,
      ...(atStart !== undefined && atStart !== seen ? { changedSinceStart: true } : {}),
    });
  };

  // Resolves with whether the file is still there once its size and
  // modification time have stayed the same for `settle` milliseconds, as
  // chokidar waits for those it reports.
  const settled = async (absolute: string, stats: Stats): Promise<boolean> => {
    // When it last changed, as far as can be told: a modification time later
    // than now, which another clock may give, counts as now.
    let since = Math.min(stats.mtimeMs, Date.now());
    while (Date.now() - since < settle) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(SETTLE_POLL, settle)));
      if (closed) {
        return false;
      }
      let now;
      try {
        now = await lstat(absolute);
      } catch {
        return false;
      }
      if (fingerprint(now) !== fingerprint(stats)) {
        since = Math.min(now.mtimeMs, Date.now());
        stats = now;
      }
    }
    return true;
  };

  // Reports a file there at start, as `existing`: at once if it has settled,
  // and otherwise once it has, without holding up the changes after it, so
  // that starting doesn't wait for a file that is still being written, which
  // may never settle. A file that changed meanwhile is reported with
  // `changedSinceStart`, which stands for the changes left to the wait.
  const existingFile = async (absolute: string): Promise<void> => {
    const path = sandbox.relative(absolute);
    let stats;
    try {
      stats = await lstat(absolute);
    } catch {
      // Gone again before it could be looked at: there is nothing to report.
      return;
    }
    if (path === undefined || !stats.isFile() || Date.now() - Math.min(stats.mtimeMs, Date.now()) >= settle) {
      await handle('add', absolute, true);
      return;
    }
    const wait = {};
    const atStart = fingerprint(stats);
    unsettled.set(path, wait);
    settled(absolute, stats)
      .then((there) => {
        enqueue(async () => {
          if (unsettled.get(path) !== wait) {
            return;
          }
          if (there) {
            unsettled.delete(path);
            await handle('add', absolute, true, atStart);
          } else {
            // Gone, as chokidar may not have reported yet.
            await handle('unlink', absolute, !started);
          }
        });
      })
      .catch(handlers.error);
  };

  // The directories and files that chokidar has reported, by path, to tell
  // which ones it missed.
  const reported = new Set<string>();
  const unreported = (absolute: string): boolean => {
    const path = sandbox.relative(absolute);
    return path !== undefined && !reported.has(path);
  };

  // Looks at the files once more, and reports what changed without a
  // notification: deletions first, then each new or changed file once it has
  // settled. They go through `handle`, so what was reported meanwhile is not
  // reported again. A watched path with a directory that chokidar did not
  // report, or a watched file it did not, appeared without chokidar noticing,
  // and it may not be watching it, so it is told to watch it afresh.
  const look = async (): Promise<void> => {
    const found = new Map<string, Stats>();
    const missed: string[] = [];
    for (const path of paths) {
      const absolute = sandbox.absolute(path);
      const directories: string[] = [];
      await scan(absolute, found, directories);
      if (directories.some(unreported) || (found.has(absolute) && unreported(absolute))) {
        missed.push(absolute);
      }
    }
    if (missed.length > 0 && !closed) {
      chokidar.unwatch(missed);
      chokidar.add(missed);
      // Watching them afresh can restart the system's notifications.
      request();
    }
    const present = new Set([...found.keys()].map((absolute) => sandbox.relative(absolute)));
    enqueue(async () => {
      for (const path of [...known.keys()].filter((path) => !present.has(path))) {
        const absolute = sandbox.absolute(path);
        // Created again since: chokidar reports that.
        const there = await lstat(absolute).then(
          () => true,
          () => false,
        );
        if (!there) {
          await handle('unlink', absolute, false);
        }
      }
    });
    await Promise.all(
      [...found].map(async ([absolute, stats]) => {
        const path = sandbox.relative(absolute);
        // A file there at start that is still waited for is reported by
        // that wait.
        if (path === undefined || known.get(path) === fingerprint(stats) || unsettled.has(path)) {
          return;
        }
        if (await settled(absolute, stats)) {
          enqueue(() => handle('add', absolute, false));
        }
      }),
    );
  };

  // Looks at the files once more in `rescan` milliseconds or, when it is
  // already going to, once more `rescan` milliseconds after that, so that each
  // request is followed by a look at least that much later, and the looks are
  // that far apart.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let again = false;
  const request = (): void => {
    if (poll > 0 || rescan === 0 || closed) {
      return;
    }
    if (timer !== undefined) {
      again = true;
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      look().catch(handlers.error);
      if (again) {
        again = false;
        request();
      }
    }, rescan);
  };

  chokidar.on('all', (event, absolute) => {
    const path = sandbox.relative(absolute);
    if (path !== undefined && (event === 'add' || event === 'addDir')) {
      reported.add(path);
    } else if (path !== undefined && event === 'unlink') {
      reported.delete(path);
    } else if (path !== undefined && event === 'unlinkDir') {
      for (const entry of reported) {
        if (entry === path || entry.startsWith(`${path}/`)) {
          reported.delete(entry);
        }
      }
    }
    if (event === 'addDir' && started) {
      // Watching it can restart the system's notifications, as starting does.
      request();
      return;
    }
    if (event !== 'add' && event !== 'change' && event !== 'unlink') {
      return;
    }
    const existing = !started;
    if (event === 'add' && existing && settle > 0) {
      enqueue(() => existingFile(absolute));
      return;
    }
    enqueue(async () => {
      if (event !== 'unlink' && path !== undefined && unsettled.has(path)) {
        return;
      }
      await handle(event, absolute, existing);
    });
  });
  chokidar.on('error', handlers.error);

  await new Promise<void>((resolve) => {
    chokidar.once('ready', () => {
      started = true;
      resolve();
    });
  });
  await chain;
  request();

  return {
    close: () => {
      closed = true;
      clearTimeout(timer);
      return chokidar.close();
    },
  };
};
