import { ExpressionError } from './Expression';
import { STD_UTIL, withStd } from './Std';
import { mountUtil, readUtil } from './Util';

type Std = {
  url: { encode: (value: unknown) => string; decode: (value: unknown) => string; query: (value: unknown) => string };
  base64: { encode: (value: unknown) => string; decode: (value: unknown) => string };
  hash: Record<'sha256' | 'sha512' | 'sha1' | 'md5', (text: unknown, encoding?: unknown) => string>;
  hmac: Record<'sha256' | 'sha512', (key: unknown, text: unknown, encoding?: unknown) => string>;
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
    expect(Object.keys(description?.members ?? {})).toEqual(['url', 'base64', 'hash', 'hmac']);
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

describe('util.std.hash', () => {
  it('gives the digest of text in lower-case hex, by default', () => {
    expect(std.hash.sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(std.hash.sha512('abc')).toBe(
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    );
    expect(std.hash.sha1('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(std.hash.md5('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(std.hash.md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(std.hash.sha256('abc', 'hex')).toBe(std.hash.sha256('abc'));
  });

  it('gives it in base64 or base64url when asked', () => {
    expect(std.hash.sha256('abc', 'base64')).toBe('ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=');
    expect(std.hash.sha256('abc', 'base64url')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
  });

  it('hashes the UTF-8 bytes of text', () => {
    // é is C3 A9 in UTF-8, and E9 in Latin-1.
    expect(std.hash.sha256('é')).toBe('4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
  });

  it.each([1, null, undefined, { a: 1 }, ['abc']])('refuses to hash %j', (value) => {
    const error = thrown(() => std.hash.sha256(value));
    expect(error).toBeInstanceOf(ExpressionError);
    expect((error as Error).message).toBe('util.std.hash.sha256 needs a string');
  });

  it.each(['HEX', 'base32', 'binary', 'latin1', '', null, 16])('refuses the encoding %j', (encoding) => {
    const error = thrown(() => std.hash.md5('abc', encoding));
    expect(error).toBeInstanceOf(ExpressionError);
    expect((error as Error).message).toBe(
      'util.std.hash.md5 gives its digest in "hex", "base64" or "base64url": give one of them as its encoding, or none for "hex"',
    );
  });
});

describe('util.std.hmac', () => {
  const fox = 'The quick brown fox jumps over the lazy dog';

  it('gives the HMAC of text with a key, in lower-case hex by default', () => {
    expect(std.hmac.sha256('key', fox)).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
    expect(std.hmac.sha512('key', fox)).toBe(
      'b42af09057bac1e2d41708e48a902e09b5ff7f12ab428a4fe86653c73dd248fb82f948a549f7b791a5b41915ee4d1ec3935357e4e2317250d0372afa2ebeeb3a',
    );
  });

  it('gives it in base64 or base64url when asked', () => {
    expect(std.hmac.sha256('key', fox, 'base64')).toBe('97yD9DBThCSxMpjmqm+xQ+9NWaFJRhdZl0edvC0aPNg=');
    expect(std.hmac.sha256('key', fox, 'base64url')).toBe('97yD9DBThCSxMpjmqm-xQ-9NWaFJRhdZl0edvC0aPNg');
  });

  it('refuses a key or a text that is not a string, and an unknown encoding', () => {
    for (const [call, message] of [
      [() => std.hmac.sha256(1, fox), 'util.std.hmac.sha256 needs a string as its key'],
      [() => std.hmac.sha256('key', { fox }), 'util.std.hmac.sha256 needs a string as its text'],
      [() => std.hmac.sha512(undefined, undefined), 'util.std.hmac.sha512 needs a string as its key'],
      [
        () => std.hmac.sha256('key', fox, 'hex32'),
        'util.std.hmac.sha256 gives its digest in "hex", "base64" or "base64url": give one of them as its encoding, or none for "hex"',
      ],
    ] as const) {
      const error = thrown(call);
      expect(error).toBeInstanceOf(ExpressionError);
      expect((error as Error).message).toBe(message);
    }
  });
});
