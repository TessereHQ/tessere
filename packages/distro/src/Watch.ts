import { unwatchFile, watchFile } from 'node:fs';
import type { Stats } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { RuntimeOptions } from '@tessere/runtime';

// What `tessere run --watch` restarts the service on (CLI-009): the files its
// script reads, and only those.

type SourceReader = NonNullable<RuntimeOptions['read']>;

/** How often a watched file is looked at, in milliseconds. */
export const WATCH_INTERVAL = 250;

/** How long after the last change the changes are given, in milliseconds, so that a save that writes several files restarts once. */
export const WATCH_DEBOUNCE = 200;

/**
 * A reader of the files of a script that records the absolute path of each
 * file it is asked for, read or not: the main file, its imports, and the
 * files of `%file(...)%`, `%json(...)%` and `%yaml(...)%`. A file that can't
 * be read yet, such as an import that is still to be written, is recorded
 * too, so that writing it is a change.
 */
export function recordingReader(read: SourceReader = (path) => readFile(path, 'utf8')): {
  read: SourceReader;
  files: ReadonlySet<string>;
} {
  const files = new Set<string>();
  return {
    read: (path) => {
      files.add(resolve(path));
      return read(path);
    },
    files,
  };
}

// Whether a file changed between two looks at it: written, replaced, as an
// editor that saves to a new file and renames it does, created or removed.
function changed(current: Stats, previous: Stats): boolean {
  return current.mtimeMs !== previous.mtimeMs || current.size !== previous.size || current.ino !== previous.ino;
}

/**
 * Watches a set of files, and gives the ones that changed once none has
 * changed for a while. Files are polled rather than watched through the
 * operating system's events, so that a file an editor replaces when it
 * saves, one that doesn't exist yet, and one on a mounted volume are seen
 * all the same.
 */
export class FileWatcher {
  private readonly watched = new Map<string, (current: Stats, previous: Stats) => void>();
  private readonly pending = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly onChange: (files: string[]) => void,
    private readonly timing: { interval: number; debounce: number } = {
      interval: WATCH_INTERVAL,
      debounce: WATCH_DEBOUNCE,
    },
  ) {}

  /** The files watched, by their absolute paths. */
  get files(): string[] {
    return [...this.watched.keys()];
  }

  /** Watches these files, and no others. */
  watch(files: Iterable<string>): void {
    const next = new Set([...files].map((file) => resolve(file)));
    for (const [file, listener] of this.watched) {
      if (!next.has(file)) {
        unwatchFile(file, listener);
        this.watched.delete(file);
      }
    }
    for (const file of next) {
      if (this.watched.has(file)) {
        continue;
      }
      const listener = (current: Stats, previous: Stats): void => {
        if (changed(current, previous)) {
          this.changed(file);
        }
      };
      watchFile(file, { interval: this.timing.interval, persistent: false }, listener);
      this.watched.set(file, listener);
    }
  }

  /** Stops watching, and drops the changes not given yet. */
  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    for (const [file, listener] of this.watched) {
      unwatchFile(file, listener);
    }
    this.watched.clear();
  }

  private changed(file: string): void {
    this.pending.add(file);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const files = [...this.pending];
      this.pending.clear();
      this.onChange(files);
    }, this.timing.debounce);
  }
}
