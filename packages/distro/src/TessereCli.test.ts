import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Distribution } from '@tessere/runtime';
import { main } from './TessereCli';

// The `tessere` command, run as a distribution's bin runs it, with scripts of
// the tests' own, written to a directory of their own (NFR-018).

// The distribution the tests run scripts on: their own, test/services.yaml,
// with only the components they use.
const distribution: Distribution = {
  name: '@tessere/test-distribution',
  version: '0.0.0',
  services: fileURLToPath(new URL('../test/services.yaml', import.meta.url)),
};

// What the command writes: its results to stdout, its logs and its errors
// to stderr (CLI-008), without color.
const output = { results: [] as string[], logs: [] as string[], errors: [] as string[] };
const dirs: string[] = [];
const environment = { ...process.env };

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
  // Keeps the system log, on stdout, out of the test output.
  process.env.LOG_LEVEL = 'fatal';
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(environment, name)) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete process.env[name];
    }
  }
  Object.assign(process.env, environment);
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// Writes `files`, at their paths relative to it, to a directory of the
// test's own, and gives the directory.
async function writeProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-cli-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// A route that answers with a greeting from a workflow, on the port PORT
// gives.
const HELLO = `Project
  title = "Hello"

  Config
    port = %env(PORT, "8080")%
    greeting = %env(GREETING, "Hello")%

  HttpListener(api)
    Config
      port = {{ config.port }}
    Routes
      Route(hello)
        method = "POST"
        path = "/hello"
        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}
            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string
    Result
      message: string
    Steps
      DataStep(message)
        resolver = {{ ({ message: \`\${config.greeting}, \${params.name}!\` }) }}
`;

// A block of a type the distribution doesn't have.
const BROKEN = `Project
  title = "Broken"

  Nonsense(thing)
    value = 1
`;

const TESTS = `TestSuite
  description = "Greetings"

  Test(ada)
    Workflow(@greet)
      params
        name = "Ada"
    Expect
      result
        message = "Hello, Ada!"
`;

describe('the tessere command', () => {
  it('shows the name and version of its distribution (DIST-004)', async () => {
    expect(await main(distribution, ['--version'])).toBe(0);
    expect(await main(distribution, ['-v'])).toBe(0);
    expect(output.results).toEqual(['@tessere/test-distribution 0.0.0', '@tessere/test-distribution 0.0.0']);
  });

  it('shows its help, with the distribution in its banner, when asked or given nothing', async () => {
    expect(await main(distribution, [])).toBe(0);
    expect(await main(distribution, ['--help'])).toBe(0);
    const help = output.results.join('\n');
    expect(help).toContain('@tessere/test-distribution version 0.0.0');
    expect(help).toContain('tessere <command> [arguments] [options]');
    for (const command of ['validate', 'run', 'bundle', 'test', '--version', '--help']) {
      expect(help).toContain(command);
    }
    expect(output.errors).toEqual([]);
  });

  it('refuses a command it does not have, and one without its arguments', async () => {
    expect(await main(distribution, ['launch'])).toBe(1);
    expect(output.errors).toEqual([expect.stringContaining("Unknown command: 'launch'")]);
    expect(await main(distribution, ['validate'])).toBe(1);
    expect(output.errors.at(-1)).toContain('Missing or invalid arguments for command: validate');
    // Help shown for a mistake is not a result.
    expect(output.results).toEqual([]);
  });

  it('validates a script, and fails for one with errors', async () => {
    const dir = await writeProject({ 'index.tess': HELLO, 'broken.tess': BROKEN });
    expect(await main(distribution, ['validate', '--script', join(dir, 'index.tess')])).toBe(0);
    expect(output.results).toEqual([`${join(dir, 'index.tess')} is valid`]);

    expect(await main(distribution, ['validate', '--script', join(dir, 'broken.tess')])).toBe(1);
    expect(output.errors.join('\n')).toContain('Nonsense');
  });

  it('writes only errors when quiet', async () => {
    const dir = await writeProject({ 'index.tess': HELLO, 'broken.tess': BROKEN });
    expect(await main(distribution, ['validate', '--script', join(dir, 'index.tess'), '--quiet'])).toBe(0);
    expect(output.results).toEqual([]);
    expect(await main(distribution, ['-q', 'validate', '--script', join(dir, 'broken.tess')])).toBe(1);
    expect(output.errors).not.toEqual([]);
  });

  it('bundles a script, but not one with errors', async () => {
    const dir = await writeProject({ 'index.tess': HELLO, 'broken.tess': BROKEN });
    const target = join(dir, 'dist/');
    expect(await main(distribution, ['bundle', '--script', join(dir, 'index.tess'), '--target', target])).toBe(0);
    expect(output.results).toEqual([`Bundled ${join(dir, 'index.tess')} into ${join(target, 'index.tess')}`]);
    expect(await readFile(join(target, 'index.tess'), 'utf8')).toContain('HttpListener(api)');

    expect(await main(distribution, ['bundle', '--script', join(dir, 'broken.tess'), '--target', target])).toBe(1);
  });

  it('refuses to bundle a script over one of its own files', async () => {
    const dir = await writeProject({ 'index.tess': HELLO });
    const script = join(dir, 'index.tess');
    expect(await main(distribution, ['bundle', '--script', script, '--target', script])).toBe(1);
    expect(output.errors).toEqual([`The target ${script} is one of the script's own files`]);
  });

  it("runs a script's tests, and fails when one fails", async () => {
    const passing = await writeProject({ 'index.tess': HELLO, 'index.test.tess': TESTS });
    expect(await main(distribution, ['test', '--path', passing])).toBe(0);
    expect(output.results.join('\n')).toContain('ada');

    const failing = await writeProject({
      'index.tess': HELLO,
      'index.test.tess': TESTS.replace('"Hello, Ada!"', '"Goodbye, Ada!"'),
    });
    expect(await main(distribution, ['test', '--path', failing])).toBe(1);
  });

  it('fails when there are no tests to run', async () => {
    const empty = await writeProject({ 'index.tess': HELLO });
    expect(await main(distribution, ['test', '--path', empty])).toBe(1);
    expect(output.errors).toEqual([`No test files in ${empty}`]);

    const dir = await writeProject({ 'index.tess': HELLO, 'index.test.tess': TESTS });
    expect(await main(distribution, ['test', '--path', dir, '--only', 'grace, '])).toBe(1);
    expect(output.errors.at(-1)).toBe(`No test files with the tests grace in ${dir}`);
  });

  it('runs no tests of a script with errors', async () => {
    const dir = await writeProject({ 'index.tess': BROKEN, 'index.test.tess': TESTS });
    expect(await main(distribution, ['test', '--path', dir, '--script', join(dir, 'index.tess')])).toBe(1);
    expect(output.errors.join('\n')).toContain('Nonsense');
  });

  it('runs a service until it receives SIGTERM, then stops it', async () => {
    const dir = await writeProject({ 'index.tess': HELLO });
    const port = await freePort();
    process.env.PORT = String(port);
    const listeners = process.listenerCount('SIGTERM');
    const running = main(distribution, ['run', '--script', join(dir, 'index.tess')]);

    // Once it waits for a signal, the service answers.
    while (process.listenerCount('SIGTERM') === listeners) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const response = await fetch(`http://127.0.0.1:${String(port)}/hello`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada' }),
    });
    expect(await response.json()).toEqual({ message: 'Hello, Ada!' });

    process.emit('SIGTERM', 'SIGTERM');
    expect(await running).toBe(0);
    expect(output.logs.join('')).toContain('Received SIGTERM, stopping');
    expect(process.listenerCount('SIGTERM')).toBe(listeners);
  });

  it('does not run a script with errors', async () => {
    const dir = await writeProject({ 'index.tess': BROKEN });
    expect(await main(distribution, ['run', '--script', join(dir, 'index.tess')])).toBe(1);
    expect(output.errors.join('\n')).toContain('Nonsense');
  });

  it('fails with the reason when its distribution cannot be loaded', async () => {
    const dir = await writeProject({ 'index.tess': HELLO });
    const missing = { ...distribution, services: join(dir, 'services.yaml') };
    expect(await main(missing, ['validate', '--script', join(dir, 'index.tess')])).toBe(1);
    expect(output.errors.join('\n')).toContain('services.yaml');
  });

  it('sets the variables of a .env file in the working folder that are not set already', async () => {
    const dir = await writeProject({
      'index.tess': HELLO,
      '.env': 'TESSERE_CLI_FROM_FILE=from the file\nTESSERE_CLI_SET=from the file\n',
    });
    process.env.TESSERE_CLI_SET = 'already set';
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(distribution, ['validate', '--script', 'index.tess'])).toBe(0);
    } finally {
      process.chdir(cwd);
    }
    expect(process.env.TESSERE_CLI_FROM_FILE).toBe('from the file');
    expect(process.env.TESSERE_CLI_SET).toBe('already set');
  });
});
