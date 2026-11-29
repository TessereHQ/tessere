import type { DiagLogger } from '@opentelemetry/api';
import { errorType } from '@tessere/core';

// How often one kind of failure is reported, at most.
const INTERVAL = 60_000;

// What tells one kind of failure from another: its type and its message,
// with the numbers in it left out, such as a count of spans or a port, so
// that failures that differ only in those are one kind.
function kindOf(type: string, message: string): string {
  return `${type} ${message.replace(/\d+/g, '#').slice(0, 200)}`;
}

function messageOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return String(error);
}

// What an operator needs of an error: its message, its code or status if the
// message doesn't give it, and what the collector answered, if it answered.
// Not its stack, whose frames are the SDK's.
function described(error: unknown): string {
  const message = messageOf(error);
  if (typeof error !== 'object' || error === null) {
    return message;
  }
  const { code, data } = error as { code?: unknown; data?: unknown };
  const status =
    (typeof code === 'string' || typeof code === 'number') && !message.includes(String(code)) ? ` (${code})` : '';
  const answer = typeof data === 'string' && data.trim() !== '' ? `: ${data.trim().slice(0, 500)}` : '';
  return `${message}${status}${answer}`;
}

/**
 * Reports what goes wrong with telemetry, such as an export to a collector
 * that is down, on stderr. Never to the system log: if `sink-otel` delivered
 * it, a failed export of logs would report a failure, which would be
 * exported, fail, and report another. Each kind of failure is reported once
 * within an interval, with the count of those left out since the last.
 */
export class Diagnostics {
  private readonly reported = new Map<string, { at: number; since: number }>();

  /**
   * @param now The clock, in milliseconds.
   * @param write Where a report goes: stderr, by default.
   */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly write: (level: 'error' | 'warn', message: string) => void = (level, message) => {
      console[level](message);
    },
  ) {}

  /** Reports an error the SDK gives its error handler, such as an export that failed. */
  error(error: unknown): void {
    this.report('error', kindOf(errorType(error), messageOf(error)), `Telemetry failed to export: ${described(error)}`);
  }

  /** The SDK's diagnostics, its warnings and errors, each with a message. */
  readonly logger: DiagLogger = {
    error: (message, ...args) => {
      this.report('error', kindOf('diag', message), `Telemetry: ${message}`, ...args);
    },
    warn: (message, ...args) => {
      this.report('warn', kindOf('diag', message), `Telemetry: ${message}`, ...args);
    },
    info: () => undefined,
    debug: () => undefined,
    verbose: () => undefined,
  };

  // Writes a report, unless one of its kind was written within the interval.
  // The SDK's diagnostics may give values beside their message, such as the
  // times of a span, which are described after it.
  private report(level: 'error' | 'warn', kind: string, message: string, ...values: unknown[]): void {
    const now = this.now();
    const last = this.reported.get(kind);
    if (last !== undefined && now - last.at < INTERVAL) {
      last.since += 1;
      return;
    }
    this.reported.set(kind, { at: now, since: 0 });
    const since =
      last === undefined || last.since === 0
        ? ''
        : ` (and ${last.since} more time${last.since === 1 ? '' : 's'} since it was last reported)`;
    const details = values.map(described).join(', ');
    this.write(level, `${message}${since}${details === '' ? '' : `: ${details}`}`);
  }
}
