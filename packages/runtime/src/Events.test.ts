import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from '@jest/globals';
import type { ComponentEvent, IEventSubscriber, IProgress, ProgressEvent } from '@tessere/core';
import { LogLevel, PROGRESS } from '@tessere/core';
import { ExecutionContextStore } from './ExecutionContextStore';
import { EventEmitter } from './Events';
import type { EventDeclaration } from './Events';

const declarations = new Map<string, EventDeclaration>([
  ['thing.happened', { level: LogLevel.INFO, message: 'The thing happened' }],
  // An event whose message is a run-time value, as a log step's is.
  ['outcome.logged', { level: LogLevel.WARN, message: undefined }],
]);

function emitter(...subscribers: IEventSubscriber[]): EventEmitter {
  return new EventEmitter('Thing', 'a', declarations, subscribers);
}

// Runs `fn` with console.error replaced, until the next turn of the event
// loop, and gives what it was called with.
async function capturingErrors(fn: () => void): Promise<unknown[][]> {
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    fn();
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    console.error = original;
  }
  return errors;
}

describe('EventEmitter', () => {
  it('builds data given as a factory only when it is read, and once', () => {
    let built = 0;
    const factory = () => {
      built += 1;
      return { n: built };
    };
    const received: ComponentEvent[] = [];
    const reader: IEventSubscriber = {
      receive: (event) => {
        received.push(event);
        expect(event.data).toEqual({ n: 1 });
      },
    };
    emitter({ receive: () => undefined }).emit('thing.happened', factory);
    expect(built).toBe(0);
    emitter(reader, reader).emit('thing.happened', factory);
    expect(built).toBe(1);
    expect(received[0]).toBe(received[1]);
  });

  it('gives a factory that throws as the data, so the event is still delivered', () => {
    let data: unknown;
    emitter({ receive: (event) => (data = event.data) }).emit('thing.happened', () => {
      throw new Error('no data');
    });
    expect(data).toEqual({ logEventFailed: 'no data' });
  });

  it('delivers in the async context of the code that emitted', () => {
    const storage = new AsyncLocalStorage<string>();
    let seen: string | undefined;
    const events = emitter({ receive: () => (seen = storage.getStore()) });
    storage.run('request-1', () => {
      events.emit('thing.happened');
    });
    expect(seen).toBe('request-1');
  });

  it('keeps delivering when a subscriber throws or rejects, and reports it', async () => {
    const received: string[] = [];
    const rejecting = { receive: () => Promise.reject(new Error('later')) } as unknown as IEventSubscriber;
    const errors = await capturingErrors(() => {
      emitter(
        {
          receive: () => {
            throw new Error('broken');
          },
        },
        rejecting,
        { receive: (event) => received.push(event.name) },
      ).emit('thing.happened');
    });
    expect(received).toEqual(['thing.happened']);
    expect(errors.map(([message]) => message)).toEqual([
      "An event subscriber failed on 'thing.happened':",
      "An event subscriber failed on 'thing.happened':",
    ]);
  });

  it('throws for an event its type does not declare, even without subscribers', () => {
    expect(() => {
      emitter().emit('thing.vanished');
    }).toThrow("The type 'Thing' does not declare the event 'thing.vanished'");
  });

  it('gives an event whose message is a run-time value the message it is emitted with', () => {
    const received: ComponentEvent[] = [];
    emitter({ receive: (event) => received.push(event) }).emit('outcome.logged', { sku: 'A-1' }, 'Product A-1 shown');
    expect(received.map(({ level, message, data }) => ({ level, message, data }))).toEqual([
      { level: LogLevel.WARN, message: 'Product A-1 shown', data: { sku: 'A-1' } },
    ]);
  });

  it('throws for a message its type declares as a run-time value but is not given, or given where the type declares it, even without subscribers', () => {
    expect(() => {
      emitter().emit('outcome.logged', { sku: 'A-1' });
    }).toThrow(
      "The event 'outcome.logged' was emitted without a message, which the type 'Thing' declares as a run-time value",
    );
    expect(() => {
      emitter().emit('thing.happened', undefined, 'Something else happened');
    }).toThrow("The event 'thing.happened' was emitted with a message, but the type 'Thing' declares its message");
  });
});

describe('EventEmitter and a progress channel', () => {
  const store = new ExecutionContextStore();
  const tool = {
    level: LogLevel.DEBUG,
    message: 'A tool returned',
    data: {
      type: 'object',
      properties: {
        tool: { type: 'string', 'x-tessere': { public: true } },
        output: {},
        error: {
          type: 'object',
          properties: { code: { type: 'string', 'x-tessere': { public: true } }, message: { type: 'string' } },
        },
      },
    },
  };
  // Runs `fn` in an execution of its own.
  const inExecution = (fn: () => void): Promise<void> =>
    store.execute({}, () => {
      fn();
      return Promise.resolve();
    });
  const toolEmitter = (...subscribers: IEventSubscriber[]) =>
    new EventEmitter('Agent', 'assistant', new Map([['tool.completed', tool]]), subscribers, store);

  // A channel that accepts the events it is told to, and keeps them, with
  // the scopes it was asked about.
  function channel(accepted: string[]): IProgress & { events: ProgressEvent[]; asked: unknown[] } {
    const events: ProgressEvent[] = [];
    const asked: unknown[] = [];
    return {
      events,
      asked,
      signal: new AbortController().signal,
      started: (id) => ({ id, run: 1 }),
      text: () => undefined,
      partial: () => undefined,
      retry: () => undefined,
      accepts: (name, scope) => {
        asked.push({ name, scope });
        return accepted.includes(name);
      },
      event: (event) => events.push(event),
    };
  }

  it('offers an event to the channel of the code that emitted it, with all its data and its public part', async () => {
    const progress = channel(['tool.completed']);
    const data = { tool: 'shipping-cost', output: { cost: 9.5 }, error: { code: 'X', message: 'secret' } };
    await inExecution(() => {
      store.withValue(PROGRESS, progress, () => {
        store.within({ workflowId: 'assistant', stepId: 'ask' }, () => {
          toolEmitter().emit('tool.completed', data);
        });
      });
    });
    data.output.cost = 0;
    expect(progress.asked).toEqual([{ name: 'tool.completed', scope: { workflowId: 'assistant', stepId: 'ask' } }]);
    expect(progress.events).toEqual([
      {
        name: 'tool.completed',
        type: 'Agent',
        component: 'assistant',
        message: 'A tool returned',
        workflow: 'assistant',
        step: 'ask',
        // A copy, as the data was when it was emitted.
        data: { tool: 'shipping-cost', output: { cost: 9.5 }, error: { code: 'X', message: 'secret' } },
        public: { tool: 'shipping-cost', error: { code: 'X' } },
      },
    ]);
  });

  it('does not build the data of an event the channel does not want, without subscribers', async () => {
    const progress = channel([]);
    let built = false;
    await inExecution(() => {
      store.withValue(PROGRESS, progress, () => {
        toolEmitter().emit('tool.completed', () => {
          built = true;
          return {};
        });
      });
    });
    expect(progress.asked).toHaveLength(1);
    expect(progress.events).toEqual([]);
    expect(built).toBe(false);
  });

  it('keeps delivering to subscribers when a channel throws, and reports it', async () => {
    const received: string[] = [];
    const failing: IProgress = {
      ...channel(['tool.completed']),
      event: () => {
        throw new Error('the client is gone');
      },
    };
    const errors = await capturingErrors(() => {
      void inExecution(() => {
        store.withValue(PROGRESS, failing, () => {
          toolEmitter({ receive: (event) => received.push(event.name) }).emit('tool.completed', {});
        });
      });
    });
    expect(received).toEqual(['tool.completed']);
    expect(errors[0]?.[0]).toBe("A progress channel failed on 'tool.completed':");
  });

  it('offers an event whose message is a run-time value with the message it was emitted with', async () => {
    const progress = channel(['outcome.logged']);
    const logged = new Map([['outcome.logged', { level: LogLevel.INFO, message: undefined }]]);
    await inExecution(() => {
      store.withValue(PROGRESS, progress, () => {
        new EventEmitter('LogStep', 'shown', logged, [], store).emit('outcome.logged', undefined, 'Product A-1 shown');
      });
    });
    expect(progress.events).toMatchObject([
      { name: 'outcome.logged', component: 'shown', message: 'Product A-1 shown' },
    ]);
  });

  it('offers nothing outside a run that has a channel', () => {
    const received: string[] = [];
    toolEmitter({ receive: (event) => received.push(event.name) }).emit('tool.completed', {});
    expect(received).toEqual(['tool.completed']);
  });
});
