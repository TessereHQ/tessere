import { describe, expect, it } from '@jest/globals';
import { differences, errorValue, isEqual, isLike, isPlainObject, keyPath, plainData, show } from './Values';

class Query {
  constructor(private readonly id: string) {}

  getId(): string {
    return this.id;
  }
}

class Plain {}

describe('show', () => {
  it('shows a value as JSON, and what JSON can not hold by what it is', () => {
    expect(show(undefined)).toBe('undefined');
    expect(show(null)).toBe('null');
    expect(show('text')).toBe('"text"');
    expect(show({ cost: 6.5 })).toBe('{"cost":6.5}');
    expect(show(() => 1)).toBe('a function');
    expect(show(Symbol('s'))).toBe('Symbol(s)');
    expect(show(10n)).toBe('10');
    expect(show(new Plain())).toBe('a Plain');
  });

  it('names an instance by its id, if it has a getId() that gives one', () => {
    expect(show(new Query('product'))).toBe("the Query 'product'");
    expect(show({ getId: () => 'x' })).toBe('{}');
    const numbered = new (class Numbered {
      getId() {
        return 7;
      }
    })();
    expect(show(numbered)).toBe('a Numbered');
    const failing = new (class Failing {
      getId(): string {
        throw new Error('no id');
      }
    })();
    expect(show(failing)).toBe('a Failing');
    const field = new (class Field {
      readonly getId = 'not a function';
    })();
    expect(show(field)).toBe('a Field');
  });

  it('shortens a long value, and names one with a cycle', () => {
    expect(show('x'.repeat(200))).toHaveLength(120);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(show(cyclic)).toBe('a value that cannot be shown');
  });
});

describe('keyPath', () => {
  it('writes a key as an expression reads it', () => {
    expect(keyPath('', 'result')).toBe('result');
    expect(keyPath('result', 'cost')).toBe('result.cost');
    expect(keyPath('reply.headers', 'content-type')).toBe('reply.headers["content-type"]');
  });
});

describe('differences', () => {
  it('checks only the keys an object gives', () => {
    expect(differences({ cost: 6.5 }, { cost: 6.5, currency: 'EUR' }, 'result')).toEqual([]);
    expect(differences({ cost: 6.5 }, { cost: 7 }, 'result')).toEqual([
      { path: 'result.cost', message: 'expected 6.5, got 7' },
    ]);
    expect(differences({ cost: 6.5 }, 'free', 'result')).toEqual([
      { path: 'result', message: 'expected an object, got "free"' },
    ]);
  });

  it('checks a list by its length, and each entry in turn', () => {
    expect(differences([{ code: '330' }], [{ code: '330', type: 'NOT_FOUND' }], 'errors')).toEqual([]);
    expect(differences([1], [1, 2], 'list')).toEqual([{ path: 'list', message: 'expected 1 entry, got 2: [1,2]' }]);
    expect(differences([1, 2], [1], 'list')).toEqual([{ path: 'list', message: 'expected 2 entries, got 1: [1]' }]);
    expect(differences([1, 2], [1, 3], 'list')).toEqual([{ path: 'list[1]', message: 'expected 2, got 3' }]);
    expect(differences([], 'none', 'list')).toEqual([{ path: 'list', message: 'expected a list, got "none"' }]);
  });

  it('compares any other value, and an instance of a class, by equality', () => {
    const query = new Query('q');
    expect(differences({ query }, { query }, 'request')).toEqual([]);
    expect(differences({ query }, { query: new Query('q') }, 'request')).toHaveLength(1);
    expect(differences({ query: new Query('product') }, { query: new Query('products') }, 'request')).toEqual([
      { path: 'request.query', message: "expected the Query 'product', got the Query 'products'" },
    ]);
    expect(differences(null, null, 'value')).toEqual([]);
    expect(differences(null, undefined, 'value')).toEqual([{ path: 'value', message: 'expected null, got undefined' }]);
    expect(differences(Number.NaN, Number.NaN, 'value')).toEqual([]);
    expect(differences('6.5', 6.5, 'value')).toHaveLength(1);
  });
});

describe('isLike and isEqual', () => {
  it('matches as an example, or entirely', () => {
    expect(isLike({ a: 1 }, { a: 1, b: 2 })).toBe(true);
    expect(isEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(isEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(isEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(isEqual([1, 2], [1])).toBe(false);
    expect(isEqual({ a: 1 }, { b: 1 })).toBe(false);
    expect(isEqual(1, 1)).toBe(true);
  });

  it('tells plain data from instances', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject(new Query('q'))).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
  });
});

describe('plainData and errorValue', () => {
  it('keeps what JSON can hold', () => {
    expect(plainData(undefined)).toBeUndefined();
    expect(plainData(() => 1)).toBeUndefined();
    expect(plainData({ a: 1, b: undefined, c: new Date(0) })).toEqual({ a: 1, c: '1970-01-01T00:00:00.000Z' });
  });

  it('reads an error as data: its message, its code and its fields', () => {
    const error = Object.assign(new Error('The parameters are not valid'), {
      code: 'WORKFLOW_INVALID_PARAMS',
      problems: [{ rule: 'france-weight' }],
      cause: new Error('hidden'),
      handler: () => 1,
    });
    expect(errorValue(error)).toEqual({
      message: 'The parameters are not valid',
      code: 'WORKFLOW_INVALID_PARAMS',
      problems: [{ rule: 'france-weight' }],
    });
    expect(errorValue('boom')).toEqual({ message: 'boom' });
    expect(errorValue({ reason: 1 })).toEqual({ reason: 1, message: '{"reason":1}' });
  });
});
