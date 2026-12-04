import { describe, expect, it } from '@jest/globals';
import { PAGE, plain, Variables } from './Variables';

const masked = (text: string) => text.replaceAll('s3cret', '‹secret›');

describe('variables', () => {
  it('shows a value as text, masked, and gives a reference to one that opens', () => {
    const variables = new Variables(masked);
    expect(variables.variable(1, 'name', 'Ada', 'params.name')).toEqual({
      name: 'name',
      value: '"Ada"',
      type: 'string',
      variablesReference: 0,
      evaluateName: 'params.name',
    });
    const list = variables.variable(1, 'items', [1, 2], 'items');
    expect(list).toMatchObject({ value: 'Array(2)', type: 'array', indexedVariables: 2 });
    expect(list.variablesReference).toBeGreaterThan(0);
    expect(variables.variable(1, 'empty', {}, undefined)).toEqual({
      name: 'empty',
      value: '{}',
      type: 'object',
      variablesReference: 0,
    });
    expect(variables.variable(1, 'none', [], 'none').variablesReference).toBe(0);
  });

  it.each([
    [undefined, 'undefined'],
    [null, 'null'],
    [3.5, '3.5'],
    [true, 'true'],
    [10n, '10'],
    ['a "s3cret"', '"a \\"‹secret›\\""'],
    [() => 1, 'ƒ'],
    [Symbol('s3cret'), 'Symbol(‹secret›)'],
    [{ a: 1, b: { c: 2 }, d: [1] }, '{a: 1, b: {…}, d: Array(1)}'],
    [new Error('no s3cret'), '{name: "Error", message: "no ‹secret›"}'],
  ])('shows %p as %p', (value, text) => {
    expect(new Variables(masked).text(value)).toBe(text);
  });

  it('shortens a long object', () => {
    const value = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`key${index}`, index]));
    const text = new Variables(masked).text(value);
    expect(text.length).toBeLessThan(100);
    expect(text).toMatch(/, …\}$/);
  });

  it('shows an error as its name, message and code', () => {
    expect(plain(Object.assign(new TypeError('bad'), { code: 'E_BAD' }))).toEqual({
      name: 'TypeError',
      message: 'bad',
      code: 'E_BAD',
    });
    expect(plain('text')).toBe('text');
  });

  it('opens an object and a list, with the expressions that read their entries', () => {
    const variables = new Variables(masked);
    const scope = variables.scope(1, { params: { name: 'Ada', 'odd key': 1 }, list: ['a', ['b']] });
    const [params, list] = variables.children(scope);
    expect(params).toMatchObject({ name: 'params', evaluateName: 'params' });
    expect(
      variables.children(params?.variablesReference ?? 0).map(({ name, evaluateName }) => [name, evaluateName]),
    ).toEqual([
      ['name', 'params.name'],
      ['odd key', 'params["odd key"]'],
    ]);
    const items = variables.children(list?.variablesReference ?? 0);
    expect(items.map(({ evaluateName }) => evaluateName)).toEqual(['list[0]', 'list[1]']);
    expect(variables.children(items[1]?.variablesReference ?? 0, 'indexed')).toMatchObject([
      { evaluateName: 'list[1][0]' },
    ]);
    expect(variables.children(list?.variablesReference ?? 0, 'named')).toEqual([]);
    expect(variables.children(params?.variablesReference ?? 0, 'indexed')).toEqual([]);
  });

  it('reads the entries of a scope as entries of its path', () => {
    const variables = new Variables(masked);
    const scope = variables.scope(1, { port: 8080, 'base-url': 'x' }, 'config');
    expect(variables.children(scope).map(({ evaluateName }) => evaluateName)).toEqual([
      'config.port',
      'config["base-url"]',
    ]);
  });

  it('gives a list in pages, and an object in pages of entries', () => {
    const variables = new Variables(masked);
    const list = variables.variable(
      1,
      'list',
      Array.from({ length: 250 }, (_, index) => index),
      'list',
    );
    expect(variables.children(list.variablesReference, undefined, 200, 100).map(({ name }) => name)).toEqual(
      Array.from({ length: 50 }, (_, index) => String(200 + index)),
    );
    const many = Object.fromEntries(Array.from({ length: 2 * PAGE + 1 }, (_, index) => [`k${index}`, index]));
    const object = variables.variable(1, 'many', many, undefined);
    const pages = variables.children(object.variablesReference);
    expect(pages.map(({ name }) => name)).toEqual(['[0…99]', '[100…199]', '[200…200]']);
    const last = variables.children(pages[2]?.variablesReference ?? 0);
    expect(last).toEqual([{ name: 'k200', value: '200', type: 'number', variablesReference: 0, evaluateName: 'k200' }]);
  });

  it("lets go of a thread's references when it goes on, and of every one when asked", () => {
    const variables = new Variables(masked);
    const first = variables.scope(1, { a: 1 });
    const second = variables.scope(2, { b: 2 });
    variables.release(1);
    expect(variables.children(first)).toEqual([]);
    expect(variables.children(second)).toHaveLength(1);
    variables.clear();
    expect(variables.children(second)).toEqual([]);
  });

  it('opens nothing for a value that is not an object or a list', () => {
    const variables = new Variables(masked);
    const scope = variables.scope(1, { a: 1 });
    expect(variables.children(scope + 100)).toEqual([]);
  });
});
