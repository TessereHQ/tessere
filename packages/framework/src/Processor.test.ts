import { describe, expect, it } from '@jest/globals';
import type {
  Config,
  ILogger,
  IListener,
  IProject,
  IWorkflow,
  WorkflowResolver,
} from '@tessere/core';
import { Processor } from './Processor';

const quiet: ILogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

class FakeListener implements IListener {
  resolver: WorkflowResolver | undefined;
  config: Config | undefined;
  stopped = false;

  constructor(
    private readonly id: string,
    private readonly fails = false,
  ) {}

  getId = () => this.id;
  getDescription = () => undefined;
  getType = () => 'Fake';
  getConfig = () => ({});

  start(resolver: WorkflowResolver, config: Config): Promise<void> {
    if (this.fails) return Promise.reject(new Error('port in use'));
    this.resolver = resolver;
    this.config = config;
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.stopped = true;
    return Promise.resolve();
  }
}

function project(
  listeners: IListener[],
  workflows: IWorkflow[] = [],
): IProject {
  return {
    getTitle: () => 'P',
    getConfig: () => ({ key: 'value' }),
    getListeners: () => listeners,
    getConnectors: () => [],
    getWorkflows: () => workflows,
    getWorkflow: (id) => {
      const found = workflows.find((workflow) => workflow.getId() === id);
      if (found === undefined) throw new Error(`No workflow '${id}'`);
      return found;
    },
  };
}

describe('Processor', () => {
  it('starts each listener with a resolver over the workflows and the config', async () => {
    const listener = new FakeListener('l');
    const seen: unknown[] = [];
    const workflow: IWorkflow = {
      getId: () => 'w',
      getDescription: () => undefined,
      run: (params, config) => {
        seen.push({ params, config });
        return Promise.resolve('done');
      },
    };
    await new Processor(project([listener], [workflow]), quiet).start();
    expect(listener.config).toEqual({ key: 'value' });
    expect(await listener.resolver?.('w', { a: 1 })).toBe('done');
    expect(seen).toEqual([{ params: { a: 1 }, config: { key: 'value' } }]);
  });

  it('stops the listeners it started when another cannot start', async () => {
    const first = new FakeListener('first');
    const broken = new FakeListener('broken', true);
    await expect(
      new Processor(project([first, broken]), quiet).start(),
    ).rejects.toThrow('port in use');
    expect(first.stopped).toBe(true);
    expect(broken.stopped).toBe(false);
  });

  it('stops every listener', async () => {
    const listeners = [new FakeListener('a'), new FakeListener('b')];
    const processor = new Processor(project(listeners), quiet);
    await processor.start();
    await processor.stop();
    expect(listeners.map((listener) => listener.stopped)).toEqual([true, true]);
  });
});
