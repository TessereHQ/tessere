import { delimiter, join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { describeSource, findCommands, findSource, isInside, serviceImageOf } from './Distribution';
import type { LookupOptions } from './Distribution';

// Which distribution checks a directory's scripts: the settings, then the
// project's own tessere, then the one on the PATH, then the built-in
// Standard Distribution, with stand-ins for the file system.

const folder = '/work/shop';

// Options for a directory, with the commands that exist.
function options(commands: string[], overrides: Partial<LookupOptions> = {}): LookupOptions {
  const executables = new Set(commands);
  return {
    directory: join(folder, 'services/orders'),
    folder,
    trusted: true,
    platform: 'linux',
    env: { PATH: ['/usr/local/bin', '/usr/bin'].join(delimiter) },
    probe: { isExecutable: (file) => Promise.resolve(executables.has(file)) },
    ...overrides,
  };
}

describe('findSource', () => {
  it('uses the command that tessere.path names, relative to the folder, before anything else', async () => {
    expect(
      await findSource(options(['/work/shop/tessere'], { path: './tools/tessere', image: 'acme/tessere' })),
    ).toEqual({ kind: 'command', command: '/work/shop/tools/tessere', origin: 'setting' });
    expect(await findSource(options([], { path: '/opt/acme/bin/tessere' }))).toEqual({
      kind: 'command',
      command: '/opt/acme/bin/tessere',
      origin: 'setting',
    });
  });

  it('uses the image that tessere.image names when tessere.path is empty', async () => {
    expect(await findSource(options(['/work/shop/tessere'], { path: ' ', image: ' acme/tessere:1.4 ' }))).toEqual({
      kind: 'image',
      image: 'acme/tessere:1.4',
    });
  });

  it("uses the project's own tessere, nearest first, before the one on the PATH", async () => {
    const found = await findSource(
      options(['/work/shop/tessere', '/work/shop/services/node_modules/.bin/tessere', '/usr/local/bin/tessere']),
    );
    expect(found).toEqual({
      kind: 'command',
      command: '/work/shop/services/node_modules/.bin/tessere',
      origin: 'project',
    });
  });

  it("takes a directory's ./tessere before its node_modules/.bin/tessere", async () => {
    const found = await findSource(options(['/work/shop/node_modules/.bin/tessere', '/work/shop/tessere']));
    expect(found).toEqual({ kind: 'command', command: '/work/shop/tessere', origin: 'project' });
  });

  it('does not look above the workspace folder', async () => {
    expect(await findSource(options(['/work/tessere', '/work/node_modules/.bin/tessere']))).toEqual({
      kind: 'builtin',
    });
  });

  it('uses the tessere on the PATH, and else the Standard Distribution built in', async () => {
    expect(await findSource(options(['/usr/bin/tessere']))).toEqual({
      kind: 'command',
      command: '/usr/bin/tessere',
      origin: 'path',
    });
    expect(await findSource(options([]))).toEqual({ kind: 'builtin' });
  });

  it('runs nothing that a workspace that is not trusted provides', async () => {
    const untrusted = options(['/work/shop/tessere', '/work/shop/bin/tessere', '/usr/bin/tessere'], {
      trusted: false,
      env: { PATH: ['bin', '/work/shop/bin', '/usr/bin'].join(delimiter) },
    });
    expect(await findSource(untrusted)).toEqual({ kind: 'command', command: '/usr/bin/tessere', origin: 'path' });
  });

  it('looks for tessere.cmd and the other names of PATHEXT on Windows', async () => {
    const windows = options(['/work/shop/node_modules/.bin/tessere.cmd'], {
      platform: 'win32',
      env: { Path: '', PATHEXT: '.EXE;.CMD' },
    });
    expect(await findSource(windows)).toEqual({
      kind: 'command',
      command: '/work/shop/node_modules/.bin/tessere.cmd',
      origin: 'project',
    });
  });
});

describe('findCommands', () => {
  it('lists every tessere the search finds, in its order, each once', async () => {
    const found = await findCommands(
      options(['/work/shop/tessere', '/usr/local/bin/tessere', '/usr/bin/tessere'], {
        env: { PATH: ['/usr/local/bin', '/usr/bin', '/usr/local/bin'].join(delimiter) },
      }),
    );
    expect(found.map((source) => (source.kind === 'command' ? [source.command, source.origin] : []))).toEqual([
      ['/work/shop/tessere', 'project'],
      ['/usr/local/bin/tessere', 'path'],
      ['/usr/bin/tessere', 'path'],
    ]);
  });

  it('finds nothing in the project of a file outside every folder', async () => {
    expect(await findCommands(options(['/work/shop/tessere'], { folder: undefined }))).toEqual([]);
  });
});

describe('describeSource', () => {
  it('names a command in the folder relative to it, and anything else as it is', () => {
    expect(describeSource({ kind: 'command', command: '/work/shop/tessere', origin: 'project' }, folder)).toBe(
      './tessere',
    );
    expect(
      describeSource({ kind: 'command', command: '/work/shop/node_modules/.bin/tessere', origin: 'project' }, folder),
    ).toBe('./node_modules/.bin/tessere');
    expect(describeSource({ kind: 'command', command: '/usr/bin/tessere', origin: 'path' }, folder)).toBe(
      '/usr/bin/tessere',
    );
    expect(describeSource({ kind: 'image', image: 'acme/tessere:1.4' })).toBe('acme/tessere:1.4');
    expect(describeSource({ kind: 'builtin' })).toBe('built in');
  });

  it('tells a path inside a folder from one beside it', () => {
    expect(isInside('/work/shop/a', '/work/shop')).toBe(true);
    expect(isInside('/work/shop', '/work/shop')).toBe(true);
    expect(isInside('/work/shopping', '/work/shop')).toBe(false);
  });
});

describe('serviceImageOf', () => {
  it("gives the image that a service's Dockerfile builds on (RT-002)", () => {
    expect(serviceImageOf('FROM ghcr.io/acme/tessere:1.4\nCOPY ./service /app/script\n')).toBe(
      'ghcr.io/acme/tessere:1.4',
    );
    expect(
      serviceImageOf(
        'FROM node:24 AS build\nRUN npm ci\nFROM --platform=linux/amd64 acme/tessere:2 AS service\nCOPY --chown=node src /app/script/\n',
      ),
    ).toBe('acme/tessere:2');
  });

  it('gives nothing for a Dockerfile that is not a service image', () => {
    expect(serviceImageOf('FROM node:24\nCOPY . /app\nCMD ["node", "index.js"]\n')).toBeUndefined();
  });
});
