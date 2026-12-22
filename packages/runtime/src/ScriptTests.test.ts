import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from '@jest/globals';
import { RecordingDebugger } from '@tessere/core';
import { passed, reportLines } from '@tessere/test';
import type { FileResult } from '@tessere/test';
import type { Distribution } from './Distribution';
import { Runtime } from './Runtime';

// `Runtime.test`: the tests of a script, in its *.test.tess files, run on a
// distribution of the tests' own, with every connector and model mocked. Each test
// here writes a project of its own (NFR-018).

// The distribution these tests run scripts on: their own, test/services.yaml,
// with only the components they use, so that what the Standard Distribution
// wires can't change what they test.
const distribution: Distribution = {
  name: '@tessere/test-distribution',
  version: '0.0.0',
  services: fileURLToPath(new URL('../test/services.yaml', import.meta.url)),
};

const runtimes: Runtime[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writeProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-tests-'));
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

async function runtime(): Promise<Runtime> {
  const created = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal' } });
  runtimes.push(created);
  return created;
}

// A shop: a workflow that prices a parcel from a rate an API gives, a
// workflow a route calls, and a schedule.
const SCRIPT = `Service
  name = "Shop"

  Config
    api_url = %env(API_URL)%
    vat = %env(VAT, "0.21")%

  HttpConnector(rates)
    Config
      baseUrl = {{ config.api_url }}

  HttpListener(web)
    Config
      port = 8080
    Routes
      Route(quote)
        method = "POST"
        path = "/quote"
        Handlers
          Handler
            Workflow(@price)
              params
                weight = {{ request.body?.weight }}
            Responders
              Responder
                statusCode = 200
                body = {{ workflow }}

  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 2 * * *"
        Workflow(@price)
          params
            weight = 1

  Workflow(price)
    Params
      weight: number
      Rules
        Rule(heavy)
          path = "weight"
          condition = {{ params.weight <= 20 }}
          error
            code = "TOO_HEAVY"
    Result
      cost: number
      resolver = {{ ({ cost: state.rate.data.base + params.weight * state.rate.data.perKg }) }}
    Steps
      ConnectorStep(rate)
        connector = @rates
        options
          method = "GET"
          path = "/rates/nl"
      DataStep(doubled)
        resolver = {{ state.rate.data.base * 2 }}
`;

const TESTS = `TestSuite
  description = "Prices"
  env
    API_URL = "http://rates.test"

  Mocks
    Connector(@rates)
      Call(rate)
        request
          method = "GET"
          path = "/rates/nl"
        response
          status = 200
          data
            base = 4.5
            perKg = 1

  Test(two-kilos)
    description = "4.5 and 1 a kilo"
    Workflow(@price)
      params
        weight = 2
    Expect
      result
        cost = 6.5
      state
        rate
          status = 200
          statusText = ""
      Check(cost)
        value = {{ result.cost }}
        closeTo = 6.5

  Test(too-heavy)
    Workflow(@price)
      params
        weight = 25
    Expect
      outcome = "rejected"
      error
        problems
          - rule = "heavy"

  Test(doubled)
    Workflow(@price)
      step = "doubled"
      params
        weight = 1
      state
        rate
          data
            base = 3
    Expect
      value = 6

  Test(quote)
    Listener(@web)
      event
        method = "POST"
        path = "/quote"
        body
          weight = 2
    Expect
      reply
        statusCode = 200
        body
          cost = 6.5

  Test(nightly)
    Mocks
      Workflow(@price)
        Call
          times = 1
          params
            weight = 1
          result
            cost = 1
    Listener(@jobs)
      event
        schedule = "nightly"
        time = "2026-11-25T02:00:00Z"
    Expect
      reply
        outcome = "completed"
        result
          cost = 1
`;

function failuresOf(files: readonly FileResult[]): Record<string, string[]> {
  return Object.fromEntries(
    files.flatMap((file) => file.tests.map((test) => [test.id, test.failures.map(({ message }) => message)])),
  );
}

describe('Runtime.test', () => {
  it('runs every test of each test file, with mocks in place of what the script calls', async () => {
    const dir = await writeProject({ 'index.tess': SCRIPT, 'index.test.tess': TESTS });
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    expect(result.diagnostics).toEqual([]);
    expect(result.files.map(({ file, problems }) => [file, problems])).toEqual([[join(dir, 'index.test.tess'), []]]);
    // The report names the file by its suite's description.
    expect(result.files[0]?.description).toBe('Prices');
    expect(failuresOf(result.files)).toEqual({
      'two-kilos': [],
      'too-heavy': [],
      doubled: [],
      quote: [],
      nightly: [],
    });
    expect(passed(result.files)).toBe(true);
    expect(result.files[0]?.tests[0]?.description).toBe('4.5 and 1 a kilo');
  });

  it('reports what a test found wrong, with the app log of its run, and a call no mock answers', async () => {
    const dir = await writeProject({
      'index.tess': SCRIPT,
      'index.test.tess': `TestSuite
  env
    API_URL = "http://rates.test"
  Test(wrong)
    Mocks
      Connector(@rates)
        Call
          times = 2
          request
            path = "/rates/de"
          response
            status = 200
    Workflow(@price)
      params
        weight = 2
`,
    });
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    const [test] = result.files[0]?.tests ?? [];
    expect(test?.failures.map(({ message }) => message)).toEqual([
      'outcome: expected completed, got failed',
      'No call of the mock of @rates answers the request {"method":"GET","path":"/rates/nl"}:\n- its call 1: request.path: expected "/rates/de", got "/rates/nl"',
      'The call 1 of the mock of @rates must be made 2 times, but was made 0 times',
    ]);
    expect(test?.failures[0]?.source?.file).toBe(join(dir, 'index.test.tess'));
    expect(test?.log.map((record) => (record.event as { name: string }).name)).toEqual([
      'workflow.started',
      'step.started',
      'step.failed',
      'workflow.failed',
    ]);
    expect(passed(result.files)).toBe(false);
    expect(reportLines(result.files, { relativeTo: dir }).at(-1)).toBe('1 file, 1 test: 0 passed, 1 failed');
  });

  it('refuses every call of a connector or a model that no mock names', async () => {
    const dir = await writeProject({
      'index.tess': SCRIPT,
      'index.test.tess': `TestSuite
  env
    API_URL = "http://rates.test"
  Test(unmocked)
    Workflow(@price)
      params
        weight = 2
    Expect
      outcome = "failed"
`,
    });
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    expect(failuresOf(result.files)).toEqual({
      unmocked: [
        'No mock answers the call of @rates, with the request {"method":"GET","path":"/rates/nl"}: mock it with Connector(@rates)',
      ],
    });
  });

  it("runs only the tests named, of a directory's files, against the script named, and a test whose service can't be built fails", async () => {
    const dir = await writeProject({
      'index.tess': SCRIPT,
      'tests/prices.test.tess': TESTS,
      'tests/broken.test.tess': `TestSuite
  Test(no-env)
    Workflow(@price)
      params
        weight = 2
`,
      'elsewhere/ignored.test.tess': 'TestSuite\n',
      'tests/node_modules/pkg/skipped.test.tess': 'not even a script',
    });
    const created = await runtime();
    const script = join(dir, 'index.tess');
    const only = await created.test(join(dir, 'tests'), { script, only: ['doubled', 'no-env'] });
    expect(only.files.map(({ file }) => file)).toEqual([
      join(dir, 'tests/broken.test.tess'),
      join(dir, 'tests/prices.test.tess'),
    ]);
    expect(failuresOf(only.files)).toEqual({
      'no-env': [
        expect.stringContaining(
          "The service can't be built for the test: Cannot evaluate config.api_url",
        ) as unknown as string,
      ],
      doubled: [],
    });
    const none = await created.test(join(dir, 'tests'), { script, only: ['nothing'] });
    expect(none.files).toEqual([]);
  });

  it('runs no tests of a script with errors, nor of a test file with errors, but those of the others', async () => {
    const broken = await writeProject({ 'index.tess': 'Service\n  name = 1\n', 'index.test.tess': TESTS });
    const created = await runtime();
    const failed = await created.test(join(broken, 'index.test.tess'));
    expect(failed.files).toEqual([
      {
        file: join(broken, 'index.test.tess'),
        script: join(broken, 'index.tess'),
        problems: ['Not run: its script has errors'],
        tests: [],
      },
    ]);
    expect(failed.diagnostics.map(({ code }) => code)).toContain('DSL_INVALID_VALUE');

    const dir = await writeProject({
      'index.tess': SCRIPT,
      'a.test.tess': TESTS,
      'b.test.tess': `TestSuite
  Test(wrong)
    Workflow(@nothing)
`,
      'c.test.tess': `TestSuite
  env
    API_URL = "http://rates.test"
  Test(missing-step)
    Workflow(@price)
      step = "nope"
      params
        weight = 1
`,
    });
    // None of them tests a file: each is checked against the main file beside it.
    const result = await created.test(dir);
    const [a, b, c] = result.files;
    expect(a?.tests).toHaveLength(5);
    expect(b?.tests).toEqual([]);
    expect(b?.problems).toEqual([
      expect.stringContaining("Nothing is defined with the id 'nothing'") as unknown as string,
    ]);
    expect(c?.tests[0]?.failures.map(({ message }) => message)).toEqual([
      "@price has no step 'nope'. Its steps: rate, doubled",
    ]);
    expect(passed(result.files)).toBe(false);
  });

  it("runs the tests of nested suites, with each level's calls tried before those around it", async () => {
    const dir = await writeProject({
      'index.tess': SCRIPT,
      'index.test.tess': `TestSuite
  env
    API_URL = "http://rates.test"

  Mocks
    Connector(@rates)
      Call(nl)
        request
          path = "/rates/nl"
        response
          status = 200
          data
            base = 4.5
            perKg = 1

  Test(file-rates)
    Workflow(@price)
      params
        weight = 2
    Expect
      result
        cost = 6.5

  TestSuite(dearer)
    description = "Rates that went up"

    Mocks
      Connector(@rates)
        Call(up)
          request
            path = "/rates/nl"
          response
            status = 200
            data
              base = 5
              perKg = 2

    Test(suite-rates)
      Workflow(@price)
        params
          weight = 2
      Expect
        result
          cost = 9

    TestSuite(dearest)
      Test(own-rates)
        Mocks
          Connector(@rates)
            Call(peak)
              times = 1
              request
                path = "/rates/nl"
              response
                status = 200
                data
                  base = 10
                  perKg = 10
        Workflow(@price)
          params
            weight = 1
        Expect
          result
            cost = 20

      Test(replaced)
        Mocks
          Connector(@rates)
            replace = true
            Call(elsewhere)
              request
                path = "/rates/de"
              response
                status = 200
        Workflow(@price)
          params
            weight = 1
        Expect
          outcome = "failed"
`,
    });
    const created = await runtime();
    const result = await created.test(join(dir, 'index.test.tess'));
    expect(failuresOf(result.files)).toEqual({
      'file-rates': [],
      'suite-rates': [],
      'own-rates': [],
      replaced: [
        'No call of the mock of @rates answers the request {"method":"GET","path":"/rates/nl"}:\n- its call \'elsewhere\': request.path: expected "/rates/de", got "/rates/nl"',
      ],
    });
    expect(result.files[0]?.tests.map(({ suites }) => suites?.map(({ id }) => id))).toEqual([
      [],
      ['dearer'],
      ['dearer', 'dearest'],
      ['dearer', 'dearest'],
    ]);
    expect(reportLines(result.files, { relativeTo: dir }).slice(0, 6)).toEqual([
      'index.test.tess',
      '  ✓ file-rates',
      '  dearer: Rates that went up',
      '    ✓ suite-rates',
      '    dearest',
      '      ✓ own-rates',
    ]);

    // --only names a suite, which runs every test in it, at any depth.
    const only = await created.test(join(dir, 'index.test.tess'), { only: ['dearest'] });
    expect(only.files[0]?.tests.map(({ id }) => id)).toEqual(['own-rates', 'replaced']);
  });

  it('gives every level its fixtures, to its mocks, calls and expectations, and reads them from files', async () => {
    const dir = await writeProject({
      'index.tess': SCRIPT,
      'fixtures/rates.json': '{ "base": 4.5, "perKg": 1 }',
      'index.test.tess': `TestSuite
  env
    API_URL = "http://rates.test"

  fixtures
    rates = %json("fixtures/rates.json")%
    path = "/rates/nl"

  Mocks
    Connector(@rates)
      Call
        request
          path = {{ fixtures.path }}
        response = {{ ({ status: 200, data: fixtures.rates }) }}

  Test(from-the-file)
    Workflow(@price)
      params
        weight = {{ fixtures.rates.perKg * 2 }}
    Expect
      result
        cost = {{ fixtures.rates.base + 2 }}
      Check
        value = {{ result.cost }}
        equals = {{ fixtures.rates.base + 2 }}

  TestSuite(heavier)
    fixtures
      weight = 10

    Test(from-the-suite)
      fixtures
        cost = 14.5
      Workflow(@price)
        params
          weight = {{ fixtures.weight }}
      Expect
        that = {{ result.cost === fixtures.cost }}
`,
    });
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    expect(result.files[0]?.problems).toEqual([]);
    expect(failuresOf(result.files)).toEqual({ 'from-the-file': [], 'from-the-suite': [] });
  });

  it("reads the values of process each level pins, in place of the machine's, and the machine's others", async () => {
    const dir = await writeProject({
      'index.tess': `Service
  name = "Workers"

  Config
    workers = {{ process.cpus * 2 }}
    pid = {{ process.pid }}

  HttpListener(web)
    Config
      port = 8080
    Routes
      Route(count)
        method = "GET"
        path = "/count"
        Handlers
          Handler
            Workflow(@count)
            Responders
              Responder
                body = {{ workflow }}

  Workflow(count)
    Result
      workers: integer
      pid: integer
      resolver = {{ ({ workers: config.workers, pid: config.pid }) }}
    Steps
      DataStep(nothing)
        resolver = {{ null }}
`,
      'index.test.tess': `TestSuite
  process
    cpus = 3

  Test(three)
    Workflow(@count)
    Expect
      result
        workers = 6
        pid = ${process.pid}

  TestSuite(more)
    process
      cpus = 4

    Test(four)
      Workflow(@count)
      Expect
        that = {{ result.workers === 8 }}

  Test(unknown)
    process
      cpu = 2
    Workflow(@count)
`,
    });
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    expect(result.diagnostics.map(({ message }) => message)).toEqual([]);
    expect(result.files[0]?.problems).toEqual([]);
    expect(failuresOf(result.files)).toEqual({
      three: [],
      four: [],
      unknown: [
        "The service can't be built for the test: Cannot pin process.cpu, which the distribution doesn't give. It gives: pid, cpus",
      ],
    });
  });

  it('builds the workflows that the fields of one request run at once, and what they share, as the service does', async () => {
    const dir = await writeProject({
      'schema.graphql': `type Query {
  greet: String!
  hello: String!
}
`,
      'index.tess': `Service
  name = "Greetings"

  GraphqlListener(api)
    Config
      port = 4000
      schema = %file("schema.graphql")%
    Queries
      Query(greet)
        Workflow(@greet)
      Query(hello)
        Workflow(@hello)

  Workflow(greet)
    Result: string
      resolver = {{ "Hi " + state.name }}
    Steps
      WorkflowStep(name)
        workflow = @name

  Workflow(hello)
    Result: string
      resolver = {{ "Hello " + state.name }}
    Steps
      WorkflowStep(name)
        workflow = @name

  Workflow(name)
    Result: string
    Steps
      DataStep(name)
        resolver = {{ "Ada" }}
`,
      'index.test.tess': `TestSuite
  Test(at-once)
    Listener(@api)
      event
        query = "{ a: greet b: greet c: hello }"
    Expect
      reply
        status = 200
        data
          a = "Hi Ada"
          b = "Hi Ada"
          c = "Hello Ada"
`,
    });
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    expect(result.diagnostics.map(({ message }) => message)).toEqual([]);
    expect(result.files[0]?.problems).toEqual([]);
    expect(failuresOf(result.files)).toEqual({ 'at-once': [] });
  });

  it('evaluates the Telemetry values of what a test runs, and fails a test whose run warns of one (TEST-016)', async () => {
    const dir = await writeProject({
      'index.tess': `Service
  name = "Orders"

  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 2 * * *"
        Workflow(@order)
          params
            id = 1

  Workflow(order)
    Params
      id: integer
    Result: any
    Telemetry
      order = {{ params.id }}
    Steps
      DataStep(found)
        resolver = {{ params.id === 1 ? { item: "Kettle" } : null }}
        Telemetry
          item = {{ state.found.item }}
`,
      'index.test.tess': `TestSuite
  Test(found)
    Workflow(@order)
      params
        id = 1
  Test(missing)
    Workflow(@order)
      params
        id = 2
`,
    });
    const result = await (await runtime()).test(dir);
    const [file] = result.files;
    const [found, missing] = file?.tests ?? [];
    expect(found?.failures).toEqual([]);
    expect(missing?.failures).toEqual([
      {
        message:
          "The Telemetry value 'item' of DataStep(found) failed: Cannot read properties of null (reading 'item')",
        source: expect.objectContaining({ file: join(dir, 'index.tess'), line: 21, column: 17 }) as unknown,
      },
    ]);
  });

  it('fails a test whose run has a Telemetry value that fails, in a block whose log level leaves out warnings (TEST-016)', async () => {
    const dir = await writeProject({
      'index.tess': `Service
  name = "Orders"

  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 2 * * *"
        Workflow(@order)
          params
            id = 1

  Workflow(order)
    logLevel = "error"
    Params
      id: integer
    Result: any
    Steps
      DataStep(found)
        resolver = {{ null }}
        Telemetry
          item = {{ state.found.item }}
`,
      'index.test.tess': `TestSuite
  Test(missing)
    Workflow(@order)
      params
        id = 2
`,
    });
    const result = await (await runtime()).test(dir);
    const [missing] = result.files[0]?.tests ?? [];
    expect(missing?.failures).toEqual([
      {
        message:
          "The Telemetry value 'item' of DataStep(found) failed: Cannot read properties of null (reading 'item')",
        source: expect.objectContaining({ file: join(dir, 'index.tess'), line: 20, column: 17 }) as unknown,
      },
    ]);
    // The log, at the workflow's level, doesn't have it.
    expect(JSON.stringify(missing?.log)).not.toContain('telemetry.failed');
  });

  it('refuses to run while it runs a service', async () => {
    const [, { created, dir }] = await onFreePort(async (port) => {
      const dir = await writeProject({
        'index.tess': `Service
  name = "Idle"
  HttpListener(web)
    Config
      port = ${port}
      host = "127.0.0.1"
    Routes
      Route(health)
        method = "GET"
        path = "/health"
        Handlers
          Handler
            Responders
              Responder
                body = "ok"
`,
      });
      const created = await runtime();
      await created.start(join(dir, 'index.tess'));
      return { created, dir };
    });
    await expect(created.test(join(dir, 'index.test.tess'))).rejects.toThrow(
      'The runtime is already running a service',
    );
  });
});

describe('Runtime.test in debug mode (DBG-008, TEST-014)', () => {
  // The distribution of these tests, with Core's recording debugger as its
  // debug session.
  const debuggable: Distribution = {
    ...distribution,
    services: fileURLToPath(new URL('../test/debugger.yaml', import.meta.url)),
  };
  const options = { host: '127.0.0.1', port: 0, wait: false };

  async function debugging(): Promise<{ runtime: Runtime; recording: RecordingDebugger }> {
    const created = await Runtime.create(debuggable, { env: { LOG_LEVEL: 'fatal' } });
    runtimes.push(created);
    const { debugger: recording } = created;
    if (!(recording instanceof RecordingDebugger)) {
      throw new Error('The distribution has no recording debugger');
    }
    return { runtime: created, recording };
  }

  it('starts the session once every test file is checked, and runs each test in a frame of its own', async () => {
    const dir = await writeProject({ 'index.tess': SCRIPT, 'index.test.tess': TESTS });
    const file = join(dir, 'index.test.tess');
    const { runtime: debugged, recording } = await debugging();
    // Paused at the start of the first test, the session reads its config.
    recording.pauseAt(({ name, frame }) => name === 'test' && frame?.name === 'Test(two-kilos)');
    const running = debugged.test(file, { debug: options });
    await recording.nextPause();
    const [service] = recording.services;
    expect(service?.options).toEqual(options);
    expect(service?.config).toEqual({ api_url: 'http://rates.test', vat: '0.21' });
    expect(service?.secrets).toEqual([]);
    expect(service?.versions.distribution).toEqual({ name: '@tessere/test-distribution', version: '0.0.0' });
    // Breakpoints go on the definitions of the test file and of its script.
    const kinds = (path: string) => [
      ...new Set(service?.places.filter(({ source }) => source.file === path).map(({ kind }) => kind)),
    ];
    expect(kinds(file).sort()).toEqual(['call', 'mock', 'test']);
    expect(kinds(join(dir, 'index.tess')).sort()).toEqual(['call', 'responder', 'route', 'step', 'workflow']);
    recording.resume();
    const result = await running;
    expect(passed(result.files)).toBe(true);
    // Once the tests have run, the session stops, and has no test's config.
    expect(recording.stops).toBe(1);
    expect(service?.config).toEqual({});

    const tests = recording.frames.filter(({ parent }) => parent === undefined);
    expect(tests.map(({ name, threadName }) => [name, threadName])).toEqual([
      ['Test(two-kilos)', '4.5 and 1 a kilo'],
      ['Test(too-heavy)', 'Test(too-heavy)'],
      ['Test(doubled)', 'Test(doubled)'],
      ['Test(quote)', 'Test(quote)'],
      ['Test(nightly)', 'Test(nightly)'],
    ]);
    // What a test's call runs is in its frame, on its thread.
    const [first] = tests;
    const workflow = recording.frames.find(({ name, parent }) => name === 'Workflow(@price)' && parent === first);
    expect(workflow?.threadId).toBe(first?.threadId);
    const ofFirst = recording.points.filter(({ threadId }) => threadId === first?.threadId).map(({ name }) => name);
    expect(ofFirst.slice(0, 4)).toEqual(['test', 'call', 'start', 'step']);
    expect(ofFirst).toEqual(expect.arrayContaining(['mock', 'answer', 'expect', 'check']));
    expect(recording.named('call')[0]?.values).toEqual({ params: { weight: 2 } });
  });

  it('ends the run when the debugger ends it: the tests that had not run fail, saying so', async () => {
    const dir = await writeProject({ 'index.tess': SCRIPT, 'index.test.tess': TESTS });
    const { runtime: debugged, recording } = await debugging();
    recording.pauseAt(({ name }) => name === 'test');
    const running = debugged.test(join(dir, 'index.test.tess'), { debug: options });
    await recording.nextPause();
    // As the session does for a debugger that ends it.
    await recording.services[0]?.stop();
    const result = await running;
    expect(failuresOf(result.files)).toEqual({
      'two-kilos': [],
      'too-heavy': ['Not run: the debugger ended the tests'],
      doubled: ['Not run: the debugger ended the tests'],
      quote: ['Not run: the debugger ended the tests'],
      nightly: ['Not run: the debugger ended the tests'],
    });
    expect(recording.stops).toBe(1);
  });

  it("refuses in a distribution that can't debug, before anything runs", async () => {
    const dir = await writeProject({ 'index.tess': SCRIPT, 'index.test.tess': TESTS });
    await expect((await runtime()).test(join(dir, 'index.test.tess'), { debug: options })).rejects.toThrow(
      "The distribution can't debug scripts",
    );
  });
});

// A project laid out as the tea shop example is: a main file in src/, which
// imports the files of its workflows, each with a test file beside it.
// dev.tess is a second main file, which imports one of them, and
// dist/index.tess a bundle, which imports none.
const LAYOUT: Record<string, string> = {
  'src/index.tess': `Service
  name = "Shop"

  Config
    rate = 2

  import "workflow/web/quote.tess"
  import "workflow/web/checkout.tess"

  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 2 * * *"
        Workflow(@quote)
          params
            weight = 1
`,
  'src/dev.tess': `Service
  name = "Shop, for development"

  Config
    rate = 3

  import "workflow/web/quote.tess"

  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 2 * * *"
        Workflow(@quote)
          params
            weight = 1
`,
  'src/workflow/web/quote.tess': `Workflow(quote)
  Params
    weight: number
  Result
    cost: number
    resolver = {{ ({ cost: state.cost }) }}
  Steps
    DataStep(cost)
      resolver = {{ params.weight * config.rate }}
`,
  // The cost depends on the rate of the script the test is checked against.
  'src/workflow/web/quote.test.tess': `TestSuite
  Test(two-kilos)
    Workflow(@quote)
      params
        weight = 2
    Expect
      that = {{ result.cost === 2 * config.rate }}
`,
  'src/workflow/web/checkout.tess': `Workflow(checkout)
  Params
    weight: number
  Result
    total: number
    resolver = {{ ({ total: state.total }) }}
  Steps
    DataStep(total)
      resolver = {{ 10 + params.weight * config.rate }}
`,
  'src/workflow/web/checkout.test.tess': `TestSuite
  Test(ten-and-shipping)
    Workflow(@checkout)
      params
        weight = 1
    Expect
      result
        total = 12
`,
  // A test file that tests no file of its own.
  'src/workflow/web/notes.test.tess': `TestSuite
  Test(nothing-weighs-nothing)
    Workflow(@quote)
      params
        weight = 0
    Expect
      result
        cost = 0
`,
  // A file that no script imports.
  'src/workflow/unused.tess': `Workflow(unused)
  Steps
    DataStep(one)
      resolver = {{ 1 }}
`,
  'src/workflow/unused.test.tess': `TestSuite
  Test(one)
    Workflow(@unused)
`,
  'dist/index.tess': `Service
  name = "Shop"

  Workflow(quote)
    Steps
      DataStep(cost)
        resolver = {{ 0 }}

  ScheduleListener(jobs)
    Schedules
      Schedule(nightly)
        cron = "0 2 * * *"
        Workflow(@quote)
          params
            weight = 1
`,
  'src/data.yaml': 'rate: 2\n',
};

describe('Runtime.test of a path', () => {
  // Each test file, and the script it ran against, relative to the project.
  const runs = (dir: string, files: readonly FileResult[]) =>
    files.map(({ file, script, problems, tests }) => ({
      file: file.slice(dir.length + 1),
      ...(script === undefined ? {} : { script: script.slice(dir.length + 1) }),
      ...(problems.length > 0 ? { problems } : {}),
      passed: tests.filter(({ failures }) => failures.length === 0).length,
    }));

  it('runs every test file of a directory, at any depth, against the scripts that hold the file each tests', async () => {
    const dir = await writeProject(LAYOUT);
    const result = await (await runtime()).test(dir);
    expect(result.diagnostics).toEqual([]);
    expect(runs(dir, result.files)).toEqual([
      {
        file: 'src/workflow/unused.test.tess',
        problems: [expect.stringContaining('No script holds unused.tess, the file it tests')],
        passed: 0,
      },
      { file: 'src/workflow/web/checkout.test.tess', script: 'src/index.tess', passed: 1 },
      // A test file that tests no file is checked against the main files
      // nearest to it.
      { file: 'src/workflow/web/notes.test.tess', script: 'src/dev.tess', passed: 1 },
      { file: 'src/workflow/web/notes.test.tess', script: 'src/index.tess', passed: 1 },
      { file: 'src/workflow/web/quote.test.tess', script: 'src/dev.tess', passed: 1 },
      { file: 'src/workflow/web/quote.test.tess', script: 'src/index.tess', passed: 1 },
    ]);
    // A directory below the main files finds them above it.
    const below = await (await runtime()).test(join(dir, 'src/workflow/web'));
    expect(runs(dir, below.files).map(({ file, script }) => `${file} ${script ?? ''}`)).toEqual([
      'src/workflow/web/checkout.test.tess src/index.tess',
      'src/workflow/web/notes.test.tess src/dev.tess',
      'src/workflow/web/notes.test.tess src/index.tess',
      'src/workflow/web/quote.test.tess src/dev.tess',
      'src/workflow/web/quote.test.tess src/index.tess',
    ]);
    // The report names the script of each file, since there are two.
    expect(reportLines(below.files, { relativeTo: dir })[0]).toBe(
      'src/workflow/web/checkout.test.tess, against src/index.tess',
    );
  });

  it('runs one test file, against each script that holds the file it tests', async () => {
    const dir = await writeProject(LAYOUT);
    const created = await runtime();
    const one = await created.test(join(dir, 'src/workflow/web/checkout.test.tess'));
    expect(runs(dir, one.files)).toEqual([
      { file: 'src/workflow/web/checkout.test.tess', script: 'src/index.tess', passed: 1 },
    ]);
    // Both main files import quote.tess, so its test file runs against each.
    const both = await created.test(join(dir, 'src/workflow/web/quote.test.tess'));
    expect(runs(dir, both.files)).toEqual([
      { file: 'src/workflow/web/quote.test.tess', script: 'src/dev.tess', passed: 1 },
      { file: 'src/workflow/web/quote.test.tess', script: 'src/index.tess', passed: 1 },
    ]);
    // A test file whose file no script holds can't run, and says why.
    const unheld = await created.test(join(dir, 'src/workflow/unused.test.tess'));
    expect(unheld.files[0]?.problems).toEqual([
      "No script holds unused.tess, the file it tests: it isn't a main file, and the main files nearest to it don't import it: ../dev.tess, ../index.tess. Name its script with --script",
    ]);
  });

  it('checks every test file against the script named', async () => {
    const dir = await writeProject(LAYOUT);
    const created = await runtime();
    const script = join(dir, 'src/dev.tess');
    const named = await created.test(join(dir, 'src/workflow/web/quote.test.tess'), { script });
    expect(runs(dir, named.files)).toEqual([
      { file: 'src/workflow/web/quote.test.tess', script: 'src/dev.tess', passed: 1 },
    ]);
    // dev.tess doesn't import checkout.tess, so the test of checkout fails.
    const all = await created.test(join(dir, 'src/workflow/web'), { script });
    expect(runs(dir, all.files).map(({ file, passed: count }) => `${file} ${count}`)).toEqual([
      'src/workflow/web/checkout.test.tess 0',
      'src/workflow/web/notes.test.tess 1',
      'src/workflow/web/quote.test.tess 1',
    ]);
  });

  it("refuses a path that isn't there, or is neither a directory nor a test file, and searches no higher than the root", async () => {
    const dir = await writeProject(LAYOUT);
    const created = await runtime();
    await expect(created.test(join(dir, 'missing'))).rejects.toThrow('No such file or directory');
    await expect(created.test(join(dir, 'src/data.yaml'))).rejects.toThrow(
      'is neither a directory nor a test file, *.test.tess',
    );
    // A file of a script isn't a test file, but the error names its test file.
    await expect(created.test(join(dir, 'src/workflow/web/quote.tess'))).rejects.toThrow(
      `quote.tess is neither a directory nor a test file, *.test.tess: its tests are in ${join(dir, 'src/workflow/web/quote.test.tess')}`,
    );
    await expect(created.test(join(dir, 'src/index.tess'))).rejects.toThrow(
      /index\.tess is neither a directory nor a test file, \*\.test\.tess$/,
    );
    const bounded = await created.test(join(dir, 'src/workflow/web/notes.test.tess'), {
      root: join(dir, 'src/workflow'),
    });
    expect(bounded.files[0]?.problems).toEqual([
      'No main file is in its directory or above. Name its script with --script',
    ]);
  });

  it('names the files relative to the working directory for a relative path, as validate does', async () => {
    const dir = await writeProject({
      ...LAYOUT,
      'src/workflow/web/checkout.test.tess': 'TestSuite\n  Test(x)\n    Workflow(@nothing)\n',
    });
    const path = relative(process.cwd(), join(dir, 'src/workflow/web/checkout.test.tess'));
    const result = await (await runtime()).test(path);
    expect(result.files.map(({ file, script }) => [file, script])).toEqual([
      [path, relative(process.cwd(), join(dir, 'src/index.tess'))],
    ]);
    expect(result.files[0]?.problems[0]).toMatch(
      new RegExp(`^${path.replaceAll('.', '\\.')}:3:5: error DSL_UNRESOLVED_REFERENCE`),
    );
    // An absolute path gives absolute ones.
    const full = await (await runtime()).test(join(dir, 'src/workflow/web/checkout.test.tess'));
    expect(full.files.every(({ file, script }) => isAbsolute(file) && isAbsolute(script ?? ''))).toBe(true);
  });

  it('reports a main file that can not be loaded, as the script of the files near it', async () => {
    const dir = await writeProject({
      ...LAYOUT,
      'src/index.tess': 'Service\n  import "workflow/web/missing.tess"\n',
    });
    const result = await (await runtime()).test(join(dir, 'src/workflow/web/checkout.test.tess'));
    expect(runs(dir, result.files)).toEqual([
      {
        file: 'src/workflow/web/checkout.test.tess',
        script: 'src/index.tess',
        problems: ['Not run: its script has errors'],
        passed: 0,
      },
    ]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(['DSL_IMPORT']);
  });
});

describe('Runtime.test of an app (APP-017, TEST-006)', () => {
  // The tests' own distribution of apps, whose root is App.
  const apps: Distribution = {
    name: '@tessere/test-apps',
    version: '0.0.0',
    services: fileURLToPath(new URL('../test/app.yaml', import.meta.url)),
  };

  // An app with an option and a failed output of its own, whose command
  // quotes a parcel, and a workflow no command runs, which can't be built.
  const APP = `App
  name = "Shop tool"
  command = "shop"
  version = "1.0.0"

  Options
    Option(json)
      description = "Print JSON"
      type = "switch"
      directives = ["--json"]

  Outputs
    Output(failed)
      stderr = {{ \`failed: \${error.message}\` }}
      exitCode = 4

  Command(quote)
    description = "Prices a parcel"
    Arguments
      Argument(weight)
        description = "Its weight in kilos"
        directives = ["--weight"]
    Workflow(@price)
      params
        weight = {{ Number(command.arguments.weight) }}
    Outputs
      Output(as-json)
        condition = {{ command.options.json }}
        stdout = {{ workflow }}
      Output(text)
        stdout = {{ \`<highlight>\${workflow.total}</highlight> euros\` }}

  Workflow(price)
    Params
      weight: number
    Result
      total: number
    Steps
      DataStep(total)
        resolver = {{ ({ total: params.weight * 4.5 }) }}

  // Its log level is evaluated when it is built, and can't be.
  Workflow(broken)
    logLevel = {{ JSON.parse("not json") }}
    Result
      done: boolean
    Steps
      DataStep(nothing)
        resolver = {{ ({ done: true }) }}
`;

  const APP_TESTS = `TestSuite
  Test(prices)
    Command(@quote)
      args = ["--weight", "2"]
    Expect
      reply
        exitCode = 0
        stdout = "9 euros\\n"
        stderr = ""

  Test(with-the-apps-option)
    Command(@quote)
      args = ["--weight", "2", "--json"]
    Expect
      Check
        value = {{ JSON.parse(reply.stdout) }}
        equals
          total = 9

  Test(with-the-apps-failed-output)
    Mocks
      Workflow(@price)
        Call
          error
            message = "The rates are down"
    Command(@quote)
      args = ["--weight", "2"]
    Expect
      reply
        exitCode = 4
        stdout = ""
        stderr = "failed: The rates are down\\n"

  Test(a-line-it-cant-read)
    Command(@quote)
    Expect
      reply
        exitCode = 1
        stdout = ""

  Test(reaches-the-broken-workflow)
    Workflow(@broken)
`;

  it("runs a command with a line, inside its app, without building what it doesn't reach", async () => {
    const dir = await writeProject({ 'index.tess': APP, 'index.test.tess': APP_TESTS });
    const created = await Runtime.create(apps, { env: { LOG_LEVEL: 'fatal' } });
    runtimes.push(created);
    const result = await created.test(join(dir, 'index.test.tess'));
    expect(result.diagnostics).toEqual([]);
    expect(failuresOf(result.files)).toEqual({
      prices: [],
      'with-the-apps-option': [],
      'with-the-apps-failed-output': [],
      'a-line-it-cant-read': [],
      // Only the test that reaches it builds it.
      'reaches-the-broken-workflow': [expect.stringContaining("can't be built for the test") as unknown as string],
    });
    // The app's events are the test's log.
    const [prices] = result.files[0]?.tests ?? [];
    expect(prices?.log.map((record) => (record.event as { name: string }).name)).toEqual([
      'command.started',
      'workflow.started',
      'step.started',
      'step.completed',
      'workflow.completed',
      'command.completed',
    ]);
  });
});
