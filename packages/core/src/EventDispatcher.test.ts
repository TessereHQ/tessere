import { LogLevel } from './Logger';
import { SysEvent } from './EventDispatcher';
import { EventDispatcher } from './EventDispatcher';

describe('EventDispatcher', () => {
  it('returns immediately for fire-and-forget dispatch and still triggers async listeners', async () => {
    const dispatcher = new EventDispatcher();
    let completed = false;

    dispatcher.addListener(async (event: SysEvent) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      completed = event.namespace === 'test.event';
    });

    dispatcher.dispatch(
      new SysEvent('test.event', LogLevel.INFO, { ok: true }),
    );

    expect(completed).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(completed).toBe(true);
  });

  it('runs every listener when one of them throws', async () => {
    const dispatcher = new EventDispatcher();
    let reached = false;

    dispatcher.addListener(() => {
      throw new Error('listener failed');
    });
    dispatcher.addListener(() => {
      reached = true;
    });

    dispatcher.dispatch(new SysEvent('test.event', LogLevel.INFO, {}));

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(reached).toBe(true);
  });
});
