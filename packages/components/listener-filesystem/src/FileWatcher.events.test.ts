import { EventEmitter } from 'node:events';
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Sandbox } from '@tessere/connector-filesystem';
import type { Change, IFileWatcher } from './FileWatcher';

// These tests replace chokidar with a stand-in, to send events in an order
// that real notifications give only now and then. The files are real.

class FakeChokidar extends EventEmitter {
  close(): Promise<void> {
    return Promise.resolve();
  }
}

let chokidar: FakeChokidar;

jest.unstable_mockModule('chokidar', () => ({
  watch: () => {
    chokidar = new FakeChokidar();
    setImmediate(() => chokidar.emit('ready'));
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
});

afterEach(async () => {
  expect(errors).toEqual([]);
  await watcher?.close();
  watcher = undefined;
  await rm(root, { recursive: true, force: true });
});

// Starts a watcher, and returns a function that sends it a chokidar event
// and resolves with the changes reported so far.
async function watching() {
  const changes: Change[] = [];
  watcher = await watchFiles(
    { sandbox: Sandbox.open(root), paths: ['inbox'], settle: 0, poll: 0 },
    { change: (change) => changes.push(change), error: (error) => errors.push(error) },
  );
  return async (event: string, path: string) => {
    chokidar.emit('all', event, join(root, path));
    await new Promise((resolve) => setTimeout(resolve, 20));
    return changes.map(({ kind, path, size }) => `${kind} ${path}${size === undefined ? '' : ` ${size}`}`);
  };
}

describe('watchFiles', () => {
  it('reports no change for a file seen again as it was', async () => {
    const send = await watching();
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
    const send = await watching();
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
});
