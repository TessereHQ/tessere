import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { start } from './Process';
import type { Started } from './Process';

// Launching a script for debugging: the distribution's command runs, such as
// `tessere debug`, what it writes goes to a terminal of its own, and the
// launch goes on once its debug session listens. Nothing here uses VS Code,
// so that it can be tested with a command of the test's own.

/** How long the command may take to build the service and listen. */
export const LISTEN_TIMEOUT = 120_000;

/**
 * How long a connection to a port that Docker publishes must stay open for
 * the session to count as listening: Docker accepts a connection to it
 * before the session in the container listens, and closes it once it finds
 * nothing behind it.
 */
export const PUBLISHED_SETTLE = 500;

// The most of what the command wrote that an error repeats.
const KEPT = 4_000;

export type LaunchOptions = {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** Where the session is to listen. */
  readonly host: string;
  readonly port: number;
  /** Takes what the command writes, as it writes it. */
  readonly output: (text: string) => void;
  /** Milliseconds to wait for the session to listen. `LISTEN_TIMEOUT` if not given. */
  readonly timeout?: number;
  /**
   * Milliseconds that a connection must stay open for the session to count
   * as listening, as for a port that Docker publishes (`PUBLISHED_SETTLE`).
   * None if not given: the port accepting a connection is enough.
   */
  readonly settle?: number;
  /** The command, as what the launch says names it: `tessere debug` if not given. */
  readonly title?: string;
};

/** A command that a launch runs. */
export type Launched = {
  /** Resolves once its session accepts connections, and rejects if it ends first, or takes too long. */
  readonly listening: Promise<void>;
  /** Resolves once the command has ended, with its exit code, null if a signal ended it. */
  readonly ended: Promise<number | null>;
  /** Stops the command, if it still runs, as Ctrl+C would. */
  stop(): void;
};

// Whether a port accepts a connection, and keeps it open for `settle`
// milliseconds, after which it is closed: a debug session takes a connection
// as its debugger only once it asks something.
function accepts(host: string, port: number, settle: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, host);
    let timer: NodeJS.Timeout | undefined;
    const done = (accepted: boolean): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(accepted);
    };
    socket.once('connect', () => {
      if (settle <= 0) {
        done(true);
        return;
      }
      // What comes is read and dropped, so that a close is seen.
      socket.resume();
      timer = setTimeout(() => {
        done(true);
      }, settle);
    });
    socket.once('error', () => {
      done(false);
    });
    socket.once('close', () => {
      done(false);
    });
  });
}

/**
 * What a launch's terminal shows: what the command writes, with the line
 * ends a terminal wants, kept until the terminal opens, and how it ended.
 * Ctrl+C in the terminal stops the command.
 */
export class LaunchOutput {
  private readonly pending: string[] = [];
  private opened = false;
  private finished = false;

  /**
   * @param show Shows text in the terminal, once it is open.
   * @param stop Stops the command.
   * @param title The command, as the terminal names it when it ends.
   */
  constructor(
    private readonly show: (text: string) => void,
    private readonly stop: () => void,
    private readonly title = 'tessere debug',
  ) {}

  /** Whether the command has ended. */
  get ended(): boolean {
    return this.finished;
  }

  /** The terminal has opened: what was written before shows. */
  open(): void {
    this.opened = true;
    for (const text of this.pending.splice(0)) {
      this.show(text);
    }
  }

  /** Shows what the command wrote. */
  write(text: string): void {
    const shown = text.replace(/\r?\n/g, '\r\n');
    if (this.opened) {
      this.show(shown);
    } else {
      this.pending.push(shown);
    }
  }

  /** Takes what is typed in the terminal. */
  input(data: string): void {
    if (data === '\x03') {
      this.stop();
    }
  }

  /** The command has ended, with its exit code, null if a signal ended it. */
  end(code: number | null): void {
    this.finished = true;
    this.write(
      `\n${code === null ? `${this.title} was stopped` : `${this.title} ended with exit code ${String(code)}`}\n`,
    );
  }
}

/**
 * Stops a launched command once its debugging has ended, unless it ends by
 * itself within `grace` milliseconds, as it does when the session stops
 * the service.
 */
export async function stopAfter(launched: Launched, grace: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    launched.ended,
    new Promise((resolve) => {
      timer = setTimeout(resolve, grace);
    }),
  ]);
  clearTimeout(timer);
  launched.stop();
}

/** Runs `command` with `args`, and waits for the debug session it starts. */
export function launch(command: string, args: readonly string[], options: LaunchOptions): Launched {
  const title = options.title ?? 'tessere debug';
  let written = '';
  const write = (chunk: string): void => {
    written = (written + chunk).slice(-KEPT);
    options.output(chunk);
  };

  let child: Started;
  try {
    child = start(command, args, { cwd: options.cwd, env: { ...options.env } });
  } catch (error) {
    const failed = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    return { listening: failed, ended: failed.catch(() => null), stop: () => undefined };
  }
  child.stdout.setEncoding('utf8').on('data', write);
  child.stderr.setEncoding('utf8').on('data', write);

  // Kept in an object, which the handlers below change, so that the checks
  // of it are read when they run.
  const state = { running: true };
  const ended = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      state.running = false;
      write(`${error.message}\n`);
      resolve(null);
    });
    child.once('close', (code) => {
      state.running = false;
      resolve(code);
    });
  });

  const listening = (async () => {
    const deadline = Date.now() + (options.timeout ?? LISTEN_TIMEOUT);
    for (;;) {
      if (!state.running) {
        const code = await ended;
        const output = written.trim();
        throw new Error(
          `${title} ended before its debug session listened${code === null ? '' : `, with exit code ${String(code)}`}${output === '' ? '' : `: ${output}`}`,
        );
      }
      if (await accepts(options.host, options.port, options.settle ?? 0)) {
        return;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `${title} didn't listen on ${options.host}:${String(options.port)} within ${String(Math.round((options.timeout ?? LISTEN_TIMEOUT) / 1000))} seconds`,
        );
      }
      await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 100))]);
    }
  })();

  return {
    listening,
    ended,
    stop() {
      if (!state.running || child.pid === undefined) {
        return;
      }
      // A batch file runs in cmd.exe, which passes no signal on: its tree
      // is ended.
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on(
          'error',
          () => undefined,
        );
      } else {
        child.kill('SIGINT');
      }
    },
  };
}
