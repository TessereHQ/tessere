import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// Debugging end to end, on the distribution of the end-to-end tests
// (NFR-019), which wires the debug session of @tessere/debugger-dap as the
// Standard Distribution does: a service runs in debug mode (DBG-008), and a
// debugger of the test's own, which speaks the Debug Adapter Protocol over
// TCP with framing of its own (DBG-012), sets breakpoints on the script's
// lines, steps through a request from its route into its workflow, the
// threads of a concurrent bundle, a connector's call and a sub-workflow,
// reads the values there, evaluates expressions, and pauses at a failure
// (DBG-011), while the script's secret stays masked (DBG-014); and it debugs
// the tests of an agent as `tessere test --debug` runs them (TEST-014), from
// a test into the agent, whose model is a mock, and the workflow of its tool,
// with the app log in the debug console (DBG-017). The bank the workflow
// calls is a server of the test's own (NFR-017), and the scripts are written
// to a directory of the test's own (NFR-018).

// A converter: a route whose workflow looks up two rates at once, from a
// bank that wants a key, and rounds the amounts in a sub-workflow; another
// that only answers; and one whose workflow fails, as an expression can.
const RATES = `Service
  name = "Rates"
  version = "2.0.0"

  Config
    port = %env(PORT, "8080")%
    bank_url = %env(BANK_URL)%
    api_key = %secret(API_KEY)%

  HttpConnector(bank)
    Config
      baseUrl = {{ config.bank_url }}
      headers
        x-api-key = {{ config.api_key }}

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(convert)
        method = "GET"
        path = "/convert/{amount}"
        Handlers
          Handler
            Workflow(@convert)
              params
                amount = {{ Number(request.params.amount) }}
            Responders
              Responder(converted)
                body = {{ workflow }}

      Route(health)
        method = "GET"
        path = "/health"
        Handlers
          Handler
            Responders
              Responder
                body
                  ok = {{ true }}

      Route(precise)
        method = "GET"
        path = "/precise/{digits}"
        Handlers
          Handler
            Workflow(@precise)
              params
                digits = {{ Number(request.params.digits) }}
            Responders
              Responder
                body = {{ workflow }}

  Workflow(convert)
    Params
      amount: number
    Result
      eur: number
      usd: number
      resolver = {{ state.round }}
    Steps
      BundleStep(rates)
        concurrent = true
        Steps
          ConnectorStep(eur)
            connector = @bank
            options
              method = "GET"
              path = "/rates/eur"
          ConnectorStep(usd)
            connector = @bank
            options
              method = "GET"
              path = "/rates/usd"
        resolver = {{ ({ eur: state.eur.data.rate, usd: state.usd.data.rate }) }}
      WorkflowStep(round)
        workflow = @round
        params
          eur = {{ params.amount * state.rates.eur }}
          usd = {{ params.amount * state.rates.usd }}
      DataStep(checked)
        resolver = {{ state.round.eur > 0 && state.round.usd > 0 }}

  Workflow(round)
    Params
      eur: number
      usd: number
    Result
      eur: number
      usd: number
      resolver = {{ state.rounded }}
    Steps
      DataStep(rounded)
        resolver = {{ ({ eur: Math.round(params.eur * 100) / 100, usd: Math.round(params.usd * 100) / 100 }) }}

  Workflow(precise)
    Params
      digits: number
    Result
      third: string
      resolver = {{ ({ third: state.third }) }}
    Steps
      DataStep(third)
        resolver = {{ (1 / 3).toFixed(params.digits) }}
`;

// An assistant that prices parcels with a workflow as its tool, and a test of
// it whose model is a mock, which asks for the tool and then answers: an
// agent with a scripted model, debugged as `tessere test --debug` runs its
// tests (TEST-014).
const ASSISTANT = `Service
  name = "Shipping"
  version = "1.0.0"

  HttpListener(api)
    Config
      port = 8080

    Routes
      Route(ask)
        method = "POST"
        path = "/ask"
        Handlers
          Handler
            Agent(@assistant)
              params
                question = {{ request.body.question }}
            Responders
              Responder
                body = {{ agent }}

  OpenAIModel(model)
    Config
      apiKey = "unused"
      model = "gpt-test"

  Agent(assistant)
    description = "Answers questions about shipping"
    model = @model
    instructions = "You price parcels with shipping-cost."
    prompt = {{ params.question }}

    Params
      question: string

    Result
      answer: string

    Tools
      Workflow(@shipping-cost)

  Workflow(shipping-cost)
    description = "What shipping a parcel costs, in euros"

    Params
      weight: number
      country: string

    Result
      cost: number
      resolver = {{ ({ cost: state.cost }) }}

    Steps
      DataStep(cost)
        resolver = {{ params.country == "NL" ? 4.5 + params.weight : 19.95 }}
`;

const ASSISTANT_TESTS = `TestSuite
  description = "The shipping assistant"

  Test(prices-a-parcel)
    description = "Prices a parcel with its tool"

    Mocks
      Model(@model)
        Reply
          calls
            - tool = "shipping-cost"
              input
                weight = 2
                country = "NL"
        Reply
          answer
            answer = "It costs €6.50."

    Agent(@assistant)
      params
        question = "What does 2 kg to the Netherlands cost?"

    Expect
      result
        answer = "It costs €6.50."
`;

// The line of a file, counted from 1 as a debugger counts it, that holds a
// text, such as a definition's.
function lineIn(source: string, text: string): number {
  const index = source.split('\n').findIndex((line) => line.trimEnd().endsWith(text));
  if (index === -1) {
    throw new Error(`The file has no line with ${text}`);
  }
  return index + 1;
}

// The line of the converter's script that holds a text.
function lineOf(text: string): number {
  return lineIn(RATES, text);
}

const API_KEY = 'k3y-0f-the-bank';

type DapMessage = {
  seq: number;
  type: 'request' | 'response' | 'event';
  command?: string;
  request_seq?: number;
  success?: boolean;
  message?: string;
  event?: string;
  body?: Record<string, unknown>;
};

// A debugger of the test's own: it writes and reads the protocol's messages
// itself, each a Content-Length header and JSON, so that it doesn't share the
// session's own reading of them.
class Debugger {
  private seq = 0;
  private buffer = Buffer.alloc(0);
  private readonly answers = new Map<number, (response: DapMessage) => void>();
  private readonly events: DapMessage[] = [];
  private readonly waiting: { match: (event: DapMessage) => boolean; found: (event: DapMessage) => void }[] = [];
  /** Every message the session sent, as it was written. */
  readonly received: string[] = [];

  private constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      for (;;) {
        const end = this.buffer.indexOf('\r\n\r\n');
        if (end === -1) {
          return;
        }
        const length = Number(/Content-Length: (\d+)/i.exec(this.buffer.subarray(0, end).toString('ascii'))?.[1]);
        if (this.buffer.length < end + 4 + length) {
          return;
        }
        const text = this.buffer.subarray(end + 4, end + 4 + length).toString('utf8');
        this.buffer = this.buffer.subarray(end + 4 + length);
        this.received.push(text);
        this.receive(JSON.parse(text) as DapMessage);
      }
    });
  }

  static connect(port: number): Promise<Debugger> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        resolve(new Debugger(socket));
      });
      socket.once('error', reject);
    });
  }

  private receive(message: DapMessage): void {
    if (message.type === 'response') {
      this.answers.get(message.request_seq ?? -1)?.(message);
      return;
    }
    const index = this.waiting.findIndex(({ match }) => match(message));
    if (index === -1) {
      this.events.push(message);
      return;
    }
    this.waiting.splice(index, 1)[0]?.found(message);
  }

  request(command: string, args: Record<string, unknown> = {}): Promise<DapMessage> {
    const seq = ++this.seq;
    const json = Buffer.from(JSON.stringify({ seq, type: 'request', command, arguments: args }), 'utf8');
    return new Promise((resolve) => {
      this.answers.set(seq, resolve);
      this.socket.write(Buffer.concat([Buffer.from(`Content-Length: ${json.length}\r\n\r\n`, 'ascii'), json]));
    });
  }

  // The body of a request that succeeds.
  async ok(command: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const response = await this.request(command, args);
    if (response.success !== true) {
      throw new Error(`${command} failed: ${response.message ?? ''}`);
    }
    return response.body ?? {};
  }

  // The next event of a name that matches, one already received or to come.
  event(name: string, match: (body: Record<string, unknown>) => boolean = () => true): Promise<DapMessage> {
    const matches = (event: DapMessage) => event.event === name && match(event.body ?? {});
    const index = this.events.findIndex(matches);
    const [event] = index === -1 ? [] : this.events.splice(index, 1);
    if (event !== undefined) {
      return Promise.resolve(event);
    }
    return new Promise((found) => {
      this.waiting.push({ match: matches, found });
    });
  }

  // The body of the next `stopped` event, of a thread if given.
  async stopped(threadId?: number): Promise<{ threadId: number; reason: string; [key: string]: unknown }> {
    const event = await this.event('stopped', (body) => threadId === undefined || body.threadId === threadId);
    return event.body as { threadId: number; reason: string };
  }

  close(): void {
    this.socket.destroy();
  }
}

type StackFrame = { id: number; name: string; line: number; source?: { path?: string } };
type Variable = { name: string; value: string; variablesReference: number; evaluateName?: string };

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

// The bank: the rate of each currency, for the key it wants.
async function bank(): Promise<{ url: string; keys: (string | undefined)[] }> {
  const keys: (string | undefined)[] = [];
  const rates: Record<string, number> = { '/rates/eur': 0.92, '/rates/usd': 1.08 };
  const server: Server = createServer((request, response) => {
    keys.push(request.headers['x-api-key'] as string | undefined);
    const rate = rates[request.url ?? ''];
    response.writeHead(rate === undefined ? 404 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(rate === undefined ? {} : { rate }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closing.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  );
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, keys };
}

function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

type Setup = {
  // The lines, counted from 1, of the breakpoints to set, each with a condition if given.
  breakpoints?: { line: number; condition?: string }[];
  // Whether the debugger pauses at failures.
  failures?: boolean;
};

// Runs the script in debug mode, waiting for a debugger, which then attaches,
// sets its breakpoints and is done, after which the listeners start. Gives
// the debugger, the service's URL and the script's path.
async function debugged(setup: Setup = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-debugging-'));
  closing.push(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'index.tess');
  await writeFile(script, RATES);
  const { url } = await bank();
  const port = await freePort();
  const runtime = await Runtime.create(distribution, {
    env: { LOG_LEVEL: 'fatal', PORT: String(port), BANK_URL: url, API_KEY },
  });
  closing.push(() => runtime.close());
  const session = runtime.debugger as { address?: { port: number } } | undefined;
  const state = { ended: false };
  const starting = runtime.start(script, { debug: { host: '127.0.0.1', port: 0, wait: true } });
  void starting.then(
    () => {
      state.ended = true;
    },
    () => {
      state.ended = true;
    },
  );
  // The session listens once the service is built, on a port the system chose.
  await until(() => state.ended || session?.address !== undefined);
  const address = session?.address;
  if (address === undefined) {
    throw new Error(`The debug session didn't start: ${String(await starting.catch((error: unknown) => error))}`);
  }
  const client = await Debugger.connect(address.port);
  closing.push(() => {
    client.close();
    return Promise.resolve();
  });
  await client.ok('initialize', {
    adapterID: 'tessere',
    linesStartAt1: true,
    columnsStartAt1: true,
    pathFormat: 'path',
  });
  await client.ok('attach');
  await client.event('initialized');
  const breakpoints = await client.ok('setBreakpoints', {
    source: { path: script },
    breakpoints: setup.breakpoints ?? [],
  });
  await client.ok('setExceptionBreakpoints', { filters: setup.failures === true ? ['failures'] : [] });
  await client.ok('configurationDone');
  expect((await starting).diagnostics).toEqual([]);
  return {
    client,
    script,
    url: `http://127.0.0.1:${port}`,
    breakpoints: breakpoints.breakpoints as { id: number; verified: boolean; line?: number; message?: string }[],
  };
}

// Runs the assistant's tests in debug mode, as `tessere test --debug` does,
// waiting for a debugger, which then attaches, with the app log from `debug`
// in its console, sets its breakpoints in the script and in the test file,
// and is done, after which the tests run. Gives the debugger, the files'
// paths and the run.
async function debuggedTests(breakpoints: { inTests: boolean; line: number }[]) {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-debugging-tests-'));
  closing.push(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'index.tess');
  const tests = join(dir, 'index.test.tess');
  await writeFile(script, ASSISTANT);
  await writeFile(tests, ASSISTANT_TESTS);
  const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal' } });
  closing.push(() => runtime.close());
  const session = runtime.debugger as { address?: { port: number } } | undefined;
  const state = { ended: false };
  const running = runtime.test(tests, { debug: { host: '127.0.0.1', port: 0, wait: true } });
  void running.then(
    () => {
      state.ended = true;
    },
    () => {
      state.ended = true;
    },
  );
  await until(() => state.ended || session?.address !== undefined);
  const address = session?.address;
  if (address === undefined) {
    throw new Error(`The debug session didn't start: ${String(await running.catch((error: unknown) => error))}`);
  }
  const client = await Debugger.connect(address.port);
  closing.push(() => {
    client.close();
    return Promise.resolve();
  });
  await client.ok('initialize', { adapterID: 'tessere', linesStartAt1: true, columnsStartAt1: true });
  await client.ok('attach', { logLevel: 'debug' });
  await client.event('initialized');
  for (const [path, inTests] of [
    [script, false],
    [tests, true],
  ] as const) {
    const lines = breakpoints.filter((each) => each.inTests === inTests).map(({ line }) => ({ line }));
    const set = await client.ok('setBreakpoints', { source: { path }, breakpoints: lines });
    expect(set.breakpoints).toMatchObject(lines.map(({ line }) => ({ verified: true, line })));
  }
  await client.ok('setExceptionBreakpoints', { filters: [] });
  await client.ok('configurationDone');
  return { client, script, tests, running };
}

// The frames of a paused thread, innermost first.
async function stackOf(client: Debugger, threadId: number): Promise<StackFrame[]> {
  return (await client.ok('stackTrace', { threadId })).stackFrames as StackFrame[];
}

// The variables of a reference, by name.
async function variablesOf(client: Debugger, reference: number): Promise<Record<string, Variable>> {
  const { variables } = (await client.ok('variables', { variablesReference: reference })) as { variables: Variable[] };
  return Object.fromEntries(variables.map((variable) => [variable.name, variable]));
}

// The variables of a frame's scope, by the scope's name.
async function scopeOf(client: Debugger, frameId: number, name: string): Promise<Record<string, Variable>> {
  const { scopes } = (await client.ok('scopes', { frameId })) as {
    scopes: { name: string; variablesReference: number }[];
  };
  const scope = scopes.find((each) => each.name === name);
  if (scope === undefined) {
    throw new Error(`The frame has no scope ${name}: it has ${scopes.map((each) => each.name).join(', ')}`);
  }
  return variablesOf(client, scope.variablesReference);
}

describe('debugging (DBG-008, DBG-011, DBG-012)', () => {
  it('pauses a request at a breakpoint in a sub-workflow, with its call stack and values, its secret masked, while other requests are answered', async () => {
    const { client, script, url, breakpoints } = await debugged({
      breakpoints: [{ line: lineOf('DataStep(rounded)') }, { line: lineOf('    bank_url = %env(BANK_URL)%') }],
    });
    // A breakpoint goes on a definition the session can pause at, and not
    // on a line of Config.
    expect(breakpoints[0]).toMatchObject({ verified: true, line: lineOf('DataStep(rounded)') });
    expect(breakpoints[1]).toMatchObject({ verified: false });
    expect(breakpoints[1]?.message).toContain('A breakpoint goes on a definition of kind route');

    const answer = fetch(`${url}/convert/10`).then((response) => response.json());
    const stop = await client.stopped();
    expect(stop).toMatchObject({ reason: 'breakpoint', hitBreakpointIds: [breakpoints[0]?.id] });

    // The request's thread is named after it, and the service answers others
    // while it is paused (DBG-013).
    const { threads } = (await client.ok('threads')) as { threads: { id: number; name: string }[] };
    expect(threads).toContainEqual({ id: stop.threadId, name: 'GET /convert/10' });
    expect(await (await fetch(`${url}/health`)).json()).toEqual({ ok: true });

    // From the step in the sub-workflow, down through the step of the
    // workflow that runs it, to the route's call.
    const stack = await stackOf(client, stop.threadId);
    expect(stack.map(({ name, line }) => [name, line])).toEqual([
      ['Workflow(@round)', lineOf('DataStep(rounded)')],
      ['Workflow(@convert)', lineOf('WorkflowStep(round)')],
      ['Route(convert)', lineOf('Workflow(@convert)')],
    ]);
    expect(stack.every(({ source }) => source?.path === script)).toBe(true);
    const [top] = stack;
    if (top === undefined) {
      throw new Error('The thread has no frames');
    }

    // What the step exposes: its workflow's params and state.
    const step = await scopeOf(client, top.id, 'Step');
    const params = await variablesOf(client, step.params?.variablesReference ?? 0);
    expect(params.eur).toMatchObject({ value: '9.200000000000001', evaluateName: 'params.eur' });
    expect(Number(params.usd?.value)).toBeCloseTo(10.8);
    expect(step.state?.value).toBe('{}');

    // The service's config, with its secret masked, wherever it shows.
    const config = await scopeOf(client, top.id, 'Config');
    expect(config.api_key?.value).toBe('"‹secret›"');
    expect(config.port?.value).toMatch(/^"\d+"$/);
    expect(
      await client.ok('evaluate', {
        expression: '{{ Math.round(params.eur * 2) }}',
        frameId: top.id,
        context: 'watch',
      }),
    ).toMatchObject({ result: '18' });
    expect(
      await client.ok('evaluate', {
        expression: '{{ `key=${config.api_key}` }}',
        frameId: top.id,
        context: 'repl',
      }),
    ).toMatchObject({ result: '"key=‹secret›"' });
    const failed = await client.request('evaluate', { expression: '{{ params.nothing.here }}', frameId: top.id });
    expect(failed.success).toBe(false);
    expect(client.received.some((message) => message.includes(API_KEY))).toBe(false);

    await client.ok('continue', { threadId: stop.threadId });
    expect(await answer).toEqual({ eur: 9.2, usd: 10.8 });
  });

  it('steps from the route into its workflow, the threads of a concurrent bundle, a connector call and a sub-workflow, and out', async () => {
    const { client, url } = await debugged({ breakpoints: [{ line: lineOf('Route(convert)') }] });
    const answer = fetch(`${url}/convert/100`).then((response) => response.json());
    // Where a thread is paused: its top frame's name and line.
    const at = async (threadId: number) => {
      const [top] = await stackOf(client, threadId);
      return [top?.name, top?.line];
    };

    // The route's event, then over to its call of the workflow.
    const { threadId } = await client.stopped();
    expect(await at(threadId)).toEqual(['Route(convert)', lineOf('Route(convert)')]);
    await client.ok('next', { threadId });
    expect(await client.stopped(threadId)).toMatchObject({ reason: 'step' });
    expect(await at(threadId)).toEqual(['Route(convert)', lineOf('Workflow(@convert)')]);

    // Into the workflow's start, then to its first step, the bundle.
    await client.ok('stepIn', { threadId });
    await client.stopped(threadId);
    expect(await at(threadId)).toEqual(['Workflow(@convert)', lineOf('  Workflow(convert)')]);
    await client.ok('next', { threadId });
    await client.stopped(threadId);
    expect(await at(threadId)).toEqual(['Workflow(@convert)', lineOf('BundleStep(rates)')]);

    // Into the bundle: each of its steps runs at once on a thread of its own,
    // which pauses at its first point.
    await client.ok('stepIn', { threadId });
    const others = (body: Record<string, unknown>) => body.threadId !== threadId;
    const stops = [await client.event('stopped', others), await client.event('stopped', others)];
    expect(stops.map((stop) => stop.body?.reason)).toEqual(['step', 'step']);
    const { threads } = (await client.ok('threads')) as { threads: { id: number; name: string }[] };
    expect(threads.map(({ name }) => name).sort()).toEqual([
      'GET /convert/100',
      'GET /convert/100 › ConnectorStep(eur)',
      'GET /convert/100 › ConnectorStep(usd)',
    ]);
    const eur = threads.find(({ name }) => name.endsWith('ConnectorStep(eur)'))?.id ?? 0;
    const usd = threads.find(({ name }) => name.endsWith('ConnectorStep(usd)'))?.id ?? 0;
    expect(await at(eur)).toEqual(['ConnectorStep(eur)', lineOf('ConnectorStep(eur)')]);
    // A concurrent thread's stack goes on down through the thread that
    // started it.
    expect((await stackOf(client, eur)).map(({ name }) => name)).toEqual([
      'ConnectorStep(eur)',
      'BundleStep(rates)',
      'Workflow(@convert)',
      'Route(convert)',
    ]);

    // Into the connector's call, which shows its request, and over to its
    // response; the other thread goes on by itself.
    await client.ok('continue', { threadId: usd });
    await client.ok('stepIn', { threadId: eur });
    await client.stopped(eur);
    const [call] = await stackOf(client, eur);
    expect(call?.name).toBe('HttpConnector(@bank)');
    const request = await scopeOf(client, call?.id ?? 0, 'Call');
    expect(request.request?.value).toContain('path: "/rates/eur"');
    await client.ok('next', { threadId: eur });
    await client.stopped(eur);
    const [response] = await stackOf(client, eur);
    const responded = await scopeOf(client, response?.id ?? 0, 'Response');
    expect(await variablesOf(client, responded.response?.variablesReference ?? 0)).toMatchObject({
      status: { value: '200' },
    });

    // Once the bundle's threads have ended, the thread that stepped into it
    // pauses at the workflow's next step.
    await client.ok('continue', { threadId: eur });
    await client.stopped(threadId);
    expect(await at(threadId)).toEqual(['Workflow(@convert)', lineOf('WorkflowStep(round)')]);

    // Into the sub-workflow, then out to the step after the one that ran it.
    await client.ok('stepIn', { threadId });
    await client.stopped(threadId);
    expect(await at(threadId)).toEqual(['Workflow(@round)', lineOf('  Workflow(round)')]);
    await client.ok('stepOut', { threadId });
    await client.stopped(threadId);
    expect(await at(threadId)).toEqual(['Workflow(@convert)', lineOf('DataStep(checked)')]);

    await client.ok('continue', { threadId });
    expect(await answer).toEqual({ eur: 92, usd: 108 });
  });

  it('pauses at a failure where it is first reported, with its error, and then lets the request fail as it would', async () => {
    const { client, url } = await debugged({ failures: true });
    const answer = fetch(`${url}/precise/200`).then((response) => response.status);
    const stop = await client.stopped();
    expect(stop).toMatchObject({ reason: 'exception', description: 'Paused on a failure' });
    expect(String(stop.text)).toContain('toFixed() digits argument must be between 0 and 100');
    const [top] = await stackOf(client, stop.threadId);
    expect([top?.name, top?.line]).toEqual(['Workflow(@precise)', lineOf('DataStep(third)')]);
    expect(await client.ok('exceptionInfo', { threadId: stop.threadId })).toMatchObject({
      exceptionId: 'RangeError',
      breakMode: 'always',
    });
    const failure = await scopeOf(client, top?.id ?? 0, 'Failure');
    expect(await variablesOf(client, failure.error?.variablesReference ?? 0)).toMatchObject({
      name: { value: '"RangeError"' },
    });

    // The points that pass the same failure on don't pause again.
    await client.ok('continue', { threadId: stop.threadId });
    expect(await answer).toBe(500);
  });
});

describe('debugging tests (TEST-014, DBG-011, DBG-017)', () => {
  it('steps from a test into its agent, whose model is a mock, and pauses in the workflow of its tool', async () => {
    const { client, script, tests, running } = await debuggedTests([
      { inTests: true, line: lineIn(ASSISTANT_TESTS, 'Test(prices-a-parcel)') },
      { inTests: true, line: lineIn(ASSISTANT_TESTS, 'Model(@model)') },
      { inTests: false, line: lineIn(ASSISTANT, 'DataStep(cost)') },
    ]);
    // Where a thread is paused: its top frame's name, line and file.
    const where = async (threadId: number) => {
      const [top] = await stackOf(client, threadId);
      return [top?.name, top?.line, top?.source?.path];
    };
    const evaluate = async (threadId: number, expression: string) => {
      const [top] = await stackOf(client, threadId);
      return (await client.ok('evaluate', { expression, frameId: top?.id ?? 0, context: 'watch' })).result;
    };

    // The test pauses before its call, on a thread named after it.
    const first = await client.stopped();
    expect(first.reason).toBe('breakpoint');
    const { threadId } = first;
    const { threads } = (await client.ok('threads')) as { threads: { id: number; name: string }[] };
    expect(threads).toContainEqual({ id: threadId, name: 'Prices a parcel with its tool' });
    expect(await where(threadId)).toEqual([
      'Test(prices-a-parcel)',
      lineIn(ASSISTANT_TESTS, 'Test(prices-a-parcel)'),
      tests,
    ]);

    // Over to its call, then into the run of the agent it calls, in the
    // script, held by the test's frame.
    await client.ok('next', { threadId });
    await client.stopped(threadId);
    expect(await where(threadId)).toEqual([
      'Test(prices-a-parcel)',
      lineIn(ASSISTANT_TESTS, 'Agent(@assistant)'),
      tests,
    ]);
    await client.ok('stepIn', { threadId });
    await client.stopped(threadId);
    expect(await where(threadId)).toEqual(['Agent(@assistant)', lineIn(ASSISTANT, '  Agent(assistant)'), script]);
    expect((await stackOf(client, threadId)).map(({ name }) => name)).toEqual([
      'Agent(@assistant)',
      'Test(prices-a-parcel)',
    ]);
    expect(await evaluate(threadId, '{{ params.question }}')).toBe('"What does 2 kg to the Netherlands cost?"');

    // Its first turn, with what it sends the model.
    await client.ok('next', { threadId });
    await client.stopped(threadId);
    expect(await evaluate(threadId, '{{ turn }}')).toBe('1');
    expect(await evaluate(threadId, '{{ request.tools[0].name }}')).toBe('"shipping-cost"');

    // The mock answers the model, asking for the tool, whose workflow runs.
    await client.ok('continue', { threadId });
    const asked = await client.stopped();
    expect(asked.reason).toBe('breakpoint');
    expect((await where(asked.threadId)).slice(1)).toEqual([lineIn(ASSISTANT_TESTS, 'Model(@model)'), tests]);
    await client.ok('continue', { threadId: asked.threadId });
    const step = await client.stopped();
    expect(await where(step.threadId)).toEqual([
      'Workflow(@shipping-cost)',
      lineIn(ASSISTANT, 'DataStep(cost)'),
      script,
    ]);
    const stack = (await stackOf(client, step.threadId)).map(({ name }) => name);
    expect(stack.slice(-2)).toEqual(['Agent(@assistant)', 'Test(prices-a-parcel)']);
    expect(await evaluate(step.threadId, '{{ params.weight * 10 }}')).toBe('20');

    // The mock is asked again, with the tool's result, and answers.
    await client.ok('continue', { threadId: step.threadId });
    const again = await client.stopped();
    expect((await where(again.threadId)).slice(1)).toEqual([lineIn(ASSISTANT_TESTS, 'Model(@model)'), tests]);
    await client.ok('continue', { threadId: again.threadId });

    // The test passes, and the debug console had the app log of its run.
    const result = await running;
    expect(result.diagnostics).toEqual([]);
    expect(result.files.map(({ problems }) => problems)).toEqual([[]]);
    expect(
      result.files.flatMap(({ tests: ran }) =>
        ran.map(({ id, failures }) => [id, failures.map(({ message }) => message)]),
      ),
    ).toEqual([['prices-a-parcel', []]]);
    expect(
      client.received.some((message) => message.includes('"event":"output"') && message.includes('The agent started')),
    ).toBe(true);
  });
});
