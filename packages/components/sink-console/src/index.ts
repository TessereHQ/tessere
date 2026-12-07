import chalk, { Chalk, chalkStderr, type ChalkInstance } from 'chalk';
import type { ILogSink, LogEntry, LogRecord } from '@tessere/core';

export type ConsoleSinkOutput = 'stdout' | 'stderr';
export type ConsoleSinkFormat = 'auto' | 'json' | 'pretty';

const FORMATS: readonly string[] = ['auto', 'json', 'pretty'] satisfies ConsoleSinkFormat[];

function isFormat(name: string): name is ConsoleSinkFormat {
  return FORMATS.includes(name);
}

// The format a sink is given. A service definition can read it from an
// environment variable, which no manifest checks (CORE-024), so it is read as
// LOG_LEVEL is: in any case, and empty or missing for auto (SCON-006).
function formatOf(name: string | undefined): ConsoleSinkFormat {
  const format = (name ?? '').trim().toLowerCase();
  if (format === '') {
    return 'auto';
  }
  if (!isFormat(format)) {
    throw new Error(`'${String(name)}' is not a format of the console sink: auto, json or pretty`);
  }
  return format;
}

type Paint = (text: string) => string;

// The colors of a line for people (SCON-004). The level is colored by its
// severity and the message keeps the terminal's own color, so that the two
// stand out. Where the record comes from is in cyan, and the rest is dimmed.
// Dim, not gray: some themes, such as Solarized Dark, draw gray in the color
// of the background, while a terminal that cannot dim shows the text as it is.
// Chalk reads its level when a line is painted, so a palette follows what the
// stream can show, and paints nothing at level 0.
function paletteOf(colors: ChalkInstance) {
  const levels: Record<LogRecord['level'], Paint> = {
    TRACE: colors.dim,
    DEBUG: colors.blue,
    INFO: colors.green,
    WARN: colors.yellow,
    ERROR: colors.red,
    FATAL: colors.bgRed.whiteBright,
  };
  return { levels, time: colors.dim, stream: colors.dim, context: colors.cyan, event: colors.dim };
}

type Palette = ReturnType<typeof paletteOf>;

// One line for people. The stream is shown, since a sink can receive both,
// as the system log's sinks do until a script configures its app log. What
// ties the record to the code that wrote it is shown with the names a layout
// reads, such as `workflow.stepId` or `session.tenant`.
function pretty(
  { timestamp, level, stream, message, event, component, session, workflow }: LogRecord,
  palette: Palette,
): string {
  const attributes = Object.entries(session ?? {}).map(([name, value]): [string, unknown] => [
    `session.${name}`,
    value,
  ]);
  const ids = Object.entries({
    component,
    ...Object.fromEntries(attributes),
    'workflow.id': workflow?.id,
    'workflow.stepId': workflow?.stepId,
    'workflow.index': workflow?.index,
  })
    .flatMap(([name, value]) =>
      value === undefined ? [] : [`${name}=${typeof value === 'string' ? value : JSON.stringify(value)}`],
    )
    .join(' ');
  // The level is padded outside its color, so that FATAL's background
  // doesn't run on under the padding of a shorter name.
  const head = [
    palette.time(timestamp),
    `${palette.levels[level](level)}${' '.repeat(5 - level.length)}`,
    palette.stream(stream.padEnd(6)),
    message,
  ].join(' ');
  const context = ids === '' ? '' : ` ${palette.context(`(${ids})`)}`;
  const details = event === undefined ? '' : ` ${palette.event(JSON.stringify(event))}`;
  return `${head}${context}${details}`;
}

/** Writes log records to the process's stdout or stderr. */
export class ConsoleSink implements ILogSink {
  private readonly output: ConsoleSinkOutput;
  private readonly format: ConsoleSinkFormat;
  private readonly enabled: boolean;
  private readonly palette: Palette;

  /**
   * @param enabled Undefined for true.
   * @param output Undefined for stdout.
   * @param format `json` writes what the layout gives for each record, as one
   *   JSON object per line, `pretty` one line for people, from the record
   *   itself (LOG-033), and `auto` pretty when the stream is a terminal and
   *   json otherwise (SCON-005). In any case; undefined or empty for auto.
   * @param color Whether `pretty` lines are colored when the stream can show
   *   color. `json` lines never are (SCON-002). Undefined for true.
   * @throws Error if the format is not one of these.
   */
  constructor(
    private readonly description: string | undefined,
    enabled: boolean | undefined,
    output: ConsoleSinkOutput | undefined,
    format: ConsoleSinkFormat | undefined,
    color?: boolean,
  ) {
    this.enabled = enabled ?? true;
    this.output = output ?? 'stdout';
    this.format = formatOf(format);
    // Chalk tells whether a stream can show color, separately for stdout and
    // stderr, so that redirecting one of them doesn't put color codes in a
    // file (SCON-001).
    const colors = this.output === 'stdout' ? chalk : chalkStderr;
    this.palette = paletteOf((color ?? true) ? colors : new Chalk({ level: 0 }));
  }

  getDescription(): string | undefined {
    return this.description;
  }

  write(entries: readonly LogEntry[]): Promise<void> {
    if (!this.enabled || entries.length === 0) {
      return Promise.resolve();
    }
    const stream = this.output === 'stdout' ? process.stdout : process.stderr;
    // A person reads a terminal. A file, a pipe or a container's log is read
    // by programs (SCON-005).
    const json = this.format === 'json' || (this.format === 'auto' && !stream.isTTY);
    const text = entries
      .map(({ record, output }) => (json ? JSON.stringify(output) : pretty(record, this.palette)))
      .join('\n');
    return new Promise((resolve, reject) => {
      stream.write(`${text}\n`, (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }
}
