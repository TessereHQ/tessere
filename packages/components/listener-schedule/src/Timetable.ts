import { Cron } from 'croner';

// The nicknames a cron expression may be instead of its fields. @reboot is
// not one of them: a service can't tell when its host started.
const NICKNAMES: ReadonlySet<string> = new Set([
  '@yearly',
  '@annually',
  '@monthly',
  '@weekly',
  '@daily',
  '@midnight',
  '@hourly',
]);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// What croner says is wrong with an expression, without the name of its own
// class.
function reasonOf(error: unknown): string {
  return messageOf(error).replace(/^CronPattern: /, '');
}

// The days of a time zone, as numbers, so that a day reads as YYYY-MM-DD
// whatever the locale's own format.
function daysIn(timezone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    throw new Error(
      `'${timezone}' is not a time zone: name one of the IANA database, such as Europe/Amsterdam, or UTC`,
    );
  }
}

/**
 * Checks a time zone's name: one of the IANA time zone database, such as
 * `Europe/Amsterdam`, or `UTC`.
 *
 * @throws Error if it is not a time zone.
 */
export function checkTimezone(timezone: string): void {
  daysIn(timezone);
}

/**
 * When a schedule is due: a cron expression, read in a time zone.
 *
 * The expression has five fields, minute, hour, day of month, month and day
 * of week, or six with seconds first; or it is one of the nicknames `@yearly`,
 * `@annually`, `@monthly`, `@weekly`, `@daily`, `@midnight` and `@hourly`. A
 * day of month and a day of week that are both given combine with OR, as in
 * standard cron.
 *
 * Its times are wall-clock times in the zone. On the days the clocks change, a
 * time written without `*` or a step in its seconds, minutes and hours is a
 * fixed time: one that the clocks skip is due at the first time after the gap,
 * and one that they repeat is due once, the first time. Other times are an
 * interval: those the clocks skip are not due, and those they repeat are due
 * twice. These are the rules of Vixie cron.
 */
export class Timetable {
  private readonly cron: Cron;
  private readonly days: Intl.DateTimeFormat;

  /**
   * @param expression The cron expression.
   * @param timezone A time zone of the IANA database, such as
   *   `Europe/Amsterdam`, or `UTC`.
   * @throws Error if the expression is not valid or is never due, such as
   *   `0 0 30 2 *`, or the time zone is not one.
   */
  constructor(
    readonly expression: string,
    readonly timezone: string,
  ) {
    this.days = daysIn(timezone);
    const written = expression.trim();
    const nickname = written.toLowerCase();
    let pattern = written;
    if (written.startsWith('@')) {
      if (nickname === '@reboot') {
        throw new Error(`The cron expression '${expression}' is not valid: a service can't tell when its host started`);
      }
      if (!NICKNAMES.has(nickname)) {
        throw new Error(
          `The cron expression '${expression}' is not valid: a nickname is one of ${[...NICKNAMES].join(', ')}`,
        );
      }
      pattern = nickname;
    } else {
      const fields = written === '' ? 0 : written.split(/\s+/).length;
      if (fields !== 5 && fields !== 6) {
        throw new Error(
          `The cron expression '${expression}' is not valid: it has ${fields} fields, where it needs five, ` +
            'minute, hour, day of month, month and day of week, or six, with seconds first',
        );
      }
    }
    try {
      // A time written with a list or a range of values is a fixed time too,
      // as it is in Vixie cron; croner counts only a single value by default.
      this.cron = new Cron(pattern, { timezone, mode: '5-or-6-parts', fixedTimeRule: 'no-wildcard' });
    } catch (error) {
      throw new Error(`The cron expression '${expression}' is not valid: ${reasonOf(error)}`, { cause: error });
    }
    if (this.cron.nextRun(new Date()) === null) {
      throw new Error(`The cron expression '${expression}' is never due`);
    }
  }

  /**
   * The first time it is due after `after`, and not at it. Undefined if it is
   * never due again, which can only happen near the year 10000.
   */
  next(after: Date): Date | undefined {
    return this.cron.nextRun(after) ?? undefined;
  }

  /** The day `time` falls on in the time zone, as `YYYY-MM-DD`. */
  dateOf(time: Date): string {
    const parts = new Map(this.days.formatToParts(time).map(({ type, value }) => [type, value]));
    return `${parts.get('year') ?? ''}-${parts.get('month') ?? ''}-${parts.get('day') ?? ''}`;
  }
}
