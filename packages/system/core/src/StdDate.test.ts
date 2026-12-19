import { Temporal } from 'temporal-polyfill/implementation';
import { ExpressionError } from './Expression';
import { withStd } from './Std';
import { MAX_DATE_TEXT, temporalOf } from './StdDate';
import { mountUtil } from './Util';

type Call = (...args: unknown[]) => unknown;

// Tessere's own dates, as an engine mounts them.
const date = (mountUtil(withStd({})).value.std as { date: Record<string, Call> }).date;

// What calling a helper throws.
function thrown(call: () => unknown): Error {
  try {
    call();
  } catch (error) {
    return error as Error;
  }
  throw new Error('It did not throw');
}

// Expects a call to fail as an expression does, with a message.
function fails(call: () => unknown, message: string): void {
  const error = thrown(call);
  expect(error).toBeInstanceOf(ExpressionError);
  expect(error.message).toBe(message);
}

const AMSTERDAM = '2026-12-19T10:30:00+01:00[Europe/Amsterdam]';

describe('the Temporal that dates use', () => {
  it("is the host's own from Node.js 26, and the polyfill's otherwise", () => {
    const native = { Instant: {} };
    expect(temporalOf({ Temporal: native }, '26.0.0')).toBe(native);
    expect(temporalOf({ Temporal: native }, '27.1.0')).toBe(native);
    expect(temporalOf({}, '26.0.0')).toBe(Temporal);
    // Node.js 24 has one only behind a flag, and it is incomplete.
    expect(temporalOf({ Temporal: native }, '24.22.1')).toBe(Temporal);
    expect(temporalOf({}, '24.22.1')).toBe(Temporal);
  });
});

describe('util.std.date.parse, isValid and kind', () => {
  it.each([
    ['2026-12-19', '2026-12-19', 'date'],
    ['20261219', '2026-12-19', 'date'],
    ['09:30', '09:30:00', 'time'],
    ['T09:30:15.5', '09:30:15.5', 'time'],
    ['2026-12-19T09:30', '2026-12-19T09:30:00', 'datetime'],
    ['2026-12-19 09:30', '2026-12-19T09:30:00', 'datetime'],
    ['2026-12-19T09:30:00Z', '2026-12-19T09:30:00Z', 'instant'],
    ['2026-12-19T09:30:00.120z', '2026-12-19T09:30:00.12Z', 'instant'],
    ['2026-12-19T10:30:00+01:00', '2026-12-19T10:30:00+01:00', 'instant'],
    ['2026-12-19T10:30+0100', '2026-12-19T10:30:00+01:00', 'instant'],
    ['2026-12-19T04:30:00-05', '2026-12-19T04:30:00-05:00', 'instant'],
    ['2026-12-19T09:30:00+00:00:30', '2026-12-19T09:29:30Z', 'instant'],
    [AMSTERDAM, AMSTERDAM, 'zoned'],
    ['2026-12-19T10:30[Europe/Amsterdam]', AMSTERDAM, 'zoned'],
    ['2026-12-19T09:30:00Z[Europe/Amsterdam]', AMSTERDAM, 'zoned'],
    ['2026-12-19[u-ca=iso8601]', '2026-12-19', 'date'],
    [`${AMSTERDAM}[u-ca=ISO8601]`, AMSTERDAM, 'zoned'],
    [
      '2026-12-19T09:30:00.123456789-03:00[!America/Argentina/Rio_Gallegos][!u-ca=iso8601]',
      '2026-12-19T09:30:00.123456789-03:00[America/Argentina/Rio_Gallegos]',
      'zoned',
    ],
  ])('reads %s as %s, of the kind %s', (text, written, kind) => {
    expect(date.parse?.(text)).toBe(written);
    expect(date.kind?.(text)).toBe(kind);
    expect(date.isValid?.(text)).toBe(true);
  });

  it('reads epoch milliseconds and a Date, also a frozen one, as an instant in UTC', () => {
    expect(date.parse?.(1797672600000)).toBe('2026-12-19T09:30:00Z');
    expect(date.parse?.(Object.freeze(new Date(Date.UTC(2026, 11, 19, 9, 30, 0, 42))))).toBe(
      '2026-12-19T09:30:00.042Z',
    );
    expect(date.kind?.(0)).toBe('instant');
    expect(date.kind?.(new Date(0))).toBe('instant');
    expect(date.parse?.(-1)).toBe('1969-12-31T23:59:59.999Z');
  });

  it.each([
    ['not a date'],
    ['2026-02-30'],
    ['2026-13-01'],
    ['2026'],
    ['2026-12'],
    ['12-19'],
    ['09:30Z'],
    ['09:30+01:00'],
    ['25:00'],
    ['2026-12-19T09:30:00+01:00[Nowhere/Town]'],
    ['2026-12-19T09:30:00+05:00[Europe/Amsterdam]'],
    ['2026-12-19[]'],
    ['2026-12-19]'],
    ['2026-12-19[a]]'],
    ['2026-12-19[Europe/Amsterdam]x'],
    // Annotations other than a time zone's and a calendar's, which Node.js's
    // own Temporal skips only in part.
    ['2026-12-19[_k=v]'],
    ['2026-12-19[_tessere=skipped]'],
    ['2026-12-19T09:30:00Z[_tessere=skipped]'],
    [''],
  ])("fails for text that isn't a date: %j", (text) => {
    fails(
      () => date.parse?.(text),
      "util.std.date.parse can't read the text as a date: give ISO 8601 text, such as 2026-12-19, 09:30, 2026-12-19T09:30, 2026-12-19T09:30:00Z or 2026-12-19T09:30:00+01:00[Europe/Amsterdam], of a day the calendar has, and of a time zone it knows",
    );
    expect(date.isValid?.(text)).toBe(false);
  });

  it.each([
    ['2026-12-19[u-ca=hebrew]'],
    ['2026-12-19[u-ca=gregory]'],
    ['2026-12-19[!u-ca=japanese]'],
    ['09:30[u-ca=hebrew]'],
    ['2026-12-19T09:30[u-ca=hebrew]'],
    ['2026-12-19T09:30:00Z[u-ca=hebrew]'],
    [`${AMSTERDAM}[u-ca=hebrew]`],
    ['2026-12-19[u-ca=iso8601][u-ca=hebrew]'],
  ])('reads only the ISO 8601 calendar, whichever Temporal it runs on: %j', (text) => {
    fails(
      () => date.parse?.(text),
      "util.std.date.parse can't read the text as a date of another calendar: dates are in the ISO 8601 calendar, so leave out its [u-ca=…], or give [u-ca=iso8601]",
    );
    expect(date.isValid?.(text)).toBe(false);
  });

  it(`fails at once for text longer than ${MAX_DATE_TEXT} characters, however it is made`, () => {
    expect(MAX_DATE_TEXT).toBe(256);
    const long =
      "util.std.date.parse can't read the text as a date: it is longer than 256 characters, which no date is";
    fails(
      () => date.parse?.('x'.repeat(256)),
      "util.std.date.parse can't read the text as a date: give ISO 8601 text, such as 2026-12-19, 09:30, 2026-12-19T09:30, 2026-12-19T09:30:00Z or 2026-12-19T09:30:00+01:00[Europe/Amsterdam], of a day the calendar has, and of a time zone it knows",
    );
    fails(() => date.parse?.('x'.repeat(257)), long);
    // Text that took seconds to read when its brackets were read by patterns
    // that went back over it.
    const hostile = [
      `2026-12-19${'['.repeat(100_000)}`,
      `09:30${'['.repeat(100_000)}`,
      '[a]'.repeat(100_000),
      ']'.repeat(100_000),
      `2026-12-19T09${'+00'.repeat(100_000)}`,
    ];
    const start = performance.now();
    for (const text of hostile) {
      fails(() => date.parse?.(text), long);
      expect(date.isValid?.(text)).toBe(false);
    }
    expect(performance.now() - start).toBeLessThan(1000);
    const message = thrown(() => date.diff?.('2026-12-19', 'x'.repeat(300), 'days')).message;
    expect(message).toBe(
      "util.std.date.diff can't read its second argument as a date: it is longer than 256 characters, which no date is",
    );
  });

  it('fails for a value of another kind, and for milliseconds or a Date that are no moment', () => {
    for (const value of [undefined, null, true, {}, [], { year: 2026 }]) {
      fails(
        () => date.parse?.(value),
        'util.std.date.parse needs a date: ISO 8601 text, such as 2026-12-19, 09:30, 2026-12-19T09:30, 2026-12-19T09:30:00Z or 2026-12-19T09:30:00+01:00[Europe/Amsterdam], epoch milliseconds or a Date',
      );
      expect(date.isValid?.(value)).toBe(false);
    }
    fails(
      () => date.parse?.(1.5),
      'util.std.date.parse needs epoch milliseconds as a whole number of milliseconds since 1970',
    );
    fails(
      () => date.parse?.(Number.NaN),
      'util.std.date.parse needs epoch milliseconds as a whole number of milliseconds since 1970',
    );
    fails(
      () => date.parse?.(8.64e15 + 1),
      "util.std.date.parse can't read epoch milliseconds more than 100,000,000 days from 1970, where dates end",
    );
    fails(() => date.parse?.(new Date(Number.NaN)), "util.std.date.parse can't read an invalid Date");
  });

  it("says which argument it can't read, without the value", () => {
    const error = thrown(() => date.diff?.('2026-12-19', 'secret-31-02', 'days'));
    expect(error.message).toMatch(/^util\.std\.date\.diff can't read its second argument as a date: /);
    expect(error.message).not.toContain('secret');
    fails(
      () => date.compare?.({}, '2026-12-19'),
      'util.std.date.compare needs a date as its first argument: ISO 8601 text, such as 2026-12-19, 09:30, 2026-12-19T09:30, 2026-12-19T09:30:00Z or 2026-12-19T09:30:00+01:00[Europe/Amsterdam], epoch milliseconds or a Date',
    );
  });
});

describe('util.std.date.add and subtract', () => {
  it('keeps the wall-clock time of a zoned date-time across the change to summer time', () => {
    expect(date.add?.('2026-03-28T12:00:00[Europe/Amsterdam]', { days: 1 })).toBe(
      '2026-03-29T12:00:00+02:00[Europe/Amsterdam]',
    );
    expect(date.add?.('2026-03-28T12:00:00[Europe/Amsterdam]', { hours: 24 })).toBe(
      '2026-03-29T13:00:00+02:00[Europe/Amsterdam]',
    );
    expect(date.subtract?.('2026-10-25T12:00:00+01:00[Europe/Amsterdam]', 'P1D')).toBe(
      '2026-10-24T12:00:00+02:00[Europe/Amsterdam]',
    );
  });

  it('gives the kind it was given, and keeps an offset', () => {
    expect(date.add?.('2026-01-31', { months: 1 })).toBe('2026-02-28');
    expect(date.add?.('2024-02-29', 'P1Y')).toBe('2025-02-28');
    expect(date.add?.('23:30', { hours: 1, minutes: 15 })).toBe('00:45:00');
    expect(date.add?.('2026-12-19T09:30', 'PT36H')).toBe('2026-12-20T21:30:00');
    expect(date.add?.('2026-12-19T09:30:00Z', { months: 1, milliseconds: 5 })).toBe('2027-01-19T09:30:00.005Z');
    expect(date.add?.('2026-12-19T10:30:00+01:00', { weeks: 2 })).toBe('2027-01-02T10:30:00+01:00');
    expect(date.add?.(1797672600000, { days: 1 })).toBe('2026-12-20T09:30:00Z');
    expect(date.add?.(new Date(Date.UTC(2026, 11, 19)), { days: -1 })).toBe('2026-12-18T00:00:00Z');
    expect(date.subtract?.('2026-12-19', { days: 19 })).toBe('2026-11-30');
    expect(date.subtract?.('00:15', 'PT30M')).toBe('23:45:00');
    expect(date.subtract?.('2026-12-19', '-P1D')).toBe('2026-12-20');
  });

  it('takes a duration as ISO 8601 text or as an object, also a frozen one', () => {
    expect(date.add?.('2026-12-19T09:30', 'P1DT2H')).toBe('2026-12-20T11:30:00');
    expect(date.add?.('2026-12-19T09:30', Object.freeze({ days: 1, hours: 2 }))).toBe('2026-12-20T11:30:00');
    expect(date.add?.('2026-12-19T09:30', { days: 1, hours: undefined })).toBe('2026-12-20T09:30:00');
  });

  it.each([
    [
      { day: 1 },
      "util.std.date.add has no field 'day' in a duration: its fields are years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds",
    ],
    [{ days: 1.5 }, "util.std.date.add needs a whole number as 'days' in a duration"],
    [{ days: '1' }, "util.std.date.add needs a whole number as 'days' in a duration"],
    [{}, 'util.std.date.add needs a duration of at least one field, whose numbers have the same sign'],
    [
      { days: 1, hours: -1 },
      'util.std.date.add needs a duration of at least one field, whose numbers have the same sign',
    ],
    [
      '1 day',
      "util.std.date.add can't read the text as a duration: give ISO 8601 text, such as P1DT2H, or an object, such as { days: 1, hours: 2 }",
    ],
    // Node.js's own Temporal reads a unit given twice, keeping the last, and
    // the polyfill refuses it.
    ...['PT1H2H', 'P1D2D', 'p1y2yt1h', '-PT1H1H', 'P1DT1H2H', 'PT1M1H', 'P1D1Y'].map((text): [string, string] => [
      text,
      "util.std.date.add can't read the text as a duration: it gives a unit twice or out of order, as ISO 8601 text doesn't: give each unit at most once, in the order of P1Y2M3W4DT5H6M7S",
    ]),
    [
      1,
      'util.std.date.add needs a duration as ISO 8601 text, such as "P1DT2H", or an object, such as { days: 1, hours: 2 }',
    ],
    [
      undefined,
      'util.std.date.add needs a duration as ISO 8601 text, such as "P1DT2H", or an object, such as { days: 1, hours: 2 }',
    ],
  ])('refuses the duration %j', (duration, message) => {
    fails(() => date.add?.('2026-12-19', duration), message);
  });

  it("refuses units that a plain date or a plain time doesn't have", () => {
    fails(
      () => date.add?.('2026-12-19', { hours: 2 }),
      "util.std.date.add can't add hours, minutes or seconds to a plain date, which has no time: make it a plain date-time with util.std.date.toPlainDateTime first",
    );
    fails(
      () => date.subtract?.('09:30', 'P1D'),
      "util.std.date.subtract can't add years, months, weeks or days to a plain time, which has no date",
    );
  });

  it('fails for a date past the end of the dates that Temporal has', () => {
    fails(
      () => date.add?.('2026-12-19', { years: 300000 }),
      "util.std.date.add can't give a date more than 100,000,000 days from 1970, where Temporal's dates end",
    );
  });
});

describe('util.std.date.diff and between', () => {
  it('counts whole units from one date to another, truncated toward zero', () => {
    expect(date.diff?.('2026-01-01', '2026-12-19', 'days')).toBe(352);
    expect(date.diff?.('2026-01-01', '2026-12-19', 'day')).toBe(352);
    expect(date.diff?.('2026-01-01', '2026-12-19', 'months')).toBe(11);
    expect(date.diff?.('2026-01-01', '2026-12-19', 'weeks')).toBe(50);
    expect(date.diff?.('2026-12-19', '2026-01-01', 'months')).toBe(-11);
    // As add counts them: a month from 31 January is 28 February.
    expect(date.diff?.('2026-01-31', '2026-02-28', 'months')).toBe(1);
    expect(date.diff?.('2026-01-31', '2026-02-27', 'months')).toBe(0);
    expect(date.diff?.('2026-12-19', '2026-12-19', 'years')).toBe(0);
    expect(Object.is(date.diff?.('2026-12-19', '2026-12-18', 'years'), 0)).toBe(true);
    expect(date.diff?.('09:30', '17:15', 'hours')).toBe(7);
    expect(date.diff?.('17:15', '09:30', 'minutes')).toBe(-465);
    expect(date.diff?.('2026-12-19T09:30', '2026-12-20T09:29', 'days')).toBe(0);
  });

  it('counts between moments in the time zone of the first, whatever the second is in', () => {
    expect(date.diff?.('2026-12-19T00:00:00Z', '2026-12-19T10:30:00+01:00', 'hours')).toBe(9);
    expect(date.diff?.('2026-12-19T09:30:00Z', AMSTERDAM, 'milliseconds')).toBe(0);
    expect(date.diff?.('2026-03-28T12:00:00[Europe/Amsterdam]', '2026-03-29T12:00:00[Europe/Amsterdam]', 'days')).toBe(
      1,
    );
    expect(date.diff?.('2026-03-28T12:00:00[Europe/Amsterdam]', '2026-03-29T12:00:00[Europe/Amsterdam]', 'hours')).toBe(
      23,
    );
    expect(date.diff?.(1797672600000, new Date(1797672600000 + 90_000), 'minutes')).toBe(1);
  });

  it('gives the duration from one date to another as ISO 8601 text', () => {
    expect(date.between?.('2026-01-01', '2026-12-19')).toBe('P11M18D');
    expect(date.between?.('2026-01-01', '2026-12-19', 'days')).toBe('P352D');
    expect(date.between?.('2026-12-19', '2026-01-01')).toBe('-P11M18D');
    expect(date.between?.('09:30', '17:15')).toBe('PT7H45M');
    expect(date.between?.('2026-12-19T09:30', '2026-12-19T09:30')).toBe('PT0S');
    expect(date.between?.('2026-03-28T12:00:00[Europe/Amsterdam]', '2026-03-29T12:00:00[Europe/Amsterdam]')).toBe(
      'P1D',
    );
    expect(
      date.between?.('2026-03-28T12:00:00[Europe/Amsterdam]', '2026-03-29T12:00:00[Europe/Amsterdam]', 'hours'),
    ).toBe('PT23H');
  });

  it('refuses dates of different kinds, and a unit that is no unit, or that the kind has not', () => {
    fails(
      () => date.diff?.('2026-01-01', '2026-12-19T00:00:00Z', 'days'),
      "util.std.date.diff can't compare a plain date with an instant: give two of the same kind, or two moments, which are instants and zoned date-times",
    );
    fails(
      () => date.diff?.('2026-01-01', '2026-12-19', 'fortnights'),
      'util.std.date.diff needs a unit, one of year, month, week, day, hour, minute, second, millisecond, microsecond, nanosecond, or its plural, such as years',
    );
    fails(
      () => date.diff?.('2026-01-01', '2026-12-19', undefined),
      'util.std.date.diff needs a unit, one of year, month, week, day, hour, minute, second, millisecond, microsecond, nanosecond, or its plural, such as years',
    );
    fails(
      () => date.diff?.('2026-01-01', '2026-12-19', 'hours'),
      "util.std.date.diff can't use hours with a plain date, which has none",
    );
    fails(
      () => date.between?.('09:30', '10:30', 'days'),
      "util.std.date.between can't use days with a plain time, which has none",
    );
  });
});

describe('util.std.date.compare, isBefore, isAfter and isSame', () => {
  it('compares dates of a kind, and moments as the instants they are', () => {
    expect(date.compare?.('2026-01-01', '2026-12-19')).toBe(-1);
    expect(date.compare?.('2026-12-19', '2026-01-01')).toBe(1);
    expect(date.compare?.('09:30', '09:30:00.000')).toBe(0);
    expect(date.compare?.('2026-12-19T09:30', '2026-12-19T09:31')).toBe(-1);
    expect(date.compare?.('2026-12-19T09:30:00Z', AMSTERDAM)).toBe(0);
    expect(date.compare?.(1797672600000, '2026-12-19T10:30:00+01:00')).toBe(0);
    expect(['2026-12-19', '2026-01-01', '2026-06-30'].sort((a, b) => date.compare?.(a, b) as number)).toEqual([
      '2026-01-01',
      '2026-06-30',
      '2026-12-19',
    ]);
  });

  it('says whether a date is before, after or the same as another, or in the same unit', () => {
    expect(date.isBefore?.('2026-12-19T09:30:00Z', '2026-12-19T10:00:00Z')).toBe(true);
    expect(date.isBefore?.('2026-12-19T09:30:00Z', '2026-12-19T10:00:00Z', 'day')).toBe(false);
    expect(date.isAfter?.('2026-12-19', '2026-12-18')).toBe(true);
    expect(date.isAfter?.('2026-12-19', '2026-12-18', 'month')).toBe(false);
    expect(date.isSame?.('2026-12-19T09:30:00Z', AMSTERDAM)).toBe(true);
    expect(date.isSame?.('2026-12-19T09:30:00Z', '2026-12-19T23:00:00Z', 'day')).toBe(true);
    // In Amsterdam, the first's time zone, 23:30 UTC is the next day.
    expect(date.isSame?.(AMSTERDAM, '2026-12-19T23:30:00Z', 'day')).toBe(false);
    expect(date.isSame?.('2026-12-14', '2026-12-20', 'week')).toBe(true);
    expect(date.isSame?.('2026-12-13', '2026-12-14', 'week')).toBe(false);
    expect(date.isSame?.('09:30', '09:59', 'hour')).toBe(true);
  });

  it('refuses dates of different kinds', () => {
    fails(
      () => date.isBefore?.('2026-12-19', '09:30'),
      "util.std.date.isBefore can't compare a plain date with a plain time: give two of the same kind, or two moments, which are instants and zoned date-times",
    );
    fails(
      () => date.isSame?.('2026-12-19', '2026-12-19', 'hour'),
      "util.std.date.isSame can't use hours with a plain date, which has none",
    );
  });
});

describe('util.std.date.startOf, endOf and round', () => {
  it.each([
    ['2026-12-19T09:30:00Z', 'year', '2026-01-01T00:00:00Z', '2026-12-31T23:59:59.999Z'],
    ['2026-12-19T09:30:00Z', 'month', '2026-12-01T00:00:00Z', '2026-12-31T23:59:59.999Z'],
    ['2026-12-19T09:30:00Z', 'week', '2026-12-14T00:00:00Z', '2026-12-20T23:59:59.999Z'],
    ['2026-12-19T10:30:00+01:00', 'day', '2026-12-19T00:00:00+01:00', '2026-12-19T23:59:59.999+01:00'],
    ['2026-12-19T09:30:45.5Z', 'minute', '2026-12-19T09:30:00Z', '2026-12-19T09:30:59.999Z'],
    ['2026-12-19T09:30:45.5Z', 'second', '2026-12-19T09:30:45Z', '2026-12-19T09:30:45.999Z'],
    [
      '2026-03-29T12:00:00[Europe/Amsterdam]',
      'day',
      '2026-03-29T00:00:00+01:00[Europe/Amsterdam]',
      '2026-03-29T23:59:59.999+02:00[Europe/Amsterdam]',
    ],
    [
      '2026-03-29T03:30:00[Europe/Amsterdam]',
      'hour',
      '2026-03-29T03:00:00+02:00[Europe/Amsterdam]',
      '2026-03-29T03:59:59.999+02:00[Europe/Amsterdam]',
    ],
    ['2026-02-10', 'month', '2026-02-01', '2026-02-28'],
    ['2024-02-10', 'months', '2024-02-01', '2024-02-29'],
    ['2026-12-19', 'year', '2026-01-01', '2026-12-31'],
    ['2026-12-19', 'week', '2026-12-14', '2026-12-20'],
    ['2026-12-19', 'day', '2026-12-19', '2026-12-19'],
    ['23:30:15', 'hour', '23:00:00', '23:59:59.999'],
    ['2026-12-19T09:30', 'day', '2026-12-19T00:00:00', '2026-12-19T23:59:59.999'],
    ['2026-12-19T09:30', 'month', '2026-12-01T00:00:00', '2026-12-31T23:59:59.999'],
  ])('gives the start and end of %s in its %s', (value, unit, start, end) => {
    expect(date.startOf?.(value, unit)).toBe(start);
    expect(date.endOf?.(value, unit)).toBe(end);
  });

  it("refuses a unit that the kind hasn't, or that a value doesn't start", () => {
    fails(
      () => date.startOf?.('09:30', 'day'),
      "util.std.date.startOf can't use days with a plain time, which has none",
    );
    fails(
      () => date.endOf?.('2026-12-19', 'hour'),
      "util.std.date.endOf can't use hours with a plain date, which has none",
    );
    fails(
      () => date.startOf?.('2026-12-19', 'nanosecond'),
      'util.std.date.startOf needs a unit, one of year, month, week, day, hour, minute, second, millisecond, or its plural, such as years',
    );
  });

  it('rounds half up, or by the mode it is given', () => {
    expect(date.round?.('2026-12-19T09:30:31Z', 'minute')).toBe('2026-12-19T09:31:00Z');
    expect(date.round?.('2026-12-19T09:30:30Z', 'minutes')).toBe('2026-12-19T09:31:00Z');
    expect(date.round?.('2026-12-19T09:30:29Z', 'minute')).toBe('2026-12-19T09:30:00Z');
    expect(date.round?.('09:30:29', 'minute', 'ceil')).toBe('09:31:00');
    expect(date.round?.('23:59:59.6', 'second')).toBe('00:00:00');
    expect(date.round?.('2026-12-19T13:00', 'day')).toBe('2026-12-20T00:00:00');
    expect(date.round?.('2026-12-19T13:00', 'day', 'floor')).toBe('2026-12-19T00:00:00');
    expect(date.round?.('2026-12-19T10:30:00+01:00', 'hour', 'trunc')).toBe('2026-12-19T10:00:00+01:00');
    expect(date.round?.(AMSTERDAM, 'hour')).toBe('2026-12-19T11:00:00+01:00[Europe/Amsterdam]');
  });

  it("refuses to round a plain date, to more than a day, or by a mode that isn't one", () => {
    fails(
      () => date.round?.('2026-12-19', 'day'),
      "util.std.date.round can't round a plain date, which is whole days: use util.std.date.startOf for its week, month or year",
    );
    fails(
      () => date.round?.('2026-12-19T09:30', 'month'),
      'util.std.date.round needs a unit, one of day, hour, minute, second, millisecond, microsecond, nanosecond, or its plural, such as days',
    );
    fails(
      () => date.round?.('2026-12-19T09:30', 'hour', 'up'),
      'util.std.date.round rounds by one of halfExpand, ceil, floor, expand, trunc, halfCeil, halfFloor, halfTrunc, halfEven: give one of them as its mode, or none for halfExpand',
    );
  });
});

describe('util.std.date.set and fromParts', () => {
  it('sets the fields that a kind has', () => {
    expect(date.set?.('2026-12-19', { day: 1 })).toBe('2026-12-01');
    expect(date.set?.('2026-12-19', Object.freeze({ year: 2027, month: 1 }))).toBe('2027-01-19');
    expect(date.set?.('09:30', { minute: 0, second: 5, millisecond: 7 })).toBe('09:00:05.007');
    expect(date.set?.('2026-12-19T09:30:00Z', { hour: 0 })).toBe('2026-12-19T00:30:00Z');
    expect(date.set?.(AMSTERDAM, { month: 7 })).toBe('2026-07-19T10:30:00+02:00[Europe/Amsterdam]');
    expect(date.set?.('2026-12-19T09:30', {})).toBe('2026-12-19T09:30:00');
  });

  it("refuses a field out of its range, one the kind hasn't, and a field that isn't a whole number", () => {
    fails(
      () => date.set?.('2026-01-31', { month: 2 }),
      'util.std.date.set gives no valid plain date: a field is out of its range, such as a day past the end of its month',
    );
    fails(
      () => date.set?.('2026-12-19', { hour: 1 }),
      "util.std.date.set has no field 'hour' for a plain date: its fields are year, month, day",
    );
    fails(() => date.set?.('2026-12-19', { day: 1.5 }), "util.std.date.set needs a whole number as 'day'");
    fails(() => date.set?.('2026-12-19', 'day'), 'util.std.date.set needs an object of fields, such as { day: 1 }');
  });

  it('gives a date of its parts, of the kind that they make', () => {
    expect(date.fromParts?.({ year: 2026, month: 12, day: 19 })).toBe('2026-12-19');
    expect(date.fromParts?.({ hour: 9, minute: 30 })).toBe('09:30:00');
    expect(date.fromParts?.({ year: 2026, month: 12, day: 19, hour: 9, minute: 30 })).toBe('2026-12-19T09:30:00');
    expect(
      date.fromParts?.({ year: 2026, month: 12, day: 19, hour: 10, minute: 30, timeZone: 'Europe/Amsterdam' }),
    ).toBe(AMSTERDAM);
    // The hour that summer time skips is the hour after it.
    expect(date.fromParts?.({ year: 2026, month: 3, day: 29, hour: 2, minute: 30, timeZone: 'Europe/Amsterdam' })).toBe(
      '2026-03-29T03:30:00+02:00[Europe/Amsterdam]',
    );
  });

  it('refuses parts that make no date', () => {
    fails(
      () => date.fromParts?.({}),
      'util.std.date.fromParts needs the parts of a date or a time, such as { year: 2026, month: 12, day: 19 }',
    );
    fails(
      () => date.fromParts?.({ year: 2026, month: 12 }),
      'util.std.date.fromParts needs year, month and day together',
    );
    fails(
      () => date.fromParts?.({ hour: 9, timeZone: 'UTC' }),
      'util.std.date.fromParts needs year, month and day for a zoned date-time',
    );
    fails(
      () => date.fromParts?.({ year: 2026, month: 2, day: 30 }),
      'util.std.date.fromParts gives no valid plain date: a field is out of its range, such as a day past the end of its month',
    );
    fails(
      () => date.fromParts?.({ year: 2026, month: 12, day: 19, dayOfWeek: 6 }),
      "util.std.date.fromParts has no field 'dayOfWeek' for a date or a time: its fields are year, month, day, hour, minute, second, millisecond, microsecond, nanosecond, timeZone",
    );
    fails(
      () => date.fromParts?.('2026-12-19'),
      'util.std.date.fromParts needs an object of the parts of a date or a time, such as { year: 2026, month: 12, day: 19 }',
    );
  });
});

describe('util.std.date in time zones', () => {
  it('puts a date in a time zone', () => {
    expect(date.toZone?.('2026-12-19T09:30:00Z', 'Asia/Tokyo')).toBe('2026-12-19T18:30:00+09:00[Asia/Tokyo]');
    expect(date.toZone?.(AMSTERDAM, 'America/New_York')).toBe('2026-12-19T04:30:00-05:00[America/New_York]');
    expect(date.toZone?.('2026-12-19T09:30', 'Europe/Amsterdam')).toBe('2026-12-19T09:30:00+01:00[Europe/Amsterdam]');
    expect(date.toZone?.('2026-12-19', 'Europe/Amsterdam')).toBe('2026-12-19T00:00:00+01:00[Europe/Amsterdam]');
    expect(date.toZone?.('2026-12-19T09:30:00Z', '+05:30')).toBe('2026-12-19T15:00:00+05:30[+05:30]');
    expect(date.toZone?.(1797672600000, 'UTC')).toBe('2026-12-19T09:30:00+00:00[UTC]');
    // The hour that summer time skips is the hour after it.
    expect(date.toZone?.('2026-03-29T02:30', 'Europe/Amsterdam')).toBe('2026-03-29T03:30:00+02:00[Europe/Amsterdam]');
  });

  it('refuses a time zone it knows not, without saying it', () => {
    for (const zone of ['Nowhere/Town', 'Europe/Amsterdan', '']) {
      fails(
        () => date.toZone?.('2026-12-19T09:30:00Z', zone),
        'util.std.date.toZone knows no time zone of that name: give a name of the IANA database, such as "Europe/Amsterdam" or "UTC", or an offset, such as "+01:00"',
      );
    }
    fails(
      () => date.toZone?.('2026-12-19T09:30:00Z', 1),
      'util.std.date.toZone needs a time zone as text, such as "Europe/Amsterdam", "UTC" or "+01:00"',
    );
    fails(
      () => date.toZone?.('09:30', 'UTC'),
      "util.std.date.toZone can't put a plain time in a time zone, which needs a date: give it a date first",
    );
  });

  it('gives the instant of a moment, and the plain values of a date', () => {
    expect(date.toInstant?.(AMSTERDAM)).toBe('2026-12-19T09:30:00Z');
    expect(date.toInstant?.('2026-12-19T10:30:00+01:00')).toBe('2026-12-19T09:30:00Z');
    expect(date.toInstant?.(new Date(1797672600000))).toBe('2026-12-19T09:30:00Z');
    expect(date.toPlainDate?.('2026-12-19T23:30:00Z')).toBe('2026-12-19');
    expect(date.toPlainDate?.('2026-12-19T23:30:00Z', 'Europe/Amsterdam')).toBe('2026-12-20');
    expect(date.toPlainDate?.(AMSTERDAM)).toBe('2026-12-19');
    expect(date.toPlainDate?.('2026-12-19T09:30')).toBe('2026-12-19');
    expect(date.toPlainDate?.('2026-12-19')).toBe('2026-12-19');
    expect(date.toPlainTime?.('2026-12-19T09:30:00Z', 'Europe/Amsterdam')).toBe('10:30:00');
    expect(date.toPlainTime?.('2026-12-19T10:30:00+01:00')).toBe('10:30:00');
    expect(date.toPlainTime?.('2026-12-19T09:30')).toBe('09:30:00');
    expect(date.toPlainTime?.('09:30')).toBe('09:30:00');
    expect(date.toPlainDateTime?.('2026-12-19')).toBe('2026-12-19T00:00:00');
    expect(date.toPlainDateTime?.(AMSTERDAM)).toBe('2026-12-19T10:30:00');
    expect(date.toPlainDateTime?.('2026-12-19T09:30:00Z', 'Asia/Tokyo')).toBe('2026-12-19T18:30:00');
  });

  it("refuses what a kind hasn't", () => {
    const moment = "isn't a moment: give it a time zone with util.std.date.toZone first";
    fails(
      () => date.toInstant?.('2026-12-19T09:30'),
      `util.std.date.toInstant can't make an instant of it: a plain date-time ${moment}`,
    );
    fails(
      () => date.toPlainDate?.('09:30'),
      "util.std.date.toPlainDate can't give the date of a plain time, which has none",
    );
    fails(
      () => date.toPlainTime?.('2026-12-19'),
      "util.std.date.toPlainTime can't give the time of a plain date, which has none",
    );
    fails(
      () => date.toPlainDateTime?.('09:30'),
      "util.std.date.toPlainDateTime can't give the date-time of a plain time, which has no date",
    );
    fails(
      () => date.toPlainDate?.('2026-12-19T09:30', 'UTC'),
      "util.std.date.toPlainDate can't read a plain date-time in a time zone: only an instant or a zoned date-time is a moment",
    );
  });
});

describe('util.std.date.parts', () => {
  it('gives the parts of a moment, in its own time zone or the one given', () => {
    expect(date.parts?.(AMSTERDAM)).toEqual({
      year: 2026,
      month: 12,
      day: 19,
      hour: 10,
      minute: 30,
      second: 0,
      millisecond: 0,
      microsecond: 0,
      nanosecond: 0,
      dayOfWeek: 6,
      dayOfYear: 353,
      weekOfYear: 51,
      yearOfWeek: 2026,
      daysInMonth: 31,
      daysInYear: 365,
      inLeapYear: false,
      offset: '+01:00',
      timeZone: 'Europe/Amsterdam',
    });
    expect(date.parts?.('2026-12-19T23:30:00Z', 'Europe/Amsterdam')).toMatchObject({
      day: 20,
      hour: 0,
      offset: '+01:00',
    });
    expect(date.parts?.('2026-12-19T23:30:00Z')).toMatchObject({
      day: 19,
      hour: 23,
      offset: '+00:00',
      timeZone: 'UTC',
    });
    expect(date.parts?.('2026-07-01T12:00:00-04:00')).toMatchObject({ hour: 12, offset: '-04:00', timeZone: '-04:00' });
    expect(date.parts?.('2026-07-01T12:00:00[Europe/Amsterdam]')).toMatchObject({ offset: '+02:00' });
  });

  it('gives the parts that a plain value has', () => {
    expect(date.parts?.('2024-02-29')).toEqual({
      year: 2024,
      month: 2,
      day: 29,
      dayOfWeek: 4,
      dayOfYear: 60,
      weekOfYear: 9,
      yearOfWeek: 2024,
      daysInMonth: 29,
      daysInYear: 366,
      inLeapYear: true,
    });
    expect(date.parts?.('09:30:15.123')).toEqual({
      hour: 9,
      minute: 30,
      second: 15,
      millisecond: 123,
      microsecond: 0,
      nanosecond: 0,
    });
    expect(Object.keys(date.parts?.('2026-12-19T09:30') as object)).toEqual([
      'year',
      'month',
      'day',
      'hour',
      'minute',
      'second',
      'millisecond',
      'microsecond',
      'nanosecond',
      'dayOfWeek',
      'dayOfYear',
      'weekOfYear',
      'yearOfWeek',
      'daysInMonth',
      'daysInYear',
      'inLeapYear',
    ]);
    // 1 January 2027 is in the last ISO week of 2026.
    expect(date.parts?.('2027-01-01')).toMatchObject({ dayOfWeek: 5, weekOfYear: 53, yearOfWeek: 2026 });
  });
});

describe('util.std.date.epoch and fromEpoch', () => {
  it('gives the milliseconds since 1970 of a moment, and the moment of them', () => {
    expect(date.epoch?.('2026-12-19T09:30:00Z')).toBe(1797672600000);
    expect(date.epoch?.(AMSTERDAM)).toBe(1797672600000);
    expect(date.epoch?.(new Date(1797672600000))).toBe(1797672600000);
    expect(date.fromEpoch?.(1797672600000)).toBe('2026-12-19T09:30:00Z');
    expect(date.fromEpoch?.(1797672600000, 'Europe/Amsterdam')).toBe(AMSTERDAM);
  });

  it('refuses what is no moment, or no number', () => {
    fails(
      () => date.epoch?.('2026-12-19'),
      "util.std.date.epoch can't count the milliseconds since 1970 of it: a plain date isn't a moment: give it a time zone with util.std.date.toZone first",
    );
    fails(
      () => date.fromEpoch?.('1797672600000'),
      'util.std.date.fromEpoch needs epoch milliseconds as a whole number of milliseconds since 1970',
    );
    fails(
      () => date.fromEpoch?.(1.5),
      'util.std.date.fromEpoch needs epoch milliseconds as a whole number of milliseconds since 1970',
    );
  });
});

describe('util.std.date.format', () => {
  it('writes the tokens of Day.js, in the time zone given', () => {
    expect(date.format?.('2026-12-19T09:30:00Z', 'YYYY-MM-DD HH:mm', 'Europe/Amsterdam')).toBe('2026-12-19 10:30');
    expect(date.format?.('2026-12-19T09:30:00Z', 'YYYY-MM-DD HH:mm')).toBe('2026-12-19 09:30');
    expect(date.format?.('2026-12-19T23:30:00Z', 'YYYY-MM-DD', 'Europe/Amsterdam')).toBe('2026-12-20');
    expect(
      date.format?.('2026-12-19T09:05:07.042+01:00[Europe/Amsterdam]', 'dddd, MMMM Do YYYY [at] h:mm:ss.SSS A Z ZZ'),
    ).toBe('Saturday, December 19th 2026 at 9:05:07.042 AM +01:00 +0100');
    expect(date.format?.('2026-12-19T09:05:07Z', 'YYYY-MM-DDTHH:mm:ssZ')).toBe('2026-12-19T09:05:07+00:00');
    expect(date.format?.('2026-12-19T09:05:07Z', 'YY M D d dd ddd MMM Q W WW GGGG X x')).toBe(
      '26 12 19 6 Sa Sat Dec 4 51 51 2026 1797671107 1797671107000',
    );
    expect(date.format?.('2026-12-19T00:05:07Z', 'H HH h hh k kk m mm s ss a')).toBe('0 00 12 12 24 24 5 05 7 07 am');
    expect(date.format?.('2026-12-19T13:05:07Z', 'h A')).toBe('1 PM');
    expect(date.format?.('2026-12-19', '[Week] W [of] GGGG, [the] Do')).toBe('Week 51 of 2026, the 19th');
  });

  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [22, '22nd'],
    [23, '23rd'],
    [31, '31st'],
  ])('writes the day %d as %s', (day, written) => {
    expect(date.format?.(`2026-12-${String(day).padStart(2, '0')}`, 'Do')).toBe(written);
  });

  it("writes only what a kind has, and refuses a token it doesn't know", () => {
    expect(date.format?.('2026-12-19', 'DD/MM/YYYY')).toBe('19/12/2026');
    expect(date.format?.('09:30', 'h:mm a')).toBe('9:30 am');
    fails(
      () => date.format?.('2026-12-19', 'HH:mm'),
      "util.std.date.format can't write HH for a plain date, which has no time",
    );
    fails(
      () => date.format?.('09:30', 'YYYY'),
      "util.std.date.format can't write YYYY for a plain time, which has no date",
    );
    fails(
      () => date.format?.('2026-12-19T09:30', 'HH:mm Z'),
      "util.std.date.format can't write Z for a plain date-time, which has no offset, since it is no moment",
    );
    fails(
      () => date.format?.('2026-12-19', 'yyyy-MM-dd'),
      'util.std.date.format has no token yyyy: write those of Day.js, such as YYYY, MM, DD, HH, mm, ss and SSS, and text in brackets, as [at]',
    );
    fails(
      () => date.format?.('2026-12-19', 'YYYY [at'),
      'util.std.date.format has a [ in its pattern that no ] closes: put text in brackets, as [at]',
    );
    fails(
      () => date.format?.('2026-12-19', undefined),
      'util.std.date.format needs a pattern as text, such as "YYYY-MM-DD HH:mm"',
    );
    fails(
      () => date.format?.('2026-12-19', 'YYYY', 'Europe/Amsterdam'),
      "util.std.date.format can't read a plain date in a time zone: only an instant or a zoned date-time is a moment",
    );
  });
});

describe('util.std.date.formatLocale', () => {
  it('writes a date for a locale, with the options of Intl.DateTimeFormat', () => {
    expect(date.formatLocale?.('2026-12-19', 'en-GB', { dateStyle: 'full' })).toBe('Saturday, 19 December 2026');
    expect(date.formatLocale?.('2026-12-19', 'nl-NL', Object.freeze({ day: 'numeric', month: 'long' }))).toBe(
      '19 december',
    );
    expect(date.formatLocale?.('2026-12-19', 'en-US')).toBe('12/19/2026');
    expect(date.formatLocale?.('09:30', 'en-GB')).toBe('09:30:00');
    expect(date.formatLocale?.('09:30', 'nl-NL')).toBe('09:30:00');
    expect(date.formatLocale?.('2026-12-19T09:30', 'en-GB', { dateStyle: 'medium', timeStyle: 'short' })).toBe(
      '19 Dec 2026, 09:30',
    );
    expect(date.formatLocale?.('2026-12-19T09:30:00Z', 'en-GB', { timeStyle: 'short' })).toBe('09:30');
    expect(
      date.formatLocale?.('2026-12-19T09:30:00Z', 'en-GB', { timeStyle: 'short', timeZone: 'Europe/Amsterdam' }),
    ).toBe('10:30');
    expect(date.formatLocale?.('2026-12-19T10:30:00+01:00', 'en-GB', { timeStyle: 'short' })).toBe('10:30');
    expect(date.formatLocale?.(AMSTERDAM, ['en-GB'])).toBe('19/12/2026, 10:30:00 CET');
  });

  it('writes the date, the time or both, as the kind has them, when the options name no part or style', () => {
    expect(date.formatLocale?.('09:30', 'en-GB', { hour12: true })).toBe('9:30:00 am');
    expect(date.formatLocale?.('13:30', 'en-US', { hourCycle: 'h23' })).toBe('13:30:00');
    expect(date.formatLocale?.('2026-12-19T13:30', 'en-US', { hourCycle: 'h23' })).toBe('12/19/2026, 13:30:00');
    expect(date.formatLocale?.('2026-12-19T09:30:00Z', 'en-GB', { era: 'short' })).toBe('19/12/2026 AD, 09:30:00');
    expect(date.formatLocale?.('2026-12-19', 'en-GB', { era: 'short' })).toBe('19/12/2026 AD');
    expect(date.formatLocale?.(AMSTERDAM, 'en-GB', { timeZoneName: 'long' })).toBe(
      '19/12/2026, 10:30:00 Central European Standard Time',
    );
    // A part, as Intl.DateTimeFormat takes them, is written alone.
    expect(date.formatLocale?.('2026-12-19', 'en-GB', { weekday: 'long' })).toBe('Saturday');
    expect(date.formatLocale?.('09:30', 'en-GB', { dayPeriod: 'long' })).toBe('in the morning');
  });

  it("writes then what Intl.DateTimeFormat writes by default, as a Date's toLocaleString does", () => {
    const at = new Date(Date.UTC(2026, 11, 19, 9, 30, 5));
    for (const locale of ['en-GB', 'en-US', 'nl-NL', 'de-DE', 'fr-FR', 'ja-JP', 'ar-EG', 'sv-SE']) {
      const times: Intl.DateTimeFormatOptions[] = [
        {},
        { hour12: true },
        { hourCycle: 'h23' },
        { numberingSystem: 'arab' },
      ];
      for (const options of times) {
        const utc = { ...options, timeZone: 'UTC' };
        expect(date.formatLocale?.('09:30:05', locale, options)).toBe(at.toLocaleTimeString(locale, utc));
        expect(date.formatLocale?.('2026-12-19T09:30:05', locale, options)).toBe(at.toLocaleString(locale, utc));
        expect(date.formatLocale?.('2026-12-19T09:30:05Z', locale, options)).toBe(at.toLocaleString(locale, utc));
      }
      const dates: Intl.DateTimeFormatOptions[] = [{}, { era: 'short' }, { calendar: 'hebrew' }];
      for (const options of dates) {
        const utc = { ...options, timeZone: 'UTC' };
        expect(date.formatLocale?.('2026-12-19', locale, options)).toBe(at.toLocaleDateString(locale, utc));
        expect(date.formatLocale?.('2026-12-19T09:30:05', locale, options)).toBe(at.toLocaleString(locale, utc));
      }
    }
  });

  it('takes an option that is undefined as one left out, as Intl.DateTimeFormat does', () => {
    expect(date.formatLocale?.('09:30', 'en-GB', { hour: undefined })).toBe('09:30:00');
    expect(date.formatLocale?.('09:30', 'en-GB', { dateStyle: undefined, hour12: true })).toBe('9:30:00 am');
    expect(date.formatLocale?.('2026-12-19T09:30', 'en-GB', { year: undefined })).toBe('19/12/2026, 09:30:00');
    expect(date.formatLocale?.('2026-12-19T09:30', 'en-GB', { dateStyle: undefined })).toBe('19/12/2026, 09:30:00');
    expect(date.formatLocale?.('2026-12-19T09:30', 'en-GB', { timeZone: undefined, timeZoneName: undefined })).toBe(
      '19/12/2026, 09:30:00',
    );
    expect(date.formatLocale?.('2026-12-19', 'en-GB', { timeStyle: undefined, month: 'long' })).toBe('December');
    expect(date.formatLocale?.('2026-12-19T09:30:00Z', 'en-GB', { timeStyle: 'short', timeZone: undefined })).toBe(
      '09:30',
    );
    expect(date.formatLocale?.(AMSTERDAM, 'en-GB', { timeZoneName: undefined })).toBe('19/12/2026, 10:30:00 CET');
    // An option it hasn't fails whatever its value, as a field of a duration does.
    fails(
      () => date.formatLocale?.('2026-12-19', 'en-GB', { style: undefined }),
      "util.std.date.formatLocale has no option 'style': its options are dateStyle, weekday, era, year, month, day, timeStyle, dayPeriod, hour, minute, second, fractionalSecondDigits, hour12, hourCycle, timeZone, timeZoneName, calendar, numberingSystem",
    );
  });

  it("writes for a locale that Intl.DateTimeFormat has, and never for the host's", () => {
    const unknown =
      'util.std.date.formatLocale knows no locale of that language: give one that Intl.DateTimeFormat has, such as "en-GB" or "nl-NL"';
    fails(() => date.formatLocale?.('2026-12-19', 'zz'), unknown);
    fails(() => date.formatLocale?.('2026-12-19', 'und', { dateStyle: 'full' }), unknown);
    fails(() => date.formatLocale?.('2026-12-19', ['zz', 'qaa']), unknown);
    // The first of a list that it has.
    expect(date.formatLocale?.('2026-12-19', ['zz', 'nl-NL'], { month: 'long' })).toBe('december');
  });

  it("refuses a locale or options it can't use, and parts a kind hasn't", () => {
    fails(
      () => date.formatLocale?.('2026-12-19', 'en_GB'),
      'util.std.date.formatLocale needs a locale as BCP 47 writes it, such as "en-GB" or "nl-NL"',
    );
    fails(
      () => date.formatLocale?.('2026-12-19', undefined),
      'util.std.date.formatLocale needs a locale as text, such as "en-GB" or "nl-NL", or a list of them',
    );
    fails(
      () => date.formatLocale?.('2026-12-19', 'en-GB', { timeStyle: 'short' }),
      "util.std.date.formatLocale can't write the time of a plain date, which has none: leave out 'timeStyle'",
    );
    fails(
      () => date.formatLocale?.('09:30', 'en-GB', { year: 'numeric' }),
      "util.std.date.formatLocale can't write the date of a plain time, which has none: leave out 'year'",
    );
    fails(
      () => date.formatLocale?.('2026-12-19T09:30', 'en-GB', { timeZone: 'UTC' }),
      "util.std.date.formatLocale can't write a time zone for a plain date-time, which has none: leave out 'timeZone'",
    );
    fails(
      () => date.formatLocale?.('2026-12-19', 'en-GB', { style: 'full' }),
      "util.std.date.formatLocale has no option 'style': its options are dateStyle, weekday, era, year, month, day, timeStyle, dayPeriod, hour, minute, second, fractionalSecondDigits, hour12, hourCycle, timeZone, timeZoneName, calendar, numberingSystem",
    );
    fails(
      () => date.formatLocale?.('2026-12-19', 'en-GB', { dateStyle: 'full', year: 'numeric' }),
      "util.std.date.formatLocale can't format with these options: dateStyle and timeStyle can't go with the options of the parts, such as year or hour, and each option needs a value that Intl.DateTimeFormat knows",
    );
    fails(
      () => date.formatLocale?.('2026-12-19', 'en-GB', 'full'),
      'util.std.date.formatLocale takes the options of Intl.DateTimeFormat as an object, such as { dateStyle: "long" }',
    );
  });
});

describe('util.std.date.duration and total', () => {
  it('writes a duration as ISO 8601 text', () => {
    expect(date.duration?.({ hours: 1, minutes: 30 })).toBe('PT1H30M');
    expect(date.duration?.('pt90m')).toBe('PT90M');
    expect(date.duration?.({ days: -2 })).toBe('-P2D');
    expect(date.duration?.('+P1Y2M3W4DT5H6M7.5S')).toBe('P1Y2M3W4DT5H6M7.5S');
    expect(date.duration?.('P1MT1M')).toBe('P1MT1M');
  });

  it('refuses text that gives a unit twice or out of order, whichever Temporal reads it', () => {
    const twice =
      "can't read the text as a duration: it gives a unit twice or out of order, as ISO 8601 text doesn't: give each unit at most once, in the order of P1Y2M3W4DT5H6M7S";
    fails(() => date.duration?.('P1D2D'), `util.std.date.duration ${twice}`);
    fails(() => date.duration?.('PT1S1S'), `util.std.date.duration ${twice}`);
    fails(() => date.total?.('PT1H2H', 'minutes'), `util.std.date.total ${twice}`);
    fails(() => date.subtract?.('09:30', 'PT1M1M'), `util.std.date.subtract ${twice}`);
    // Text that is no duration says so.
    fails(
      () => date.duration?.('P1DT'),
      "util.std.date.duration can't read the text as a duration: give ISO 8601 text, such as P1DT2H, or an object, such as { days: 1, hours: 2 }",
    );
  });

  it('gives the length of a duration in a unit, counted from a date when it must be', () => {
    expect(date.total?.('PT1H30M', 'minutes')).toBe(90);
    expect(date.total?.({ minutes: 90 }, 'hours')).toBe(1.5);
    expect(date.total?.('P1D', 'hours')).toBe(24);
    expect(date.total?.('P1M', 'days', '2026-02-01')).toBe(28);
    expect(date.total?.('P1D', 'hours', '2026-03-28T12:00:00[Europe/Amsterdam]')).toBe(23);
    fails(
      () => date.total?.('P1M', 'days'),
      'util.std.date.total needs a date to count from as its third argument, since years, months and weeks differ in length, and so do days in a time zone',
    );
    fails(
      () => date.total?.('P1D', 'hours', '09:30'),
      "util.std.date.total can't count from a plain time, which has no date: give a date to count from",
    );
  });
});
