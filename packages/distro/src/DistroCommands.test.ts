import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import type { Distribution } from '@tessere/runtime';
import { ownVersion } from './Distro';
import { main } from './TessereCli';

// The distro commands of the tessere command, on distributions in folders of
// this package, from which the workspace's @tessere packages are found.

const here = fileURLToPath(new URL('..', import.meta.url));

// The distribution whose command runs the distro commands. They act on the
// folder --dir names, and never load the distribution that runs them, so its
// service definition needn't be there, and isn't.
const tessere: Distribution = {
  name: '@tessere/tessere',
  version: '0.0.0',
  services: join(here, '.tmp', 'nowhere', 'services.yaml'),
};

// A distribution whose command, its bin, is acme (DIST-014).
const acme: Distribution = { ...tessere, name: '@acme/tessere', command: 'acme' };

// What the command writes: its results to stdout, its logs and its errors to
// stderr (CLI-008), without color.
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

// A folder of the test's own, with the package.json of a new distribution.
async function folder(metadata: object = { name: '@acme/tessere', version: '1.0.0' }): Promise<string> {
  await mkdir(join(here, '.tmp'), { recursive: true });
  const dir = await mkdtemp(join(here, '.tmp', 'cli-'));
  dirs.push(dir);
  await writeFile(join(dir, 'package.json'), JSON.stringify(metadata));
  return dir;
}

async function addDependency(dir: string, name: string): Promise<void> {
  const metadata = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  metadata.dependencies[name] = `^${ownVersion().split('.')[0]}`;
  await writeFile(join(dir, 'package.json'), JSON.stringify(metadata));
}

describe('tessere distro', () => {
  it('is a group of the command, listed in its help, that lists its commands (CLI-015)', async () => {
    expect(await main(tessere, ['--help'])).toBe(0);
    expect(output.results.join('\n')).toMatch(
      /^ {2}distro +Sets up a distribution and keeps its services.yaml in step with its package.json: the commands of a distribution's maintainer$/m,
    );
    output.results = [];
    expect(await main(tessere, ['distro'])).toBe(0);
    const help = output.results.join('\n');
    expect(help).toContain('tessere distro <command> [arguments] [options]');
    expect(help).toMatch(/^ {2}init +Sets up a distribution in a package/m);
    expect(help).toMatch(/^ {2}update +Brings services.yaml in step with package.json's dependencies/m);
    expect(help).toMatch(/^ {2}check +Fails if services.yaml isn't in step with package.json/m);
    expect(help).not.toMatch(/^ {2}(?:validate|run|components) /m);
    expect(output.logs).toEqual([]);
    expect(output.errors).toEqual([]);
  });

  it("shows a command's help with --help after it, by the distribution's command, and runs nothing (CLI-012, DIST-014)", async () => {
    expect(await main(tessere, ['distro', 'check', '--help'])).toBe(0);
    const help = output.results.join('\n');
    expect(help).toContain('tessere distro check [arguments] [options]');
    expect(help).toMatch(/-d, --dir +The distribution's folder, which holds its package.json and services.yaml/);
    output.results = [];
    expect(await main(acme, ['distro', 'init', '--help'])).toBe(0);
    expect(output.results.join('\n')).toContain('acme distro init [arguments] [options]');
    expect(output.logs).toEqual([]);
    expect(output.errors).toEqual([]);
  });

  it('refuses a command it does not have, an option without its value, and a command line after --', async () => {
    expect(await main(tessere, ['distro', 'build'])).toBe(1);
    expect(output.errors.at(-1)).toContain("Unknown command: 'distro build'");
    expect(await main(tessere, ['init'])).toBe(1);
    expect(output.errors.at(-1)).toContain("Unknown command: 'init'");
    expect(await main(tessere, ['distro', 'init', '--dir'])).toBe(1);
    expect(output.errors.at(-1)).toContain('Missing or invalid arguments for command: distro init');
    expect(await main(tessere, ['distro', 'check', '--', 'now'])).toBe(1);
    expect(output.errors.at(-1)).toBe(
      "Only run and debug take a command line after --, for an app: distro check doesn't",
    );
    expect(output.results).toEqual([]);
  });

  it("sets up a distribution, says what it wrote and kept, and what comes next, with the new distribution's own command", async () => {
    const dir = await folder();
    expect(await main(tessere, ['distro', 'init', '--dir', dir])).toBe(0);
    expect(output.results).toEqual([
      'Wrote package.json',
      'Wrote bin/tessere.js',
      'Wrote services.yaml',
      'Wrote Dockerfile',
      '',
      'Next:',
      '  npm install                        Installs the packages it depends on',
      '  node bin/tessere.js distro check   Checks that services.yaml loads',
      "  node bin/tessere.js --version      Runs the distribution's tessere command",
      '',
      'To offer a component, install it with npm install <package>, then run node bin/tessere.js distro update.',
    ]);
    expect(await main(tessere, ['distro', 'init', '-d', dir])).toBe(0);
    expect(output.logs.join('')).toContain('Kept services.yaml, which was there already');
  });

  it("names the bin of the distribution it sets up in what comes next, whichever command runs it, and says that it changed the package's type", async () => {
    const dir = await folder({
      name: '@acme/tessere',
      version: '1.0.0',
      type: 'commonjs',
      bin: { acme: 'bin/acme.js' },
    });
    expect(await main(tessere, ['distro', 'init', '--dir', dir])).toBe(0);
    expect(output.results).toContain(
      'Changed "type" in package.json from commonjs to module, since bin/acme.js is an ES module',
    );
    expect(output.results.slice(-5)).toEqual([
      '  npm install                     Installs the packages it depends on',
      '  node bin/acme.js distro check   Checks that services.yaml loads',
      "  node bin/acme.js --version      Runs the distribution's acme command",
      '',
      'To offer a component, install it with npm install <package>, then run node bin/acme.js distro update.',
    ]);

    output.results = [];
    expect(await main(tessere, ['distro', 'init', '--dir', dir])).toBe(0);
    expect(output.results.join('\n')).not.toContain('Changed');
  });

  it('updates services.yaml, and says what changed or that nothing had to', async () => {
    const dir = await folder();
    await main(tessere, ['distro', 'init', '--dir', dir]);
    output.results = [];
    expect(await main(tessere, ['distro', 'update', '--dir', dir])).toBe(0);
    expect(output.results).toEqual(['services.yaml is up to date']);

    await addDependency(dir, '@tessere/listener-http');
    output.results = [];
    expect(await main(tessere, ['distro', 'update', '--dir', dir])).toBe(0);
    expect(output.results).toEqual(['Updated services.yaml:', '  + component @tessere/listener-http']);
  });

  it("fails a check when services.yaml is not in step, naming the changes and update by the distribution's command (DIST-014), and passes one when it is", async () => {
    const dir = await folder();
    await main(tessere, ['distro', 'init', '--dir', dir]);
    await addDependency(dir, '@tessere/listener-http');
    expect(await main(tessere, ['distro', 'check', '--dir', dir])).toBe(1);
    expect(await main(acme, ['distro', 'check', '--dir', dir])).toBe(1);
    expect(output.errors).toEqual([
      'services.yaml is not in step with package.json. tessere distro update would make these changes:',
      '  + component @tessere/listener-http',
      'services.yaml is not in step with package.json. acme distro update would make these changes:',
      '  + component @tessere/listener-http',
    ]);
    await main(tessere, ['distro', 'update', '--dir', dir]);
    output.results = [];
    expect(await main(tessere, ['distro', 'check', '--dir', dir, '--quiet'])).toBe(0);
    expect(output.results).toEqual([]);
  });

  it('widens the ranges npm install writes within major 0, and says to run npm install; check fails on them', async () => {
    const dir = await folder();
    await main(tessere, ['distro', 'init', '--dir', dir]);
    const metadata = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    metadata.dependencies['@tessere/service'] = '^0.4.2';
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata));
    expect(await main(acme, ['distro', 'check', '--dir', dir])).toBe(1);
    expect(output.errors).toEqual([
      'These ranges of package.json admit only one minor of major 0, as npm install writes them. acme distro update would widen them:',
      '  @tessere/service: ^0.4.2 → >=0.4.2 <1.0.0',
    ]);
    output.results = [];
    expect(await main(tessere, ['distro', 'update', '--dir', dir])).toBe(0);
    expect(output.results).toEqual([
      'services.yaml is up to date',
      'Widened the ranges of package.json to every later release of major 0:',
      '  @tessere/service: ^0.4.2 → >=0.4.2 <1.0.0',
      'Run npm install to bring package-lock.json in step.',
    ]);
    output.results = [];
    expect(await main(tessere, ['distro', 'check', '--dir', dir])).toBe(0);
    expect(output.results).toEqual(['services.yaml is up to date']);
  });

  it('writes warnings to stderr, and fails with the reason when it cannot go on', async () => {
    const dir = await folder();
    await main(tessere, ['distro', 'init', '--dir', dir]);
    const metadata = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
    metadata.devDependencies = { '@tessere/listener-http': `^${ownVersion().split('.')[0]}` };
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata));
    expect(await main(tessere, ['distro', 'check', '--dir', dir])).toBe(0);
    expect(output.logs.join('')).toContain("Warning @tessere/listener-http is a devDependency, so it isn't wired");

    await addDependency(dir, '@acme/nope');
    expect(await main(tessere, ['distro', 'update', '--dir', dir])).toBe(1);
    expect(output.errors).toEqual(["These dependencies aren't installed: @acme/nope. Run npm install first"]);

    const empty = await folder();
    output.errors = [];
    expect(await main(acme, ['distro', 'update', '--dir', empty])).toBe(1);
    expect(output.errors).toEqual([`There is no services.yaml in ${empty}: run acme distro init first`]);
  });

  it('works on the working folder by default, and reads no .env file there, as it runs no script', async () => {
    const dir = await folder();
    await writeFile(join(dir, '.env'), 'TESSERE_DISTRO_FROM_FILE=from the file\n');
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(tessere, ['distro', 'init'])).toBe(0);
      expect(await main(tessere, ['distro', 'update'])).toBe(0);
      expect(await main(tessere, ['distro', 'check'])).toBe(0);
    } finally {
      process.chdir(cwd);
    }
    expect(output.results).toContain('Wrote services.yaml');
    expect(process.env.TESSERE_DISTRO_FROM_FILE).toBeUndefined();
  });

  it('never loads the distribution whose command runs it', async () => {
    const create = jest.spyOn(Runtime, 'create');
    const exported = jest.spyOn(Runtime, 'export');
    const dir = await folder();
    expect(await main(tessere, ['distro', 'init', '--dir', dir])).toBe(0);
    expect(await main(tessere, ['distro', 'update', '--dir', dir])).toBe(0);
    expect(await main(tessere, ['distro', 'check', '--dir', dir])).toBe(0);
    expect(create).not.toHaveBeenCalled();
    expect(exported).not.toHaveBeenCalled();
  });
});
