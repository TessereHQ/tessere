import { describe, expect, it } from '@jest/globals';
import { BUILT_IN_FORMATS, findFormat, formatNames, formatNoun, formatOf, wholePattern } from './Formats';

function accepts(name: string, value: unknown): boolean {
  return findFormat(name)?.test(value) === true;
}

describe('the built-in formats', () => {
  it.each([
    ['date', '2024-02-29', ['2023-02-29', '2026-13-01', '2026-1-01', '2026-11-19T00:00:00Z']],
    ['time', '09:30:00Z', ['09:30:00', '24:00:00Z', '09:60:00Z', '09:30:00+25:00']],
    ['time', '23:59:60.5+01:00', ['9:30:00Z']],
    ['date-time', '2026-11-19T09:30:00+01:00', ['2026-11-19 09:30:00Z', '2026-11-19T09:30:00', '2026-02-30T09:30:00Z']],
    ['duration', 'P3DT4H', ['P', 'PT', '3D', 'P1H']],
    ['duration', 'PT0.5S', ['P1.5D']],
    ['email', 'ada@example.com', ['ada', 'ada@', '@example.com', 'ada@-example.com']],
    ['hostname', 'api.example.com', ['-api.example.com', 'api..com', '', `${'a'.repeat(64)}.com`]],
    ['hostname', 'example.com.', ['exa mple.com']],
    ['ipv4', '192.168.0.1', ['256.0.0.1', '1.2.3']],
    ['ipv6', '2001:db8::1', ['2001:db8:::1', '192.168.0.1']],
    ['uri', 'https://example.com/a?b=c#d', ['example.com', '/relative', 'https://exa mple.com', 'https://a/%zz']],
    ['uuid', '6F9619FF-8B86-D011-B42D-00C04FC964FF', ['6f9619ff8b86d011b42d00c04fc964ff', 'not-a-uuid']],
  ])('%s accepts %s, and not %j', (name, valid, invalid) => {
    expect(accepts(name, valid)).toBe(true);
    for (const value of invalid) {
      expect(accepts(name, value)).toBe(false);
    }
  });

  it('accepts only strings', () => {
    expect(accepts('date', 20261119)).toBe(false);
  });

  it('names them, the built-in ones first', () => {
    expect(formatNames({ sku: { type: 'string', test: () => true } })).toEqual([
      ...Object.keys(BUILT_IN_FORMATS),
      'sku',
    ]);
    expect(formatNoun('email')).toBe('an email address');
    expect(formatNoun('sku')).toBe("in the format 'sku'");
    expect(findFormat('nope')).toBeUndefined();
  });

  it('matches the whole string with a pattern', () => {
    expect(wholePattern('a|b').test('ab')).toBe(false);
    expect(wholePattern('a|b').test('b')).toBe(true);
    expect(() => wholePattern('(')).toThrow(SyntaxError);
  });
});

describe('formatOf', () => {
  it('makes a pattern-based format, for strings', () => {
    const postcode = formatOf('postcode-nl', {
      type: 'string',
      pattern: '[1-9][0-9]{3} ?[A-Z]{2}',
      description: 'A postcode',
    });
    expect(postcode).toMatchObject({ type: 'string', pattern: '[1-9][0-9]{3} ?[A-Z]{2}', description: 'A postcode' });
    expect(postcode.test('1234 AB')).toBe(true);
    expect(postcode.test('1234 AB!')).toBe(false);
    expect(postcode.test(1234)).toBe(false);
  });

  it('makes a format checked by an export of its package', () => {
    const even = formatOf(
      'even',
      { type: 'integer', export: 'isEven' },
      { isEven: (value: unknown) => (value as number) % 2 === 0 },
    );
    expect(even.test(4)).toBe(true);
    expect(even.test(3)).toBe(false);
  });

  it('refuses a declaration that is not valid', () => {
    expect(() => formatOf('x', { type: 'string' })).toThrow("The format 'x' must give either a pattern or an export");
    expect(() => formatOf('x', { type: 'string', pattern: 'a', export: 'b' })).toThrow('either a pattern or an export');
    expect(() => formatOf('x', { type: 'string', pattern: '(' })).toThrow("The pattern of the format 'x' is not valid");
    expect(() => formatOf('x', { type: 'string', export: 'missing' }, {})).toThrow(
      "The format 'x' names the export 'missing', which is not a function",
    );
  });
});
