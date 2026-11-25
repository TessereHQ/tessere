import { Console as NodeConsole } from 'node:console';
import chalk, { chalkStderr, type ChalkInstance } from 'chalk';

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
  /**
   * Creates a new Console instance.
   * @param isQuiet - When true, suppresses all output except errors. Defaults
   * to false.
   * @param isColor - When false, color tags are removed. Defaults to true.
   * @param colorMap - The color of each tag, on both streams. Defaults to the
   * standard tags.
   */
  constructor(
    protected isQuiet = false,
    protected isColor = true,
    protected colorMap?: ColorMap,
  ) {}

  /**
   * Writes a result to stdout.
   * Output is suppressed when quiet mode is enabled.
   * @param args - Values to write to the console.
   */
  public write(...args: unknown[]): void {
    if (this.isQuiet) {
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

    stderrConsole.info(...this.render(args, stderr));
  }

  /**
   * Writes an error to stderr, even in quiet mode: a failure is never silent.
   * @param args - Values to write to the console.
   */
  public writeError(...args: unknown[]): void {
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

    console.dir(o, { depth: null, colors: this.isColor });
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
