import { describe, expect, it } from '@jest/globals';
import { base64, date, jsonpath, lodash, uuid } from './util';

// The CLI Distribution's helpers, the Standard Distribution's (RT-020 to
// RT-025), which its services.yaml mounts on util. How the engines check and call them is tested
// in their packages, and end to end in packages/qa (NFR-019).

const users = [
  { name: 'Ann', age: 30, country: 'NL' },
  { name: 'Bob', age: 12, country: 'NL' },
  { name: 'Cy', age: 40, country: 'AU' },
];

describe('lodash (RT-021)', () => {
  it("offers lodash's functions", () => {
    const { groupBy, mapValues } = lodash as {
      groupBy: (list: unknown[], key: string) => Record<string, unknown[]>;
      mapValues: (value: object, map: (group: unknown[]) => number) => object;
    };
    expect(mapValues(groupBy(users, 'country'), (group) => group.length)).toEqual({ NL: 2, AU: 1 });
  });

  it.each([
    'template',
    'templateSettings',
    'runInContext',
    'mixin',
    'noConflict',
    'chain',
    'random',
    'shuffle',
    'sample',
    'sampleSize',
    'now',
    'uniqueId',
    'debounce',
    'throttle',
    'delay',
    'defer',
  ])('leaves out %s', (name) => {
    expect(Object.hasOwn(lodash, name)).toBe(false);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(lodash)).toBe(true);
  });
});

describe('jsonpath (RT-022)', () => {
  it('gives what a query matches, as a list, filters included', () => {
    expect(jsonpath({ users }, '$.users[?(@.age > 18)].name')).toEqual(['Ann', 'Cy']);
    expect(jsonpath({ name: 'Ada' }, '$.name')).toEqual(['Ada']);
  });

  it('does not run code in a filter', () => {
    expect(() => jsonpath({ users }, "$.users[?(@.constructor.constructor('return process')())]")).toThrow();
  });
});

describe('date (RT-023)', () => {
  it('parses and formats dates in UTC', () => {
    expect(date('2026-03-01T23:30:00+11:00').add(1, 'day').format('YYYY-MM-DD HH:mm')).toBe('2026-03-02 12:30');
  });

  it.each([undefined, null])('refuses %s, for the current time', (value) => {
    expect(() => date(value)).toThrow('util.date needs a value: the current time would differ on every run');
  });
});

describe('base64 (RT-024)', () => {
  it('encodes and decodes strings', () => {
    expect(base64.encode('hi')).toBe('aGk=');
    expect(base64.decode('aGk=')).toBe('hi');
  });

  it('refuses anything but a string', () => {
    expect(() => base64.encode(1)).toThrow('util.base64.encode needs a string');
    expect(() => base64.decode(null)).toThrow('util.base64.decode needs a string');
  });
});

describe('uuid (RT-025)', () => {
  it('gives a random UUID, of version 4', () => {
    expect(uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuid()).not.toBe(uuid());
  });
});
