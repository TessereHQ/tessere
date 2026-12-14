import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import {
  commandName,
  commandOfDistribution,
  describeSource,
  disk,
  findCommands,
  findSource,
  isInside,
  serviceImageOf,
} from './Distribution';
import type { LookupOptions, Probe, Source } from './Distribution';

// Which distribution checks a directory's scripts: the settings, then the
// project's own distribution, then the tessere on the PATH, then the
// built-in Standard Distribution, with stand-ins for the file system.

const folder = '/work/shop';

// Options for a directory, with the commands that exist.
function options(commands: string[], overrides: Partial<LookupOptions> = {}): LookupOptions {
  return {
    directory: join(folder, 'services/orders'),
    folder,
    trusted: true,
    platform: 'linux',
    env: { PATH: ['/usr/local/bin', '/usr/bin'].join(delimiter) },
    probe: files(commands, {}),
    ...overrides,
  };
}

// A file system of commands and of text files, which keeps what it was
// asked for. A file whose text is undefined can't be read.
function files(
  commands: string[],
  texts: Readonly<Record<string, string | undefined>>,
): Probe & { readonly asked: string[]; readonly read: string[] } {
  const asked: string[] = [];
  const read: string[] = [];
  return {
    asked,
    read,
    isExecutable(file) {
      asked.push(file);
      return Promise.resolve(commands.includes(file));
    },
    isFile(file) {
      asked.push(file);
      return Promise.resolve(Object.hasOwn(texts, file));
    },
    readText(file) {
      asked.push(file);
      read.push(file);
      return Promise.resolve(texts[file]);
    },
  };
}

// The files of a package installed in a directory, with its package.json's
// entries: those of a distribution, but for the ones given.
function installed(directory: string, name: string, metadata: Record<string, unknown>): Record<string, string> {
  return {
    [join(directory, 'node_modules', name, 'package.json')]: JSON.stringify({
      name,
      version: '1.4.0',
      dependencies: { '@tessere/distro': '^0' },
      ...metadata,
    }),
    [join(directory, 'node_modules', name, 'services.yaml')]: 'root: Service\n',
  };
}

const dependingOn = (...names: string[]): string =>
  JSON.stringify({ dependencies: Object.fromEntries(names.map((name) => [name, '^1'])) });

const commandsOf = (sources: readonly Source[]): string[] =>
  sources.map((source) => (source.kind === 'command' ? source.command : source.kind));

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

describe("a distribution that the project's package.json depends on", () => {
  const cli = installed(folder, '@tessere/tessere-cli', { bin: { 'tessere-cli': 'dist/bin.js' } });
  const acme = installed(folder, '@acme/distribution', { bin: { acme: 'bin/acme.js' } });
  const standard = installed(folder, '@tessere/tessere', { bin: { tessere: 'dist/bin.js' } });
  const bin = (name: string): string => join(folder, 'node_modules/.bin', name);

  it('is found by what it is, whatever the name of its command (DIST-014)', async () => {
    const probe = files([bin('tessere-cli')], {
      ...cli,
      '/work/shop/package.json': dependingOn('lodash', '@tessere/tessere-cli'),
      '/work/shop/node_modules/lodash/package.json': '{"name": "lodash"}',
    });
    expect(await findSource(options([], { probe }))).toEqual({
      kind: 'command',
      command: '/work/shop/node_modules/.bin/tessere-cli',
      origin: 'project',
    });
    // Only a package with a services.yaml has its package.json read.
    expect(probe.read).toEqual([
      '/work/shop/services/orders/package.json',
      '/work/shop/services/package.json',
      '/work/shop/package.json',
      '/work/shop/node_modules/@tessere/tessere-cli/package.json',
    ]);
  });

  it.each(['dependencies', 'devDependencies', 'optionalDependencies'])('is found in its %s', async (field) => {
    const probe = files([bin('acme')], {
      ...acme,
      '/work/shop/package.json': JSON.stringify({ [field]: { '@acme/distribution': '^1' } }),
    });
    expect(commandsOf([await findSource(options([], { probe }))])).toEqual([bin('acme')]);
  });

  it('is found where npm installs it for a workspace, above the folder that names it, before what that folder has', async () => {
    const probe = files([bin('acme'), bin('tessere')], {
      ...acme,
      ...standard,
      '/work/shop/services/orders/package.json': dependingOn('@acme/distribution'),
      '/work/shop/package.json': dependingOn('@tessere/tessere'),
    });
    expect(commandsOf(await findCommands(options([], { probe })))).toEqual([bin('acme'), bin('tessere')]);
  });

  it('is not looked for above the workspace folder', async () => {
    const probe = files(['/work/node_modules/.bin/acme'], {
      ...installed('/work', '@acme/distribution', { bin: { acme: 'bin/acme.js' } }),
      '/work/package.json': dependingOn('@acme/distribution'),
      '/work/shop/package.json': dependingOn('@acme/distribution'),
    });
    expect(await findSource(options([], { probe }))).toEqual({ kind: 'builtin' });
    expect(probe.asked.filter((file) => !isInside(file, folder) && !file.startsWith('/usr/'))).toEqual([]);
  });

  it('comes after one whose command is tessere, and Select Distribution is offered all', async () => {
    const texts = { ...cli, ...acme, ...standard };
    const all = dependingOn('@acme/distribution', '@tessere/tessere', '@tessere/tessere-cli');
    const commands = [bin('tessere'), bin('tessere-cli'), bin('acme')];
    // In the folder that installs them, and in a workspace of it that names them.
    for (const manifest of ['/work/shop/package.json', '/work/shop/services/orders/package.json']) {
      const probe = files(commands, { ...texts, [manifest]: all });
      expect(commandsOf(await findCommands(options([], { probe })))).toEqual([
        bin('tessere'),
        bin('acme'),
        bin('tessere-cli'),
      ]);
      expect(commandsOf([await findSource(options([], { probe }))])).toEqual([bin('tessere')]);
    }
  });

  it('is not looked for once tessere is found', async () => {
    const texts = { ...acme, '/work/shop/services/orders/package.json': dependingOn('@acme/distribution') };
    const probe = files(['/work/shop/services/orders/tessere', bin('acme')], texts);
    expect(commandsOf([await findSource(options([], { probe }))])).toEqual(['/work/shop/services/orders/tessere']);
    expect(probe.asked).toEqual(['/work/shop/services/orders/tessere']);
  });

  it('has a services.yaml, and depends on @tessere/distro', async () => {
    const component = installed(folder, '@acme/component', { bin: { acme: 'bin/acme.js' }, dependencies: {} });
    const { '/work/shop/node_modules/@acme/distribution/package.json': metadata } = acme;
    const probe = files([bin('acme')], {
      ...component,
      '/work/shop/node_modules/@acme/distribution/package.json': metadata,
      '/work/shop/package.json': dependingOn('@acme/component', '@acme/distribution'),
    });
    expect(await findSource(options([], { probe }))).toEqual({ kind: 'builtin' });
  });

  it('is left out when npm has not installed its command', async () => {
    const probe = files(['/usr/bin/tessere'], {
      ...acme,
      '/work/shop/package.json': dependingOn('@acme/distribution'),
    });
    expect(commandsOf([await findSource(options([], { probe }))])).toEqual(['/usr/bin/tessere']);
  });

  it('is not looked for on the PATH, where nothing says what a command is', async () => {
    const probe = files(['/usr/bin/acme', '/usr/bin/tessere-cli'], {
      ...acme,
      ...cli,
      '/work/shop/package.json': dependingOn('@acme/distribution', '@tessere/tessere-cli'),
    });
    expect(await findCommands(options([], { probe }))).toEqual([]);
  });

  it('has a command named acme.cmd on Windows', async () => {
    const probe = files([bin('acme.cmd')], { ...acme, '/work/shop/package.json': dependingOn('@acme/distribution') });
    expect(await findSource(options([], { probe, platform: 'win32', env: { PATHEXT: '.EXE;.CMD' } }))).toEqual({
      kind: 'command',
      command: bin('acme.cmd'),
      origin: 'project',
    });
  });

  it('is never read or run in a workspace that is not trusted', async () => {
    const probe = files([bin('acme'), '/usr/bin/tessere'], {
      ...acme,
      '/work/shop/package.json': dependingOn('@acme/distribution'),
    });
    expect(commandsOf(await findCommands(options([], { probe, trusted: false })))).toEqual(['/usr/bin/tessere']);
    expect(probe.asked.filter((file) => isInside(file, folder))).toEqual([]);
    expect(probe.read).toEqual([]);
  });

  it.each([
    ['../../x'],
    ['..'],
    ['.'],
    [''],
    ['a/b'],
    ['a\\b'],
    ['C:x'],
    ['a%PATH%'],
    ['a"b'],
    ['a b'],
    ['a\0'],
    ['--version'],
  ])('is left out when the name of its bin, %j, is not a plain file name', async (name) => {
    const texts = {
      ...installed(folder, '@acme/distribution', { bin: { [name]: 'bin/acme.js' } }),
      '/work/shop/package.json': dependingOn('@acme/distribution'),
    };
    const everything: Probe = {
      ...files([], texts),
      isExecutable: (file) => Promise.resolve(!file.endsWith('/tessere')),
    };
    expect(await findCommands(options([], { probe: everything }))).toEqual([]);
  });

  it('is not looked for by a name that is not that of a package', async () => {
    const names = ['../../../evil', '@acme/../../evil', '/evil', '..', '', 'a\\..\\evil', '@acme/', '.bin'];
    const probe = files([], { '/work/shop/package.json': dependingOn(...names) });
    expect(await findSource(options([], { probe }))).toEqual({ kind: 'builtin' });
    expect(probe.asked.filter((file) => file.endsWith('services.yaml'))).toEqual([]);
  });

  it.each([
    ["can't be read", undefined],
    ["isn't JSON", '{ "name": '],
    ['is a list', '[]'],
    ['is null', 'null'],
    ['has odd entries', '{"name": 42, "bin": 42, "dependencies": "@tessere/distro"}'],
    ['has a bin that is a list', '{"name": "x", "bin": ["acme"], "dependencies": {"@tessere/distro": "^0"}}'],
    ['names no package', '{"bin": "bin/acme.js", "dependencies": {"@tessere/distro": "^0"}}'],
  ])('is left out when a package.json %s, and the others are still found', async (_, text) => {
    const odd = files([bin('acme'), bin('0')], {
      ...acme,
      '/work/shop/node_modules/@acme/broken/package.json': text,
      '/work/shop/node_modules/@acme/broken/services.yaml': '',
      '/work/shop/package.json': dependingOn('@acme/broken', '@acme/distribution'),
      '/work/shop/services/orders/package.json': text,
    });
    expect(commandsOf(await findCommands(options([], { probe: odd })))).toEqual([bin('acme')]);
  });
});

describe('commandOfDistribution', () => {
  const dependencies = { '@tessere/distro': '^0' };

  it.each([
    ['its one bin', '@acme/distribution', { acme: 'bin/acme.js' }, 'acme'],
    ['its name without its scope, for a bin given as a path', '@acme/acme-cli', 'bin/acme.js', 'acme-cli'],
    ['its name, for a bin given as a path', 'acme', 'bin/acme.js', 'acme'],
    ['tessere, when it is one of several bins', '@acme/distribution', { acme: 'a.js', tessere: 'b.js' }, 'tessere'],
    [
      'nothing, for several bins without tessere',
      '@acme/distribution',
      { acme: 'a.js', 'acme-cli': 'b.js' },
      undefined,
    ],
    ['nothing, without a bin', '@acme/distribution', undefined, undefined],
  ])("is named after its package's bin: %s (DIST-014)", (_, name, bin, command) => {
    expect(commandOfDistribution({ name, bin, dependencies })).toBe(command);
  });

  it('is undefined for a package that does not depend on @tessere/distro', () => {
    const bin = { acme: 'bin/acme.js' };
    expect(commandOfDistribution({ name: 'acme', bin })).toBeUndefined();
    expect(commandOfDistribution({ name: 'acme', bin, dependencies: { '@tessere/core': '^0' } })).toBeUndefined();
    expect(commandOfDistribution({ name: 'acme', bin, devDependencies: dependencies })).toBeUndefined();
  });
});

describe('the disk', () => {
  it('tells a file that can be run, a file and a folder apart, and reads only a file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tessere-disk-'));
    try {
      const command = join(directory, 'acme');
      const text = join(directory, 'package.json');
      await writeFile(command, '#!/bin/sh\n');
      await chmod(command, 0o755);
      await writeFile(text, '{}', { mode: 0o644 });
      await mkdir(join(directory, 'services.yaml'));

      expect(await disk.isExecutable(command)).toBe(true);
      expect(await disk.isExecutable(directory)).toBe(false);
      expect(await disk.isFile(text)).toBe(true);
      expect(await disk.isFile(join(directory, 'services.yaml'))).toBe(false);
      expect(await disk.readText(text)).toBe('{}');
      expect(await disk.readText(directory)).toBeUndefined();
      const missing = join(directory, 'missing');
      expect(await disk.isExecutable(missing)).toBe(false);
      expect(await disk.isFile(missing)).toBe(false);
      expect(await disk.readText(missing)).toBeUndefined();
      if (process.platform !== 'win32') {
        expect(await disk.isExecutable(text)).toBe(false);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('commandName', () => {
  it("is the command's file name, without the extension Windows gives it", () => {
    const named = (command: string): string => commandName({ kind: 'command', command, origin: 'project' });
    expect(named('/work/shop/node_modules/.bin/tessere-cli')).toBe('tessere-cli');
    expect(named('/work/shop/node_modules/.bin/acme.cmd')).toBe('acme');
    expect(named('/usr/bin/tessere')).toBe('tessere');
  });

  it('is tessere for an image, and for the distribution built in', () => {
    expect(commandName({ kind: 'image', image: 'ghcr.io/acme/orders:1.4' })).toBe('tessere');
    expect(commandName({ kind: 'builtin' })).toBe('tessere');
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
