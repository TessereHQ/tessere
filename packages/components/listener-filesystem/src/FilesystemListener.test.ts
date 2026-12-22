import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IDebugger,
  IEventEmitter,
  ILogger,
  IResolver,
  ITelemetry,
  ListenerContext,
  LogInput,
  Session,
  SourceLocation,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import { FilesystemListener } from './FilesystemListener';
import type { FileValue, FilesystemListenerConfig } from './FilesystemListener';
import { Watcher } from './Watcher';
import type { ChangeKind } from './Watcher';
import type { Change, FileWatcherFactory, FileWatcherHandlers, FileWatcherOptions } from './FileWatcher';
import { AgentCall, WorkflowCall } from './WorkflowCall';

// A system log that keeps what it is given.
class Logs implements ILogger {
  readonly entries: { level: string; message: string; details: unknown }[] = [];
  private log(level: string, message: string, details?: unknown): void {
    this.entries.push({ level, message, details });
  }
  trace = (message: string, details?: LogInput) => {
    this.log('trace', message, details);
  };
  debug = (message: string, details?: LogInput) => {
    this.log('debug', message, details);
  };
  info = (message: string, details?: LogInput) => {
    this.log('info', message, details);
  };
  warn = (message: string, details?: LogInput) => {
    this.log('warn', message, details);
  };
  error = (message: string, details?: LogInput) => {
    this.log('error', message, details);
  };
  fatal = (message: string, details?: LogInput) => {
    this.log('fatal', message, details);
  };

  find(message: string) {
    return this.entries.find((entry) => entry.message === message);
  }
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  // The span current as each event was emitted, which the runtime's records
  // carry (TOTEL-014), while a test gives `current`.
  readonly spans: [string, string | undefined][] = [];
  current: (() => string | undefined) | undefined;
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
    if (this.current !== undefined) {
      this.spans.push([name, this.current()]);
    }
  }

  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }

  data(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

// A fileWatcher the tests drive: it reports the changes they give it.
class FakeFileWatcher {
  options: FileWatcherOptions | undefined;
  handlers: FileWatcherHandlers | undefined;
  closed = false;
  // Changes reported while it starts, as for the files that are there.
  initial: Change[] = [];
  failStart: Error | undefined;
  failClose: Error | undefined;

  readonly factory: FileWatcherFactory = (options, handlers) => {
    if (this.failStart !== undefined) {
      return Promise.reject(this.failStart);
    }
    this.options = options;
    this.handlers = handlers;
    for (const change of this.initial) {
      handlers.change(change);
    }
    return Promise.resolve({
      close: () => {
        this.closed = true;
        return this.failClose === undefined ? Promise.resolve() : Promise.reject(this.failClose);
      },
    });
  };

  change(kind: ChangeKind, path: string, existing = false): void {
    const details = kind === 'deleted' ? {} : { size: 10, modified: '2026-11-22T10:00:00.000Z' };
    this.handlers?.change({ kind, path, existing, ...details });
  }
}

// One execution the listener started: its values, and those it set.
type Run = { values: ExecutionValues; set: Record<string, unknown> };

// Executions as the runtime starts them: with the change, and the session
// the mapping gives. `fail` makes setting a value throw, as a fault would.
function contextOf(resolve: WorkflowResolver, options: { fail?: boolean; refuse?: boolean } = {}) {
  const runs: Run[] = [];
  const execute: ExecutionStarter = async (input, fn) => {
    if (options.refuse === true) {
      throw new Error('No executions now');
    }
    const id = `s${runs.length + 1}`;
    const base: ExecutionValues = { config: { region: 'eu' }, ...input.values, session: { id } };
    let session: Record<string, unknown> = { id };
    let sessionError: string | undefined;
    try {
      session = { id, ...((await input.session?.resolve(base)) as object | undefined) };
    } catch (error) {
      sessionError = (error as Error).message;
    }
    const run: Run = { values: { ...base, session }, set: {} };
    runs.push(run);
    return fn({
      session: session as Session,
      ...(sessionError === undefined ? {} : { sessionError }),
      // What the run sets is read back, as the runtime's executions give it.
      values: () => ({ ...run.values, ...run.set }),
      set: (name, value) => {
        if (options.fail === true) {
          throw new Error('The store is gone');
        }
        run.set[name] = value;
      },
    });
  };
  const context: ListenerContext = { config: { region: 'eu' }, execute, workflowResolver: resolve };
  return { context, runs };
}

// A workflow resolver that keeps each call, and answers with `answer`.
function resolverOf(answer: (id: string, params: WorkflowRequest) => Promise<unknown> = () => Promise.resolve('done')) {
  const calls: [string, WorkflowRequest][] = [];
  const resolve: WorkflowResolver = (id, params) => {
    calls.push([id, params]);
    return answer(id, params);
  };
  return { calls, resolve };
}

function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void } {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

// Gives the parameters from the file's path and name.
const fromFile: IResolver = {
  resolve: (context) => {
    const { path, name } = context.file as FileValue;
    return Promise.resolve({ path, name });
  },
};

function watcherOf(
  id: string,
  paths: string[],
  options: {
    ignore?: string[];
    on?: ChangeKind[];
    existing?: boolean;
    enabled?: boolean;
    params?: IResolver;
    agent?: boolean;
    source?: SourceLocation;
    traced?: Readonly<Record<string, IResolver>>;
  } = {},
): Watcher {
  const params = options.params ?? fromFile;
  const workflow = options.agent === true ? undefined : new WorkflowCall('import-order', params);
  const agent = options.agent === true ? new AgentCall('order-reader', params) : undefined;
  return new Watcher(
    id,
    undefined,
    paths,
    options.ignore,
    options.on,
    options.existing,
    options.enabled,
    workflow,
    agent,
    options.source,
    options.traced,
  );
}

let base: string;
let root: string;
const listeners: FilesystemListener[] = [];

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tessere-listener-')));
  root = join(base, 'root');
  await mkdir(join(root, 'inbox'), { recursive: true });
});

afterEach(async () => {
  await Promise.all(listeners.splice(0).map((listener) => listener.stop()));
  await rm(base, { recursive: true, force: true });
});

function listenerOf(
  watchers: Watcher[],
  options: {
    enabled?: boolean;
    config?: Partial<FilesystemListenerConfig>;
    session?: IResolver;
    traced?: readonly string[] | Readonly<Record<string, IResolver>>;
    telemetry?: ITelemetry;
    debug?: IDebugger;
    source?: SourceLocation;
  } = {},
) {
  const logs = new Logs();
  const events = new Events();
  const fileWatcher = new FakeFileWatcher();
  const { config, ...given } = options;
  const listener = new FilesystemListener('inbox', { root, ...config }, logs, events, {
    description: 'Orders',
    ...given,
    fileWatcherFactory: fileWatcher.factory,
  });
  listener.setWatchers(watchers);
  listeners.push(listener);
  return { listener, logs, events, fileWatcher };
}

describe('FilesystemListener', () => {
  it('describes itself', () => {
    const { listener } = listenerOf([]);
    expect([listener.getId(), listener.getDescription(), listener.getType()]).toEqual([
      'inbox',
      'Orders',
      'FilesystemListener',
    ]);
    expect(listener.getConfig()).toEqual({ root });
  });

  it('refuses a root that does not exist when it starts, unless it is to be created, and numbers out of range', async () => {
    // Building it touches nothing, as a test builds it without starting it.
    const missing = listenerOf([], { config: { root: join(base, 'none') } }).listener;
    await expect(missing.start(contextOf(resolverOf().resolve).context)).rejects.toThrow('does not exist');
    const made = listenerOf([], { config: { root: join(base, 'made'), createRoot: true } }).listener;
    await made.start(contextOf(resolverOf().resolve).context);
    await made.stop();
    expect(() => listenerOf([], { config: { concurrency: 0 } })).toThrow(
      "The filesystem listener's concurrency must be a whole number of 1 or more",
    );
    expect(() => listenerOf([], { config: { settle: -1 } })).toThrow('settle');
    expect(() => listenerOf([], { config: { poll: 1.5 } })).toThrow('poll');
    expect(() => listenerOf([], { config: { drainTimeout: '5' as unknown as number } })).toThrow('drainTimeout');
  });

  it('watches the directory part of each pattern, none inside another, and tells the system log', async () => {
    const { listener, logs, fileWatcher } = listenerOf(
      [
        watcherOf('orders', ['inbox/*.json', 'inbox/2026/**/*.csv']),
        watcherOf('prices', ['config/prices.yaml'], { existing: true }),
        watcherOf('off', ['elsewhere/*'], { enabled: false }),
      ],
      { config: { settle: 500, poll: 1000 } },
    );
    await listener.start(contextOf(resolverOf().resolve).context);
    expect(fileWatcher.options).toMatchObject({ paths: ['config/prices.yaml', 'inbox'], settle: 500, poll: 1000 });
    expect(logs.find('The filesystem listener started')?.details).toEqual({
      listener: 'inbox',
      root,
      watching: ['config/prices.yaml', 'inbox'],
      watchers: [
        { id: 'orders', paths: ['inbox/*.json', 'inbox/2026/**/*.csv'], on: ['created', 'changed'] },
        { id: 'prices', paths: ['config/prices.yaml'], on: ['created', 'changed'], existing: true },
        { id: 'off', paths: ['elsewhere/*'], on: ['created', 'changed'], enabled: false },
      ],
    });
  });

  it('watches the whole root for a pattern without a directory part', async () => {
    const { listener, fileWatcher } = listenerOf([watcherOf('a', ['inbox/*']), watcherOf('b', ['*.json'])]);
    await listener.start(contextOf(resolverOf().resolve).context);
    expect(fileWatcher.options?.paths).toEqual(['.']);
  });

  it('runs the workflow of the first watcher that handles a change, with the change as file', async () => {
    const { calls, resolve } = resolverOf();
    const { context, runs } = contextOf(resolve);
    const { listener, events, fileWatcher } = listenerOf([
      watcherOf('drafts', ['inbox/draft-*.json'], { on: ['deleted'] }),
      watcherOf('orders', ['inbox/*.json']),
      watcherOf('everything', ['**']),
    ]);
    await listener.start(context);
    fileWatcher.change('created', 'inbox/draft-1.json');
    await flush();

    // drafts doesn't take created, so orders handles it, and everything never does.
    expect(calls).toEqual([['import-order', { path: 'inbox/draft-1.json', name: 'draft-1.json' }]]);
    expect(runs[0]?.values.file).toEqual({
      watcher: 'orders',
      event: 'created',
      path: 'inbox/draft-1.json',
      name: 'draft-1.json',
      dir: 'inbox',
      ext: '.json',
      size: 10,
      modified: '2026-11-22T10:00:00.000Z',
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
    expect(runs[0]?.set).toEqual({ workflow: 'done' });
    expect(events.names()).toEqual(['run.started', 'run.completed']);
    expect(events.data('run.completed')).toEqual([
      {
        watcher: 'orders',
        event: 'created',
        path: 'inbox/draft-1.json',
        workflow: 'import-order',
        duration: expect.any(Number),
      },
    ]);
  });

  it('gives a deleted file without its size, and a file in the root its directory as .', async () => {
    const { resolve } = resolverOf();
    const { context, runs } = contextOf(resolve);
    const { listener, fileWatcher } = listenerOf([watcherOf('all', ['*'], { on: ['deleted'] })]);
    await listener.start(context);
    fileWatcher.change('deleted', 'notes');
    await flush();
    expect(runs[0]?.values.file).toEqual({
      watcher: 'all',
      event: 'deleted',
      path: 'notes',
      name: 'notes',
      dir: '.',
      ext: '',
      time: expect.any(String),
    });
  });

  it('runs an agent, and keeps its result as agent', async () => {
    const { resolve } = resolverOf(() => Promise.resolve({ summary: 'ok' }));
    const { context, runs } = contextOf(resolve);
    const { listener, events, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'], { agent: true })]);
    await listener.start(context);
    fileWatcher.change('changed', 'inbox/a.json');
    await flush();
    expect(runs[0]?.set).toEqual({ agent: { summary: 'ok' } });
    expect(events.data('run.completed')[0]).toMatchObject({ agent: 'order-reader' });
  });

  it('leaves out changes no watcher handles', async () => {
    const { calls, resolve } = resolverOf();
    const { listener, events, fileWatcher } = listenerOf([
      watcherOf('orders', ['inbox/*.json'], { ignore: ['inbox/x.json'] }),
    ]);
    await listener.start(contextOf(resolve).context);
    fileWatcher.change('created', 'inbox/a.csv');
    fileWatcher.change('created', 'inbox/x.json');
    fileWatcher.change('deleted', 'inbox/a.json');
    await flush();
    expect(calls).toEqual([]);
    expect(events.names()).toEqual([]);
  });

  it('handles the files there at the start only for the watchers that take them', async () => {
    const { calls, resolve } = resolverOf();
    const { listener, fileWatcher } = listenerOf([
      watcherOf('orders', ['inbox/*.json']),
      watcherOf('backlog', ['inbox/*'], { existing: true }),
    ]);
    fileWatcher.initial = [
      { kind: 'created', path: 'inbox/old.json', existing: true, size: 1, modified: '2026-11-22T09:00:00.000Z' },
    ];
    await listener.start(contextOf(resolve).context);
    await flush();
    expect(calls).toEqual([['import-order', { path: 'inbox/old.json', name: 'old.json' }]]);
  });

  describe('a file there at the start that changed before it settled', () => {
    const settledLater: Change = {
      kind: 'created',
      path: 'inbox/monday.csv',
      existing: true,
      changedSinceStart: true,
      size: 17,
      modified: '2026-11-22T10:00:00.000Z',
    };

    // The `file` of each run, as watcher, event and path.
    async function runsFor(watchers: Watcher[], change: Change): Promise<string[]> {
      const { resolve } = resolverOf();
      const { context, runs } = contextOf(resolve);
      const { listener, fileWatcher } = listenerOf(watchers);
      await listener.start(context);
      fileWatcher.handlers?.change(change);
      await flush();
      return runs.map((run) => {
        const { watcher, event, path } = run.values.file as FileValue;
        return `${watcher} ${event} ${path}`;
      });
    }

    it('is changed for a watcher that does not take the files there at the start', async () => {
      expect(await runsFor([watcherOf('orders', ['inbox/*'])], settledLater)).toEqual([
        'orders changed inbox/monday.csv',
      ]);
      expect(await runsFor([watcherOf('orders', ['inbox/*'], { on: ['created'] })], settledLater)).toEqual([]);
    });

    it('is created for one that does, and changed for the first one after it that does not', async () => {
      const backlog = (): Watcher => watcherOf('backlog', ['inbox/*'], { existing: true, on: ['created'] });
      const orders = (): Watcher => watcherOf('orders', ['inbox/*']);
      expect(await runsFor([backlog(), orders()], settledLater)).toEqual([
        'backlog created inbox/monday.csv',
        'orders changed inbox/monday.csv',
      ]);
      expect(await runsFor([orders(), backlog()], settledLater)).toEqual([
        'backlog created inbox/monday.csv',
        'orders changed inbox/monday.csv',
      ]);
    });

    it('is created only, for a watcher that takes it both ways', async () => {
      expect(
        await runsFor(
          [watcherOf('backlog', ['inbox/*'], { existing: true }), watcherOf('orders', ['inbox/*'])],
          settledLater,
        ),
      ).toEqual(['backlog created inbox/monday.csv']);
    });

    it('is changed for one that takes the files there at the start but not created', async () => {
      expect(
        await runsFor([watcherOf('updates', ['inbox/*'], { existing: true, on: ['changed'] })], settledLater),
      ).toEqual(['updates changed inbox/monday.csv']);
    });

    it('is not changed when it did not change', async () => {
      const { changedSinceStart: _, ...unchanged } = settledLater;
      expect(await runsFor([watcherOf('orders', ['inbox/*'])], unchanged)).toEqual([]);
    });
  });

  it('handles the changes to one file in order, a waiting change absorbing the next', async () => {
    const gate = deferred();
    const { calls, resolve } = resolverOf(async (_, params) => {
      if ((params as { path: string }).path === 'inbox/a.json' && calls.length === 1) {
        await gate.promise;
      }
      return 'done';
    });
    const { context, runs } = contextOf(resolve);
    const { listener, fileWatcher } = listenerOf([
      watcherOf('orders', ['inbox/*'], { on: ['created', 'changed', 'deleted'] }),
    ]);
    await listener.start(context);
    fileWatcher.change('created', 'inbox/a.json');
    await flush();
    fileWatcher.change('changed', 'inbox/a.json');
    fileWatcher.change('changed', 'inbox/a.json');
    fileWatcher.change('changed', 'inbox/a.json');
    fileWatcher.change('deleted', 'inbox/a.json');
    fileWatcher.change('created', 'inbox/b.json');
    await flush();
    expect(runs.map((run) => (run.values.file as FileValue).path)).toEqual(['inbox/a.json', 'inbox/b.json']);
    gate.resolve(undefined);
    await flush();
    await flush();
    expect(runs.map((run) => `${(run.values.file as FileValue).event} ${(run.values.file as FileValue).path}`)).toEqual(
      ['created inbox/a.json', 'created inbox/b.json', 'changed inbox/a.json', 'deleted inbox/a.json'],
    );
  });

  it('runs at most its concurrency at once', async () => {
    const gate = deferred();
    const { calls, resolve } = resolverOf(async () => {
      await gate.promise;
      return 'done';
    });
    const { listener, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])], { config: { concurrency: 2 } });
    await listener.start(contextOf(resolve).context);
    for (const name of ['a', 'b', 'c', 'd']) {
      fileWatcher.change('created', `inbox/${name}`);
    }
    await flush();
    expect(calls).toHaveLength(2);
    gate.resolve(undefined);
    await flush();
    await flush();
    expect(calls).toHaveLength(4);
  });

  it('gives the session from the change, and reports a mapping that fails first', async () => {
    const { resolve } = resolverOf();
    const { context, runs } = contextOf(resolve);
    const session: IResolver = { resolve: (values) => Promise.resolve({ file: (values.file as FileValue).path }) };
    const { listener, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])], { session });
    await listener.start(context);
    fileWatcher.change('created', 'inbox/a.json');
    await flush();
    expect(runs[0]?.values.session).toEqual({ id: 's1', file: 'inbox/a.json' });

    const broken: IResolver = { resolve: () => Promise.reject(new Error('no such field')) };
    const failing = listenerOf([watcherOf('orders', ['inbox/*'])], { session: broken });
    await failing.listener.start(contextOf(resolve).context);
    failing.fileWatcher.change('created', 'inbox/a.json');
    await flush();
    expect(failing.events.names()).toEqual(['session.unmapped', 'run.started', 'run.completed']);
    expect(failing.events.data('session.unmapped')).toEqual([
      { watcher: 'orders', path: 'inbox/a.json', error: 'no such field' },
    ]);
  });

  it('fails a run whose parameters cannot be mapped, or that the workflow rejects, mistakes in the script', async () => {
    const broken: IResolver = { resolve: () => Promise.reject(new Error('file.nope is undefined')) };
    const { calls, resolve } = resolverOf((id) =>
      Promise.reject(new WorkflowParamsError(id, [{ path: '/path', message: 'must match pattern' }])),
    );
    const { listener, events, fileWatcher } = listenerOf([
      watcherOf('broken', ['inbox/broken*'], { params: broken }),
      watcherOf('orders', ['inbox/*']),
    ]);
    await listener.start(contextOf(resolve).context);
    fileWatcher.change('created', 'inbox/broken.json');
    fileWatcher.change('created', 'inbox/a.json');
    await flush();
    expect(calls).toHaveLength(1);
    expect(events.data('run.failed')).toEqual([
      {
        watcher: 'broken',
        event: 'created',
        path: 'inbox/broken.json',
        workflow: 'import-order',
        reason: 'mapping',
        error: 'file.nope is undefined',
      },
      {
        watcher: 'orders',
        event: 'created',
        path: 'inbox/a.json',
        workflow: 'import-order',
        reason: 'parameters',
        problems: [{ path: '/path', message: 'must match pattern' }],
      },
    ]);
  });

  it('reports a workflow that fails, and a fault the script did not cause', async () => {
    const { resolve } = resolverOf(() => Promise.reject(new Error('step failed')));
    const { listener, events, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])]);
    await listener.start(contextOf(resolve).context);
    fileWatcher.change('created', 'inbox/a.json');
    await flush();
    expect(events.data('run.failed')).toEqual([
      {
        watcher: 'orders',
        event: 'created',
        path: 'inbox/a.json',
        workflow: 'import-order',
        reason: 'workflow',
        duration: expect.any(Number),
      },
    ]);

    const faulty = listenerOf([watcherOf('orders', ['inbox/*'])]);
    await faulty.listener.start(contextOf(resolverOf().resolve, { fail: true }).context);
    faulty.fileWatcher.change('created', 'inbox/a.json');
    await flush();
    expect(faulty.events.data('run.failed')).toEqual([
      { watcher: 'orders', event: 'created', path: 'inbox/a.json', workflow: 'import-order', reason: 'internal' },
    ]);
    expect(faulty.logs.find('A run for a file failed unexpectedly')?.details).toMatchObject({
      listener: 'inbox',
      watcher: 'orders',
      path: 'inbox/a.json',
      error: 'The store is gone',
      stack: expect.any(String),
    });
  });

  it('tells only the operator about a change for which no execution can start', async () => {
    const { listener, logs, events, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])]);
    await listener.start(contextOf(resolverOf().resolve, { refuse: true }).context);
    fileWatcher.change('created', 'inbox/a.json');
    await flush();
    expect(events.names()).toEqual([]);
    expect(logs.find('A run for a file failed unexpectedly')?.details).toMatchObject({ error: 'No executions now' });
  });

  it('writes a failure to watch to the system log', async () => {
    const { listener, logs, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])]);
    await listener.start(contextOf(resolverOf().resolve).context);
    fileWatcher.handlers?.error(Object.assign(new Error('watch limit reached'), { code: 'ENOSPC' }));
    expect(logs.find('The filesystem listener could not watch')).toEqual({
      level: 'error',
      message: 'The filesystem listener could not watch',
      details: { listener: 'inbox', error: 'watch limit reached', code: 'ENOSPC' },
    });
  });

  it('watches nothing when it is turned off', async () => {
    const { listener, logs, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])], { enabled: false });
    await listener.start(contextOf(resolverOf().resolve).context);
    expect(fileWatcher.options).toBeUndefined();
    expect(logs.find('The filesystem listener is disabled, so it watches nothing')).toBeDefined();
    await listener.stop();
    expect(logs.find('The filesystem listener stopped')).toBeDefined();
  });

  it('refuses to start twice, or with two watchers of one id', async () => {
    const { listener } = listenerOf([watcherOf('orders', ['inbox/*'])]);
    const { context } = contextOf(resolverOf().resolve);
    await listener.start(context);
    await expect(listener.start(context)).rejects.toThrow("The filesystem listener 'inbox' is already started");

    const twice = listenerOf([watcherOf('orders', ['inbox/*']), watcherOf('orders', ['*.json'])]);
    await expect(twice.listener.start(context)).rejects.toThrow(
      "The filesystem listener 'inbox' has two watchers with the id 'orders'",
    );
  });

  it('refuses to watch through a link, inside the root or out of it', async () => {
    await symlink(join(root, 'inbox'), join(root, 'box'));
    await mkdir(join(base, 'outside'));
    await symlink(join(base, 'outside'), join(root, 'out'));
    const { context } = contextOf(resolverOf().resolve);
    const inside = listenerOf([watcherOf('orders', ['box/*.json'])]);
    await expect(inside.listener.start(context)).rejects.toThrow(
      "The filesystem listener 'inbox' cannot watch 'box', which leads through a link: watch where the link points",
    );
    const out = listenerOf([watcherOf('orders', ['out/*.json'])]);
    await expect(out.listener.start(context)).rejects.toThrow(
      "The filesystem listener 'inbox' cannot watch 'out': The path 'out' leads outside the root through a link",
    );
    // A directory that doesn't exist yet is watched for.
    const later = listenerOf([watcherOf('orders', ['later/*.json'])]);
    await later.listener.start(context);
    expect(later.fileWatcher.options?.paths).toEqual(['later']);
  });

  it('can be started again after a fileWatcher that fails to start', async () => {
    const { listener, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])]);
    const { context } = contextOf(resolverOf().resolve);
    fileWatcher.failStart = new Error('cannot watch');
    await expect(listener.start(context)).rejects.toThrow('cannot watch');
    fileWatcher.failStart = undefined;
    await listener.start(context);
    expect(fileWatcher.options).toBeDefined();
  });

  it('stops watching, drops what has not started, and lets runs in flight finish', async () => {
    const gate = deferred();
    const { calls, resolve } = resolverOf(async () => {
      await gate.promise;
      return 'done';
    });
    const { listener, logs, events, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])], {
      config: { concurrency: 1 },
    });
    await listener.start(contextOf(resolve).context);
    fileWatcher.change('created', 'inbox/a');
    fileWatcher.change('created', 'inbox/b');
    fileWatcher.change('created', 'inbox/c');
    await flush();
    const stopped = listener.stop();
    await flush();
    expect(fileWatcher.closed).toBe(true);
    expect(logs.find('Changes that had not started were dropped')?.details).toEqual({ listener: 'inbox', count: 2 });
    // A change after the stop is not handled.
    fileWatcher.change('created', 'inbox/d');
    gate.resolve(undefined);
    await stopped;
    expect(calls).toHaveLength(1);
    expect(events.names()).toEqual(['run.started', 'run.completed']);
    expect(logs.find('The filesystem listener stopped')).toBeDefined();
    // Stopping again does nothing.
    await listener.stop();
  });

  it('names the files whose runs are still going after the drain timeout', async () => {
    const { resolve } = resolverOf(() => new Promise(() => undefined));
    const { listener, logs, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])], {
      config: { drainTimeout: 20 },
    });
    await listener.start(contextOf(resolve).context);
    fileWatcher.change('created', 'inbox/stuck.json');
    await flush();
    await listener.stop();
    expect(logs.find('Runs were still going after the drain timeout')?.details).toEqual({
      listener: 'inbox',
      drainTimeout: 20,
      paths: ['inbox/stuck.json'],
    });
  });

  it('reports a fileWatcher that fails to close, and still stops', async () => {
    const { listener, logs, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*'])]);
    await listener.start(contextOf(resolverOf().resolve).context);
    fileWatcher.failClose = new Error('close failed');
    await listener.stop();
    expect(logs.find('The filesystem listener could not watch')?.details).toMatchObject({ error: 'close failed' });
    expect(logs.find('The filesystem listener stopped')).toBeDefined();
  });
});

describe('a change it is given to handle (inject)', () => {
  it('runs the first watcher that handles it, without being started or looking at the files', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ imported: true }));
    const { listener, events } = listenerOf(
      [watcherOf('csv', ['inbox/*.csv']), watcherOf('orders', ['inbox/*.json'])],
      // A root that doesn't exist: handling a change given never opens it.
      { config: { root: join(base, 'never-made') } },
    );
    const { context, runs } = contextOf(resolve);
    const reply = await listener.inject(context, {
      event: 'created',
      path: 'inbox/order-7.json',
      size: 12,
      modified: '2026-11-24T10:00:00.000Z',
      time: '2026-11-24T10:00:01.000Z',
    });
    expect(reply).toEqual({ watcher: 'orders', outcome: 'completed', result: { imported: true } });
    expect(calls).toEqual([['import-order', { path: 'inbox/order-7.json', name: 'order-7.json' }]]);
    expect(runs[0]?.values.file).toEqual({
      watcher: 'orders',
      event: 'created',
      path: 'inbox/order-7.json',
      name: 'order-7.json',
      dir: 'inbox',
      ext: '.json',
      size: 12,
      modified: '2026-11-24T10:00:00.000Z',
      time: '2026-11-24T10:00:01.000Z',
    });
    expect(events.emitted.map(({ name }) => name)).toEqual(['run.started', 'run.completed']);
  });

  it('gives nothing for a change no watcher handles, and how a run ended otherwise', async () => {
    const { listener } = listenerOf([watcherOf('orders', ['inbox/*.json'], { on: ['created'] })]);
    const done = contextOf(resolverOf().resolve).context;
    expect(await listener.inject(done, { event: 'deleted', path: 'inbox/a.json' })).toEqual({});
    const changed = await listener.inject(done, { event: 'created', path: './inbox//a.json' });
    expect(changed).toEqual({ watcher: 'orders', outcome: 'completed', result: 'done' });

    const rejecting = resolverOf(() => Promise.reject(new WorkflowParamsError('import-order', [])));
    expect(
      await listener.inject(contextOf(rejecting.resolve).context, { event: 'created', path: 'inbox/a.json' }),
    ).toEqual({
      watcher: 'orders',
      outcome: 'failed',
    });
    const failing = resolverOf(() => Promise.reject(new Error('Down')));
    expect(
      await listener.inject(contextOf(failing.resolve).context, { event: 'created', path: 'inbox/a.json' }),
    ).toEqual({
      watcher: 'orders',
      outcome: 'failed',
    });
    expect(
      await listener.inject(contextOf(resolverOf().resolve, { fail: true }).context, {
        event: 'created',
        path: 'inbox/a.json',
      }),
    ).toEqual({ watcher: 'orders', outcome: 'failed' });
    expect(
      await listener.inject(contextOf(resolverOf().resolve, { refuse: true }).context, {
        event: 'created',
        path: 'inbox/a.json',
      }),
    ).toEqual({ watcher: 'orders', outcome: 'failed' });
  });

  it('refuses an event that is not a change', async () => {
    const { listener } = listenerOf([]);
    const { context } = contextOf(resolverOf().resolve);
    await expect(listener.inject(context, { event: 'moved', path: 'a' })).rejects.toThrow(
      'A change to handle needs its event, created, changed or deleted, and its path',
    );
    await expect(listener.inject(context, { event: 'created' })).rejects.toThrow('needs its event');
    await expect(listener.inject(context, undefined)).rejects.toThrow('needs its event');
  });
});

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  // Where the listener and its watchers are written, counted from 0.
  const at = (line: number): SourceLocation => ({ file: 'index.tess', importChain: [], line, column: 3 });

  it("runs each change in the listener's span, which starts a trace, and its watcher's, in which its workflow runs, without its path", async () => {
    const telemetry = new RecordingTelemetry();
    const inside: (string | undefined)[] = [];
    const { resolve } = resolverOf(() => {
      inside.push(telemetry.current()?.spanId);
      return Promise.resolve('done');
    });
    const { context } = contextOf(resolve);
    // A watcher that doesn't take the change has no span.
    const { listener, fileWatcher } = listenerOf(
      [
        watcherOf('sheets', ['inbox/*.csv'], { source: at(14) }),
        watcherOf('orders', ['inbox/*.json'], { source: at(20) }),
      ],
      { telemetry: telemetry.handle('FilesystemListener', 'inbox'), source: at(10) },
    );
    await listener.start(context);
    fileWatcher.change('created', 'inbox/order-1.json');
    await flush();

    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'FilesystemListener(inbox)',
        kind: 'internal',
        parentSpanId: undefined,
        attributes: {
          'tessere.component.type': 'FilesystemListener',
          'tessere.component.id': 'inbox',
          'tessere.block.type': 'FilesystemListener',
          'tessere.block.id': 'inbox',
          'code.file.path': 'index.tess',
          'code.line.number': 11,
          'tessere.watcher.id': 'orders',
          'tessere.file.event': 'created',
          'tessere.session.id': 's1',
          'tessere.outcome': 'completed',
        },
        failure: undefined,
      }),
      expect.objectContaining({
        name: 'Watcher(orders)',
        kind: 'internal',
        parentSpanId: telemetry.spans[0]?.spanId,
        attributes: {
          'tessere.component.type': 'FilesystemListener',
          'tessere.component.id': 'inbox',
          'tessere.block.type': 'Watcher',
          'tessere.block.id': 'orders',
          'code.file.path': 'index.tess',
          'code.line.number': 21,
        },
        failure: undefined,
      }),
    ]);
    expect(telemetry.spans[1]?.endTime).toBeDefined();
    expect(inside).toEqual([telemetry.spans[1]?.spanId]);
    expect(telemetry.values('tessere.listener.run.duration').map(({ attributes }) => attributes)).toEqual([
      { 'tessere.component.id': 'inbox', 'tessere.watcher.id': 'orders', 'tessere.outcome': 'completed' },
    ]);
  });

  it('puts the session values traced names on the span, and only those (LSN-011)', async () => {
    const telemetry = new RecordingTelemetry();
    const { context } = contextOf(resolverOf(() => Promise.resolve('done')).resolve);
    const session: IResolver = {
      resolve: (values) =>
        Promise.resolve({ kind: (values.file as FileValue).ext, file: (values.file as FileValue).path }),
    };
    const { listener, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*.json'])], {
      session,
      traced: ['kind'],
      telemetry: telemetry.handle('FilesystemListener', 'inbox'),
    });
    await listener.start(context);
    fileWatcher.change('created', 'inbox/order-1.json');
    await flush();

    const [span, watcher] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1', 'tessere.session.kind': '.json' });
    // The path is a value of the session, which only traced puts on the span.
    expect(span?.attributes).not.toHaveProperty(['tessere.session.file']);
    // The session's attributes are the event's, on the listener's span alone.
    expect(watcher?.attributes).not.toHaveProperty(['tessere.session.id']);
    expect(telemetry.measurements.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain(
      'tessere.session.kind',
    );
  });

  it("emits its events in the listener's span, and maps the call's parameters and runs it in the watcher's", async () => {
    const telemetry = new RecordingTelemetry();
    const current = () => telemetry.current()?.spanId;
    const mapped: (string | undefined)[] = [];
    const params: IResolver = {
      resolve: () => {
        mapped.push(current());
        return Promise.resolve({ path: 'inbox/order-1.json' });
      },
    };
    const inside: (string | undefined)[] = [];
    const { resolve } = resolverOf(() => {
      inside.push(current());
      return inside.length === 1 ? Promise.resolve('done') : Promise.reject(new Error('Down'));
    });
    const { context } = contextOf(resolve);
    const { listener, events, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*.json'], { params })], {
      session: { resolve: () => Promise.reject(new Error('No session')) },
      telemetry: telemetry.handle('FilesystemListener', 'inbox'),
    });
    events.current = current;
    await listener.start(context);
    fileWatcher.change('created', 'inbox/order-1.json');
    await flush();
    fileWatcher.change('created', 'inbox/order-2.json');
    await flush();

    const [first, second] = telemetry.named('FilesystemListener(inbox)');
    const watchers = telemetry.named('Watcher(orders)');
    expect(events.spans).toEqual([
      ['session.unmapped', first?.spanId],
      ['run.started', first?.spanId],
      ['run.completed', first?.spanId],
      ['session.unmapped', second?.spanId],
      ['run.started', second?.spanId],
      ['run.failed', second?.spanId],
    ]);
    expect(mapped).toEqual(watchers.map(({ spanId }) => spanId));
    expect(inside).toEqual(watchers.map(({ spanId }) => spanId));
  });

  it('records no telemetry while it is off', async () => {
    // Its handles still record what they are asked for, so any span or measurement shows.
    const telemetry = new RecordingTelemetry(false);
    const { calls, resolve } = resolverOf();
    const { context } = contextOf(resolve);
    const { listener, events, fileWatcher } = listenerOf([watcherOf('orders', ['inbox/*.json'])], {
      telemetry: telemetry.handle('FilesystemListener', 'inbox'),
    });
    await listener.start(context);
    fileWatcher.change('created', 'inbox/order-1.json');
    await flush();

    expect(calls).toEqual([['import-order', { path: 'inbox/order-1.json', name: 'order-1.json' }]]);
    expect(events.names()).toEqual(['run.started', 'run.completed']);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it("fails the listener's and the watcher's spans of a run whose workflow fails, or whose parameters can't be mapped", async () => {
    const telemetry = new RecordingTelemetry();
    const { resolve } = resolverOf(() => Promise.reject(new TypeError('not a function')));
    const { context } = contextOf(resolve);
    const unmapped: IResolver = { resolve: () => Promise.reject(new RangeError('No such field')) };
    const { listener, fileWatcher } = listenerOf(
      [watcherOf('orders', ['inbox/*.json']), watcherOf('sheets', ['inbox/*.csv'], { params: unmapped })],
      { telemetry: telemetry.handle('FilesystemListener', 'inbox') },
    );
    await listener.start(context);
    fileWatcher.change('created', 'inbox/order-1.json');
    await flush();
    fileWatcher.change('created', 'inbox/sheet-1.csv');
    await flush();
    // A listener and watchers built in code have no place in a script.
    expect(
      telemetry.spans.map(({ name, failure, attributes }) => [name, failure?.type, attributes['code.line.number']]),
    ).toEqual([
      ['FilesystemListener(inbox)', 'TypeError', undefined],
      ['Watcher(orders)', 'TypeError', undefined],
      ['FilesystemListener(inbox)', 'RangeError', undefined],
      ['Watcher(sheets)', 'RangeError', undefined],
    ]);
    expect(telemetry.spans[0]?.failure).toEqual({ type: 'TypeError', message: 'not a function' });
    expect(telemetry.spans[0]?.attributes['tessere.outcome']).toBe('failed');
    expect(telemetry.spans[1]?.attributes).not.toHaveProperty(['tessere.outcome']);
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  const change = { event: 'created', path: 'inbox/a.json', time: '2026-11-24T10:00:01.000Z' };

  function debugged(recording: RecordingDebugger, params: IResolver = fromFile) {
    const watcher = new Watcher(
      'orders',
      undefined,
      ['inbox/*.json'],
      undefined,
      undefined,
      undefined,
      undefined,
      new WorkflowCall('import-order', params, at(4)),
      undefined,
      at(3),
    );
    return listenerOf([watcher], { debug: recording.handle('FilesystemListener', 'inbox') }).listener;
  }

  it('runs each change in a frame at its watcher, with a point at the change and at its call', async () => {
    const recording = new RecordingDebugger();
    await debugged(recording).inject(contextOf(resolverOf().resolve).context, change);

    expect(recording.frames).toMatchObject([
      { name: 'Watcher(orders)', source: at(3), parent: undefined, threadName: 'created inbox/a.json' },
    ]);
    const file = {
      watcher: 'orders',
      event: 'created',
      path: 'inbox/a.json',
      name: 'a.json',
      dir: 'inbox',
      ext: '.json',
      time: '2026-11-24T10:00:01.000Z',
    };
    expect(recording.points.map(({ name, source, values }) => ({ name, source, values }))).toEqual([
      { name: 'event', source: at(3), values: { file } },
      {
        name: 'call',
        source: at(4),
        values: { file, session: { id: 's1' }, params: { path: 'inbox/a.json', name: 'a.json' } },
      },
    ]);
  });

  it('reports a failure at the call whose parameters can not be mapped, or are rejected', async () => {
    const recording = new RecordingDebugger();
    const unmapped = new Error('No such name');
    await debugged(recording, { resolve: () => Promise.reject(unmapped) }).inject(
      contextOf(resolverOf().resolve).context,
      change,
    );
    const rejected = new WorkflowParamsError('import-order', []);
    await debugged(recording).inject(contextOf(resolverOf(() => Promise.reject(rejected)).resolve).context, change);

    expect(recording.trace()).toEqual([
      'event Watcher(orders)',
      'failure Watcher(orders)',
      'event Watcher(orders)',
      'call Watcher(orders)',
      'failure Watcher(orders)',
    ]);
    const [mapping, rejection] = recording.named('failure');
    expect(mapping).toMatchObject({ source: at(4), error: unmapped });
    expect(rejection).toMatchObject({ source: at(4), error: rejected, values: { params: { name: 'a.json' } } });
  });

  it('reports nothing while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    await debugged(recording).inject(contextOf(resolverOf().resolve).context, change);
    expect(recording.points).toEqual([]);
  });
});

// A resolver of a traced map.
function tracing(read: (context: ExecutionValues) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

describe('detail in traces (OBS-013, OBS-014)', () => {
  const change = {
    event: 'created',
    path: 'inbox/order-7.json',
    size: 12,
    modified: '2026-11-24T10:00:00.000Z',
    time: '2026-11-24T10:00:01.000Z',
  };
  const told = {
    watcher: 'orders',
    event: 'created',
    path: 'inbox/order-7.json',
    name: 'order-7.json',
    dir: 'inbox',
    ext: '.json',
    size: 12,
    modified: '2026-11-24T10:00:00.000Z',
    time: '2026-11-24T10:00:01.000Z',
  };
  const failing = () => resolverOf(() => Promise.reject(new Error('the workflow failed')));

  it("captures the change it was told about, with its path, on the listener's span of a run that failed, under 'failed'", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    const { listener } = listenerOf([watcherOf('orders', ['inbox/*.json'])], {
      telemetry: telemetry.handle('FilesystemListener', 'inbox'),
    });
    expect((await listener.inject(contextOf(failing().resolve).context, change)).outcome).toBe('failed');

    const [span, watcher] = telemetry.spans;
    expect(span?.captured).toEqual([{ kind: 'requests', values: { 'tessere.file.change': told } }]);
    // Nothing is refused: a run that fails, fails.
    expect(span?.refused).toBe(false);
    expect(span?.failure).toBeDefined();
    // The watcher's span captures nothing of its own.
    expect(watcher?.captured).toEqual([]);
  });

  it("captures nothing of a run that completes under 'failed', and builds nothing for it, but does under 'always'", async () => {
    for (const when of ['failed', 'always'] as const) {
      const telemetry = new RecordingTelemetry(true, { capture: 'all', when });
      const { listener } = listenerOf([watcherOf('orders', ['inbox/*.json'])], {
        telemetry: telemetry.handle('FilesystemListener', 'inbox'),
      });
      await listener.inject(contextOf(resolverOf().resolve).context, change);

      expect(telemetry.captureCalls).toBe(1);
      if (when === 'failed') {
        expect(telemetry.capturesBuilt).toBe(0);
        expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['tessere.file.change']);
      } else {
        expect(telemetry.spans[0]?.captured).toEqual([{ kind: 'requests', values: { 'tessere.file.change': told } }]);
      }
    }
  });

  it('has no span, so captures nothing, for a change that no watcher takes, under either', async () => {
    for (const when of ['failed', 'always'] as const) {
      const telemetry = new RecordingTelemetry(true, { capture: ['requests'], when });
      const { listener } = listenerOf([watcherOf('sheets', ['inbox/*.csv'])], {
        telemetry: telemetry.handle('FilesystemListener', 'inbox'),
      });
      expect(await listener.inject(contextOf(resolverOf().resolve).context, change)).toEqual({});
      expect(telemetry.spans).toEqual([]);
      expect(telemetry.captureCalls).toBe(0);
    }
  });

  it("keeps nothing, and makes no function, while it doesn't capture requests, or telemetry is off", async () => {
    for (const telemetry of [
      new RecordingTelemetry(true, { capture: ['params', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      const { listener } = listenerOf([watcherOf('orders', ['inbox/*.json'])], {
        telemetry: telemetry.handle('FilesystemListener', 'inbox'),
      });
      await listener.inject(contextOf(failing().resolve).context, change);
      expect(telemetry.captureCalls).toBe(0);
    }
  });

  it("puts the values of the listener's map on its span, from the change and the session, and of a watcher's on the watcher's span", async () => {
    const telemetry = new RecordingTelemetry();
    const { listener, events } = listenerOf(
      [
        watcherOf('orders', ['inbox/*.json'], {
          traced: {
            order: tracing(({ workflow }) => (workflow as { orderId: number }).orderId),
            keys: tracing((context) => Object.keys(context).sort().join(',')),
          },
        }),
      ],
      {
        session: { resolve: () => Promise.resolve({ batch: 'b-1' }) },
        traced: {
          kind: tracing(({ file }) => (file as FileValue).ext),
          batch: tracing(({ session }) => (session as { batch: string }).batch),
          keys: tracing((context) => Object.keys(context).sort().join(',')),
        },
        telemetry: telemetry.handle('FilesystemListener', 'inbox'),
      },
    );
    await listener.inject(contextOf(resolverOf(() => Promise.resolve({ orderId: 7 })).resolve).context, change);

    const [span, watcher] = telemetry.spans;
    expect(span?.attributes).toMatchObject({
      'tessere.traced.kind': '.json',
      'tessere.traced.batch': 'b-1',
      'tessere.traced.keys': 'config,file,session',
    });
    // No list, so no session values but its id.
    expect(span?.attributes).not.toHaveProperty(['tessere.session.batch']);
    expect(watcher?.attributes).toMatchObject({
      'tessere.traced.order': 7,
      'tessere.traced.keys': 'config,file,session,vars,workflow',
    });
    expect(events.names()).not.toContain('traced.failed');
  });

  it('keeps putting the session values that a list names on the span, as tessere.session.<name> (LSN-011)', async () => {
    const telemetry = new RecordingTelemetry();
    const { listener } = listenerOf([watcherOf('orders', ['inbox/*.json'])], {
      session: { resolve: () => Promise.resolve({ batch: 'b-1' }) },
      traced: ['batch'],
      telemetry: telemetry.handle('FilesystemListener', 'inbox'),
    });
    await listener.inject(contextOf(resolverOf().resolve).context, change);

    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'tessere.session.batch': 'b-1' });
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).some((name) => name.startsWith('tessere.traced.'))).toBe(
      false,
    );
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name', async () => {
    const telemetry = new RecordingTelemetry();
    const broken = tracing(() => {
      throw new Error('no such value');
    });
    const { listener, events } = listenerOf([watcherOf('orders', ['inbox/*.json'], { traced: { order: broken } })], {
      traced: { kind: broken },
      telemetry: telemetry.handle('FilesystemListener', 'inbox'),
    });
    for (let count = 0; count < 2; count += 1) {
      expect((await listener.inject(contextOf(resolverOf().resolve).context, change)).outcome).toBe('completed');
    }

    // Its data is built only if the event is written.
    expect(events.data('traced.failed').map((data) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Watcher(orders)', name: 'order', error: { message: 'no such value' } },
      { block: 'FilesystemListener(inbox)', name: 'kind', error: { message: 'no such value' } },
    ]);
    expect(telemetry.values('tessere.traced.failures')).toHaveLength(4);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  it('evaluates no map while telemetry is off (OBS-006)', async () => {
    const telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const counting = tracing(() => {
      evaluated += 1;
      return 1;
    });
    const { listener } = listenerOf([watcherOf('orders', ['inbox/*.json'], { traced: { order: counting } })], {
      traced: { kind: counting },
      telemetry: telemetry.handle('FilesystemListener', 'inbox'),
    });
    await listener.inject(contextOf(resolverOf().resolve).context, change);
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});
