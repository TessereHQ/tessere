import type { Runtime, ScriptOptions, StartResult, Worker } from '@tessere/runtime';

// A service on several workers: the primary, the process `tessere run`
// started, which starts the workers, restarts one that crashes and stops
// them all; and what a worker does, which runs the whole service. Each
// worker's listeners listen as they do in a service of one process, and the
// cluster module of Node.js shares their ports between the workers.

/** What the primary and its workers say to each other, over the cluster's channel. */
export type WorkerMessage = { tessere: 'started' } | { tessere: 'failed'; error: string } | { tessere: 'stop' };

// Whether a message from the channel is one of ours, of a kind.
function isMessage<K extends WorkerMessage['tessere']>(
  message: unknown,
  kind: K,
): message is Extract<WorkerMessage, { tessere: K }> {
  return typeof message === 'object' && message !== null && (message as { tessere?: unknown }).tessere === kind;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The process of a worker, as its primary sees it. */
export interface IWorkerProcess {
  /** Sends the worker a message, unless its channel has closed. */
  send(message: WorkerMessage): void;
  /** Calls `listener` with each message the worker sends. */
  onMessage(listener: (message: unknown) => void): void;
  /** Calls `listener` when the process has exited, with its code, or the signal that ended it. */
  onExit(listener: (code: number | null, signal: string | null) => void): void;
}

/** Starts the process of a worker, with its number and the count. */
export type ForkWorker = (worker: Worker) => IWorkerProcess;

/** The system log, which the primary writes what happens to its workers to. */
export type SystemLog = Runtime['log'];

export type PrimaryOptions = {
  /** How many workers run the service. */
  count: number;
  fork: ForkWorker;
  log: SystemLog;
  /** How many crashes within `crashWindow` stop the service. 5 if not given. */
  crashLimit?: number;
  /** The milliseconds within which `crashLimit` crashes stop the service. 60000 if not given. */
  crashWindow?: number;
  /** The time now, in milliseconds since the Unix epoch. `Date.now` if not given. */
  now?: () => number;
};

// How a process ended, for the log and for an error.
function howItExited(code: number | null, signal: string | null): string {
  return signal === null ? `it exited with code ${String(code)}` : `it was ended by ${signal}`;
}

// The process of a worker, whether it has said it started, and when it has
// exited.
type Running = {
  child: IWorkerProcess;
  started: boolean;
  exited: boolean;
  done: Promise<void>;
};

/**
 * The primary of a service that runs on several workers: it starts the
 * workers, each with its number, restarts one that crashes with the same
 * number, and stops them all.
 *
 * A worker that exits while the service runs, other than because the primary
 * stopped it, has crashed: the primary writes an error to the system log and
 * starts a new worker with its number, so that a new first worker runs the
 * listeners that run in one worker only again. When workers crash
 * `crashLimit` times within `crashWindow`, counting a new worker that can't
 * start, the primary stops the others, and `failed` resolves: a service that
 * keeps crashing is the orchestrator's to restart.
 */
export class Primary {
  /**
   * Resolves, once the primary has stopped every worker, when workers
   * crashed too often, with an error that says so. It never resolves
   * otherwise.
   */
  readonly failed: Promise<Error>;
  private readonly count: number;
  private readonly fork: ForkWorker;
  private readonly log: SystemLog;
  private readonly crashLimit: number;
  private readonly crashWindow: number;
  private readonly now: () => number;
  // The process of each worker, by its number: the last one started.
  private readonly running = new Map<number, Running>();
  private stopping = false;
  // When workers crashed, within the last crash window.
  private crashes: number[] = [];
  private fail: (error: Error) => void = () => undefined;

  constructor(options: PrimaryOptions) {
    this.count = options.count;
    this.fork = options.fork;
    this.log = options.log;
    this.crashLimit = options.crashLimit ?? 5;
    this.crashWindow = options.crashWindow ?? 60_000;
    this.now = options.now ?? Date.now;
    this.failed = new Promise((resolve) => {
      this.fail = resolve;
    });
  }

  /**
   * Starts every worker, and resolves once each has said it started. If one
   * can't start, the primary stops the others, and then rejects.
   *
   * @throws Error naming the worker that could not start, and why.
   */
  async start(): Promise<void> {
    const starting = Array.from({ length: this.count }, (_, index) => this.launch(index + 1));
    try {
      await Promise.all(starting);
    } catch (error) {
      await this.stop();
      throw error;
    }
    this.log.info('The service started', { workers: this.count });
  }

  /**
   * Tells every worker to stop, which lets the requests in progress finish,
   * and resolves once each has exited.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    const running = [...this.running.values()];
    for (const { child, exited } of running) {
      if (!exited) {
        child.send({ tessere: 'stop' });
      }
    }
    await Promise.all(running.map(({ done }) => done));
    this.log.info('The workers stopped', { workers: this.count });
  }

  // Starts the process of a worker, which resolves once it says it started,
  // and rejects if it exits before, with what it said was wrong, if anything.
  private launch(number: number): Promise<void> {
    const child = this.fork({ number, count: this.count });
    let ended: () => void = () => undefined;
    const running: Running = {
      child,
      started: false,
      exited: false,
      done: new Promise((resolve) => {
        ended = resolve;
      }),
    };
    this.running.set(number, running);
    return new Promise((resolve, reject) => {
      let failure: string | undefined;
      child.onMessage((message) => {
        if (isMessage(message, 'started')) {
          running.started = true;
          resolve();
        } else if (isMessage(message, 'failed')) {
          failure = message.error;
        }
      });
      child.onExit((code, signal) => {
        running.exited = true;
        ended();
        if (!running.started) {
          reject(new Error(`Worker ${String(number)} could not start: ${failure ?? howItExited(code, signal)}`));
        } else if (!this.stopping) {
          this.crashed(number, howItExited(code, signal));
        }
      });
    });
  }

  // A worker crashed: start another with its number, unless workers crash
  // too often, which stops the service.
  private crashed(number: number, how: string): void {
    this.log.error('A worker crashed', { worker: number, exit: how });
    const now = this.now();
    this.crashes = [...this.crashes.filter((time) => now - time < this.crashWindow), now];
    if (this.crashes.length >= this.crashLimit) {
      const error = new Error(
        `Workers crashed ${String(this.crashLimit)} times within ${String(this.crashWindow)} milliseconds, so the service stops`,
      );
      this.log.error('The workers keep crashing, so the service stops', {
        crashes: this.crashLimit,
        within: this.crashWindow,
      });
      void this.stop().then(() => {
        this.fail(error);
      });
      return;
    }
    this.launch(number).then(
      () => {
        this.log.info('A worker restarted', { worker: number });
      },
      (error: unknown) => {
        if (!this.stopping) {
          this.crashed(number, messageOf(error));
        }
      },
    );
  }
}

/** The channel of a worker to its primary: in a worker of the cluster module, its process's own. */
export interface IPrimaryChannel {
  /** Sends the primary a message, and resolves once it is sent. */
  send(message: WorkerMessage): Promise<void>;
  /** Calls `listener` with each message the primary sends. */
  onMessage(listener: (message: unknown) => void): void;
  /** Closes the channel, so that the process can end. */
  disconnect(): void;
}

// Signals reach a worker too, such as Ctrl+C in a terminal, which signals
// every process of the command. The primary stops every worker once.
function ignoreSignal(): void {
  // A worker stops when its primary says so.
}

/**
 * Runs a service as a worker that the primary of `tessere run` started:
 * starts it as that worker, tells the primary that it started, or why it
 * couldn't, and stops it when the primary says so. It doesn't report the
 * script's diagnostics, which the primary did, and leaves signals to the
 * primary. It resolves with the worker's exit code, once the service has
 * stopped and the channel is closed.
 */
export async function runWorker(
  runtime: Runtime,
  script: string,
  options: ScriptOptions,
  worker: Worker,
  channel: IPrimaryChannel,
): Promise<number> {
  // The primary may say stop before the service has started.
  const stopped = new Promise<void>((resolve) => {
    channel.onMessage((message) => {
      if (isMessage(message, 'stop')) {
        resolve();
      }
    });
  });
  process.on('SIGINT', ignoreSignal);
  process.on('SIGTERM', ignoreSignal);
  try {
    let result: StartResult;
    try {
      result = await runtime.start(script, { ...options, worker });
    } catch (error) {
      await channel.send({ tessere: 'failed', error: messageOf(error) });
      return 1;
    }
    if (result.project === null) {
      const errors = result.diagnostics.filter(({ severity }) => severity === 'error').map(String);
      await channel.send({ tessere: 'failed', error: `The script has errors: ${errors.join('; ')}` });
      return 1;
    }
    await channel.send({ tessere: 'started' });
    await stopped;
    return 0;
  } finally {
    await runtime.close();
    process.off('SIGINT', ignoreSignal);
    process.off('SIGTERM', ignoreSignal);
    channel.disconnect();
  }
}
