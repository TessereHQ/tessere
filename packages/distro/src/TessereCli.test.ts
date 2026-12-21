import cluster from 'node:cluster';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { encode, MessageReader } from '@tessere/debugger-dap';
import type { Response as DapResponse } from '@tessere/debugger-dap';
import type { ManifestType } from '@tessere/manifest';
import { Runtime } from '@tessere/runtime';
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

// The tests' own distribution of apps, whose bin is tessere-test.
const apps: Distribution = {
  name: '@tessere/test-apps',
  version: '0.0.0',
  command: 'tessere-test',
  services: fileURLToPath(new URL('../test/app.yaml', import.meta.url)),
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

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

// Runs `body` again, up to three times in all, while it fails because a port
// it took from freePort() was taken before the command listened on it
// (EADDRINUSE), which the error says, or the command's errors. The command
// stops when it can't listen, so a failed attempt leaves nothing running.
// For a test that can't hand its start to onFreePort(), since it only learns
// that the port was taken once a debugger has let the service start.
async function whilePortTaken(body: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await body();
      return;
    } catch (error) {
      if (attempt === 3 || !(portTaken(error) || output.errors.some((line) => line.includes('EADDRINUSE')))) {
        throw error;
      }
      output.results = [];
      output.logs = [];
      output.errors = [];
    }
  }
}

// A route that answers with a greeting from a workflow, on the port PORT
// gives.
const HELLO = `Service
  name = "Hello"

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
const BROKEN = `Service
  name = "Broken"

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
    for (const command of ['validate', 'run', 'debug', 'bundle', 'test', 'export', '--version', '--help']) {
      expect(help).toContain(command);
    }
    expect(help).not.toMatch(/^ {2}(?:components|skills?) /m);
    expect(output.errors).toEqual([]);
  });

  it('lists the commands of export when given it alone, or with --help (CLI-015)', async () => {
    expect(await main(distribution, ['export'])).toBe(0);
    const help = output.results.join('\n');
    output.results = [];
    expect(await main(distribution, ['export', '--help'])).toBe(0);
    expect(output.results.join('\n')).toBe(help);
    expect(help).toContain('tessere export <command> [arguments] [options]');
    expect(help).toMatch(/^ {2}components +Lists the types scripts can use/m);
    expect(help).toMatch(/^ {2}skills +Writes a skill from which a coding agent learns/m);
    expect(help).not.toMatch(/^ {2}(?:validate|run|test) /m);
    expect(output.logs).toEqual([]);
    expect(output.errors).toEqual([]);
  });

  it('shows the help of a command of export by its path', async () => {
    expect(await main(distribution, ['export', 'skills', '--help'])).toBe(0);
    const help = output.results.join('\n');
    expect(help).toContain('export skills --target .claude/skills/tessere');
    expect(help).toContain('tessere export skills [arguments] [options]');
    output.results = [];
    expect(await main(apps, ['export', 'components', '--help'])).toBe(0);
    expect(output.results.join('\n')).toContain('tessere-test export components [arguments] [options]');
    expect(output.errors).toEqual([]);
  });

  it("shows a command's help with --help after it, and runs nothing (CLI-012)", async () => {
    expect(await main(distribution, ['run', '--help'])).toBe(0);
    const help = output.results.join('\n');
    expect(help).toContain('tessere run [arguments] [options]');
    expect(help).toContain('--workers');
    expect(output.logs).toEqual([]);
    expect(output.errors).toEqual([]);
  });

  it("shows the distribution by the name its service definition gives it, instead of its package's (DIST-011)", async () => {
    const titled: Distribution = { ...distribution, title: 'Test Distribution' };
    expect(await main(titled, ['--version'])).toBe(0);
    expect(await main(titled, ['--help'])).toBe(0);
    const [version, help = ''] = output.results;
    expect(version).toBe('Test Distribution 0.0.0');
    expect(help).toContain('Test Distribution version 0.0.0');
    expect(help).not.toContain('@tessere/test-distribution');
  });

  it('refuses a command it does not have, and one without its arguments', async () => {
    expect(await main(distribution, ['launch'])).toBe(1);
    expect(output.errors).toEqual([expect.stringContaining("Unknown command: 'launch'")]);
    expect(await main(distribution, ['validate'])).toBe(1);
    expect(output.errors.at(-1)).toContain('Missing or invalid arguments for command: validate');
    expect(await main(distribution, ['export', 'skills'])).toBe(1);
    expect(output.errors.at(-1)).toContain('Missing or invalid arguments for command: export skills');
    expect(output.logs.join('')).toContain('--target .claude/skills/tessere');
    expect(await main(distribution, ['export', 'skill'])).toBe(1);
    expect(output.errors.at(-1)).toContain("Unknown command: 'export skill'");
    // Help shown for a mistake is not a result.
    expect(output.results).toEqual([]);
  });

  it('has no components or skill of its own: they are export components and export skills', async () => {
    const dir = await writeProject({});
    for (const line of [['components'], ['components', '--json'], ['skill', '--target', join(dir, 'skills/tessere')]]) {
      expect(await main(distribution, line)).toBe(1);
      expect(output.errors.at(-1)).toContain(`Unknown command: '${line[0] ?? ''}'`);
    }
    expect(output.results).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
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
    const listeners = process.listenerCount('SIGTERM');
    const [port, { running }] = await onFreePort(async (port) => {
      process.env.PORT = String(port);
      const started = { running: main(distribution, ['run', '--script', join(dir, 'index.tess')]), ended: false };
      void started.running.finally(() => {
        started.ended = true;
      });
      // Once it waits for a signal, the service answers.
      await until(() => started.ended || process.listenerCount('SIGTERM') > listeners);
      if (started.ended) {
        throw new Error(`The service did not start: ${output.errors.join('\n')}`);
      }
      return started;
    });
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

  it("says that it can't read a script, naming it in full, rather than that an import failed (DSL-131)", async () => {
    const dir = await writeProject({ 'index.tess': HELLO, 'index.test.tess': TESTS });
    const script = join(dir, 'src/index.tess');
    // A relative path is named as it resolves from the working folder, which
    // shows where it leads.
    const given = relative(process.cwd(), script);
    for (const args of [
      ['validate', '--script', given],
      ['run', '--script', given],
      ['bundle', '--script', given, '--target', join(dir, 'dist/')],
      ['test', '--path', dir, '--script', given],
    ]) {
      output.errors = [];
      expect(await main(distribution, args)).toBe(1);
      expect(output.errors).toEqual([
        `error DSL_SCRIPT_NOT_FOUND: Cannot read the script ${script}: no such file or directory`,
      ]);
    }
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

  it('reads no .env file for export components, which describes the distribution alone', async () => {
    // export skills reads none either, as the tests of the skill check.
    const dir = await writeProject({ '.env': 'TESSERE_CLI_FROM_FILE=from the file\n' });
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(distribution, ['export', 'components'])).toBe(0);
      expect(await main(distribution, ['export', 'components', '--json'])).toBe(0);
      expect(await main(distribution, ['export', 'components', '--type', 'HttpListener'])).toBe(0);
    } finally {
      process.chdir(cwd);
    }
    expect(process.env.TESSERE_CLI_FROM_FILE).toBeUndefined();
  });
});

// A route that answers with the worker that handled the request, and the
// process it runs in, on the port PORT gives.
// A debugger of the test's own, which speaks the Debug Adapter Protocol to
// the debug session of `tessere debug`.
class Debugger {
  private seq = 0;
  private readonly reader = new MessageReader();
  private readonly waiting = new Map<
    number,
    { resolve: (response: DapResponse) => void; reject: (error: Error) => void }
  >();
  private readonly unread: { name: string; body: Record<string, unknown> }[] = [];
  private readonly listening: { name: string; resolve: (body: Record<string, unknown>) => void }[] = [];

  private constructor(private readonly socket: Socket) {
    // A request the session never answers fails when the connection ends,
    // rather than leaving the test to time out, such as when what listened
    // on the port wasn't the session.
    socket.on('close', () => {
      for (const { reject } of this.waiting.values()) {
        reject(new Error('The connection to the debug session ended before it answered'));
      }
      this.waiting.clear();
    });
    socket.on('data', (chunk: Buffer) => {
      for (const message of this.reader.push(chunk)) {
        if (message.type === 'response') {
          this.waiting.get(message.request_seq)?.resolve(message);
          this.waiting.delete(message.request_seq);
        } else if (message.type === 'event') {
          const event = { name: message.event, body: (message.body ?? {}) as Record<string, unknown> };
          const index = this.listening.findIndex(({ name }) => name === event.name);
          const [listener] = index === -1 ? [] : this.listening.splice(index, 1);
          if (listener === undefined) {
            this.unread.push(event);
          } else {
            listener.resolve(event.body);
          }
        }
      }
    });
  }

  /** The body of the next event of a name, of those not read yet. */
  event(name: string): Promise<Record<string, unknown>> {
    const index = this.unread.findIndex((event) => event.name === name);
    const [event] = index === -1 ? [] : this.unread.splice(index, 1);
    if (event !== undefined) {
      return Promise.resolve(event.body);
    }
    return new Promise((resolve) => this.listening.push({ name, resolve }));
  }

  // Connects once the session listens, which it does once the service is built.
  static async attach(port: number): Promise<Debugger> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await new Promise<Debugger>((resolve, reject) => {
          const socket = connect(port, '127.0.0.1', () => {
            resolve(new Debugger(socket));
          });
          socket.once('error', reject);
        });
      } catch (error) {
        if (attempt === 250) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  }

  request(command: string, args: unknown = {}): Promise<DapResponse> {
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiting.set(seq, { resolve, reject });
      this.socket.write(encode({ seq, type: 'request', command, arguments: args }));
    });
  }

  close(): void {
    this.socket.destroy();
  }
}

describe('tessere run and debug of an app (CLI-002, CLI-005)', () => {
  const GREETER = `App
  name = "Greeter"
  command = "greet"
  version = "1.0.0"

  Command(hello)
    description = "Says hello"

    Arguments
      Argument(name)
        description = "Who to greet"

    Workflow(@greet)
      params
        name = {{ command.arguments.name }}

    Outputs
      Output(stranger)
        condition = {{ command.arguments.name === "Mallory" }}
        stderr = "I don't know you"
        exitCode = 3
      Output(text)
        stdout = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string
    Result
      message: string
    Steps
      DataStep(message)
        resolver = {{ ({ message: \`Hello, \${params.name}!\` }) }}
`;

  // What the app writes to stdout, which it writes to the process's own.
  let stdout: string[];

  beforeEach(() => {
    stdout = [];
    jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout.push(text([chunk]));
      return true;
    });
  });

  async function greeter(): Promise<string> {
    return join(await writeProject({ 'greet.tess': GREETER }), 'greet.tess');
  }

  it('runs an app once with the command line after --, and exits with its exit code', async () => {
    const script = await greeter();
    expect(await main(apps, ['run', '--script', script, '--', 'hello', '--name', 'Ann'])).toBe(0);
    expect(stdout).toEqual(['Hello, Ann!\n']);
    expect(await main(apps, ['run', '--script', script, '--', 'hello', '--name', 'Mallory'])).toBe(3);
    expect(output.logs).toContain("I don't know you\n");
    // After --, -v is the app's, not the command's.
    stdout = [];
    expect(await main(apps, ['run', '--script', script, '--', '-v'])).toBe(0);
    expect(stdout).toEqual(['Greeter 1.0.0\n']);
    // Without a line, the app shows its help.
    stdout = [];
    expect(await main(apps, ['run', '--script', script])).toBe(0);
    expect(stdout.join('')).toContain('Usage:\n  greet <command> [arguments] [options]');
  });

  it("exits with 1 for a line the app can't read, and for a script with errors", async () => {
    const script = await greeter();
    expect(await main(apps, ['run', '--script', script, '--', 'hello'])).toBe(1);
    expect(output.logs.join('')).toContain('Missing or invalid arguments for command: hello');
    const broken = join(
      await writeProject({ 'broken.tess': GREETER.replace('  version = "1.0.0"\n', '') }),
      'broken.tess',
    );
    expect(await main(apps, ['run', '--script', broken, '--', 'hello', '--name', 'Ann'])).toBe(1);
    expect(output.errors.join('\n')).toContain('version');
    expect(stdout).toEqual([]);
  });

  it('refuses --workers and --watch for an app, which runs once', async () => {
    const script = await greeter();
    expect(await main(apps, ['run', '--script', script, '--workers', '2', '--', 'hello', '--name', 'Ann'])).toBe(1);
    expect(await main(apps, ['run', '--script', script, '--watch'])).toBe(1);
    expect(output.errors).toEqual([
      '--workers is for services: the script describes an app, which runs once, in this process',
      '--watch is for services: the script describes an app, which runs once, in this process',
    ]);
    expect(stdout).toEqual([]);
  });

  it('refuses a command line after -- for a service, and for the commands that run no app', async () => {
    const service = join(await writeProject({ 'hello.tess': HELLO }), 'hello.tess');
    expect(await main(distribution, ['run', '--script', service, '--', 'hello'])).toBe(1);
    expect(await main(distribution, ['debug', '--script', service, '--', 'hello'])).toBe(1);
    expect(await main(apps, ['validate', '--script', service, '--', 'hello'])).toBe(1);
    expect(output.errors).toEqual([
      'The script describes a service, which takes no command line: leave out what follows -- after run',
      'The script describes a service, which takes no command line: leave out what follows -- after debug',
      "Only run and debug take a command line after --, for an app: validate doesn't",
    ]);
  });

  it("names the command after the distribution's bin in its help (DIST-014)", async () => {
    expect(await main(apps, ['--help'])).toBe(0);
    expect(output.results.join('\n')).toContain('Usage:\n  tessere-test <command> [arguments] [options]');
    expect(output.results.join('\n')).toContain(
      'Starts the service a script describes, or runs the app it describes once, with the command line after --',
    );
  });

  it('debugs an app: runs it once in debug mode, with the line after --', async () => {
    const script = await greeter();
    expect(
      await main(apps, ['debug', '--script', script, '--debug-port', '0', '--no-wait', '--', 'hello', '--name', 'Ann']),
    ).toBe(0);
    expect(stdout).toEqual(['Hello, Ann!\n']);
  });
});

describe('tessere debug (CLI-005)', () => {
  function greet(port: number): Promise<Response> {
    return fetch(`http://127.0.0.1:${String(port)}/hello`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada' }),
    });
  }

  // Starts `tessere debug` on HELLO, with the service's port and the debug
  // session's free, and the environment it is given.
  async function debug(args: string[], env: Record<string, string> = {}) {
    const dir = await writeProject({ 'index.tess': HELLO });
    const port = await freePort();
    const debugPort = await freePort();
    Object.assign(process.env, { PORT: String(port), ...env });
    const state = { ended: false };
    const running = main(distribution, [
      'debug',
      '--script',
      join(dir, 'index.tess'),
      '--debug-port',
      String(debugPort),
      ...args,
    ]);
    void running.finally(() => {
      state.ended = true;
    });
    // Once the service answers, its listeners have started.
    const started = async () => {
      await until(
        async () =>
          state.ended ||
          (await greet(port).then(
            () => true,
            () => false,
          )),
      );
      if (state.ended) {
        throw new Error(`The service did not start: ${output.errors.join('\n')}`);
      }
    };
    return { port, debugPort, running, started };
  }

  it('waits for a debugger to set its breakpoints before its listeners start, and stops when the debugger stops it', () =>
    whilePortTaken(async () => {
      const { port, debugPort, running, started } = await debug([]);
      const client = await Debugger.attach(debugPort);
      expect((await client.request('initialize', { adapterID: 'tessere' })).success).toBe(true);
      expect((await client.request('launch')).success).toBe(true);
      // Nothing answers on the service's port until the debugger is ready.
      await expect(greet(port)).rejects.toThrow();
      expect((await client.request('configurationDone')).success).toBe(true);
      await started();
      expect(await (await greet(port)).json()).toEqual({ message: 'Hello, Ada!' });
      // A debugger that launched the service stops it when it leaves.
      await client.request('disconnect');
      expect(await running).toBe(0);
      expect(output.logs.join('')).toContain('The debugger stopped the service');
      client.close();
    }));

  it('stops while it waits for a debugger, on a signal or when the debugger ends it', async () => {
    const signalled = await debug([]);
    // The session listens once the service is built.
    (await Debugger.attach(signalled.debugPort)).close();
    process.emit('SIGTERM', 'SIGTERM');
    expect(await signalled.running).toBe(0);
    expect(output.logs.join('')).toContain('Received SIGTERM, stopping');

    const ended = await debug([]);
    const client = await Debugger.attach(ended.debugPort);
    await client.request('initialize');
    await client.request('launch');
    await client.request('disconnect');
    expect(await ended.running).toBe(0);
    expect(output.logs.join('')).toContain('The debugger stopped the service');
    await expect(greet(ended.port)).rejects.toThrow();
    client.close();
  });

  it('starts at once with --no-wait, in one process whatever TESSERE_WORKERS says, and runs until a signal', () =>
    whilePortTaken(async () => {
      const { port, running, started } = await debug(['--no-wait'], { TESSERE_WORKERS: '4' });
      await started();
      expect(await (await greet(port)).json()).toEqual({ message: 'Hello, Ada!' });
      process.emit('SIGTERM', 'SIGTERM');
      expect(await running).toBe(0);
      const logs = output.logs.join('');
      expect(logs).toContain('tessere debug runs the service in one process, whatever TESSERE_WORKERS says');
      expect(logs).toContain('Received SIGTERM, stopping');
    }));

  it('gives the debug session the token of TESSERE_DEBUG_TOKEN, which a debugger must give (DBG-018)', () =>
    whilePortTaken(async () => {
      const { debugPort, running, started } = await debug(['--no-wait'], { TESSERE_DEBUG_TOKEN: 'letmein' });
      await started();
      const refused = await Debugger.attach(debugPort);
      await refused.request('initialize');
      expect(await refused.request('attach')).toMatchObject({
        success: false,
        message: expect.stringContaining('The debug session needs a token') as unknown,
      });
      refused.close();
      const admitted = await Debugger.attach(debugPort);
      await admitted.request('initialize');
      expect((await admitted.request('attach', { token: 'letmein' })).success).toBe(true);
      admitted.close();
      process.emit('SIGTERM', 'SIGTERM');
      expect(await running).toBe(0);
    }));

  it("warns in the system log when the session listens on an address that isn't a loopback one, without a token", () =>
    whilePortTaken(async () => {
      const written: string[] = [];
      jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
        written.push(text([chunk]));
        const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
        done?.();
        return true;
      });
      const { running, started } = await debug(['--no-wait', '--debug-host', '0.0.0.0'], { LOG_LEVEL: 'warn' });
      await started();
      process.emit('SIGTERM', 'SIGTERM');
      expect(await running).toBe(0);
      expect(written.join('')).toContain(
        "The debug session listens on 0.0.0.0, which isn't a loopback address, without a token",
      );
    }));

  it('refuses a debug port that is not a port, and a script with errors', async () => {
    const dir = await writeProject({ 'index.tess': HELLO, 'broken.tess': BROKEN });
    expect(await main(distribution, ['debug', '--script', join(dir, 'index.tess'), '--debug-port', '99999'])).toBe(1);
    expect(output.errors).toEqual(["--debug-port must be a port, a whole number from 0 to 65535, not '99999'"]);
    expect(
      await main(distribution, ['debug', '--script', join(dir, 'broken.tess'), '--no-wait', '--debug-port', '0']),
    ).toBe(1);
    expect(output.errors.join('\n')).toContain('Nonsense');
  });
});

const WHO = `Service
  name = "Who"

  Config
    port = %env(PORT, "8080")%
    worker = {{ process.worker }}
    pid = {{ process.pid }}

  HttpListener(api)
    Config
      port = {{ config.port }}
    Routes
      Route(who)
        method = "POST"
        path = "/who"
        Handlers
          Handler
            Workflow(@who)
              params
                worker = {{ config.worker }}
            Responders
              Responder(answer)
                body
                  worker = {{ workflow.worker }}
                  pid = {{ config.pid }}

  Workflow(who)
    Params
      worker: integer
    Result
      worker: integer
    Steps
      DataStep(answer)
        resolver = {{ ({ worker: params.worker }) }}
`;

// A service whose only listener runs in one worker.
const NIGHTLY = `Service
  name = "Nightly"

  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 3 * * *"

        Workflow(@nightly)

  Workflow(nightly)
    Result: string
      resolver = "done"
`;

type Who = { worker: number; pid: number };

// Asks the service on a port which worker answers, on a connection of its
// own, since the primary hands each connection, not each request, to the
// next worker. With a limit, it gives up after that many milliseconds.
function who(port: number, limit?: number): Promise<Who> {
  return new Promise((resolve, reject) => {
    const asked = request(
      {
        host: '127.0.0.1',
        port,
        path: '/who',
        method: 'POST',
        agent: false,
        headers: { 'content-type': 'application/json' },
        ...(limit === undefined ? {} : { signal: AbortSignal.timeout(limit) }),
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => {
          resolve(JSON.parse(body) as Who);
        });
      },
    );
    asked.on('error', reject);
    asked.end('{}');
  });
}

// Waits until a condition holds.
async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await condition())) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('the tessere command on several workers', () => {
  // The workers run a bin of the tests' own, which runs the command on the
  // tests' distribution, as a distribution's bin runs it, from what the
  // package's build wrote.
  beforeEach(async () => {
    const entry = new URL('../dist/index.js', import.meta.url).href;
    const dir = await writeProject({
      'tessere.mjs': `import { main } from ${JSON.stringify(entry)};\nprocess.exitCode = await main(${JSON.stringify(distribution)});\n`,
    });
    cluster.setupPrimary({ exec: join(dir, 'tessere.mjs'), execArgv: [] });
  });

  // The runs of `tessere run` a test started. One still running when the
  // test ends, such as one whose expectation failed, is stopped, and so is
  // any worker left.
  type Run = { running: Promise<number>; ended: boolean };
  const runs: Run[] = [];

  afterEach(async () => {
    const left = runs.splice(0).filter(({ ended }) => !ended);
    if (left.length > 0) {
      process.emit('SIGTERM', 'SIGTERM');
    }
    for (const worker of Object.values(cluster.workers ?? {})) {
      worker?.process.kill('SIGKILL');
    }
    await Promise.allSettled(left.map(({ running }) => running));
  });

  // Starts `tessere run` with a script, and gives the run once it waits for
  // a signal, or has ended.
  async function run(source: string, args: string[] = []): Promise<Run> {
    const dir = await writeProject({ 'index.tess': source });
    const listeners = process.listenerCount('SIGTERM');
    const started: Run = {
      running: main(distribution, ['run', '--script', join(dir, 'index.tess'), ...args]),
      ended: false,
    };
    void started.running.finally(() => {
      started.ended = true;
    });
    runs.push(started);
    await until(() => started.ended || process.listenerCount('SIGTERM') > listeners);
    return started;
  }

  // Runs WHO, on a port that is free, on as many workers as `args` and the
  // environment say.
  async function runWho(args: string[] = []): Promise<{ port: number; running: Promise<number> }> {
    const [port, { running }] = await onFreePort(async (port) => {
      process.env.PORT = String(port);
      const started = await run(WHO, args);
      if (started.ended) {
        throw new Error(`The service did not start: ${output.errors.join('\n')}`);
      }
      return started;
    });
    return { port, running };
  }

  it('runs a service on as many workers as --workers says, in place of TESSERE_WORKERS, and stops them all', async () => {
    process.env.TESSERE_WORKERS = '1';
    const { port, running } = await runWho(['--workers', '2']);
    const answers: Who[] = [];
    for (let asked = 0; asked < 6; asked += 1) {
      answers.push(await who(port));
    }
    // Each connection goes to the next worker, each in a process of its own,
    // which knows its number.
    expect(new Set(answers.map(({ worker }) => worker))).toEqual(new Set([1, 2]));
    const pids = [...new Set(answers.map(({ pid }) => pid))];
    expect(pids).toHaveLength(2);
    expect(pids).not.toContain(process.pid);

    process.emit('SIGTERM', 'SIGTERM');
    expect(await running).toBe(0);
    expect(output.logs.join('')).toContain('Received SIGTERM, stopping');
    expect(pids.filter(alive)).toEqual([]);
  }, 60_000);

  it('starts a new worker with the number of one that crashes', async () => {
    process.env.TESSERE_WORKERS = '2';
    const { port, running } = await runWho();
    let second: Who | undefined;
    await until(async () => {
      second = await who(port);
      return second.worker === 2;
    });
    process.kill(second?.pid ?? 0, 'SIGKILL');

    // Worker 2 answers again, from a new process. A connection that the
    // primary hands to the old one before it notices its end is never
    // answered, nor closed, so ask again after a while.
    await until(async () => {
      const answer = await who(port, 1_000).catch(() => undefined);
      return answer?.worker === 2 && answer.pid !== second?.pid;
    });
    process.emit('SIGTERM', 'SIGTERM');
    expect(await running).toBe(0);
  }, 60_000);

  it('stops with the reason when a worker cannot start', async () => {
    process.env.TESSERE_WORKERS = '2';
    // A port that another server listens on.
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, resolve));
    const address = taken.address();
    process.env.PORT = String(typeof address === 'object' && address !== null ? address.port : 0);
    try {
      const { running } = await run(WHO);
      expect(await running).toBe(1);
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
    expect(output.errors).toEqual([expect.stringMatching(/^Worker [12] could not start: .*cannot listen on/)]);
  }, 60_000);

  it('runs a service whose listeners all run in one worker in this process, and says why', async () => {
    process.env.TESSERE_WORKERS = '2';
    process.env.LOG_LEVEL = 'warn';
    process.env.LOG_FORMAT = 'json';
    const written: string[] = [];
    // Calls back as a stream does once it has written, since the log waits
    // for that when it is flushed (LOG-012).
    jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
      done?.();
      return true;
    });
    const fork = jest.spyOn(cluster, 'fork');
    const { running } = await run(NIGHTLY);
    process.emit('SIGTERM', 'SIGTERM');
    expect(await running).toBe(0);
    expect(fork).not.toHaveBeenCalled();
    expect(written.join('')).toContain(
      'The service runs one worker, since none of its listeners runs in more than one',
    );
  });

  it('checks the script once, and starts no worker for one with errors', async () => {
    process.env.TESSERE_WORKERS = '2';
    const fork = jest.spyOn(cluster, 'fork');
    const { running } = await run(BROKEN);
    expect(await running).toBe(1);
    expect(output.errors.join('\n')).toContain('Nonsense');
    expect(fork).not.toHaveBeenCalled();
  });

  it('refuses a number of workers it does not take', async () => {
    process.env.TESSERE_WORKERS = 'lots';
    expect(await (await run(WHO)).running).toBe(1);
    expect(output.errors).toEqual([
      expect.stringContaining('TESSERE_WORKERS is "lots", which is not a number of workers'),
    ]);
    expect(await (await run(WHO, ['--workers', '150%'])).running).toBe(1);
    expect(output.errors.at(-1)).toContain('--workers is "150%", which is not a number of workers');
  });
});

// A service whose greeting comes from a file it reads, whose punctuation
// comes from the environment, and whose workflow it imports.
const WATCHED = {
  'index.tess': `Service
  name = "Watched"

  Config
    port = %env(PORT, "8080")%
    greeting = %file("data/greeting.txt")%
    punctuation = %env(PUNCTUATION, "!")%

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

  import "workflow/greet.tess"
`,
  'workflow/greet.tess': GREET('${config.greeting}, ${params.name}${config.punctuation}'),
  'data/greeting.txt': 'Hello',
  '.env': 'PUNCTUATION=!\n',
};

// The workflow `greet`, whose message is the template literal `message`.
function GREET(message: string): string {
  return `Workflow(greet)
  Params
    name: string
  Result
    message: string
  Steps
    DataStep(message)
      resolver = {{ ({ message: \`${message}\` }) }}
`;
}

describe('tessere run --watch (CLI-009)', () => {
  // The commands still running, which a test that fails leaves behind.
  const runs: Promise<number>[] = [];

  afterEach(async () => {
    if (runs.length > 0) {
      process.emit('SIGTERM', 'SIGTERM');
      await Promise.all(runs.splice(0));
    }
  });

  // Runs `tessere run --watch` on a project in its directory, as the working
  // folder, so that its .env is the one loaded, until it waits for a signal.
  async function watch(
    files: Record<string, string>,
  ): Promise<{ dir: string; running: Promise<number>; greet: () => Promise<string | null> }> {
    const dir = await writeProject(files);
    const cwd = process.cwd();
    process.chdir(dir);
    const listeners = process.listenerCount('SIGTERM');
    try {
      const [port, { running }] = await onFreePort(async (port) => {
        process.env.PORT = String(port);
        const before = output.errors.length;
        const loaded = new Set(Object.keys(process.env));
        const started = { running: main(distribution, ['run', '--watch', '--script', 'index.tess']), ended: false };
        void started.running.finally(() => {
          started.ended = true;
        });
        await until(() => started.ended || process.listenerCount('SIGTERM') > listeners);
        if (started.ended) {
          throw new Error(`The command ended: ${output.errors.join('\n')}`);
        }
        // In watch mode the command keeps running when it can't listen, since
        // it starts again once a file changes, so a taken port shows only in
        // its errors: stop it, and have onFreePort() try another port. What it
        // loaded from the .env file goes too, or the next run would see it as
        // the environment, which takes precedence.
        const taken = output.errors.slice(before).find((line) => line.includes('EADDRINUSE'));
        if (taken !== undefined) {
          process.emit('SIGTERM', 'SIGTERM');
          await started.running;
          for (const name of Object.keys(process.env)) {
            if (!loaded.has(name)) {
              // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
              delete process.env[name];
            }
          }
          throw new Error(`The port was taken: ${taken}`);
        }
        return started;
      });
      // The message the service answers with, or null while it doesn't answer.
      const greet = async (): Promise<string | null> => {
        try {
          const response = await fetch(`http://127.0.0.1:${String(port)}/hello`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'Ada' }),
          });
          return ((await response.json()) as { message: string }).message;
        } catch {
          return null;
        }
      };
      runs.push(running);
      return { dir, running, greet };
    } finally {
      process.chdir(cwd);
    }
  }

  async function stop(running: Promise<number>): Promise<void> {
    void runs.splice(runs.indexOf(running), 1);
    process.emit('SIGTERM', 'SIGTERM');
    expect(await running).toBe(0);
  }

  it('restarts the service when the script, an import, a file it reads or the .env file changes', async () => {
    const { dir, running, greet } = await watch(WATCHED);
    expect(await greet()).toBe('Hello, Ada!');

    await writeFile(join(dir, 'data/greeting.txt'), 'Hi');
    await until(async () => (await greet()) === 'Hi, Ada!');

    await writeFile(
      join(dir, 'workflow/greet.tess'),
      GREET('${config.greeting} there, ${params.name}${config.punctuation}'),
    );
    await until(async () => (await greet()) === 'Hi there, Ada!');

    await writeFile(join(dir, '.env'), 'PUNCTUATION=?\n');
    await until(async () => (await greet()) === 'Hi there, Ada?');

    await writeFile(join(dir, 'index.tess'), WATCHED['index.tess'].replace('%env(PUNCTUATION, "!")%', '"."'));
    await until(async () => (await greet()) === 'Hi there, Ada.');

    await stop(running);
  }, 20_000);

  it('keeps the service running while a change has errors, and restarts it once they are fixed', async () => {
    const { dir, running, greet } = await watch(WATCHED);
    expect(await greet()).toBe('Hello, Ada!');

    await writeFile(join(dir, 'workflow/greet.tess'), 'Nonsense(thing)\n  value = 1\n');
    await until(() => output.errors.some((line) => line.includes('the service keeps running as it was')));
    expect(output.errors.join('\n')).toContain('Nonsense');
    expect(await greet()).toBe('Hello, Ada!');

    await writeFile(join(dir, 'workflow/greet.tess'), GREET('Welcome, ${params.name}'));
    await until(async () => (await greet()) === 'Welcome, Ada');

    await stop(running);
  }, 20_000);

  it('watches a file that a change imports', async () => {
    const { dir, running, greet } = await watch({
      ...WATCHED,
      'workflow/welcome.tess': GREET('Welcome, ${params.name}'),
    });

    await writeFile(join(dir, 'index.tess'), WATCHED['index.tess'].replace('greet.tess', 'welcome.tess'));
    await until(async () => (await greet()) === 'Welcome, Ada');

    await writeFile(join(dir, 'workflow/welcome.tess'), GREET('Welcome back, ${params.name}'));
    await until(async () => (await greet()) === 'Welcome back, Ada');

    await stop(running);
  }, 20_000);

  it('starts a service whose script has errors at first once they are fixed, such as an import still to be written', async () => {
    const { 'workflow/greet.tess': greetFile, ...withoutImport } = WATCHED;
    const { dir, running, greet } = await watch(withoutImport);
    expect(output.errors.join('\n')).toContain('the service starts once they are fixed');
    expect(await greet()).toBeNull();

    await mkdir(join(dir, 'workflow'), { recursive: true });
    await writeFile(join(dir, 'workflow/greet.tess'), greetFile);
    await until(async () => (await greet()) === 'Hello, Ada!');

    await stop(running);
  }, 20_000);

  it('runs on one worker only', async () => {
    const dir = await writeProject(WATCHED);
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(distribution, ['run', '--watch', '--workers', '2', '--script', 'index.tess'])).toBe(1);
    } finally {
      process.chdir(cwd);
    }
    expect(output.errors.at(-1)).toBe('--watch runs the service on one worker, in this process: leave out --workers');
  });
});

describe('tessere export components (CLI-003)', () => {
  it('lists the types scripts can use, by kind, with their descriptions', async () => {
    expect(await main(distribution, ['export', 'components'])).toBe(0);
    const [listing = ''] = output.results;
    expect(listing.split('\n')[0]).toBe('@tessere/test-distribution 0.0.0');
    expect(listing).toMatch(/^listener$/m);
    expect(listing).toMatch(/^ {2}HttpListener +Receives HTTP requests and routes them to workflows\.$/m);
    expect(listing).toMatch(/^workflow$/m);
    expect(listing.split('\n').at(-1)).toBe(
      'Show what a type takes with tessere export components --type <type>, such as --type Service',
    );
  });

  it("gives a type of the distribution's own as the example of --type: its root, or else the first it lists", async () => {
    // A distribution of apps, which has no HttpListener.
    expect(await main(apps, ['export', 'components'])).toBe(0);
    const listing = output.results.at(-1) ?? '';
    expect(listing).not.toContain('HttpListener');
    expect(listing.split('\n').at(-1)).toBe(
      'Show what a type takes with tessere-test export components --type <type>, such as --type App',
    );

    const exported = await Runtime.export(distribution);
    const step: ManifestType = { kind: 'step', id: 'optional', schema: {} };
    const types = { ZetaStep: step, AlphaStep: step };
    const only = jest
      .spyOn(Runtime, 'export')
      .mockResolvedValue({ ...exported, components: [{ package: '@acme/steps', manifest: { types } }] });
    expect(await main(distribution, ['export', 'components'])).toBe(0);
    expect(output.results.at(-1)?.split('\n').at(-1)).toBe(
      'Show what a type takes with tessere export components --type <type>, such as --type AlphaStep',
    );

    only.mockResolvedValue({ ...exported, components: [] });
    expect(await main(distribution, ['export', 'components'])).toBe(0);
    expect(output.results.at(-1)?.split('\n').at(-1)).toBe(
      'Show what a type takes with tessere export components --type <type>',
    );
  });

  it('shows the documentation of a type with --type, as an editor shows it over a block of it', async () => {
    expect(await main(distribution, ['export', 'components', '--type', 'HttpListener'])).toBe(0);
    const [shown = ''] = output.results;
    expect(shown.split('\n')[0]).toBe('HttpListener · listener · @tessere/listener-http');
    expect(shown).toContain('Receives HTTP requests and routes them to workflows.');
    expect(shown).toMatch(/^Children +Form +Description$/m);
    expect(shown).toMatch(/^ {2}Routes! +collection +Route, at least 1/m);
    expect(await main(distribution, ['export', 'components', '--type', 'Route'])).toBe(0);
    expect(output.results.at(-1)?.split('\n')[0]).toBe('Route · route · @tessere/listener-http');
  });

  it('shows what a step gives a connector, and what it stores', async () => {
    const exported = await Runtime.export(distribution);
    const StoreConnector: ManifestType = {
      kind: 'connector',
      id: 'required',
      schema: {},
      request: {
        type: 'object',
        properties: { key: { type: 'string' }, value: { description: 'What to store.' } },
        required: ['key'],
        'x-tessere': { atMostOne: ['value', 'ttl'] },
      },
      response: { type: 'object', properties: { stored: { type: 'boolean' } }, required: ['stored'] },
    };
    jest.spyOn(Runtime, 'export').mockResolvedValue({
      ...exported,
      components: [{ package: '@acme/store', manifest: { types: { StoreConnector } } }],
    });
    expect(await main(distribution, ['export', 'components', '--type', 'StoreConnector'])).toBe(0);
    expect(output.results).toEqual([
      [
        'StoreConnector · connector · @acme/store',
        '',
        'Parameters  Description',
        '  id!         Its id, as in StoreConnector(id)',
        '',
        'Request: the options of a ConnectorStep',
        '',
        'object, with at most one of value and ttl',
        '',
        'Fields  Description',
        '  key!    string',
        '  value?  any value — What to store.',
        '',
        'Response: what the step stores',
        '',
        'Fields   Description',
        '  stored!  boolean',
      ].join('\n'),
    ]);
  });

  it('shows what a test gives a listener, or a command of an app, and what it gives back', async () => {
    expect(await main(distribution, ['export', 'components', '--type', 'HttpListener'])).toBe(0);
    const [listener = ''] = output.results;
    expect(listener).toMatch(
      /^Event: what a test gives the listener\n\nFields +Description\n {2}method! +one of "GET"/m,
    );
    expect(listener).toMatch(
      /^Reply: what the listener gives back\n\nFields +Description\n {2}statusCode\? +integer$/m,
    );
    expect(await main(apps, ['export', 'components', '--type', 'App.Command'])).toBe(0);
    expect(output.results.at(-1)).toMatch(
      /^Event: what a test gives the command\n\nFields +Description\n {2}args\? +a list/m,
    );
  });

  it('shows a type nested in another by its path, and says which others have the name it is given', async () => {
    expect(await main(distribution, ['export', 'components', '--type', 'HttpListener.Handler'])).toBe(0);
    const [nested = ''] = output.results;
    expect(nested.split('\n')[0]).toBe('Handler · handler · @tessere/listener-http');
    expect(nested).not.toContain('Other types are named');
    expect(await main(distribution, ['export', 'components', '--type', 'Handler'])).toBe(0);
    const shown = output.results.at(-1)?.split('\n');
    expect(shown?.[0]).toBe('Handler · handler · @tessere/service');
    expect(shown?.at(-1)).toBe(
      'Other types are named Handler too, and --type shows each by its path: HttpListener.Handler.',
    );
  });

  it('says when the distribution has no such type, or no type at such a path', async () => {
    expect(await main(distribution, ['export', 'components', '--type', 'Nothing'])).toBe(1);
    expect(await main(distribution, ['export', 'components', '--type', 'HttpListener.Nothing'])).toBe(1);
    expect(output.errors).toEqual([
      "@tessere/test-distribution has no type 'Nothing': tessere export components lists those it has",
      "@tessere/test-distribution has no type 'HttpListener.Nothing': tessere export components lists those it has",
    ]);
    expect(await main(apps, ['export', 'components', '--type', 'Nothing'])).toBe(1);
    expect(output.errors.at(-1)).toBe(
      "@tessere/test-apps has no type 'Nothing': tessere-test export components lists those it has",
    );
  });

  it('names the distribution by the name its service definition gives it (DIST-011), and its export by its package', async () => {
    const titled: Distribution = { ...distribution, title: 'Test Distribution' };
    expect(await main(titled, ['export', 'components'])).toBe(0);
    expect(output.results[0]?.split('\n')[0]).toBe('Test Distribution 0.0.0');
    expect(await main(titled, ['export', 'components', '--type', 'Nothing'])).toBe(1);
    expect(output.errors).toEqual([
      "Test Distribution has no type 'Nothing': tessere export components lists those it has",
    ]);
    expect(await main(titled, ['export', 'components', '--json'])).toBe(0);
    const exported = JSON.parse(output.results.at(-1) ?? '') as { distribution: unknown };
    expect(exported.distribution).toEqual({ name: '@tessere/test-distribution', version: '0.0.0' });
  });

  it("prints the distribution's export with --json, for tools such as editors (DIST-005)", async () => {
    expect(await main(distribution, ['export', 'components', '--json', '--quiet'])).toBe(0);
    expect(output.results).toHaveLength(1);
    const exported = JSON.parse(output.results[0] ?? '') as {
      format: number;
      distribution: unknown;
      root: string;
      components: { package: string }[];
      expressions: unknown;
    };
    expect(exported.format).toBe(1);
    expect(exported.distribution).toEqual({ name: '@tessere/test-distribution', version: '0.0.0' });
    expect(exported.root).toBe('Service');
    expect(exported.components.map((component) => component.package)).toContain('@tessere/listener-http');
    expect(exported.expressions).toMatchObject({
      default: 'js',
      engines: { js: { package: '@tessere/expression-javascript', scan: 'code' } },
    });
    expect(output.errors).toEqual([]);
  });
});

describe('tessere test --debug (TEST-014)', () => {
  it('runs the tests once a debugger has set its breakpoints, each on a thread of its own, pausing at them', () =>
    whilePortTaken(async () => {
      const dir = await writeProject({ 'index.tess': HELLO, 'index.test.tess': TESTS });
      const debugPort = await freePort();
      const running = main(distribution, ['test', '--path', dir, '--debug', '--debug-port', String(debugPort)]);
      const client = await Debugger.attach(debugPort);
      await client.request('initialize', { adapterID: 'tessere' });
      await client.request('launch');
      // The test, Test(ada), is on line 4 of its file, and the workflow's step
      // on line 31 of its script.
      const tests = await client.request('setBreakpoints', {
        source: { path: join(dir, 'index.test.tess') },
        breakpoints: [{ line: 4 }],
      });
      expect(tests.body).toEqual({ breakpoints: [{ id: 1, verified: true, line: 4 }] });
      const script = await client.request('setBreakpoints', {
        source: { path: join(dir, 'index.tess') },
        breakpoints: [{ line: 31 }],
      });
      expect(script.body).toEqual({ breakpoints: [{ id: 2, verified: true, line: 31 }] });
      await client.request('configurationDone');
      const atTest = await client.event('stopped');
      expect(atTest).toMatchObject({ reason: 'breakpoint', hitBreakpointIds: [1] });
      expect((await client.request('threads')).body).toEqual({ threads: [{ id: atTest.threadId, name: 'Test(ada)' }] });
      await client.request('continue', { threadId: atTest.threadId });
      // The step its call runs pauses on the test's thread, in its frame.
      const atStep = await client.event('stopped');
      expect(atStep).toMatchObject({ reason: 'breakpoint', threadId: atTest.threadId, hitBreakpointIds: [2] });
      const trace = await client.request('stackTrace', { threadId: atStep.threadId });
      expect((trace.body as { stackFrames: { name: string }[] }).stackFrames.map(({ name }) => name)).toEqual([
        'Workflow(@greet)',
        'Test(ada)',
      ]);
      await client.request('continue', { threadId: atStep.threadId });
      expect(await running).toBe(0);
      expect(output.results.join('\n')).toContain('ada');
      // The session ends with the run.
      expect(await client.event('terminated')).toEqual({});
      client.close();
    }));

  it('ends the run when the debugger ends it, and fails, naming the tests that did not run', () =>
    whilePortTaken(async () => {
      const dir = await writeProject({
        'index.tess': HELLO,
        'index.test.tess': `${TESTS}
  Test(grace)
    Workflow(@greet)
      params
        name = "Grace"
`,
      });
      const debugPort = await freePort();
      const running = main(distribution, ['test', '--path', dir, '--debug', '--debug-port', String(debugPort)]);
      const client = await Debugger.attach(debugPort);
      await client.request('initialize');
      await client.request('launch');
      await client.request('setBreakpoints', {
        source: { path: join(dir, 'index.test.tess') },
        breakpoints: [{ line: 4 }],
      });
      await client.request('configurationDone');
      await client.event('stopped');
      await client.request('terminate');
      expect(await running).toBe(1);
      expect(output.results.join('\n')).toContain('Not run: the debugger ended the tests');
      client.close();
    }));

  it('refuses a debug port that is not a port', async () => {
    const dir = await writeProject({ 'index.tess': HELLO, 'index.test.tess': TESTS });
    expect(await main(distribution, ['test', '--path', dir, '--debug', '--debug-port', 'x'])).toBe(1);
    expect(output.errors).toEqual(["--debug-port must be a port, a whole number from 0 to 65535, not 'x'"]);
  });
});
