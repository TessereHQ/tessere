import { describe, expect, it } from '@jest/globals';
import { parsePartial } from './Partial';

describe('parsePartial', () => {
  it('closes the strings, lists and objects that are still open', () => {
    expect(parsePartial('{"answer":"It co')).toEqual({ answer: 'It co' });
    expect(parsePartial('{"items":[{"name":"box"},{"name":"ba')).toEqual({
      items: [{ name: 'box' }, { name: 'ba' }],
    });
    expect(parsePartial('["a", "b"')).toEqual(['a', 'b']);
    expect(parsePartial('{"a":{"b":')).toEqual({ a: {} });
  });

  it('leaves out what is not certain yet: a key without its value, and a number or literal not yet ended', () => {
    expect(parsePartial('{"answer":"It costs", "cos')).toEqual({ answer: 'It costs' });
    expect(parsePartial('{"answer":"x", "cost"')).toEqual({ answer: 'x' });
    expect(parsePartial('{"cost":12')).toEqual({});
    expect(parsePartial('{"cost":12.')).toEqual({});
    expect(parsePartial('{"cost":12,')).toEqual({ cost: 12 });
    expect(parsePartial('{"ok":tr')).toEqual({});
    expect(parsePartial('{"ok":true}')).toEqual({ ok: true });
    expect(parsePartial('[1, null, false]')).toEqual([1, null, false]);
  });

  it('reads escapes, and leaves out one that is cut off', () => {
    expect(parsePartial('{"a":"line\\nnext \\"quoted\\" \\u00e9')).toEqual({ a: 'line\nnext "quoted" é' });
    expect(parsePartial('{"a":"cut \\')).toEqual({ a: 'cut ' });
    expect(parsePartial('{"a":"cut \\u00')).toEqual({ a: 'cut ' });
    expect(parsePartial('{"a\\"b":1}')).toEqual({ 'a"b': 1 });
  });

  it('gives nothing for text that is not JSON, or before anything of a value is written', () => {
    expect(parsePartial('')).toBeUndefined();
    expect(parsePartial('   ')).toBeUndefined();
    expect(parsePartial('Let me look that up.')).toBeUndefined();
    expect(parsePartial('{"a" 1}')).toBeUndefined();
    expect(parsePartial('{1:2}')).toBeUndefined();
    expect(parsePartial('{"a":1x,')).toBeUndefined();
    expect(parsePartial('42')).toBeUndefined();
    expect(parsePartial('42 ')).toBe(42);
  });
});
