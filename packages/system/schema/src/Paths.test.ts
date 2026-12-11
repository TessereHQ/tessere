import { describe, expect, it } from '@jest/globals';
import type { Schema } from '@tessere/core';
import { findPath, formatPath, isGiven, parsePath } from './Paths';

const account: Schema = {
  type: 'object',
  properties: [
    {
      name: 'account',
      schema: {
        type: 'object',
        properties: [
          { name: 'x-id', schema: { type: 'string' } },
          { name: 'tags', schema: { type: 'array', items: { type: 'string' } } },
          { name: 'extra', schema: { type: 'object', additionalProperties: true } },
        ],
      },
    },
  ],
};

describe('parsePath', () => {
  it('reads a path as an expression writes it', () => {
    expect(parsePath('account')).toEqual(['account']);
    expect(parsePath('account.number')).toEqual(['account', 'number']);
    expect(parsePath('account["x-id"].a')).toEqual(['account', 'x-id', 'a']);
    expect(parsePath('["a\\"b"]')).toEqual(['a"b']);
  });

  it('refuses what is not a path', () => {
    for (const text of ['', '.a', 'a.', 'a..b', 'a[0]', '1a', 'a b', 'a["x"']) {
      expect(parsePath(text)).toBeUndefined();
    }
  });

  it('writes a path from its keys', () => {
    expect(formatPath(['account', 'x-id'])).toBe('account["x-id"]');
  });
});

describe('findPath', () => {
  it('finds the properties along a path', () => {
    const found = findPath(account, ['account', 'x-id']);
    expect(found).toMatchObject({ ok: true, open: false });
    expect(found.ok && found.properties.map(({ name }) => name)).toEqual(['account', 'x-id']);
    expect(findPath(account, ['account', 'extra', 'any', 'more'])).toMatchObject({ ok: true, open: true });
  });

  it('says what is wrong with a path', () => {
    expect(findPath(account, ['account', 'nope'])).toEqual({
      ok: false,
      code: 'unknown',
      at: 'account',
      key: 'nope',
      available: ['x-id', 'tags', 'extra'],
    });
    expect(findPath(account, ['account', 'tags', 'first'])).toMatchObject({
      ok: false,
      code: 'type',
      at: 'account.tags',
    });
  });
});

describe('isGiven', () => {
  it('needs every key of the path present and not null', () => {
    expect(isGiven({ a: { b: 0 } }, ['a', 'b'])).toBe(true);
    expect(isGiven({ a: { b: null } }, ['a', 'b'])).toBe(false);
    expect(isGiven({ a: null }, ['a', 'b'])).toBe(false);
    expect(isGiven({}, ['a'])).toBe(false);
    expect(isGiven('x', ['a'])).toBe(false);
  });
});
