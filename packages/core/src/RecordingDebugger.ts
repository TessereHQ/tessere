import { AsyncLocalStorage } from 'node:async_hooks';
import type { DebugComponent, DebugFrame, DebugPoint, DebugService, IDebugger, IDebuggerProvider } from './Debugger';
import type { SourceLocation } from './ServiceModel';

/** A frame as `RecordingDebugger` keeps it. */
export type RecordedDebugFrame = {
  readonly name: string;
  readonly source: SourceLocation | undefined;
  readonly concurrent: boolean;
  /** The component whose handle opened it. */
  readonly component: DebugComponent;
  /** The frame that holds it. Undefined for the first frame of an execution. */
  readonly parent: RecordedDebugFrame | undefined;
  /** The thread it runs on, numbered from 1 in the order threads start. */
  readonly threadId: number;
  /**
   * The name of its thread: for the first frame of an execution, its `thread`,
   * or else its name; for a concurrent frame, the name of the thread that
   * holds it and its own, as `GET /greet › DataStep(rates)`.
   */
  readonly threadName: string;
  /** Whether its function has settled. */
  readonly ended: boolean;
};

/** A point as `RecordingDebugger` keeps it. */
export type RecordedDebugPoint = DebugPoint & {
  /** The component whose handle reported it. */
  readonly component: DebugComponent;
  /** The frame it is a point of. Undefined for a point reported outside any frame. */
  readonly frame: RecordedDebugFrame | undefined;
  /** The thread it was reported on, 0 outside any frame. */
  readonly threadId: number;
};

type MutableFrame = { -readonly [K in keyof RecordedDebugFrame]: RecordedDebugFrame[K] };

type Pause = { point: RecordedDebugPoint; resume: () => void };

/**
 * A debugger that keeps the frames and points it is given in memory, in
 * order, with their threads, for the tests of components, as
 * `RecordingTelemetry` keeps spans. The current frame follows the code across
 * `await`, as the debug session's does. It pauses at the points a test
 * chooses with `pauseAt`, until the test lets them go on with `resume`, so
 * that a test sees that a paused point holds its own execution and no other.
 * A component under test is given `handle(type, id)`, or a provider's handle
 * for each component.
 */
export class RecordingDebugger implements IDebuggerProvider {
  /** Every frame, in the order they opened. */
  readonly frames: RecordedDebugFrame[] = [];
  /** Every point, in the order they were reported. */
  readonly points: RecordedDebugPoint[] = [];
  /** The milliseconds of each timeout a handle was asked for, in order. */
  readonly timeouts: number[] = [];
  /** The services `start` was called for. */
  readonly services: DebugService[] = [];
  /** How many times `stop` was called. */
  stops = 0;

  private readonly storage = new AsyncLocalStorage<RecordedDebugFrame>();
  private readonly matchers: ((point: RecordedDebugPoint) => boolean)[] = [];
  private readonly pauses: Pause[] = [];
  private readonly waiters: ((point: RecordedDebugPoint) => void)[] = [];
  private threads = 0;

  /**
   * @param enabled False to give handles that are off, as outside debug mode:
   *   their `enabled` is false, but they still record what they are given, so
   *   that a test sees a component that builds its points outside debug mode.
   *   A component that follows the rule records nothing.
   */
  constructor(private readonly enabled = true) {}

  forComponent(component: DebugComponent): IDebugger {
    return {
      enabled: this.enabled,
      frame: (frame, fn) => this.frame(component, frame, fn),
      point: (point) => this.point(component, point),
      timeout: (ms) => {
        this.timeouts.push(ms);
        return AbortSignal.timeout(ms);
      },
    };
  }

  /** The handle of a component of a type, for the test of one component. */
  handle(type: string, id?: string): IDebugger {
    return this.forComponent({ type, id });
  }

  start(service: DebugService): Promise<void> {
    this.services.push(service);
    return Promise.resolve();
  }

  /** Lets every paused point go on, as the session does when the service stops. */
  stop(): Promise<void> {
    this.stops += 1;
    this.matchers.length = 0;
    this.resume();
    return Promise.resolve();
  }

  /** The points with a name, in the order they were reported. */
  named(name: string): RecordedDebugPoint[] {
    return this.points.filter((point) => point.name === name);
  }

  /** The frames held by a frame, in the order they opened. */
  childrenOf(frame: RecordedDebugFrame): RecordedDebugFrame[] {
    return this.frames.filter((candidate) => candidate.parent === frame);
  }

  /**
   * Each point as its name and the name of its frame, such as
   * `step Workflow(greet)`, in order, for a test that checks the order.
   */
  trace(): string[] {
    return this.points.map((point) => `${point.name} ${point.frame?.name ?? '-'}`);
  }

  /** Pauses at every point that `match` accepts from now on, until `resume` lets it go on. */
  pauseAt(match: (point: RecordedDebugPoint) => boolean): void {
    this.matchers.push(match);
  }

  /** The points paused now, in the order they paused. */
  get paused(): readonly RecordedDebugPoint[] {
    return this.pauses.map((pause) => pause.point);
  }

  /** Resolves with the first point paused now, or else with the next point to pause. */
  nextPause(): Promise<RecordedDebugPoint> {
    const [first] = this.pauses;
    if (first !== undefined) {
      return Promise.resolve(first.point);
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Lets a paused point go on, or every paused point without one. */
  resume(point?: RecordedDebugPoint): void {
    const resumed = this.pauses.filter((pause) => point === undefined || pause.point === point);
    for (const pause of resumed) {
      this.pauses.splice(this.pauses.indexOf(pause), 1);
      pause.resume();
    }
  }

  private async frame<T>(component: DebugComponent, frame: DebugFrame, fn: () => Promise<T>): Promise<T> {
    const parent = this.storage.getStore();
    const concurrent = frame.concurrent === true;
    let threadId: number;
    let threadName: string;
    if (parent === undefined) {
      threadId = ++this.threads;
      threadName = frame.thread ?? frame.name;
    } else if (concurrent) {
      threadId = ++this.threads;
      threadName = `${parent.threadName} › ${frame.name}`;
    } else {
      ({ threadId, threadName } = parent);
    }
    const record: MutableFrame = {
      name: frame.name,
      source: frame.source,
      concurrent,
      component,
      parent,
      threadId,
      threadName,
      ended: false,
    };
    this.frames.push(record);
    try {
      return await this.storage.run(record, fn);
    } finally {
      record.ended = true;
    }
  }

  private point(component: DebugComponent, point: DebugPoint): Promise<void> {
    const frame = this.storage.getStore();
    const record: RecordedDebugPoint = { ...point, component, frame, threadId: frame?.threadId ?? 0 };
    this.points.push(record);
    if (!this.matchers.some((match) => match(record))) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.pauses.push({
        point: record,
        resume: () => {
          resolve();
        },
      });
      for (const waiter of this.waiters.splice(0)) {
        waiter(record);
      }
    });
  }
}
