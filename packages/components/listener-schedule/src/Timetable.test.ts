import { describe, expect, it } from '@jest/globals';
import { checkTimezone, Timetable } from './Timetable';

// The first `count` times the timetable is due after `after`.
function times(timetable: Timetable, after: string, count: number): string[] {
  const due: string[] = [];
  let from = new Date(after);
  for (let index = 0; index < count; index += 1) {
    const next = timetable.next(from);
    if (next === undefined) {
      break;
    }
    due.push(next.toISOString());
    from = next;
  }
  return due;
}

describe('Timetable.next', () => {
  it.each([
    [
      'a fixed time, in the zone',
      '0 2 * * *',
      'Europe/Amsterdam',
      '2026-11-22T00:59:59.999Z',
      ['2026-11-22T01:00:00.000Z'],
    ],
    [
      'the next time, not the one it is at',
      '0 2 * * *',
      'Europe/Amsterdam',
      '2026-11-22T01:00:00.000Z',
      ['2026-11-23T01:00:00.000Z'],
    ],
    [
      'seconds, first of six fields',
      '*/15 * * * * *',
      'UTC',
      '2026-11-22T00:00:00.500Z',
      ['2026-11-22T00:00:15.000Z', '2026-11-22T00:00:30.000Z'],
    ],
    ['names of days, in a range', '0 9 * * MON-FRI', 'UTC', '2026-11-21T12:00:00.000Z', ['2026-11-23T09:00:00.000Z']],
    ['names of months', '0 0 1 JAN *', 'UTC', '2026-11-22T00:00:00.000Z', ['2027-01-01T00:00:00.000Z']],
    ['Sunday as 7', '0 0 * * 7', 'UTC', '2026-11-22T00:00:00.000Z', ['2026-11-29T00:00:00.000Z']],
    ['a nickname', '@daily', 'UTC', '2026-11-22T00:00:00.000Z', ['2026-11-23T00:00:00.000Z']],
    ['a nickname in capitals', '@HOURLY', 'UTC', '2026-11-22T00:00:00.000Z', ['2026-11-22T01:00:00.000Z']],
    ['@midnight', '@midnight', 'UTC', '2026-11-22T12:00:00.000Z', ['2026-11-23T00:00:00.000Z']],
    ['space around it', '  0 0 * * *  ', 'UTC', '2026-11-22T12:00:00.000Z', ['2026-11-23T00:00:00.000Z']],
    ['the last day of the month, L', '0 0 L * *', 'UTC', '2026-11-22T00:00:00.000Z', ['2026-11-30T00:00:00.000Z']],
    ['the nearest weekday, W', '0 0 15W * *', 'UTC', '2026-11-01T00:00:00.000Z', ['2026-11-16T00:00:00.000Z']],
    ['the second Friday, #', '0 0 * * 5#2', 'UTC', '2026-11-22T00:00:00.000Z', ['2026-12-11T00:00:00.000Z']],
    [
      'a day of month or a day of week',
      '0 9 1 * MON',
      'UTC',
      '2026-11-22T00:00:00.000Z',
      ['2026-11-23T09:00:00.000Z', '2026-11-30T09:00:00.000Z', '2026-12-01T09:00:00.000Z'],
    ],
    ['29 February, in leap years', '0 0 29 2 *', 'UTC', '2026-11-22T00:00:00.000Z', ['2028-02-29T00:00:00.000Z']],
  ])('is due at %s', (_, expression, timezone, after, expected) => {
    expect(times(new Timetable(expression, timezone), after, expected.length)).toEqual(expected);
  });

  // The clocks go forward at 02:00 CET on 29 March 2026, to 03:00 CEST, and
  // back at 03:00 CEST on 25 October, to 02:00 CET.
  it.each([
    [
      'a fixed time the clocks skip runs at the first time after the gap',
      '30 2 * * *',
      '2026-03-28T12:00:00.000Z',
      ['2026-03-29T01:00:00.000Z', '2026-03-30T00:30:00.000Z'],
    ],
    [
      'a list of times is fixed too',
      '30 2,14 * * *',
      '2026-03-28T12:00:00.000Z',
      ['2026-03-28T13:30:00.000Z', '2026-03-29T01:00:00.000Z', '2026-03-29T12:30:00.000Z'],
    ],
    [
      'an interval skips the times the clocks skip',
      '*/30 * * * *',
      '2026-03-29T00:15:00.000Z',
      ['2026-03-29T00:30:00.000Z', '2026-03-29T01:00:00.000Z', '2026-03-29T01:30:00.000Z'],
    ],
    [
      'a fixed time the clocks repeat runs once, the first time',
      '30 2 * * *',
      '2026-10-24T12:00:00.000Z',
      ['2026-10-25T00:30:00.000Z', '2026-10-26T01:30:00.000Z'],
    ],
    [
      'a list of times repeated runs each once',
      '30 2,14 * * *',
      '2026-10-24T12:00:00.000Z',
      ['2026-10-24T12:30:00.000Z', '2026-10-25T00:30:00.000Z', '2026-10-25T13:30:00.000Z'],
    ],
    [
      'an interval runs the times the clocks repeat twice',
      '*/30 * * * *',
      '2026-10-24T23:45:00.000Z',
      [
        '2026-10-25T00:00:00.000Z',
        '2026-10-25T00:30:00.000Z',
        '2026-10-25T01:00:00.000Z',
        '2026-10-25T01:30:00.000Z',
        '2026-10-25T02:00:00.000Z',
      ],
    ],
  ])('on the days the clocks change in Amsterdam, %s', (_, expression, after, expected) => {
    expect(times(new Timetable(expression, 'Europe/Amsterdam'), after, expected.length)).toEqual(expected);
  });

  it('is never due again after the last year it knows', () => {
    expect(new Timetable('0 0 1 1 *', 'UTC').next(new Date('9999-06-01T00:00:00.000Z'))).toBeUndefined();
  });
});

describe('Timetable.dateOf', () => {
  it.each([
    ['UTC', '2026-11-22T23:30:00.000Z', '2026-11-22'],
    ['Europe/Amsterdam', '2026-11-22T23:30:00.000Z', '2026-11-23'],
    ['America/New_York', '2026-11-23T03:00:00.000Z', '2026-11-22'],
    ['Pacific/Kiritimati', '2026-12-31T10:00:00.000Z', '2027-01-01'],
  ])('gives the day in %s', (timezone, time, expected) => {
    expect(new Timetable('@daily', timezone).dateOf(new Date(time))).toBe(expected);
  });
});

describe('new Timetable', () => {
  it('keeps the expression and the time zone as written', () => {
    const timetable = new Timetable('0 7 * * MON-FRI', 'Europe/Amsterdam');
    expect([timetable.expression, timetable.timezone]).toEqual(['0 7 * * MON-FRI', 'Europe/Amsterdam']);
  });

  it.each([
    ['a value out of range', '0 25 * * *', /'0 25 \* \* \*' is not valid: Invalid value for hour: 25$/],
    ['four fields', '* * * *', /has 4 fields, where it needs five/],
    ['seven fields, with a year', '0 0 0 * * * 2026', /has 7 fields, where it needs five/],
    ['nothing', '', /has 0 fields/],
    ['@reboot', '@reboot', /a service can't tell when its host started/],
    ['an unknown nickname', '@sometimes', /a nickname is one of @yearly, @annually, @monthly/],
    ['words', 'a b c d e', /'a b c d e' is not valid/],
    ['a stepped range that ends outside its field', '1-60/10 * * * *', /is not valid: Invalid value for minute: 60$/],
    ['a step of 0', '*/0 * * * *', /is not valid/],
    ['30 February', '0 0 30 2 *', /'0 0 30 2 \*' is never due/],
  ])('refuses %s', (_, expression, message) => {
    expect(() => new Timetable(expression, 'UTC')).toThrow(message);
  });

  it('refuses a time zone that is not one', () => {
    expect(() => new Timetable('@daily', 'Europe/Amsterdan')).toThrow(
      "'Europe/Amsterdan' is not a time zone: name one of the IANA database, such as Europe/Amsterdam, or UTC",
    );
  });
});

describe('checkTimezone', () => {
  it.each(['UTC', 'Europe/Amsterdam', 'Asia/Kolkata'])('accepts %s', (timezone) => {
    expect(() => {
      checkTimezone(timezone);
    }).not.toThrow();
  });

  it('refuses a name that is not a time zone', () => {
    expect(() => {
      checkTimezone('Mars/Olympus_Mons');
    }).toThrow("'Mars/Olympus_Mons' is not a time zone");
  });
});
