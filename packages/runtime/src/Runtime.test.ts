import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { DebugService, ITelemetry } from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry } from '@tessere/core';
import { decodeDataUrl } from '@tessere/dsl';
import type { Distribution } from './Distribution';
import { Runtime } from './Runtime';

// Every script these tests run, and every file it reads, is the test's own,
// written to a directory of its own, so that what the examples and the docs
// hold can't change what is tested (NFR-018).

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

// The distribution these tests run scripts on: their own, test/services.yaml,
// with only the components they use, so that what the Standard Distribution
// wires can't change what they test.
const distribution: Distribution = {
  name: '@tessere/test-distribution',
  version: '0.0.0',
  services: fileURLToPath(new URL('../test/services.yaml', import.meta.url)),
};
// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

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

// The lines written to a stream while `fn` runs, such as log records.
async function linesOn(stream: NodeJS.WriteStream, fn: () => Promise<void>): Promise<string[]> {
  const written: string[] = [];
  const spy = jest.spyOn(stream, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    // Without color, which a sink adds when the tests run in a terminal.
    written.push(stripVTControlCharacters(String(chunk)));
    const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    done?.();
    return true;
  });
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return written.flatMap((chunk) => chunk.split('\n')).filter((line) => line !== '');
}

// Runtimes whose service started, closed after each test, and the
// directories the test wrote to, removed after it.
const running: Runtime[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((runtime) => runtime.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A directory of the test's own, removed after it.
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-runtime-'));
  dirs.push(dir);
  return dir;
}

// Writes `files`, at their paths relative to it, to a directory of the
// test's own, and gives the directory.
async function writeProject(files: Record<string, string>): Promise<string> {
  const dir = await tempDir();
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

// Writes a script, as index.tess, with the files beside it that it reads,
// and gives its path.
async function writeScript(source: string, beside: Record<string, string> = {}): Promise<string> {
  return join(await writeProject({ ...beside, 'index.tess': source }), 'index.tess');
}

// The smallest service that does something: a route whose handler runs a
// workflow, and a responder that turns its result into the response.
const HELLO = `Service
  name = "Hello"

  Config
    port = %env(PORT, "8080")%
    greeting = "Hello"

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
        resolver = {{
            return {
              message: \`\${config.greeting}, \${params.name}!\`
            }
          }}
`;

// A runtime for the hello script, on a port that is free, so the test can
// run anywhere. The script reads its port from PORT, which arrives as a
// string and reaches the listener as an integer (FW-003).
function helloOn(port: number): Promise<Runtime> {
  return Runtime.create(distribution, { env: { ...env, PORT: String(port) } });
}

describe('a route that runs a workflow', () => {
  it('answers a request through its workflow and responder', async () => {
    const [port, { diagnostics, service }] = await onFreePort(async (port) => {
      const runtime = await helloOn(port);
      running.push(runtime);
      return runtime.start(await writeScript(HELLO));
    });
    expect(diagnostics).toEqual([]);
    expect(service).not.toBeNull();

    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const ok = await post({ name: 'Ada' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ message: 'Hello, Ada!' });

    // The workflow rejects the missing parameter: the script maps the request
    // without checking it, a mistake of the script (LSN-009).
    expect((await post({})).status).toBe(500);
    expect((await post({ name: 42 })).status).toBe(500);
  });

  it('builds the service the script describes', async () => {
    const [port, { service }] = await onFreePort(async (port) => {
      const runtime = await helloOn(port);
      running.push(runtime);
      return runtime.start(await writeScript(HELLO));
    });
    if (service === null) {
      throw new Error('The service did not start');
    }
    expect(service.getName()).toBe('Hello');
    expect(service.getConfig()).toEqual({
      port: String(port),
      greeting: 'Hello',
    });
    expect(service.getListeners().map((listener) => listener.getId())).toEqual(['api']);
    expect(service.getWorkflow('greet').getId()).toBe('greet');
  });
});

// An app log of its own, apart from the system log: to stderr, in the
// pretty format, from its own level, with more detail for one step and
// records of the author's own.
const LOGGING = `Service
  name = "Logging"

  Config
    port = %env(PORT, "8080")%
    app_log_level = %env(APP_LOG_LEVEL, "info")%

  Logger
    level = {{ config.app_log_level }}

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}

    Routes
      Route(orders)
        method = "POST"
        path = "/orders"

        Handlers
          Handler
            Workflow(@place-order)
              params
                item = {{ request.body?.item }}
                quantity = {{ request.body?.quantity }}

            Responders
              Responder(refused)
                condition = {{ !workflow.accepted }}
                statusCode = 409
                body = {{ workflow }}
              Responder(accepted)
                statusCode = 201
                body = {{ workflow }}

  Workflow(place-order)
    Params
      item: string
      quantity: integer

    Result
      accepted: boolean
      message: string

    Steps
      // Written from debug up while it runs, whatever the Logger's level.
      DataStep(stock)
        logLevel = "debug"
        resolver = {{ ({ tea: 10, coffee: 0 })[params.item] ?? 0 }}

      LogStep(short)
        condition = {{ params.quantity > state.stock }}
        level = "warn"
        message = "An order was refused: not enough stock"
        data
          item = {{ params.item }}
          wanted = {{ params.quantity }}
          available = {{ state.stock }}

      HaltStep(refuse)
        condition = {{ params.quantity > state.stock }}
        resolver = {{ ({ accepted: false, message: \`Only \${state.stock} left\` }) }}

      LogStep(placed)
        level = "info"
        message = "An order was placed"
        data
          item = {{ params.item }}
          quantity = {{ params.quantity }}

      DataStep(order)
        resolver = {{ ({ accepted: true, message: \`\${params.quantity} \${params.item} ordered\` }) }}
`;

describe('a Logger block', () => {
  it("writes the app log to its sink, from its level, with a step's own level and the records of log steps", async () => {
    const file = await writeScript(LOGGING);
    const [, lines] = await onFreePort(async (port) => {
      // LOG_LEVEL keeps the system log quiet. The app log has a level of its own.
      const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(port) } });
      const order = (quantity: number) =>
        fetch(`http://127.0.0.1:${port}/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ item: 'tea', quantity }),
        });
      return linesOn(process.stderr, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
          expect((await order(2)).status).toBe(201);
          expect((await order(12)).status).toBe(409);
        } finally {
          await runtime.close();
        }
      });
    });
    // The level, the stream and the message of each line, in the pretty format.
    expect(lines.map((line) => /^\S+ (\S+) +(\S+) +(.+?) \(/.exec(line)?.slice(1).join(' '))).toEqual([
      'DEBUG app The step started',
      'DEBUG app The step completed',
      'INFO app An order was placed',
      'INFO app The request was answered',
      'DEBUG app The step started',
      'DEBUG app The step completed',
      'WARN app An order was refused: not enough stock',
      'INFO app The request was answered',
    ]);
    expect(lines[0]).toContain('workflow.id=place-order workflow.stepId=stock');
    expect(lines[6]).toContain('"data":{"item":"tea","wanted":12,"available":10}');
  });
});

// A record of the system log, as its console sink writes it, in JSON.
type LogLine = {
  stream: string;
  message: string;
  event?: { name?: string; data?: Record<string, unknown>; schedules?: unknown[] };
};

// A line of an app log that a console sink writes in the pretty format: its
// level, stream and message, the session it belongs to, and its event.
function prettyLine(line: string) {
  const [, level, stream, message, ids, event] = /^\S+ (\S+) +(\S+) +(.+?) \(([^)]*)\) (\{.*\})$/.exec(line) ?? [];
  return {
    level,
    stream,
    message,
    session: /session\.id=(\S+)/.exec(ids ?? '')?.[1],
    event: JSON.parse(event ?? 'null') as LogLine['event'],
  };
}

// Two workflows that run on a timetable: a heartbeat as often as HEARTBEAT
// says, in UTC, and a greeting on weekdays, in the listener's time zone.
const SCHEDULE = `Service
  name = "Hello, schedule"

  Config
    heartbeat = %env(HEARTBEAT, "* * * * *")%

  Logger
    level = "info"

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"

  ScheduleListener(jobs)
    description = "Jobs that run on a timetable"

    Config
      timezone = "Europe/Amsterdam"

    Schedules
      Schedule(heartbeat)
        cron = {{ config.heartbeat }}
        timezone = "UTC"

        Workflow(@heartbeat)
          params
            time = {{ schedule.time }}

      Schedule(good-morning)
        cron = "0 9 * * MON-FRI"

        Workflow(@greet)
          params
            day = {{ schedule.date }}

  Workflow(heartbeat)
    Params
      time: date-time

    Result: date-time
      resolver = {{ params.time }}

    Steps
      LogStep(beat)
        level = "info"
        message = "Still here"
        data
          time = {{ params.time }}

  Workflow(greet)
    Params
      day: date

    Result: string
      resolver = {{ \`Good morning! It is \${params.day}.\` }}
`;

describe('a schedule listener', () => {
  it('writes its heartbeat to the terminal each time it is due, with the time it was due', async () => {
    // Every second rather than every minute, with the system log written
    // from info up.
    const runtime = await Runtime.create(distribution, {
      env: { LOG_LEVEL: 'info', LOG_FORMAT: 'json', HEARTBEAT: '* * * * * *' },
    });
    const file = await writeScript(SCHEDULE);
    let app: string[] = [];
    const system = await linesOn(process.stdout, async () => {
      app = await linesOn(process.stderr, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        } finally {
          await runtime.close();
        }
      });
    });

    // The system log stays on stdout, as JSON lines, and the app log, which
    // the script's Logger block configures, goes to stderr.
    const records = system.map((line) => JSON.parse(line) as LogLine);
    expect(records.map(({ stream }) => stream)).toEqual(records.map(() => 'system'));
    // First the distribution that runs the service, and its version
    // (DIST-004).
    expect(records[0]).toMatchObject({
      message: 'The service is starting',
      event: { distribution: '@tessere/test-distribution', version: '0.0.0', script: file },
    });
    expect(records.find(({ message }) => message === 'The schedule listener started')).toMatchObject({
      message: 'The schedule listener started',
      event: {
        schedules: [
          { id: 'heartbeat', cron: '* * * * * *', timezone: 'UTC' },
          { id: 'good-morning', cron: '0 9 * * MON-FRI', timezone: 'Europe/Amsterdam' },
        ],
      },
    });
    expect(records.at(-2)?.message).toBe('The schedule listener stopped');

    const lines = app.map(prettyLine);
    const beat = lines.find(({ message }) => message === 'Still here');
    const completed = lines.find(({ message }) => message === 'A scheduled run completed');
    expect([beat?.level, beat?.stream, completed?.level, completed?.stream]).toEqual(['INFO', 'app', 'INFO', 'app']);
    expect(completed?.event?.data).toMatchObject({ schedule: 'heartbeat', workflow: 'heartbeat' });
    expect(completed?.event?.data?.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/);
    expect(beat?.event?.data).toEqual({ time: completed?.event?.data?.time });
    expect(beat?.session).toMatch(/^[0-9a-f-]{36}$/);
    expect(beat?.session).toBe(completed?.session);
  });
});

// A service model without what a bundle changes (DSL-125): the source
// locations, the paths of the files it reads, and the indentation of the
// lines of expressions.
function withoutPaths(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutPaths);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const file = record.$__value__ === 'placeholder' && ['file', 'json', 'yaml'].includes(String(record.source));
  const expression = record.$__value__ === 'expression';
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key, entry]) => {
        const location = key === 'location' || (key === 'source' && typeof entry === 'object');
        return !location && !(file && key === 'name');
      })
      .map(([key, entry]) => [
        key,
        expression && key === 'source' && typeof entry === 'string'
          ? entry.replace(/^[ \t]+/gm, '')
          : withoutPaths(entry),
      ]),
  );
}

// The data of the shop, which its script reads as YAML.
const SHOP_DATA = `# Prices in euros.
catalog:
  tea: { name: Earl Grey, price: 4.5 }
  pot: { name: Teapot, price: 20 }
`;

// A project of several files: a script in src/ that imports the others, from
// directories below its own, and reads its data from a YAML file.
const SHOP = {
  'src/index.tess': `Service
  name = "Shop"

  Config
    port = %env(PORT, "8080")%
    shop = %yaml("data/shop.yaml")%

  import "listener/shop-listener.tess"
  import "workflow/web/price.tess"
`,
  'src/data/shop.yaml': SHOP_DATA,
  'src/listener/shop-listener.tess': `HttpListener(shop)
  Config
    port = {{ Number(config.port) }}

  Routes
    Route(price)
      method = "GET"
      path = "/prices/{sku}"

      Handlers
        Handler
          Workflow(@price)
            params
              sku = {{ request.params.sku }}

          Responders
            Responder(price)
              body = {{ workflow }}
`,
  'src/workflow/web/price.tess': `Workflow(price)
  description = "The price of an item in the catalog"

  Params
    sku: string

  Result
    name: string
    price: number

  Steps
    DataStep(item)
      resolver = {{
        const item = config.shop.catalog[params.sku]
        return { name: item.name, price: item.price }
      }}
`,
};

describe('a project of several files', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics } = await runtime.validate(join(await writeProject(SHOP), 'src/index.tess'));
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('names the project root that its files may not leave, by default the directory of the script', async () => {
    const dir = await writeProject(SHOP);
    const runtime = await Runtime.create(distribution, { env });
    const narrow = await runtime.validate(join(dir, 'src/index.tess'), { root: join(dir, 'src/workflow') });
    await runtime.close();
    // The import outside it is reported where it is written, and the rest of
    // the script is checked all the same: its data file is outside it too.
    expect(narrow.diagnostics.map(({ code, message }) => `${code}: ${message}`)).toEqual([
      'DSL_IMPORT: Import path is outside the project root: listener/shop-listener.tess',
      "DSL_INVALID_VALUE: 'shop' reads 'data/shop.yaml', which is outside the project root",
    ]);
  });

  it('bundles into one file, which stands alone and describes the same service', async () => {
    const script = join(await writeProject(SHOP), 'src/index.tess');
    const runtime = await Runtime.create(distribution, { env });
    const dir = await tempDir();
    const target = join(dir, 'dist/index.tess');
    const bundled = await runtime.bundle(script, { target });
    expect(bundled).toEqual({ diagnostics: [], file: target });
    expect(await readdir(dir, { recursive: true })).toEqual(['dist', join('dist', 'index.tess')]);

    const bundle = await readFile(target, 'utf8');
    expect(bundle).not.toMatch(/^\s*import "/m);
    const [, url = ''] = /%yaml\("([^"]+)"\)%/.exec(bundle) ?? [];
    expect(decodeDataUrl(url)).toBe(SHOP_DATA);

    const source = await runtime.validate(script);
    const result = await runtime.validate(target);
    await runtime.close();
    expect(result.diagnostics).toEqual([]);
    expect(withoutPaths(result.model)).toEqual(withoutPaths(source.model));
  });

  it('refuses to write over one of its own files', async () => {
    const dir = await writeProject(SHOP);
    const script = join(dir, 'src/index.tess');
    const runtime = await Runtime.create(distribution, { env });
    const target = join(dir, 'src/workflow/web/price.tess');
    await expect(runtime.bundle(script, { target })).rejects.toThrow(
      `The target ${target} is one of the script's own files`,
    );
    await expect(runtime.bundle(script, { target: join(dir, 'src') })).rejects.toThrow(
      `The target ${script} is one of the script's own files`,
    );
    await runtime.close();
  });

  it("writes into a target that is a directory, under the script's name", async () => {
    const script = join(await writeProject(SHOP), 'src/index.tess');
    const runtime = await Runtime.create(distribution, { env });
    const dir = await tempDir();
    const existing = await runtime.bundle(script, { target: dir });
    const created = await runtime.bundle(script, { target: `${join(dir, 'dist')}/` });
    await runtime.close();
    expect(existing.file).toBe(join(dir, 'index.tess'));
    expect(created.file).toBe(join(dir, 'dist', 'index.tess'));
    expect((await readdir(dir, { recursive: true })).sort()).toEqual([
      'dist',
      join('dist', 'index.tess'),
      'index.tess',
    ]);
  });

  it('writes nothing for a script with errors', async () => {
    const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve('Service') });
    const target = join(await tempDir(), 'index.tess');
    const { diagnostics, file } = await runtime.bundle('broken.tess', { target });
    await runtime.close();
    expect(file).toBeNull();
    expect(diagnostics.map(({ code }) => code)).toContain('DSL_MISSING_REQUIRED');
    await expect(readFile(target, 'utf8')).rejects.toThrow('ENOENT');
  });
});

describe('Runtime.start', () => {
  it('does not start a script with errors', async () => {
    const runtime = await Runtime.create(distribution, {
      env,
      read: () => Promise.resolve('Service'),
    });
    const { diagnostics, service } = await runtime.start('broken.tess');
    await runtime.close();
    expect(service).toBeNull();
    expect(diagnostics.map(({ code }) => code)).toContain('DSL_MISSING_REQUIRED');
  });

  it('names an environment variable the config needs and that is not set, and where it is read', async () => {
    expect(HELLO).toContain('greeting = "Hello"');
    const file = await writeScript(HELLO.replace('greeting = "Hello"', 'greeting = %env(TESSERE_TEST_UNSET)%'));
    const runtime = await Runtime.create(distribution, { env });
    // The config's greeting is on the script's sixth line.
    const at = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await expect(runtime.start(file)).rejects.toThrow(
      new RegExp(`The environment variable 'TESSERE_TEST_UNSET', read at ${at}:6:\\d+, is not set`),
    );
    await runtime.close();
  });

  it("configures a listener from the service's config", async () => {
    const script = `Service
  name = "Port"
  Config
    port = %env(TESSERE_TEST_PORT)%
  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
    Routes
      Route(ping)
        method = "GET"
        path = "/ping"
        Handlers
          Handler
            Workflow(@ping)
            Responders
              Responder(pong)
                body = "pong"
  Workflow(ping)
    Result: boolean
    Steps
      DataStep(pong)
        resolver = {{ true }}`;
    const [port, { diagnostics, service }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { ...env, TESSERE_TEST_PORT: String(port) },
        read: () => Promise.resolve(script),
      });
      running.push(runtime);
      return runtime.start('port.tess');
    });
    expect(diagnostics).toEqual([]);
    expect(service).not.toBeNull();

    const response = await fetch(`http://127.0.0.1:${port}/ping`);
    expect(await response.text()).toBe('pong');
  });

  it('waits in a delay step, whose duration is in the state', async () => {
    const script = (port: number, duration: string): string => `Service
  name = "Delay"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(wait)
        method = "GET"
        path = "/wait"
        Handlers
          Handler
            Workflow(@wait)
            Responders
              Responder(waited)
                body = {{ workflow }}
  Workflow(wait)
    Steps
      DelayStep(pause)
        description = "A short pause"
        duration = ${duration}
    Result
      waited: integer
      resolver = {{ ({ waited: state.pause }) }}`;
    const invalid = await Runtime.create(distribution, { env, read: () => Promise.resolve(script(8080, '-1')) });
    const { diagnostics: rejected } = await invalid.validate('delay.tess');
    expect(rejected.map(({ code }) => code)).toEqual(['DSL_INVALID_VALUE']);
    await invalid.close();

    const [port, { diagnostics }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env,
        read: () => Promise.resolve(script(port, '{{ 2 + 3 }}')),
      });
      running.push(runtime);
      return runtime.start('delay.tess');
    });
    expect(diagnostics).toEqual([]);

    const response = await fetch(`http://127.0.0.1:${port}/wait`);
    expect(await response.json()).toEqual({ waited: 5 });
  });

  it('runs another workflow from a step, and fails, rather than rejects, when it refuses its parameters', async () => {
    const script = (port: number): string => `Service
  name = "Sub-workflow"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(quote)
        method = "GET"
        path = "/quote"
        Handlers
          Handler
            Workflow(@quote)
              params
                country = {{ request.query.country }}
                code = {{ request.query.code }}
            Responders
              Responder(quoted)
                body = {{ workflow }}
  Workflow(lookup)
    Params
      code: string
        pattern = "^[A-Z]{2}$"
    Result
      code: string
      eu: boolean
    Steps
      DataStep(country)
        resolver = {{ ({ code: params.code, eu: params.code === "NL" }) }}
  Workflow(quote)
    Params
      country: string
      code?: string
    Steps
      WorkflowStep(address)
        workflow = @lookup
        params
          code = {{ params.code ?? params.country.toUpperCase() }}
    Result
      country: string
      price: number
      resolver = {{ ({ country: state.address.code, price: state.address.eu ? 10 : 25 }) }}`;
    const [port, { diagnostics }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve(script(port)) });
      running.push(runtime);
      return runtime.start('quote.tess');
    });
    expect(diagnostics).toEqual([]);

    const quoted = await fetch(`http://127.0.0.1:${port}/quote?country=nl`);
    expect([quoted.status, await quoted.json()]).toEqual([200, { country: 'NL', price: 10 }]);

    // The request has no country, which the handler maps without checking:
    // the quote workflow rejects its parameters, the script's mistake, as
    // parameters a listener maps are (LSN-009).
    const rejected = await fetch(`http://127.0.0.1:${port}/quote`);
    expect(rejected.status).toBe(500);

    // quote passes lookup a code it rejects: the script is at fault, so the
    // request fails, as quote's step does.
    const failed = await fetch(`http://127.0.0.1:${port}/quote?country=nl&code=nld`);
    expect(failed.status).toBe(500);
  });

  describe('bundle steps', () => {
    const script = (port: number, edit: (script: string) => string = (same) => same): string =>
      edit(`Service
  name = "Bundles"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(summary)
        method = "GET"
        path = "/summary"
        Handlers
          Handler
            Workflow(@summary)
              params
                userId = {{ request.query.user }}
            Responders
              Responder(summarized)
                body = {{ workflow }}
  Workflow(summary)
    Params
      userId: string
    Result
      text: string
      seen: [string]
    Steps
      BundleStep(profile)
        concurrent = true
        Steps
          DataStep(user)
            resolver = {{ ({ name: params.userId === "ada" ? "Ada" : "Someone" }) }}
          DataStep(orders)
            resolver = {{ [{ sku: "tea", amount: 4 }, { sku: "pot", amount: 20 }] }}
        resolver = {{ ({ name: state.user.name, orders: state.orders }) }}
      BundleStep(invoice)
        Steps
          DataStep(lines)
            resolver = {{ state.profile.orders.map((o) => ({ sku: o.sku, amount: o.amount })) }}
          DataStep(total)
            resolver = {{ state.lines.reduce((sum, l) => sum + l.amount, 0) }}
        resolver = {{ ({ lines: state.lines, total: state.total }) }}
      DataStep(summary)
        resolver = {{ ({ text: \`\${state.profile.name}: \${state.invoice.total}\`, seen: Object.keys(state) }) }}`);

    it('runs steps in bundles, and gives the steps after a bundle only its value', async () => {
      const [port, { diagnostics }] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve(script(port)) });
        running.push(runtime);
        return runtime.start('bundles.tess');
      });
      expect(diagnostics).toEqual([]);

      const response = await fetch(`http://127.0.0.1:${port}/summary?user=ada`);
      expect(await response.json()).toEqual({ text: 'Ada: 24', seen: ['profile', 'invoice'] });
    });

    it.each([
      [
        'a bundle without a resolver',
        '\n        resolver = {{ ({ lines: state.lines, total: state.total }) }}',
        '',
        'DSL_MISSING_REQUIRED',
      ],
      ['a concurrent that is not a boolean', 'concurrent = true', 'concurrent = "yes"', 'DSL_INVALID_VALUE'],
      ['a step id used again inside a bundle', 'DataStep(total)', 'DataStep(summary)', 'DSL_DUPLICATE_ID'],
    ])('rejects %s', async (_what, from, to, code) => {
      const runtime = await Runtime.create(distribution, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) => {
              expect(text).toContain(from);
              return text.replace(from, to);
            }),
          ),
      });
      const { diagnostics } = await runtime.validate('bundles.tess');
      await runtime.close();
      expect(diagnostics.map(({ code }) => code)).toEqual([code]);
    });
  });

  describe('step conditions', () => {
    const script = (port: number, edit: (script: string) => string = (same) => same): string =>
      edit(`Service
  name = "Conditions"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(points)
        method = "GET"
        path = "/points"
        Handlers
          Handler
            Workflow(@points)
              params
                customerId = {{ request.query.customer }}
            Responders
              Responder(found)
                body = {{ workflow }}
  Workflow(points)
    Params
      customerId: string
    Result
      member: boolean
      points: integer
      seen: any
    Steps
      DataStep(customer)
        resolver = {{ ({ loyaltyId: params.customerId === "ada" ? "L1" : null }) }}
      HaltStep(blocked)
        condition = {{ params.customerId === "mallory" }}
        resolver = {{ ({ member: false, points: 0, seen: "blocked" }) }}
      BundleStep(loyalty)
        condition = {{ state.customer.loyaltyId !== null }}
        Steps
          DataStep(account)
            resolver = {{ ({ points: 120 }) }}
        resolver = {{ state.account }}
      LogStep(note)
        condition = {{ state.loyalty === null }}
        level = "info"
        message = "Not a member"
      DataStep(summary)
        resolver = {{ ({ member: state.loyalty !== null, points: state.loyalty?.points ?? 0, seen: state }) }}`);

    it('skips the steps whose condition does not hold, with null as their value', async () => {
      const [port, { diagnostics }] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve(script(port)) });
        running.push(runtime);
        return runtime.start('conditions.tess');
      });
      expect(diagnostics).toEqual([]);

      const member = await fetch(`http://127.0.0.1:${port}/points?customer=ada`);
      expect(await member.json()).toEqual({
        member: true,
        points: 120,
        seen: { customer: { loyaltyId: 'L1' }, blocked: null, loyalty: { points: 120 } },
      });
      // The bundle is skipped, so its value is null, and the log step, which
      // ran, stores nothing.
      const other = await fetch(`http://127.0.0.1:${port}/points?customer=grace`);
      expect(await other.json()).toEqual({
        member: false,
        points: 0,
        seen: { customer: { loyaltyId: null }, blocked: null, loyalty: null },
      });
      const blocked = await fetch(`http://127.0.0.1:${port}/points?customer=mallory`);
      expect(await blocked.json()).toEqual({ member: false, points: 0, seen: 'blocked' });
    });

    it('takes a halt step without a condition', async () => {
      const runtime = await Runtime.create(distribution, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) => text.replace('condition = {{ params.customerId === "mallory" }}', '')),
          ),
      });
      const { diagnostics } = await runtime.validate('conditions.tess');
      await runtime.close();
      expect(diagnostics).toEqual([]);
    });

    it('rejects a condition that is not a boolean', async () => {
      const runtime = await Runtime.create(distribution, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) => text.replace('condition = {{ state.loyalty === null }}', 'condition = "yes"')),
          ),
      });
      const { diagnostics } = await runtime.validate('conditions.tess');
      await runtime.close();
      expect(diagnostics.map(({ code }) => code)).toEqual(['DSL_INVALID_VALUE']);
    });
  });

  describe('step results', () => {
    const script = (port: number, edit: (script: string) => string = (same) => same): string =>
      edit(`Service
  name = "Step results"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(price)
        method = "GET"
        path = "/price"
        Handlers
          Handler
            Workflow(@price)
              params
                amount = {{ request.query.amount }}
            Responders
              Responder(priced)
                body = {{ workflow }}
  Workflow(price)
    Params
      amount: string
    Result
      amount: number
      currency: string
    Steps
      HaltStep(free)
        condition = {{ params.amount === "0" }}
        resolver = {{ ({ amount: 0, currency: "EUR" }) }}
      DataStep(quote)
        resolver = {{ ({ amount: params.amount === "nonsense" ? "nonsense" : Number(params.amount) }) }}
        Result
          amount: number
          currency: string = "EUR"`);

    it("checks a step's value against its Result, with its defaults applied", async () => {
      const [port, { diagnostics }] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve(script(port)) });
        running.push(runtime);
        return runtime.start('results.tess');
      });
      expect(diagnostics).toEqual([]);

      // The default comes from the step's Result.
      const priced = await fetch(`http://127.0.0.1:${port}/price?amount=12`);
      expect([priced.status, await priced.json()]).toEqual([200, { amount: 12, currency: 'EUR' }]);
      // The step produces a value of the wrong shape: the script is at fault.
      const failed = await fetch(`http://127.0.0.1:${port}/price?amount=nonsense`);
      expect(failed.status).toBe(500);
    });

    it.each([
      ['a HaltStep', 'resolver = {{ ({ amount: 0, currency: "EUR" }) }}'],
      ['a LogStep', null],
    ])('rejects a Result on %s, which stores no value', async (_what, from) => {
      const result = '\n        Result: any';
      const runtime = await Runtime.create(distribution, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) =>
              from === null
                ? text.replace(
                    '      DataStep(quote)\n',
                    `      LogStep(note)\n        level = "info"\n        message = "Pricing"${result}\n      DataStep(quote)\n`,
                  )
                : text.replace(from, `${from}${result}`),
            ),
          ),
      });
      const { diagnostics } = await runtime.validate('results.tess');
      await runtime.close();
      expect(diagnostics.map(({ code }) => code)).toEqual(['DSL_UNKNOWN_ATTRIBUTE']);
    });
  });

  it('rejects workflows whose steps call each other in a cycle', async () => {
    const step = (id: string, target: string): string =>
      `Workflow(${id})\n  Result: any\n  Steps\n    WorkflowStep(call)\n      workflow = @${target}`;
    const script = `Service
  name = "Cycle"
  HttpListener(api)
    Config
      port = 8080
    Routes
      Route(a)
        method = "GET"
        path = "/a"
        Handlers
          Handler
            Workflow(@a)
            Responders
              Responder
                body = {{ workflow }}
${indent(step('a', 'b'), 2)}
${indent(step('b', 'a'), 2)}
${indent(step('c', 'c'), 2)}`;
    const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve(script) });
    const { diagnostics } = await runtime.validate('cycle.tess');
    await runtime.close();
    expect(diagnostics.map(({ code, message }) => `${code}: ${message}`)).toEqual([
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @a → @b → @a',
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @c → @c',
    ]);
  });

  it.each([
    ['without a Result', '', "DSL_MISSING_REQUIRED: Workflow is missing 'Result'"],
    [
      'whose Result only resolves',
      'Result\n  resolver = {{ state.pong }}',
      'DSL_MISSING_REQUIRED: Result needs a type: properties below it, as in name: string, or a type after it, as in Result: string',
    ],
  ])('rejects a workflow %s, since every workflow says what it returns', async (_what, result, expected) => {
    const script = `Service
  name = "Result"
  HttpListener(api)
    Config
      port = 8080
    Routes
      Route(ping)
        method = "GET"
        path = "/ping"
        Handlers
          Handler
            Workflow(@ping)
            Responders
              Responder
                body = {{ workflow }}
  Workflow(ping)
${indent(result, 4)}
    Steps
      DataStep(pong)
        resolver = {{ true }}`;
    const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve(script) });
    const { diagnostics } = await runtime.validate('result.tess');
    await runtime.close();
    expect(diagnostics.map(({ code, message }) => `${code}: ${message}`)).toEqual([expected]);
  });

  it('calls another system through a connector', async () => {
    const other = createHttpServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ path: request.url }));
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const address = other.address();
    const otherPort = typeof address === 'object' && address !== null ? address.port : 0;
    const script = (port: number): string => `Service
  name = "Connector"
  HttpConnector(other)
    Config
      baseUrl = "http://127.0.0.1:${otherPort}"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(call)
        method = "GET"
        path = "/call"
        Handlers
          Handler
            Workflow(@call)
            Responders
              Responder(ok)
                body = {{ workflow.data }}
  Workflow(call)
    Result: any
    Steps
      ConnectorStep(other)
        connector = @other
        options
          method = "GET"
          path = "/stock"`;
    try {
      const [port, { diagnostics }] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, { env, read: () => Promise.resolve(script(port)) });
        running.push(runtime);
        return runtime.start('connector.tess');
      });
      expect(diagnostics).toEqual([]);
      const response = await fetch(`http://127.0.0.1:${port}/call`);
      expect(await response.json()).toEqual({ path: '/stock' });
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  it("tries a call that failed again, as its connector's Config says", async () => {
    // Drops the first connection, as a network failure would, and answers the next.
    let received = 0;
    const flaky = createHttpServer((request, response) => {
      received += 1;
      if (received === 1) {
        request.socket.destroy();
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ received }));
    });
    await new Promise<void>((resolve) => flaky.listen(0, '127.0.0.1', resolve));
    const address = flaky.address();
    const flakyPort = typeof address === 'object' && address !== null ? address.port : 0;
    const script = (port: number): string => `Service
  name = "Retries"
  Config
    retries = "1"
  HttpConnector(flaky)
    Config
      baseUrl = "http://127.0.0.1:${flakyPort}"
      retryCount = {{ Number(config.retries) }}
      retryDelay = 10
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(call)
        method = "GET"
        path = "/call"
        Handlers
          Handler
            Workflow(@call)
            Responders
              Responder(ok)
                body = {{ workflow.data }}
  Workflow(call)
    Result: any
    Steps
      ConnectorStep(flaky)
        connector = @flaky
        options
          method = "GET"
          path = "/stock"`;
    try {
      const [, lines] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, {
          env: { LOG_LEVEL: 'info', LOG_FORMAT: 'json' },
          read: () => Promise.resolve(script(port)),
        });
        return linesOn(process.stdout, async () => {
          try {
            const { diagnostics } = await runtime.start('retries.tess');
            expect(diagnostics).toEqual([]);
            const response = await fetch(`http://127.0.0.1:${port}/call`);
            expect(await response.json()).toEqual({ received: 2 });
          } finally {
            await runtime.close();
          }
        });
      });
      const events = lines
        .map((line) => JSON.parse(line) as { event?: { name?: string } })
        .flatMap(({ event }) => (event?.name === undefined ? [] : [event.name]));
      expect(events).toEqual(['call.retried', 'request.completed']);
    } finally {
      await new Promise((resolve) => flaky.close(resolve));
    }
  });

  it('runs one service at a time', async () => {
    const file = await writeScript(HELLO);
    const [, runtime] = await onFreePort(async (port) => {
      const runtime = await helloOn(port);
      running.push(runtime);
      await runtime.start(file);
      return runtime;
    });
    await expect(runtime.start(file)).rejects.toThrow('The runtime is already running a service');
  });
});

// The hello script with a schedule too, whose listener runs in one worker
// only, while the HTTP listener runs in every worker.
const WORKERS = `${HELLO}
  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 3 * * *"

        Workflow(@greet)
          params
            name = "night"
`;

// A record of the system log, as JSON.
type SystemRecord = { message: string; event?: Record<string, unknown> };

// Starts the workers script as a worker, answers a request, and gives what
// the system log recorded.
async function startWorker(worker: { number: number; count: number }): Promise<SystemRecord[]> {
  const file = await writeScript(WORKERS);
  const [, lines] = await onFreePort(async (port) => {
    const runtime = await Runtime.create(distribution, {
      env: { LOG_LEVEL: 'info', LOG_FORMAT: 'json', PORT: String(port) },
    });
    return linesOn(process.stdout, async () => {
      try {
        const { diagnostics } = await runtime.start(file, { worker });
        expect(diagnostics).toEqual([]);
        const response = await fetch(`http://127.0.0.1:${port}/hello`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Ada' }),
        });
        expect(await response.json()).toEqual({ message: 'Hello, Ada!' });
      } finally {
        await runtime.close();
      }
    });
  });
  return lines.map((line) => JSON.parse(line) as SystemRecord);
}

describe('a service on several workers', () => {
  it('names each listener of a script with the workers it runs in, as its type declares', async () => {
    const runtime = await Runtime.create(distribution, { env });
    running.push(runtime);
    const { model } = await runtime.validate(await writeScript(WORKERS));
    if (model === null) {
      throw new Error('The script has errors');
    }
    expect(runtime.listeners(model)).toEqual([
      { id: 'api', type: 'HttpListener', workers: 'all' },
      { id: 'jobs', type: 'ScheduleListener', workers: 'one' },
    ]);
  });

  it('starts only the listeners that run in every worker, in a worker after the first, and names it', async () => {
    const records = await startWorker({ number: 2, count: 2 });
    expect(records[0]).toMatchObject({ message: 'The service is starting', event: { worker: 2 } });
    expect(records.find(({ message }) => message === 'The service started')).toMatchObject({
      event: { worker: 2, listeners: ['api'] },
    });
    expect(records.map(({ message }) => message)).not.toContain('The schedule listener started');
  });

  it('starts every listener in the first worker', async () => {
    const records = await startWorker({ number: 1, count: 2 });
    expect(records.find(({ message }) => message === 'The service started')).toMatchObject({
      event: { worker: 1, listeners: ['api', 'jobs'] },
    });
  });

  it('names no worker in the records of a service that runs on one', async () => {
    const records = await startWorker({ number: 1, count: 1 });
    const started = records.find(({ message }) => message === 'The service started');
    expect(started?.event).toEqual({ service: 'Hello', listeners: ['api', 'jobs'] });
  });

  it('refuses a worker that is not one of its count', async () => {
    const runtime = await Runtime.create(distribution, { env });
    running.push(runtime);
    const file = await writeScript(HELLO);
    await expect(runtime.start(file, { worker: { number: 3, count: 2 } })).rejects.toThrow(
      'Worker 3 of 2 is not a worker: it is numbered from 1 to the count',
    );
    await expect(runtime.start(file, { worker: { number: 1, count: 0 } })).rejects.toThrow('Worker 1 of 0');
  });
});

describe('the telemetry of a service (FW-017)', () => {
  // The same distribution, with Core's recording telemetry as its provider.
  const traced: Distribution = {
    ...distribution,
    services: fileURLToPath(new URL('../test/telemetry.yaml', import.meta.url)),
  };
  const recorded = (runtime: Runtime): RecordingTelemetry => {
    const { telemetry } = runtime;
    if (!(telemetry instanceof RecordingTelemetry)) {
      throw new Error('The distribution has no recording telemetry');
    }
    return telemetry;
  };

  it('starts the provider when a service starts, with its name, version, distribution and worker, and flushes it when it stops', async () => {
    const script = await writeScript(HELLO.replace('  name = "Hello"', '  name = "Hello"\n  version = "1.4.0"'));
    const [, { runtime, telemetry, service }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(traced, { env: { ...env, PORT: String(port) } });
      running.push(runtime);
      const telemetry = recorded(runtime);
      expect(telemetry.services).toEqual([]);
      const { service } = await runtime.start(script);
      return { runtime, telemetry, service };
    });
    expect(service).not.toBeNull();
    expect(telemetry.services).toEqual([
      {
        name: 'Hello',
        version: '1.4.0',
        distribution: { name: '@tessere/test-distribution', version: '0.0.0' },
        secrets: [],
        session: expect.any(Function),
        worker: { number: 1, count: 1 },
      },
    ]);
    expect(telemetry.flushes).toBe(0);
    await runtime.close();
    expect(telemetry.flushes).toBe(1);
  });

  it("gives the provider the script's secrets as the build reads them, after the provider started", async () => {
    const script = await writeScript(
      HELLO.replace('    greeting = "Hello"', '    greeting = "Hello"\n    token = %secret(TOKEN)%'),
    );
    const [, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(traced, { env: { ...env, PORT: String(port), TOKEN: 't0ken' } });
      running.push(runtime);
      await runtime.start(script);
      return runtime;
    });
    const [service] = recorded(runtime).services;
    expect(service?.secrets).toEqual(['t0ken']);
  });

  it('gives the provider the session of the code that starts a span, so that each span of a run records its own (OBS-017)', async () => {
    const script = await writeScript(
      HELLO.replace(
        '  HttpListener(api)\n',
        '  HttpListener(api)\n    Session\n      requestId = {{ request.headers["x-request-id"] }}\n',
      ),
    );
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(traced, { env: { ...env, PORT: String(port) } });
      running.push(runtime);
      await runtime.start(script);
      return runtime;
    });
    for (const requestId of ['r-1', 'r-2']) {
      const response = await fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-request-id': requestId },
        body: JSON.stringify({ name: 'Ada' }),
      });
      expect(response.status).toBe(200);
      await response.text();
    }
    const telemetry = recorded(runtime);
    const steps = telemetry.named('DataStep(message)');
    expect(steps.map((span) => span.session?.requestId)).toEqual(['r-1', 'r-2']);
    for (const step of steps) {
      const request = telemetry.spans.find(
        (span) => span.name === 'HttpListener(api)' && span.traceId === step.traceId,
      );
      expect(request?.session).toBe(step.session);
    }
    expect(steps[0]?.session?.id).not.toBe(steps[1]?.session?.id);
  });

  it('gives the provider no secrets before the build has read them', async () => {
    const runtime = await Runtime.create(traced, { env: { ...env, TOKEN: 't0ken' } });
    const { model } = await runtime.validate(
      await writeScript(HELLO.replace('    greeting = "Hello"', '    greeting = "Hello"\n    token = %secret(TOKEN)%')),
    );
    if (model !== null) {
      await runtime.startTelemetry(model, { worker: { number: 1, count: 1 } });
    }
    expect(recorded(runtime).services[0]?.secrets).toEqual([]);
    await runtime.close();
  });

  it('names the worker a service runs in, on several', async () => {
    const [, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(traced, { env: { ...env, PORT: String(port) } });
      running.push(runtime);
      await runtime.start(await writeScript(HELLO), { worker: { number: 2, count: 3 } });
      return runtime;
    });
    expect(recorded(runtime).services[0]?.worker).toEqual({ number: 2, count: 3 });
  });

  it('starts nothing for a script with errors, nor to validate or test one', async () => {
    const runtime = await Runtime.create(traced, { env });
    const telemetry = recorded(runtime);
    await runtime.validate(await writeScript(HELLO));
    const { service } = await runtime.start(await writeScript('Service\n  name = 3\n'));
    expect(service).toBeNull();
    expect(telemetry.services).toEqual([]);
    await runtime.close();
  });

  it('starts the provider for the primary of a service on several workers, for its own records', async () => {
    const runtime = await Runtime.create(traced, { env });
    const { model } = await runtime.validate(await writeScript(HELLO));
    expect(model).not.toBeNull();
    if (model !== null) {
      await runtime.startTelemetry(model, { primary: true });
    }
    expect(recorded(runtime).services).toEqual([
      {
        name: 'Hello',
        distribution: { name: '@tessere/test-distribution', version: '0.0.0' },
        secrets: [],
        session: expect.any(Function),
        primary: true,
      },
    ]);
    await runtime.close();
  });

  it('leaves the name and version out when the script gives them as expressions or placeholders', async () => {
    const runtime = await Runtime.create(traced, { env: { ...env, TITLE: 'Hello' } });
    const { model } = await runtime.validate(await writeScript(HELLO.replace('"Hello"', '%env(TITLE)%')));
    if (model !== null) {
      await runtime.startTelemetry(model, { worker: { number: 1, count: 1 } });
    }
    expect(recorded(runtime).services[0]?.name).toBeUndefined();
    await runtime.close();
  });

  describe("a provider that can't capture (OBS-013, OBS-014)", () => {
    const TRACED = HELLO.replace(
      '  Workflow(greet)\n    Params\n      name: string\n',
      '  Workflow(greet)\n    Params\n      name: string\n    Telemetry\n      name = {{ params.name }}\n',
    );

    // The system log of a start of the telemetry of a script, with a
    // provider whose handles can capture or not, and telemetry on or not.
    async function warnings(
      script: string,
      options: { env?: Record<string, string>; captures?: boolean; enabled?: boolean } = {},
    ): Promise<SystemRecord[]> {
      const runtime = await Runtime.create(traced, { env: { LOG_LEVEL: 'warn', LOG_FORMAT: 'json', ...options.env } });
      const telemetry = recorded(runtime);
      const forComponent = telemetry.forComponent.bind(telemetry);
      telemetry.forComponent = (component) => {
        const handle: ITelemetry = { ...forComponent(component), enabled: options.enabled ?? true };
        if (options.captures !== true) {
          delete handle.captures;
        }
        return handle;
      };
      const { model } = await runtime.validate(await writeScript(script));
      if (model === null) {
        throw new Error('The script has errors');
      }
      // Closing the runtime delivers the system log.
      const lines = await linesOn(process.stdout, async () => {
        try {
          await runtime.startTelemetry(model, { primary: true });
        } finally {
          await runtime.close();
        }
      });
      return lines.map((line) => JSON.parse(line) as SystemRecord);
    }

    const WARNING =
      "The telemetry provider can't record the values of events, so spans hold none of those the operator captures or the script names in Telemetry";

    it('warns once at start when the script has Telemetry, or the operator captures values', async () => {
      expect(await warnings(TRACED)).toMatchObject([{ message: WARNING, event: { asked: ['Telemetry'] } }]);
      expect(await warnings(HELLO, { env: { TESSERE_TELEMETRY_CAPTURE: 'params' } })).toMatchObject([
        { message: WARNING, event: { asked: ['TESSERE_TELEMETRY_CAPTURE'] } },
      ]);
    });

    it('warns of nothing when the provider captures, telemetry is off, or nothing is asked for', async () => {
      expect(await warnings(TRACED, { captures: true })).toEqual([]);
      expect(await warnings(TRACED, { enabled: false })).toEqual([]);
      expect(await warnings(HELLO, { env: { TESSERE_TELEMETRY_CAPTURE: ' ' } })).toEqual([]);
    });
  });

  it('has none in a distribution that names none', async () => {
    const runtime = await Runtime.create(distribution, { env });
    expect(runtime.telemetry).toBeUndefined();
    const { model } = await runtime.validate(await writeScript(HELLO));
    if (model !== null) {
      await expect(runtime.startTelemetry(model, { primary: true })).resolves.toBeUndefined();
    }
    await runtime.close();
  });
});

describe('debug mode (DBG-008, FW-019)', () => {
  // The same distribution, with Core's recording debugger as its debug session.
  const debuggable: Distribution = {
    ...distribution,
    services: fileURLToPath(new URL('../test/debugger.yaml', import.meta.url)),
  };
  const recorded = (runtime: Runtime): RecordingDebugger => {
    const { debugger: session } = runtime;
    if (!(session instanceof RecordingDebugger)) {
      throw new Error('The distribution has no recording debugger');
    }
    return session;
  };
  const options = { host: '127.0.0.1', port: 0, wait: false };
  // HELLO, with a version and a secret in its Config.
  const SECRET = HELLO.replace('  name = "Hello"', '  name = "Hello"\n  version = "1.4.0"').replace(
    '    greeting = "Hello"',
    '    greeting = "Hello"\n    token = %secret(TOKEN)%',
  );

  it('starts the debug session once the service is built, before its listeners, with what it debugs', async () => {
    const script = await writeScript(SECRET);
    let answered: boolean | undefined;
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(debuggable, { env: { ...env, PORT: String(port), TOKEN: 't0ken' } });
      running.push(runtime);
      jest.spyOn(recorded(runtime), 'start').mockImplementation(async (service: DebugService) => {
        recorded(runtime).services.push(service);
        answered = await fetch(`http://127.0.0.1:${port}/hello`, { method: 'POST' }).then(
          () => true,
          () => false,
        );
      });
      await runtime.start(script, { debug: options });
      return runtime;
    });
    expect(answered).toBe(false);
    const [service] = recorded(runtime).services;
    expect(service?.options).toEqual(options);
    expect(service?.config).toEqual({ port: String(port), greeting: 'Hello', token: 't0ken' });
    expect(service?.secrets).toEqual(['t0ken']);
    expect(service?.engines.default).toBe('js');
    expect(service?.versions).toEqual({
      service: { name: 'Hello', version: '1.4.0' },
      distribution: { name: '@tessere/test-distribution', version: '0.0.0' },
      runtime: expect.stringMatching(/^\d+\.\d+\.\d+/) as unknown,
    });
    const place = (kind: string, type: string, id?: string) => {
      const found = service?.places.find((each) => each.kind === kind && each.type === type && each.id === id);
      return found === undefined ? undefined : { line: found.source.line, file: found.source.file };
    };
    expect(service?.places.map(({ kind }) => kind).sort()).toEqual(
      ['call', 'responder', 'route', 'step', 'workflow'].sort(),
    );
    const lines = SECRET.split('\n');
    expect(place('route', 'HttpListener/Route', 'hello')).toEqual({
      line: lines.indexOf('      Route(hello)'),
      file: script,
    });
    expect(place('call', 'HttpListener/Handler/Workflow', 'greet')?.line).toBe(
      lines.indexOf('            Workflow(@greet)'),
    );
    expect(place('responder', 'HttpListener/Responder', 'greeting')?.line).toBe(
      lines.indexOf('              Responder(greeting)'),
    );
    expect(place('workflow', 'Workflow', 'greet')?.line).toBe(lines.indexOf('  Workflow(greet)'));
    expect(place('step', 'DataStep', 'message')?.line).toBe(lines.indexOf('      DataStep(message)'));

    expect((await fetch(`http://127.0.0.1:${port}/hello`, { method: 'POST', body: '{}' })).status).toBe(500);
    expect(recorded(runtime).stops).toBe(0);
    await runtime.close();
    expect(recorded(runtime).stops).toBe(1);
    await runtime.close();
    expect(recorded(runtime).stops).toBe(1);
  });

  it('gives the session what stops the service: what the command gives, or else closing the runtime', async () => {
    const stop = jest.fn(() => Promise.resolve());
    const [, given] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(debuggable, { env: { ...env, PORT: String(port), TOKEN: 'x' } });
      running.push(runtime);
      await runtime.start(await writeScript(SECRET), { debug: { ...options, stop } });
      return runtime;
    });
    await recorded(given).services[0]?.stop();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(recorded(given).stops).toBe(0);

    const [port, closing] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(debuggable, { env: { ...env, PORT: String(port), TOKEN: 'x' } });
      running.push(runtime);
      await runtime.start(await writeScript(SECRET), { debug: options });
      return runtime;
    });
    await recorded(closing).services[0]?.stop();
    expect(recorded(closing).stops).toBe(1);
    await expect(fetch(`http://127.0.0.1:${port}/hello`, { method: 'POST' })).rejects.toThrow();
  });

  it('starts no session outside debug mode, though the distribution has a debugger', async () => {
    const [, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(debuggable, { env: { ...env, PORT: String(port), TOKEN: 'x' } });
      running.push(runtime);
      await runtime.start(await writeScript(SECRET));
      return runtime;
    });
    expect(recorded(runtime).services).toEqual([]);
    await runtime.close();
    expect(recorded(runtime).stops).toBe(0);
  });

  it('stops the service starting when its session fails to start, and closes what it built', async () => {
    const runtime = await Runtime.create(debuggable, { env: { ...env, PORT: '8080', TOKEN: 'x' } });
    jest.spyOn(recorded(runtime), 'start').mockRejectedValue(new Error('port 4711 is taken'));
    await expect(runtime.start(await writeScript(SECRET), { debug: options })).rejects.toThrow('port 4711 is taken');
    await runtime.close();
    expect(recorded(runtime).stops).toBe(0);
  });

  it('stops a session that waits for a debugger when the runtime closes, which ends the start', async () => {
    const runtime = await Runtime.create(debuggable, { env: { ...env, PORT: '8080', TOKEN: 'x' } });
    const session = recorded(runtime);
    // A session that waits until it stops, as one does for a debugger.
    let stopped = (): void => undefined;
    const start = jest.spyOn(session, 'start').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          stopped = () => {
            reject(new Error('The service stopped before a debugger set its breakpoints'));
          };
        }),
    );
    const stop = session.stop.bind(session);
    jest.spyOn(session, 'stop').mockImplementation(async () => {
      stopped();
      await stop();
    });
    const starting = runtime.start(await writeScript(SECRET), { debug: { ...options, wait: true } });
    while (start.mock.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await runtime.close();
    await expect(starting).rejects.toThrow('The service stopped before a debugger set its breakpoints');
    expect(session.stops).toBe(1);
    await runtime.close();
    expect(session.stops).toBe(1);
  });

  it('refuses to debug in a distribution without a debugger, or on several workers', async () => {
    const plain = await Runtime.create(distribution, { env });
    expect(plain.debugger).toBeUndefined();
    await expect(plain.start(await writeScript(HELLO), { debug: options })).rejects.toThrow(
      "The distribution can't debug scripts: its service definition names no debugger",
    );
    await plain.close();

    const several = await Runtime.create(debuggable, { env });
    await expect(
      several.start(await writeScript(HELLO), { debug: options, worker: { number: 1, count: 2 } }),
    ).rejects.toThrow('A service runs in debug mode in one process, not in 2 workers');
    await several.close();
  });
});

describe('Runtime.invoke', () => {
  // The tests' own distribution of apps.
  const apps: Distribution = {
    name: '@tessere/test-apps',
    version: '0.0.0',
    services: fileURLToPath(new URL('../test/app.yaml', import.meta.url)),
  };

  const GREETER = `App
  name = "Greeter"
  command = "greet"
  version = "1.0.0"

  Config
    greeting = %env(GREETING, "Hello")%

  Options
    Option(shout)
      description = "Shout it"
      type = "switch"

  Command(hello)
    description = "Says hello"

    Arguments
      Argument(name)
        description = "Who to greet"

    Workflow(@greet)
      params
        name = {{ command.arguments.name }}
        shout = {{ command.options.shout }}

    Outputs
      Output(text)
        stdout = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string
      shout: boolean

    Result
      message: string

    Steps
      DataStep(message)
        resolver = {{
            const message = \`\${config.greeting}, \${params.name}!\`
            return { message: params.shout ? message.toUpperCase() : message }
          }}`;

  // A stream that keeps what is written to it.
  function recorder(): { write: (text: string) => void; text: () => string } {
    const chunks: string[] = [];
    return {
      write: (text: string) => {
        chunks.push(text);
      },
      text: () => chunks.join(''),
    };
  }

  async function invoke(
    script: string,
    args: readonly string[],
    options: Parameters<Runtime['invoke']>[2] = {},
  ): Promise<{ exitCode: number | null; codes: string[]; stdout: string; stderr: string }> {
    const runtime = await Runtime.create(apps, { env });
    running.push(runtime);
    const stdout = recorder();
    const stderr = recorder();
    const { exitCode, diagnostics } = await runtime.invoke(script, { args, stdout, stderr }, options);
    return { exitCode, codes: diagnostics.map(({ code }) => code), stdout: stdout.text(), stderr: stderr.text() };
  }

  it('runs an app once, for a command line, on the streams it is given, and gives its exit code (CORE-052)', async () => {
    const file = await writeScript(GREETER);
    expect(await invoke(file, ['hello', '--name', 'Ann', '--shout'])).toEqual({
      exitCode: 0,
      codes: [],
      stdout: 'HELLO, ANN!\n',
      stderr: '',
    });
    const wrong = await invoke(file, ['hello']);
    expect(wrong.exitCode).toBe(1);
    expect(wrong.stderr).toContain('Missing or invalid arguments for command: hello');
  });

  it('gives the diagnostics once the script is validated, and runs no app whose script has errors', async () => {
    const given: string[][] = [];
    const file = await writeScript(GREETER.replace('  version = "1.0.0"\n', ''));
    const result = await invoke(file, ['hello', '--name', 'Ann'], {
      validated: (diagnostics) => {
        given.push(diagnostics.map(({ code }) => code));
      },
    });
    expect(result.exitCode).toBeNull();
    expect(result.codes).toContain('DSL_MISSING_REQUIRED');
    expect(given).toEqual([result.codes]);
    expect(result.stdout).toBe('');
  });

  it('tells the kind of the root type, and refuses to start an app, or invoke a service', async () => {
    const app = await Runtime.create(apps, { env });
    running.push(app);
    expect(app.rootType).toEqual({ type: 'App', kind: 'app' });
    await expect(app.start(await writeScript(GREETER))).rejects.toThrow(
      "The root type 'App' is an app, which runs once for each command line: invoke runs it, not start",
    );

    const service = await Runtime.create(distribution, { env });
    running.push(service);
    expect(service.rootType).toEqual({ type: 'Service', kind: 'service' });
    const stream = recorder();
    await expect(
      service.invoke(await writeScript(HELLO), { args: [], stdout: stream, stderr: stream }),
    ).rejects.toThrow(
      "The root type 'Service' is a service, which runs until it is stopped: start runs it, not invoke",
    );
  });

  it('runs one app at a time', async () => {
    const runtime = await Runtime.create(apps, { env });
    running.push(runtime);
    const file = await writeScript(GREETER);
    const stream = recorder();
    const first = runtime.invoke(file, { args: ['hello', '--name', 'Ann'], stdout: stream, stderr: stream });
    // The second call refuses before the first has validated its script.
    await new Promise((resolve) => setImmediate(resolve));
    await expect(runtime.invoke(file, { args: [], stdout: stream, stderr: stream })).rejects.toThrow(
      'The runtime is already running a service',
    );
    expect((await first).exitCode).toBe(0);
  });

  it('runs an app in debug mode, with its command in a frame of its own (DBG-008, APP-016)', async () => {
    const runtime = await Runtime.create(apps, { env });
    running.push(runtime);
    const file = await writeScript(GREETER);
    const stream = recorder();
    const { exitCode } = await runtime.invoke(
      file,
      { args: ['hello', '--name', 'Ann'], stdout: stream, stderr: stream },
      { debug: { host: '127.0.0.1', port: 0, wait: false } },
    );
    expect(exitCode).toBe(0);
    const recording = runtime.debugger;
    if (!(recording instanceof RecordingDebugger)) {
      throw new Error('The distribution has no recording debugger');
    }
    expect(recording.frames.map(({ name, threadName }) => [name, threadName])).toEqual(
      expect.arrayContaining([['Command(hello)', 'greet hello']]),
    );
    expect(recording.points.filter(({ component }) => component.type === 'App').map(({ name }) => name)).toEqual([
      'event',
      'call',
      'reply',
    ]);
    // The session started with the app's places, among them its command.
    expect(recording.services[0]?.places.some(({ kind, id }) => kind === 'command' && id === 'hello')).toBe(true);
  });

  describe('a line that runs no command, for an app whose Config fails (CLI-016)', () => {
    // An app whose Config needs a variable that the tests' environment
    // doesn't set, which a connector and a workflow read.
    const NEEDY = `App
  name = "Greeter"
  command = "greet"
  version = "1.0.0"

  Config
    token = %env(NEEDED_TOKEN)%
    auth = "Bearer {{ config.token }}"
    greeting = %env(GREETING, "Hello")%

  Options
    Option(shout)
      description = "Shout it"
      type = "switch"

  HttpConnector(api)
    Config
      baseUrl = "http://127.0.0.1:1"
      headers
        authorization = {{ config.auth }}

  Command(hello)
    description = "Says hello"

    Arguments
      Argument(name)
        description = "Who to greet"

    Workflow(@greet)
      params
        name = {{ command.arguments.name }}

    Outputs
      Output(text)
        stdout = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string

    Result
      message: string

    Steps
      DataStep(message)
        resolver
          message = "{{ config.greeting }}, {{ params.name }}! ({{ config.token.length }})"`;

    it('answers --help, --version and an empty line without it, and gives 0', async () => {
      const file = await writeScript(NEEDY);
      for (const args of [['--help'], ['-h'], []]) {
        const { exitCode, stdout, stderr } = await invoke(file, args);
        expect({ args, exitCode, stderr }).toEqual({ args, exitCode: 0, stderr: '' });
        expect(stdout).toContain('Usage:\n  greet <command> [arguments] [options]');
        expect(stdout).toMatch(/^ {2}hello +Says hello$/m);
      }
      expect(await invoke(file, ['-q', '--help'])).toEqual({ exitCode: 0, codes: [], stdout: '', stderr: '' });
      const command = await invoke(file, ['hello', '--help']);
      expect(command.exitCode).toBe(0);
      expect(command.stdout).toContain('Says hello');
      expect(command.stdout).toContain('Usage:\n  greet hello [arguments] [options]');
      for (const args of [['--version'], ['-v']]) {
        expect(await invoke(file, args)).toEqual({ exitCode: 0, codes: [], stdout: 'Greeter 1.0.0\n', stderr: '' });
      }
      // A directive given twice is the mistake it is for an app whose Config works.
      const twice = await invoke(file, ['-h', '-h']);
      expect(twice.exitCode).toBe(1);
      expect(twice.stderr).toContain("Unknown command: '-h'");
    });

    it('fails a line that runs a command, as before', async () => {
      const file = await writeScript(NEEDY);
      for (const args of [['hello', '--name', 'Ann'], ['hello'], ['-V'], ['']]) {
        await expect(invoke(file, args)).rejects.toThrow(
          /^Cannot evaluate config\.token in Config at .*: The environment variable 'NEEDED_TOKEN', read at .*, is not set$/,
        );
      }
      // With the variable set, the app runs.
      const runtime = await Runtime.create(apps, { env: { ...env, NEEDED_TOKEN: 't0ken' } });
      running.push(runtime);
      const stdout = recorder();
      const stderr = recorder();
      const { exitCode } = await runtime.invoke(file, { args: ['hello', '--name', 'Ann'], stdout, stderr });
      expect({ exitCode, stdout: stdout.text(), stderr: stderr.text() }).toEqual({
        exitCode: 0,
        stdout: 'Hello, Ann! (5)\n',
        stderr: '',
      });
    });

    it('answers --version for a Config whose secret is not set, without a debug session', async () => {
      const file = await writeScript(NEEDY.replace('token = %env(NEEDED_TOKEN)%', 'token = %secret(NEEDED_TOKEN)%'));
      const runtime = await Runtime.create(apps, { env });
      running.push(runtime);
      const stdout = recorder();
      const stderr = recorder();
      const { exitCode } = await runtime.invoke(
        file,
        { args: ['--version'], stdout, stderr },
        { debug: { host: '127.0.0.1', port: 0, wait: true } },
      );
      expect({ exitCode, stdout: stdout.text() }).toEqual({ exitCode: 0, stdout: 'Greeter 1.0.0\n' });
      const recording = runtime.debugger;
      if (!(recording instanceof RecordingDebugger)) {
        throw new Error('The distribution has no recording debugger');
      }
      expect(recording.services).toEqual([]);
      await expect(invoke(file, ['hello', '--name', 'Ann'])).rejects.toThrow(
        /^Cannot evaluate config\.token in Config at .*: The secret 'NEEDED_TOKEN', read at .*, is not set\. /,
      );
    });

    it("can't show a key of the Config in an App's help, which the script refuses (DSL-092)", async () => {
      // What the help and --version show are plain values in an App, so its
      // lean build never reads a key left out.
      for (const [from, to] of [
        ['version = "1.0.0"', 'version = "{{ config.token }}"'],
        ['name = "Greeter"', 'name = "Greeter {{ config.auth }}"'],
        ['version = "1.0.0"', 'version = %env(APP_VERSION)%'],
        ['description = "Shout it"', 'description = "Shout {{ config.token }}"'],
        ['type = "switch"', 'type = "value"\n      default = {{ config.token }}'],
        ['description = "Says hello"', 'description = "Says {{ config.token }}"'],
      ] as const) {
        const file = await writeScript(NEEDY.replace(from, to));
        expect({ to, ...(await invoke(file, ['--help'])) }).toEqual({
          to,
          exitCode: null,
          codes: ['DSL_NOT_ALLOWED'],
          stdout: '',
          stderr: '',
        });
      }
    });

    describe('of a root whose help may read the Config', () => {
      // A distribution of the test's own whose root, Tool, an IApp, shows a
      // version that may hold an expression, evaluated when it is built, with
      // the real JavaScript engine.
      async function tools(): Promise<Distribution> {
        const dir = await writeProject({
          'services.yaml': [
            'root: Tool',
            'components:',
            '  - tool',
            "  - '@tessere/config'",
            'services:',
            '  Logger:',
            "    class: '@tessere/logger#Logger'",
            "    args: ['fatal', $context, []]",
            '  JavaScriptExpressions:',
            "    class: '@tessere/expression-javascript#ExpressionEngine'",
            'expressions:',
            '  default: js',
            '  engines:',
            "    js: '@JavaScriptExpressions'",
            '',
          ].join('\n'),
          'node_modules/tool/package.json': JSON.stringify({
            name: 'tool',
            version: '1.0.0',
            type: 'module',
            main: 'index.js',
            tessere: { manifest: 'manifest.yaml' },
          }),
          'node_modules/tool/manifest.yaml': [
            'types:',
            '  Tool:',
            '    kind: app',
            '    export: Tool',
            '    id: none',
            '    schema:',
            '      type: object',
            '      properties:',
            '        version: { type: string, x-tessere: { expression: instantiation } }',
            '        Config: { x-tessere: { component: { kind: config } } }',
            '      additionalProperties: false',
            '    construct:',
            '      args: [{ version }, Config]',
            '',
          ].join('\n'),
          'node_modules/tool/index.js': [
            'export class Tool {',
            '  constructor({ version }, config) {',
            '    this.version = version;',
            '    this.config = config;',
            '  }',
            "  getName() { return 'Tool'; }",
            '  getConfig() { return this.config; }',
            '  getConnectors() { return []; }',
            '  getWorkflows() { return []; }',
            '  getWorkflow(id) { throw new Error(`No workflow ${id}`); }',
            '  async run(context, { args, stdout }) {',
            '    stdout.write(args.includes("--version") ? `Tool ${this.version}\\n` : `Ran ${args.join(" ")}\\n`);',
            '    return 0;',
            '  }',
            '}',
            '',
          ].join('\n'),
        });
        await mkdir(join(dir, 'node_modules', '@tessere'));
        for (const name of ['config', 'expression-javascript', 'logger']) {
          await symlink(
            fileURLToPath(new URL(`../../components/${name}`, import.meta.url)),
            join(dir, 'node_modules', '@tessere', name),
            'dir',
          );
        }
        return { name: 'tools', version: '0.0.0', services: join(dir, 'services.yaml') };
      }

      async function run(
        source: string,
        args: readonly string[],
      ): Promise<{ exitCode: number | null; stdout: string }> {
        const runtime = await Runtime.create(await tools(), { env });
        running.push(runtime);
        const stdout = recorder();
        const { exitCode } = await runtime.invoke(await writeScript(source), { args, stdout, stderr: recorder() });
        return { exitCode, stdout: stdout.text() };
      }

      const TOOL = `Tool
  version = "{{ config.release }}"

  Config
    token = %env(NEEDED_TOKEN)%
    auth = "Bearer {{ config.token }}"
    release = "2.0"`;

      it('answers with the keys it can evaluate', async () => {
        expect(await run(TOOL, ['--version'])).toEqual({ exitCode: 0, stdout: 'Tool 2.0\n' });
        await expect(run(TOOL, ['build'])).rejects.toThrow(/^Cannot evaluate config\.token in Config at /);
      });

      it('fails with the error of the whole build when what it shows may read a key left out', async () => {
        for (const version of ['{{ config.token }}', 'v{{ config.auth }}', '{{ Object.keys(config).join() }}']) {
          await expect(run(TOOL.replace('{{ config.release }}', version), ['--version'])).rejects.toThrow(
            /^Cannot evaluate config\.token in Config at .*: The environment variable 'NEEDED_TOKEN', read at .*, is not set$/,
          );
        }
      });
    });
  });
});

describe('Runtime.close', () => {
  it('stops the service that started', async () => {
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await helloOn(port);
      running.push(runtime);
      await runtime.start(await writeScript(HELLO));
      return runtime;
    });
    await runtime.close();
    await expect(fetch(`http://127.0.0.1:${port}/hello`, { method: 'POST' })).rejects.toThrow();
  });
});

describe('the app log', () => {
  type Line = {
    level: string;
    stream: string;
    message: string;
    event?: { name?: string };
    component?: string;
    session?: Record<string, unknown>;
    workflow?: { id: string; stepId?: string };
  };

  // The source with `from` replaced, which must be in it.
  function replaced(source: string, from: string, to: string): string {
    expect(source).toContain(from);
    return source.replace(from, to);
  }

  // The log records written to a stream while `fn` runs.
  async function recordsOn(stream: NodeJS.WriteStream, fn: () => Promise<void>): Promise<Line[]> {
    const lines = await linesOn(stream, fn);
    return lines.filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Line);
  }

  // The log records written to `stream` while the hello script, with `edit`
  // applied, answers one request.
  async function greet(
    stream: NodeJS.WriteStream,
    edit: (source: string) => string,
    logLevel: string,
    status = 200,
  ): Promise<Line[]> {
    const file = await writeScript(edit(HELLO));
    const [, records] = await onFreePort((port) =>
      recordsOn(stream, async () => {
        const runtime = await Runtime.create(distribution, {
          env: { LOG_LEVEL: logLevel, LOG_FORMAT: 'json', PORT: String(port) },
        });
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
          const response = await fetch(`http://127.0.0.1:${port}/hello`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'Ada' }),
          });
          expect(response.status).toBe(status);
        } finally {
          await runtime.close();
        }
      }),
    );
    return records;
  }

  it('goes with the system log, at its level, until the script configures one', async () => {
    const records = await greet(process.stdout, (source) => source, 'info');
    const app = records.filter(({ stream }) => stream === 'app');
    expect(app.map(({ event }) => event?.name)).toEqual(['request.completed']);
    expect(app[0]).toMatchObject({
      level: 'INFO',
      message: 'The request was answered',
      event: { type: 'HttpListener', data: { route: 'hello', responder: 'greeting', statusCode: 200 } },
      component: 'api',
      session: { id: expect.any(String) },
    });
    // The listener reports the request after its workflow has ended.
    expect(app[0]).not.toHaveProperty('workflow');
    expect(records.some(({ stream }) => stream === 'system')).toBe(true);
  });

  it("goes to the script's sinks, from its level, with what log steps and logLevel add", async () => {
    const edit = (source: string): string =>
      replaced(
        replaced(
          replaced(
            source,
            '  HttpListener(api)\n',
            `  Logger
    level = "warn"

    Sinks
      ConsoleSink
        output = "stderr"
        format = "json"

  HttpListener(api)\n`,
          ),
          '    Steps\n',
          `    Steps
      LogStep(note)
        level = "warn"
        message = "Greeting someone"
        data = {{ params.name }}
`,
        ),
        '      DataStep(message)\n',
        '      DataStep(message)\n        logLevel = "debug"\n',
      );
    const records = await greet(process.stderr, edit, 'fatal');
    expect(records.map(({ stream, event }) => `${stream} ${event?.name}`)).toEqual([
      'app outcome.logged',
      'app step.started',
      'app step.completed',
    ]);
    expect(records[0]).toMatchObject({
      level: 'WARN',
      message: 'Greeting someone',
      event: { type: 'LogStep', data: 'Ada' },
      component: 'note',
      session: { id: expect.any(String) },
      workflow: { id: 'greet', stepId: 'note' },
    });
    expect(records[2]).toMatchObject({
      level: 'DEBUG',
      event: { data: { output: { message: 'Hello, Ada!' } } },
      workflow: { stepId: 'message' },
    });
    expect(JSON.stringify(records)).not.toContain('logLevel');
  });

  it('says where and why an assertion failed, and answers it with a 500', async () => {
    const edit = (source: string): string =>
      replaced(
        source,
        '    Steps\n',
        `    Steps
      AssertStep(known)
        condition = {{ params.name !== "Ada" }}
        message = "Ada is not expected here"
        data
          name = {{ params.name }}
`,
      );
    const records = await greet(process.stdout, edit, 'warn', 500);
    const app = records.filter(({ stream }) => stream === 'app');
    expect(app.map(({ level, event }) => `${level} ${event?.name}`)).toEqual([
      'ERROR assertion.failed',
      'WARN step.failed',
      'ERROR workflow.failed',
      expect.stringMatching(/ request\.failed$/),
    ]);
    expect(app[0]).toMatchObject({
      message: 'An assertion failed',
      event: {
        type: 'AssertStep',
        data: {
          message: 'Ada is not expected here',
          condition: {
            expression: 'params.name !== "Ada"',
            location: expect.stringMatching(/\.tess:\d+:\d+$/),
            value: 'false',
          },
          data: { name: 'Ada' },
        },
      },
      component: 'known',
      workflow: { id: 'greet', stepId: 'known' },
    });
    expect(app[2]).toMatchObject({
      event: {
        data: {
          step: 'known',
          error: {
            code: 'WORKFLOW_ASSERTION_FAILED',
            message: expect.stringMatching(
              /^The assertion of step 'known' failed: Ada is not expected here \(its condition `params\.name !== "Ada"` at \S+\.tess:\d+:\d+ gave false\)$/,
            ),
          },
        },
      },
    });
  });

  it("ties every record of a request to its session, with what the listener's session mapping gives", async () => {
    const edit = (source: string): string =>
      replaced(
        source,
        '  HttpListener(api)\n',
        `  HttpListener(api)
    Session
      caller = {{ request.body.name }}
      absent = {{ request.headers["x-absent"] }}
`,
      );
    const records = await greet(process.stdout, edit, 'debug');
    const app = records.filter(({ stream }) => stream === 'app');
    expect(app.map(({ event }) => event?.name)).toEqual([
      'request.received',
      'workflow.started',
      'step.started',
      'step.completed',
      'workflow.completed',
      'request.completed',
    ]);
    const [first] = app;
    expect(first?.session).toEqual({ id: expect.any(String), caller: 'Ada' });
    expect(app.every(({ session }) => JSON.stringify(session) === JSON.stringify(first?.session))).toBe(true);
  });
});
