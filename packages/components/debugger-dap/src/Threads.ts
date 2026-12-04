import type { DebugPoint, SourceLocation } from '@tessere/core';

/** The last point a frame reached, with what it exposes, its error included. */
export type Reached = {
  readonly point: DebugPoint;
  readonly values: Readonly<Record<string, unknown>>;
};

/** A frame of an execution, as the session keeps it while its function runs. */
export type Frame = {
  readonly name: string;
  /** The definition it runs. */
  readonly source: SourceLocation | undefined;
  /** The frame that holds it, on its thread or, for a frame that starts one, on another. */
  readonly parent: Frame | undefined;
  readonly thread: Thread;
  reached: Reached | undefined;
};

/**
 * How a thread steps (section 4 of the proposal): over, to the next point of
 * the frame it was at or of one that holds it; into, to its next point; out,
 * to the next point of a frame that holds the one it was at.
 */
export type Step = { readonly mode: 'over' | 'into' | 'out'; readonly from: Frame | undefined };

/** Why a thread paused, as a `stopped` event says it. */
export type Stop = {
  readonly reason: 'breakpoint' | 'step' | 'exception' | 'pause';
  readonly description?: string | undefined;
  readonly text?: string | undefined;
  readonly hitBreakpointIds?: readonly number[] | undefined;
};

/** A thread that is paused: at which frame, why, and how it goes on. */
export type Pause = {
  readonly frame: Frame;
  readonly stop: Stop;
  /** The failure its point reported, if any. */
  readonly error: unknown;
  readonly resume: () => void;
};

/** Whether a thread that steps pauses at a point of a frame. */
export function stepsTo(step: Step, frame: Frame): boolean {
  if (step.mode === 'into' || step.from === undefined) {
    return true;
  }
  for (let holder = step.mode === 'over' ? step.from : step.from.parent; holder !== undefined; holder = holder.parent) {
    if (holder === frame) {
      return true;
    }
  }
  return false;
}

/**
 * A timeout of Tessere's own (DBG-016): a signal that aborts after its
 * milliseconds of an execution's time, not counting the time the execution
 * spends paused. As `AbortSignal.timeout`'s, its timer doesn't keep the
 * process alive.
 */
export class Timeout {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private started = 0;
  private remaining: number;

  /**
   * @param held Whether its execution is paused now, so that it starts
   *   counting only once it goes on.
   * @param done Called once it aborts.
   */
  constructor(
    ms: number,
    held: boolean,
    private readonly done: () => void,
  ) {
    this.remaining = ms;
    if (!held) {
      this.release();
    }
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Stops counting, while its execution is paused. */
  hold(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.remaining -= performance.now() - this.started;
    }
  }

  /** Counts again, once its execution goes on. */
  release(): void {
    if (this.timer !== undefined || this.controller.signal.aborted) {
      return;
    }
    this.started = performance.now();
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
        this.done();
      },
      Math.max(0, this.remaining),
    );
    this.timer.unref();
  }
}

/**
 * The threads of one execution (EXC-003), which share its timeouts: they
 * don't count while any of its threads is paused.
 */
export class Run {
  private paused = 0;
  private readonly timeouts = new Set<Timeout>();

  /** A timeout of the execution, of `ms` milliseconds of its time. */
  timeout(ms: number): AbortSignal {
    const timeout: Timeout = new Timeout(ms, this.paused > 0, () => this.timeouts.delete(timeout));
    this.timeouts.add(timeout);
    return timeout.signal;
  }

  /** One of its threads paused. */
  pause(): void {
    this.paused += 1;
    if (this.paused === 1) {
      for (const timeout of this.timeouts) {
        timeout.hold();
      }
    }
  }

  /** One of its threads went on. */
  resume(): void {
    this.paused -= 1;
    if (this.paused === 0) {
      for (const timeout of this.timeouts) {
        timeout.release();
      }
    }
  }

  /**
   * Lets go of its timeouts once the execution's first frame has ended: they
   * count on, to the end, unpaused.
   */
  end(): void {
    for (const timeout of this.timeouts) {
      timeout.release();
    }
    this.timeouts.clear();
  }
}

/** A thread: the first frame of an execution, or one that runs alongside its siblings, and the frames it opens. */
export class Thread {
  /** How it steps, once it goes on. Undefined to run to a breakpoint. */
  step: Step | undefined;
  /** Whether a debugger asked it to pause at its next point. */
  pauseRequested = false;
  /** Where it is paused, if it is. */
  paused: Pause | undefined;
  /** The ids its frames have in the debugger while it is paused. */
  readonly frameIds = new Map<Frame, number>();

  constructor(
    readonly id: number,
    readonly name: string,
    /** The thread that started it, for a frame that runs alongside its siblings. */
    readonly parent: Thread | undefined,
    readonly run: Run,
  ) {}
}
