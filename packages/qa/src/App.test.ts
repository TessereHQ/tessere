import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { apps } from './index';

// The file's first test loads the distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// A command-line app end to end (CORE-052, APP-001 to APP-016), on the
// distribution of the end-to-end tests of apps (NFR-019): its commands read
// their lines with @tessere/cli, call an HTTP API through a real
// HttpConnector, a server of the test's own, and write their outputs. The
// script is the test's own, written to a directory of its own (NFR-018).

const TEASHOP = `App
  name = "Tea shop support"
  command = "teashop"
  version = "1.0.0"

  Config
    api = %env(SHOP_URL)%

  Options
    Option(json)
      description = "Print the result as JSON"
      type = "switch"
      directives = ["-j", "--json"]

  // Reused by the commands, as Output(@as-json). Its id is a definition of
  // the app, as the option's is, so the two differ (DSL-061).
  Outputs
    Output(as-json)
      condition = {{ command.options.json }}
      stdout = {{ workflow }}
    Output(failed)
      stderr = {{ \`<error>teashop failed</error>: \${error.message}\` }}
      exitCode = 4

  HttpConnector(shop)
    Config
      baseUrl = {{ config.api }}

  Command(quote)
    description = "What shipping a parcel to a country costs"

    Arguments
      Argument(country)
        description = "Where the parcel goes"
        example = "--country NL"

    Options
      Option(weight)
        description = "Kilograms"
        directives = ["-w", "--weight"]
        default = "1"

    Session
      country = {{ command.arguments.country }}

    Workflow(@quote-shipping)
      params
        country = {{ command.arguments.country }}
        weight = {{ Number(command.options.weight) }}

    Outputs
      Output(unknown)
        condition = {{ !workflow.found }}
        stderr = {{ \`No quote for \${command.arguments.country}\` }}
        exitCode = 3
      Output(@as-json)
      Output(text)
        stdout = {{ \`Shipping \${workflow.weight} kg to \${workflow.country}: €\${workflow.cost.toFixed(2)}\` }}

  Workflow(quote-shipping)
    Params
      country: string
      weight: number

    Result
      country: string
      weight: number
      found: boolean
      cost?: number

    Steps
      ConnectorStep(quote)
        connector = @shop
        options
          method = "GET"
          path = {{ \`/quotes/\${params.country}\` }}

      AssertStep(answered)
        condition = {{ state.quote.status < 500 }}
        message = "The shop answers"

      DataStep(result)
        resolver = {{
            const found = state.quote.status === 200
            return {
              country: params.country,
              weight: params.weight,
              found,
              ...(found ? { cost: state.quote.data.perKg * params.weight } : {})
            }
          }}
`;

// The shop's API: a price per kilogram for NL, none for anywhere else, and a
// failure for XX.
let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/quotes/NL') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ perKg: 3.94 }));
    } else if (request.url === '/quotes/XX') {
      response.writeHead(500).end();
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const dirs: string[] = [];

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function teashop(script = TEASHOP): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-qa-app-'));
  dirs.push(dir);
  const file = join(dir, 'teashop.tess');
  await writeFile(file, script);
  return file;
}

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

// Runs a command line of the app, as tessere run does, and gives its exit
// code, what it wrote, and the records of the log, which goes to the
// process's stderr as JSON lines.
async function run(
  args: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string; records: Record<string, unknown>[] }> {
  const lines: string[] = [];
  jest.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    lines.push(String(chunk));
    const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    done?.();
    return true;
  });
  const runtime = await Runtime.create(apps, { env: { SHOP_URL: url, LOG_LEVEL: 'info', LOG_FORMAT: 'json' } });
  const stdout = recorder();
  const stderr = recorder();
  let exitCode: number | null;
  try {
    const result = await runtime.invoke(await teashop(), { args, stdout, stderr });
    expect(result.diagnostics).toEqual([]);
    exitCode = result.exitCode;
  } finally {
    // Delivers what the log holds.
    await runtime.close();
  }
  return {
    code: exitCode,
    stdout: stdout.text(),
    stderr: stderr.text(),
    records: lines
      .join('')
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

type LogEvent = { name: string; type: string; data: unknown };

// The event of each record that has one.
function eventsOf(records: readonly Record<string, unknown>[]): LogEvent[] {
  return records.flatMap(({ event }) =>
    typeof event === 'object' && event !== null && 'type' in event ? [event as LogEvent] : [],
  );
}

// The events the app emitted, by name, with their data.
function events(records: readonly Record<string, unknown>[]): [string, unknown][] {
  return eventsOf(records)
    .filter(({ type }) => type === 'App')
    .map(({ name, data }) => [name, data]);
}

describe('an app', () => {
  it('runs a command that calls an API, and writes its output as text', async () => {
    const { code, stdout, stderr, records } = await run(['quote', '--country', 'NL', '-w', '2.5']);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: 'Shipping 2.5 kg to NL: €9.85\n', stderr: '' });
    const completed = events(records).find(([name]) => name === 'command.completed');
    expect(completed?.[1]).toMatchObject({ command: 'quote', workflow: 'quote-shipping', output: 'text', exitCode: 0 });
    // The records of the run name its session, with what the mapping gave.
    expect(records.find(({ event }) => (event as LogEvent | undefined)?.name === 'command.completed')).toMatchObject({
      session: { country: 'NL' },
    });
  });

  it("reuses the app's output, as Output(@as-json), and gives an exit code of the script's own", async () => {
    const json = await run(['quote', '--country', 'NL', '--json']);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({ country: 'NL', weight: 1, found: true, cost: 3.94 });
    const unknown = await run(['quote', '--country', 'BE']);
    expect({ code: unknown.code, stdout: unknown.stdout, stderr: unknown.stderr }).toEqual({
      code: 3,
      stdout: '',
      stderr: 'No quote for BE\n',
    });
  });

  it("writes the app's Output(failed) when the workflow fails, which reports its own error", async () => {
    const { code, stdout, stderr, records } = await run(['quote', '--country', 'XX']);
    expect({ code, stdout }).toEqual({ code: 4, stdout: '' });
    expect(stderr).toMatch(/^teashop failed: The assertion of step 'answered' failed: The shop answers \(.*\)\n$/);
    expect(events(records).map(([name]) => name)).toEqual(['command.failed']);
    expect(events(records)[0]?.[1]).toMatchObject({ command: 'quote', reason: 'workflow', exitCode: 4 });
    expect(eventsOf(records).some(({ name }) => name === 'assertion.failed')).toBe(true);
  });

  // The session's id is the runtime's (EXC-004), so validate refuses a
  // command's Session that gives it, at the line that does (DSL-139).
  it("refuses a command's Session that gives the id, which only the runtime sets", async () => {
    const from = '    Session\n';
    expect(TEASHOP).toContain(from);
    const script = TEASHOP.replace(from, `${from}      id = {{ command.arguments.country }}\n`);
    const line = script.split('\n').indexOf('      id = {{ command.arguments.country }}');
    const runtime = await Runtime.create(apps, { env: { LOG_LEVEL: 'fatal' } });
    try {
      const { diagnostics } = await runtime.validate(await teashop(script));
      expect(diagnostics.map(({ code, message, location }) => ({ code, message, line: location?.line }))).toEqual([
        { code: 'DSL_INVALID_VALUE', message: "Session cannot have 'id', which only the runtime sets", line },
      ]);
    } finally {
      await runtime.close();
    }
  });

  it("answers a line it can't read with the CLI's help, and runs nothing", async () => {
    const { code, stdout, stderr, records } = await run(['quote', '--weight', '2']);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('Missing or invalid arguments for command: quote');
    expect(stderr).toContain('Example:\n  quote --country NL');
    expect(events(records)).toEqual([['command.rejected', { command: 'quote' }]]);
    const help = await run(['--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('  -j, --json                     Print the result as JSON');
  });

  it("runs the app's tests: its commands, given a command line, with its connector mocked (APP-017)", async () => {
    const script = await teashop();
    const tests = join(script, '../teashop.test.tess');
    await writeFile(
      tests,
      `TestSuite
  env
    SHOP_URL = "http://shop.test"

  Test(quotes-in-text)
    Mocks
      Connector(@shop)
        Call
          request
            path = "/quotes/NL"
          response
            status = 200
            data
              perKg = 3.94
    Command(@quote)
      args = ["--country", "NL", "--weight", "2"]
    Expect
      reply
        exitCode = 0
        stdout = "Shipping 2 kg to NL: €7.88\\n"
        stderr = ""

  Test(quotes-as-json)
    Mocks
      Connector(@shop)
        Call
          response
            status = 200
            data
              perKg = 3.94
    Command(@quote)
      args = ["--country", "NL", "--json"]
    Expect
      Check
        value = {{ JSON.parse(reply.stdout) }}
        like
          country = "NL"
          found = true

  Test(no-quote)
    Mocks
      Connector(@shop)
        Call
          response
            status = 404
    Command(@quote)
      args = ["--country", "FR"]
    Expect
      reply
        exitCode = 3
        stderr = "No quote for FR\\n"

  // The color tags of the app's Output(failed) are left out.
  Test(shop-down)
    Mocks
      Connector(@shop)
        Call
          response
            status = 500
    Command(@quote)
      args = ["--country", "NL"]
    Expect
      reply
        exitCode = 4
        stdout = ""
      Check
        value = {{ reply.stderr }}
        startsWith = "teashop failed: "
`,
    );
    const runtime = await Runtime.create(apps, { env: { LOG_LEVEL: 'fatal' } });
    try {
      const result = await runtime.test(tests, { script });
      expect(result.diagnostics).toEqual([]);
      expect(
        Object.fromEntries(
          (result.files[0]?.tests ?? []).map((test) => [test.id, test.failures.map(({ message }) => message)]),
        ),
      ).toEqual({ 'quotes-in-text': [], 'quotes-as-json': [], 'no-quote': [], 'shop-down': [] });
    } finally {
      await runtime.close();
    }
  });
});
