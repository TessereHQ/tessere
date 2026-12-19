import { versions } from 'node:process';
import { Temporal as Polyfill } from 'temporal-polyfill/implementation';
import { ExpressionError } from './Expression';

// `util.std.date`, Tessere's own dates and times (CORE-053), on Temporal,
// JavaScript's standard API for them. Its functions take and give plain
// values, ISO 8601 text, numbers and plain objects, and never a Temporal
// object, so that a script doesn't depend on which Temporal it runs on.

type TemporalApi = typeof Polyfill;
type ZonedDateTime = Polyfill.ZonedDateTime;
type PlainDate = Polyfill.PlainDate;
type PlainTime = Polyfill.PlainTime;
type PlainDateTime = Polyfill.PlainDateTime;
type Duration = Polyfill.Duration;
type DateUnit = Polyfill.DateUnit;
type TimeUnit = Polyfill.TimeUnit;
type DifferenceOptions<U extends DateUnit | TimeUnit> = Polyfill.RoundingOptionsWithLargestUnit<U>;

/**
 * The Temporal that dates use: the host's own, where Node.js has it, from
 * Node.js 26, or else the polyfill's, which is imported, and never installed
 * as a global, so that it doesn't change the host. Node.js 24 has one only
 * behind a flag, `--harmony-temporal`, whose dates are incomplete, so it is
 * never used there.
 *
 * @param host What has the host's `Temporal`, if any: `globalThis`.
 * @param node The version of Node.js, as `process.versions.node` gives it.
 */
export function temporalOf(host: object, node: string): TemporalApi {
  const native = (host as { Temporal?: TemporalApi }).Temporal;
  return native !== undefined && Number(node.split('.')[0]) >= 26 ? native : Polyfill;
}

const T = temporalOf(globalThis, versions.node);

// The kinds of value, as `kind` names them, and as errors say them.
type Kind = 'instant' | 'zoned' | 'date' | 'time' | 'datetime';

const KINDS: Record<Kind, string> = {
  instant: 'an instant',
  zoned: 'a zoned date-time',
  date: 'a plain date',
  time: 'a plain time',
  datetime: 'a plain date-time',
};

// A value as the functions read it. An instant is a ZonedDateTime too, in
// UTC, which it is written in with a Z, or in the offset it was given with,
// so that adding a day or a month to it works as for a zoned date-time.
type Exact =
  | { readonly kind: 'instant'; readonly zoned: ZonedDateTime; readonly utc: boolean }
  | { readonly kind: 'zoned'; readonly zoned: ZonedDateTime };

type Value =
  | Exact
  | { readonly kind: 'date'; readonly date: PlainDate }
  | { readonly kind: 'time'; readonly time: PlainTime }
  | { readonly kind: 'datetime'; readonly dateTime: PlainDateTime };

function fail(helper: string, message: string): never {
  throw new ExpressionError(`util.std.date.${helper} ${message}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isExact(value: Value): value is Exact {
  return value.kind === 'instant' || value.kind === 'zoned';
}

// Temporal's errors for what it can't read or compute, which the functions
// turn into an expression's error of their own, without the value. By name,
// since the host's Temporal may throw those of another realm, as in a test.
function isTemporalError(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return name === 'RangeError' || name === 'TypeError';
}

// Computes what a function gives, failing the expression, rather than with
// Temporal's own error, for a result past the dates that Temporal has.
function computed<R>(helper: string, compute: () => R): R {
  try {
    return compute();
  } catch (error) {
    if (isTemporalError(error)) {
      fail(helper, "can't give a date more than 100,000,000 days from 1970, where Temporal's dates end");
    }
    throw error;
  }
}

// Reading values -------------------------------------------------------------

const TEXT =
  'ISO 8601 text, such as 2026-12-19, 09:30, 2026-12-19T09:30, 2026-12-19T09:30:00Z or 2026-12-19T09:30:00+01:00[Europe/Amsterdam]';

/**
 * The most characters that text of a date may have. The longest that ISO
 * 8601 writes, with a year of six digits, nanoseconds, an offset, the
 * annotation of the longest time zone's name and a calendar's, has about
 * 100. Longer text fails before any of it is read, so that no text, however
 * long, makes reading slow (CORE-053).
 */
export const MAX_DATE_TEXT = 256;

// The date at the start of text: a year of four digits, or six with a sign.
const DATE_START = /^(?:[+-]\d{6}|\d{4})-?\d{2}-?\d{2}/;
// The start of a time without a date: 09:30, or T09.
const TIME_START = /^(?:[Tt]\d{2}|\d{2}:\d{2})/;
// The offset at the end of a date-time, Z or ±HH, ±HHMM or ±HH:MM, with
// seconds that an offset of a time zone can't have. Each match is a few
// characters at most, so that trying it at each place of text is linear.
const OFFSET = /(?:[zZ]|([+-])(\d{2})(?::?(\d{2}))?(:?\d{2}(?:[.,]\d{1,9})?)?)$/;
// A calendar's annotation, as u-ca=iso8601, critical or not.
const CALENDAR = /^!?u-ca=/;

// A time zone's annotation, as Europe/Amsterdam or +01:00, has no key.
const isZoneAnnotation = (annotation: string): boolean => !annotation.includes('=');

// Whether an annotation names a calendar other than ISO 8601's, which
// Node.js's own Temporal reads and the polyfill mostly doesn't, so that
// dates are read in ISO 8601's alone, whichever Temporal reads them.
const isOtherCalendar = (annotation: string): boolean =>
  CALENDAR.test(annotation) && annotation.replace(CALENDAR, '').toLowerCase() !== 'iso8601';

// Text as its date or time and the annotations at its end, each without its
// brackets, or undefined for text with a bracket out of place, or with an
// annotation other than a time zone's, as [Europe/Amsterdam], or a
// calendar's, as [u-ca=iso8601]. Temporal skips any other, but Node.js's
// own only some of those that the polyfill skips, so both read the same only
// when there are none. It reads each character once, from the end.
type Annotated = { readonly base: string; readonly annotations: readonly string[] };

function annotatedOf(text: string): Annotated | undefined {
  const annotations: string[] = [];
  let end = text.length;
  while (text.endsWith(']', end)) {
    const start = text.lastIndexOf('[', end - 2);
    const annotation = text.slice(start + 1, end - 1);
    if (start < 0 || annotation.includes(']') || !(isZoneAnnotation(annotation) || CALENDAR.test(annotation))) {
      return undefined;
    }
    annotations.push(annotation);
    end = start;
  }
  const base = text.slice(0, end);
  return base.includes('[') || base.includes(']') ? undefined : { base, annotations: annotations.reverse() };
}

function instantOf(instant: Polyfill.Instant): Exact {
  return { kind: 'instant', zoned: instant.toZonedDateTimeISO('UTC'), utc: true };
}

// The value that text writes, of the kind its form says, or undefined for
// text that isn't one, or that names a day the calendar doesn't have.
function valueOf(text: string, { base, annotations }: Annotated): Value | undefined {
  try {
    if (annotations.some(isZoneAnnotation)) {
      return { kind: 'zoned', zoned: T.ZonedDateTime.from(text) };
    }
    const date = DATE_START.exec(base);
    if (date === null) {
      if (!TIME_START.test(base) || OFFSET.test(base)) {
        return undefined;
      }
      return { kind: 'time', time: T.PlainTime.from(text) };
    }
    const rest = base.slice(date[0].length);
    if (rest === '') {
      return { kind: 'date', date: T.PlainDate.from(text) };
    }
    const offset = OFFSET.exec(rest);
    if (offset === null) {
      return { kind: 'datetime', dateTime: T.PlainDateTime.from(text) };
    }
    const instant = T.Instant.from(text);
    const [, sign, hours, minutes, seconds] = offset;
    // An offset with seconds, which no time zone has, is written in UTC.
    if (sign === undefined || hours === undefined || seconds !== undefined) {
      return instantOf(instant);
    }
    return { kind: 'instant', zoned: instant.toZonedDateTimeISO(`${sign}${hours}:${minutes ?? '00'}`), utc: false };
  } catch (error) {
    if (isTemporalError(error)) {
      return undefined;
    }
    throw error;
  }
}

// The milliseconds of a Date, NaN for an invalid one, or undefined for a
// value that isn't a Date. It works for a Date of another realm too.
function timeOfDate(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  try {
    return Date.prototype.getTime.call(value as Date);
  } catch {
    return undefined;
  }
}

function fromEpochMilliseconds(helper: string, milliseconds: number, what: string): Exact {
  if (!Number.isSafeInteger(milliseconds)) {
    fail(helper, `needs ${what} as a whole number of milliseconds since 1970`);
  }
  try {
    return instantOf(T.Instant.fromEpochMilliseconds(milliseconds));
  } catch (error) {
    if (isTemporalError(error)) {
      fail(helper, `can't read ${what} more than 100,000,000 days from 1970, where dates end`);
    }
    throw error;
  }
}

// The value of text, as `what` names it, which fails for text that is no
// date, and for text that is too long before any of it is read.
function readText(helper: string, text: string, what: string): Value {
  const unreadable = (): never =>
    fail(helper, `can't read ${what} as a date: give ${TEXT}, of a day the calendar has, and of a time zone it knows`);
  if (text.length > MAX_DATE_TEXT) {
    fail(helper, `can't read ${what} as a date: it is longer than ${MAX_DATE_TEXT} characters, which no date is`);
  }
  const annotated = annotatedOf(text) ?? unreadable();
  if (annotated.annotations.some(isOtherCalendar)) {
    fail(
      helper,
      `can't read ${what} as a date of another calendar: dates are in the ISO 8601 calendar, so leave out its [u-ca=…], or give [u-ca=iso8601]`,
    );
  }
  return valueOf(text, annotated) ?? unreadable();
}

// A date or time that a function is given, as its argument says, for one
// that takes more than one.
function read(helper: string, value: unknown, argument?: string): Value {
  if (typeof value === 'string') {
    return readText(helper, value, argument ?? 'the text');
  }
  const as = argument === undefined ? '' : ` as ${argument}`;
  if (typeof value === 'number') {
    return fromEpochMilliseconds(helper, value, `epoch milliseconds${as}`);
  }
  const time = timeOfDate(value);
  if (time === undefined) {
    fail(helper, `needs a date${as}: ${TEXT}, epoch milliseconds or a Date`);
  }
  if (Number.isNaN(time)) {
    fail(helper, `can't read an invalid Date${as}`);
  }
  return fromEpochMilliseconds(helper, time, `the Date${as}`);
}

// Writing values -------------------------------------------------------------

function write(value: Value): string {
  switch (value.kind) {
    case 'instant':
      return value.utc ? value.zoned.toInstant().toString() : value.zoned.toString({ timeZoneName: 'never' });
    case 'zoned':
      return value.zoned.toString();
    case 'date':
      return value.date.toString();
    case 'time':
      return value.time.toString();
    case 'datetime':
      return value.dateTime.toString();
  }
}

// The same kind of value, at another moment.
function moved(value: Exact, zoned: ZonedDateTime): Exact {
  return value.kind === 'instant' ? { ...value, zoned } : { kind: 'zoned', zoned };
}

// Time zones -----------------------------------------------------------------

function zoneOf(helper: string, value: unknown): string {
  if (typeof value !== 'string') {
    fail(helper, 'needs a time zone as text, such as "Europe/Amsterdam", "UTC" or "+01:00"');
  }
  try {
    return new T.ZonedDateTime(0n, value).timeZoneId;
  } catch (error) {
    if (isTemporalError(error)) {
      fail(
        helper,
        'knows no time zone of that name: give a name of the IANA database, such as "Europe/Amsterdam" or "UTC", or an offset, such as "+01:00"',
      );
    }
    throw error;
  }
}

// A value read in the time zone a function is given, if it is given one,
// which only an instant or a zoned date-time can be read in.
function inZone(helper: string, value: Value, timeZone: unknown): Value {
  if (timeZone === undefined) {
    return value;
  }
  if (!isExact(value)) {
    fail(helper, `can't read ${KINDS[value.kind]} in a time zone: only an instant or a zoned date-time is a moment`);
  }
  return { kind: 'zoned', zoned: value.zoned.withTimeZone(zoneOf(helper, timeZone)) };
}

// Two values to compare, or to count between: two moments, the second in
// the time zone of the first, or two plain values of the same kind.
function pair(helper: string, from: Value, to: Value): [Value, Value] {
  if (isExact(from) && isExact(to)) {
    return [from, moved(to, to.zoned.withTimeZone(from.zoned.timeZoneId))];
  }
  if (from.kind !== to.kind) {
    fail(
      helper,
      `can't compare ${KINDS[from.kind]} with ${KINDS[to.kind]}: give two of the same kind, or two moments, which are instants and zoned date-times`,
    );
  }
  return [from, to];
}

// Units ----------------------------------------------------------------------

type Unit =
  'year' | 'month' | 'week' | 'day' | 'hour' | 'minute' | 'second' | 'millisecond' | 'microsecond' | 'nanosecond';

const DATE_UNITS: readonly Unit[] = ['year', 'month', 'week', 'day'];
const TIME_UNITS: readonly Unit[] = ['hour', 'minute', 'second', 'millisecond', 'microsecond', 'nanosecond'];
const UNITS: readonly Unit[] = [...DATE_UNITS, ...TIME_UNITS];

type Plural = `${Unit}s`;

const plural = (unit: Unit): Plural => `${unit}s`;

function unitsOf(kind: Kind): readonly Unit[] {
  return kind === 'date' ? DATE_UNITS : kind === 'time' ? TIME_UNITS : UNITS;
}

// A unit, singular or plural, that a value of a kind has, among those a
// function takes.
function unitOf(helper: string, value: unknown, kind: Kind | undefined, among: readonly Unit[] = UNITS): Unit {
  const name = typeof value === 'string' ? value.replace(/s$/, '') : undefined;
  const unit = among.find((each) => each === name);
  if (unit === undefined) {
    fail(helper, `needs a unit, one of ${among.join(', ')}, or its plural, such as ${plural(among[0] ?? 'day')}`);
  }
  if (kind !== undefined && !unitsOf(kind).includes(unit)) {
    fail(helper, `can't use ${plural(unit)} with ${KINDS[kind]}, which has none`);
  }
  return unit;
}

// Durations ------------------------------------------------------------------

const DURATION_FIELDS: readonly string[] = UNITS.map(plural);

// The form of ISO 8601 duration text, with its units in any order, and any
// of them more than once, as in PT1H2H. Each unit ends in its letter, so
// that matching it takes time linear in the text's length.
const DURATION_FORM = /^[+-]?P(?:\d+(?:[.,]\d+)?[YMWD])*(?:T(?:\d+(?:[.,]\d+)?[HMS])*)?$/i;

// The letters of the units of ISO 8601 duration text, in the order it gives
// them: those of its date, and those of its time, after its T.
const DATE_LETTERS = 'YMWD';
const TIME_LETTERS = 'HMS';

// Whether letters of units come each at most once, in the order given.
function inOrder(letters: string, order: string): boolean {
  let last = -1;
  for (const letter of letters) {
    const at = order.indexOf(letter);
    if (at >= 0) {
      if (at <= last) {
        return false;
      }
      last = at;
    }
  }
  return true;
}

// Whether duration text gives a unit twice, or out of order, which ISO 8601
// doesn't. Node.js's own Temporal reads a unit given twice, as PT1H2H,
// keeping the last, and the polyfill refuses it, so it is refused before
// either reads it. Other text that is no duration is left to Temporal.
function hasUnitsOutOfOrder(text: string): boolean {
  if (!DURATION_FORM.test(text)) {
    return false;
  }
  const upper = text.toUpperCase();
  const time = upper.indexOf('T');
  return time < 0
    ? !inOrder(upper, DATE_LETTERS)
    : !inOrder(upper.slice(0, time), DATE_LETTERS) || !inOrder(upper.slice(time + 1), TIME_LETTERS);
}

function durationOf(helper: string, value: unknown, argument = 'a duration'): Duration {
  if (typeof value === 'string') {
    if (hasUnitsOutOfOrder(value)) {
      fail(
        helper,
        `can't read the text as ${argument}: it gives a unit twice or out of order, as ISO 8601 text doesn't: give each unit at most once, in the order of P1Y2M3W4DT5H6M7S`,
      );
    }
    try {
      return T.Duration.from(value);
    } catch (error) {
      if (isTemporalError(error)) {
        fail(
          helper,
          `can't read the text as ${argument}: give ISO 8601 text, such as P1DT2H, or an object, such as { days: 1, hours: 2 }`,
        );
      }
      throw error;
    }
  }
  if (!isPlainObject(value)) {
    fail(helper, `needs ${argument} as ISO 8601 text, such as "P1DT2H", or an object, such as { days: 1, hours: 2 }`);
  }
  const fields: Record<string, number> = {};
  for (const [name, field] of Object.entries(value)) {
    if (!DURATION_FIELDS.includes(name)) {
      fail(helper, `has no field '${name}' in ${argument}: its fields are ${DURATION_FIELDS.join(', ')}`);
    }
    if (field === undefined) {
      continue;
    }
    if (typeof field !== 'number' || !Number.isSafeInteger(field)) {
      fail(helper, `needs a whole number as '${name}' in ${argument}`);
    }
    fields[name] = field;
  }
  try {
    return T.Duration.from(fields);
  } catch (error) {
    if (isTemporalError(error)) {
      fail(helper, `needs ${argument} of at least one field, whose numbers have the same sign`);
    }
    throw error;
  }
}

// Fails for a duration with units that a kind of value doesn't have.
function checkDuration(helper: string, value: Value, duration: Duration): void {
  const has = (units: readonly Unit[]): boolean => units.some((unit) => duration[plural(unit)] !== 0);
  if (value.kind === 'date' && has(TIME_UNITS)) {
    fail(
      helper,
      "can't add hours, minutes or seconds to a plain date, which has no time: make it a plain date-time with util.std.date.toPlainDateTime first",
    );
  }
  if (value.kind === 'time' && has(DATE_UNITS)) {
    fail(helper, "can't add years, months, weeks or days to a plain time, which has no date");
  }
}

// Functions ------------------------------------------------------------------

function parse(value: unknown): string {
  return write(read('parse', value));
}

function isValid(value: unknown): boolean {
  try {
    read('isValid', value);
    return true;
  } catch (error) {
    if (error instanceof ExpressionError) {
      return false;
    }
    throw error;
  }
}

function kind(value: unknown): Kind {
  return read('kind', value).kind;
}

function shift(helper: 'add' | 'subtract', value: unknown, amount: unknown): string {
  const given = read(helper, value);
  const duration = durationOf(helper, amount);
  checkDuration(helper, given, duration);
  const by = helper === 'add' ? duration : duration.negated();
  return computed(helper, () => {
    switch (given.kind) {
      case 'instant':
      case 'zoned':
        return write(moved(given, given.zoned.add(by)));
      case 'date':
        return given.date.add(by).toString();
      case 'time':
        return given.time.add(by).toString();
      case 'datetime':
        return given.dateTime.add(by).toString();
    }
  });
}

type Difference = { largestUnit: Unit; smallestUnit?: Unit; roundingMode?: 'trunc' };

// The duration from one value to another of the same kind.
function until(from: Value, to: Value, options: Difference): Duration {
  if (isExact(from) && isExact(to)) {
    return from.zoned.until(to.zoned, options);
  }
  // The units suit the kind, which unitOf checks.
  if (from.kind === 'date' && to.kind === 'date') {
    return from.date.until(to.date, options as DifferenceOptions<DateUnit>);
  }
  if (from.kind === 'time' && to.kind === 'time') {
    return from.time.until(to.time, options as DifferenceOptions<TimeUnit>);
  }
  if (from.kind === 'datetime' && to.kind === 'datetime') {
    return from.dateTime.until(to.dateTime, options);
  }
  throw new Error('Values of different kinds');
}

function diff(from: unknown, to: unknown, unit: unknown): number {
  const [start, end] = pair('diff', read('diff', from, 'its first argument'), read('diff', to, 'its second argument'));
  const counted = unitOf('diff', unit, start.kind);
  const duration = computed('diff', () =>
    until(start, end, { largestUnit: counted, smallestUnit: counted, roundingMode: 'trunc' }),
  );
  // Never -0.
  return duration[plural(counted)] || 0;
}

function between(from: unknown, to: unknown, largestUnit?: unknown): string {
  const [start, end] = pair(
    'between',
    read('between', from, 'its first argument'),
    read('between', to, 'its second argument'),
  );
  const largest =
    largestUnit === undefined ? (start.kind === 'time' ? 'hour' : 'year') : unitOf('between', largestUnit, start.kind);
  return computed('between', () => until(start, end, { largestUnit: largest }).toString());
}

function compareValues(a: Value, b: Value): number {
  if (isExact(a) && isExact(b)) {
    return T.ZonedDateTime.compare(a.zoned, b.zoned);
  }
  if (a.kind === 'date' && b.kind === 'date') {
    return T.PlainDate.compare(a.date, b.date);
  }
  if (a.kind === 'time' && b.kind === 'time') {
    return T.PlainTime.compare(a.time, b.time);
  }
  if (a.kind === 'datetime' && b.kind === 'datetime') {
    return T.PlainDateTime.compare(a.dateTime, b.dateTime);
  }
  throw new Error('Values of different kinds');
}

// How two values compare, as they are, or as the starts of the unit they
// are in, such as their days, in the time zone of the first.
function order(helper: string, a: unknown, b: unknown, unit: unknown): number {
  const [first, second] = pair(helper, read(helper, a, 'its first argument'), read(helper, b, 'its second argument'));
  if (unit === undefined) {
    return compareValues(first, second);
  }
  const start = unitOf(helper, unit, first.kind, STARTS);
  return computed(helper, () => compareValues(startOfValue(first, start), startOfValue(second, start)));
}

function compare(a: unknown, b: unknown): number {
  return order('compare', a, b, undefined);
}

// The units a value can start or end at.
const STARTS: readonly Unit[] = ['year', 'month', 'week', 'day', 'hour', 'minute', 'second', 'millisecond'];

// The start of a date's year, month or ISO week, which starts on Monday.
function startOfDate(date: PlainDate, unit: Unit): PlainDate {
  if (unit === 'year') {
    return date.with({ month: 1, day: 1 });
  }
  if (unit === 'month') {
    return date.with({ day: 1 });
  }
  return unit === 'week' ? date.subtract({ days: date.dayOfWeek - 1 }) : date;
}

const isDateUnit = (unit: Unit): boolean => DATE_UNITS.includes(unit);

function startOfValue(value: Value, unit: Unit): Value {
  switch (value.kind) {
    case 'instant':
    case 'zoned': {
      const { zoned } = value;
      return moved(
        value,
        isDateUnit(unit)
          ? startOfDate(zoned.toPlainDate(), unit).toZonedDateTime({ timeZone: zoned.timeZoneId })
          : zoned.round({ smallestUnit: unit as TimeUnit, roundingMode: 'floor' }),
      );
    }
    case 'date':
      return { kind: 'date', date: startOfDate(value.date, unit) };
    case 'time':
      return { kind: 'time', time: value.time.round({ smallestUnit: unit as TimeUnit, roundingMode: 'floor' }) };
    case 'datetime':
      return {
        kind: 'datetime',
        dateTime: isDateUnit(unit)
          ? startOfDate(value.dateTime.toPlainDate(), unit).toPlainDateTime()
          : value.dateTime.round({ smallestUnit: unit as TimeUnit, roundingMode: 'floor' }),
      };
  }
}

function startOf(value: unknown, unit: unknown): string {
  const given = read('startOf', value);
  const start = unitOf('startOf', unit, given.kind, STARTS);
  return computed('startOf', () => write(startOfValue(given, start)));
}

// The last millisecond of the unit a value is in, or the last day, for a
// plain date.
function endOf(value: unknown, unit: unknown): string {
  const given = read('endOf', value);
  const end = unitOf('endOf', unit, given.kind, STARTS);
  const next = { [plural(end)]: 1 };
  const last = { milliseconds: 1 };
  return computed('endOf', () => {
    const start = startOfValue(given, end);
    switch (start.kind) {
      case 'instant':
      case 'zoned': {
        const { zoned } = start;
        const after = isDateUnit(end)
          ? zoned.toPlainDate().add(next).toZonedDateTime({ timeZone: zoned.timeZoneId })
          : zoned.add(next);
        return write(moved(start, after.subtract(last)));
      }
      case 'date':
        return start.date.add(next).subtract({ days: 1 }).toString();
      case 'time':
        return start.time.add(next).subtract(last).toString();
      case 'datetime':
        return start.dateTime.add(next).subtract(last).toString();
    }
  });
}

const ROUNDING_MODES = [
  'halfExpand',
  'ceil',
  'floor',
  'expand',
  'trunc',
  'halfCeil',
  'halfFloor',
  'halfTrunc',
  'halfEven',
] as const;

type RoundingMode = (typeof ROUNDING_MODES)[number];

function round(value: unknown, unit: unknown, mode?: unknown): string {
  const given = read('round', value);
  if (given.kind === 'date') {
    fail(
      'round',
      "can't round a plain date, which is whole days: use util.std.date.startOf for its week, month or year",
    );
  }
  const smallest = unitOf('round', unit, given.kind, ['day', ...TIME_UNITS]);
  if (mode !== undefined && !(ROUNDING_MODES as readonly unknown[]).includes(mode)) {
    fail(
      'round',
      `rounds by one of ${ROUNDING_MODES.join(', ')}: give one of them as its mode, or none for halfExpand`,
    );
  }
  // A plain time rounds to an hour or less, which unitOf checks.
  const options = { smallestUnit: smallest as TimeUnit | 'day', roundingMode: (mode ?? 'halfExpand') as RoundingMode };
  return computed('round', () => {
    switch (given.kind) {
      case 'instant':
      case 'zoned':
        return write(moved(given, given.zoned.round(options)));
      case 'time':
        return given.time.round({ ...options, smallestUnit: smallest as TimeUnit }).toString();
      case 'datetime':
        return given.dateTime.round(options).toString();
    }
  });
}

const DATE_FIELDS = ['year', 'month', 'day'] as const;
const TIME_FIELDS = ['hour', 'minute', 'second', 'millisecond', 'microsecond', 'nanosecond'] as const;

// The fields of an object of them, each a whole number, among those a
// function takes.
function fieldsOf(helper: string, value: unknown, among: readonly string[], what: string): Record<string, number> {
  if (!isPlainObject(value)) {
    fail(helper, `needs an object of fields, such as { day: 1 }`);
  }
  const fields: Record<string, number> = {};
  for (const [name, field] of Object.entries(value)) {
    if (!among.includes(name)) {
      fail(helper, `has no field '${name}' for ${what}: its fields are ${among.join(', ')}`);
    }
    if (field === undefined) {
      continue;
    }
    if (typeof field !== 'number' || !Number.isSafeInteger(field)) {
      fail(helper, `needs a whole number as '${name}'`);
    }
    fields[name] = field;
  }
  return fields;
}

function fieldsOfKind(kind: Kind): readonly string[] {
  return kind === 'date' ? DATE_FIELDS : kind === 'time' ? TIME_FIELDS : [...DATE_FIELDS, ...TIME_FIELDS];
}

// Runs what gives a value from fields, failing for one out of its range.
function fromFields<R>(helper: string, what: string, compute: () => R): R {
  try {
    return compute();
  } catch (error) {
    if (isTemporalError(error)) {
      fail(helper, `gives no valid ${what}: a field is out of its range, such as a day past the end of its month`);
    }
    throw error;
  }
}

function set(value: unknown, fields: unknown): string {
  const given = read('set', value);
  const changes = fieldsOf('set', fields, fieldsOfKind(given.kind), KINDS[given.kind]);
  if (Object.keys(changes).length === 0) {
    return write(given);
  }
  const options = { overflow: 'reject', disambiguation: 'compatible', offset: 'prefer' } as const;
  return fromFields('set', KINDS[given.kind].replace(/^an? /, ''), () => {
    switch (given.kind) {
      case 'instant':
      case 'zoned':
        return write(moved(given, given.zoned.with(changes, options)));
      case 'date':
        return given.date.with(changes, options).toString();
      case 'time':
        return given.time.with(changes, options).toString();
      case 'datetime':
        return given.dateTime.with(changes, options).toString();
    }
  });
}

function fromParts(parts: unknown): string {
  if (!isPlainObject(parts)) {
    fail('fromParts', 'needs an object of the parts of a date or a time, such as { year: 2026, month: 12, day: 19 }');
  }
  const { timeZone, ...rest } = parts;
  const fields = fieldsOf('fromParts', rest, [...DATE_FIELDS, ...TIME_FIELDS, 'timeZone'], 'a date or a time');
  const hasDate = DATE_FIELDS.some((name) => name in fields);
  const hasTime = TIME_FIELDS.some((name) => name in fields);
  if (hasDate && !DATE_FIELDS.every((name) => name in fields)) {
    fail('fromParts', 'needs year, month and day together');
  }
  if (timeZone !== undefined) {
    const zone = zoneOf('fromParts', timeZone);
    if (!hasDate) {
      fail('fromParts', 'needs year, month and day for a zoned date-time');
    }
    return fromFields('fromParts', 'zoned date-time', () =>
      T.ZonedDateTime.from(
        { ...(fields as unknown as Polyfill.DateTimeLikeObject), timeZone: zone },
        { overflow: 'reject', disambiguation: 'compatible' },
      ).toString(),
    );
  }
  if (!hasDate && !hasTime) {
    fail('fromParts', 'needs the parts of a date or a time, such as { year: 2026, month: 12, day: 19 }');
  }
  const options = { overflow: 'reject' } as const;
  // Year, month and day are all there, as checked above.
  const dated = fields as unknown as Polyfill.DateTimeLikeObject;
  if (!hasDate) {
    return fromFields('fromParts', 'plain time', () =>
      T.PlainTime.from(fields as Polyfill.TimeLikeObject, options).toString(),
    );
  }
  return hasTime
    ? fromFields('fromParts', 'plain date-time', () => T.PlainDateTime.from(dated, options).toString())
    : fromFields('fromParts', 'plain date', () => T.PlainDate.from(dated, options).toString());
}

function toZone(value: unknown, timeZone: unknown): string {
  const given = read('toZone', value);
  const zone = zoneOf('toZone', timeZone);
  return computed('toZone', () => {
    switch (given.kind) {
      case 'instant':
      case 'zoned':
        return given.zoned.withTimeZone(zone).toString();
      case 'date':
        return given.date.toZonedDateTime({ timeZone: zone }).toString();
      case 'datetime':
        return given.dateTime.toZonedDateTime(zone, { disambiguation: 'compatible' }).toString();
      case 'time':
        return fail('toZone', "can't put a plain time in a time zone, which needs a date: give it a date first");
    }
  });
}

// The message for a plain value that isn't a moment.
const notMoment = (kind: Kind): string =>
  `${KINDS[kind]} isn't a moment: give it a time zone with util.std.date.toZone first`;

function toInstant(value: unknown): string {
  const given = read('toInstant', value);
  if (!isExact(given)) {
    fail('toInstant', `can't make an instant of it: ${notMoment(given.kind)}`);
  }
  return given.zoned.toInstant().toString();
}

function toPlainDate(value: unknown, timeZone?: unknown): string {
  const given = inZone('toPlainDate', read('toPlainDate', value), timeZone);
  switch (given.kind) {
    case 'instant':
    case 'zoned':
      return given.zoned.toPlainDate().toString();
    case 'date':
      return given.date.toString();
    case 'datetime':
      return given.dateTime.toPlainDate().toString();
    case 'time':
      return fail('toPlainDate', "can't give the date of a plain time, which has none");
  }
}

function toPlainTime(value: unknown, timeZone?: unknown): string {
  const given = inZone('toPlainTime', read('toPlainTime', value), timeZone);
  switch (given.kind) {
    case 'instant':
    case 'zoned':
      return given.zoned.toPlainTime().toString();
    case 'time':
      return given.time.toString();
    case 'datetime':
      return given.dateTime.toPlainTime().toString();
    case 'date':
      return fail('toPlainTime', "can't give the time of a plain date, which has none");
  }
}

function toPlainDateTime(value: unknown, timeZone?: unknown): string {
  const given = inZone('toPlainDateTime', read('toPlainDateTime', value), timeZone);
  switch (given.kind) {
    case 'instant':
    case 'zoned':
      return given.zoned.toPlainDateTime().toString();
    case 'date':
      return given.date.toPlainDateTime().toString();
    case 'datetime':
      return given.dateTime.toString();
    case 'time':
      return fail('toPlainDateTime', "can't give the date-time of a plain time, which has no date");
  }
}

type DateParts = {
  year: number;
  month: number;
  day: number;
  dayOfWeek: number;
  dayOfYear: number;
  weekOfYear: number;
  yearOfWeek: number;
  daysInMonth: number;
  daysInYear: number;
  inLeapYear: boolean;
};

type TimeParts = {
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
  microsecond: number;
  nanosecond: number;
};

// What a date has, in the ISO calendar, whose weeks always have a number.
function datePartsOf(date: PlainDate | PlainDateTime | ZonedDateTime): DateParts {
  return {
    year: date.year,
    month: date.month,
    day: date.day,
    dayOfWeek: date.dayOfWeek,
    dayOfYear: date.dayOfYear,
    weekOfYear: date.weekOfYear ?? 0,
    yearOfWeek: date.yearOfWeek ?? date.year,
    daysInMonth: date.daysInMonth,
    daysInYear: date.daysInYear,
    inLeapYear: date.inLeapYear,
  };
}

function timePartsOf(time: PlainTime | PlainDateTime | ZonedDateTime): TimeParts {
  return {
    hour: time.hour,
    minute: time.minute,
    second: time.second,
    millisecond: time.millisecond,
    microsecond: time.microsecond,
    nanosecond: time.nanosecond,
  };
}

type Parts = Partial<DateParts & TimeParts & { offset: string; timeZone: string }>;

function partsOf(value: Value): Parts {
  switch (value.kind) {
    case 'instant':
    case 'zoned': {
      const { zoned } = value;
      const { year, month, day, ...date } = datePartsOf(zoned);
      return {
        year,
        month,
        day,
        ...timePartsOf(zoned),
        ...date,
        offset: zoned.offset,
        timeZone: zoned.timeZoneId,
      };
    }
    case 'date':
      return datePartsOf(value.date);
    case 'time':
      return timePartsOf(value.time);
    case 'datetime': {
      const { year, month, day, ...date } = datePartsOf(value.dateTime);
      return { year, month, day, ...timePartsOf(value.dateTime), ...date };
    }
  }
}

function parts(value: unknown, timeZone?: unknown): Parts {
  return partsOf(inZone('parts', read('parts', value), timeZone));
}

function epoch(value: unknown): number {
  const given = read('epoch', value);
  if (!isExact(given)) {
    fail('epoch', `can't count the milliseconds since 1970 of it: ${notMoment(given.kind)}`);
  }
  return given.zoned.epochMilliseconds;
}

function fromEpoch(milliseconds: unknown, timeZone?: unknown): string {
  if (typeof milliseconds !== 'number') {
    fail('fromEpoch', 'needs epoch milliseconds as a whole number of milliseconds since 1970');
  }
  const instant = fromEpochMilliseconds('fromEpoch', milliseconds, 'epoch milliseconds');
  return timeZone === undefined ? write(instant) : instant.zoned.withTimeZone(zoneOf('fromEpoch', timeZone)).toString();
}

// Formatting -----------------------------------------------------------------

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (number: number, width = 2): string =>
  `${number < 0 ? '-' : ''}${String(Math.abs(number)).padStart(width, '0')}`;

function ordinal(number: number): string {
  const tens = number % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][number % 10] ?? 'th');
  return `${number}${suffix}`;
}

// What a value has to write its tokens with: its date, its time and the
// moment it is, each undefined for a kind that hasn't it.
type Writing = {
  readonly date?: DateParts | undefined;
  readonly time?: TimeParts | undefined;
  readonly moment?: ZonedDateTime | undefined;
};

type Token =
  | { readonly needs: 'date'; readonly write: (date: DateParts) => string }
  | { readonly needs: 'time'; readonly write: (time: TimeParts) => string }
  | { readonly needs: 'moment'; readonly write: (moment: ZonedDateTime) => string };

const onDate = (write: (date: DateParts) => string): Token => ({ needs: 'date', write });
const onTime = (write: (time: TimeParts) => string): Token => ({ needs: 'time', write });
const onMoment = (write: (moment: ZonedDateTime) => string): Token => ({ needs: 'moment', write });

const month = (date: DateParts): string => MONTHS[date.month - 1] ?? '';
const weekday = (date: DateParts): string => DAYS[date.dayOfWeek % 7] ?? '';

// The tokens of a pattern, as Day.js's format writes them, with those of its
// AdvancedFormat plugin that need no locale.
const TOKENS: Readonly<Record<string, Token>> = {
  YYYY: onDate((date) => pad(date.year, 4)),
  YY: onDate((date) => pad(Math.abs(date.year) % 100)),
  M: onDate((date) => String(date.month)),
  MM: onDate((date) => pad(date.month)),
  MMM: onDate((date) => month(date).slice(0, 3)),
  MMMM: onDate(month),
  D: onDate((date) => String(date.day)),
  DD: onDate((date) => pad(date.day)),
  Do: onDate((date) => ordinal(date.day)),
  d: onDate((date) => String(date.dayOfWeek % 7)),
  dd: onDate((date) => weekday(date).slice(0, 2)),
  ddd: onDate((date) => weekday(date).slice(0, 3)),
  dddd: onDate(weekday),
  Q: onDate((date) => String(Math.ceil(date.month / 3))),
  W: onDate((date) => String(date.weekOfYear)),
  WW: onDate((date) => pad(date.weekOfYear)),
  GGGG: onDate((date) => pad(date.yearOfWeek, 4)),
  H: onTime((time) => String(time.hour)),
  HH: onTime((time) => pad(time.hour)),
  h: onTime((time) => String(time.hour % 12 || 12)),
  hh: onTime((time) => pad(time.hour % 12 || 12)),
  k: onTime((time) => String(time.hour || 24)),
  kk: onTime((time) => pad(time.hour || 24)),
  m: onTime((time) => String(time.minute)),
  mm: onTime((time) => pad(time.minute)),
  s: onTime((time) => String(time.second)),
  ss: onTime((time) => pad(time.second)),
  SSS: onTime((time) => pad(time.millisecond, 3)),
  A: onTime((time) => (time.hour < 12 ? 'AM' : 'PM')),
  a: onTime((time) => (time.hour < 12 ? 'am' : 'pm')),
  Z: onMoment((moment) => moment.offset),
  ZZ: onMoment((moment) => moment.offset.replaceAll(':', '')),
  X: onMoment((moment) => String(Math.floor(moment.epochMilliseconds / 1000))),
  x: onMoment((moment) => String(moment.epochMilliseconds)),
};

const WHAT_IS_NEEDED = { date: 'no date', time: 'no time', moment: 'no offset, since it is no moment' } as const;

// A pattern, as its text and its tokens, by their names.
function patternOf(helper: string, value: unknown): (string | readonly [string, Token])[] {
  if (typeof value !== 'string') {
    fail(helper, 'needs a pattern as text, such as "YYYY-MM-DD HH:mm"');
  }
  const pieces: (string | readonly [string, Token])[] = [];
  let at = 0;
  while (at < value.length) {
    const character = value.charAt(at);
    if (character === '[') {
      const end = value.indexOf(']', at + 1);
      if (end < 0) {
        fail(helper, 'has a [ in its pattern that no ] closes: put text in brackets, as [at]');
      }
      pieces.push(value.slice(at + 1, end));
      at = end + 1;
    } else if (/[A-Za-z]/.test(character)) {
      let end = at;
      while (value.charAt(end) === character) {
        end += 1;
      }
      let name = value.slice(at, end);
      if (name === 'D' && value.charAt(end) === 'o') {
        name = 'Do';
        end += 1;
      }
      const token = TOKENS[name];
      if (token !== undefined) {
        pieces.push([name, token]);
      } else if (name === 'T') {
        pieces.push(name);
      } else {
        fail(
          helper,
          `has no token ${name}: write those of Day.js, such as YYYY, MM, DD, HH, mm, ss and SSS, and text in brackets, as [at]`,
        );
      }
      at = end;
    } else {
      pieces.push(character);
      at += 1;
    }
  }
  return pieces;
}

function writingOf(value: Value): Writing {
  switch (value.kind) {
    case 'instant':
    case 'zoned':
      return { date: datePartsOf(value.zoned), time: timePartsOf(value.zoned), moment: value.zoned };
    case 'date':
      return { date: datePartsOf(value.date) };
    case 'time':
      return { time: timePartsOf(value.time) };
    case 'datetime':
      return { date: datePartsOf(value.dateTime), time: timePartsOf(value.dateTime) };
  }
}

function format(value: unknown, pattern: unknown, timeZone?: unknown): string {
  const given = inZone('format', read('format', value), timeZone);
  const pieces = patternOf('format', pattern);
  const writing = writingOf(given);
  return pieces
    .map((piece) => {
      if (typeof piece === 'string') {
        return piece;
      }
      const [name, token] = piece;
      const missing = (): never =>
        fail('format', `can't write ${name} for ${KINDS[given.kind]}, which has ${WHAT_IS_NEEDED[token.needs]}`);
      switch (token.needs) {
        case 'date':
          return writing.date === undefined ? missing() : token.write(writing.date);
        case 'time':
          return writing.time === undefined ? missing() : token.write(writing.time);
        case 'moment':
          return writing.moment === undefined ? missing() : token.write(writing.moment);
      }
    })
    .join('');
}

// The options of Intl.DateTimeFormat that formatLocale takes, by what they
// write: a date, a time, a time zone, or any value.
const LOCALE_OPTIONS = {
  dateStyle: 'date',
  weekday: 'date',
  era: 'date',
  year: 'date',
  month: 'date',
  day: 'date',
  timeStyle: 'time',
  dayPeriod: 'time',
  hour: 'time',
  minute: 'time',
  second: 'time',
  fractionalSecondDigits: 'time',
  hour12: 'time',
  hourCycle: 'time',
  timeZone: 'zone',
  timeZoneName: 'zone',
  calendar: 'any',
  numberingSystem: 'any',
} as const;

// The options that name what Intl.DateTimeFormat writes, a part or a style.
// Without one, Intl writes a date, and formatLocale the date, the time or
// both, as the kind has them. The others, such as era, hour12 or
// timeZoneName, say only how the parts are written.
const PARTS: ReadonlySet<string> = new Set([
  'dateStyle',
  'timeStyle',
  'weekday',
  'year',
  'month',
  'day',
  'dayPeriod',
  'hour',
  'minute',
  'second',
  'fractionalSecondDigits',
]);

// What formatLocale writes of a kind of value when its options name no
// part: the parts that Intl.DateTimeFormat writes by default, as a Date's
// toLocaleDateString, toLocaleTimeString and toLocaleString write them.
// Not as Temporal's toLocaleString, which Node.js's own writes otherwise,
// such as only the era for { era } alone.
const DATE_DEFAULTS = { year: 'numeric', month: 'numeric', day: 'numeric' } as const;
const TIME_DEFAULTS = { hour: 'numeric', minute: 'numeric', second: 'numeric' } as const;

// The locales, of which Intl.DateTimeFormat must have one, since it would
// otherwise write for the host's, which can differ from one run to the next.
function localesOf(helper: string, value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [value];
  if (list.length === 0 || !list.every((each) => typeof each === 'string')) {
    fail(helper, 'needs a locale as text, such as "en-GB" or "nl-NL", or a list of them');
  }
  let locales: string[];
  try {
    locales = Intl.getCanonicalLocales(list);
  } catch (error) {
    if (isTemporalError(error)) {
      fail(helper, 'needs a locale as BCP 47 writes it, such as "en-GB" or "nl-NL"');
    }
    throw error;
  }
  if (Intl.DateTimeFormat.supportedLocalesOf(locales).length === 0) {
    fail(helper, 'knows no locale of that language: give one that Intl.DateTimeFormat has, such as "en-GB" or "nl-NL"');
  }
  return locales;
}

function formatLocale(value: unknown, locale: unknown, options?: unknown): string {
  const helper = 'formatLocale';
  const given = read(helper, value);
  const locales = localesOf(helper, locale);
  if (options !== undefined && !isPlainObject(options)) {
    fail(helper, 'takes the options of Intl.DateTimeFormat as an object, such as { dateStyle: "long" }');
  }
  const chosen: Record<string, unknown> = {};
  for (const [name, option] of Object.entries(options ?? {})) {
    if (!Object.hasOwn(LOCALE_OPTIONS, name)) {
      fail(helper, `has no option '${name}': its options are ${Object.keys(LOCALE_OPTIONS).join(', ')}`);
    }
    // Intl.DateTimeFormat takes an option that is undefined as one left
    // out, and so does formatLocale, as add takes a field of a duration.
    if (option === undefined) {
      continue;
    }
    chosen[name] = option;
    const writes = LOCALE_OPTIONS[name as keyof typeof LOCALE_OPTIONS];
    if (writes === 'time' && given.kind === 'date') {
      fail(helper, `can't write the time of a plain date, which has none: leave out '${name}'`);
    }
    if (writes === 'date' && given.kind === 'time') {
      fail(helper, `can't write the date of a plain time, which has none: leave out '${name}'`);
    }
    if (writes === 'zone' && !isExact(given)) {
      fail(helper, `can't write a time zone for ${KINDS[given.kind]}, which has none: leave out '${name}'`);
    }
  }
  if (!Object.keys(chosen).some((name) => PARTS.has(name))) {
    Object.assign(
      chosen,
      given.kind === 'time' ? {} : DATE_DEFAULTS,
      given.kind === 'date' ? {} : TIME_DEFAULTS,
      given.kind === 'zoned' && chosen.timeZoneName === undefined ? { timeZoneName: 'short' } : {},
    );
  }
  // A plain value is written as the same wall-clock time in UTC.
  let milliseconds: number;
  switch (given.kind) {
    case 'instant':
    case 'zoned':
      milliseconds = given.zoned.epochMilliseconds;
      chosen.timeZone = chosen.timeZone === undefined ? given.zoned.timeZoneId : zoneOf(helper, chosen.timeZone);
      break;
    case 'date':
      milliseconds = given.date.toZonedDateTime('UTC').epochMilliseconds;
      chosen.timeZone = 'UTC';
      break;
    case 'time':
      milliseconds = T.PlainDate.from('1970-01-01')
        .toPlainDateTime(given.time)
        .toZonedDateTime('UTC').epochMilliseconds;
      chosen.timeZone = 'UTC';
      break;
    case 'datetime':
      milliseconds = given.dateTime.toZonedDateTime('UTC').epochMilliseconds;
      chosen.timeZone = 'UTC';
      break;
  }
  try {
    return new Intl.DateTimeFormat(locales, chosen).format(milliseconds);
  } catch (error) {
    if (isTemporalError(error)) {
      fail(
        helper,
        "can't format with these options: dateStyle and timeStyle can't go with the options of the parts, such as year or hour, and each option needs a value that Intl.DateTimeFormat knows",
      );
    }
    throw error;
  }
}

function duration(value: unknown): string {
  return durationOf('duration', value).toString();
}

function total(value: unknown, unit: unknown, relativeTo?: unknown): number {
  const helper = 'total';
  const given = durationOf(helper, value);
  const counted = unitOf(helper, unit, undefined);
  let relative: ZonedDateTime | PlainDate | PlainDateTime | undefined;
  if (relativeTo !== undefined) {
    const from = read(helper, relativeTo, 'its third argument');
    switch (from.kind) {
      case 'instant':
      case 'zoned':
        relative = from.zoned;
        break;
      case 'date':
        relative = from.date;
        break;
      case 'datetime':
        relative = from.dateTime;
        break;
      case 'time':
        fail(helper, "can't count from a plain time, which has no date: give a date to count from");
    }
  }
  try {
    return given.total(relative === undefined ? { unit: counted } : { unit: counted, relativeTo: relative });
  } catch (error) {
    if (isTemporalError(error)) {
      fail(
        helper,
        `needs a date to count from as its third argument, since years, months and weeks differ in length, and so do days in a time zone`,
      );
    }
    throw error;
  }
}

/** Tessere's own dates and times, which expressions find on `util.std.date` (CORE-053). */
export const DATE = {
  parse,
  isValid,
  kind,
  add: (value: unknown, amount: unknown): string => shift('add', value, amount),
  subtract: (value: unknown, amount: unknown): string => shift('subtract', value, amount),
  diff,
  between,
  compare,
  isBefore: (a: unknown, b: unknown, unit?: unknown): boolean => order('isBefore', a, b, unit) < 0,
  isAfter: (a: unknown, b: unknown, unit?: unknown): boolean => order('isAfter', a, b, unit) > 0,
  isSame: (a: unknown, b: unknown, unit?: unknown): boolean => order('isSame', a, b, unit) === 0,
  startOf,
  endOf,
  round,
  set,
  toZone,
  toInstant,
  toPlainDate,
  toPlainTime,
  toPlainDateTime,
  parts,
  fromParts,
  epoch,
  fromEpoch,
  format,
  formatLocale,
  duration,
  total,
};
