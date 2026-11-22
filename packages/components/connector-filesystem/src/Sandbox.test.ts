import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { Sandbox, SandboxError, shown } from './Sandbox';

// A directory for each test, holding the root and a directory beside it,
// outside the root, that links may point to.
let base: string;
let root: string;
let outside: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tessere-sandbox-')));
  root = join(base, 'root');
  outside = join(base, 'outside');
  await mkdir(join(root, 'inbox'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(root, 'inbox', 'a.json'), '{}');
  await writeFile(join(outside, 'secret.txt'), 'secret');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function refusal(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof SandboxError ? error.reason : `not a SandboxError: ${String(error)}`;
  }
  return undefined;
}

describe('Sandbox.normalize', () => {
  it('cleans up a relative path', () => {
    expect(Sandbox.normalize('inbox/a.json')).toBe('inbox/a.json');
    expect(Sandbox.normalize('./inbox//a.json')).toBe('inbox/a.json');
    expect(Sandbox.normalize('inbox/./sub/')).toBe('inbox/sub');
    expect(Sandbox.normalize('name with spaces*?.txt')).toBe('name with spaces*?.txt');
  });

  it('gives . for the root itself, as an empty path', () => {
    expect(Sandbox.normalize('')).toBe('.');
    expect(Sandbox.normalize('.')).toBe('.');
    expect(Sandbox.normalize('./')).toBe('.');
  });

  it('refuses paths that leave the root by name', () => {
    expect(refusal(() => Sandbox.normalize('../etc/passwd'))).toBe('outside-root');
    expect(refusal(() => Sandbox.normalize('outbox/../../etc/passwd'))).toBe('outside-root');
    expect(refusal(() => Sandbox.normalize('..'))).toBe('outside-root');
    expect(refusal(() => Sandbox.normalize('/etc/passwd'))).toBe('outside-root');
    expect(refusal(() => Sandbox.normalize('C:/data'))).toBe('outside-root');
  });

  it('refuses a .. that would stay inside, a backslash and a NUL', () => {
    expect(refusal(() => Sandbox.normalize('a/../b'))).toBe('invalid-path');
    expect(refusal(() => Sandbox.normalize('..\\etc\\passwd'))).toBe('invalid-path');
    expect(refusal(() => Sandbox.normalize('a.json\u0000.txt'))).toBe('invalid-path');
  });

  it('says why in its message, without control characters, and cut short', () => {
    expect(() => Sandbox.normalize('../x')).toThrow("The path '../x' leaves the root");
    expect(() => Sandbox.normalize('a\u0000b')).toThrow("The path 'a\\u0000b' contains a NUL character");
    expect(shown('x'.repeat(300))).toHaveLength(2 + 200 + 1);
  });
});

describe('Sandbox.open', () => {
  it('resolves the root where it really is, through links', async () => {
    await symlink(root, join(base, 'alias'));
    expect(Sandbox.open(join(base, 'alias')).root).toBe(root);
  });

  it('refuses a root that does not exist, unless it is to be created', async () => {
    expect(() => Sandbox.open(join(base, 'missing'))).toThrow(`The root '${join(base, 'missing')}' does not exist`);
    const created = Sandbox.open(join(base, 'made', 'here'), { create: true });
    expect(created.root).toBe(join(base, 'made', 'here'));
    expect((await Sandbox.open(created.root).locate('.')).exists).toBe(true);
  });

  it('refuses a root that is a file, or no path', () => {
    expect(() => Sandbox.open(join(root, 'inbox', 'a.json'))).toThrow('is not a directory');
    expect(() => Sandbox.open('')).toThrow('The root must be the path of a directory');
  });
});

describe('Sandbox paths', () => {
  it('tells what is inside the root, and gives paths relative to it', () => {
    const sandbox = Sandbox.open(root);
    expect(sandbox.contains(root)).toBe(true);
    expect(sandbox.contains(join(root, 'inbox'))).toBe(true);
    expect(sandbox.contains(`${root}-other`)).toBe(false);
    expect(sandbox.relative(join(root, 'inbox', 'a.json'))).toBe('inbox/a.json');
    expect(sandbox.relative(root)).toBe('.');
    expect(sandbox.relative(outside)).toBeUndefined();
    expect(sandbox.absolute('.')).toBe(root);
    expect(sandbox.absolute('inbox/a.json')).toBe(join(root, 'inbox', 'a.json'));
  });
});

describe('Sandbox.locate', () => {
  it('finds a file and a directory that exist', async () => {
    const sandbox = Sandbox.open(root);
    const file = await sandbox.locate('inbox/a.json');
    expect(file).toMatchObject({ exists: true, path: 'inbox/a.json', real: join(root, 'inbox', 'a.json') });
    expect(file.exists && file.stats.isFile()).toBe(true);
    const directory = await sandbox.locate('.');
    expect(directory.exists && directory.stats.isDirectory()).toBe(true);
  });

  it('gives the nearest ancestor that exists, and what is missing below it', async () => {
    const sandbox = Sandbox.open(root);
    expect(await sandbox.locate('inbox/new/deeper/b.json')).toEqual({
      exists: false,
      path: 'inbox/new/deeper/b.json',
      ancestor: join(root, 'inbox'),
      missing: ['new', 'deeper', 'b.json'],
    });
    // Below a file: the file is the nearest ancestor.
    expect(await sandbox.locate('inbox/a.json/b')).toMatchObject({
      exists: false,
      ancestor: join(root, 'inbox', 'a.json'),
      missing: ['b'],
    });
  });

  it('follows a link that stays inside the root', async () => {
    await symlink(join(root, 'inbox', 'a.json'), join(root, 'alias.json'));
    await symlink(join(root, 'inbox'), join(root, 'box'));
    const sandbox = Sandbox.open(root);
    expect(await sandbox.locate('alias.json')).toMatchObject({ exists: true, real: join(root, 'inbox', 'a.json') });
    expect(await sandbox.locate('box/a.json')).toMatchObject({ exists: true, real: join(root, 'inbox', 'a.json') });
  });

  it('refuses a link to a file outside the root', async () => {
    await symlink(join(outside, 'secret.txt'), join(root, 'inbox', 'secret.txt'));
    await expect(Sandbox.open(root).locate('inbox/secret.txt')).rejects.toMatchObject({
      reason: 'link-outside-root',
      message: "The path 'inbox/secret.txt' leads outside the root through a link",
    });
  });

  it('refuses a path through a linked directory outside the root, whether its file exists or not', async () => {
    await symlink(outside, join(root, 'out'));
    const sandbox = Sandbox.open(root);
    await expect(sandbox.locate('out/secret.txt')).rejects.toBeInstanceOf(SandboxError);
    // Answering "missing" here would tell what is outside the root.
    await expect(sandbox.locate('out/nothing.txt')).rejects.toBeInstanceOf(SandboxError);
    await expect(sandbox.locate('out')).rejects.toBeInstanceOf(SandboxError);
  });

  it('answers missing for a link that points nowhere, so that writing replaces the link', async () => {
    await symlink(join(root, 'gone.json'), join(root, 'dangling.json'));
    expect(await Sandbox.open(root).locate('dangling.json')).toMatchObject({
      exists: false,
      ancestor: root,
      missing: ['dangling.json'],
    });
  });

  it('fails when the root is gone', async () => {
    const sandbox = Sandbox.open(root);
    await rm(root, { recursive: true });
    await expect(sandbox.locate('inbox/a.json')).rejects.toThrow('The root no longer exists');
  });
});

describe('Sandbox.createDirectories', () => {
  it('creates the missing directories one at a time', async () => {
    const sandbox = Sandbox.open(root);
    const location = await sandbox.locate('inbox/x/y/z');
    if (location.exists) {
      throw new Error('expected a missing path');
    }
    expect(await sandbox.createDirectories(location.ancestor, location.missing, location.path)).toBe(
      join(root, 'inbox', 'x', 'y', 'z'),
    );
    expect((await sandbox.locate('inbox/x/y/z')).exists).toBe(true);
  });

  it('uses a directory that exists, through a link inside the root', async () => {
    await symlink(join(root, 'inbox'), join(root, 'box'));
    const sandbox = Sandbox.open(root);
    expect(await sandbox.createDirectories(root, ['box', 'sub'], 'box/sub')).toBe(join(root, 'inbox', 'sub'));
  });

  it('refuses a directory that leads out of the root, and a file on the way', async () => {
    await symlink(outside, join(root, 'out'));
    const sandbox = Sandbox.open(root);
    await expect(sandbox.createDirectories(root, ['out', 'sub'], 'out/sub')).rejects.toMatchObject({
      reason: 'link-outside-root',
    });
    await expect(
      sandbox.createDirectories(join(root, 'inbox'), ['a.json', 'sub'], 'inbox/a.json/sub'),
    ).rejects.toMatchObject({ code: 'ENOTDIR' });
  });
});
