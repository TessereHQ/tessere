import { NS } from './Names';
import {
  builtinType,
  compareDecimals,
  derivesFrom,
  describe as describeValue,
  describeType,
  isBuiltinName,
  listOf,
  normalizeWhiteSpace,
  readSimple,
  restrict,
  translatePattern,
  unionOf,
  writeSimple,
} from './Types';
import type { SimpleType } from './Types';

const read = (type: SimpleType | string, text: string): unknown => {
  const result = readSimple(typeof type === 'string' ? builtinType(type) : type, text, (qname) =>
    qname.startsWith('t:') ? { ns: 'urn:t', local: qname.slice(2) } : undefined,
  );
  return result.ok ? result.value : { problem: result.problem };
};
const write = (type: SimpleType | string, value: unknown): unknown => {
  const result = writeSimple(typeof type === 'string' ? builtinType(type) : type, value, (ns) =>
    ns === 'urn:t' ? 't' : 'p',
  );
  return result.ok ? result.text : { problem: result.problem };
};

describe('reading simple types', () => {
  it('reads texts, collapsing whitespace but for string', () => {
    expect(read('string', '  a  b ')).toBe('  a  b ');
    expect(read('normalizedString', 'a\tb\n')).toBe('a b ');
    expect(read('token', '  a \n b ')).toBe('a b');
    expect(read('anyURI', ' http://x ')).toBe('http://x');
  });

  it('reads booleans, 1 and 0 too', () => {
    expect(read('boolean', 'true')).toBe(true);
    expect(read('boolean', ' 0 ')).toBe(false);
    expect(read('boolean', '1')).toBe(true);
    expect(read('boolean', 'yes')).toEqual({ problem: "isn't a boolean" });
  });

  it('reads int and its kin as numbers, in range', () => {
    expect(read('int', ' +42 ')).toBe(42);
    expect(read('unsignedByte', '255')).toBe(255);
    expect(read('byte', '128')).toEqual({ problem: 'is out of the range of byte, -128 to 127' });
    expect(read('int', '1.5')).toEqual({ problem: "isn't an int" });
  });

  it('reads long, integer and their kin as exact texts', () => {
    expect(read('long', '9007199254740993')).toBe('9007199254740993');
    expect(read('integer', '+007')).toBe('7');
    expect(read('unsignedLong', '-1')).toEqual({
      problem: 'is out of the range of unsignedLong, 0 to 18446744073709551615',
    });
    expect(read('positiveInteger', '0')).toEqual({ problem: 'is out of the range of positiveInteger, 1 or more' });
    expect(read('negativeInteger', '0')).toEqual({ problem: 'is out of the range of negativeInteger, -1 or less' });
  });

  it('reads decimals exactly as written', () => {
    expect(read('decimal', '12.50')).toBe('12.50');
    expect(read('decimal', '.5')).toBe('.5');
    expect(read('decimal', '1e3')).toEqual({ problem: "isn't a decimal" });
  });

  it('reads floats and doubles as numbers, or NaN and infinities as texts', () => {
    expect(read('double', '1.5E2')).toBe(150);
    expect(read('float', 'NaN')).toBe('NaN');
    expect(read('double', '-INF')).toBe('-INF');
    expect(read('double', '+INF')).toBe('INF');
    expect(read('double', 'abc')).toEqual({ problem: "isn't a double" });
  });

  it('checks dates and times, keeping them as written', () => {
    expect(read('dateTime', '2026-12-06T10:00:00.5+01:00')).toBe('2026-12-06T10:00:00.5+01:00');
    expect(read('date', '2026-12-06Z')).toBe('2026-12-06Z');
    expect(read('time', '24:00:00')).toBe('24:00:00');
    expect(read('gYear', '2026')).toBe('2026');
    expect(read('gMonthDay', '--12-06')).toBe('--12-06');
    expect(read('duration', 'P1DT2H')).toBe('P1DT2H');
    expect(read('duration', 'P')).toEqual({ problem: "isn't a duration" });
    expect(read('dateTime', '2026-13-06T10:00:00')).toEqual({ problem: "isn't a dateTime" });
    expect(read('dateTimeStamp', '2026-12-06T10:00:00')).toEqual({ problem: "isn't a dateTimeStamp" });
    expect(read('date', '2026-02-29')).toEqual({ problem: "isn't a date" });
    expect(read('date', '2024-02-29')).toBe('2024-02-29');
    expect(read('date', '2000-02-29')).toBe('2000-02-29');
    expect(read('dateTime', '1900-02-29T00:00:00')).toEqual({ problem: "isn't a dateTime" });
    expect(read('dateTime', '2026-04-31T00:00:00Z')).toEqual({ problem: "isn't a dateTime" });
    expect(read('gMonthDay', '--02-29')).toBe('--02-29');
    expect(read('gMonthDay', '--06-31')).toEqual({ problem: "isn't a gMonthDay" });
  });

  it('reads binary as Base64 or hex', () => {
    expect(read('base64Binary', 'aGVs\n bG8=')).toBe('aGVsbG8=');
    expect(read('hexBinary', '0aFF')).toBe('0aFF');
    expect(read('hexBinary', 'abc')).toEqual({ problem: "isn't a hexBinary" });
  });

  it("reads qualified names in James Clark's notation", () => {
    expect(read('QName', 't:Order')).toBe('{urn:t}Order');
    expect(read('QName', 'x:Order')).toEqual({ problem: "isn't a qualified name whose prefix is declared" });
  });

  it('checks names and languages', () => {
    expect(read('NCName', 'a-b')).toBe('a-b');
    expect(read('NCName', 'a:b')).toEqual({ problem: "isn't a NCName" });
    expect(read('language', 'en-GB')).toBe('en-GB');
    expect(read('NMTOKENS', ' a  b ')).toEqual(['a', 'b']);
  });

  it('reads lists and unions', () => {
    const ints = listOf(builtinType('int'));
    expect(read(ints, ' 1 2  3 ')).toEqual([1, 2, 3]);
    expect(read(ints, '')).toEqual([]);
    expect(read(ints, '1 x')).toEqual({ problem: "item 2 isn't an int" });
    const union = unionOf([builtinType('int'), builtinType('boolean')]);
    expect(read(union, 'true')).toBe(true);
    expect(read(union, '7')).toBe(7);
    expect(read(union, 'x')).toEqual({ problem: "isn't a value of any of its union's types" });
  });
});

describe('facets', () => {
  const name = { ns: 'urn:t', local: 'T' };

  it('check enumerations, by value for numbers', () => {
    const color = restrict(builtinType('string'), name, { enumeration: ['red', 'green'] });
    expect(read(color, 'red')).toBe('red');
    expect(read(color, 'blue')).toEqual({ problem: "isn't one of the values its type allows" });
    expect(write(color, 'blue')).toEqual({ problem: "isn't one of the values its type allows" });
    const amounts = restrict(builtinType('decimal'), name, { enumeration: ['1.0', '2.5'] });
    expect(read(amounts, '1')).toBe('1');
    const floats = restrict(builtinType('float'), name, { enumeration: ['1.0'] });
    expect(read(floats, '1')).toBe(1);
  });

  it("check patterns, each restriction's", () => {
    const code = restrict(builtinType('string'), name, { patterns: [[/^(?:[A-Z]{3})$/u]] });
    const narrower = restrict(code, name, { patterns: [[/^(?:A..)$/u]] });
    expect(read(code, 'ABC')).toBe('ABC');
    expect(read(code, 'abc')).toEqual({ problem: "doesn't match the pattern of its type" });
    expect(read(narrower, 'BCD')).toEqual({ problem: "doesn't match the pattern of its type" });
    expect(read(narrower, 'ABC')).toBe('ABC');
  });

  it('check lengths, of characters, bytes and items', () => {
    expect(read(restrict(builtinType('string'), name, { maxLength: 2 }), 'abc')).toEqual({
      problem: 'is longer than 2 characters',
    });
    expect(read(restrict(builtinType('string'), name, { minLength: 2 }), 'a')).toEqual({
      problem: 'is shorter than 2 characters',
    });
    expect(read(restrict(builtinType('string'), name, { length: 2 }), 'a')).toEqual({
      problem: 'is 1 characters long, where its type needs 2',
    });
    expect(read(restrict(builtinType('hexBinary'), name, { length: 2 }), 'abcd')).toBe('abcd');
    expect(read(restrict(builtinType('base64Binary'), name, { maxLength: 1 }), 'aGk=')).toEqual({
      problem: 'is longer than 1 bytes',
    });
    const list = {
      ...listOf(builtinType('int')),
      facets: { patterns: [], whiteSpace: 'collapse' as const, maxLength: 2 },
    };
    expect(read(list, '1 2 3')).toEqual({ problem: 'is longer than 2 items' });
  });

  it('check bounds of numbers, exactly', () => {
    const percent = restrict(builtinType('decimal'), name, { minInclusive: '0', maxInclusive: '100.00' });
    expect(read(percent, '100.000')).toBe('100.000');
    expect(read(percent, '100.01')).toEqual({ problem: "is more than 100.00, its type's most" });
    expect(read(percent, '-0.1')).toEqual({ problem: "is less than 0, its type's least" });
    const open = restrict(builtinType('int'), name, { minExclusive: '0', maxExclusive: '10' });
    expect(read(open, '0')).toEqual({ problem: 'is 0 or less, where its type needs more' });
    expect(read(open, '10')).toEqual({ problem: 'is 10 or more, where its type needs less' });
    expect(read(restrict(builtinType('double'), name, { maxInclusive: '1.5' }), '2')).toEqual({
      problem: "is more than 1.5, its type's most",
    });
  });

  it('check digits', () => {
    const money = restrict(builtinType('decimal'), name, { totalDigits: 5, fractionDigits: 2 });
    expect(read(money, '123.40')).toBe('123.40');
    expect(read(money, '1.234')).toEqual({ problem: 'has more than 2 digits after its point' });
    expect(read(money, '12345.6')).toEqual({ problem: 'has more than 5 digits' });
    expect(read(money, '1.2000')).toBe('1.2000');
  });

  it('check the digits of a long value in time linear in its length', () => {
    const money = restrict(builtinType('decimal'), name, { fractionDigits: 2 });
    const started = performance.now();
    expect(read(money, `0.${'0'.repeat(200_000)}1`)).toEqual({ problem: 'has more than 2 digits after its point' });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('change whitespace as a restriction says', () => {
    const collapsed = restrict(builtinType('string'), name, { whiteSpace: 'collapse' });
    expect(read(collapsed, ' a  b ')).toBe('a b');
  });
});

describe('writing simple types', () => {
  it("writes texts, refusing other values and characters XML can't hold", () => {
    expect(write('string', 'a & b')).toBe('a & b');
    expect(write('string', 1)).toEqual({ problem: 'must be a text, not a number' });
    expect(write('string', 'a\u0000')).toEqual({ problem: "holds a character that XML can't hold" });
    expect(write('NCName', 'a:b')).toEqual({ problem: 'must be a NCName' });
  });

  it('writes booleans', () => {
    expect(write('boolean', false)).toBe('false');
    expect(write('boolean', 'true')).toEqual({ problem: 'must be true or false, not a text' });
  });

  it('writes whole numbers from numbers or texts, in range', () => {
    expect(write('int', 42)).toBe('42');
    expect(write('int', ' 42 ')).toBe('42');
    expect(write('long', '9007199254740993')).toBe('9007199254740993');
    expect(write('long', 2 ** 60)).toEqual({
      problem: 'is too large for a number to hold exactly: give its digits in a text',
    });
    expect(write('int', 1.5)).toEqual({ problem: 'must be a whole number, or one in a text, not a number' });
    expect(write('short', 40000)).toEqual({ problem: 'is out of the range of short, -32768 to 32767' });
    expect(write('integer', 5n)).toBe('5');
  });

  it('writes decimals from texts or numbers, without exponents', () => {
    expect(write('decimal', '12.50')).toBe('12.50');
    expect(write('decimal', 12.5)).toBe('12.5');
    expect(write('decimal', 1e21)).toBe('1000000000000000000000');
    expect(write('decimal', 1e-7)).toBe('0.0000001');
    expect(write('decimal', 'abc')).toEqual({
      problem: 'must be a decimal number, or one in a text, such as "12.50", not a text',
    });
  });

  it('writes floats, with NaN and infinities', () => {
    expect(write('double', 1.5)).toBe('1.5');
    expect(write('double', NaN)).toBe('NaN');
    expect(write('double', Infinity)).toBe('INF');
    expect(write('float', -Infinity)).toBe('-INF');
    expect(write('double', '+INF')).toBe('INF');
    expect(write('double', true)).toEqual({ problem: 'must be a number, or "NaN", "INF" or "-INF", not a boolean' });
  });

  it('checks dates and binary', () => {
    expect(write('dateTime', '2026-12-06T10:00:00Z')).toBe('2026-12-06T10:00:00Z');
    expect(write('dateTime', 'yesterday')).toEqual({ problem: 'must be a dateTime, such as "2026-12-06T10:00:00Z"' });
    expect(write('base64Binary', 'aGVs bG8=')).toBe('aGVsbG8=');
    expect(write('hexBinary', 'xyz')).toEqual({ problem: 'must be a hexBinary, in hex' });
    expect(write('gDay', '---32')).toEqual({ problem: 'must be a gDay' });
  });

  it('writes qualified names with their prefixes', () => {
    expect(write('QName', '{urn:t}Order')).toBe('t:Order');
    expect(write('QName', 'Order')).toBe('Order');
    expect(write('QName', 'a b')).toEqual({
      problem: 'must be a qualified name in a text, {namespace}local, not a text',
    });
  });

  it('writes lists and unions', () => {
    const ints = listOf(builtinType('int'));
    expect(write(ints, [1, 2])).toBe('1 2');
    expect(write(ints, 1)).toEqual({ problem: 'must be a list, not a number' });
    expect(write(ints, [1, 'x'])).toEqual({ problem: '[1] must be a whole number, or one in a text, not a text' });
    expect(write(listOf(builtinType('string')), ['a b'])).toEqual({
      problem: "[0] can't be in a list: it is empty or holds whitespace",
    });
    const limited = { ...ints, facets: { patterns: [], whiteSpace: 'collapse' as const, maxLength: 1 } };
    expect(write(limited, [1, 2])).toEqual({ problem: 'is longer than 1 items' });
    const union = unionOf([builtinType('int'), builtinType('boolean')]);
    expect(write(union, false)).toBe('false');
    expect(write(union, 'x')).toEqual({ problem: "must be a value of one of its union's types, int, boolean" });
  });

  it('checks facets of what it writes', () => {
    const small = restrict(builtinType('int'), { ns: 'urn:t', local: 'Small' }, { maxInclusive: '9' });
    expect(write(small, 10)).toEqual({ problem: "is more than 9, its type's most" });
  });
});

describe('patterns of XML Schema', () => {
  it("match whole texts, with XML Schema's escapes", () => {
    expect(translatePattern('[A-Z]{2}\\d+')?.test('AB12')).toBe(true);
    expect(translatePattern('[A-Z]{2}\\d+')?.test('xAB12')).toBe(false);
    expect(translatePattern('\\i\\c*')?.test('_a-1')).toBe(true);
    expect(translatePattern('\\i\\c*')?.test('1a')).toBe(false);
    expect(translatePattern('[\\i-]+')?.test('a-b')).toBe(true);
    expect(translatePattern('a$b^')?.test('a$b^')).toBe(true);
    expect(translatePattern('\\s\\S\\w\\W\\D\\I\\C')?.test(' xa!x1!')).toBe(true);
    expect(translatePattern('\\p{Lu}+')?.test('ABC')).toBe(true);
    expect(translatePattern('[^a/]')?.test('b')).toBe(true);
    expect(translatePattern('\\.\\-')?.test('.-')).toBe(true);
  });

  it("can't translate subtractions, Unicode blocks or broken patterns", () => {
    expect(translatePattern('[a-z-[aeiou]]')).toBeUndefined();
    expect(translatePattern('\\p{IsBasicLatin}')).toBeUndefined();
    expect(translatePattern('[a[b]]')).toBeUndefined();
    expect(translatePattern('\\')).toBeUndefined();
    expect(translatePattern('\\q')).toBeUndefined();
    expect(translatePattern('(')).toBeUndefined();
    expect(translatePattern('\\p{L')).toBeUndefined();
  });
});

describe('the helpers', () => {
  it('compare decimals exactly', () => {
    expect(compareDecimals('0.1', '0.10')).toBe(0);
    expect(compareDecimals('-1.5', '1')).toBe(-1);
    expect(compareDecimals('123456789012345678901234567890.5', '123456789012345678901234567890.4')).toBe(1);
    expect(compareDecimals('.5', '0.5')).toBe(0);
  });

  it('describe values and types', () => {
    expect(describeValue(null)).toBe('null');
    expect(describeValue([])).toBe('a list');
    expect(describeValue({})).toBe('an object');
    expect(describeType(listOf(builtinType('int')))).toBe('list of int');
    expect(describeType(unionOf([]))).toBe('union');
    expect(describeType(restrict(builtinType('int'), undefined, {}))).toBe('int');
  });

  it('know the built-in types and how they derive', () => {
    expect(isBuiltinName('dateTime')).toBe(true);
    expect(isBuiltinName('anyType')).toBe(false);
    expect(() => builtinType('nothing')).toThrow("nothing isn't a built-in type of XML Schema");
    expect(derivesFrom(builtinType('byte'), builtinType('integer'))).toBe(true);
    expect(derivesFrom(builtinType('string'), builtinType('integer'))).toBe(false);
    expect(builtinType('int').name).toEqual({ ns: NS.xsd, local: 'int' });
  });

  it('normalize whitespace', () => {
    expect(normalizeWhiteSpace(' a\t\nb ', 'preserve')).toBe(' a\t\nb ');
    expect(normalizeWhiteSpace(' a\t\nb ', 'replace')).toBe(' a  b ');
    expect(normalizeWhiteSpace(' a\t\nb ', 'collapse')).toBe('a b');
  });
});
