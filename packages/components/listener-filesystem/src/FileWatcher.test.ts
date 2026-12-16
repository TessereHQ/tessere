import { appendFile, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Sandbox } from '@tessere/connector-filesystem';
import { watchFiles } from './FileWatcher';
import type { Change, IFileWatcher } from './FileWatcher';

// These tests watch real directories with chokidar, so that an upgrade of it
// that changes what the listener relies on fails here.
//
// On macOS, Node watches directories with FSEvents, which starts watching a
// directory a moment after it is asked to, on a thread of its own, and stops
// and starts again whenever a directory is added to or removed from what the
// process watches. A change in that moment goes unreported, so a test that
// relies on notifications first waits for the watcher to be `live` in the
// directory it changes. The file watcher looks at the files once more after
// starting, which finds such a change, but these tests are about the
// notifications, so they turn that off: otherwise it could find a probe that
// no notification reported. FileWatcher.events.test.ts tests it.

// Each step may wait up to five seconds, so a test may take longer than Jest's
// default five seconds, and a step that fails says which one it was.
jest.setTimeout(30_000);

// The name of the file that `live` writes, whose changes are kept apart.
const PROBE = '.probe';

let base: string;
let root: string;
let watcher: IFileWatcher | undefined;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tessere-watcher-')));
  root = join(base, 'root');
  await mkdir(join(root, 'inbox'), { recursive: true });
  await mkdir(join(base, 'outside'));
  await writeFile(join(base, 'outside', 'secret.txt'), 'secret');
});

afterEach(async () => {
  await watcher?.close();
  watcher = undefined;
  await rm(base, { recursive: true, force: true });
});

// Starts a watcher, and keeps the changes it reports, except those to probes.
async function watching(paths: string[], options: { settle?: number; poll?: number } = {}) {
  const settle = options.settle ?? 0;
  const changes: Change[] = [];
  const probes: Change[] = [];
  const errors: unknown[] = [];
  watcher = await watchFiles(
    { sandbox: Sandbox.open(root), paths, settle, poll: options.poll ?? 0, rescan: 0 },
    {
      change: (change) => (basename(change.path) === PROBE ? probes : changes).push(change),
      error: (error) => errors.push(error),
    },
  );

  // Resolves once the watcher reports a change in `dir`, a watched directory,
  // and so also in each directory watched before it. Writes a probe into it
  // until one is reported, and removes it again.
  async function live(dir: string): Promise<void> {
    const probe = `${dir}/${PROBE}`;
    const deadline = Date.now() + 5000;
    while (!probes.some(({ path }) => path === probe)) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for the watcher to report a change in ${dir}`);
      }
      await writeFile(join(root, probe), 'probe');
      await new Promise((resolve) => setTimeout(resolve, settle + 100));
    }
    await rm(join(root, probe));
  }

  return { changes, errors, live };
}

// Waits until `predicate` holds, for up to five seconds.
async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting until ${predicate.toString()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Writes a file outside the root and renames it into place, so that it
// appears whole: `writeFile` creates the file empty and then writes to it,
// which a watcher that doesn't wait for files to settle may see as a change.
async function place(path: string, content: string): Promise<void> {
  const staged = join(base, 'staged');
  await writeFile(staged, content);
  await rename(staged, join(root, path));
}

function summary(changes: readonly Change[]): string[] {
  return changes.map(({ kind, path, existing }) => `${kind} ${path}${existing ? ' (existing)' : ''}`);
}

describe('watchFiles', () => {
  it('reports the files that are there before it resolves, as existing', async () => {
    await writeFile(join(root, 'inbox', 'old.json'), 'old');
    await mkdir(join(root, 'inbox', 'sub'));
    await writeFile(join(root, 'inbox', 'sub', 'deep.csv'), 'deep');
    const { changes } = await watching(['inbox']);
    expect(summary(changes).sort()).toEqual([
      'created inbox/old.json (existing)',
      'created inbox/sub/deep.csv (existing)',
    ]);
    expect(changes.find(({ path }) => path === 'inbox/old.json')).toMatchObject({
      size: 3,
      modified: expect.stringMatching(/Z$/),
    });
  });

  it('reports a file created, changed and deleted', async () => {
    const { changes, live } = await watching(['inbox']);
    await live('inbox');
    await place('inbox/a.json', 'a');
    await until(() => changes.length === 1);
    await appendFile(join(root, 'inbox', 'a.json'), 'bc');
    await until(() => changes.length === 2);
    await rm(join(root, 'inbox', 'a.json'));
    await until(() => changes.length === 3);
    expect(summary(changes)).toEqual(['created inbox/a.json', 'changed inbox/a.json', 'deleted inbox/a.json']);
    expect(changes[1]?.size).toBe(3);
    expect(changes[2]).toEqual({ kind: 'deleted', path: 'inbox/a.json', existing: false });
  });

  it('reports a file renamed into place once, as a program that writes atomically does', async () => {
    const { changes, live } = await watching(['inbox']);
    await live('inbox');
    await writeFile(join(root, 'inbox', '.a.json.tmp'), 'whole');
    await rename(join(root, 'inbox', '.a.json.tmp'), join(root, 'inbox', 'a.json'));
    await until(() => changes.some(({ path }) => path === 'inbox/a.json'));
    expect(changes.filter(({ path }) => path === 'inbox/a.json')).toEqual([
      { kind: 'created', path: 'inbox/a.json', size: 5, modified: expect.stringMatching(/Z$/), existing: false },
    ]);
  });

  it('reports a file removed and written again within 100 ms as deleted, then created', async () => {
    const { changes, live } = await watching(['inbox']);
    await live('inbox');
    await place('inbox/a.json', 'a');
    await until(() => changes.length === 1);
    // Within the 100 ms in which chokidar, with `atomic`, would join the two
    // into one change.
    await rm(join(root, 'inbox', 'a.json'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await place('inbox/a.json', 'again');
    await until(() => changes.length === 3);
    expect(summary(changes)).toEqual(['created inbox/a.json', 'deleted inbox/a.json', 'created inbox/a.json']);
    expect(changes[2]?.size).toBe(5);
  });

  it('reports a file renamed over another as changed', async () => {
    const { changes, live } = await watching(['inbox']);
    await live('inbox');
    await place('inbox/a.json', 'a');
    await until(() => changes.length === 1);
    await place('inbox/a.json', 'again');
    await until(() => changes.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(summary(changes)).toEqual(['created inbox/a.json', 'changed inbox/a.json']);
  });

  it('reports the files that editors leave behind, as other files', async () => {
    const { changes, live } = await watching(['inbox']);
    await live('inbox');
    await place('inbox/a.json~', 'backup');
    await until(() => changes.length === 1);
    expect(summary(changes)).toEqual(['created inbox/a.json~']);
  });

  it('waits for a file being written to settle', async () => {
    const { changes, live } = await watching(['inbox'], { settle: 300 });
    await live('inbox');
    await writeFile(join(root, 'inbox', 'big.csv'), 'part one,');
    await new Promise((resolve) => setTimeout(resolve, 100));
    await appendFile(join(root, 'inbox', 'big.csv'), 'part two');
    await until(() => changes.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(changes).toEqual([
      { kind: 'created', path: 'inbox/big.csv', size: 17, modified: expect.stringMatching(/Z$/), existing: false },
    ]);
  });

  it('reports no link, and nothing below a linked directory', async () => {
    await symlink(join(base, 'outside', 'secret.txt'), join(root, 'inbox', 'existing-link.txt'));
    const { changes, live } = await watching(['inbox']);
    await live('inbox');
    await symlink(join(base, 'outside', 'secret.txt'), join(root, 'inbox', 'link.txt'));
    await symlink(join(base, 'outside'), join(root, 'inbox', 'out'));
    await writeFile(join(base, 'outside', 'more.txt'), 'more');
    await writeFile(join(root, 'inbox', 'marker.json'), 'm');
    await until(() => changes.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(join(root, 'inbox', 'link.txt'));
    await writeFile(join(root, 'inbox', 'after.json'), 'a');
    await until(() => changes.length > 1);
    expect(summary(changes)).toEqual(['created inbox/marker.json', 'created inbox/after.json']);
  });

  it('watches a directory that does not exist yet, and a single file', async () => {
    await mkdir(join(root, 'config'));
    const { changes, live } = await watching(['inbox', 'later', 'config/prices.yaml']);
    // Created before the notifications start, `later` would go unnoticed, and
    // so unwatched.
    await live('inbox');
    await mkdir(join(root, 'later'));
    // Watching `later` once it appears restarts the notifications, so being
    // live in it is being live in all.
    await live('later');
    await place('later/a.json', 'a');
    await place('config/prices.yaml', 'tea: 3');
    await writeFile(join(root, 'config', 'other.yaml'), 'no');
    await until(() => changes.length >= 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(summary(changes).sort()).toEqual(['created config/prices.yaml', 'created later/a.json']);
  });

  it('polls, for a filesystem that sends no notifications', async () => {
    const { changes } = await watching(['inbox'], { poll: 50 });
    await writeFile(join(root, 'inbox', 'polled.json'), 'p');
    await until(() => changes.length === 1);
    expect(summary(changes)).toEqual(['created inbox/polled.json']);
  });
});
