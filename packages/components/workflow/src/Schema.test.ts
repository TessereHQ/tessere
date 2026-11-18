import { describe, expect, it } from '@jest/globals';
import { checkValue, compileSchema } from './Schema';

describe('compileSchema and checkValue', () => {
  const validate = compileSchema(
    {
      type: 'object',
      properties: { name: { type: 'string' }, email: { format: 'email' }, kind: { default: 'person' } },
      required: ['name'],
      additionalProperties: false,
    },
    'The schema',
  );

  it('gives the value with its defaults, on a copy', () => {
    const value = { name: 'Ada' };
    expect(checkValue(validate, value, 'The value')).toEqual({ ok: true, value: { name: 'Ada', kind: 'person' } });
    expect(value).toEqual({ name: 'Ada' });
  });

  it('names every problem, by the path an expression reads', () => {
    expect(checkValue(validate, { email: 'nope', other: 1 }, 'The value')).toEqual({
      ok: false,
      problems: ["'name' is required", "'other' is not declared", '\'email\' must match format "email"'],
    });
    expect(checkValue(compileSchema({ type: 'string' }, 'The schema'), 42, 'The value')).toEqual({
      ok: false,
      problems: ['The value must be string'],
    });
    expect(checkValue(compileSchema({ type: 'string' }, 'The schema'), undefined, 'The value')).toEqual({
      ok: false,
      problems: ['The value must be string'],
    });
  });

  it('refuses a schema that is not valid, saying which', () => {
    expect(() => compileSchema({ type: 'nonsense' }, "The Params schema of workflow 'w'")).toThrow(
      "The Params schema of workflow 'w' is not valid",
    );
  });
});
