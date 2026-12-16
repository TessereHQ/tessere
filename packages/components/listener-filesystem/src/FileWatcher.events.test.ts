import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Sandbox } from '@tessere/connector-filesystem';
import type { Change, IFileWatcher } from './FileWatcher';

// These tests replace chokidar with a stand-in, to send events in an order
// that real notifications give only now and then, or none at all, as when the
// system misses them. The files are real.

class FakeChokidar extends EventEmitter {
  /** The paths it was told to watch afresh, by `unwatch` and then `add`. */
  readonly rewatched: string[] = [];
  private unwatched: string[] = [];

  unwatch(paths: string[]): this {
    this.unwatched = paths;
    return this;
  }

  add(paths: string[]): this {
    if (paths.join() === this.unwatched.join()) {
      this.rewatched.push(...paths.map((path) => relative(root, path)));
    }
    return this;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

let chokidar: FakeChokidar;
// The files, relative to the root, that the stand-in reports before it is
// ready, as chokidar reports those there at start.
let initial: string[];

jest.unstable_mockModule('chokidar', () => ({
  // Reports the watched directories that are there, as chokidar does, and
  // nothing below them but the `initial` files.
  watch: (paths: string[]) => {
    chokidar = new FakeChokidar();
    setImmediate(() => {
      for (const path of paths) {
        if (existsSync(path) && statSync(path).isDirectory()) {
          chokidar.emit('all', 'addDir', path);
        }
      }
      for (const path of initial) {
        chokidar.emit('all', 'add', join(root, path));
      }
      chokidar.emit('ready');
    });
    return chokidar;
  },
}));

const { watchFiles } = await import('./FileWatcher');

let root: string;
let watcher: IFileWatcher | undefined;
let errors: unknown[];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'tessere-watcher-events-')));
  await mkdir(join(root, 'inbox'));
  errors = [];
  initial = [];
});

afterEach(async () => {
  expect(errors).toEqual([]);
  await watcher?.close();
  watcher = undefined;
  await rm(root, { recursive: true, force: true });
});

// Starts a watcher, and returns a function that sends it a chokidar event
// and resolves with the changes reported so far.
async function watching(options: { paths?: string[]; settle?: number; poll?: number; rescan?: number } = {}) {
  const changes: Change[] = [];
  watcher = await watchFiles(
    { sandbox: Sandbox.open(root), paths: ['inbox'], settle: 0, poll: 0, ...options },
    { change: (change) => changes.push(change), error: (error) => errors.push(error) },
  );
  // Sends a chokidar event, which the watcher takes at once.
  const report = (event: string, path: string): void => {
    chokidar.emit('all', event, join(root, path));
  };
  const send = async (event: string, path: string) => {
    report(event, path);
    return after(20);
  };
  // The changes reported so far.
  const reported = () =>
    changes.map(({ kind, path, size }) => `${kind} ${path}${size === undefined ? '' : ` ${size}`}`);
  // Resolves with the changes reported so far, after `ms` milliseconds.
  const after = async (ms: number) => {
    await sleep(ms);
    return reported();
  };
  return { report, send, reported, after, changes };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Resolves once `condition` holds, or after `timeout` milliseconds if it
// never does. A test that waits for what a look does, rather than for as long
// as a look should take, holds on a machine that pauses, as a busy CI runner
// does, for garbage collection or slow disks.
async function until(condition: () => boolean, timeout = 2000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!condition() && Date.now() < deadline) {
    await sleep(10);
  }
}

// Gives a file a modification time in the future, which the file watcher
// takes as now: however long it takes to start, the file hasn't settled when
// it is first looked at, and settles `settle` milliseconds after that unless
// it changes.
async function unsettledAtStart(path: string): Promise<void> {
  const future = new Date(Date.now() + 60_000);
  await utimes(join(root, path), future, future);
}

describe('watchFiles', () => {
  it('reports no change for a file seen again as it was', async () => {
    const { send } = await watching();
    // chokidar saw the file empty, between its creation and the write, and
    // sends a change for the write, which the file watcher has already seen.
    await writeFile(join(root, 'inbox', 'a.json'), 'tea: 3');
    await send('add', 'inbox/a.json');
    expect(await send('change', 'inbox/a.json')).toEqual(['created inbox/a.json 6']);
    await appendFile(join(root, 'inbox', 'a.json'), '!');
    await send('change', 'inbox/a.json');
    expect(await send('change', 'inbox/a.json')).toEqual(['created inbox/a.json 6', 'changed inbox/a.json 7']);
  });

  it('reports a file created again after it was deleted, as it was before', async () => {
    const { send } = await watching();
    await writeFile(join(root, 'inbox', 'a.json'), 'a');
    await send('add', 'inbox/a.json');
    await rm(join(root, 'inbox', 'a.json'));
    await send('unlink', 'inbox/a.json');
    await writeFile(join(root, 'inbox', 'a.json'), 'a');
    expect(await send('add', 'inbox/a.json')).toEqual([
      'created inbox/a.json 1',
      'deleted inbox/a.json',
      'created inbox/a.json 1',
    ]);
  });

  describe('the files there at start', () => {
    it('reports one that has settled before it resolves', async () => {
      await writeFile(join(root, 'inbox', 'old.csv'), 'old');
      const past = new Date(Date.now() - 10_000);
      await utimes(join(root, 'inbox', 'old.csv'), past, past);
      initial = ['inbox/old.csv'];
      const { reported, changes } = await watching({ settle: 400 });
      expect(reported()).toEqual(['created inbox/old.csv 3']);
      expect(changes[0]?.existing).toBe(true);
    });

    it('reports one still being written once it has settled, without waiting for it to start', async () => {
      await writeFile(join(root, 'inbox', 'big.csv'), 'part one,');
      await unsettledAtStart('inbox/big.csv');
      initial = ['inbox/big.csv'];
      // The look after starting comes between the wait's looks at the file,
      // and would find it settled first if it didn't leave it to the wait.
      const { send, after, reported, changes } = await watching({ settle: 3000, rescan: 50 });
      expect(reported()).toEqual([]);
      await sleep(150);
      await appendFile(join(root, 'inbox', 'big.csv'), 'part two');
      // chokidar reports the write, which is left to the wait.
      expect(await send('change', 'inbox/big.csv')).toEqual([]);
      await until(() => changes.length > 0, 6000);
      expect(changes).toEqual([
        {
          kind: 'created',
          path: 'inbox/big.csv',
          size: 17,
          modified: expect.stringMatching(/Z$/),
          existing: true,
          changedSinceStart: true,
        },
      ]);
      // Neither the look after starting nor chokidar's change once the file
      // has settled reports it again.
      await send('change', 'inbox/big.csv');
      expect(await after(300)).toEqual(['created inbox/big.csv 17']);
    }, 10_000);

    it('reports one that settles without changing as it was at start', async () => {
      await writeFile(join(root, 'inbox', 'big.csv'), 'whole');
      await unsettledAtStart('inbox/big.csv');
      initial = ['inbox/big.csv'];
      const { reported, changes } = await watching({ settle: 1500 });
      expect(reported()).toEqual([]);
      await until(() => changes.length > 0, 4000);
      expect(changes).toEqual([
        { kind: 'created', path: 'inbox/big.csv', size: 5, modified: expect.stringMatching(/Z$/), existing: true },
      ]);
    });

    it('reports one deleted before it settles as deleted, and no longer waits for it', async () => {
      await writeFile(join(root, 'inbox', 'big.csv'), 'part one,');
      await unsettledAtStart('inbox/big.csv');
      initial = ['inbox/big.csv'];
      const { report, send, after, changes } = await watching({ settle: 1500 });
      await rm(join(root, 'inbox', 'big.csv'));
      report('unlink', 'inbox/big.csv');
      // Written again, it is a new file, which chokidar reports once it has
      // settled, and the wait for the old one doesn't hold back.
      await writeFile(join(root, 'inbox', 'big.csv'), 'whole');
      expect(await send('add', 'inbox/big.csv')).toEqual(['deleted inbox/big.csv', 'created inbox/big.csv 5']);
      expect(changes.map(({ existing }) => existing)).toEqual([false, false]);
      // Nor does the wait report it once it would have settled.
      expect(await after(1700)).toEqual(['deleted inbox/big.csv', 'created inbox/big.csv 5']);
    });

    it('reports one moved away before it settles as deleted, before chokidar does', async () => {
      await writeFile(join(root, 'inbox', 'big.csv'), 'part one,');
      await unsettledAtStart('inbox/big.csv');
      initial = ['inbox/big.csv'];
      const { send, reported } = await watching({ settle: 1500 });
      await rename(join(root, 'inbox', 'big.csv'), join(root, 'inbox', 'moved.csv'));
      // The wait finds it gone.
      await until(() => reported().length > 0);
      expect(reported()).toEqual(['deleted inbox/big.csv']);
      // chokidar's deletion is no change, and the file where it went is new.
      await send('unlink', 'inbox/big.csv');
      expect(await send('add', 'inbox/moved.csv')).toEqual(['deleted inbox/big.csv', 'created inbox/moved.csv 9']);
    });
  });

  describe('looking at the files once more after starting', () => {
    it('reports the changes chokidar did not', async () => {
      await writeFile(join(root, 'inbox', 'kept.json'), 'kept');
      await writeFile(join(root, 'inbox', 'changed.json'), 'a');
      await writeFile(join(root, 'inbox', 'deleted.json'), 'd');
      const { send, after, changes } = await watching({ rescan: 400 });
      await send('add', 'inbox/kept.json');
      await send('add', 'inbox/changed.json');
      await send('add', 'inbox/deleted.json');
      // Without a notification: as if made while the system's started.
      await appendFile(join(root, 'inbox', 'changed.json'), 'bc');
      await rm(join(root, 'inbox', 'deleted.json'));
      await mkdir(join(root, 'inbox', 'sub'));
      await writeFile(join(root, 'inbox', 'sub', 'created.json'), 'new');
      const found = (await after(700)).slice(3);
      // Deletions first, then the files in the order they were found.
      expect(found[0]).toBe('deleted inbox/deleted.json');
      expect(found.slice(1).sort()).toEqual(['changed inbox/changed.json 3', 'created inbox/sub/created.json 3']);
      expect(changes.every(({ existing }) => !existing)).toBe(true);
      // chokidar did not report `inbox/sub`, so it may not be watching it.
      expect([...new Set(chokidar.rewatched)]).toEqual(['inbox']);
    });

    it('reports nothing again that chokidar reported meanwhile', async () => {
      const { send, after } = await watching({ rescan: 50 });
      await writeFile(join(root, 'inbox', 'a.json'), 'a');
      await send('add', 'inbox/a.json');
      expect(await after(100)).toEqual(['created inbox/a.json 1']);
    });

    it('waits for a file it finds to settle', async () => {
      const { after } = await watching({ rescan: 20, settle: 400 });
      await writeFile(join(root, 'inbox', 'big.csv'), 'part one,');
      await sleep(150);
      await appendFile(join(root, 'inbox', 'big.csv'), 'part two');
      expect(await after(200)).toEqual([]);
      expect(await after(600)).toEqual(['created inbox/big.csv 17']);
    });

    it('reports no link', async () => {
      const { after } = await watching({ rescan: 20 });
      await writeFile(join(root, 'secret.txt'), 'secret');
      await symlink(join(root, 'secret.txt'), join(root, 'inbox', 'link.txt'));
      await symlink(root, join(root, 'inbox', 'out'));
      expect(await after(100)).toEqual([]);
    });

    it('watches afresh a watched path that appeared without chokidar noticing', async () => {
      const { report, reported, after } = await watching({ paths: ['later', 'inbox', 'prices.yaml'], rescan: 300 });
      await mkdir(join(root, 'later'));
      await writeFile(join(root, 'later', 'a.json'), 'a');
      await writeFile(join(root, 'prices.yaml'), 'tea: 3');
      // The look that starting asked for has them watched afresh, and asks for
      // another look.
      await until(() => chokidar.rewatched.length > 0);
      expect(chokidar.rewatched).toEqual(['later', 'prices.yaml']);
      // Watched afresh, chokidar reports them. It reports them all before that
      // look, so that it finds none unreported: sent one at a time, a look
      // could come between them.
      report('addDir', 'later');
      report('add', 'later/a.json');
      report('add', 'prices.yaml');
      await until(() => reported().length === 2);
      expect(reported().sort()).toEqual(['created later/a.json 1', 'created prices.yaml 6']);
      // They are not watched afresh again, by that look or by the one that the
      // directory asked for after it.
      await after(700);
      expect(chokidar.rewatched).toEqual(['later', 'prices.yaml']);
    });

    it('looks again after a directory appears', async () => {
      // A file that chokidar does not report: once the look that starting
      // asked for has reported it, that look is done, and the directory below
      // appears after it.
      await writeFile(join(root, 'inbox', 'first.json'), 'a');
      const { send, reported } = await watching({ rescan: 200 });
      await until(() => reported().length > 0);
      expect(reported()).toEqual(['created inbox/first.json 1']);
      await mkdir(join(root, 'inbox', 'sub'));
      await writeFile(join(root, 'inbox', 'sub', 'a.json'), 'a');
      // chokidar reports the directory, not the file in it, which only a look
      // finds: none is due until the directory asks for one.
      expect(await send('addDir', 'inbox/sub')).toEqual(['created inbox/first.json 1']);
      await until(() => reported().length > 1);
      expect(reported()).toEqual(['created inbox/first.json 1', 'created inbox/sub/a.json 1']);
    });

    it('looks again later for a directory that appears while it is going to look', async () => {
      const { send, after } = await watching({ rescan: 300 });
      await sleep(150);
      await send('addDir', 'inbox/sub');
      // After the look that starting asked for, before the one the directory did.
      await sleep(250);
      await writeFile(join(root, 'inbox', 'late.json'), 'late');
      expect(await after(500)).toEqual(['created inbox/late.json 4']);
    });

    it('does not, when polling or once closed', async () => {
      const polling = await watching({ rescan: 20, poll: 50 });
      await writeFile(join(root, 'inbox', 'a.json'), 'a');
      expect(await polling.after(100)).toEqual([]);
      await watcher?.close();
      const closed = await watching({ rescan: 20 });
      await watcher?.close();
      expect(await closed.after(100)).toEqual([]);
    });
  });
});
