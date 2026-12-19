import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it, jest } from '@jest/globals';
import type {
  ComponentEvent,
  ExpressionEngines,
  IDebugger,
  IEventEmitter,
  IExpressionEngine,
  ITelemetry,
} from '@tessere/core';
import { LogLevel, NOOP_DEBUGGER, NOOP_TELEMETRY, RecordingDebugger, RecordingTelemetry } from '@tessere/core';
import type { ManifestType } from '@tessere/manifest';
import type { ComponentPackage } from './ServiceLocator';
import { loadWiring, ServiceLocator } from './ServiceLocator';
import { ExecutionContextStore } from './ExecutionContextStore';

const engine: IExpressionEngine = {
  scan: 'code',
  check: () => ({
    errors: [],
    warnings: [],
    reads: [],
    readsComplete: true,
    deterministic: true,
  }),
  compile: () => ({ resolve: () => Promise.resolve(null) }),
};
const engines: ExpressionEngines = { default: 'js', engines: { js: engine } };

class Thing {
  readonly calls: unknown[][] = [];
  readonly args: unknown[];
  constructor(...args: unknown[]) {
    this.args = args;
  }
  setItems(...args: unknown[]): void {
    this.calls.push(args);
  }
}

const types: Record<string, ManifestType> = {
  Server: {
    kind: 'listener',
    export: 'Thing',
    id: 'required',
    schema: {
      type: 'object',
      properties: {
        description: { type: 'string' },
        Config: {
          type: 'object',
          properties: {
            port: { type: 'integer', minimum: 1, maximum: 65535 },
            secure: { type: 'boolean' },
            name: { type: 'string' },
            mode: { enum: ['fast', 'safe'] },
          },
          required: ['port'],
          additionalProperties: false,
        },
        mapping: { 'x-tessere': { expression: 'runtime' } },
        Items: {
          type: 'array',
          items: { 'x-tessere': { component: { kind: 'item' } } },
        },
      },
      required: ['Config'],
      additionalProperties: false,
    },
    construct: {
      args: ['$id', 'description', 'Config', 'mapping', '@Service'],
      calls: [{ method: 'setItems', args: ['Items'] }],
    },
    types: {
      Item: {
        kind: 'item',
        export: 'Thing',
        id: 'none',
        schema: { type: 'object', properties: { n: { type: 'number' } } },
        construct: { args: ['n'] },
      },
    },
  },
  Settings: {
    kind: 'config',
    export: 'Thing',
    id: 'none',
    schema: {
      type: 'object',
      properties: {
        Child: { 'x-tessere': { component: { kind: 'item' } } },
      },
      additionalProperties: {},
    },
    construct: { args: ['$attributes'] },
  },
  Reader: {
    kind: 'step',
    export: 'Thing',
    id: 'none',
    schema: { type: 'object' },
    construct: { args: ['$context'] },
  },
  Call: {
    kind: 'call',
    export: 'Thing',
    id: { reference: 'workflow' },
    schema: { type: 'object' },
    construct: { args: ['$id'] },
  },
  // Its constructor and its method take objects of names (CORE-020).
  Grouped: {
    kind: 'listener',
    export: 'Thing',
    id: 'required',
    schema: {
      type: 'object',
      properties: {
        description: { type: 'string' },
        Config: { type: 'object' },
        Items: { type: 'array', items: { 'x-tessere': { component: { kind: 'item' } } } },
      },
    },
    construct: {
      args: ['$id', { description: null, config: 'Config', service: '@Service', context: '$context' }],
      calls: [{ method: 'setItems', args: [{ items: 'Items' }] }],
    },
  },
};

function locator(
  components: ComponentPackage[] = [{ name: 'test', manifest: { types }, module: { Thing } }],
): ServiceLocator {
  return new ServiceLocator({
    root: 'Server',
    components,
    services: { Service: 'the service' },
    engines,
  });
}

const config = { port: 8080 };

// A type that emits events: one with a fixed level and message, one whose
// level and message are the block's, and one whose level is the block's and
// whose message is a run-time value, which the component gives when it emits
// the event.
const emitting: ManifestType = {
  kind: 'step',
  export: 'Thing',
  id: 'required',
  schema: {
    type: 'object',
    properties: {
      level: { enum: ['debug', 'info', 'warn'] },
      message: { type: 'string' },
      note: { type: 'string', 'x-tessere': { expression: 'runtime' } },
    },
  },
  events: {
    'thing.happened': { level: 'warn', message: 'The thing happened' },
    'outcome.logged': { level: { attribute: 'level' }, message: { attribute: 'message' } },
    'note.taken': { level: { attribute: 'level' }, message: { attribute: 'note' } },
  },
  construct: { args: ['$id', '$events'] },
};

function subscribed(type: ManifestType = emitting): { locator: ServiceLocator; received: ComponentEvent[] } {
  const received: ComponentEvent[] = [];
  const locator = new ServiceLocator({
    root: 'Emitting',
    components: [{ name: 'test', manifest: { types: { Emitting: type } }, module: { Thing } }],
    engines,
    subscribers: [{ receive: (event) => received.push(event) }],
  });
  return { locator, received };
}

describe('ServiceLocator.instantiate', () => {
  it('passes construct.args, then calls methods, with shared services', async () => {
    const resolver = { resolve: () => Promise.resolve(1) };
    const items = [new Thing(), new Thing()];
    const server = (await locator().instantiate('Server', {
      id: 'api',
      properties: { Config: config, mapping: resolver, Items: items },
    })) as Thing;
    expect(server.args).toEqual(['api', undefined, config, resolver, 'the service']);
    expect(server.calls).toEqual([[items]]);
  });

  it('gives an object of names an object of their values, without those that are undefined', async () => {
    const own = locator();
    const items = [new Thing()];
    const grouped = (await own.instantiate('Grouped', {
      id: 'api',
      properties: { Config: config, Items: items },
    })) as Thing;
    expect(grouped.args).toEqual(['api', { config, service: 'the service', context: own.context }]);
    expect(Object.keys(grouped.args[1] as object)).not.toContain('description');
    expect(grouped.calls).toEqual([[{ items }]]);

    const described = (await own.instantiate('Grouped', {
      id: 'api',
      properties: { description: 'About', Config: config },
    })) as Thing;
    expect(described.args[1]).toEqual({ description: 'About', config, service: 'the service', context: own.context });
  });

  it('gives $attributes the attributes, without child blocks', async () => {
    const child = new Thing();
    const settings = (await locator().instantiate('Settings', {
      properties: { a: 1, b: 'two', Child: child },
    })) as Thing;
    expect(settings.args).toEqual([{ a: 1, b: 'two' }]);
  });

  it("gives $context the service's executions, the store it was given if any", async () => {
    const own = locator();
    expect(((await own.instantiate('Reader', { properties: {} })) as Thing).args).toEqual([own.context]);
    expect(own.context).toBeInstanceOf(ExecutionContextStore);

    const context = new ExecutionContextStore();
    const given = new ServiceLocator({
      root: 'Server',
      components: [{ name: 'test', manifest: { types }, module: { Thing } }],
      services: { Service: 'the service' },
      engines,
      context,
    });
    expect(((await given.instantiate('Reader', { properties: {} })) as Thing).args[0]).toBe(context);
  });

  it('finds a nested type by its qualified name', async () => {
    const item = (await locator().instantiate('Server/Item', {
      properties: { n: 2 },
    })) as Thing;
    expect(item.args).toEqual([2]);
  });

  it('applies the id rule', async () => {
    await expect(locator().instantiate('Server', { properties: { Config: config } })).rejects.toThrow(
      "The type 'Server' needs an id",
    );
    await expect(locator().instantiate('Settings', { id: 'x', properties: {} })).rejects.toThrow(
      "The type 'Settings' cannot have an id",
    );
    // An id that refers to a definition is required, and passed as it is.
    await expect(locator().instantiate('Call', { properties: {} })).rejects.toThrow("The type 'Call' needs an id");
    expect(((await locator().instantiate('Call', { id: 'w', properties: {} })) as Thing).args).toEqual(['w']);
  });

  it('names a type the distribution does not have', async () => {
    await expect(locator().instantiate('Nope', { properties: {} })).rejects.toThrow(
      "The distribution has no type 'Nope'",
    );
  });
});

describe('ServiceLocator.instantiate gives $telemetry a handle (FW-016)', () => {
  // A type that records its telemetry, in its constructor and in a method.
  const traced: ManifestType = {
    kind: 'step',
    export: 'Thing',
    id: 'optional',
    schema: { type: 'object' },
    construct: { args: ['$telemetry'], calls: [{ method: 'setItems', args: [{ telemetry: '$telemetry' }] }] },
  };
  const component: ComponentPackage = {
    name: '@acme/steps',
    version: '1.2.3',
    manifest: { types: { Traced: traced } },
    module: { Thing },
  };

  it('gives each instance a handle of its own, which names its type, id and package', async () => {
    const telemetry = new RecordingTelemetry();
    const located = new ServiceLocator({ root: 'Traced', components: [component], engines, telemetry });
    const thing = (await located.instantiate('Traced', { id: 'check', properties: {} })) as Thing;
    const handle = thing.args[0] as ITelemetry;
    // One handle, wherever the type names it.
    expect(thing.calls).toEqual([[{ telemetry: handle }]]);

    await handle.span('step check', {}, () => undefined);
    expect(telemetry.spans[0]?.component).toEqual({
      type: 'Traced',
      id: 'check',
      package: { name: '@acme/steps', version: '1.2.3' },
    });
    expect(located.telemetry).toBe(telemetry);
  });

  it('gives a handle that records nothing in a distribution without telemetry', async () => {
    const located = new ServiceLocator({ root: 'Traced', components: [component], engines });
    const thing = (await located.instantiate('Traced', { properties: {} })) as Thing;
    expect(thing.args[0]).toBe(NOOP_TELEMETRY);
    expect(located.telemetry).toBeUndefined();
  });

  it("gives the trace of the code running now through the service's executions", async () => {
    const telemetry = new RecordingTelemetry();
    const located = new ServiceLocator({ root: 'Traced', components: [component], engines, telemetry });
    expect(located.context.trace()).toBeUndefined();
    const inside = await telemetry.handle('Traced').span('work', {}, () => located.context.trace());
    expect(inside).toEqual({ traceId: telemetry.spans[0]?.traceId, spanId: telemetry.spans[0]?.spanId, sampled: true });
    expect(new ServiceLocator({ root: 'Traced', components: [component], engines }).context.trace()).toBeUndefined();
  });

  it('gives no trace when the provider fails to say', () => {
    const telemetry = new RecordingTelemetry();
    jest.spyOn(telemetry, 'current').mockImplementation(() => {
      throw new Error('broken');
    });
    const located = new ServiceLocator({ root: 'Traced', components: [component], engines, telemetry });
    expect(located.context.trace()).toBeUndefined();
  });
});

describe('ServiceLocator.close', () => {
  it('flushes the shared services, and the telemetry provider last (FW-017)', async () => {
    const order: string[] = [];
    const telemetry = new RecordingTelemetry();
    jest.spyOn(telemetry, 'flush').mockImplementation(() => {
      order.push('telemetry');
      return Promise.resolve();
    });
    const logger = {
      flush: () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            order.push('logger');
            resolve();
          }, 10);
        }),
    };
    const located = new ServiceLocator({
      root: 'Server',
      components: [],
      services: { Telemetry: telemetry, Logger: logger, Plain: 'no flush' },
      engines,
      telemetry,
    });
    await located.close();
    expect(order).toEqual(['logger', 'telemetry']);
  });

  it('stops even when the telemetry provider fails to flush, and says so on stderr', async () => {
    const telemetry = new RecordingTelemetry();
    jest.spyOn(telemetry, 'flush').mockRejectedValue(new Error('collector down'));
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const located = new ServiceLocator({ root: 'Server', components: [], engines, telemetry });
      await expect(located.close()).resolves.toBeUndefined();
      expect(errors).toHaveBeenCalledWith('The telemetry failed to flush:', expect.any(Error));
    } finally {
      errors.mockRestore();
    }
  });
});

describe('ServiceLocator.instantiate gives $debug a handle in debug mode (FW-019)', () => {
  // A type that reports its debug points, named in its constructor and in a method.
  const debugged: ManifestType = {
    kind: 'step',
    export: 'Thing',
    id: 'optional',
    schema: { type: 'object' },
    construct: { args: ['$debug'], calls: [{ method: 'setItems', args: [{ debug: '$debug' }] }] },
  };
  const component: ComponentPackage = {
    name: '@acme/steps',
    version: '1.2.3',
    manifest: { types: { Debugged: debugged } },
    module: { Thing },
  };

  it('gives each instance a handle of its own in debug mode, which names its type, id and package', async () => {
    const recording = new RecordingDebugger();
    const located = new ServiceLocator({ root: 'Debugged', components: [component], engines, debugger: recording });
    expect(located.debugMode).toBe(false);
    expect(located.debug()).toBe(recording);
    expect(located.debugMode).toBe(true);
    const thing = (await located.instantiate('Debugged', { id: 'check', properties: {} })) as Thing;
    const handle = thing.args[0] as IDebugger;
    // One handle, wherever the type names it.
    expect(thing.calls).toEqual([[{ debug: handle }]]);
    expect(handle.enabled).toBe(true);

    await handle.point({ name: 'step', values: {} });
    expect(recording.points[0]?.component).toEqual({
      type: 'Debugged',
      id: 'check',
      package: { name: '@acme/steps', version: '1.2.3' },
    });
    expect(located.debugger).toBe(recording);
  });

  it('gives the no-op outside debug mode, though the distribution has a debugger', async () => {
    const recording = new RecordingDebugger();
    const located = new ServiceLocator({ root: 'Debugged', components: [component], engines, debugger: recording });
    const thing = (await located.instantiate('Debugged', { properties: {} })) as Thing;
    expect(thing.args[0]).toBe(NOOP_DEBUGGER);
  });

  it("gives a debugger that receives events, as a subscriber does, the service's events in debug mode (DBG-017)", async () => {
    // A debugger with a debug console, which writes the app log there.
    class Consoled extends RecordingDebugger {
      readonly received: ComponentEvent[] = [];
      receive(event: ComponentEvent): void {
        this.received.push(event);
      }
    }
    const session = new Consoled();
    const logged: ComponentEvent[] = [];
    const options = {
      root: 'Emitting',
      components: [{ name: 'test', manifest: { types: { Emitting: emitting } }, module: { Thing } }],
      engines,
      subscribers: [{ receive: (event: ComponentEvent) => logged.push(event) }],
      debugger: session,
    };
    const emit = async (located: ServiceLocator) => {
      const thing = (await located.instantiate('Emitting', {
        id: 'a',
        properties: { level: 'info', message: 'Noted' },
      })) as Thing;
      (thing.args[1] as IEventEmitter).emit('thing.happened', { n: 1 });
    };
    const debugged = new ServiceLocator(options);
    debugged.debug();
    debugged.debug();
    await emit(debugged);
    expect(session.received.map(({ name, component }) => `${name} of ${component ?? ''}`)).toEqual([
      'thing.happened of a',
    ]);
    // The sinks get it as before.
    expect(logged).toHaveLength(1);
    // Outside debug mode, the debugger gets none.
    await emit(new ServiceLocator(options));
    expect(session.received).toHaveLength(1);
    expect(logged).toHaveLength(2);
  });

  it("gives the no-op in a distribution without a debugger, and can't debug", async () => {
    const located = new ServiceLocator({ root: 'Debugged', components: [component], engines });
    const thing = (await located.instantiate('Debugged', { properties: {} })) as Thing;
    expect(thing.args[0]).toBe(NOOP_DEBUGGER);
    expect(located.debugger).toBeUndefined();
    expect(() => located.debug()).toThrow(
      "The distribution can't debug scripts: its service definition names no debugger",
    );
    expect(located.debugMode).toBe(false);
  });
});

describe('ServiceLocator.instantiate gives $events an emitter (FW-012)', () => {
  async function emitter(properties: Record<string, unknown> = { level: 'info', message: 'Noted' }) {
    const { locator, received } = subscribed();
    const thing = (await locator.instantiate('Emitting', { id: 'a', properties })) as Thing;
    return { events: thing.args[1] as IEventEmitter, received };
  }

  it("delivers the events the type declares, with the instance's type and id", async () => {
    const { events, received } = await emitter();
    events.emit('thing.happened', { n: 1 });
    expect(received).toHaveLength(1);
    expect({ ...received[0], data: received[0]?.data }).toEqual({
      name: 'thing.happened',
      type: 'Emitting',
      component: 'a',
      level: LogLevel.WARN,
      message: 'The thing happened',
      data: { n: 1 },
    });
  });

  it("takes an event's level and message from the block, for an attribute", async () => {
    const { events, received } = await emitter({ level: 'debug', message: 'Stock level' });
    events.emit('outcome.logged');
    expect(received[0]).toMatchObject({ level: LogLevel.DEBUG, message: 'Stock level' });
  });

  it("takes an event's message when it is emitted, for an attribute that is a run-time value", async () => {
    const { events, received } = await emitter({ level: 'debug', message: 'Stock level' });
    events.emit('note.taken', { sku: 'A-1' }, 'Product A-1 shown');
    expect(received[0]).toMatchObject({ name: 'note.taken', level: LogLevel.DEBUG, message: 'Product A-1 shown' });
    expect(() => {
      events.emit('note.taken');
    }).toThrow(
      "The event 'note.taken' was emitted without a message, which the type 'Emitting' declares as a run-time value",
    );
  });

  it('rejects a block that does not give an attribute an event needs', async () => {
    await expect(emitter({ level: 'info' })).rejects.toThrow(
      "The message of the event 'outcome.logged' is the attribute 'message', which is not given",
    );
  });

  it('throws for an event the type does not declare', async () => {
    const { events } = await emitter();
    expect(() => {
      events.emit('thing.vanished');
    }).toThrow("The type 'Emitting' does not declare the event 'thing.vanished'");
  });
});

describe('ServiceLocator.instantiate checks values (FW-003)', () => {
  const server = (values: Record<string, unknown>) =>
    locator().instantiate('Server', {
      id: 'api',
      properties: { Config: { ...config, ...values } },
    }) as Promise<Thing>;

  it.each([
    [{ port: '8080' }, { port: 8080 }],
    [
      { port: '8080', secure: 'true' },
      { port: 8080, secure: true },
    ],
    [{ secure: 'false' }, { port: 8080, secure: false }],
    [{ name: '42' }, { port: 8080, name: '42' }],
  ])('converts strings where numbers or booleans are expected: %j', async (values, expected) => {
    expect((await server(values)).args[2]).toEqual(expected);
  });

  it.each([
    [{ port: 'abc' }, "Config.port must be an integer, not 'abc'"],
    [{ port: ' 8080' }, "Config.port must be an integer, not ' 8080'"],
    [{ port: '' }, "Config.port must be an integer, not ''"],
    [{ port: '0x1F' }, "Config.port must be an integer, not '0x1F'"],
    [{ port: '80.5' }, 'Config.port must be an integer, not 80.5'],
    [{ port: 70000 }, 'Config.port must be <= 65535, not 70000'],
    [{ secure: 'yes' }, "Config.secure must be a boolean, not 'yes'"],
    [{ mode: 'slow' }, "Config.mode must be one of 'fast', 'safe', not 'slow'"],
    [{ extra: 1 }, 'Config.extra is not a known property'],
  ])('rejects %j', async (values, message) => {
    await expect(server(values)).rejects.toThrow(message);
  });

  it('reports a missing property, and every problem at once', async () => {
    await expect(
      locator().instantiate('Server', {
        id: 'api',
        properties: { Config: { secure: 'yes' } },
      }),
    ).rejects.toThrow("Config.port is required; Config.secure must be a boolean, not 'yes'");
  });

  it('treats an undefined property as not given', async () => {
    await expect(
      locator().instantiate('Server', {
        id: 'api',
        properties: { Config: undefined },
      }),
    ).rejects.toThrow('Config is required');
  });

  it('accepts any value for a child block or a run-time value', async () => {
    await expect(
      locator().instantiate('Server', {
        id: 'api',
        properties: {
          Config: config,
          mapping: { resolve: () => Promise.resolve(null) },
          Items: [new Thing()],
        },
      }),
    ).resolves.toBeInstanceOf(Thing);
  });
});

describe('new ServiceLocator', () => {
  it('rejects two packages that provide the same type', () => {
    const component = { name: 'a', manifest: { types }, module: { Thing } };
    expect(() => locator([component, { ...component, name: 'b' }])).toThrow(
      "The packages 'a' and 'b' both provide the type 'Server'",
    );
  });

  it('rejects a type whose class is not exported', () => {
    expect(() => locator([{ name: 'a', manifest: { types }, module: {} }])).toThrow(
      "The package 'a' does not export 'Thing' for the type 'Server'",
    );
  });

  it('rejects a type that needs a shared service the distribution lacks', () => {
    expect(
      () =>
        new ServiceLocator({
          root: 'Server',
          components: [{ name: 'a', manifest: { types }, module: { Thing } }],
          engines,
        }),
    ).toThrow("needs the shared service '@Service'");
    // Also when an object of names names it.
    const Grouped = { ...types.Grouped } as ManifestType;
    expect(
      () =>
        new ServiceLocator({
          root: 'Grouped',
          components: [{ name: 'a', manifest: { types: { Grouped } }, module: { Thing } }],
          engines,
        }),
    ).toThrow("The type 'Grouped' of 'a' needs the shared service '@Service'");
  });

  it('rejects a connector type that declares no request (CONN-008)', () => {
    const connector: ManifestType = { kind: 'connector', export: 'Thing', id: 'required', schema: { type: 'object' } };
    expect(() =>
      locator([{ name: 'a', manifest: { types: { ...types, Api: connector } }, module: { Thing } }]),
    ).toThrow("The connector type 'Api' of 'a' declares no request");
    expect(() =>
      locator([
        {
          name: 'a',
          manifest: { types: { ...types, Api: { ...connector, request: { type: 'object' } } } },
          module: { Thing },
        },
      ]),
    ).not.toThrow();
  });

  it('takes the workers a listener type runs in, all or one, and refuses them on another kind', () => {
    const listener: ManifestType = { kind: 'listener', export: 'Thing', id: 'required', schema: { type: 'object' } };
    const withType = (type: ManifestType) => () =>
      locator([{ name: 'a', manifest: { types: { ...types, Ear: type } }, module: { Thing } }]);
    expect(withType({ ...listener, workers: 'all' })).not.toThrow();
    expect(withType({ ...listener, workers: 'one' })).not.toThrow();
    expect(withType({ ...listener, workers: 'some' as 'all' })).toThrow(
      "The listener type 'Ear' of 'a' declares workers \"some\": it runs in all workers or in one",
    );
    expect(withType({ ...listener, kind: 'connector', request: { type: 'object' }, workers: 'all' })).toThrow(
      "The type 'Ear' of 'a' declares workers, which only a listener type may",
    );
  });

  it('rejects a default engine that is not one of the engines', () => {
    expect(
      () =>
        new ServiceLocator({
          root: 'Server',
          components: [],
          engines: { default: 'mus', engines: { js: engine } },
        }),
    ).toThrow("The default expression engine 'mus'");
  });

  it.each<[string, Partial<ManifestType>, string]>([
    ['events without $events', { construct: { args: ['$id'] } }, 'its construct does not name $events'],
    ['$events without events', { events: {} }, 'its construct names $events, but it declares no events'],
    ['a badly formed name', { events: { Happened: { level: 'info', message: 'M' } } }, "the event name 'Happened'"],
    [
      'a level that is not one',
      { events: { 'a.b': { level: 'loud' as 'info', message: 'M' } } },
      "'loud', which is not a level",
    ],
    ['no message', { events: { 'a.b': { level: 'info', message: '' } } }, "the event 'a.b' has no message"],
    [
      'an attribute the type lacks',
      { events: { 'a.b': { level: { attribute: 'nope' }, message: 'M' } } },
      "the attribute 'nope', which the type does not have",
    ],
    [
      'a level attribute that is not an enum of levels',
      { events: { 'a.b': { level: { attribute: 'message' }, message: 'M' } } },
      "the attribute 'message', which is not an enum of levels",
    ],
    [
      'a level attribute that can be an expression, even one evaluated each time',
      {
        schema: {
          type: 'object',
          properties: { level: { enum: ['info', 'warn'], 'x-tessere': { expression: 'runtime' } } },
        },
        events: { 'a.b': { level: { attribute: 'level' }, message: 'M' } },
      },
      "the level of the event 'a.b' is the attribute 'level', which can be an expression",
    ],
    [
      'a message attribute that can be an expression evaluated when the service starts',
      {
        schema: {
          type: 'object',
          properties: { message: { type: 'string', 'x-tessere': { expression: 'instantiation' } } },
        },
        events: { 'a.b': { level: 'info', message: { attribute: 'message' } } },
      },
      "the attribute 'message', which can be an expression or a placeholder, but is not a run-time value",
    ],
    [
      'a message attribute that can be a placeholder',
      {
        schema: { type: 'object', properties: { message: { type: 'string', 'x-tessere': { placeholders: true } } } },
        events: { 'a.b': { level: 'info', message: { attribute: 'message' } } },
      },
      "the attribute 'message', which can be an expression or a placeholder, but is not a run-time value",
    ],
  ])('rejects a type with %s', (_, change, message) => {
    expect(() => subscribed({ ...emitting, ...change })).toThrow(message);
  });

  it('accepts a type whose message attribute is a run-time value', () => {
    const logging: ManifestType = {
      ...emitting,
      schema: {
        type: 'object',
        properties: {
          level: { enum: ['info', 'warn'] },
          message: { type: 'string', 'x-tessere': { expression: 'runtime', placeholders: true } },
        },
      },
      events: { 'outcome.logged': { level: { attribute: 'level' }, message: { attribute: 'message' } } },
    };
    expect(() => subscribed(logging)).not.toThrow();
  });

  it('finds $events in an object of names, and gives the emitter there', async () => {
    const { locator, received } = subscribed({ ...emitting, construct: { args: [{ id: '$id', events: '$events' }] } });
    const properties = { level: 'info', message: 'Logged' };
    const thing = (await locator.instantiate('Emitting', { id: 'x', properties })) as Thing;
    const [{ events }] = thing.args as [{ events: IEventEmitter }];
    events.emit('thing.happened');
    expect(received.map(({ name, component }) => [name, component])).toEqual([['thing.happened', 'x']]);
  });

  it('exposes the service wiring', () => {
    const { wiring } = locator();
    expect(wiring.rootType).toBe('Server');
    expect(wiring.testRootType).toBeUndefined();
    expect(wiring.manifests).toEqual([{ types }]);
    expect(wiring.engines).toBe(engines);
  });

  it("names a test file's root type, if the distribution has tests", () => {
    const { wiring } = new ServiceLocator({ root: 'Server', testRoot: 'Suite', components: [], engines });
    expect(wiring.testRootType).toBe('Suite');
  });

  it('gives a type where its block is written, as $source', async () => {
    const source = { file: '/p/index.tess', importChain: [], line: 1, column: 2 };
    const sourced: ComponentPackage = {
      name: 'test',
      manifest: {
        types: {
          Sourced: { kind: 'thing', export: 'Thing', id: 'none', schema: {}, construct: { args: ['$source'] } },
        },
      },
      module: { Thing },
    };
    const built = (await locator([sourced]).instantiate('Sourced', { properties: {}, source })) as Thing;
    expect(built.args).toEqual([source]);
  });
});

describe('the formats of a distribution (SCH-021)', () => {
  const checker: Record<string, ManifestType> = {
    Checker: { kind: 'thing', export: 'Thing', id: 'none', schema: {}, construct: { args: ['$formats'] } },
  };
  const formatsOf = (...components: ComponentPackage[]) =>
    new ServiceLocator({ root: 'Checker', components, engines }).formats;

  it('gives $formats the formats its packages declare, as a pattern or as an export', async () => {
    const isEven = (value: unknown) => (value as number) % 2 === 0;
    const component: ComponentPackage = {
      name: 'a',
      manifest: {
        types: checker,
        formats: {
          sku: { type: 'string', pattern: '[A-Z]{3}', description: 'A product code' },
          even: { type: 'integer', export: 'isEven' },
        },
      },
      module: { Thing, isEven },
    };
    const located = new ServiceLocator({ root: 'Checker', components: [component], engines });
    const { sku, even } = located.formats;
    expect(sku?.test('ABC')).toBe(true);
    expect(sku?.test('abc')).toBe(false);
    expect(sku).toMatchObject({ type: 'string', pattern: '[A-Z]{3}', description: 'A product code' });
    expect(even?.test(2)).toBe(true);
    const instance = (await located.instantiate('Checker', { properties: {} })) as Thing;
    expect(instance.args[0]).toBe(located.formats);
  });

  it('refuses a format that is built in, declared twice, or not valid', () => {
    const declaring = (
      name: string,
      formats: NonNullable<ComponentPackage['manifest']['formats']>,
    ): ComponentPackage => ({
      name,
      manifest: { types: name === 'a' ? checker : {}, formats },
      module: { Thing },
    });
    expect(() => formatsOf(declaring('a', { email: { type: 'string', pattern: '.+' } }))).toThrow(
      "The package 'a' declares the format 'email', which is built in",
    );
    expect(() =>
      formatsOf(
        declaring('a', { sku: { type: 'string', pattern: '.+' } }),
        declaring('b', { sku: { type: 'string', pattern: '.+' } }),
      ),
    ).toThrow("The packages 'a' and 'b' both declare the format 'sku'");
    expect(() => formatsOf(declaring('a', { sku: { type: 'string', export: 'missing' } }))).toThrow(
      "The package 'a': The format 'sku' names the export 'missing', which is not a function",
    );
  });
});

describe('ServiceLocator.create', () => {
  // A distribution in a temporary folder: a services.yaml, and one component
  // package, installed next to it, that provides the root type and an engine.
  async function distribution(
    subscribers = "['@Subscriber']",
    extra: string[] = [],
    trailing: string[] = [],
  ): Promise<string> {
    const folder = await mkdtemp(join(tmpdir(), 'tessere-locator-'));
    const component = join(folder, 'node_modules', 'test-component');
    await mkdir(component, { recursive: true });
    await writeFile(
      join(component, 'package.json'),
      JSON.stringify({
        name: 'test-component',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
        tessere: { manifest: 'manifest.yaml' },
      }),
    );
    await writeFile(
      join(component, 'manifest.yaml'),
      [
        'types:',
        '  Root:\n    kind: root\n    export: Root\n    id: none\n    schema: { type: object }',
        '  Traced:\n    kind: step\n    export: Traced\n    id: required\n    schema: { type: object }',
        '    construct: { args: [$telemetry] }',
        '  Debugged:\n    kind: step\n    export: Traced\n    id: required\n    schema: { type: object }',
        '    construct: { args: [$debug] }',
        '',
      ].join('\n'),
    );
    await writeFile(
      join(component, 'index.js'),
      [
        'export class Root {}',
        // An engine that compiles an expression to what it was compiled with,
        // and refuses a name outside its scope.
        [
          'export class Engine {',
          '  check() {}',
          '  compile(source, scope) {',
          "    const name = source.trim().split('.')[0];",
          '    if (!scope.includes(name)) {',
          "      throw new Error(`'${name}' is not available here`);",
          '    }',
          '    return { source: source.trim(), scope };',
          '  }',
          '}',
        ].join('\n'),
        // An engine that takes helpers (CORE-051), which keeps what it was
        // given, and one built on another engine, as CoffeeScript is.
        [
          'export class HelperEngine {',
          '  constructor(helpers) {',
          '    this.helpers = helpers;',
          '  }',
          '  check() {}',
          '  compile() {}',
          '  withUtil(util) {',
          '    return new HelperEngine(util);',
          '  }',
          '}',
          'export class OnEngine {',
          '  constructor(engine) {',
          '    this.engine = engine;',
          '  }',
          '  check() {}',
          '  compile() {}',
          '}',
        ].join('\n'),
        'export const slugify = (text) => text.toLowerCase();',
        'export class Subscriber {\n  receive() {}\n}',
        'export class Holder {\n  constructor(context) {\n    this.context = context;\n  }\n}',
        'export class Traced {\n  constructor(telemetry) {\n    this.telemetry = telemetry;\n  }\n}',
        // A telemetry provider (CORE-047), which keeps the components it was
        // asked for.
        [
          'export class Telemetry {',
          '  components = [];',
          '  forComponent(component) {',
          '    this.components.push(component);',
          "    return { name: 'handle' };",
          '  }',
          '  current() {}',
          '  async start() {}',
          '  async flush() {}',
          '}',
        ].join('\n'),
        // A debug session (CORE-050), which keeps the components it was
        // asked for.
        [
          'export class Debugger {',
          '  components = [];',
          '  forComponent(component) {',
          '    this.components.push(component);',
          "    return { name: 'debug handle' };",
          '  }',
          '  async start() {}',
          '  async stop() {}',
          '}',
        ].join('\n'),
        // What a script's Config reads as process (CORE-045).
        [
          'export class Process {',
          "  schema = { type: 'object', properties: [{ name: 'pid', schema: { type: 'integer' }, required: true }] };",
          '  getValues() {',
          '    return { pid: 7 };',
          '  }',
          '}',
        ].join('\n'),
      ].join('\n'),
    );
    await writeFile(
      join(folder, 'services.yaml'),
      [
        'root: Root',
        'testRoot: Suite',
        'components: [test-component]',
        'services:',
        "  Engine: { class: 'test-component#Engine' }",
        "  Subscriber: { class: 'test-component#Subscriber' }",
        "  Holder: { class: 'test-component#Holder', args: [$context] }",
        "  Process: { class: 'test-component#Process' }",
        "  Telemetry: { class: 'test-component#Telemetry' }",
        "  Debugger: { class: 'test-component#Debugger' }",
        ...extra,
        'expressions:',
        '  default: js',
        "  engines: { js: '@Engine' }",
        `events: { subscribers: ${subscribers} }`,
        ...trailing,
      ].join('\n'),
    );
    return folder;
  }

  it('reads a service definition given by a relative path', async () => {
    const folder = await distribution();
    try {
      const locator = await ServiceLocator.create(relative(process.cwd(), join(folder, 'services.yaml')), {});
      expect(locator.wiring.rootType).toBe('Root');
      expect(locator.wiring.testRootType).toBe('Suite');
      expect(locator.getType('Root').kind).toBe('root');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('gives a shared service objects of arguments, with expressions compiled in its scope, at any depth', async () => {
    const folder = await distribution("['@Subscriber']", [
      '  Shaped:',
      "    class: 'test-component#Holder'",
      '    scope: [log]',
      '    args:',
      "      - layout: { message: '{{ log.message }}', where: { env: '%env(TESSERE_X)%', engine: '(js){{ config.a }}' } }",
      "        services: ['@Subscriber', $context]",
      '        plain: 3',
    ]);
    try {
      const locator = await ServiceLocator.create(join(folder, 'services.yaml'), { TESSERE_X: 'x' });
      const { context: given } = locator.getService('Shaped') as { context: Record<string, unknown> };
      expect(given).toEqual({
        layout: {
          message: { source: 'log.message', scope: ['config', 'log'] },
          where: { env: 'x', engine: { source: 'config.a', scope: ['config', 'log'] } },
        },
        services: [locator.getService('Subscriber'), locator.context],
        plain: 3,
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('gives a shared service the default of an environment variable that is not set', async () => {
    const folder = await distribution("['@Subscriber']", [
      '  Shaped:',
      "    class: 'test-component#Holder'",
      "    args: [{ set: '%env(TESSERE_X, \"fallback\")%', unset: '%env(TESSERE_Y, \"warn\")%', empty: '%env(TESSERE_Z, \"z\")%', none: '%env(TESSERE_Y)%' }]",
    ]);
    try {
      const locator = await ServiceLocator.create(join(folder, 'services.yaml'), { TESSERE_X: 'x', TESSERE_Z: '' });
      const { context: given } = locator.getService('Shaped') as { context: Record<string, unknown> };
      // A variable that is set but empty is a value, as in a script (DSL-052).
      expect(given).toEqual({ set: 'x', unset: 'warn', empty: '' });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it.each([
    ["'{{ request.path }}'", "'request' is not available here"],
    ["'(nope){{ log.message }}'", "There is no expression engine 'nope'"],
    ["'at {{ log.timestamp }}'", "'at {{ log.timestamp }}' must be an expression as a whole"],
  ])('refuses the argument %s of a shared service when it is loaded', async (arg, message) => {
    const folder = await distribution("['@Subscriber']", [
      `  Shaped: { class: 'test-component#Holder', scope: [log], args: [{ field: ${arg} }] }`,
    ]);
    try {
      await expect(ServiceLocator.create(join(folder, 'services.yaml'), {})).rejects.toThrow(message);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('gives a shared service that names $context the store its components get', async () => {
    const folder = await distribution();
    try {
      const locator = await ServiceLocator.create(join(folder, 'services.yaml'), {});
      expect((locator.getService('Holder') as { context: unknown }).context).toBe(locator.context);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('gives the wiring the shared service that gives process, and none without it (CORE-045)', async () => {
    const folder = await distribution("['@Subscriber']", [], ["process: '@Process'"]);
    const without = await distribution();
    try {
      const locator = await ServiceLocator.create(join(folder, 'services.yaml'), {});
      expect(locator.wiring.process).toBe(locator.getService('Process'));
      expect(await locator.wiring.process?.getValues()).toEqual({ pid: 7 });
      expect((await ServiceLocator.create(join(without, 'services.yaml'), {})).wiring.process).toBeUndefined();
    } finally {
      await rm(folder, { recursive: true, force: true });
      await rm(without, { recursive: true, force: true });
    }
  });

  it.each([
    ["'@Nope'", "The process values '@Nope' are not a shared service of the distribution"],
    ["'@Holder'", "The process values '@Holder' do not implement IProcessValues: getValues(), and an object schema"],
  ])('rejects the process values %s', async (named, message) => {
    const folder = await distribution("['@Subscriber']", [], [`process: ${named}`]);
    try {
      await expect(ServiceLocator.create(join(folder, 'services.yaml'), {})).rejects.toThrow(message);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('loads a definition that gives the distribution a name (DIST-011)', async () => {
    const folder = await distribution("['@Subscriber']", [], ['name: Acme Distribution']);
    try {
      const file = join(folder, 'services.yaml');
      expect((await ServiceLocator.create(file, {})).wiring.rootType).toBe('Root');
      expect((await loadWiring(file, {})).wiring.rootType).toBe('Root');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it.each([
    ['a number', '42', '42'],
    ['empty text', "'  '", '"  "'],
    ['nothing', '', 'null'],
    ['a list', '[Acme]', '["Acme"]'],
  ])(
    'refuses a name for the distribution that is %s, when the definition is loaded (DIST-011)',
    async (_, name, shown) => {
      const folder = await distribution("['@Subscriber']", [], [`name: ${name}`]);
      try {
        const file = join(folder, 'services.yaml');
        const message = `The service definition's name, which the tessere command shows for the distribution, must be text, not ${shown}`;
        await expect(ServiceLocator.create(file, {})).rejects.toThrow(message);
        await expect(loadWiring(file, {})).rejects.toThrow(message);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  );

  it('gives each component a handle from the provider it names under telemetry, with its package (CORE-047)', async () => {
    const folder = await distribution("['@Subscriber']", [], ["telemetry: '@Telemetry'"]);
    try {
      const locator = await ServiceLocator.create(join(folder, 'services.yaml'), {});
      const provider = locator.getService('Telemetry') as { components: unknown[] };
      expect(locator.telemetry).toBe(provider);
      const traced = (await locator.instantiate('Traced', { id: 't', properties: {} })) as { telemetry: unknown };
      expect(traced.telemetry).toEqual({ name: 'handle' });
      expect(provider.components).toEqual([
        { type: 'Traced', id: 't', package: { name: 'test-component', version: '1.0.0' } },
      ]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('gives no telemetry provider to a distribution that names none', async () => {
    const folder = await distribution();
    try {
      const locator = await ServiceLocator.create(join(folder, 'services.yaml'), {});
      expect(locator.telemetry).toBeUndefined();
      const traced = (await locator.instantiate('Traced', { id: 't', properties: {} })) as { telemetry: unknown };
      expect(traced.telemetry).toBe(NOOP_TELEMETRY);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it.each([
    ["'@Nope'", "The telemetry '@Nope' is not a shared service of the distribution"],
    [
      "'@Holder'",
      "The telemetry '@Holder' does not implement ITelemetryProvider: forComponent(), current(), start() and flush()",
    ],
  ])('rejects the telemetry %s', async (named, message) => {
    const folder = await distribution("['@Subscriber']", [], [`telemetry: ${named}`]);
    try {
      await expect(ServiceLocator.create(join(folder, 'services.yaml'), {})).rejects.toThrow(message);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('gives each component a handle from the debugger it names, with its package, in debug mode (CORE-050)', async () => {
    const folder = await distribution("['@Subscriber']", [], ["debugger: '@Debugger'"]);
    try {
      const locator = await ServiceLocator.create(join(folder, 'services.yaml'), {});
      const provider = locator.getService('Debugger') as { components: unknown[] };
      expect(locator.debugger).toBe(provider);
      const before = (await locator.instantiate('Debugged', { id: 'a', properties: {} })) as { telemetry: unknown };
      expect(before.telemetry).toBe(NOOP_DEBUGGER);
      locator.debug();
      const after = (await locator.instantiate('Debugged', { id: 'b', properties: {} })) as { telemetry: unknown };
      expect(after.telemetry).toEqual({ name: 'debug handle' });
      expect(provider.components).toEqual([
        { type: 'Debugged', id: 'b', package: { name: 'test-component', version: '1.0.0' } },
      ]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('gives no debugger to a distribution that names none', async () => {
    const folder = await distribution();
    try {
      expect((await ServiceLocator.create(join(folder, 'services.yaml'), {})).debugger).toBeUndefined();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it.each([
    ["'@Nope'", "The debugger '@Nope' is not a shared service of the distribution"],
    ["'@Holder'", "The debugger '@Holder' does not implement IDebuggerProvider: forComponent(), start() and stop()"],
  ])('rejects the debugger %s', async (named, message) => {
    const folder = await distribution("['@Subscriber']", [], [`debugger: ${named}`]);
    try {
      await expect(ServiceLocator.create(join(folder, 'services.yaml'), {})).rejects.toThrow(message);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  describe('helpers on an expression engine (CORE-051)', () => {
    // The helpers a distribution's own module gives.
    async function withHelpers(extra: string[]): Promise<string> {
      const folder = await distribution("['@Subscriber']", extra);
      await mkdir(join(folder, 'lib'));
      await writeFile(
        join(folder, 'lib', 'util.js'),
        [
          'export const upper = (text) => text.toUpperCase();',
          'export const random = { pick: (list) => list[0], seed: () => 1 };',
          'export default { trim: (text) => text.trim() };',
        ].join('\n'),
      );
      return folder;
    }

    it("mounts the exports of the distribution's own modules, of packages and of Node.js, in both forms", async () => {
      const folder = await withHelpers([
        '  Helpers:',
        "    class: 'test-component#HelperEngine'",
        '    util:',
        "      upper: './lib/util.js#upper'",
        "      text: './lib/util.js#default'",
        "      slugify: 'test-component#slugify'",
        '      random:',
        "        from: './lib/util.js#random'",
        '        description: Picks one.',
        '        varies: [pick]',
        '      seed:',
        "        from: './lib/util.js#random'",
        '        varies: true',
        '      uuid:',
        "        from: 'node:crypto#randomUUID'",
        '        varies: true',
      ]);
      try {
        const locator = await ServiceLocator.create(join(folder, 'services.yaml'), {});
        const { helpers } = locator.getService('Helpers') as { helpers: Record<string, { value: unknown }> };
        // Tessere's own come first (CORE-053).
        expect(Object.keys(helpers)).toEqual(['std', 'upper', 'text', 'slugify', 'random', 'seed', 'uuid']);
        expect((helpers.upper?.value as (text: string) => string)('ada')).toBe('ADA');
        expect(helpers.text?.value).toEqual({ trim: expect.any(Function) });
        expect((helpers.slugify?.value as (text: string) => string)('ADA')).toBe('ada');
        expect(helpers.random).toEqual({ value: expect.any(Object), description: 'Picks one.', varies: ['pick'] });
        expect(helpers.seed).toEqual({ value: helpers.random?.value, description: undefined, varies: true });
        expect(helpers.upper).toEqual({ value: expect.any(Function), description: undefined, varies: false });
        // A module of Node.js itself.
        expect((helpers.uuid?.value as () => string)()).toMatch(/^[0-9a-f-]{36}$/);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });

    it('gives the engine with its helpers to the services that name it, and to scripts', async () => {
      const folder = await withHelpers([
        '  Helpers:',
        "    class: 'test-component#HelperEngine'",
        "    util: { upper: './lib/util.js#upper' }",
        "  Coffee: { class: 'test-component#OnEngine', args: ['@Helpers'] }",
      ]);
      try {
        const file = join(folder, 'services.yaml');
        const locator = await ServiceLocator.create(file, {});
        const helpers = locator.getService('Helpers');
        expect((locator.getService('Coffee') as { engine: unknown }).engine).toBe(helpers);
        expect(Object.keys((helpers as { helpers: object }).helpers)).toEqual(['std', 'upper']);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });

    it('mounts the helpers of the engines that tools load, and of the engines they are built on', async () => {
      const folder = await withHelpers([
        '  Helpers:',
        "    class: 'test-component#HelperEngine'",
        "    util: { upper: './lib/util.js#upper' }",
        "  Coffee: { class: 'test-component#OnEngine', args: ['@Helpers'] }",
      ]);
      try {
        // Scripts write only the engine that is built on the one with helpers.
        const file = join(folder, 'services.yaml');
        const source = await readFile(file, 'utf8');
        await writeFile(
          file,
          source.replace("engines: { js: '@Engine' }", "engines: { js: '@Engine', pour: '@Coffee' }"),
        );
        const { wiring } = await loadWiring(file, {});
        const coffee = wiring.engines.engines.pour as unknown as { engine: { helpers: object } };
        expect(Object.keys(coffee.engine.helpers)).toEqual(['std', 'upper']);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });

    it("gives every engine that takes helpers Tessere's own, std, also one with no util (CORE-053)", async () => {
      const folder = await withHelpers([
        "  Helpers: { class: 'test-component#HelperEngine' }",
        "  Coffee: { class: 'test-component#OnEngine', args: ['@Helpers'] }",
      ]);
      try {
        const file = join(folder, 'services.yaml');
        const locator = await ServiceLocator.create(file, {});
        const { helpers } = locator.getService('Helpers') as {
          helpers: Record<string, { value: { url: { encode: (text: string) => string } }; description: string }>;
        };
        expect(Object.keys(helpers)).toEqual(['std']);
        expect(helpers.std?.value.url.encode('a b&c/é')).toBe('a%20b%26c%2F%C3%A9');
        expect(helpers.std?.description).toBe("Tessere's own helpers, which every engine of every distribution has.");
        expect((locator.getService('Coffee') as { engine: unknown }).engine).toBe(locator.getService('Helpers'));
        // An engine that takes no helpers is created as it is.
        expect(locator.getService('Engine')).not.toHaveProperty('helpers');
        // And the tools that check scripts load it so too.
        const source = await readFile(file, 'utf8');
        await writeFile(
          file,
          source.replace("engines: { js: '@Engine' }", "engines: { js: '@Engine', h: '@Helpers' }"),
        );
        const { wiring } = await loadWiring(file, {});
        expect(Object.keys((wiring.engines.engines.h as unknown as { helpers: object }).helpers)).toEqual(['std']);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });

    it.each([
      [
        ["  Shaped: { class: 'test-component#Holder', util: { upper: './lib/util.js#upper' } }"],
        'Shaped',
        'it takes no util',
      ],
      [
        ["  Helpers: { class: 'test-component#HelperEngine', util: [upper] }"],
        'Helpers',
        'util must give each helper by the name',
      ],
      [
        ["  Helpers: { class: 'test-component#HelperEngine', util: { upper: './lib/util.js' } }"],
        'Helpers',
        'util.upper must be written <module>#<export>',
      ],
      [
        ["  Helpers: { class: 'test-component#HelperEngine', util: { upper: { description: Up } } }"],
        'Helpers',
        'util.upper must be written',
      ],
      [
        [
          "  Helpers: { class: 'test-component#HelperEngine', util: { upper: { from: './lib/util.js#upper', description: 1 } } }",
        ],
        'Helpers',
        "util.upper's description must be text",
      ],
      [
        [
          "  Helpers: { class: 'test-component#HelperEngine', util: { upper: { from: './lib/util.js#upper', varies: yes } } }",
        ],
        'Helpers',
        "util.upper's varies must be true",
      ],
      [
        ["  Helpers: { class: 'test-component#HelperEngine', util: { upper: './lib/none.js#upper' } }"],
        'Helpers',
        'util.upper: ',
      ],
      [
        ["  Helpers: { class: 'test-component#HelperEngine', util: { lower: './lib/util.js#lower' } }"],
        'Helpers',
        "util.lower: './lib/util.js' does not export 'lower'",
      ],
      [
        ["  Helpers: { class: 'test-component#HelperEngine', util: { std: './lib/util.js#default' } }"],
        'Helpers',
        "util.std is Tessere's own, with the helpers every distribution has (CORE-053): give the helper another name",
      ],
    ])('refuses %j', async (extra, service, message) => {
      const folder = await withHelpers(extra);
      try {
        const loading = ServiceLocator.create(join(folder, 'services.yaml'), {});
        await expect(loading).rejects.toThrow(`Cannot create the shared service '${service}': ${message}`);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });
  });

  it.each([
    ["['@Nope']", "The event subscriber '@Nope' is not a shared service of the distribution"],
    ["['@Engine']", "The event subscriber '@Engine' does not implement IEventSubscriber"],
  ])('rejects the subscribers %s', async (subscribers, message) => {
    const folder = await distribution(subscribers);
    try {
      await expect(ServiceLocator.create(join(folder, 'services.yaml'), {})).rejects.toThrow(message);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
