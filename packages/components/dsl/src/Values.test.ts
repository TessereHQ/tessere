import { describe, expect, it } from '@jest/globals';
import type { ManifestSchema } from '@tessere/manifest';
import {
  Attribute,
  EnvPlaceholder,
  Expression,
  IdReference,
  ListValue,
  ObjectValue,
  SecretPlaceholder,
  Template,
} from './Node';
import type { AttributeValue } from './Node';
import { cook, literalValue, unquote, valueProblem } from './Values';

// A string value as the parser stores it: as written, quotes included.
function quoted(text: string): string {
  return JSON.stringify(text);
}

function object(entries: Record<string, AttributeValue>): ObjectValue {
  return new ObjectValue(Object.entries(entries).map(([name, value]) => new Attribute(name, value)));
}

describe('cook', () => {
  it('leaves text without escapes as it is', () => {
    expect(cook('plain text')).toBe('plain text');
    expect(cook('')).toBe('');
  });

  it.each([
    ['\\n', '\n'],
    ['\\t', '\t'],
    ['\\r', '\r'],
    ['\\b', '\b'],
    ['\\f', '\f'],
    ['\\v', '\v'],
    ['\\0', '\0'],
  ])('reads the simple escape %j', (raw, text) => {
    expect(cook(raw)).toBe(text);
  });

  it.each([
    ['\\x41', 'A'],
    ['\\xe9', 'é'],
    ['\\u0041', 'A'],
    ['\\u00E9', 'é'],
    ['\\u{41}', 'A'],
    ['\\u{1F600}', '😀'],
    ['\\u{10FFFF}', '\u{10FFFF}'],
  ])('reads the code escape %j', (raw, text) => {
    expect(cook(raw)).toBe(text);
  });

  it('keeps a code point escape beyond U+10FFFF as written', () => {
    expect(cook('\\u{110000}')).toBe('\\u{110000}');
  });

  it.each([
    ['\\\\', '\\'],
    ['\\"', '"'],
    ["\\'", "'"],
    ['\\{{', '{{'],
    ['\\q', 'q'],
  ])('reads %j as the character after the backslash', (raw, text) => {
    expect(cook(raw)).toBe(text);
  });

  it.each([
    ['a\\\nb', 'line feed'],
    ['a\\\r\nb', 'carriage return and line feed'],
    ['a\\\rb', 'carriage return'],
    ['a\\\u2028b', 'line separator'],
    ['a\\\u2029b', 'paragraph separator'],
  ])('drops the line continuation in %j (%s)', (raw) => {
    expect(cook(raw)).toBe('ab');
  });

  it('reads each escape in a longer text', () => {
    expect(cook('say \\"hi\\"\\n\\tto \\u{1F600}')).toBe('say "hi"\n\tto 😀');
  });

  it('reads an escaped backslash before what would otherwise be an escape', () => {
    expect(cook('\\\\n')).toBe('\\n');
  });
});

describe('unquote', () => {
  it.each([
    ['""', ''],
    ["''", ''],
    ['"text"', 'text'],
    ["'text'", 'text'],
    ['\'say "hi"\'', 'say "hi"'],
    ["'it\\'s'", "it's"],
    ['"a\\nb"', 'a\nb'],
    ['"\\{{ x }}"', '{{ x }}'],
  ])('reads the string %j', (raw, text) => {
    expect(unquote(raw)).toBe(text);
  });
});

describe('literalValue', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['null', null],
  ])('reads the keyword %s', (raw, value) => {
    expect(literalValue(raw)).toBe(value);
  });

  it.each([
    ['"text"', 'text'],
    ["'text'", 'text'],
    ['"true"', 'true'],
    ['"null"', 'null'],
    ['"42"', '42'],
    ['"a\\tb"', 'a\tb'],
  ])('reads the string %s', (raw, value) => {
    expect(literalValue(raw)).toBe(value);
  });

  it.each([
    ['0', 0],
    ['30', 30],
    ['-1.5', -1.5],
    ['2e3', 2000],
    ['1E-3', 0.001],
    ['0x1F', 31],
    ['0b101', 5],
    ['0o17', 15],
    ['30_000', 30000],
    ['-30_000', -30000],
    ['1_000.5', 1000.5],
    ['0xFF_FF', 0xffff],
  ])('reads the number %s', (raw, value) => {
    expect(literalValue(raw)).toBe(value);
  });
});

describe('valueProblem', () => {
  describe('type', () => {
    it.each<[string, AttributeValue, ManifestSchema]>([
      ['a string', quoted('a'), { type: 'string' }],
      ['an integer as a number', '42', { type: 'number' }],
      ['an integer', '42', { type: 'integer' }],
      ['an integer written with a fraction', '2.0', { type: 'integer' }],
      ['an integer written in hexadecimal', '0x1F', { type: 'integer' }],
      ['a fraction', '1.5', { type: 'number' }],
      ['a boolean', 'false', { type: 'boolean' }],
      ['null', 'null', { type: 'null' }],
      ['a list', new ListValue([]), { type: 'array' }],
      ['an object', object({}), { type: 'object' }],
      ['a template', new Template('"a {{ x }}"', ['a ', new Expression('x')]), { type: 'string' }],
      ['one of several types', 'null', { type: ['string', 'null'] }],
      ['any value when no type is given', '42', {}],
    ])('accepts %s', (_, value, schema) => {
      expect(valueProblem(value, schema)).toBeNull();
    });

    it.each<[string, AttributeValue, ManifestSchema, string]>([
      ['a number for a string', '42', { type: 'string' }, 'must be of type string, not number'],
      ['a string for a number', quoted('42'), { type: 'number' }, 'must be of type number, not string'],
      ['a fraction for an integer', '1.5', { type: 'integer' }, 'must be of type integer, not number'],
      ['a boolean for a string', 'true', { type: 'string' }, 'must be of type string, not boolean'],
      ['null for a string', 'null', { type: 'string' }, 'must be of type string, not null'],
      ['a list for an object', new ListValue([]), { type: 'object' }, 'must be of type object, not array'],
      ['an object for a list', object({}), { type: 'array' }, 'must be of type array, not object'],
      [
        'a template for an integer',
        new Template('"{{ x }}"', [new Expression('x')]),
        { type: 'integer' },
        'must be of type integer, not string',
      ],
      [
        'a value of none of several types',
        '42',
        { type: ['string', 'null'] },
        'must be of type string or null, not number',
      ],
    ])('rejects %s', (_, value, schema, problem) => {
      expect(valueProblem(value, schema)).toBe(problem);
    });

    it.each<[string, AttributeValue]>([
      ['an expression', new Expression('x')],
      ['an environment placeholder', new EnvPlaceholder('PORT')],
      ['a secret placeholder', new SecretPlaceholder('TOKEN')],
      ['a reference', new IdReference('db')],
    ])('leaves the type of %s to be checked when it is known', (_, value) => {
      expect(valueProblem(value, { type: 'integer', enum: [1], minimum: 10 })).toBeNull();
    });
  });

  describe('enum and const', () => {
    it.each<[string, AttributeValue, ManifestSchema]>([
      ['a string in the enum', quoted('GET'), { enum: ['GET', 'POST'] }],
      ['a number in the enum', '1_000', { enum: [1000] }],
      ['null in the enum', 'null', { enum: [null] }],
      ['a list in the enum', new ListValue(['1', quoted('a')]), { enum: [[1, 'a']] }],
      ['an object in the enum', object({ b: '2', a: '1' }), { enum: [{ a: 1, b: 2 }] }],
      ['a nested value in the enum', object({ a: new ListValue([object({})]) }), { enum: [{ a: [{}] }] }],
      ['a string equal to the const', quoted('v1'), { const: 'v1' }],
      ['a list equal to the const', new ListValue([]), { const: [] }],
      ['an object equal to the const', object({ a: 'true' }), { const: { a: true } }],
    ])('accepts %s', (_, value, schema) => {
      expect(valueProblem(value, schema)).toBeNull();
    });

    it.each<[string, AttributeValue, ManifestSchema, string]>([
      ['a string not in the enum', quoted('PUT'), { enum: ['GET', 'POST'] }, 'must be one of "GET", "POST"'],
      ['a number for the same string', '1', { enum: ['1'] }, 'must be one of "1"'],
      ['a list in another order', new ListValue(['1', '2']), { enum: [[2, 1]] }, 'must be one of [2,1]'],
      ['a longer list', new ListValue(['1', '2']), { enum: [[1]] }, 'must be one of [1]'],
      ['a list for an object', new ListValue([]), { enum: [{}] }, 'must be one of {}'],
      ['an object with fewer keys', object({ a: '1' }), { enum: [{ a: 1, b: 2 }] }, 'must be one of {"a":1,"b":2}'],
      ['an object with other keys', object({ c: '1' }), { enum: [{ a: 1 }] }, 'must be one of {"a":1}'],
      ['a string other than the const', quoted('v2'), { const: 'v1' }, 'must be "v1"'],
      ['an object other than the const', object({ a: '2' }), { const: { a: 1 } }, 'must be {"a":1}'],
    ])('rejects %s', (_, value, schema, problem) => {
      expect(valueProblem(value, schema)).toBe(problem);
    });

    it.each<[string, AttributeValue]>([
      ['a template', new Template('"{{ x }}"', [new Expression('x')])],
      ['a list holding an expression', new ListValue(['1', new Expression('x')])],
      ['an object holding a placeholder', object({ a: new EnvPlaceholder('A') })],
    ])('leaves %s to be checked when its value is known', (_, value) => {
      expect(valueProblem(value, { enum: ['a'], const: 'a' })).toBeNull();
    });
  });

  describe('numbers', () => {
    it.each<[string, ManifestSchema, string | null]>([
      ['5', { minimum: 5, maximum: 5 }, null],
      ['4', { minimum: 5 }, 'must be at least 5'],
      ['-1', { minimum: 0 }, 'must be at least 0'],
      ['6', { maximum: 5 }, 'must be at most 5'],
      ['30_001', { maximum: 30_000 }, 'must be at most 30000'],
    ])('checks %s against %j', (value, schema, problem) => {
      expect(valueProblem(value, schema)).toBe(problem);
    });
  });

  describe('strings', () => {
    it.each<[string, ManifestSchema, string | null]>([
      ['ab', { minLength: 2, maxLength: 2 }, null],
      ['a', { minLength: 2 }, 'must be at least 2 characters long'],
      ['abc', { maxLength: 2 }, 'must be at most 2 characters long'],
      ['😀', { maxLength: 1 }, null],
      ['abc', { pattern: '^[a-z]+$' }, null],
      ['ABC', { pattern: '^[a-z]+$' }, 'must match ^[a-z]+$'],
      ['é', { pattern: '^\\p{L}$' }, null],
      ['x', { format: 'email' }, null],
    ])('checks %j against %j', (text, schema, problem) => {
      expect(valueProblem(quoted(text), schema)).toBe(problem);
    });

    it('checks the text a string stands for, escapes applied', () => {
      expect(valueProblem('"\\u0041"', { pattern: '^A$', maxLength: 1 })).toBeNull();
    });

    it('does not check the text of a template, which is only known later', () => {
      const template = new Template('"{{ x }}"', [new Expression('x')]);
      expect(valueProblem(template, { minLength: 100, pattern: '^$' })).toBeNull();
    });
  });

  describe('lists', () => {
    it.each<[number, ManifestSchema, string | null]>([
      [1, { minItems: 1, maxItems: 1 }, null],
      [0, { minItems: 1 }, 'needs at least 1 items'],
      [3, { maxItems: 2 }, 'can have at most 2 items'],
    ])('checks %i items against %j', (count, schema, problem) => {
      expect(valueProblem(new ListValue(Array.from({ length: count }, () => '1')), schema)).toBe(problem);
    });

    it('counts the items of a list whose values are only known later', () => {
      expect(valueProblem(new ListValue([new Expression('x')]), { minItems: 2 })).toBe('needs at least 2 items');
    });

    it('does not check the items themselves', () => {
      expect(valueProblem(new ListValue([quoted('a')]), { type: 'array', items: { type: 'integer' } })).toBeNull();
    });
  });

  it('reports the type before anything else', () => {
    expect(valueProblem('42', { type: 'string', enum: ['a'], minLength: 5 })).toBe(
      'must be of type string, not number',
    );
  });

  it('reports a value outside the enum before its range', () => {
    expect(valueProblem('1', { enum: [5], minimum: 2 })).toBe('must be one of 5');
  });
});
