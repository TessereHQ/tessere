import { describe, expect, it } from '@jest/globals';
import { toData } from './Data';

// A date as a Day.js date is: fields of its own, and a toJSON on its prototype.
class Stamp {
  readonly $d: Date;

  constructor(text: string) {
    this.$d = new Date(text);
  }

  toJSON(): string {
    return this.$d.toISOString();
  }
}

const TEXT = '2026-03-01T10:00:00.000Z';

describe('toData', () => {
  it('gives a value with a toJSON method as what it gives, at any depth', () => {
    const at = new Stamp(TEXT);
    expect(toData(at)).toBe(TEXT);
    expect(toData({ order: { at, items: [at, new Date(TEXT)] } })).toEqual({
      order: { at: TEXT, items: [TEXT, TEXT] },
    });
  });

  it('calls toJSON with the key or the index, as JSON.stringify does', () => {
    const keys: unknown[] = [];
    const value = {
      toJSON(key: unknown) {
        keys.push(key);
        return 'x';
      },
    };
    toData({ a: value, list: [value] });
    toData(value);
    expect(keys).toEqual(['a', '0', '']);
  });

  it('converts inside what a toJSON gives, but does not call its own toJSON again', () => {
    const inner = { toJSON: () => 'inner' };
    const outer = { toJSON: () => ({ inner, toJSON: () => 'again' }) };
    expect(toData(outer)).toEqual({ inner: 'inner', toJSON: expect.any(Function) });
  });

  it('copies lists and objects, so that the copy can change without the value', () => {
    const given = { list: [1, { a: 2 }], nested: { b: 3 } };
    const data = toData(given) as typeof given;
    expect(data).toEqual(given);
    expect(data).not.toBe(given);
    expect(data.list).not.toBe(given.list);
    expect(data.list[1]).not.toBe(given.list[1]);
    expect(data.nested).not.toBe(given.nested);
  });

  it('without a copy, gives back what holds nothing to convert, and new lists and objects only on the way to what does', () => {
    const plain = { a: [1, 2], b: { c: 'x' } };
    expect(toData(plain, { copy: false })).toBe(plain);
    const frozen = Object.freeze({ a: Object.freeze([1]) });
    expect(toData(frozen, { copy: false })).toBe(frozen);

    const given = { keep: { c: 'x' }, list: [{ d: 1 }, new Stamp(TEXT), 'z'], other: { at: new Stamp(TEXT) } };
    const data = toData(given, { copy: false }) as Record<string, unknown>;
    expect(data).toEqual({ keep: { c: 'x' }, list: [{ d: 1 }, TEXT, 'z'], other: { at: TEXT } });
    expect(data).not.toBe(given);
    expect(data.keep).toBe(given.keep);
    expect((data.list as unknown[])[0]).toBe(given.list[0]);
    expect(given.list[1]).toBeInstanceOf(Stamp);
  });

  it('keeps binary data as it is, though it has a toJSON', () => {
    const bytes = Buffer.from('hi');
    const view = new Uint8Array([1, 2]);
    const buffer = new ArrayBuffer(2);
    const data = toData({ bytes, view, buffer }) as Record<string, unknown>;
    expect(data.bytes).toBe(bytes);
    expect(data.view).toBe(view);
    expect(data.buffer).toBe(buffer);
    expect(toData(bytes, { copy: false })).toBe(bytes);
    // Also when a toJSON gives it.
    expect(toData({ toJSON: () => bytes })).toBe(bytes);
  });

  it('makes any other object a plain one of its own enumerable properties', () => {
    class Point {
      constructor(
        readonly x: number,
        readonly y: number,
      ) {}

      get sum(): number {
        return this.x + this.y;
      }
    }
    for (const copy of [true, false]) {
      const data = toData({ point: new Point(1, 2) }, { copy }) as { point: unknown };
      expect(Object.getPrototypeOf(data.point)).toBe(Object.prototype);
      expect(data.point).toEqual({ x: 1, y: 2 });
    }
    expect(Object.getPrototypeOf(toData(Object.assign(Object.create(null), { a: 1 })))).toBe(Object.prototype);
  });

  it('keeps every other value as it is, and undefined keys in their object', () => {
    const fn = () => 1;
    for (const value of [null, undefined, 1, 'a', true, 10n, fn]) {
      expect(toData(value)).toBe(value);
    }
    const data = toData({ a: undefined, b: null });
    expect(Object.keys(data as object)).toEqual(['a', 'b']);
    expect(toData([undefined, null])).toEqual([undefined, null]);
  });

  it('keeps a key named __proto__ as a key of its own', () => {
    const given = JSON.parse('{"__proto__": {"polluted": true}, "at": "x"}') as object;
    for (const copy of [true, false]) {
      const data = toData({ ...given, at: new Stamp(TEXT) }, { copy }) as Record<string, unknown>;
      expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
      expect(Object.keys(data)).toEqual(['__proto__', 'at']);
      expect(data.polluted).toBeUndefined();
    }
  });

  it('refuses a value that holds itself, but takes one that holds a value twice', () => {
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = { loop };
    expect(() => toData(loop)).toThrow(new TypeError('The value holds itself, which JSON cannot write'));
    const list: unknown[] = [];
    list.push(list);
    expect(() => toData(list, { copy: false })).toThrow(TypeError);
    const shared = { b: 1 };
    expect(toData({ x: shared, y: [shared] })).toEqual({ x: { b: 1 }, y: [{ b: 1 }] });
  });
});
