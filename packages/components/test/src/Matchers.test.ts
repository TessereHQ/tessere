import { describe, expect, it } from '@jest/globals';
import { DEFAULT_TOLERANCE, failedMatchers, hasMatchers, patternOf } from './Matchers';

describe('failedMatchers', () => {
  it('passes a value that every matcher holds for', () => {
    expect(failedMatchers({ greaterThan: 30, lessThanOrEqual: 50 }, 42.5)).toEqual([]);
    expect(failedMatchers({}, 1)).toEqual([]);
  });

  it('compares numbers, and refuses anything else', () => {
    expect(failedMatchers({ greaterThan: 30 }, 12.5)).toEqual(['greater than 30']);
    expect(failedMatchers({ greaterThanOrEqual: 30 }, 30)).toEqual([]);
    expect(failedMatchers({ greaterThanOrEqual: 30 }, 29)).toEqual(['greater than or equal to 30']);
    expect(failedMatchers({ lessThan: 10 }, 10)).toEqual(['less than 10']);
    expect(failedMatchers({ lessThanOrEqual: 10 }, 11)).toEqual(['less than or equal to 10']);
    // A matcher given a value of another type fails rather than converts it.
    expect(failedMatchers({ greaterThan: 5 }, '6')).toEqual(['greater than 5']);
    expect(failedMatchers({ greaterThan: 5 }, Number.NaN)).toEqual(['greater than 5']);
  });

  it('compares a number with another, within a tolerance', () => {
    expect(failedMatchers({ closeTo: 0.3 }, 0.1 + 0.2)).toEqual([]);
    expect(failedMatchers({ closeTo: 0.3 }, 0.31)).toEqual([`close to 0.3, within ${DEFAULT_TOLERANCE}`]);
    expect(failedMatchers({ closeTo: 0.3, tolerance: 0.05 }, 0.31)).toEqual([]);
  });

  it('compares by equality, by example, and with a list of values', () => {
    expect(failedMatchers({ equals: { a: 1 } }, { a: 1 })).toEqual([]);
    expect(failedMatchers({ equals: { a: 1 } }, { a: 1, b: 2 })).toEqual(['equal to {"a":1}']);
    expect(failedMatchers({ like: { a: 1 } }, { a: 1, b: 2 })).toEqual([]);
    expect(failedMatchers({ like: { a: 2 } }, { a: 1 })).toEqual(['like {"a":2}']);
    expect(failedMatchers({ oneOf: ['NL', 'DE'] }, 'DE')).toEqual([]);
    expect(failedMatchers({ oneOf: ['NL', 'DE'] }, 'FR')).toEqual(['one of ["NL","DE"]']);
  });

  it('checks the length and the entries of a list, and a text', () => {
    expect(failedMatchers({ length: 2 }, [1, 2])).toEqual([]);
    expect(failedMatchers({ length: 2 }, 'ab')).toEqual([]);
    expect(failedMatchers({ length: 2 }, { length: 2 })).toEqual(['of length 2']);
    expect(failedMatchers({ contains: { code: '330' } }, [{ code: '330', type: 'NOT_FOUND' }])).toEqual([]);
    expect(failedMatchers({ contains: { code: '331' } }, [{ code: '330' }])).toEqual(['containing {"code":"331"}']);
    expect(failedMatchers({ contains: 'pack' }, 'Wrap and pack it')).toEqual([]);
    expect(failedMatchers({ contains: 'pack' }, 12)).toEqual(['containing "pack"']);
  });

  it('matches a text with a pattern that must match all of it, and its start and end', () => {
    expect(failedMatchers({ matches: 'Successfully .*' }, 'Successfully updated')).toEqual([]);
    expect(failedMatchers({ matches: 'updated' }, 'Successfully updated')).toEqual(['matching /updated/']);
    expect(failedMatchers({ matches: '.*' }, 3)).toEqual(['matching /.*/']);
    expect(failedMatchers({ startsWith: 'application/json' }, 'application/json; charset=utf-8')).toEqual([]);
    expect(failedMatchers({ startsWith: 'text' }, 'application/json')).toEqual(['starting with "text"']);
    expect(failedMatchers({ endsWith: '.json' }, 'order.json')).toEqual([]);
    expect(failedMatchers({ endsWith: '.json' }, 'order.csv')).toEqual(['ending with ".json"']);
  });

  it('checks the type of a value, as the schema language names types', () => {
    expect(failedMatchers({ type: 'string' }, 'x')).toEqual([]);
    expect(failedMatchers({ type: 'number' }, 6.5)).toEqual([]);
    expect(failedMatchers({ type: 'number' }, 6)).toEqual([]);
    expect(failedMatchers({ type: 'integer' }, 6.5)).toEqual(['of type integer']);
    expect(failedMatchers({ type: 'object' }, {})).toEqual([]);
    expect(failedMatchers({ type: 'object' }, [])).toEqual(['of type object']);
    expect(failedMatchers({ type: 'array' }, [])).toEqual([]);
    expect(failedMatchers({ type: 'null' }, null)).toEqual([]);
    expect(failedMatchers({ type: 'boolean' }, 'true')).toEqual(['of type boolean']);
  });

  it('tells whether a value is defined', () => {
    expect(failedMatchers({ defined: true }, null)).toEqual([]);
    expect(failedMatchers({ defined: true }, undefined)).toEqual(['defined']);
    expect(failedMatchers({ defined: false }, undefined)).toEqual([]);
    expect(failedMatchers({ defined: false }, 'x')).toEqual(['undefined']);
  });

  it('fails a matcher of not that holds, and gives every one that fails', () => {
    expect(failedMatchers({ not: { contains: { status: 'INTERNAL' } } }, [{ status: 'NOT_FOUND' }])).toEqual([]);
    expect(failedMatchers({ not: { contains: 3 } }, [3])).toEqual(['not containing 3']);
    expect(failedMatchers({ greaterThan: 1, not: { equals: 2, lessThan: 5 } }, 2)).toEqual([
      'not equal to 2',
      'not less than 5',
    ]);
  });
});

describe('hasMatchers and patternOf', () => {
  it('tells whether a check gives a matcher', () => {
    expect(hasMatchers({})).toBe(false);
    expect(hasMatchers({ tolerance: 1 })).toBe(false);
    expect(hasMatchers({ defined: false })).toBe(true);
    expect(hasMatchers({ not: { equals: 1 } })).toBe(true);
  });

  it('makes a pattern match a whole text', () => {
    expect(patternOf('a|b').test('a')).toBe(true);
    expect(patternOf('a|b').test('ab')).toBe(false);
    expect(() => patternOf('(')).toThrow();
  });
});
