import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@jest/globals';
import type {
  Config,
  IConnector,
  IListener,
  ILogSink,
  IProject,
  IWorkflow,
  ListenerContext,
  LogEntry,
  LogRecord,
} from '@tessere/core';
import { NOOP_TELEMETRY, RecordingTelemetry } from '@tessere/core';
import { Service } from './Service';

// The manifests of the test's own component packages: a listener with
// events, a nested type with events of its own, a step whose events take
// their level and message from its attributes, another whose message is a
// run-time value, which it gives when it emits the event, and a type without
// events.
const LISTENER = `
types:
  FakeListener:
    kind: listener
    export: FakeListener
    schema: { type: object }
    events:
      thing.happened: { level: info, message: Something happened }
      thing.traced: { level: debug, message: Something small happened }
    types:
      Part:
        kind: part
        export: FakePart
        schema: { type: object }
        events:
          part.done: { level: warn, message: A part is done }
  Note:
    kind: step
    export: Note
    schema: { type: object }
    events:
      note.logged: { level: { attribute: level }, message: { attribute: message } }
  Memo:
    kind: step
    export: Memo
    schema:
      type: object
      properties:
        level: { enum: [info, error] }
        message: { type: string, x-tessere: { expression: runtime } }
    events:
      memo.logged: { level: { attribute: level }, message: { attribute: message } }
  Quiet:
    kind: step
    export: Quiet
    schema: { type: object }
`;

// A second package that provides a type the first one provides too.
const RIVAL = `
types:
  FakeListener:
    kind: listener
    export: FakeListener
    schema: { type: object }
`;

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A folder with the packages installed, as node_modules holds them, and the
// file they are found from.
async function project(packages: Record<string, string | undefined>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-framework-'));
  dirs.push(dir);
  for (const [name, manifest] of Object.entries(packages)) {
    const folder = join(dir, 'node_modules', name);
    await mkdir(folder, { recursive: true });
    const metadata = {
      name,
      version: '1.0.0',
      main: 'index.js',
      ...(manifest === undefined ? {} : { tessere: { manifest: 'manifest.yaml' } }),
    };
    await writeFile(join(folder, 'package.json'), JSON.stringify(metadata));
    await writeFile(join(folder, 'index.js'), '');
    if (manifest !== undefined) {
      await writeFile(join(folder, 'manifest.yaml'), manifest);
    }
  }
  return join(dir, 'main.js');
}

// Keeps what the logger delivers, and counts the flushes.
class Sink implements ILogSink {
  readonly records: LogRecord[] = [];
  flushes = 0;

  write(entries: readonly LogEntry[]): Promise<void> {
    this.records.push(...entries.map(({ record }) => record));
    return Promise.resolve();
  }

  flush(): Promise<void> {
    this.flushes += 1;
    return Promise.resolve();
  }
}

async function serviceOf(env: Record<string, string> = {}) {
  const from = await project({ 'fake-listener': LISTENER });
  const sink = new Sink();
  const service = await Service.create({ components: ['fake-listener'], from, env, sinks: [sink] });
  return { service, sink };
}

// A listener that records what it is started with, and the execution values
// of an event it handles while started.
class Listener implements IListener {
  started: ListenerContext | undefined;
  stopped = 0;
  handled: unknown;

  constructor(
    private readonly failure?: Error,
    private readonly read?: () => unknown,
  ) {}

  getId(): string {
    return 'fake';
  }

  getDescription(): string | undefined {
    return undefined;
  }

  getType(): string {
    return 'FakeListener';
  }

  getConfig(): Config {
    return {};
  }

  async start(context: ListenerContext): Promise<void> {
    if (this.failure !== undefined) {
      throw this.failure;
    }
    this.started = context;
    await context.execute({}, () => {
      this.handled = this.read?.();
      return Promise.resolve();
    });
  }

  stop(): Promise<void> {
    this.stopped += 1;
    return Promise.resolve();
  }
}

function projectOf(listeners: IListener[], config: Config = {}): IProject {
  return {
    getTitle: () => 'Fake',
    getConfig: () => config,
    getListeners: () => listeners,
    getConnectors: (): IConnector[] => [],
    getWorkflows: (): IWorkflow[] => [],
    getWorkflow: (id) => {
      throw new Error(`no workflow '${id}'`);
    },
  };
}

// The records written so far, once the logger has delivered them.
async function delivered(service: Service, sink: Sink): Promise<LogRecord[]> {
  await service.logger.flush();
  return sink.records;
}

describe('Service.create', () => {
  it('reads the manifests of its components, from the file it is given', async () => {
    const { service } = await serviceOf();
    expect(() => service.events('FakeListener', 'api')).not.toThrow();
  });

  it('fails for a package that cannot be found, or has no manifest', async () => {
    const from = await project({ plain: undefined });
    await expect(Service.create({ components: ['missing'], from })).rejects.toThrow(/missing/);
    await expect(Service.create({ components: ['plain'], from })).rejects.toThrow(
      "The package 'plain' has no component manifest",
    );
  });

  it('fails when two packages provide the same type', async () => {
    const from = await project({ 'fake-listener': LISTENER, rival: RIVAL });
    await expect(Service.create({ components: ['fake-listener', 'rival'], from })).rejects.toThrow(
      "The packages 'fake-listener' and 'rival' both provide the type 'FakeListener' (CORE-022)",
    );
  });

  it('writes to the console by default, in the format LOG_FORMAT names', async () => {
    const from = await project({ 'fake-listener': LISTENER });
    await expect(Service.create({ components: [], from, env: { LOG_FORMAT: 'xml' } })).rejects.toThrow(
      "'xml' is not a format of the console sink",
    );
    const service = await Service.create({ components: [], from, env: { LOG_FORMAT: 'json', LOG_LEVEL: 'fatal' } });
    expect(service.logger).toBeDefined();
  });

  it('reads the level of the log from LOG_LEVEL', async () => {
    const { service, sink } = await serviceOf({ LOG_LEVEL: 'warn' });
    const events = service.events('FakeListener', 'api');
    events.emit('thing.happened');
    service.logger.warn('Careful');
    expect((await delivered(service, sink)).map(({ message }) => message)).toEqual(['Careful']);
  });
});

describe('Service.events', () => {
  it('gives an emitter whose events have the level and message the manifest declares', async () => {
    const { service, sink } = await serviceOf();
    service.events('FakeListener', 'api').emit('thing.happened', { count: 1 });
    expect(await delivered(service, sink)).toEqual([
      expect.objectContaining({
        level: 'INFO',
        stream: 'app',
        message: 'Something happened',
        component: 'api',
        event: { name: 'thing.happened', type: 'FakeListener', data: { count: 1 } },
      }),
    ]);
  });

  it('leaves out an event below the level of the log', async () => {
    const { service, sink } = await serviceOf();
    service.events('FakeListener', 'api').emit('thing.traced');
    expect(await delivered(service, sink)).toEqual([]);
  });

  it('refuses an event the type does not declare', async () => {
    const { service } = await serviceOf();
    expect(() => {
      service.events('FakeListener', 'api').emit('thing.unknown');
    }).toThrow("The type 'FakeListener' does not declare the event 'thing.unknown'");
  });

  it('finds a nested type by its qualified name', async () => {
    const { service, sink } = await serviceOf();
    service.events('FakeListener/Part').emit('part.done');
    expect(await delivered(service, sink)).toEqual([
      expect.objectContaining({ level: 'WARN', message: 'A part is done' }),
    ]);
  });

  it('takes the level and message of an event from the attributes that name them', async () => {
    const { service, sink } = await serviceOf();
    service.events('Note', 'note', { level: 'error', message: 'Out of tea' }).emit('note.logged');
    expect(await delivered(service, sink)).toEqual([
      expect.objectContaining({ level: 'ERROR', message: 'Out of tea', component: 'note' }),
    ]);
    expect(() => service.events('Note', 'note')).toThrow('which is not given');
  });

  it('takes the message of an event when it is emitted, for an attribute that is a run-time value', async () => {
    const { service, sink } = await serviceOf();
    service.events('Memo', 'memo', { level: 'error' }).emit('memo.logged', undefined, 'Out of tea at noon');
    expect(await delivered(service, sink)).toEqual([
      expect.objectContaining({ level: 'ERROR', message: 'Out of tea at noon', component: 'memo' }),
    ]);
  });

  it('ties the events to the execution they are emitted in', async () => {
    const { service, sink } = await serviceOf();
    const events = service.events('FakeListener', 'api');
    await service.context.execute({}, () => {
      events.emit('thing.happened');
      return Promise.resolve();
    });
    const [record] = await delivered(service, sink);
    expect(record?.session?.id).toEqual(expect.any(String));
  });

  it('fails for a type none of its packages provides, or one without events', async () => {
    const { service } = await serviceOf();
    expect(() => service.events('HttpListener', 'api')).toThrow(
      "None of the service's components provides the type 'HttpListener': add its package to components",
    );
    expect(() => service.events('FakeListener/Missing')).toThrow("the type 'FakeListener/Missing'");
    expect(() => service.events('Quiet', 'quiet')).toThrow(
      "The type 'Quiet' declares no events, so its components take no emitter",
    );
  });
});

describe('Service.start and stop', () => {
  it('starts the listeners with the config, in executions of its context', async () => {
    const { service } = await serviceOf();
    const listener = new Listener(undefined, () => ({
      config: service.context.values().config,
      session: service.context.session(),
    }));
    await service.start(projectOf([listener], { greeting: 'Hello' }));
    expect(listener.started?.config).toEqual({ greeting: 'Hello' });
    expect(listener.handled).toEqual({ config: { greeting: 'Hello' }, session: { id: expect.any(String) } });
    await service.stop();
    expect(listener.stopped).toBe(1);
  });

  it('writes that the service started and stopped, and delivers the log on stop', async () => {
    const { service, sink } = await serviceOf();
    await service.start(projectOf([new Listener()]));
    await service.stop();
    expect(sink.records.map(({ message }) => message)).toEqual([
      'The service started',
      'The service stopped all listeners',
    ]);
    expect(sink.flushes).toBeGreaterThan(0);
  });

  it('runs one project at a time', async () => {
    const { service } = await serviceOf();
    await service.start(projectOf([new Listener()]));
    await expect(service.start(projectOf([]))).rejects.toThrow("The service already runs the project 'Fake'");
    await service.stop();
    await service.start(projectOf([]));
    await service.stop();
  });

  it('delivers the log when a listener cannot start, and gives its error', async () => {
    const { service, sink } = await serviceOf();
    const started = new Listener();
    await expect(service.start(projectOf([started, new Listener(new Error('port in use'))]))).rejects.toThrow(
      'port in use',
    );
    expect(started.stopped).toBe(1);
    expect(sink.flushes).toBeGreaterThan(0);
    // It runs no project, so it can start one again.
    await service.start(projectOf([]));
    await service.stop();
  });

  it('only delivers the log when it runs no project', async () => {
    const { service, sink } = await serviceOf();
    await service.stop();
    expect(sink.flushes).toBe(1);
  });
});

describe('Service.run', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)(
    'stops the project on %s, and stops listening for signals',
    async (signal) => {
      const { service } = await serviceOf();
      const listener = new Listener();
      const before = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
      const running = service.run(projectOf([listener]));
      // Once it waits for a signal, send one as the process would receive it.
      while (process.listenerCount(signal) === before[signal]) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(listener.started).toBeDefined();
      expect(listener.stopped).toBe(0);
      process.emit(signal, signal);
      await running;
      expect(listener.stopped).toBe(1);
      expect({ SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') }).toEqual(before);
    },
  );

  it('gives the error of a project that cannot start, without waiting for a signal', async () => {
    const { service } = await serviceOf();
    await expect(service.run(projectOf([new Listener(new Error('port in use'))]))).rejects.toThrow('port in use');
  });
});

describe('telemetry (FW-016, FW-017)', () => {
  async function traced() {
    const from = await project({ 'fake-listener': LISTENER });
    const sink = new Sink();
    const telemetry = new RecordingTelemetry();
    const service = await Service.create({ components: ['fake-listener'], from, sinks: [sink], telemetry });
    return { service, sink, telemetry };
  }

  it('gives a component the handle that names its type, its id and its package', async () => {
    const { service, telemetry } = await traced();
    await service.telemetryOf('FakeListener', 'api').span('work', {}, () => undefined);
    await service.telemetryOf('FakeListener/Part').span('part', {}, () => undefined);
    expect(telemetry.spans.map(({ component }) => component)).toEqual([
      { type: 'FakeListener', id: 'api', package: { name: 'fake-listener', version: '1.0.0' } },
      { type: 'FakeListener/Part', id: undefined, package: { name: 'fake-listener', version: '1.0.0' } },
    ]);
    expect(() => service.telemetryOf('Missing')).toThrow(
      "None of the service's components provides the type 'Missing'",
    );
  });

  it('gives handles that record nothing without telemetry', async () => {
    const { service } = await serviceOf();
    expect(service.telemetry).toBeUndefined();
    expect(service.telemetryOf('FakeListener', 'api')).toBe(NOOP_TELEMETRY);
  });

  it('starts the telemetry with the project, and flushes it after the log when the project stops', async () => {
    const { service, sink, telemetry } = await traced();
    await service.start(projectOf([new Listener()]));
    expect(telemetry.services).toEqual([{ name: 'Fake' }]);
    await service.stop();
    expect(telemetry.flushes).toBe(1);
    expect(sink.flushes).toBeGreaterThan(0);
  });

  it('ties the log of the service to the trace of the code that writes it', async () => {
    const { service, sink, telemetry } = await traced();
    await telemetry.handle('Test').span('work', {}, () => {
      service.logger.info('traced');
    });
    await service.stop();
    const [span] = telemetry.spans;
    expect(sink.records[0]?.trace).toEqual({ id: span?.traceId, spanId: span?.spanId, sampled: true });
  });

  it('flushes the telemetry when a listener cannot start', async () => {
    const { service, telemetry } = await traced();
    await expect(service.start(projectOf([new Listener(new Error('port in use'))]))).rejects.toThrow('port in use');
    expect(telemetry.flushes).toBe(1);
  });
});
