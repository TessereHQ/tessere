import type { ILogSink, LogEntry, LogRecord } from '@tessere/core';

export type ConsoleSinkOutput = 'stdout' | 'stderr';
export type ConsoleSinkFormat = 'json' | 'pretty';

// One line for people. The stream is shown, since a sink can receive both,
// as the system log's sinks do until a script configures its app log. What
// ties the record to the code that wrote it is shown with the names a layout
// reads, such as `workflow.stepId` or `session.tenant`.
function pretty({ timestamp, level, stream, message, event, component, session, workflow }: LogRecord): string {
  const attributes = Object.entries(session ?? {}).map(([name, value]): [string, unknown] => [
    `session.${name}`,
    value,
  ]);
  const ids = Object.entries({
    component,
    ...Object.fromEntries(attributes),
    'workflow.id': workflow?.id,
    'workflow.stepId': workflow?.stepId,
  })
    .flatMap(([name, value]) =>
      value === undefined ? [] : [`${name}=${typeof value === 'string' ? value : JSON.stringify(value)}`],
    )
    .join(' ');
  const details = event === undefined ? '' : ` ${JSON.stringify(event)}`;
  return `${timestamp} ${level.padEnd(5)} ${stream.padEnd(6)} ${message}${ids === '' ? '' : ` (${ids})`}${details}`;
}

/** Writes log records to the process's stdout or stderr. */
export class ConsoleSink implements ILogSink {
  private readonly output: ConsoleSinkOutput;
  private readonly format: ConsoleSinkFormat;
  private readonly enabled: boolean;

  /**
   * @param enabled Undefined for true.
   * @param output Undefined for stdout.
   * @param format `json` writes what the layout gives for each record, as one
   *   JSON object per line, and `pretty` one line for people, from the record
   *   itself (LOG-033). Undefined for json.
   */
  constructor(
    private readonly description: string | undefined,
    enabled: boolean | undefined,
    output: ConsoleSinkOutput | undefined,
    format: ConsoleSinkFormat | undefined,
  ) {
    this.enabled = enabled ?? true;
    this.output = output ?? 'stdout';
    this.format = format ?? 'json';
  }

  getDescription(): string | undefined {
    return this.description;
  }

  write(entries: readonly LogEntry[]): Promise<void> {
    if (!this.enabled || entries.length === 0) {
      return Promise.resolve();
    }
    const text = entries
      .map(({ record, output }) => (this.format === 'json' ? JSON.stringify(output) : pretty(record)))
      .join('\n');
    const stream = this.output === 'stdout' ? process.stdout : process.stderr;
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
