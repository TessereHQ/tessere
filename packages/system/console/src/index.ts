import { Console as NodeConsole } from 'node:console';
import { formatWithOptions, inspect } from 'node:util';
import chalk, { Chalk, chalkStderr, type ChalkInstance } from 'chalk';

type ColorFn = (text: string) => string;
type ColorMap = Record<string, ColorFn>;

function colorsFrom(colors: ChalkInstance): ColorMap {
  return {
    command: colors.green,
    highlight: colors.yellow,
    muted: colors.gray,
    error: colors.bgRed.whiteBright,
    warning: colors.bgYellow.black,
    info: colors.bgBlue.whiteBright,
    success: colors.bgGreen.whiteBright,
  };
}

type Stream = {
  /** Says whether the stream can show color. */
  chalk: ChalkInstance;
  defaultColors: ColorMap;
};

// Each stream can be a terminal or not independently of the other, so each has
// its own colors: redirecting stderr to a file must not put color codes in it.
const stdout: Stream = { chalk, defaultColors: colorsFrom(chalk) };
const stderr: Stream = {
  chalk: chalkStderr,
  defaultColors: colorsFrom(chalkStderr),
};

/**
 * A stream of text that a console can be given to write to, in place of the
 * process's own (CONS-014): `process.stdout` is one, and so is an object
 * that keeps what is written, as a test's does.
 */
export type ConsoleStream = {
  /** Writes text as it is, line breaks included. */
  write(text: string): unknown;
  /** Whether the stream is a terminal, which can show color. */
  readonly isTTY?: boolean | undefined;
};

/** The streams a console writes to: results to `stdout`, the rest to `stderr`. */
export type ConsoleStreams = {
  readonly stdout: ConsoleStream;
  readonly stderr: ConsoleStream;
};

// A stream a console was given, with the colors it can show: those that the
// process's own stream of the same name can, if it is a terminal, and none
// otherwise.
type OwnStream = Stream & { target: ConsoleStream };

function ownStream(target: ConsoleStream, colors: ChalkInstance): OwnStream {
  const own = new Chalk({ level: target.isTTY === true ? colors.level : 0 });
  return { target, chalk: own, defaultColors: colorsFrom(own) };
}

// The global console's info() writes to stdout, so logs need their own. Color
// comes from tags alone: left to itself, it would color numbers and objects on
// a terminal, even when color is turned off.
const stderrConsole = new NodeConsole({
  stdout: process.stderr,
  stderr: process.stderr,
  colorMode: false,
});

/**
 * A wrapper around the native console that supports color tags and quiet mode.
 * Results go to stdout; logs, progress and errors go to stderr, so that the
 * output of a command can be piped without them.
 */
export default class Console {
  // The streams the console was given, if any, in place of the process's.
  private readonly own: { stdout: OwnStream; stderr: OwnStream } | undefined;

  /**
   * Creates a new Console instance.
   * @param isQuiet - When true, suppresses all output except errors. Defaults
   * to false.
   * @param isColor - When false, color tags are removed. Defaults to true.
   * @param colorMap - The color of each tag, on both streams. Defaults to the
   * standard tags.
   * @param streams - The streams to write to. Defaults to the process's
   * stdout and stderr.
   */
  constructor(
    protected isQuiet = false,
    protected isColor = true,
    protected colorMap?: ColorMap,
    streams?: ConsoleStreams,
  ) {
    this.own =
      streams === undefined
        ? undefined
        : { stdout: ownStream(streams.stdout, chalk), stderr: ownStream(streams.stderr, chalkStderr) };
  }

  /**
   * Writes a result to stdout.
   * Output is suppressed when quiet mode is enabled.
   * @param args - Values to write to the console.
   */
  public write(...args: unknown[]): void {
    if (this.isQuiet) {
      return;
    }

    if (this.own !== undefined) {
      this.writeTo(this.own.stdout, args);
      return;
    }
    console.info(...this.render(args, stdout));
  }

  /**
   * Writes logs, progress or other text that is not a result to stderr.
   * Output is suppressed when quiet mode is enabled.
   * @param args - Values to write to the console.
   */
  public writeLog(...args: unknown[]): void {
    if (this.isQuiet) {
      return;
    }

    if (this.own !== undefined) {
      this.writeTo(this.own.stderr, args);
      return;
    }
    stderrConsole.info(...this.render(args, stderr));
  }

  /**
   * Writes an error to stderr, even in quiet mode: a failure is never silent.
   * @param args - Values to write to the console.
   */
  public writeError(...args: unknown[]): void {
    if (this.own !== undefined) {
      this.writeTo(this.own.stderr, args);
      return;
    }
    console.error(...this.render(args, stderr));
  }

  /**
   * Dumps an object to the console with full depth and colors.
   * Useful for debugging complex nested structures.
   * Output is suppressed when quiet mode is enabled.
   * @param o - The object to dump.
   */
  public dump(o: unknown): void {
    if (this.isQuiet) {
      return;
    }

    if (this.own !== undefined) {
      const colors = this.isColor && this.own.stdout.chalk.level > 0;
      this.own.stdout.target.write(`${inspect(o, { depth: null, colors })}\n`);
      return;
    }
    console.dir(o, { depth: null, colors: this.isColor });
  }

  // Writes a line to a stream the console was given, as the native console
  // would: the values, tags rendered, separated by spaces, and a line break.
  // Color comes from tags alone, as on stderr.
  private writeTo(stream: OwnStream, args: unknown[]): void {
    stream.target.write(`${formatWithOptions({ colors: false }, ...this.render(args, stream))}\n`);
  }

  private render(args: unknown[], stream: Stream): unknown[] {
    const colors = this.colorMap ?? stream.defaultColors;
    const useColor = this.isColor && stream.chalk.level > 0;
    return args.map((arg) => (typeof arg === 'string' ? this.renderTags(arg, colors, useColor) : arg));
  }

  // Replaces tags with colored text or, when color is off or the stream cannot
  // show it, with clear text.
  private renderTags(text: string, colors: ColorMap, useColor: boolean): string {
    let result = text;
    for (const [tag, colorFn] of Object.entries(colors)) {
      const regex = new RegExp(`<${tag}>(.*?)</${tag}>`, 'g');
      result = result.replace(regex, (_, content: string) => (useColor ? colorFn(content) : content));
    }
    return result;
  }
}

// Named export for better tree-shaking and compatibility
export { Console };
