import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@jest/globals';
import { FileWatcher, recordingReader } from './Watch';

const dirs: string[] = [];
const watchers: FileWatcher[] = [];

afterEach(async () => {
  for (const watcher of watchers.splice(0)) {
    watcher.close();
  }
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-watch-'));
  dirs.push(dir);
  return dir;
}

const TIMING = { interval: 20, debounce: 50 };

// A watcher, and the changes it gave, each a sorted list of files.
function watcher(): { watcher: FileWatcher; changes: string[][] } {
  const changes: string[][] = [];
  const created = new FileWatcher((files) => {
    changes.push([...files].sort());
  }, TIMING);
  watchers.push(created);
  return { watcher: created, changes };
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await pause(10);
  }
}

describe('recordingReader', () => {
  it('records every file it is asked for by its absolute path, those it cannot read too', async () => {
    const dir = await directory();
    await writeFile(join(dir, 'a.tess'), 'A');
    const reader = recordingReader((path) => readFile(path, 'utf8'));
    expect(await reader.read(join(dir, 'sub', '..', 'a.tess'))).toBe('A');
    await expect(reader.read(join(dir, 'missing.tess'))).rejects.toThrow();
    expect([...reader.files]).toEqual([join(dir, 'a.tess'), join(dir, 'missing.tess')]);
  });
});

describe('FileWatcher', () => {
  it('gives the files that changed together, once they stop changing', async () => {
    const dir = await directory();
    const [a, b] = [join(dir, 'a'), join(dir, 'b')];
    await writeFile(a, '1');
    await writeFile(b, '1');
    const { watcher: watching, changes } = watcher();
    watching.watch([a, b]);
    await pause(50);

    await writeFile(a, '22');
    await writeFile(b, '22');
    await until(() => changes.length > 0);
    await pause(100);
    expect(changes).toEqual([[a, b]]);
  });

  it('sees a file that is created, and one that is replaced', async () => {
    const dir = await directory();
    const file = join(dir, 'later');
    const { watcher: watching, changes } = watcher();
    watching.watch([file]);
    await pause(50);

    await writeFile(file, 'now');
    await until(() => changes.length === 1);

    await writeFile(join(dir, 'next'), 'replaced');
    await rename(join(dir, 'next'), file);
    await until(() => changes.length === 2);
  });

  it('watches only the files of its last list', async () => {
    const dir = await directory();
    const [old, kept] = [join(dir, 'old'), join(dir, 'kept')];
    await writeFile(old, '1');
    await writeFile(kept, '1');
    const { watcher: watching, changes } = watcher();
    watching.watch([old, kept]);
    watching.watch([kept]);
    expect(watching.files).toEqual([kept]);
    await pause(50);

    await writeFile(old, '22');
    await pause(200);
    expect(changes).toEqual([]);

    await writeFile(kept, '22');
    await until(() => changes.length === 1);
    expect(changes).toEqual([[kept]]);
  });

  it('gives nothing once it is closed', async () => {
    const dir = await directory();
    const file = join(dir, 'a');
    await writeFile(file, '1');
    const { watcher: watching, changes } = watcher();
    watching.watch([file]);
    await pause(50);
    await writeFile(file, '22');
    watching.close();
    await pause(200);
    expect(changes).toEqual([]);
    expect(watching.files).toEqual([]);
  });
});
