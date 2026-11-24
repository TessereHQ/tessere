import { describe, expect, it } from '@jest/globals';
import { parsePointer, toPointer, valueAt } from './Pointer';

describe('JSON Pointers', () => {
  it('are written and read with ~ and / escaped', () => {
    expect(toPointer(['a/b', 'c~d', 0])).toBe('/a~1b/c~0d/0');
    expect(parsePointer('/a~1b/c~0d/0')).toEqual(['a/b', 'c~d', '0']);
    expect(parsePointer('')).toEqual([]);
    expect(parsePointer('a')).toBeUndefined();
  });

  it('name values in objects and lists, or nothing', () => {
    const root = { a: [{ b: 1 }] };
    expect(valueAt(root, '/a/0/b')).toBe(1);
    expect(valueAt(root, '/a/1')).toBeUndefined();
    expect(valueAt(root, '/a/x')).toBeUndefined();
    expect(valueAt(root, 'a')).toBeUndefined();
  });
});
