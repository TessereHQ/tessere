import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from '@jest/globals';
import type { ComponentEvent, IEventSubscriber } from '@tessere/core';
import { LogLevel } from '@tessere/core';
import { EventEmitter } from './Events';

const declarations = new Map([['thing.happened', { level: LogLevel.INFO, message: 'The thing happened' }]]);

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
});
