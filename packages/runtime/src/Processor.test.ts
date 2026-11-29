import { describe, expect, it } from '@jest/globals';
import type { IConnector, ILogger, IListener, IProject, IWorkflow, ListenerContext } from '@tessere/core';
import { listenerContext, Processor } from './Processor';
import { ExecutionContextStore } from './ExecutionContextStore';

const quiet: ILogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

class FakeListener implements IListener {
  context: ListenerContext | undefined;
  stopped = false;

  constructor(
    private readonly id: string,
    private readonly fails = false,
    private readonly failsToStop = false,
  ) {}

  getId = () => this.id;
  getDescription = () => undefined;
  getType = () => 'Fake';
  getConfig = () => ({});

  start(context: ListenerContext): Promise<void> {
    if (this.fails) {
      return Promise.reject(new Error('port in use'));
    }
    this.context = context;
    return Promise.resolve();
  }

  stop(): Promise<void> {
    if (this.failsToStop) {
      return Promise.reject(new Error('stuck'));
    }
    this.stopped = true;
    return Promise.resolve();
  }
}

function project(listeners: IListener[], workflows: IWorkflow[] = [], connectors: IConnector[] = []): IProject {
  return {
    getTitle: () => 'P',
    getConfig: () => ({ key: 'value' }),
    getListeners: () => listeners,
    getConnectors: () => connectors,
    getWorkflows: () => workflows,
    getWorkflow: (id) => {
      const found = workflows.find((workflow) => workflow.getId() === id);
      if (found === undefined) {
        throw new Error(`No workflow '${id}'`);
      }
      return found;
    },
  };
}

// A workflow that records what it runs with, and the session it runs in.
function recording(context: ExecutionContextStore): { workflow: IWorkflow; seen: unknown[] } {
  const seen: unknown[] = [];
  const workflow: IWorkflow = {
    getId: () => 'w',
    getDescription: () => undefined,
    getSignature: () => ({ id: 'w' }),
    run: (params, config) => {
      seen.push({ params, config, session: context.session() });
      return Promise.resolve('done');
    },
  };
  return { workflow, seen };
}

// A logger that keeps what it is given, by level.
function recordingLogger(): { logger: ILogger; logged: [string, string, unknown][] } {
  const logged: [string, string, unknown][] = [];
  const at =
    (level: string) =>
    (message: string, event?: unknown): void => {
      logged.push([level, message, event]);
    };
  return {
    logger: {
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

describe('Processor', () => {
  it('starts each listener with a resolver over the workflows and the config', async () => {
    const listener = new FakeListener('l');
    const context = new ExecutionContextStore();
    const { workflow, seen } = recording(context);
    await new Processor(project([listener], [workflow]), quiet, context).start();
    expect(listener.context?.config).toEqual({ key: 'value' });
    expect(await listener.context?.workflowResolver('w', { a: 1 })).toBe('done');
    expect(seen).toMatchObject([{ params: { a: 1 }, config: { key: 'value' } }]);
  });

  it('gives the config to the code that runs outside an execution', async () => {
    const context = new ExecutionContextStore();
    await new Processor(project([new FakeListener('l')]), quiet, context).start();
    expect(context.values()).toEqual({ config: { key: 'value' } });
  });

  it('gives each listener a starter of executions in the store, which workflows run in', async () => {
    const listener = new FakeListener('l');
    const context = new ExecutionContextStore();
    const { workflow, seen } = recording(context);
    await new Processor(project([listener], [workflow]), quiet, context).start();
    const { execute, workflowResolver } = listener.context ?? ({} as ListenerContext);
    const session = { resolve: () => Promise.resolve({ tenant: 'acme' }) };
    const values = await execute({ values: { request: { path: '/' } }, session }, async () => {
      await workflowResolver('w', {});
      return context.values();
    });
    expect(values).toMatchObject({
      config: { key: 'value' },
      request: { path: '/' },
      session: { id: expect.any(String), tenant: 'acme' },
    });
    expect(seen).toMatchObject([{ session: values.session }]);
  });

  it('runs a workflow that a listener runs outside an execution in an execution of its own', async () => {
    const listener = new FakeListener('l');
    const context = new ExecutionContextStore();
    const { workflow, seen } = recording(context);
    await new Processor(project([listener], [workflow]), quiet, context).start();
    await listener.context?.workflowResolver('w', {});
    await listener.context?.workflowResolver('w', {});
    const [first, second] = seen as { session?: { id: string } }[];
    expect(first?.session).toEqual({ id: expect.any(String) });
    expect(second?.session?.id).not.toBe(first?.session?.id);
  });

  it('starts only the listeners it is asked to, and names them', async () => {
    const [kept, left] = [new FakeListener('kept'), new FakeListener('left')];
    const { logger, logged } = recordingLogger();
    const processor = new Processor(project([kept, left]), logger, new ExecutionContextStore());
    await processor.start((listener) => listener === kept);
    expect(kept.context).toBeDefined();
    expect(left.context).toBeUndefined();
    expect(logged.at(-1)).toEqual(['info', 'The service started', { project: 'P', listeners: ['kept'] }]);
    await processor.stop();
    expect([kept.stopped, left.stopped]).toEqual([true, false]);
  });

  it('stops the listeners it started when another cannot start', async () => {
    const first = new FakeListener('first');
    const broken = new FakeListener('broken', true);
    await expect(new Processor(project([first, broken]), quiet, new ExecutionContextStore()).start()).rejects.toThrow(
      'port in use',
    );
    expect(first.stopped).toBe(true);
    expect(broken.stopped).toBe(false);
  });

  it('stops every listener', async () => {
    const listeners = [new FakeListener('a'), new FakeListener('b')];
    const { logger, logged } = recordingLogger();
    const processor = new Processor(project(listeners), logger, new ExecutionContextStore());
    await processor.start();
    await processor.stop();
    expect(listeners.map((listener) => listener.stopped)).toEqual([true, true]);
    expect(logged.at(-1)).toEqual(['info', 'The service stopped all listeners', { project: 'P' }]);
  });

  it('keeps and names the listeners that fail to stop, and only those', async () => {
    const listeners = [new FakeListener('a'), new FakeListener('b', false, true), new FakeListener('c')];
    const { logger, logged } = recordingLogger();
    const processor = new Processor(project(listeners), logger, new ExecutionContextStore());
    await processor.start();
    await processor.stop();
    expect(listeners.map((listener) => listener.stopped)).toEqual([true, false, true]);
    expect(logged.slice(-2)).toEqual([
      ['error', 'A listener failed to stop', { listener: 'b', error: 'Error: stuck' }],
      ['warn', 'The service could not stop all listeners', { project: 'P', listeners: ['b'] }],
    ]);
  });

  it('closes the connectors that hold resources once the listeners have stopped', async () => {
    const order: string[] = [];
    const listener = new FakeListener('l');
    const stop = listener.stop.bind(listener);
    listener.stop = async () => {
      await stop();
      order.push('listener stopped');
    };
    const holding = connector('holding', () => {
      order.push('holding closed');
      return Promise.resolve();
    });
    const plain = connector('plain');
    const processor = new Processor(project([listener], [], [holding, plain]), quiet, new ExecutionContextStore());
    await processor.start();
    await processor.stop();
    expect(order).toEqual(['listener stopped', 'holding closed']);
  });

  it('names a connector that fails to close, and closes the others', async () => {
    let closed = false;
    const broken = connector('broken', () => Promise.reject(new Error('session gone')));
    const fine = connector('fine', () => {
      closed = true;
      return Promise.resolve();
    });
    const { logger, logged } = recordingLogger();
    const processor = new Processor(project([], [], [broken, fine]), logger, new ExecutionContextStore());
    await processor.start();
    await processor.stop();
    expect(closed).toBe(true);
    expect(logged.at(-1)).toEqual([
      'error',
      'A connector failed to close',
      { connector: 'broken', error: 'Error: session gone' },
    ]);
  });
});

// A connector, with a close of its own when it is given one.
function connector(id: string, close?: () => Promise<void>): IConnector {
  return {
    getId: () => id,
    getDescription: () => id,
    getType: () => 'Fake',
    getConfig: () => ({}),
    do: () => Promise.resolve(undefined),
    ...(close !== undefined ? { close } : {}),
  };
}

describe('listenerContext', () => {
  it('runs the workflows a source gives, built when they are first called, in an execution', async () => {
    const context = new ExecutionContextStore();
    const { workflow, seen } = recording(context);
    const asked: string[] = [];
    const source = {
      getConfig: () => ({ limit: 1 }),
      getWorkflow: (id: string) => {
        asked.push(id);
        return Promise.resolve(workflow);
      },
    };
    const started = listenerContext(source, context);
    expect(started.config).toEqual({ limit: 1 });
    // The config is what code outside an execution reads.
    expect(context.values().config).toEqual({ limit: 1 });
    expect(asked).toEqual([]);
    expect(await started.workflowResolver('w', { a: 1 })).toBe('done');
    expect(asked).toEqual(['w']);
    expect(seen).toEqual([{ params: { a: 1 }, config: { limit: 1 }, session: { id: expect.any(String) } }]);
    expect(await started.execute({}, () => Promise.resolve(context.session() !== undefined))).toBe(true);
  });

  it('fails a call of a workflow the source does not have', async () => {
    const started = listenerContext(project([]), new ExecutionContextStore());
    await expect(started.workflowResolver('missing', {})).rejects.toThrow("No workflow 'missing'");
  });
});
