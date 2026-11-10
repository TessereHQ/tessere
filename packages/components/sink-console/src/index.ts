import type { ILogSink, LogRecord } from '@tessere/core';

export type ConsoleSinkOutput = 'stdout' | 'stderr';
export type ConsoleSinkFormat = 'json' | 'pretty';

function pretty({
  timestamp,
  level,
  message,
  event,
  context,
}: LogRecord): string {
  const ids = Object.entries(context)
    .map(([name, value]) => `${name}=${value}`)
    .join(' ');
  const details = event === undefined ? '' : ` ${JSON.stringify(event)}`;
  return `${timestamp} ${level.padEnd(5)} ${message}${ids === '' ? '' : ` (${ids})`}${details}`;
}

/** Writes log records to the process's stdout or stderr. */
export class ConsoleSink implements ILogSink {
  private readonly output: ConsoleSinkOutput;
  private readonly format: ConsoleSinkFormat;
  private readonly enabled: boolean;

  /**
   * @param enabled Undefined for true.
   * @param output Undefined for stdout.
   * @param format `json` writes one JSON object per line. Undefined for json.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    enabled: boolean | undefined,
    output: ConsoleSinkOutput | undefined,
    format: ConsoleSinkFormat | undefined,
  ) {
    this.enabled = enabled ?? true;
    this.output = output ?? 'stdout';
    this.format = format ?? 'json';
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  write(records: readonly LogRecord[]): Promise<void> {
    if (!this.enabled || records.length === 0) return Promise.resolve();
    const text = records
      .map((record) =>
        this.format === 'json' ? JSON.stringify(record) : pretty(record),
      )
      .join('\n');
    const stream = this.output === 'stdout' ? process.stdout : process.stderr;
    return new Promise((resolve, reject) => {
      stream.write(`${text}\n`, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }
}
