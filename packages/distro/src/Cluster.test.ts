import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from '@jest/globals';
import type { Distribution, Worker } from '@tessere/runtime';
import { Runtime } from '@tessere/runtime';
import { Primary, runWorker } from './Cluster';
import type { ForkWorker, IPrimaryChannel, IWorkerProcess, SystemLog, WorkerMessage } from './Cluster';

// The primary of a service on several workers, with stand-ins for the
// processes it starts, and what a worker does, with a stand-in for its
// channel to the primary and a service of the tests' own (NFR-018).

// A tick of the event loop, after which what was queued has run.
function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

// The process of a worker, which the test has say and do what a worker's
// would. It exits once it is told to stop, as a worker does.
class FakeChild implements IWorkerProcess {
  readonly messages: WorkerMessage[] = [];
  private messageListener: (message: unknown) => void = () => undefined;
  private exitListener: (code: number | null, signal: string | null) => void = () => undefined;

  constructor(readonly worker: Worker) {}

  send(message: WorkerMessage): void {
    this.messages.push(message);
    if (message.tessere === 'stop') {
      setImmediate(() => {
        this.exit(0);
      });
    }
  }

  onMessage(listener: (message: unknown) => void): void {
    this.messageListener = listener;
  }

  onExit(listener: (code: number | null, signal: string | null) => void): void {
    this.exitListener = listener;
  }

  say(message: unknown): void {
    this.messageListener(message);
  }

  exit(code: number | null, signal: string | null = null): void {
    this.exitListener(code, signal);
  }
}

// What the primary starts, in order, and the fork that starts them.
function children(): { started: FakeChild[]; fork: ForkWorker } {
  const started: FakeChild[] = [];
  return {
    started,
    fork: (worker) => {
      const child = new FakeChild(worker);
      started.push(child);
      return child;
    },
  };
}

// A system log that keeps what it is given.
function recordingLog(): { log: SystemLog; logged: [string, string, unknown][] } {
  const logged: [string, string, unknown][] = [];
  const at =
    (level: string) =>
    (message: string, event?: unknown): void => {
      logged.push([level, message, event]);
    };
  return {
    log: {
      trace: at('trace'),
      debug: at('debug'),
      info: at('info'),
      warn: at('warn'),
      error: at('error'),
      fatal: at('fatal'),
    },
    logged,
  };
}

// Starts a primary, and has each worker it starts say it started.
async function startAll(primary: Primary, each: FakeChild[]): Promise<void> {
  const starting = primary.start();
  for (const child of [...each]) {
    child.say({ tessere: 'started' });
  }
  await starting;
}

describe('Primary', () => {
  it('starts every worker with its number and the count, and resolves once each has started', async () => {
    const { started: each, fork } = children();
    const { log, logged } = recordingLog();
    const primary = new Primary({ count: 3, fork, log });
    let ready = false;
    const starting = primary.start().then(() => {
      ready = true;
    });
    expect(each.map(({ worker }) => worker)).toEqual([
      { number: 1, count: 3 },
      { number: 2, count: 3 },
      { number: 3, count: 3 },
    ]);
    // A message that is not the primary's is not a start.
    each[0]?.say('hello');
    each[0]?.say({ tessere: 'started' });
    each[1]?.say({ tessere: 'started' });
    await tick();
    expect(ready).toBe(false);
    each[2]?.say({ tessere: 'started' });
    await starting;
    expect(logged).toEqual([['info', 'The service started', { workers: 3 }]]);
  });

  it('stops every worker it runs, and resolves once each has exited', async () => {
    const { started: each, fork } = children();
    const { log, logged } = recordingLog();
    const primary = new Primary({ count: 2, fork, log });
    await startAll(primary, each);
    await primary.stop();
    expect(each.map(({ messages }) => messages)).toEqual([[{ tessere: 'stop' }], [{ tessere: 'stop' }]]);
    expect(logged.at(-1)).toEqual(['info', 'The workers stopped', { workers: 2 }]);
    // None of them crashed: no other was started.
    expect(each).toHaveLength(2);
  });

  it('stops the others when a worker cannot start, and says why', async () => {
    const { started: each, fork } = children();
    const primary = new Primary({ count: 3, fork, log: recordingLog().log });
    const starting = primary.start();
    each[0]?.say({ tessere: 'started' });
    each[1]?.say({ tessere: 'failed', error: 'The HTTP listener cannot listen' });
    each[1]?.exit(1);
    await expect(starting).rejects.toThrow('Worker 2 could not start: The HTTP listener cannot listen');
    // The one that started, and the one still starting, are told to stop.
    expect(each.map(({ messages }) => messages)).toEqual([[{ tessere: 'stop' }], [], [{ tessere: 'stop' }]]);
  });

  it('says how a worker exited that ended before it said anything', async () => {
    const { started: each, fork } = children();
    const killed = new Primary({ count: 1, fork, log: recordingLog().log }).start();
    each[0]?.exit(null, 'SIGKILL');
    await expect(killed).rejects.toThrow('Worker 1 could not start: it was ended by SIGKILL');
    const exited = new Primary({ count: 1, fork, log: recordingLog().log }).start();
    each[1]?.exit(1);
    await expect(exited).rejects.toThrow('Worker 1 could not start: it exited with code 1');
  });

  it('starts a new worker with the number of one that crashes', async () => {
    const { started: each, fork } = children();
    const { log, logged } = recordingLog();
    const primary = new Primary({ count: 2, fork, log });
    await startAll(primary, each);
    each[1]?.exit(null, 'SIGKILL');
    expect(each[2]?.worker).toEqual({ number: 2, count: 2 });
    expect(logged).toContainEqual(['error', 'A worker crashed', { worker: 2, exit: 'it was ended by SIGKILL' }]);
    each[2]?.say({ tessere: 'started' });
    await tick();
    expect(logged.at(-1)).toEqual(['info', 'A worker restarted', { worker: 2 }]);
    await primary.stop();
    expect(each).toHaveLength(3);
  });

  it('stops the service when workers crash five times within a minute, counting one that cannot start', async () => {
    const { started: each, fork } = children();
    const { log, logged } = recordingLog();
    let time = 0;
    const primary = new Primary({ count: 2, fork, log, now: () => time });
    await startAll(primary, each);
    let outcome: Error | undefined;
    void primary.failed.then((error) => {
      outcome = error;
    });

    // Worker 1 crashes three times, and a new worker 1 then can't start.
    each[0]?.exit(1);
    for (const index of [2, 3]) {
      time += 1_000;
      each[index]?.say({ tessere: 'started' });
      each[index]?.exit(1);
    }
    time += 1_000;
    each[4]?.say({ tessere: 'failed', error: 'boom' });
    each[4]?.exit(1);
    await tick();
    expect(logged).toContainEqual(['error', 'A worker crashed', { worker: 1, exit: 'Worker 1 could not start: boom' }]);
    expect(outcome).toBeUndefined();

    // Worker 2's crash is the fifth: the primary stops the new worker 1,
    // which is still starting, starts no other, and then the service stops.
    time += 1_000;
    each[1]?.exit(1);
    await tick();
    await tick();
    expect(outcome?.message).toBe('Workers crashed 5 times within 60000 milliseconds, so the service stops');
    expect(logged).toContainEqual([
      'error',
      'The workers keep crashing, so the service stops',
      { crashes: 5, within: 60_000 },
    ]);
    expect(each).toHaveLength(6);
    expect(each[5]?.messages).toEqual([{ tessere: 'stop' }]);
  });

  it('forgets crashes more than a minute old', async () => {
    const { started: each, fork } = children();
    let time = 0;
    const primary = new Primary({ count: 1, fork, log: recordingLog().log, now: () => time });
    await startAll(primary, each);
    let failed = false;
    void primary.failed.then(() => {
      failed = true;
    });
    // A crash every 15 seconds: never five within a minute.
    for (let crash = 0; crash < 6; crash += 1) {
      each.at(-1)?.exit(1);
      each.at(-1)?.say({ tessere: 'started' });
      await tick();
      time += 15_000;
    }
    expect(failed).toBe(false);
    expect(each).toHaveLength(7);
    await primary.stop();
  });

  it('starts no new worker for one that exits while the primary stops them, or one still starting', async () => {
    const { started: each, fork } = children();
    const primary = new Primary({ count: 2, fork, log: recordingLog().log });
    await startAll(primary, each);
    // Worker 2 crashes, and its new worker is still starting when the
    // primary stops them all.
    each[1]?.exit(1);
    await primary.stop();
    expect(each).toHaveLength(3);
    expect(each[2]?.messages).toEqual([{ tessere: 'stop' }]);
  });
});

// The distribution the tests run scripts on: their own, test/services.yaml.
const distribution: Distribution = {
  name: '@tessere/test-distribution',
  version: '0.0.0',
  services: fileURLToPath(new URL('../test/services.yaml', import.meta.url)),
};

const HELLO = `Project
  title = "Hello"

  Config
    port = %env(PORT, "8080")%
    worker = {{ process.worker }}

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
                  worker = {{ config.worker }}

  Workflow(greet)
    Params
      name: string
    Result
      message: string
    Steps
      DataStep(message)
        resolver = {{ ({ message: \`Hello, \${params.name}!\` }) }}
`;

// A channel to a primary that keeps what the worker sends, and gives it what
// the test has the primary say.
function channel(): IPrimaryChannel & { sent: WorkerMessage[]; disconnected: boolean; say(message: unknown): void } {
  let listener: (message: unknown) => void = () => undefined;
  const fake = {
    sent: [] as WorkerMessage[],
    disconnected: false,
    send: (message: WorkerMessage) => {
      fake.sent.push(message);
      return Promise.resolve();
    },
    onMessage: (each: (message: unknown) => void) => {
      listener = each;
    },
    disconnect: () => {
      fake.disconnected = true;
    },
    say: (message: unknown) => {
      listener(message);
    },
  };
  return fake;
}

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writeScript(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-worker-'));
  dirs.push(dir);
  await writeFile(join(dir, 'index.tess'), source);
  return join(dir, 'index.tess');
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

// Waits until a condition holds.
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// Waits until a worker has told its primary whether its service started.
// If it didn't, it throws the reason, once the worker has ended, for
// onFreePort to try another port if the worker's was taken.
async function reported(primary: { sent: WorkerMessage[] }, running: Promise<number>): Promise<void> {
  await until(() => primary.sent.length > 0);
  const [message] = primary.sent;
  if (message?.tessere === 'failed') {
    await running;
    throw new Error(message.error);
  }
}

describe('runWorker', () => {
  it('starts the service as its worker, says it started, and stops when the primary says so', async () => {
    const file = await writeScript(HELLO);
    const signals = process.listenerCount('SIGTERM');
    const [port, { primary, running }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', PORT: String(port) } });
      const primary = channel();
      const running = runWorker(runtime, file, {}, { number: 2, count: 2 }, primary);
      await reported(primary, running);
      return { primary, running };
    });
    expect(primary.sent).toEqual([{ tessere: 'started' }]);

    const response = await fetch(`http://127.0.0.1:${String(port)}/hello`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada' }),
    });
    // The service's Config read the worker from the environment, which
    // these tests don't set: worker 1 of 1.
    expect(await response.json()).toEqual({ message: 'Hello, Ada!', worker: 1 });

    // Signals are the primary's: a worker carries on.
    expect(process.listenerCount('SIGTERM')).toBe(signals + 1);
    process.emit('SIGTERM', 'SIGTERM');
    await tick();
    expect(primary.disconnected).toBe(false);

    primary.say({ tessere: 'stop' });
    expect(await running).toBe(0);
    expect(primary.disconnected).toBe(true);
    expect(process.listenerCount('SIGTERM')).toBe(signals);
    await expect(fetch(`http://127.0.0.1:${String(port)}/hello`, { method: 'POST' })).rejects.toThrow();
  });

  it('stops once it has started when the primary says stop before', async () => {
    const file = await writeScript(HELLO);
    const [, { primary, running }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', PORT: String(port) } });
      const primary = channel();
      const running = runWorker(runtime, file, {}, { number: 1, count: 2 }, primary);
      primary.say({ tessere: 'stop' });
      await reported(primary, running);
      return { primary, running };
    });
    expect(await running).toBe(0);
    expect(primary.sent).toEqual([{ tessere: 'started' }]);
  });

  it('says why it could not start: a script with errors', async () => {
    const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal' } });
    const primary = channel();
    const script = await writeScript('Project\n  title = "Broken"\n\n  Nonsense(thing)\n    value = 1\n');
    expect(await runWorker(runtime, script, {}, { number: 1, count: 2 }, primary)).toBe(1);
    expect(primary.sent).toEqual([
      { tessere: 'failed', error: expect.stringMatching(/^The script has errors: .*Nonsense/) },
    ]);
    expect(primary.disconnected).toBe(true);
  });

  it('says why it could not start: a listener that cannot listen', async () => {
    // A port that another server listens on.
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, resolve));
    const address = taken.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', PORT: String(port) } });
      const primary = channel();
      expect(await runWorker(runtime, await writeScript(HELLO), {}, { number: 1, count: 2 }, primary)).toBe(1);
      expect(primary.sent).toEqual([{ tessere: 'failed', error: expect.stringContaining(String(port)) }]);
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });
});
