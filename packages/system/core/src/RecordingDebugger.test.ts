import { describe, expect, it } from '@jest/globals';
import type { DebugService } from './Debugger';
import { NOOP_DEBUGGER } from './Debugger';
import { RecordingDebugger } from './RecordingDebugger';
import type { SourceLocation } from './ServiceModel';

const at = (line: number): SourceLocation => ({ file: '/app/index.tess', importChain: [], line, column: 4 });

// Lets the code that is waiting go on as far as it can.
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('RecordingDebugger', () => {
  it('keeps the frames and points it is given, in order', async () => {
    const recording = new RecordingDebugger();
    const debug = recording.handle('Workflow', 'greet');

    const result = await debug.frame(
      { name: 'Workflow(greet)', thread: 'GET /greet/Ada', source: at(10) },
      async () => {
        await debug.point({ name: 'start', values: { params: { name: 'Ada' } } });
        await debug.point({ name: 'step', source: at(14), values: { params: { name: 'Ada' }, state: {} } });
        return 'done';
      },
    );

    expect(result).toBe('done');
    expect(recording.frames).toHaveLength(1);
    const [frame] = recording.frames;
    expect(frame).toMatchObject({
      name: 'Workflow(greet)',
      source: at(10),
      concurrent: false,
      component: { type: 'Workflow', id: 'greet' },
      parent: undefined,
      threadId: 1,
      threadName: 'GET /greet/Ada',
      ended: true,
    });
    expect(recording.trace()).toEqual(['start Workflow(greet)', 'step Workflow(greet)']);
    expect(recording.named('step')[0]).toMatchObject({ source: at(14), frame, threadId: 1 });
  });

  it('nests frames, on the thread of the frame that holds them', async () => {
    const recording = new RecordingDebugger();
    const listener = recording.handle('HttpListener', 'api');
    const workflow = recording.handle('Workflow', 'greet');

    await listener.frame({ name: 'Route(greet)', thread: 'GET /greet/Ada' }, () =>
      workflow.frame({ name: 'Workflow(greet)' }, () => workflow.point({ name: 'start', values: {} })),
    );

    const [route, run] = recording.frames;
    expect(run).toMatchObject({ parent: route, threadId: 1, threadName: 'GET /greet/Ada' });
    expect(route === undefined ? [] : recording.childrenOf(route)).toEqual([run]);
    expect(recording.points[0]?.frame).toBe(run);
  });

  it('names a thread after its first frame when the frame gives no thread', async () => {
    const recording = new RecordingDebugger();
    await recording.handle('Workflow', 'greet').frame({ name: 'Workflow(greet)' }, () => Promise.resolve());
    expect(recording.frames[0]?.threadName).toBe('Workflow(greet)');
  });

  it('runs concurrent frames, and each execution, on threads of their own', async () => {
    const recording = new RecordingDebugger();
    const debug = recording.handle('Workflow', 'rates');
    const execution = (thread: string) =>
      debug.frame({ name: 'Workflow(rates)', thread }, () =>
        Promise.all(
          ['DataStep(eur)', 'DataStep(usd)'].map((name) =>
            debug.frame({ name, concurrent: true }, () => debug.point({ name: 'step', values: {} })),
          ),
        ),
      );

    await Promise.all([execution('GET /rates'), execution('GET /rates?again')]);

    expect(recording.frames.map(({ threadName }) => threadName).sort()).toEqual([
      'GET /rates',
      'GET /rates › DataStep(eur)',
      'GET /rates › DataStep(usd)',
      'GET /rates?again',
      'GET /rates?again › DataStep(eur)',
      'GET /rates?again › DataStep(usd)',
    ]);
    expect(new Set(recording.frames.map(({ threadId }) => threadId))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    expect(new Set(recording.points.map((point) => point.threadId)).size).toBe(4);
  });

  it('marks a frame ended when its function throws, and throws on', async () => {
    const recording = new RecordingDebugger();
    const failure = new Error('no');
    await expect(
      recording.handle('Workflow', 'greet').frame({ name: 'Workflow(greet)' }, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    expect(recording.frames[0]?.ended).toBe(true);
  });

  it('keeps a point reported outside any frame, on no thread', async () => {
    const recording = new RecordingDebugger();
    await recording.handle('Workflow').point({ name: 'start', values: {}, note: 'alone' });
    expect(recording.points[0]).toMatchObject({ frame: undefined, threadId: 0, note: 'alone' });
    expect(recording.trace()).toEqual(['start -']);
  });

  it('pauses at the points a test chooses, and holds only their own execution', async () => {
    const recording = new RecordingDebugger();
    const debug = recording.handle('Workflow', 'greet');
    recording.pauseAt((point) => point.name === 'step' && point.values.who === 'Ada');
    const done: string[] = [];
    const run = (who: string) =>
      debug.frame({ name: 'Workflow(greet)', thread: who }, async () => {
        await debug.point({ name: 'step', values: { who } });
        done.push(who);
      });

    const ada = run('Ada');
    const bob = run('Bob');
    const paused = await recording.nextPause();
    await bob;

    expect(paused.values).toEqual({ who: 'Ada' });
    expect(recording.paused).toEqual([paused]);
    expect(done).toEqual(['Bob']);

    recording.resume(paused);
    await ada;
    expect(done).toEqual(['Bob', 'Ada']);
    expect(recording.paused).toEqual([]);
  });

  it('gives a point that is already paused to the next test that waits for one', async () => {
    const recording = new RecordingDebugger();
    recording.pauseAt(() => true);
    const point = recording.handle('Workflow').point({ name: 'start', values: {} });
    await settle();
    const paused = await recording.nextPause();
    expect(paused.name).toBe('start');
    recording.resume();
    await point;
  });

  it('lets every paused point go on, and pauses no more, when it stops', async () => {
    const recording = new RecordingDebugger();
    const debug = recording.handle('Workflow');
    recording.pauseAt(() => true);
    const first = debug.point({ name: 'start', values: {} });
    const second = debug.point({ name: 'step', values: {} });
    await settle();
    expect(recording.paused).toHaveLength(2);

    await recording.stop();
    await Promise.all([first, second]);
    await debug.point({ name: 'end', values: {} });
    expect(recording.paused).toEqual([]);
    expect(recording.stops).toBe(1);
  });

  it('keeps the services it starts for', async () => {
    const recording = new RecordingDebugger();
    const service = { places: [] } as unknown as DebugService;
    await recording.start(service);
    expect(recording.services).toEqual([service]);
  });

  it('gives handles that are off, which still record, when created with false', async () => {
    const recording = new RecordingDebugger(false);
    const debug = recording.forComponent({ type: 'Workflow', id: 'greet', package: { name: '@tessere/workflow' } });
    expect(debug.enabled).toBe(false);
    await debug.point({ name: 'start', values: {} });
    expect(recording.points[0]?.component).toEqual({
      type: 'Workflow',
      id: 'greet',
      package: { name: '@tessere/workflow' },
    });
  });

  it('keeps the timeouts it is asked for, and gives a signal that aborts after them', async () => {
    const recording = new RecordingDebugger();
    const signal = recording.handle('Agent', 'support').timeout(5);
    expect(recording.timeouts).toEqual([5]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signal.aborted).toBe(true);
  });

  it('gives handles that report what NOOP_DEBUGGER would ignore', async () => {
    const recording = new RecordingDebugger();
    await NOOP_DEBUGGER.point({ name: 'start', values: {} });
    await recording.handle('Workflow').point({ name: 'start', values: {} });
    expect(recording.points).toHaveLength(1);
  });
});
