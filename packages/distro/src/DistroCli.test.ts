import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { main } from './DistroCli';
import { ownVersion } from './Distro';

// The tessere-distro command, on distributions in folders of this package,
// from which the workspace's @tessere packages are found.

const here = fileURLToPath(new URL('..', import.meta.url));
const output = { results: [] as string[], logs: [] as string[], errors: [] as string[] };
const dirs: string[] = [];

function text(args: unknown[]): string {
  return stripVTControlCharacters(args.map(String).join(' '));
}

beforeEach(() => {
  output.results = [];
  output.logs = [];
  output.errors = [];
  jest.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    output.results.push(text(args));
  });
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    output.errors.push(text(args));
  });
  jest.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    output.logs.push(text([chunk]));
    const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    done?.();
    return true;
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function folder(): Promise<string> {
  await mkdir(join(here, '.tmp'), { recursive: true });
  const dir = await mkdtemp(join(here, '.tmp', 'cli-'));
  dirs.push(dir);
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@acme/tessere', version: '1.0.0' }));
  return dir;
}

async function addDependency(dir: string, name: string): Promise<void> {
  const metadata = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  metadata.dependencies[name] = `^${ownVersion().split('.')[0]}`;
  await writeFile(join(dir, 'package.json'), JSON.stringify(metadata));
}

describe('the tessere-distro command', () => {
  it('shows its version, and its help when asked or given nothing', async () => {
    expect(await main(['--version'])).toBe(0);
    expect(output.results).toEqual([`@tessere/distro ${ownVersion()}`]);
    expect(await main([])).toBe(0);
    expect(await main(['-h'])).toBe(0);
    const help = output.results.join('\n');
    for (const command of ['init', 'update', 'check', '--dir']) {
      expect(help).toContain(command);
    }
  });

  it("shows a command's help with --help after it, and runs nothing (CLI-012)", async () => {
    expect(await main(['check', '--help'])).toBe(0);
    const help = output.results.join('\n');
    expect(help).toContain('tessere-distro check [arguments] [options]');
    expect(help).toContain('--dir');
    expect(help).not.toContain('Available commands:');
    expect(output.logs).toEqual([]);
    expect(output.errors).toEqual([]);
  });

  it('refuses a command it does not have', async () => {
    expect(await main(['build'])).toBe(1);
    expect(output.errors).toEqual([expect.stringContaining("Unknown command: 'build'")]);
    expect(await main(['init', '--dir'])).toBe(1);
    expect(output.errors.at(-1)).toContain('Missing or invalid arguments for command: init');
  });

  it('sets up a distribution, says what it wrote and kept, and what comes next', async () => {
    const dir = await folder();
    expect(await main(['init', '--dir', dir])).toBe(0);
    expect(output.results.slice(0, 4)).toEqual([
      'Wrote package.json',
      'Wrote bin/tessere.js',
      'Wrote services.yaml',
      'Wrote Dockerfile',
    ]);
    expect(output.results.join('\n')).toContain('npx tessere-distro update');
    expect(await main(['init', '-d', dir])).toBe(0);
    expect(output.logs.join('')).toContain('Kept services.yaml, which was there already');
  });

  it("says that it changed the package's type, and names the distribution's own command in what comes next", async () => {
    const dir = await folder();
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: '@acme/tessere', version: '1.0.0', type: 'commonjs', bin: { acme: 'bin/acme.js' } }),
    );
    expect(await main(['init', '--dir', dir])).toBe(0);
    expect(output.results).toContain(
      'Changed "type" in package.json from commonjs to module, since bin/acme.js is an ES module',
    );
    expect(output.results).toContain("  node bin/acme.js --version   Runs the distribution's acme command");

    output.results = [];
    expect(await main(['init', '--dir', dir])).toBe(0);
    expect(output.results.join('\n')).not.toContain('Changed');
  });

  it('updates services.yaml, and says what changed or that nothing had to', async () => {
    const dir = await folder();
    await main(['init', '--dir', dir]);
    output.results = [];
    expect(await main(['update', '--dir', dir])).toBe(0);
    expect(output.results).toEqual(['services.yaml is up to date']);

    await addDependency(dir, '@tessere/listener-http');
    output.results = [];
    expect(await main(['update', '--dir', dir])).toBe(0);
    expect(output.results).toEqual(['Updated services.yaml:', '  + component @tessere/listener-http']);
  });

  it('fails a check when services.yaml is not in step, naming the changes, and passes one when it is', async () => {
    const dir = await folder();
    await main(['init', '--dir', dir]);
    await addDependency(dir, '@tessere/listener-http');
    expect(await main(['check', '--dir', dir])).toBe(1);
    expect(output.errors).toEqual([
      'services.yaml is not in step with package.json. tessere-distro update would make these changes:',
      '  + component @tessere/listener-http',
    ]);
    await main(['update', '--dir', dir]);
    output.results = [];
    expect(await main(['check', '--dir', dir, '--quiet'])).toBe(0);
    expect(output.results).toEqual([]);
  });

  it('widens the ranges npm install writes within major 0, and says to run npm install; check fails on them', async () => {
    const dir = await folder();
    await main(['init', '--dir', dir]);
    const metadata = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    metadata.dependencies['@tessere/service'] = '^0.4.2';
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata));
    expect(await main(['check', '--dir', dir])).toBe(1);
    expect(output.errors).toEqual([
      'These ranges of package.json admit only one minor of major 0, as npm install writes them. tessere-distro update would widen them:',
      '  @tessere/service: ^0.4.2 → >=0.4.2 <1.0.0',
    ]);
    output.results = [];
    expect(await main(['update', '--dir', dir])).toBe(0);
    expect(output.results).toEqual([
      'services.yaml is up to date',
      'Widened the ranges of package.json to every later release of major 0:',
      '  @tessere/service: ^0.4.2 → >=0.4.2 <1.0.0',
      'Run npm install to bring package-lock.json in step.',
    ]);
    output.results = [];
    expect(await main(['check', '--dir', dir])).toBe(0);
    expect(output.results).toEqual(['services.yaml is up to date']);
  });

  it('writes warnings to stderr, and fails with the reason when it cannot go on', async () => {
    const dir = await folder();
    await main(['init', '--dir', dir]);
    const metadata = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
    metadata.devDependencies = { '@tessere/listener-http': `^${ownVersion().split('.')[0]}` };
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata));
    expect(await main(['check', '--dir', dir])).toBe(0);
    expect(output.logs.join('')).toContain("Warning @tessere/listener-http is a devDependency, so it isn't wired");

    await addDependency(dir, '@acme/nope');
    expect(await main(['update', '--dir', dir])).toBe(1);
    expect(output.errors).toEqual(["These dependencies aren't installed: @acme/nope. Run npm install first"]);
  });

  it('works on the working folder by default', async () => {
    const dir = await folder();
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(['init'])).toBe(0);
      expect(await main(['check'])).toBe(0);
    } finally {
      process.chdir(cwd);
    }
  });
});
