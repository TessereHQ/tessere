import { ExpressionError } from './Expression';
import { STD_UTIL, withStd } from './Std';
import { mountUtil, readUtil } from './Util';

type Std = {
  url: { encode: (value: unknown) => string; decode: (value: unknown) => string; query: (value: unknown) => string };
  base64: { encode: (value: unknown) => string; decode: (value: unknown) => string };
};

// Tessere's own helpers, as an engine mounts them.
const mounted = mountUtil(withStd({}));
const std = mounted.value.std as Std;

// What calling a helper throws.
function thrown(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw');
}

describe('withStd', () => {
  it("gives Tessere's own helpers as std, before the distribution's", () => {
    const slug = { value: (text: string) => text, varies: false };

    expect(STD_UTIL).toBe('std');
    expect(Object.keys(withStd({}))).toEqual(['std']);
    expect(Object.keys(withStd({ slug }))).toEqual(['std', 'slug']);
    expect(withStd({ slug }).slug).toBe(slug);
  });

  it('refuses a helper of the distribution named std', () => {
    expect(() => withStd({ std: { value: {}, varies: false } })).toThrow(
      "util.std is Tessere's own, with the helpers every distribution has: give the helper another name",
    );
  });

  it('describes every member, and none varies', () => {
    const { std: description } = mounted.description;

    expect(description?.description).toBe("Tessere's own helpers, which every engine of every distribution has.");
    expect(Object.keys(description?.members ?? {})).toEqual(['url', 'base64']);
    for (const group of Object.values(description?.members ?? {})) {
      for (const member of Object.values(group.members ?? {})) {
        expect(Object.keys(member)).toEqual(['kind', 'description']);
        expect(member.kind).toBe('function');
        expect(member.description).toMatch(/^\S.+: util\.std\.\w+\.\w+\(/);
      }
    }
    expect(readUtil(mounted.description, ['std'])).toEqual({ varies: false });
    expect(readUtil(mounted.description, ['std', 'url', 'escape']).problem).toBe(
      "util.std.url has no 'escape'. It has: decode, encode, query",
    );
  });
});

describe('util.std.url', () => {
  it('encodes text as encodeURIComponent does, and decodes it again', () => {
    expect(std.url.encode('a b&c/é')).toBe('a%20b%26c%2F%C3%A9');
    expect(std.url.decode('a%20b%26c%2F%C3%A9')).toBe('a b&c/é');
    expect(std.url.encode(42)).toBe('42');
    expect(std.url.encode(true)).toBe('true');
  });

  it.each([undefined, null, { a: 1 }, ['a']])('refuses to encode %j', (value) => {
    expect(() => std.url.encode(value)).toThrow('util.std.url.encode needs text, a number or a boolean');
  });

  it("fails as an expression does for text that isn't well-formed", () => {
    const error = thrown(() => std.url.encode('\uD800'));
    expect(error).toBeInstanceOf(ExpressionError);
    expect((error as Error).message).toBe(
      "util.std.url.encode can't encode text that isn't well-formed Unicode, such as half of a surrogate pair",
    );
  });

  it('fails as an expression does for text with a % that starts no escape', () => {
    for (const text of ['%E0%A4%A', '100%', '%FF']) {
      const error = thrown(() => std.url.decode(text));
      expect(error).toBeInstanceOf(ExpressionError);
      expect((error as Error).message).toBe(
        "util.std.url.decode can't decode the text: it has a % that doesn't start an escape of UTF-8, as %20 or %C3%A9 do",
      );
    }
    expect(() => std.url.decode(1)).toThrow('util.std.url.decode needs a string');
  });

  it('gives a query string, without undefined and null, and with a key for each item of a list', () => {
    expect(std.url.query({ a: 'x y', b: undefined, c: [1, 2] })).toBe('a=x%20y&c=1&c=2');
    expect(std.url.query({ 'a&b': 'c=d', n: null, t: true, l: [null, 'é'] })).toBe('a%26b=c%3Dd&t=true&l=%C3%A9');
    expect(std.url.query({})).toBe('');
    expect(std.url.query(Object.freeze({ q: 'tea' }))).toBe('q=tea');
  });

  it.each([
    ['tea', 'util.std.url.query needs an object of the values of the query, as util.std.url.query({ q: "tea" })'],
    [['tea'], 'util.std.url.query needs an object'],
    [null, 'util.std.url.query needs an object'],
    [
      { a: { b: 1 } },
      "util.std.url.query can't put an object in a query: give 'a' text, a number, a boolean or a list of them",
    ],
    [{ a: [[1]] }, "util.std.url.query can't put a list in a list in a query: give 'a'"],
  ])('refuses the query %j', (value, message) => {
    expect(() => std.url.query(value)).toThrow(message);
  });
});

describe('util.std.base64', () => {
  it('round-trips text, as the Base64 of its UTF-8 bytes with padding', () => {
    expect(std.base64.encode('tea')).toBe('dGVh');
    expect(std.base64.encode('Ada')).toBe('QWRh');
    expect(std.base64.encode('é')).toBe('w6k=');
    expect(std.base64.decode(std.base64.encode('Grüße, 世界'))).toBe('Grüße, 世界');
  });

  it('takes strings only', () => {
    expect(() => std.base64.encode(1)).toThrow('util.std.base64.encode needs a string');
    expect(() => std.base64.decode(null)).toThrow('util.std.base64.decode needs a string');
    expect(thrown(() => std.base64.encode({}))).toBeInstanceOf(ExpressionError);
  });
});
