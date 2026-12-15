import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DOCKER_RUN_OPTIONS, Exporter, ExportFailure, lineOf, MissingImage, summaryOf, warningsOf } from './Exporter';
import type { RunResult, Runner } from './Exporter';

// Getting a distribution's export from its command or its image, with a
// stand-in for the commands that records how they are run (NFR-017), and
// keeping it in a folder of the test's own.

const EXPORT = {
  format: 1,
  distribution: { name: '@acme/tessere', version: '1.4.0' },
  dsl: '1.4.0',
  root: 'Service',
  components: [],
  expressions: { default: 'js', engines: { js: { package: '@tessere/expression-javascript', scan: 'code' } } },
};
const TEXT = JSON.stringify(EXPORT);

let storage: string;
let calls: { command: string; args: readonly string[]; cwd: string }[];
let results: ((command: string, args: readonly string[]) => RunResult | undefined)[];

// Each call is answered by the first result that answers it.
const run: Runner = (command, args, { cwd }) => {
  calls.push({ command, args, cwd });
  for (const result of results) {
    const answer = result(command, args);
    if (answer !== undefined) {
      return Promise.resolve(answer);
    }
  }
  return Promise.resolve({ code: 1, stdout: '', stderr: `Unexpected: ${command} ${args.join(' ')}` });
};

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });

function exporter(changed?: () => void): Exporter {
  return new Exporter({
    storage,
    builtin: join(storage, 'standard.json'),
    run,
    docker: () => 'docker',
    ...(changed === undefined ? {} : { changed }),
  });
}

beforeEach(async () => {
  storage = await mkdtemp(join(tmpdir(), 'tessere-exports-'));
  calls = [];
  results = [];
});

afterEach(async () => {
  await rm(storage, { recursive: true, force: true });
});

describe('the export of a tessere command', () => {
  it('runs tessere export components --json in its own folder, once in a session, and keeps what it prints', async () => {
    results.push((command) => (command === '/work/shop/tessere' ? ok(TEXT) : undefined));
    const exports = exporter();
    const exported = await exports.exportOf({ kind: 'command', command: '/work/shop/tessere', origin: 'project' });
    expect(calls).toEqual([{ command: '/work/shop/tessere', args: ['export', 'components', '--json'], cwd: storage }]);
    expect(exported.summary).toEqual({
      distribution: { name: '@acme/tessere', version: '1.4.0' },
      dsl: '1.4.0',
      engines: { js: '@tessere/expression-javascript' },
    });
    expect(await readFile(exported.file, 'utf8')).toBe(TEXT);
    expect(await exports.exportOf({ kind: 'command', command: '/work/shop/tessere', origin: 'project' })).toBe(
      exported,
    );
    expect(calls).toHaveLength(1);
  });

  it('gives the export kept from an earlier session at once, and makes it again in the background', async () => {
    results.push(() => ok(TEXT));
    const source = { kind: 'command', command: '/work/shop/tessere', origin: 'project' } as const;
    const first = await exporter().exportOf(source);

    const newer = JSON.stringify({ ...EXPORT, distribution: { name: '@acme/tessere', version: '1.5.0' } });
    results.unshift(() => ok(newer));
    const changed = jest.fn<() => void>();
    const exports = exporter(changed);
    const kept = await exports.exportOf(source);
    expect(kept.key).toBe(first.key);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(changed).toHaveBeenCalledTimes(1);
    const made = await exports.exportOf(source);
    expect(made.summary.distribution.version).toBe('1.5.0');
    expect(made.key).not.toBe(first.key);
  });

  it('runs the command again before giving its export, once something changed in the session', async () => {
    results.push(() => ok(TEXT));
    const source = { kind: 'command', command: '/work/shop/tessere', origin: 'project' } as const;
    await exporter().exportOf(source);

    const exports = exporter();
    await exports.exportOf(source);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const newer = JSON.stringify({ ...EXPORT, distribution: { name: '@acme/tessere', version: '1.5.0' } });
    results.unshift(() => ok(newer));
    calls = [];
    exports.forget();
    const made = await exports.exportOf(source);
    expect(calls).toHaveLength(1);
    expect(made.summary.distribution.version).toBe('1.5.0');
    expect(await readFile(made.file, 'utf8')).toBe(newer);
  });

  it('says why a command cannot export, and that an older one needs a newer @tessere/distro', async () => {
    // A distribution released before the export group answers as for any
    // command it doesn't have, whether it has tessere components or not.
    results.push((command) =>
      command === '/old/tessere'
        ? { code: 1, stdout: '', stderr: "\u001b[41mUnknown command: 'export'\u001b[0m\n" }
        : { code: null, stdout: '', stderr: 'spawn /missing/tessere ENOENT' },
    );
    const exports = exporter();
    await expect(exports.exportOf({ kind: 'command', command: '/old/tessere', origin: 'path' })).rejects.toThrow(
      new ExportFailure(
        "/old/tessere can't export its distribution: it is older than tessere export components, so its distribution needs a newer @tessere/distro",
      ),
    );
    await expect(exports.exportOf({ kind: 'command', command: '/missing/tessere', origin: 'setting' })).rejects.toThrow(
      "/missing/tessere can't export its distribution: spawn /missing/tessere ENOENT",
    );
  });

  it('refuses what is not an export', async () => {
    results.push((command) => ok(command === '/a/tessere' ? 'Hello' : '{"format": 1}'));
    const exports = exporter();
    await expect(exports.exportOf({ kind: 'command', command: '/a/tessere', origin: 'path' })).rejects.toThrow(
      "What it printed isn't JSON",
    );
    await expect(exports.exportOf({ kind: 'command', command: '/b/tessere', origin: 'path' })).rejects.toThrow(
      "The distribution's export doesn't name the distribution, its DSL and its engines",
    );
  });
});

describe('the export of an image', () => {
  it('runs the image with nothing mounted and no network, once for each image id', async () => {
    results.push((_, args) => (args[0] === 'image' ? ok('sha256:abc\n') : undefined));
    results.push((_, args) => (args[0] === 'run' ? ok(TEXT) : undefined));
    const exported = await exporter().exportOf({ kind: 'image', image: 'acme/tessere:1.4' });
    expect(exported.summary.distribution.name).toBe('@acme/tessere');
    expect(calls.map(({ command, args }) => [command, ...args])).toEqual([
      ['docker', 'image', 'inspect', '--format', '{{.Id}}', 'acme/tessere:1.4'],
      ['docker', 'run', ...DOCKER_RUN_OPTIONS, 'acme/tessere:1.4', 'export', 'components', '--json'],
    ]);
    // A later session finds it kept by the image's id.
    calls = [];
    await exporter().exportOf({ kind: 'image', image: 'acme/tessere:1.4' });
    expect(calls.map(({ args }) => args[0])).toEqual(['image']);
  });

  it('runs the image with no capabilities and nothing written, but not no-new-privileges, which a snap refuses', () => {
    // Docker installed as a snap refuses no-new-privileges, since AppArmor then won't let its confined daemon start
    // the container's program; with no capabilities, a set-user-ID program gains none anyway.
    expect(DOCKER_RUN_OPTIONS).toEqual([
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
    ]);
  });

  it('tells an image that is not on the machine from Docker that cannot be reached, and pulls one', async () => {
    results.push((_, args) =>
      args.includes('acme/missing') && args[0] === 'image'
        ? { code: 1, stdout: '', stderr: 'Error: No such image: acme/missing' }
        : undefined,
    );
    results.push((_, args) => (args[0] === 'pull' ? ok('') : undefined));
    results.push(() => ({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }));
    const exports = exporter();
    await expect(exports.exportOf({ kind: 'image', image: 'acme/missing' })).rejects.toThrow(
      new MissingImage('acme/missing'),
    );
    await expect(exports.exportOf({ kind: 'image', image: 'acme/other' })).rejects.toThrow(
      "Docker can't inspect acme/other: Cannot connect to the Docker daemon",
    );
    await exports.pull('acme/missing');
    expect(calls.at(-1)?.args).toEqual(['pull', 'acme/missing']);
  });

  it('says that an image of an older distribution needs a newer @tessere/distro', async () => {
    results.push((_, args) => (args[0] === 'image' ? ok('sha256:old\n') : undefined));
    results.push((_, args) =>
      args[0] === 'run' ? { code: 1, stdout: '', stderr: "\u001b[41mUnknown command: 'export'\u001b[0m\n" } : undefined,
    );
    await expect(exporter().exportOf({ kind: 'image', image: 'acme/tessere:1.0' })).rejects.toThrow(
      new ExportFailure(
        "The image acme/tessere:1.0 can't export its distribution: it is older than tessere export components, so its distribution needs a newer @tessere/distro",
      ),
    );
  });
});

describe('the Standard Distribution built in', () => {
  it('is read from the extension', async () => {
    await writeFile(join(storage, 'standard.json'), TEXT);
    const exported = await exporter().exportOf({ kind: 'builtin' });
    expect(exported.file).toBe(join(storage, 'standard.json'));
    expect(calls).toEqual([]);
  });
});

describe('warningsOf', () => {
  const summary = summaryOf({ ...EXPORT, dsl: '0.3.1' });

  it('warns about a DSL of another line than the extension’s (VER-007, VER-008)', () => {
    expect(lineOf('0.3.1')).toBe('0.3');
    expect(lineOf('1.4.0')).toBe('1');
    expect(warningsOf(summary, '0.3.9')).toEqual([]);
    expect(warningsOf(summary, undefined)).toEqual([]);
    expect(warningsOf(summary, '0.4.0')).toEqual([
      '@acme/tessere 1.4.0 checks scripts with version 0.3.1 of the DSL, and the editor with version 0.4.0, so they may disagree: tessere validate decides',
    ]);
    expect(warningsOf(summary, '0.4.0', 'acme')).toEqual([
      expect.stringMatching(/so they may disagree: acme validate decides$/),
    ]);
  });

  it('warns about engines whose expressions are not checked in the editor', () => {
    const custom = summaryOf({
      ...EXPORT,
      expressions: { default: 'js', engines: { js: EXPORT.expressions.engines.js, xq: { package: '@acme/xquery' } } },
    });
    expect(warningsOf(custom, '1.4.0')).toEqual([
      "Expressions of the engine 'xq', @acme/xquery, aren't checked in the editor, which doesn't have it: tessere validate checks them",
    ]);
    expect(warningsOf(custom, '1.4.0', 'acme')).toEqual([
      expect.stringMatching(/which doesn't have it: acme validate checks them$/),
    ]);
  });
});
