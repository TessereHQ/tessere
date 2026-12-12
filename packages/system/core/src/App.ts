import type { ListenerContext } from './Listener';
import type { IRoot } from './Service';

/**
 * Where a run of an app writes: its standard output or its standard error.
 * Node.js's `process.stdout` and `process.stderr` are such streams, and so is
 * one that a test keeps what is written to.
 */
export type TextStream = {
  /** Writes text as it is, line breaks included. */
  write(text: string): unknown;
  /**
   * Whether the stream is a terminal, which shows color. Undefined for one
   * that isn't, such as a file or a pipe.
   */
  readonly isTTY?: boolean | undefined;
};

/** One run of an app: its command line, and where it writes (CORE-052). */
export type Invocation = {
  /**
   * The arguments that follow the app's command, as a shell splits them,
   * such as `['quote', '--country', 'NL']`.
   */
  readonly args: readonly string[];
  /** Where the app writes its results. */
  readonly stdout: TextStream;
  /** Where the app writes its errors and its help after a mistake. */
  readonly stderr: TextStream;
};

/**
 * The root of a script that describes a command-line app: the instance the
 * runtime runs once for each command line (CORE-038, CORE-052).
 */
export interface IApp extends IRoot {
  /**
   * Runs one command line: reads it, runs the command it names, and writes
   * what the command gives.
   *
   * @param context What a listener would be started with (LSN-001): the
   *   workflow resolver, the config, and the starter of the run's execution.
   * @returns The exit code of the run, from 0 to 255.
   */
  run(context: ListenerContext, invocation: Invocation): Promise<number>;
}

/** Whether a value, such as the root of a script, is an app. */
export function isApp(value: unknown): value is IApp {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const app = value as Partial<IApp>;
  return typeof app.run === 'function' && typeof app.getWorkflow === 'function' && typeof app.getConfig === 'function';
}
