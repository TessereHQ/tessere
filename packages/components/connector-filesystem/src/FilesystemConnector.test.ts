import { execFileSync } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import { FilesystemConnectorConfigError, FilesystemConnectorError } from './Errors';
import { FilesystemConnector } from './FilesystemConnector';
import type { FilesystemConnectorConfig, FilesystemConnectorRequest } from './FilesystemConnector';
import { decode, encode, withTimeout } from './operations';
import type { ListResponse } from './Responses';

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }

  last(): { name: string; data: Record<string, unknown> } | undefined {
    return this.emitted.at(-1);
  }
}

let base: string;
let root: string;
let outside: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tessere-files-')));
  root = join(base, 'root');
  outside = join(base, 'outside');
  await mkdir(join(root, 'inbox'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(root, 'inbox', 'order.json'), '{ "id": 7, "total": 12.5 }');
  await writeFile(join(root, 'notes.txt'), 'hello');
  await writeFile(join(outside, 'secret.txt'), 'secret');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function connectorOf(config: Partial<FilesystemConnectorConfig> = {}) {
  const events = new Events();
  const connector = new FilesystemConnector('files', 'Files', { root, ...config }, events);
  return { connector, events };
}

// What a request fails with: the error, which must be the connector's.
async function failure(connector: FilesystemConnector, request: unknown): Promise<FilesystemConnectorError> {
  try {
    await connector.do(request as FilesystemConnectorRequest);
  } catch (error) {
    if (error instanceof FilesystemConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('The request did not fail');
}

// Whether a directory holds a temporary file a write left behind.
async function leftovers(directory: string): Promise<string[]> {
  return (await readdir(directory)).filter((name) => name.endsWith('.tmp'));
}

function makeFifo(path: string): boolean {
  try {
    execFileSync('mkfifo', [path]);
    return true;
  } catch {
    return false;
  }
}

describe('FilesystemConnector config', () => {
  it('describes itself', () => {
    const { connector } = connectorOf();
    expect([connector.getId(), connector.getDescription(), connector.getType()]).toEqual([
      'files',
      'Files',
      'FilesystemConnector',
    ]);
    expect(connector.getConfig()).toEqual({ root });
  });

  it('refuses a root that does not exist, naming it, unless it is to be created', async () => {
    const missing = join(base, 'missing');
    expect(() => connectorOf({ root: missing })).toThrow(FilesystemConnectorConfigError);
    expect(() => connectorOf({ root: missing })).toThrow(`FilesystemConnector: The root '${missing}' does not exist`);
    connectorOf({ root: missing, createRoot: true });
    expect((await stat(missing)).isDirectory()).toBe(true);
  });

  it('refuses numbers that are not whole and in range', () => {
    expect(() => connectorOf({ maxReadSize: 0 })).toThrow(
      'FilesystemConnector maxReadSize must be a whole number of 1 or more',
    );
    expect(() => connectorOf({ timeout: 1.5 })).toThrow(
      'FilesystemConnector timeout must be a whole number of 0 or more',
    );
    expect(() => connectorOf({ timeout: '5' as unknown as number })).toThrow(FilesystemConnectorConfigError);
  });
});

describe('read', () => {
  it('reads text, JSON and Base64', async () => {
    const { connector, events } = connectorOf();
    const text = await connector.do({ operation: 'read', path: 'notes.txt' });
    expect(text).toEqual({ path: 'notes.txt', content: 'hello', size: 5, modified: expect.stringMatching(/Z$/) });
    expect(await connector.do({ operation: 'read', path: './inbox//order.json', format: 'json' })).toMatchObject({
      path: 'inbox/order.json',
      content: { id: 7, total: 12.5 },
    });
    expect(await connector.do({ operation: 'read', path: 'notes.txt', format: 'base64' })).toMatchObject({
      content: Buffer.from('hello').toString('base64'),
    });
    expect(events.last()).toEqual({
      name: 'call.completed',
      data: { operation: 'read', path: 'notes.txt', bytes: 5, duration: expect.any(Number) },
    });
  });

  it('reads JSON that starts with a byte order mark', async () => {
    await writeFile(join(root, 'bom.json'), '﻿[1, 2]');
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'read', path: 'bom.json', format: 'json' })).toMatchObject({
      content: [1, 2],
    });
  });

  it('fails for a file that is missing, a directory, too large, or not JSON', async () => {
    await writeFile(join(root, 'broken.json'), '{');
    const { connector, events } = connectorOf({ maxReadSize: 10 });
    const missing = await failure(connector, { operation: 'read', path: 'inbox/none.json' });
    expect([missing.code, missing.message]).toEqual([
      'FS_NOT_FOUND',
      "The read of 'inbox/none.json' failed: it does not exist",
    ]);
    expect(events.last()).toEqual({
      name: 'call.failed',
      data: {
        operation: 'read',
        path: 'inbox/none.json',
        code: 'FS_NOT_FOUND',
        error: "The read of 'inbox/none.json' failed: it does not exist",
        duration: expect.any(Number),
      },
    });
    expect((await failure(connector, { operation: 'read', path: 'inbox' })).code).toBe('FS_NOT_A_FILE');
    expect((await failure(connector, { operation: 'read', path: 'inbox/order.json' })).message).toBe(
      "The read of 'inbox/order.json' failed: it is larger than 10 bytes",
    );
    expect((await failure(connector, { operation: 'read', path: 'broken.json', format: 'json' })).code).toBe(
      'FS_INVALID_CONTENT',
    );
  });

  it('refuses a pipe, which would never be read to its end', async () => {
    if (!makeFifo(join(root, 'pipe'))) {
      return;
    }
    const { connector } = connectorOf();
    expect((await failure(connector, { operation: 'read', path: 'pipe' })).message).toBe(
      "The read of 'pipe' failed: it is not a regular file",
    );
    expect(await connector.do({ operation: 'stat', path: 'pipe' })).toMatchObject({ exists: true, type: 'other' });
  });

  it('reports what the system refuses by its code, without the path on the host', async () => {
    if (process.getuid?.() === 0) {
      return;
    }
    await chmod(join(root, 'notes.txt'), 0o000);
    const { connector } = connectorOf();
    const error = await failure(connector, { operation: 'read', path: 'notes.txt' });
    expect([error.code, error.message]).toEqual([
      'FS_IO',
      "The read of 'notes.txt' failed: the system failed with EACCES",
    ]);
    expect(error.message).not.toContain(base);
  });
});

describe('write', () => {
  it('writes a new file, creating its directories, and leaves no temporary file', async () => {
    const { connector, events } = connectorOf();
    expect(await connector.do({ operation: 'write', path: 'outbox/2026/receipt.txt', content: 'paid' })).toEqual({
      path: 'outbox/2026/receipt.txt',
      size: 4,
      created: true,
    });
    expect(await readFile(join(root, 'outbox', '2026', 'receipt.txt'), 'utf8')).toBe('paid');
    expect(await leftovers(join(root, 'outbox', '2026'))).toEqual([]);
    expect(events.last()?.data).toMatchObject({ operation: 'write', path: 'outbox/2026/receipt.txt', bytes: 4 });
  });

  it('fails for a missing directory when it is not to be created', async () => {
    const { connector } = connectorOf();
    const error = await failure(connector, {
      operation: 'write',
      path: 'outbox/a.txt',
      content: 'x',
      createDirectories: false,
    });
    expect([error.code, error.message]).toEqual([
      'FS_NOT_FOUND',
      "The write of 'outbox/a.txt' failed: its directory 'outbox' does not exist",
    ]);
  });

  it('writes anything but a string as JSON, and a string as text, unless told', async () => {
    const { connector } = connectorOf();
    await connector.do({ operation: 'write', path: 'a.json', content: { id: 1, items: ['tea'] } });
    expect(await readFile(join(root, 'a.json'), 'utf8')).toBe('{\n  "id": 1,\n  "items": [\n    "tea"\n  ]\n}\n');
    await connector.do({ operation: 'write', path: 'b.json', content: 'quoted', format: 'json' });
    expect(await readFile(join(root, 'b.json'), 'utf8')).toBe('"quoted"\n');
    await connector.do({
      operation: 'write',
      path: 'c.bin',
      content: Buffer.from([0, 1, 255]).toString('base64'),
      format: 'base64',
    });
    expect([...(await readFile(join(root, 'c.bin')))]).toEqual([0, 1, 255]);
  });

  it('refuses content that does not fit its format', async () => {
    const { connector } = connectorOf();
    expect(
      (await failure(connector, { operation: 'write', path: 'a.txt', content: { id: 1 }, format: 'text' })).message,
    ).toBe('The write request is not valid: a text write takes a string as its content');
    expect(
      (await failure(connector, { operation: 'write', path: 'a.bin', content: 'not base64!', format: 'base64' })).code,
    ).toBe('FS_INVALID_CONTENT');
    expect((await failure(connector, { operation: 'write', path: 'a.txt' })).message).toBe(
      'The write request is not valid: a write needs content',
    );
  });

  it('replaces a file atomically, keeping its permissions', async () => {
    await chmod(join(root, 'notes.txt'), 0o640);
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'write', path: 'notes.txt', content: 'new' })).toEqual({
      path: 'notes.txt',
      size: 3,
      created: false,
    });
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('new');
    expect((await stat(join(root, 'notes.txt'))).mode & 0o777).toBe(0o640);
    expect(await leftovers(root)).toEqual([]);
  });

  it('creates a file only if it does not exist', async () => {
    const { connector } = connectorOf();
    expect(
      (await failure(connector, { operation: 'write', path: 'notes.txt', content: 'x', mode: 'create' })).code,
    ).toBe('FS_EXISTS');
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('hello');
    expect(await connector.do({ operation: 'write', path: 'fresh.txt', content: 'x', mode: 'create' })).toMatchObject({
      created: true,
    });
    expect(await leftovers(root)).toEqual([]);
  });

  it('appends to a file, or creates it', async () => {
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'write', path: 'notes.txt', content: ', world', mode: 'append' })).toEqual({
      path: 'notes.txt',
      size: 12,
      created: false,
    });
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('hello, world');
    await connector.do({ operation: 'write', path: 'log/lines.txt', content: 'one\n', mode: 'append' });
    expect(await readFile(join(root, 'log', 'lines.txt'), 'utf8')).toBe('one\n');
  });

  it('writes through a link inside the root, keeping the link', async () => {
    await symlink(join(root, 'notes.txt'), join(root, 'alias.txt'));
    const { connector } = connectorOf();
    await connector.do({ operation: 'write', path: 'alias.txt', content: 'through' });
    expect((await lstat(join(root, 'alias.txt'))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('through');
  });

  it('replaces a link that points nowhere with a file, rather than writing where it points', async () => {
    await symlink(join(outside, 'planted.txt'), join(root, 'dangling.txt'));
    const { connector } = connectorOf();
    await connector.do({ operation: 'write', path: 'dangling.txt', content: 'mine' });
    expect((await lstat(join(root, 'dangling.txt'))).isFile()).toBe(true);
    await expect(stat(join(outside, 'planted.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to append through a link that points nowhere', async () => {
    await symlink(join(outside, 'planted.txt'), join(root, 'dangling.txt'));
    const { connector, events } = connectorOf();
    const error = await failure(connector, { operation: 'write', path: 'dangling.txt', content: 'x', mode: 'append' });
    expect(error.code).toBe('FS_OUTSIDE_ROOT');
    expect(events.last()).toEqual({
      name: 'call.refused',
      data: { operation: 'write', path: 'dangling.txt', reason: 'link-outside-root' },
    });
    await expect(stat(join(outside, 'planted.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('fails for a directory, or a file where a directory is needed', async () => {
    const { connector } = connectorOf();
    expect((await failure(connector, { operation: 'write', path: 'inbox', content: 'x' })).code).toBe('FS_NOT_A_FILE');
    expect((await failure(connector, { operation: 'write', path: 'notes.txt/a.txt', content: 'x' })).code).toBe(
      'FS_NOT_A_DIRECTORY',
    );
  });
});

describe('list', () => {
  beforeEach(async () => {
    await mkdir(join(root, 'inbox', 'sub'));
    await mkdir(join(root, 'inbox', '.hidden'));
    await writeFile(join(root, 'inbox', 'b.csv'), 'b');
    await writeFile(join(root, 'inbox', '.draft.json'), '{}');
    await writeFile(join(root, 'inbox', 'sub', 'c.json'), '{}');
    await writeFile(join(root, 'inbox', '.hidden', 'd.json'), '{}');
    await symlink(join(outside, 'secret.txt'), join(root, 'inbox', 'link.json'));
    await symlink(outside, join(root, 'inbox', 'out'));
  });

  it('lists a directory, in order, without hidden entries or links', async () => {
    const { connector } = connectorOf();
    const listing = await connector.do({ operation: 'list', path: 'inbox' });
    expect(listing).toEqual({
      path: 'inbox',
      entries: [
        { path: 'inbox/b.csv', name: 'b.csv', type: 'file', size: 1, modified: expect.any(String) },
        { path: 'inbox/order.json', name: 'order.json', type: 'file', size: 26, modified: expect.any(String) },
        { path: 'inbox/sub', name: 'sub', type: 'directory', modified: expect.any(String) },
      ],
      truncated: false,
    });
  });

  it('matches a pattern, through sub-directories with **, and filters by type', async () => {
    const { connector } = connectorOf();
    const paths = async (request: Record<string, unknown>) =>
      ((await connector.do({ operation: 'list', ...request })) as ListResponse).entries.map(({ path }) => path);
    expect(await paths({ path: 'inbox', pattern: '*.json' })).toEqual(['inbox/order.json']);
    expect(await paths({ path: 'inbox', pattern: '**/*.json' })).toEqual(['inbox/order.json', 'inbox/sub/c.json']);
    // Hidden names match only a pattern that names the dot, and ** goes into
    // no hidden directory.
    expect(await paths({ path: 'inbox', pattern: '**/.*.json' })).toEqual(['inbox/.draft.json']);
    expect(await paths({ path: 'inbox', pattern: '.hidden/*.json' })).toEqual(['inbox/.hidden/d.json']);
    expect(await paths({ pattern: '*', type: 'file' })).toEqual(['notes.txt']);
    expect(await paths({ pattern: '*', type: 'directory' })).toEqual(['inbox']);
    expect(await paths({ pattern: '*/*', type: 'file' })).toEqual(['inbox/b.csv', 'inbox/order.json']);
  });

  it('stops at its limit, and says so', async () => {
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'list', path: 'inbox', limit: 2 })).toMatchObject({
      entries: [{ name: 'b.csv' }, { name: 'order.json' }],
      truncated: true,
    });
    expect(await connector.do({ operation: 'list', path: 'inbox', pattern: '**', limit: 3 })).toMatchObject({
      entries: [{ name: 'b.csv' }, { name: 'order.json' }, { name: 'sub' }],
      truncated: true,
    });
  });

  it('fails for a directory that is missing or a file, and for a limit or a pattern that is not one', async () => {
    const { connector } = connectorOf();
    expect((await failure(connector, { operation: 'list', path: 'none' })).code).toBe('FS_NOT_FOUND');
    expect((await failure(connector, { operation: 'list', path: 'notes.txt' })).code).toBe('FS_NOT_A_DIRECTORY');
    expect((await failure(connector, { operation: 'list', limit: 0 })).message).toBe(
      "The list request is not valid: 'limit' must be a whole number from 1 to 10000",
    );
    expect((await failure(connector, { operation: 'list', pattern: 7 })).code).toBe('FS_INVALID_REQUEST');
    expect((await failure(connector, { operation: 'list', pattern: '' })).code).toBe('FS_INVALID_REQUEST');
    expect((await failure(connector, { operation: 'list', pattern: '../*' })).code).toBe('FS_OUTSIDE_ROOT');
  });

  it('refuses to list through a link that leads out', async () => {
    const { connector } = connectorOf();
    expect((await failure(connector, { operation: 'list', path: 'inbox/out' })).code).toBe('FS_OUTSIDE_ROOT');
  });
});

describe('stat', () => {
  it('says what a path is, and answers for one that does not exist', async () => {
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'stat', path: 'notes.txt' })).toEqual({
      path: 'notes.txt',
      exists: true,
      type: 'file',
      size: 5,
      modified: expect.any(String),
    });
    expect(await connector.do({ operation: 'stat', path: 'inbox' })).toEqual({
      path: 'inbox',
      exists: true,
      type: 'directory',
      modified: expect.any(String),
    });
    expect(await connector.do({ operation: 'stat', path: 'inbox/none.json' })).toEqual({
      path: 'inbox/none.json',
      exists: false,
    });
    expect(await connector.do({ operation: 'stat', path: '' })).toMatchObject({ path: '.', type: 'directory' });
  });
});

describe('move', () => {
  it('moves a file, creating the directories it needs', async () => {
    const { connector, events } = connectorOf();
    expect(await connector.do({ operation: 'move', from: 'inbox/order.json', to: 'done/2026/order.json' })).toEqual({
      from: 'inbox/order.json',
      to: 'done/2026/order.json',
    });
    expect(await readFile(join(root, 'done', '2026', 'order.json'), 'utf8')).toContain('"id": 7');
    await expect(stat(join(root, 'inbox', 'order.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(events.last()?.data).toMatchObject({
      operation: 'move',
      path: 'inbox/order.json',
      to: 'done/2026/order.json',
    });
  });

  it('replaces a file only with overwrite', async () => {
    const { connector } = connectorOf();
    const error = await failure(connector, { operation: 'move', from: 'notes.txt', to: 'inbox/order.json' });
    expect([error.code, error.message]).toEqual([
      'FS_EXISTS',
      "The move of 'notes.txt' failed: 'inbox/order.json' exists",
    ]);
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('hello');
    await connector.do({ operation: 'move', from: 'notes.txt', to: 'inbox/order.json', overwrite: true });
    expect(await readFile(join(root, 'inbox', 'order.json'), 'utf8')).toBe('hello');
  });

  it('leaves a file moved onto itself as it is', async () => {
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'move', from: 'notes.txt', to: './notes.txt' })).toEqual({
      from: 'notes.txt',
      to: 'notes.txt',
    });
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('hello');
  });

  it('fails for a source that is missing or a directory, a target that is a directory, and the root', async () => {
    const { connector } = connectorOf();
    expect((await failure(connector, { operation: 'move', from: 'none.txt', to: 'x.txt' })).code).toBe('FS_NOT_FOUND');
    expect((await failure(connector, { operation: 'move', from: 'inbox', to: 'x' })).code).toBe('FS_NOT_A_FILE');
    expect((await failure(connector, { operation: 'move', from: 'notes.txt', to: 'inbox' })).message).toBe(
      "The move of 'notes.txt' failed: 'inbox' is a directory",
    );
    expect((await failure(connector, { operation: 'move', from: '.', to: 'x' })).message).toBe(
      "The move request is not valid: 'from' names the root itself, and move needs a file",
    );
  });

  it('refuses to move a file out of the root through a link', async () => {
    await symlink(outside, join(root, 'out'));
    const { connector } = connectorOf();
    expect((await failure(connector, { operation: 'move', from: 'notes.txt', to: 'out/notes.txt' })).code).toBe(
      'FS_OUTSIDE_ROOT',
    );
    expect(await readdir(outside)).toEqual(['secret.txt']);
  });
});

describe('copy', () => {
  it('copies a file, replacing a file only with overwrite', async () => {
    const { connector, events } = connectorOf();
    expect(await connector.do({ operation: 'copy', from: 'notes.txt', to: 'backup/notes.txt' })).toEqual({
      from: 'notes.txt',
      to: 'backup/notes.txt',
      size: 5,
    });
    expect(events.last()?.data).toMatchObject({ operation: 'copy', bytes: 5 });
    expect(
      (await failure(connector, { operation: 'copy', from: 'inbox/order.json', to: 'backup/notes.txt' })).code,
    ).toBe('FS_EXISTS');
    await connector.do({ operation: 'copy', from: 'inbox/order.json', to: 'backup/notes.txt', overwrite: true });
    expect(await readFile(join(root, 'backup', 'notes.txt'), 'utf8')).toContain('"id": 7');
    expect(await leftovers(join(root, 'backup'))).toEqual([]);
  });

  it('refuses to copy a file onto itself, or a file outside the root in', async () => {
    await symlink(join(outside, 'secret.txt'), join(root, 'secret.txt'));
    const { connector } = connectorOf();
    expect((await failure(connector, { operation: 'copy', from: 'notes.txt', to: 'notes.txt' })).code).toBe(
      'FS_EXISTS',
    );
    expect((await failure(connector, { operation: 'copy', from: 'secret.txt', to: 'mine.txt' })).code).toBe(
      'FS_OUTSIDE_ROOT',
    );
  });
});

describe('delete', () => {
  it('deletes a file, and answers for one that does not exist', async () => {
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'delete', path: 'notes.txt' })).toEqual({
      path: 'notes.txt',
      deleted: true,
    });
    expect(await connector.do({ operation: 'delete', path: 'notes.txt' })).toEqual({
      path: 'notes.txt',
      deleted: false,
    });
    expect(await connector.do({ operation: 'delete', path: 'none/deeper.txt' })).toEqual({
      path: 'none/deeper.txt',
      deleted: false,
    });
    expect(await connector.do({ operation: 'delete', path: 'inbox/order.json/x' })).toMatchObject({ deleted: false });
  });

  it('deletes an empty directory, or any with recursive', async () => {
    await mkdir(join(root, 'empty'));
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'delete', path: 'empty' })).toMatchObject({ deleted: true });
    const error = await failure(connector, { operation: 'delete', path: 'inbox' });
    expect([error.code, error.message]).toEqual([
      'FS_NOT_EMPTY',
      "The delete of 'inbox' failed: it is a directory with entries in it, and recursive is not set",
    ]);
    expect(await connector.do({ operation: 'delete', path: 'inbox', recursive: true })).toMatchObject({
      deleted: true,
    });
    await expect(stat(join(root, 'inbox'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('deletes a link, not what it points to, even outside the root', async () => {
    await symlink(join(outside, 'secret.txt'), join(root, 'secret.txt'));
    await symlink(outside, join(root, 'out'));
    const { connector } = connectorOf();
    await connector.do({ operation: 'delete', path: 'secret.txt' });
    await connector.do({ operation: 'delete', path: 'out', recursive: true });
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
    await expect(readlink(join(root, 'out'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never deletes the root', async () => {
    const { connector } = connectorOf();
    for (const path of ['', '.', './']) {
      expect((await failure(connector, { operation: 'delete', path, recursive: true })).code).toBe(
        'FS_INVALID_REQUEST',
      );
    }
    expect((await stat(root)).isDirectory()).toBe(true);
  });
});

describe('mkdir', () => {
  it('creates a directory and those it is in, and answers for one that exists', async () => {
    const { connector } = connectorOf();
    expect(await connector.do({ operation: 'mkdir', path: 'a/b/c' })).toEqual({ path: 'a/b/c', created: true });
    expect((await stat(join(root, 'a', 'b', 'c'))).isDirectory()).toBe(true);
    expect(await connector.do({ operation: 'mkdir', path: 'a/b' })).toEqual({ path: 'a/b', created: false });
    expect((await failure(connector, { operation: 'mkdir', path: 'notes.txt' })).code).toBe('FS_EXISTS');
  });
});

describe('the sandbox', () => {
  it('refuses paths that leave the root by name, as an event', async () => {
    const { connector, events } = connectorOf();
    const error = await failure(connector, { operation: 'read', path: '../outside/secret.txt' });
    expect([error.code, error.message, error.path, error.operation]).toEqual([
      'FS_OUTSIDE_ROOT',
      "The read was refused: The path '../outside/secret.txt' leaves the root",
      '../outside/secret.txt',
      'read',
    ]);
    expect(events.last()).toEqual({
      name: 'call.refused',
      data: { operation: 'read', path: '../outside/secret.txt', reason: 'outside-root' },
    });
    expect((await failure(connector, { operation: 'read', path: join(outside, 'secret.txt') })).code).toBe(
      'FS_OUTSIDE_ROOT',
    );
    expect((await failure(connector, { operation: 'write', path: '/tmp/x', content: 'x' })).code).toBe(
      'FS_OUTSIDE_ROOT',
    );
  });

  it('refuses paths that are not ones it takes', async () => {
    const { connector, events } = connectorOf();
    expect((await failure(connector, { operation: 'read', path: 'a\\b' })).code).toBe('FS_INVALID_REQUEST');
    expect(events.last()?.data).toMatchObject({ reason: 'invalid-path' });
    expect((await failure(connector, { operation: 'stat', path: 'a/../b' })).code).toBe('FS_INVALID_REQUEST');
  });

  it('refuses a link to a file outside the root, for every operation, without telling what is there', async () => {
    await symlink(join(outside, 'secret.txt'), join(root, 'inbox', 'secret.txt'));
    await symlink(outside, join(root, 'out'));
    const { connector, events } = connectorOf();
    const requests: unknown[] = [
      { operation: 'read', path: 'inbox/secret.txt' },
      { operation: 'write', path: 'inbox/secret.txt', content: 'x' },
      { operation: 'write', path: 'out/new.txt', content: 'x' },
      { operation: 'stat', path: 'inbox/secret.txt' },
      { operation: 'stat', path: 'out/none.txt' },
      { operation: 'copy', from: 'inbox/secret.txt', to: 'copy.txt' },
      { operation: 'copy', from: 'notes.txt', to: 'out/notes.txt' },
      { operation: 'list', path: 'out' },
      { operation: 'mkdir', path: 'out/dir' },
    ];
    for (const request of requests) {
      const error = await failure(connector, request);
      expect(error.code).toBe('FS_OUTSIDE_ROOT');
      expect(error.message).not.toContain(base);
      expect(events.last()?.data).toMatchObject({ reason: 'link-outside-root' });
    }
    expect(await readdir(outside)).toEqual(['secret.txt']);
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });
});

describe('a read-only connector', () => {
  it('reads, lists and inspects, and refuses every change', async () => {
    const { connector, events } = connectorOf({ readOnly: true });
    expect(await connector.do({ operation: 'read', path: 'notes.txt' })).toMatchObject({ content: 'hello' });
    expect(await connector.do({ operation: 'list' })).toMatchObject({ truncated: false });
    expect(await connector.do({ operation: 'stat', path: 'notes.txt' })).toMatchObject({ exists: true });
    const requests: unknown[] = [
      { operation: 'write', path: 'a.txt', content: 'x' },
      { operation: 'move', from: 'notes.txt', to: 'b.txt' },
      { operation: 'copy', from: 'notes.txt', to: 'b.txt' },
      { operation: 'delete', path: 'notes.txt' },
      { operation: 'mkdir', path: 'dir' },
    ];
    for (const request of requests) {
      const error = await failure(connector, request);
      expect(error.code).toBe('FS_READ_ONLY');
      expect(events.last()).toMatchObject({ name: 'call.refused', data: { reason: 'read-only' } });
    }
    expect(await readdir(root)).toEqual(['inbox', 'notes.txt']);
  });
});

describe('requests', () => {
  it('must name a known operation and only its arguments, of the right types', async () => {
    const { connector, events } = connectorOf();
    expect((await failure(connector, {})).message).toBe(
      'The filesystem request is not valid: it names no operation, which is one of read, write, list, stat, move, copy, delete, mkdir',
    );
    expect(events.last()).toEqual({
      name: 'call.failed',
      data: { code: 'FS_INVALID_REQUEST', error: expect.any(String), duration: expect.any(Number) },
    });
    expect((await failure(connector, 'read')).code).toBe('FS_INVALID_REQUEST');
    expect((await failure(connector, { operation: 'rename', path: 'a' })).message).toContain(
      "'rename' is not an operation",
    );
    expect((await failure(connector, { operation: 'move', from: 'a', to: 'b', overwite: true })).message).toBe(
      "The move request is not valid: move takes no 'overwite'; it takes from, to, overwrite",
    );
    expect((await failure(connector, { operation: 'read' })).message).toBe(
      "The read request is not valid: read needs 'path', a path relative to the root",
    );
    expect((await failure(connector, { operation: 'read', path: 'notes.txt', format: 'xml' })).message).toBe(
      "The read request is not valid: 'format' must be one of text, json, base64",
    );
    expect((await failure(connector, { operation: 'delete', path: 'x', recursive: 'yes' })).message).toBe(
      "The delete request is not valid: 'recursive' must be true or false",
    );
    expect((await failure(connector, { operation: 'read', path: '' })).message).toBe(
      "The read request is not valid: 'path' names the root itself, and read needs a file",
    );
  });

  it('leave out an argument whose value is undefined, even one the operation does not take', async () => {
    const { connector } = connectorOf();
    const request = (value: Record<string, unknown>) => value as FilesystemConnectorRequest;
    expect(await connector.do(request({ operation: 'stat', path: 'notes.txt', format: undefined }))).toMatchObject({
      path: 'notes.txt',
      exists: true,
      type: 'file',
    });
    expect(
      await connector.do(
        request({ operation: 'move', from: 'notes.txt', to: 'moved.txt', overwrite: undefined, recursive: undefined }),
      ),
    ).toEqual({ from: 'notes.txt', to: 'moved.txt' });
    expect(await readFile(join(root, 'moved.txt'), 'utf8')).toBe('hello');
    expect(
      await connector.do(request({ operation: 'list', path: undefined, pattern: undefined, mode: undefined })),
    ).toMatchObject({ path: '.', entries: expect.any(Array) });
    expect((await failure(connector, { operation: 'stat', path: 'notes.txt', format: null })).message).toBe(
      "The stat request is not valid: stat takes no 'format'; it takes path",
    );
  });

  it('never put what a file holds in an event', async () => {
    const { connector, events } = connectorOf();
    await connector.do({ operation: 'write', path: 'secret.txt', content: 'the password is swordfish' });
    await connector.do({ operation: 'read', path: 'secret.txt' });
    expect(JSON.stringify(events.emitted)).not.toContain('swordfish');
  });
});

describe('formats and timeouts', () => {
  it('encodes and decodes', () => {
    expect(encode('tea', undefined).toString()).toBe('tea');
    expect(encode(['tea'], undefined).toString()).toBe('[\n  "tea"\n]\n');
    expect(() => encode(10n, 'json')).toThrow('the content cannot be written as JSON');
    expect(() => encode(() => 1, 'json')).toThrow('the content cannot be written as JSON');
    expect(() => encode('abcde', 'base64')).toThrow('the content is not Base64');
    expect(encode('aGk=\n', 'base64').toString()).toBe('hi');
    expect(decode(Buffer.from('{"a":1}'), 'json')).toEqual({ a: 1 });
  });

  it('fails an operation that takes longer than its timeout', async () => {
    await expect(withTimeout(10, () => new Promise(() => undefined))).rejects.toMatchObject({
      code: 'FS_TIMEOUT',
      message: 'it took longer than 10 milliseconds',
    });
    await expect(withTimeout(1000, () => Promise.resolve('done'))).resolves.toBe('done');
  });
});

describe('telemetry (OBS-003, OBS-011)', () => {
  // Where the script defines the connector: line 4, as an editor counts.
  const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 3, column: 2 };

  it('performs each operation in an internal span named for the connector as the script reaches it, beneath the span of the code that calls, which gives the operation, but neither its path nor what it holds', async () => {
    const telemetry = new RecordingTelemetry();
    const connector = new FilesystemConnector(
      'files',
      'Files',
      { root },
      new Events(),
      telemetry.handle('FilesystemConnector', 'files'),
      { source },
    );
    await telemetry.handle('ConnectorStep', 'save').span('ConnectorStep(save)', {}, () =>
      connector.do({
        operation: 'write',
        path: 'inbox/ada.json',
        content: 'secret order',
        format: 'text',
      }),
    );
    await expect(connector.do({ operation: 'read', path: '../outside' })).rejects.toBeInstanceOf(
      FilesystemConnectorError,
    );

    const [step, written, refused] = telemetry.spans;
    expect(written).toEqual(
      expect.objectContaining({
        name: 'FilesystemConnector(@files)',
        kind: 'internal',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'FilesystemConnector',
          'tessere.component.id': 'files',
          'tessere.block.type': 'FilesystemConnector',
          'tessere.block.id': 'files',
          'code.file.path': 'shop.tess',
          'code.line.number': 4,
          'tessere.file.operation': 'write',
        },
        failure: undefined,
      }),
    );
    expect(refused).toEqual(
      expect.objectContaining({
        name: 'FilesystemConnector(@files)',
        kind: 'internal',
        attributes: expect.objectContaining({ 'tessere.file.operation': 'read' }) as unknown,
      }),
    );
    expect(refused?.failure?.type).toBe('FS_OUTSIDE_ROOT');
    // Neither the path written nor its content is on a span. The spans' trace
    // and span IDs are random hex, so each text looked for has a letter that
    // hex hasn't, such as the i of inbox: 'ada' alone was in an ID now and
    // then.
    const recorded = JSON.stringify(telemetry.spans);
    expect(recorded).not.toContain('inbox');
    expect(recorded).not.toContain('ada.json');
    expect(recorded).not.toContain('secret');
  });

  it('records no telemetry while it is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const connector = new FilesystemConnector(
      'files',
      'Files',
      { root },
      new Events(),
      telemetry.handle('FilesystemConnector', 'files'),
    );
    await connector.do({ operation: 'write', path: 'inbox/ada.txt', content: 'order', format: 'text' });
    expect(await connector.do({ operation: 'read', path: 'inbox/ada.txt' })).toMatchObject({ content: 'order' });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('names a span for the connector alone, whatever the operation, and gives none for a request that names none', async () => {
    const telemetry = new RecordingTelemetry();
    const connector = new FilesystemConnector(
      'files',
      'Files',
      { root },
      new Events(),
      telemetry.handle('FilesystemConnector', 'files'),
    );
    await connector.do({ operation: 'stat', path: 'notes.txt' });
    await expect(connector.do({} as FilesystemConnectorRequest)).rejects.toBeInstanceOf(FilesystemConnectorError);
    expect(telemetry.spans.map(({ name, attributes }) => [name, attributes['tessere.file.operation']])).toEqual([
      ['FilesystemConnector(@files)', 'stat'],
      ['FilesystemConnector(@files)', undefined],
    ]);
    // A connector made in code has no place in a script.
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).filter((name) => name.startsWith('code.'))).toEqual([]);
    expect(telemetry.spans[1]?.failure?.type).toBe('FS_INVALID_REQUEST');
  });
});

describe('capture of calls (OBS-014)', () => {
  function capturing(telemetry: RecordingTelemetry): FilesystemConnector {
    return new FilesystemConnector(
      'files',
      'Files',
      { root },
      new Events(),
      telemetry.handle('FilesystemConnector', 'files'),
    );
  }

  it('captures the request and the response of each operation, what a file holds among them', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
    const connector = capturing(telemetry);
    await connector.do({ operation: 'write', path: 'inbox/ada.json', content: { id: 8 } });
    await connector.do({ operation: 'read', path: 'inbox/order.json', format: 'json' });

    const [written, read] = telemetry.spans;
    expect(JSON.parse(String(written?.attributes['tessere.file.request']))).toEqual({
      path: 'inbox/ada.json',
      content: { id: 8 },
    });
    expect(JSON.parse(String(written?.attributes['tessere.file.response']))).toEqual({
      path: 'inbox/ada.json',
      size: 14,
      created: true,
    });
    expect(JSON.parse(String(read?.attributes['tessere.file.response']))).toMatchObject({
      path: 'inbox/order.json',
      content: { id: 7, total: 12.5 },
    });
    expect(read?.captured.map(({ kind }) => kind)).toEqual(['calls']);
  });

  it('captures content in Base64 as the size of its bytes', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
    const connector = capturing(telemetry);
    await connector.do({ operation: 'write', path: 'logo.png', content: 'AAEC', format: 'base64' });
    await connector.do({ operation: 'read', path: 'logo.png', format: 'base64' });

    const [written, read] = telemetry.spans;
    expect(JSON.parse(String(written?.attributes['tessere.file.request']))).toEqual({
      path: 'logo.png',
      content: '‹binary 3 bytes›',
      format: 'base64',
    });
    expect(JSON.parse(String(read?.attributes['tessere.file.response']))).toMatchObject({
      content: '‹binary 3 bytes›',
    });
    expect(JSON.stringify(telemetry.spans)).not.toContain('AAEC');
  });

  it("captures under 'failed' only on an operation that failed, and never the system's messages, which name the host's path", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    const connector = capturing(telemetry);
    await connector.do({ operation: 'stat', path: 'notes.txt' });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    await expect(connector.do({ operation: 'read', path: 'inbox/missing.json' })).rejects.toBeInstanceOf(
      FilesystemConnectorError,
    );

    const [succeeded, failed] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['tessere.file.request']);
    expect(JSON.parse(String(failed?.attributes['tessere.file.request']))).toEqual({ path: 'inbox/missing.json' });
    expect(failed?.attributes).not.toHaveProperty(['tessere.file.response']);
    expect(failed?.attributes).not.toHaveProperty(['tessere.error.causes']);
    expect(JSON.stringify(telemetry.spans)).not.toContain(base);
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await capturing(other).do({ operation: 'read', path: 'notes.txt' });
    expect(other.captureCalls).toBe(0);
    expect(other.spans[0]?.attributes).not.toHaveProperty(['tessere.file.request']);

    const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
    await capturing(off).do({ operation: 'read', path: 'notes.txt' });
    expect(off.captureCalls).toBe(0);
    expect(off.capturesBuilt).toBe(0);
    expect(off.spans).toEqual([]);
  });
});
