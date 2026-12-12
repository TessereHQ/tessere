import { AsyncLocalStorage } from 'node:async_hooks';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from '@jest/globals';
import type {
  ComponentEvent,
  DebugOptions,
  DebugPlace,
  DebugService,
  ExecutionScope,
  ExpressionCheck,
  IDebugger,
  IExecutionContext,
  IExpressionEngine,
  ILogger,
  IResolver,
  LogInput,
  ScopeKey,
  SourceLocation,
} from '@tessere/core';
import { APP_LOG_LEVEL, LogLevel, SECRET_MASK } from '@tessere/core';
import { CAPABILITIES, DebugAdapter, translate } from './DebugAdapter';
import { encode, MessageReader } from './Protocol';
import type { Event, Message, Response } from './Protocol';

type Body = Record<string, unknown>;

// The execution context of a service, as the runtime keeps it (EXC-006): a
// value under a key reaches the code its function runs, across `await`.
class Context implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<ReadonlyMap<unknown, unknown>>();

  session(): undefined {
    return undefined;
  }

  values(): Body {
    return { config: {} };
  }

  scope(): ExecutionScope {
    return {};
  }

  trace(): undefined {
    return undefined;
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.storage.getStore()?.get(key) as T | undefined;
  }

  within<T>(_scope: ExecutionScope, fn: () => T): T {
    return fn();
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    return this.storage.run(new Map(this.storage.getStore()).set(key, value), fn);
  }
}

class Logs implements ILogger {
  readonly entries: { level: string; message: string; event?: LogInput }[] = [];
  trace = this.record('trace');
  debug = this.record('debug');
  info = this.record('info');
  warn = this.record('warn');
  error = this.record('error');
  fatal = this.record('fatal');

  messages(level: string): string[] {
    return this.entries.filter((entry) => entry.level === level).map(({ message }) => message);
  }

  private record(level: string): (message: string, event?: LogInput) => void {
    return (message, event) => {
      this.entries.push({ level, message, event });
    };
  }
}

// An expression engine of the test's own: JavaScript, through Function.
class Engine implements IExpressionEngine {
  readonly scan = 'code' as const;

  check(source: string): ExpressionCheck {
    const errors: ExpressionCheck['errors'] = [];
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      new Function(`return (${source});`);
    } catch (error) {
      errors.push({ message: (error as Error).message, line: 0, column: 0 });
    }
    return { errors, warnings: [], reads: [], readsComplete: false, deterministic: true };
  }

  compile(source: string, scope: readonly string[]): IResolver {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function(...scope, `return (${source});`) as (...values: unknown[]) => unknown;
    return { resolve: (context) => Promise.resolve(run(...scope.map((name) => context[name]))) };
  }
}

// A debugger of the test's own, which speaks DAP over a socket.
class Client {
  private seq = 0;
  private readonly reader = new MessageReader();
  private readonly responses = new Map<number, (response: Response) => void>();
  private readonly unread: Event[] = [];
  private readonly waiting: { name: string; match: (body: Body) => boolean; resolve: (event: Event) => void }[] = [];
  /** Every event, in order. */
  readonly events: Event[] = [];
  readonly closed: Promise<void>;

  private constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      for (const message of this.reader.push(chunk)) {
        this.receive(message);
      }
    });
    this.closed = new Promise((resolve) => {
      socket.on('close', () => {
        resolve();
      });
    });
  }

  static connect(port: number): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        resolve(new Client(socket));
      });
      socket.once('error', reject);
    });
  }

  request(command: string, args?: unknown): Promise<Response> {
    const seq = ++this.seq;
    return new Promise((resolve) => {
      this.responses.set(seq, resolve);
      this.socket.write(encode({ seq, type: 'request', command, ...(args === undefined ? {} : { arguments: args }) }));
    });
  }

  /** The body of a request's response. @throws Error if the request failed. */
  async ok(command: string, args?: unknown): Promise<Body> {
    const response = await this.request(command, args);
    if (!response.success) {
      throw new Error(`${command} failed: ${response.message ?? ''}`);
    }
    return (response.body ?? {}) as Body;
  }

  /** The message of a request that fails. */
  async fails(command: string, args?: unknown): Promise<string | undefined> {
    const response = await this.request(command, args);
    expect(response.success).toBe(false);
    return response.message;
  }

  /** The next event of a name whose body matches, of those not read yet. */
  event(name: string, match: (body: Body) => boolean = () => true): Promise<Event> {
    const index = this.unread.findIndex((event) => event.event === name && match((event.body ?? {}) as Body));
    const [event] = index === -1 ? [] : this.unread.splice(index, 1);
    if (event !== undefined) {
      return Promise.resolve(event);
    }
    return new Promise((resolve) => {
      this.waiting.push({ name, match, resolve });
    });
  }

  /** The body of the next `stopped` event. */
  async stopped(): Promise<Body> {
    return (await this.event('stopped')).body as Body;
  }

  write(bytes: string): void {
    this.socket.write(bytes);
  }

  close(): void {
    this.socket.destroy();
  }

  private receive(message: Message): void {
    if (message.type === 'response') {
      this.responses.get(message.request_seq)?.(message);
      this.responses.delete(message.request_seq);
      return;
    }
    if (message.type !== 'event') {
      return;
    }
    this.events.push(message);
    const index = this.waiting.findIndex(
      (waiter) => waiter.name === message.event && waiter.match((message.body ?? {}) as Body),
    );
    if (index >= 0) {
      const [waiter] = this.waiting.splice(index, 1);
      waiter?.resolve(message);
      return;
    }
    this.unread.push(message);
  }
}

const FILE = '/app/index.tess';

function at(line: number, file: string | null = FILE): SourceLocation {
  return { file, importChain: [], line, column: 4 };
}

// The places of the script the tests' executions run, with zero-based lines:
// a route at 3, its call at 8 and its responder at 12, a workflow at 20, and
// its steps at 25 and 30.
const PLACES: DebugPlace[] = [
  { kind: 'route', type: 'HttpListener/Route', id: 'greet', source: at(3) },
  { kind: 'call', type: 'HttpListener/Workflow', source: at(8) },
  { kind: 'responder', type: 'HttpListener/Responder', id: 'ok', source: at(12) },
  { kind: 'workflow', type: 'Workflow', id: 'greet', source: at(20) },
  { kind: 'step', type: 'DataStep', id: 'upper', source: at(25) },
  { kind: 'step', type: 'ConnectorStep', id: 'hello', source: at(30) },
];

const VERSIONS = {
  service: { name: 'Greetings', version: '1.0.0' },
  distribution: { name: '@tessere/tessere', version: '0.1.0' },
  runtime: '0.1.0',
};

const adapters: DebugAdapter[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  await Promise.all(adapters.splice(0).map((adapter) => adapter.stop()));
});

type SessionOptions = Partial<DebugOptions> & { secrets?: string[]; config?: Body };

// A session started for a service, as the runtime starts it, on a free port.
async function session(options: SessionOptions = {}) {
  const context = new Context();
  const adapter = new DebugAdapter(context);
  adapters.push(adapter);
  const logs = new Logs();
  let stops = 0;
  const { secrets = [], config = { port: 8080 }, ...given } = options;
  const service: DebugService = {
    places: PLACES,
    engines: { default: 'js', engines: { js: new Engine() } },
    config,
    secrets,
    options: { host: '127.0.0.1', port: 0, wait: false, ...given },
    versions: VERSIONS,
    stop: () => {
      stops += 1;
      return Promise.resolve();
    },
  };
  const started = adapter.start(service, logs);
  if (options.wait !== true) {
    await started;
  }
  return {
    adapter,
    context,
    started,
    logs,
    handle: adapter.forComponent({ type: 'HttpListener', id: 'api' }),
    port: () => adapter.address?.port ?? 0,
    stops: () => stops,
  };
}

type AttachOptions = {
  breakpoints?: { line: number; condition?: string; hitCondition?: string; logMessage?: string }[];
  logLevel?: string;
  failures?: boolean;
  launch?: boolean;
  token?: string;
  pathMappings?: unknown;
  linesStartAt1?: boolean;
  path?: string;
};

// A debugger that has launched or attached, and set its breakpoints.
async function attached(port: number, options: AttachOptions = {}): Promise<Client> {
  const client = await Client.connect(port);
  clients.push(client);
  await client.ok('initialize', {
    adapterID: 'tessere',
    linesStartAt1: options.linesStartAt1 ?? true,
    columnsStartAt1: options.linesStartAt1 ?? true,
  });
  await client.ok(options.launch === true ? 'launch' : 'attach', {
    ...(options.token === undefined ? {} : { token: options.token }),
    ...(options.logLevel === undefined ? {} : { logLevel: options.logLevel }),
    ...(options.pathMappings === undefined ? {} : { pathMappings: options.pathMappings }),
  });
  await client.event('initialized');
  if (options.breakpoints !== undefined) {
    await client.ok('setBreakpoints', { source: { path: options.path ?? FILE }, breakpoints: options.breakpoints });
  }
  if (options.failures === true) {
    await client.ok('setExceptionBreakpoints', { filters: ['failures'] });
  }
  await client.ok('configurationDone');
  return client;
}

// An execution as the HTTP listener and the workflow report it: the route's
// event and call, the workflow's start and its two steps, the connector's
// call and response, its end, and the reply.
function greet(handle: IDebugger, name: string): Promise<string> {
  const request = { method: 'GET', path: `/greet/${name}`, params: { name } };
  return handle.frame({ name: 'Route(greet)', thread: `GET /greet/${name}`, source: at(3) }, async () => {
    await handle.point({ name: 'event', source: at(3), values: { request } });
    const params = { name };
    await handle.point({ name: 'call', source: at(8), values: { request, params } });
    const result = await handle.frame({ name: 'Workflow(greet)', source: at(20) }, async () => {
      await handle.point({ name: 'start', source: at(20), values: { params } });
      await handle.point({ name: 'step', source: at(25), values: { params, state: {} } });
      const upper = name.toUpperCase();
      await handle.point({ name: 'step', source: at(30), values: { params, state: { upper } } });
      const data = await handle.frame({ name: 'HttpConnector(hello)', source: at(30) }, async () => {
        await handle.point({ name: 'call', values: { request: { method: 'POST', body: { name: upper } } } });
        const answer = { message: `Hello, ${upper}!` };
        await handle.point({ name: 'response', values: { response: { status: 200, data: answer } } });
        return answer;
      });
      const greeting = { greeting: data.message };
      await handle.point({ name: 'end', values: { params, state: { upper, hello: data }, result: greeting } });
      return greeting;
    });
    await handle.point({
      name: 'reply',
      source: at(12),
      values: { request, workflow: result, response: { statusCode: 200, body: result } },
    });
    return result.greeting;
  });
}

// The frames of a paused thread, as name and line.
async function stack(client: Client, threadId: unknown): Promise<string[]> {
  const { stackFrames } = (await client.ok('stackTrace', { threadId })) as {
    stackFrames: { name: string; line: number }[];
  };
  return stackFrames.map(({ name, line }) => `${name} @${line}`);
}

// The variables of the first scope of a paused thread's top frame.
async function locals(client: Client, threadId: unknown): Promise<Record<string, string>> {
  const { stackFrames } = (await client.ok('stackTrace', { threadId })) as { stackFrames: { id: number }[] };
  const { scopes } = (await client.ok('scopes', { frameId: stackFrames[0]?.id })) as {
    scopes: { variablesReference: number }[];
  };
  const { variables } = (await client.ok('variables', { variablesReference: scopes[0]?.variablesReference })) as {
    variables: { name: string; value: string }[];
  };
  return Object.fromEntries(variables.map(({ name, value }) => [name, value]));
}

describe('starting and stopping', () => {
  it('listens on the address it is given, and says where', async () => {
    const { adapter, logs, port } = await session();
    expect(port()).toBeGreaterThan(0);
    expect(adapter.address).toEqual({ host: '127.0.0.1', port: port() });
    expect(logs.messages('info')).toEqual([`The debug session listens on 127.0.0.1:${port()}`]);
    await expect(adapter.start({} as DebugService, logs)).rejects.toThrow('A debug session starts once');
  });

  it('waits for a debugger to set its breakpoints, with wait', async () => {
    const { adapter, started, logs } = await session({ wait: true });
    let resolved = false;
    void started.then(() => {
      resolved = true;
    });
    while (adapter.address === undefined) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(logs.messages('info')).toEqual([`Waiting for a debugger on 127.0.0.1:${adapter.address.port}`]);
    const client = await Client.connect(adapter.address.port);
    clients.push(client);
    await client.ok('initialize', { adapterID: 'tessere' });
    await client.ok('attach', {});
    await client.ok('setBreakpoints', { source: { path: FILE }, breakpoints: [{ line: 4 }] });
    expect(resolved).toBe(false);
    await client.ok('configurationDone');
    await started;
  });

  it('stops waiting, with an error, for a service that stops first', async () => {
    const { adapter, started } = await session({ wait: true });
    while (adapter.address === undefined) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await adapter.stop();
    await expect(started).rejects.toThrow('The service stopped before a debugger set its breakpoints');
    await adapter.stop();
  });

  it("fails to start where it can't listen", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const { port } = taken.address() as AddressInfo;
    try {
      const adapter = new DebugAdapter(new Context());
      const service = { options: { host: '127.0.0.1', port, wait: false }, places: [], secrets: [] } as unknown;
      await expect(adapter.start(service as DebugService, new Logs())).rejects.toThrow(
        `The debug session can't listen on 127.0.0.1:${port}`,
      );
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it('gives every component the same handle, on', async () => {
    const { adapter, handle } = await session();
    expect(handle.enabled).toBe(true);
    expect(adapter.forComponent({ type: 'Workflow', id: 'greet' })).toBe(handle);
  });
});

describe('initializing and attaching', () => {
  it('says what it supports, then, once a debugger attaches, that it is ready, and the versions', async () => {
    const { port } = await session();
    const client = await Client.connect(port());
    clients.push(client);
    expect(await client.ok('initialize', { adapterID: 'tessere' })).toEqual(CAPABILITIES);
    expect(await client.fails('initialize', {})).toBe('The debug session is initialized already');
    expect(client.events).toEqual([]);
    await client.ok('attach', {});
    expect(await client.fails('attach', {})).toBe('The debugger has launched or attached already');
    await client.event('initialized');
    expect((await client.event('tessere')).body).toEqual(VERSIONS);
  });

  it('wants an initialize before a launch, and path mappings as pairs', async () => {
    const { port } = await session();
    const client = await Client.connect(port());
    clients.push(client);
    expect(await client.fails('launch', {})).toBe('The debugger must initialize the session first');
    await client.ok('initialize', {});
    expect(await client.fails('attach', { pathMappings: [{ localRoot: '/a' }] })).toBe(
      'pathMappings must be a list of pairs of a localRoot and a remoteRoot',
    );
  });

  it("answers what it doesn't support with an error", async () => {
    const { port } = await session();
    const client = await attached(port());
    expect(await client.fails('setFunctionBreakpoints', {})).toBe(
      "The debug session doesn't support 'setFunctionBreakpoints'",
    );
    expect(await client.fails('stackTrace', {})).toBe("The request needs 'threadId', a whole number");
  });

  it('answers nothing but initialize, launch and attach until a debugger gives its token (DBG-018)', async () => {
    const { port, logs } = await session({ token: 'letmein' });
    const early = await Client.connect(port());
    clients.push(early);
    await early.ok('initialize', {});
    expect(await early.fails('threads')).toBe(
      'The debug session needs its token first: give it as token in the launch or attach configuration',
    );
    expect(await early.fails('attach', {})).toBe(
      'The debug session needs a token: give it as token in the launch or attach configuration',
    );
    await early.closed;
    const wrong = await Client.connect(port());
    clients.push(wrong);
    await wrong.ok('initialize', {});
    expect(await wrong.fails('attach', { token: 'guess' })).toBe("The token is not the debug session's");
    await wrong.closed;
    expect(logs.messages('warn')).toHaveLength(2);
    expect(wrong.events).toEqual([]);
    const right = await attached(port(), { token: 'letmein' });
    expect(await right.ok('threads')).toEqual({ threads: [] });
  });

  it('takes one debugger at a time', async () => {
    const { port } = await session();
    await attached(port());
    const second = await Client.connect(port());
    clients.push(second);
    expect(await second.fails('initialize', {})).toBe('Another debugger is connected to the service');
    await second.closed;
  });

  it('takes a connection for its debugger once it asks something, so that a check that it listens takes nothing', async () => {
    const { port, logs } = await session();
    // A check that the port listens, as an editor's launch makes, stays open
    // while another connects and asks.
    const check = await Client.connect(port());
    clients.push(check);
    const debuggerClient = await attached(port());
    expect(await debuggerClient.ok('threads')).toEqual({ threads: [] });
    check.close();
    await check.closed;
    expect(logs.messages('info').filter((message) => message.startsWith('A debugger'))).toEqual([
      'A debugger connected',
    ]);
  });

  it('disconnects a debugger that sends what is not the protocol', async () => {
    const { port, logs } = await session();
    const client = await Client.connect(port());
    clients.push(client);
    client.write('Content-Length: 2\r\n\r\n[]');
    await client.closed;
    expect(logs.messages('warn')).toEqual([
      'A debugger sent what is not the Debug Adapter Protocol, and was disconnected',
    ]);
    // Another can connect.
    await attached(port());
  });
});

describe('breakpoints', () => {
  it('are verified on the places of definitions, and only there', async () => {
    const { port } = await session();
    const client = await attached(port());
    const { breakpoints } = (await client.ok('setBreakpoints', {
      source: { path: FILE },
      breakpoints: [{ line: 4 }, { line: 5 }, { line: 26, condition: 'params.name ==' }, { line: 26, logMessage: 'x' }],
    })) as { breakpoints: Body[] };
    expect(breakpoints).toEqual([
      { id: 1, verified: true, line: 4 },
      {
        id: 2,
        verified: false,
        line: 5,
        message:
          'A breakpoint goes on a definition of kind route, command, call, responder, workflow, agent, step, test or mock, and this line has none',
      },
      expect.objectContaining({
        id: 3,
        verified: false,
        message: expect.stringMatching(/^The condition is not valid: /),
      }),
      { id: 4, verified: true, line: 26 },
    ]);
    const elsewhere = (await client.ok('setBreakpoints', { source: { path: '/other.tess' }, lines: [4] })) as {
      breakpoints: Body[];
    };
    expect(elsewhere.breakpoints).toMatchObject([{ verified: false, line: 4 }]);
    const nowhere = (await client.ok('setBreakpoints', { source: {}, breakpoints: [{}] })) as { breakpoints: Body[] };
    expect(nowhere.breakpoints).toMatchObject([{ verified: false, message: 'A breakpoint needs a line' }]);
  });

  it('pause the execution that reaches them, on a thread named after its event, and no other', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 4 }] });
    const ada = greet(handle, 'Ada');
    const stopped = await client.stopped();
    expect(stopped).toMatchObject({ reason: 'breakpoint', allThreadsStopped: false, hitBreakpointIds: [1] });
    const { threadId } = stopped;
    expect(await client.ok('threads')).toEqual({ threads: [{ id: threadId, name: 'GET /greet/Ada' }] });
    expect(await stack(client, threadId)).toEqual(['Route(greet) @4']);
    const { stackFrames } = (await client.ok('stackTrace', { threadId })) as { stackFrames: Body[] };
    expect(stackFrames).toEqual([
      { id: expect.any(Number), name: 'Route(greet)', source: { name: 'index.tess', path: FILE }, line: 4, column: 5 },
    ]);
    // The breakpoint pauses each execution that reaches it, each on its thread.
    const bob = greet(handle, 'Bob');
    const other = await client.stopped();
    expect(other.threadId).not.toBe(threadId);
    await client.ok('continue', { threadId: other.threadId });
    expect(await bob).toBe('Hello, BOB!');
    expect(await client.ok('continue', { threadId })).toEqual({ allThreadsContinued: false });
    expect(await ada).toBe('Hello, ADA!');
  });

  it('pause where their condition holds, and where it fails, saying why', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), {
      breakpoints: [
        { line: 4, condition: 'request.params.name == "Bob"' },
        { line: 9, condition: 'nothing.at.all' },
      ],
    });
    // Ada passes the route, but not the failing condition of the call.
    const ada = greet(handle, 'Ada');
    const failed = await client.stopped();
    expect(failed).toMatchObject({ reason: 'breakpoint', hitBreakpointIds: [2] });
    expect(failed.description).toMatch(/^Paused: the breakpoint's condition failed: nothing is not defined/);
    expect(await stack(client, failed.threadId)).toEqual(['Route(greet) @9']);
    await client.ok('setBreakpoints', {
      source: { path: FILE },
      breakpoints: [{ line: 4, condition: 'request.params.name == "Bob"' }],
    });
    await client.ok('continue', { threadId: failed.threadId });
    expect(await ada).toBe('Hello, ADA!');
    const bob = greet(handle, 'Bob');
    // Set again unchanged, the breakpoint keeps its id.
    expect(await client.stopped()).toMatchObject({ reason: 'breakpoint', hitBreakpointIds: [1] });
    await client.ok('setBreakpoints', { source: { path: FILE }, breakpoints: [] });
    const [stopped] = client.events.filter(({ event }) => event === 'stopped').slice(-1);
    await client.ok('continue', { threadId: (stopped?.body as Body).threadId });
    expect(await bob).toBe('Hello, BOB!');
  });

  it('check hit counts and the expressions of logpoints when they are set', async () => {
    const { port } = await session();
    const client = await attached(port());
    const { breakpoints } = (await client.ok('setBreakpoints', {
      source: { path: FILE },
      breakpoints: [
        { line: 4, hitCondition: '2' },
        { line: 9, hitCondition: 'often' },
        { line: 26, logMessage: 'Hello, {params.name ==}' },
      ],
    })) as { breakpoints: Body[] };
    expect(breakpoints).toEqual([
      { id: 1, verified: true, line: 4 },
      {
        id: 2,
        verified: false,
        line: 9,
        message:
          "'often' is not a hit count: give a number, such as 5, to pause from the fifth time, or a number after >, >=, =, <, <= or %",
      },
      expect.objectContaining({
        id: 3,
        verified: false,
        line: 26,
        message: expect.stringMatching(/^The expression \{params\.name ==\} is not valid: /),
      }),
    ]);
  });

  it('pause from the time their hit count says, counting the times their condition holds', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 4, hitCondition: '2' }] });
    expect(await greet(handle, 'Ada')).toBe('Hello, ADA!');
    // Set again unchanged, a breakpoint keeps counting.
    expect(
      await client.ok('setBreakpoints', { source: { path: FILE }, breakpoints: [{ line: 4, hitCondition: '2' }] }),
    ).toEqual({ breakpoints: [{ id: 1, verified: true, line: 4 }] });
    const bob = greet(handle, 'Bob');
    const second = await client.stopped();
    expect(second).toMatchObject({ reason: 'breakpoint', hitBreakpointIds: [1] });
    await client.ok('continue', { threadId: second.threadId });
    expect(await bob).toBe('Hello, BOB!');
    // Changed, it counts from the start, the times its condition holds.
    await client.ok('setBreakpoints', {
      source: { path: FILE },
      breakpoints: [{ line: 4, condition: 'request.params.name != "Cy"', hitCondition: '== 2' }],
    });
    expect(await greet(handle, 'Cy')).toBe('Hello, CY!');
    expect(await greet(handle, 'Di')).toBe('Hello, DI!');
    const eve = greet(handle, 'Eve');
    const stopped = await client.stopped();
    expect(stopped).toMatchObject({ reason: 'breakpoint', hitBreakpointIds: [2] });
    expect(await client.ok('threads')).toEqual({ threads: [{ id: stopped.threadId, name: 'GET /greet/Eve' }] });
    await client.ok('continue', { threadId: stopped.threadId });
    expect(await eve).toBe('Hello, EVE!');
    expect(await greet(handle, 'Fay')).toBe('Hello, FAY!');
  });

  it('write the message of a logpoint to the debug console, at its place, and go on', async () => {
    const { port, handle } = await session({ secrets: ['s3cret'], config: { key: 's3cret' } });
    const client = await attached(port(), {
      breakpoints: [
        { line: 26, logMessage: 'upper {params.name}, {state} {nothing.here} {config.key}' },
        { line: 4, condition: 'nothing.at.all', logMessage: 'never' },
        { line: 31, hitCondition: '% 2', logMessage: 'every other: {params.name}' },
      ],
    });
    expect(await greet(handle, 'Ada')).toBe('Hello, ADA!');
    expect(await greet(handle, 'Bob')).toBe('Hello, BOB!');
    // The answer comes after the events sent before it.
    await client.ok('threads');
    const outputs = client.events.filter(({ event }) => event === 'output').map(({ body }) => body);
    const place = (line: number) => ({ source: { name: 'index.tess', path: FILE }, line, column: 5 });
    expect(outputs).toEqual([
      { category: 'stderr', output: "The logpoint's condition failed: nothing is not defined\n", ...place(4) },
      {
        category: 'stdout',
        output: `upper Ada, {} <error: nothing is not defined> ${SECRET_MASK}\n`,
        ...place(26),
      },
      { category: 'stderr', output: "The logpoint's condition failed: nothing is not defined\n", ...place(4) },
      {
        category: 'stdout',
        output: `upper Bob, {} <error: nothing is not defined> ${SECRET_MASK}\n`,
        ...place(26),
      },
      { category: 'stdout', output: 'every other: Bob\n', ...place(31) },
    ]);
    expect(client.events.some(({ event }) => event === 'stopped')).toBe(false);
  });

  it('count lines and columns from 0 for a debugger that does', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { linesStartAt1: false, breakpoints: [{ line: 3 }] });
    const ada = greet(handle, 'Ada');
    const { threadId } = await client.stopped();
    const { stackFrames } = (await client.ok('stackTrace', { threadId })) as { stackFrames: Body[] };
    expect(stackFrames[0]).toMatchObject({ line: 3, column: 4 });
    await client.ok('continue', { threadId });
    await ada;
  });

  it("translate the debugger's paths with its path mappings, both ways", async () => {
    const { port, handle } = await session();
    const client = await attached(port(), {
      pathMappings: [{ localRoot: '/home/me/greetings/', remoteRoot: '/app' }],
      path: '/home/me/greetings/index.tess',
      breakpoints: [{ line: 4 }],
    });
    const ada = greet(handle, 'Ada');
    const { threadId } = await client.stopped();
    const { stackFrames } = (await client.ok('stackTrace', { threadId })) as { stackFrames: Body[] };
    expect(stackFrames[0]).toMatchObject({ source: { name: 'index.tess', path: '/home/me/greetings/index.tess' } });
    await client.ok('continue', { threadId });
    await ada;
  });

  it("don't pause at a point that reports a failure, which pauses only for Failures", async () => {
    const { port, handle } = await session();
    await attached(port(), { breakpoints: [{ line: 31 }] });
    await handle.frame({ name: 'Workflow(greet)', source: at(20) }, () =>
      handle.point({ name: 'failure', source: at(30), values: {}, error: new Error('no') }),
    );
  });
});

describe('the app log (DBG-017)', () => {
  function event(level: LogLevel, message: string, data?: unknown, component?: string): ComponentEvent {
    return { name: 'step.ran', type: 'DataStep', component, level, message, data };
  }

  it("writes the service's events to the debug console, from info, each at the place of its frame", async () => {
    const { adapter, port, handle } = await session({ secrets: ['s3cret'] });
    // Before a debugger attaches, there is no one to write to.
    adapter.receive(event(LogLevel.ERROR, 'Nobody reads this'));
    const client = await attached(port());
    await handle.frame({ name: 'Workflow(greet)', source: at(20) }, async () => {
      adapter.receive(event(LogLevel.INFO, 'The workflow started', { params: { name: 'Ada' } }, 'greet'));
      await handle.point({ name: 'step', source: at(25), values: {} });
      adapter.receive(event(LogLevel.DEBUG, 'Hidden from info'));
      adapter.receive(event(LogLevel.WARN, 'The step was slow', Promise.resolve({ token: 's3cret' })));
    });
    adapter.receive(event(LogLevel.ERROR, 'Outside any execution'));
    const outputs = [];
    for (let count = 0; count < 3; count += 1) {
      outputs.push((await client.event('output')).body);
    }
    const place = (line: number) => ({ source: { name: 'index.tess', path: FILE }, line, column: 5 });
    expect(outputs).toEqual([
      {
        category: 'stdout',
        output: 'INFO  The workflow started (component=greet) {"params":{"name":"Ada"}}\n',
        ...place(21),
      },
      { category: 'stderr', output: `WARN  The step was slow {"token":"${SECRET_MASK}"}\n`, ...place(26) },
      { category: 'stderr', output: 'ERROR Outside any execution\n' },
    ]);
  });

  it("writes from the debugger's logLevel, or from a workflow's or a step's own", async () => {
    const { adapter, context, port } = await session();
    const client = await attached(port(), { logLevel: 'debug' });
    adapter.receive(event(LogLevel.TRACE, 'Below debug'));
    adapter.receive(event(LogLevel.DEBUG, 'From debug'));
    context.withValue(APP_LOG_LEVEL, LogLevel.TRACE, () => {
      adapter.receive(event(LogLevel.TRACE, "From the workflow's trace"));
    });
    context.withValue(APP_LOG_LEVEL, LogLevel.ERROR, () => {
      adapter.receive(event(LogLevel.WARN, "Below the step's error"));
    });
    expect((await client.event('output')).body).toEqual({ category: 'stdout', output: 'DEBUG From debug\n' });
    expect((await client.event('output')).body).toEqual({
      category: 'stdout',
      output: "TRACE From the workflow's trace\n",
    });
    await client.ok('threads');
    expect(client.events.filter(({ event: name }) => name === 'output')).toHaveLength(2);
  });

  it('refuses a logLevel that is not a level', async () => {
    const { port } = await session();
    const client = await Client.connect(port());
    clients.push(client);
    await client.ok('initialize', {});
    expect(await client.fails('attach', { logLevel: 'loud' })).toBe(
      "'loud' is not a log level. Use one of: trace, debug, info, warn, error, fatal",
    );
    expect(await client.fails('attach', { logLevel: 3 })).toBe('logLevel must be the name of a level, such as debug');
  });
});

describe('paths', () => {
  it.each([
    ['/home/me/app/index.tess', '/home/me/app', '/srv/app', '/srv/app/index.tess'],
    ['/home/me/app', '/home/me/app/', '/srv/app/', '/srv/app'],
    ['/home/me/apples/index.tess', '/home/me/app', '/srv/app', undefined],
    ['C:\\Users\\me\\app\\lib\\steps.tess', 'c:\\users\\me\\app', '/srv/app', '/srv/app/lib/steps.tess'],
    ['/srv/app/lib/steps.tess', '/srv/app', 'C:\\Users\\me\\app', 'C:\\Users\\me\\app\\lib\\steps.tess'],
    ['/home/me/app/index.tess', '/home/me/app/\\/', '/srv/app\\/', '/srv/app/index.tess'],
  ])('%s, from %s to %s, is %s', (path, from, to, translated) => {
    expect(translate(path, from, to)).toBe(translated);
  });

  it('translates in time linear in the length of a mapping', () => {
    const from = `/a${'/'.repeat(200_000)}b`;
    const started = performance.now();
    expect(translate(`${from}/index.tess`, from, '/srv/app')).toBe('/srv/app/index.tess');
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('stepping (DBG-013)', () => {
  it('steps over, into and out, across the frames of an execution', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 4 }] });
    const ada = greet(handle, 'Ada');
    const { threadId } = await client.stopped();
    const steps: [string, string[]][] = [
      ['next', ['Route(greet) @9']],
      ['stepIn', ['Workflow(greet) @21', 'Route(greet) @9']],
      ['next', ['Workflow(greet) @26', 'Route(greet) @9']],
      ['next', ['Workflow(greet) @31', 'Route(greet) @9']],
      ['stepIn', ['HttpConnector(hello) @31', 'Workflow(greet) @31', 'Route(greet) @9']],
      ['next', ['HttpConnector(hello) @31', 'Workflow(greet) @31', 'Route(greet) @9']],
      ['stepOut', ['Workflow(greet) @21', 'Route(greet) @9']],
      ['stepOut', ['Route(greet) @13']],
    ];
    for (const [command, frames] of steps) {
      await client.ok(command, { threadId });
      const stopped = await client.stopped();
      expect([command, stopped.reason, stopped.threadId]).toEqual([command, 'step', threadId]);
      expect([command, await stack(client, threadId)]).toEqual([command, frames]);
    }
    expect(await locals(client, threadId)).toMatchObject({ response: '{statusCode: 200, body: {…}}' });
    await client.ok('continue', { threadId });
    expect(await ada).toBe('Hello, ADA!');
  });

  it('shows what each frame last exposed, and the config, with the expressions that read them', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 31 }] });
    const ada = greet(handle, 'Ada');
    const { threadId } = await client.stopped();
    const { stackFrames } = (await client.ok('stackTrace', { threadId })) as { stackFrames: { id: number }[] };
    const [workflow, route] = stackFrames;
    const { scopes } = (await client.ok('scopes', { frameId: workflow?.id })) as { scopes: Body[] };
    expect(scopes).toEqual([
      { name: 'Step', presentationHint: 'locals', variablesReference: expect.any(Number), expensive: false },
      { name: 'Config', variablesReference: expect.any(Number), expensive: false },
    ]);
    const variables = async (reference: unknown) =>
      ((await client.ok('variables', { variablesReference: reference })) as { variables: Body[] }).variables;
    const [params, state] = await variables(scopes[0]?.variablesReference);
    expect(state).toMatchObject({ name: 'state', value: '{upper: "ADA"}', evaluateName: 'state' });
    expect(await variables(state?.variablesReference)).toEqual([
      { name: 'upper', value: '"ADA"', type: 'string', variablesReference: 0, evaluateName: 'state.upper' },
    ]);
    expect(params).toMatchObject({ name: 'params', value: '{name: "Ada"}' });
    expect(await variables(scopes[1]?.variablesReference)).toEqual([
      { name: 'port', value: '8080', type: 'number', variablesReference: 0, evaluateName: 'config.port' },
    ]);
    // The route's frame shows its own last point, the call.
    const routeScopes = (await client.ok('scopes', { frameId: route?.id })) as { scopes: Body[] };
    expect(routeScopes.scopes[0]).toMatchObject({ name: 'Call' });
    await client.ok('continue', { threadId });
    await ada;
    // Its frames and variables are gone once it goes on.
    expect(await client.fails('scopes', { frameId: workflow?.id })).toBe(
      `There is no frame ${String(workflow?.id)}: its thread has gone on`,
    );
    expect(await variables(scopes[0]?.variablesReference)).toEqual([]);
  });

  it('pauses a frame that runs alongside its siblings on a thread of its own, and steps into each', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 26 }] });
    const rates = handle.frame({ name: 'Workflow(rates)', thread: 'POST /rates', source: at(20) }, async () => {
      await handle.point({ name: 'step', source: at(25), values: {} });
      const all = await handle.frame({ name: 'BundleStep(all)', source: at(25) }, () =>
        Promise.all(
          ['eur', 'usd'].map((currency) =>
            handle.frame({ name: `DataStep(${currency})`, source: at(30), concurrent: true }, async () => {
              await handle.point({ name: 'step', source: at(30), values: { currency } });
              return currency;
            }),
          ),
        ),
      );
      await handle.point({ name: 'end', values: { result: all } });
      return all;
    });
    const { threadId } = await client.stopped();
    await client.ok('stepIn', { threadId });
    const first = await client.stopped();
    const second = await client.stopped();
    const { threads } = (await client.ok('threads')) as { threads: { id: number; name: string }[] };
    expect(threads.map(({ name }) => name).sort()).toEqual([
      'POST /rates',
      'POST /rates › DataStep(eur)',
      'POST /rates › DataStep(usd)',
    ]);
    for (const stopped of [first, second]) {
      expect(stopped.reason).toBe('step');
      const [own, ...held] = await stack(client, stopped.threadId);
      expect(own).toMatch(/^DataStep\((eur|usd)\) @31$/);
      expect(held).toEqual(['BundleStep(all) @26', 'Workflow(rates) @26']);
    }
    const started = client.events.filter(
      ({ event, body }) => event === 'thread' && (body as Body).reason === 'started',
    );
    expect(started).toHaveLength(3);
    await client.ok('continue', { threadId: first.threadId });
    await client.ok('continue', { threadId: second.threadId });
    // The thread that stepped into the bundle pauses at its next point.
    const after = await client.stopped();
    expect(after).toMatchObject({ reason: 'step', threadId });
    expect(await stack(client, threadId)).toEqual(['Workflow(rates) @21']);
    await client.ok('continue', { threadId });
    expect(await rates).toEqual(['eur', 'usd']);
    await client.event('thread', (body) => body.reason === 'exited' && body.threadId === threadId);
  });

  it('goes on in the thread that started a concurrent one, for a step past its end', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 31 }] });
    const rates = handle.frame({ name: 'Workflow(rates)', thread: 'POST /rates', source: at(20) }, async () => {
      await handle.frame({ name: 'BundleStep(all)', source: at(25) }, () =>
        handle.frame({ name: 'DataStep(eur)', source: at(30), concurrent: true }, () =>
          handle.point({ name: 'step', source: at(30), values: {} }),
        ),
      );
      await handle.point({ name: 'end', values: {} });
    });
    const paused = await client.stopped();
    await client.ok('next', { threadId: paused.threadId });
    const after = await client.stopped();
    expect(after.reason).toBe('step');
    expect(after.threadId).not.toBe(paused.threadId);
    expect(await stack(client, after.threadId)).toEqual(['Workflow(rates) @21']);
    await client.ok('continue', { threadId: after.threadId });
    await rates;
  });

  it('pauses a thread that runs at its next point, when asked to', async () => {
    const { port, handle } = await session();
    const client = await attached(port());
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const slow = handle.frame({ name: 'Workflow(slow)', source: at(20) }, async () => {
      await gate;
      await handle.point({ name: 'step', source: at(25), values: {}, note: 'skipped: its condition is false' });
    });
    const started = await client.event('thread', (body) => body.reason === 'started');
    const { threadId } = started.body as Body;
    expect(await client.ok('threads')).toEqual({ threads: [{ id: threadId, name: 'Workflow(slow)' }] });
    expect(await stack(client, threadId)).toEqual([]);
    expect(await client.fails('next', { threadId })).toBe(`Thread ${String(threadId)} is not paused`);
    await client.ok('pause', { threadId });
    open();
    expect(await client.stopped()).toMatchObject({
      reason: 'pause',
      threadId,
      description: 'Paused on pause (skipped: its condition is false)',
    });
    expect(await stack(client, threadId)).toEqual(['Workflow(slow) (skipped: its condition is false) @26']);
    await client.ok('pause', { threadId });
    await client.ok('continue', { threadId });
    await slow;
    expect(await client.fails('pause', { threadId })).toBe(`There is no thread ${String(threadId)}: it has ended`);
  });

  it("doesn't pause at a point outside any frame, or while no debugger has set its breakpoints", async () => {
    const { port, handle } = await session();
    await handle.point({ name: 'step', source: at(25), values: {} });
    const client = await Client.connect(port());
    clients.push(client);
    await client.ok('initialize', {});
    await client.ok('attach', {});
    await client.ok('setBreakpoints', { source: { path: FILE }, breakpoints: [{ line: 4 }] });
    expect(await greet(handle, 'Ada')).toBe('Hello, ADA!');
  });
});

describe('failures', () => {
  // An execution whose connector's call fails, which the step and the
  // workflow pass on, before a failure of its own.
  function failing(handle: IDebugger, error: Error, other: Error): Promise<void> {
    return handle.frame({ name: 'Workflow(greet)', thread: 'POST /greet', source: at(20) }, async () => {
      await handle.frame({ name: 'HttpConnector(hello)', source: at(30) }, () =>
        handle.point({ name: 'response', values: { request: {} }, error }),
      );
      await handle.point({ name: 'failure', source: at(30), values: { params: {} }, error });
      await handle.point({ name: 'end', values: { params: {} }, error: other });
    });
  }

  it('pause where a failure is first reported, while Failures is on, and not where it is passed on', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { failures: true });
    const error = Object.assign(new Error('The call failed'), { code: 'HTTP_FAILED' });
    const execution = failing(handle, error, new TypeError('Another'));
    const first = await client.stopped();
    expect(first).toMatchObject({ reason: 'exception', description: 'Paused on a failure', text: 'The call failed' });
    expect(await stack(client, first.threadId)).toEqual(['HttpConnector(hello) @31', 'Workflow(greet) @21']);
    expect(await client.ok('exceptionInfo', { threadId: first.threadId })).toEqual({
      exceptionId: 'HTTP_FAILED',
      description: 'The call failed',
      breakMode: 'always',
      details: { message: 'The call failed', typeName: 'Error' },
    });
    expect(await locals(client, first.threadId)).toMatchObject({
      error: '{name: "Error", message: "The call failed", code: "HTTP_FAILED"}',
    });
    await client.ok('continue', { threadId: first.threadId });
    const second = await client.stopped();
    expect(second).toMatchObject({ reason: 'exception', text: 'Another' });
    expect(await stack(client, second.threadId)).toEqual(['Workflow(greet) @21']);
    await client.ok('continue', { threadId: second.threadId });
    await execution;
  });

  it("don't pause while Failures is off, unless stepping reaches them", async () => {
    const { port, handle } = await session();
    const client = await attached(port());
    await failing(handle, new Error('no'), new Error('again'));
    await client.ok('setBreakpoints', { source: { path: FILE }, breakpoints: [{ line: 21 }] });
    const stepped = handle.frame({ name: 'Workflow(greet)', thread: 'POST /greet', source: at(20) }, async () => {
      await handle.point({ name: 'start', source: at(20), values: {} });
      await handle.point({ name: 'failure', source: at(25), values: {}, error: 'a text' });
    });
    const { threadId } = await client.stopped();
    expect(await client.fails('exceptionInfo', { threadId })).toBe(
      `Thread ${String(threadId)} is not paused at a failure`,
    );
    await client.ok('next', { threadId });
    expect(await client.stopped()).toMatchObject({ reason: 'step', text: 'a text' });
    expect(await client.ok('exceptionInfo', { threadId })).toMatchObject({
      exceptionId: 'string',
      description: 'a text',
    });
    await client.ok('continue', { threadId });
    await stepped;
  });
});

describe('evaluating', () => {
  it("evaluates against what the frame's last point exposed, and the config", async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 4 }] });
    const ada = greet(handle, 'Ada');
    const { threadId } = await client.stopped();
    const { stackFrames } = (await client.ok('stackTrace', { threadId, startFrame: 0, levels: 1 })) as {
      stackFrames: { id: number }[];
    };
    const frameId = stackFrames[0]?.id;
    expect(await client.ok('evaluate', { expression: 'request.params.name', frameId, context: 'hover' })).toEqual({
      result: '"Ada"',
      type: 'string',
      variablesReference: 0,
    });
    expect(await client.ok('evaluate', { expression: '{{ config.port + 1 }}', frameId })).toMatchObject({
      result: '8081',
    });
    const request = await client.ok('evaluate', { expression: 'request', frameId, context: 'watch' });
    const { variables } = (await client.ok('variables', { variablesReference: request.variablesReference })) as {
      variables: Body[];
    };
    expect(variables.map(({ evaluateName }) => evaluateName)).toEqual([
      'request.method',
      'request.path',
      'request.params',
    ]);
    const list = await client.ok('evaluate', { expression: '[1, 2].map(x => x * 2)', frameId, context: 'repl' });
    expect(list).toEqual({
      result: 'Array(2)',
      type: 'array',
      variablesReference: expect.any(Number),
      indexedVariables: 2,
    });
    const items = (await client.ok('variables', { variablesReference: list.variablesReference })) as {
      variables: Body[];
    };
    expect(items.variables.map(({ evaluateName }) => evaluateName)).toEqual([undefined, undefined]);
    expect(await client.ok('evaluate', { expression: 'request.params', frameId, context: 'clipboard' })).toEqual({
      result: '{\n  "name": "Ada"\n}',
      variablesReference: 0,
    });
    expect(await client.fails('evaluate', { expression: 'params.name', frameId })).toMatch(/params is not defined/);
    expect(await client.fails('evaluate', { expression: '(pour){{ 1 }}', frameId })).toBe(
      "The distribution has no expression engine 'pour'. It has: js",
    );
    await client.ok('continue', { threadId });
    await ada;
    // Without a frame, against the config alone.
    expect(await client.ok('evaluate', { expression: 'config.port', context: 'repl' })).toMatchObject({
      result: '8080',
    });
    expect(await client.ok('evaluate', { expression: 'config', context: 'clipboard' })).toMatchObject({
      result: '{\n  "port": 8080\n}',
    });
    expect(await client.ok('evaluate', { expression: '"text"', context: 'clipboard' })).toMatchObject({
      result: 'text',
    });
    // What JSON can't hold is copied as its text, or as Node.js shows it.
    expect(await client.ok('evaluate', { expression: 'undefined', context: 'clipboard' })).toMatchObject({
      result: 'undefined',
    });
    const loop = '(() => { const node = { id: 1 }; node.self = node; return node; })()';
    expect(await client.ok('evaluate', { expression: loop, context: 'clipboard' })).toMatchObject({
      result: '<ref *1> { id: 1, self: [Circular *1] }',
    });
  });
});

describe('masking (NFR-002, DBG-014)', () => {
  it('never sends the value of a secret', async () => {
    const secret = 's3cr3t-t0ken';
    const { port, handle } = await session({ secrets: [secret], config: { apiKey: secret } });
    const client = await attached(port(), { breakpoints: [{ line: 4 }] });
    const execution = handle.frame({ name: 'Route(greet)', thread: `GET /greet/${secret}`, source: at(3) }, () =>
      handle.point({
        name: 'event',
        source: at(3),
        values: { request: { headers: { authorization: `Bearer ${secret}` }, [secret]: 1 } },
        note: `with ${secret}`,
      }),
    );
    const { threadId } = await client.stopped();
    expect(await client.ok('threads')).toEqual({ threads: [{ id: threadId, name: `GET /greet/${SECRET_MASK}` }] });
    const { stackFrames } = (await client.ok('stackTrace', { threadId })) as { stackFrames: { id: number }[] };
    const frameId = stackFrames[0]?.id;
    const evaluated = await client.ok('evaluate', { expression: 'request.headers.authorization', frameId });
    expect(evaluated.result).toBe(`"Bearer ${SECRET_MASK}"`);
    const copied = await client.ok('evaluate', { expression: 'request', frameId, context: 'clipboard' });
    expect(copied.result).toContain(SECRET_MASK);
    const { scopes } = (await client.ok('scopes', { frameId })) as { scopes: { variablesReference: number }[] };
    const config = await client.ok('variables', { variablesReference: scopes[1]?.variablesReference });
    expect(config).toMatchObject({ variables: [{ name: 'apiKey', value: `"${SECRET_MASK}"` }] });
    const request = await client.ok('evaluate', { expression: 'request', frameId });
    const entries = await client.ok('variables', { variablesReference: request.variablesReference });
    expect(entries).toMatchObject({
      variables: [{ name: 'headers' }, { name: SECRET_MASK, evaluateName: `request["${SECRET_MASK}"]` }],
    });
    await client.ok('continue', { threadId });
    await execution;
    await client.fails('evaluate', { expression: `"${secret}".nothing.at.all` });
    expect(JSON.stringify(client.events)).not.toContain(secret);
    expect(JSON.stringify(client.events)).toContain(`Paused on breakpoint (with ${SECRET_MASK})`);
  });
});

describe('leaving and ending', () => {
  it('lets every paused thread go on, and forgets the breakpoints, for a debugger that leaves', async () => {
    const { port, handle, logs, stops } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 4 }] });
    const ada = greet(handle, 'Ada');
    await client.stopped();
    await client.ok('disconnect', {});
    expect(await ada).toBe('Hello, ADA!');
    await client.closed;
    expect(stops()).toBe(0);
    expect(logs.messages('info')).toContain('The debugger left');
    // The service runs on, and waits for another.
    const next = await attached(port());
    expect(await greet(handle, 'Bob')).toBe('Hello, BOB!');
    next.close();
  });

  it('does the same for a debugger whose connection drops', async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 4 }] });
    const ada = greet(handle, 'Ada');
    await client.stopped();
    client.close();
    expect(await ada).toBe('Hello, ADA!');
  });

  it('stops the service for a debugger that launched it, or that asks to', async () => {
    const launched = await session();
    const launcher = await attached(launched.port(), { launch: true });
    await launcher.ok('disconnect', {});
    await launcher.closed;
    expect(launched.stops()).toBe(1);

    const kept = await session();
    const keeper = await attached(kept.port(), { launch: true });
    await keeper.ok('disconnect', { terminateDebuggee: false });
    await keeper.closed;
    expect(kept.stops()).toBe(0);

    const attachedTo = await session();
    const asking = await attached(attachedTo.port());
    await asking.ok('disconnect', { terminateDebuggee: true });
    await asking.closed;
    expect(attachedTo.stops()).toBe(1);

    const terminated = await session();
    const terminator = await attached(terminated.port());
    await terminator.ok('terminate', {});
    await new Promise((resolve) => setImmediate(resolve));
    expect(terminated.stops()).toBe(1);
  });

  it('logs a service that fails to stop', async () => {
    const adapter = new DebugAdapter(new Context());
    adapters.push(adapter);
    const logs = new Logs();
    await adapter.start(
      {
        places: [],
        engines: { default: 'js', engines: { js: new Engine() } },
        config: {},
        secrets: [],
        options: { host: '127.0.0.1', port: 0, wait: false },
        versions: {},
        stop: () => Promise.reject(new Error('stuck')),
      },
      logs,
    );
    const client = await attached(adapter.address?.port ?? 0);
    await client.ok('terminate', {});
    while (!logs.messages('error').includes('The service failed to stop')) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

  it('ends the session when the service stops, letting paused threads go on', async () => {
    const { adapter, port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 4 }] });
    const ada = greet(handle, 'Ada');
    await client.stopped();
    await adapter.stop();
    expect(await ada).toBe('Hello, ADA!');
    await client.event('terminated');
    await client.closed;
    // A session that has stopped pauses nothing.
    expect(await greet(handle, 'Bob')).toBe('Hello, BOB!');
  });
});

describe('timeouts (DBG-016)', () => {
  it('give a signal that aborts in time, in a frame or outside one', async () => {
    const { handle } = await session();
    const outside = handle.timeout(5);
    const inside = await handle.frame({ name: 'Agent(a)', source: at(20) }, () => Promise.resolve(handle.timeout(5)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(outside.aborted).toBe(true);
    expect(inside.aborted).toBe(true);
  });

  it("don't count the time their execution is paused", async () => {
    const { port, handle } = await session();
    const client = await attached(port(), { breakpoints: [{ line: 21 }] });
    let signal: AbortSignal | undefined;
    const run = handle.frame({ name: 'Agent(a)', source: at(20) }, async () => {
      signal = handle.timeout(30);
      await handle.point({ name: 'start', source: at(20), values: {} });
    });
    const { threadId } = await client.stopped();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(signal?.aborted).toBe(false);
    await client.ok('continue', { threadId });
    await run;
  });
});
