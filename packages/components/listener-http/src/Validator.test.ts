import { describe, expect, it } from '@jest/globals';
import type { ExpressionContext, IResolver, Schema } from '@tessere/core';
import type { HttpRequest } from './Http';
import { Validator, ValidatorResponder } from './Validator';
import type { ValidatorPart } from './Validator';

type Read = (context: ExpressionContext) => unknown;

function resolver(read: Read): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

const responder = new ValidatorResponder(undefined, undefined, undefined, undefined);

function validator(
  options: {
    id?: string;
    body?: Schema;
    query?: Schema;
    headers?: Schema;
    path?: Schema;
    condition?: Read;
  } = {},
): Validator {
  const part = (schema: Schema | undefined): ValidatorPart | undefined =>
    schema === undefined ? undefined : { schema };
  return new Validator(
    options.id,
    part(options.body),
    part(options.query),
    part(options.headers),
    part(options.path),
    options.condition === undefined ? undefined : resolver(options.condition),
    responder,
  );
}

function request(given: Partial<HttpRequest> = {}): HttpRequest {
  return { method: 'POST', path: '/bookings', params: {}, query: {}, headers: {}, body: null, ...given };
}

const integer: Schema = { type: 'integer' };
const required = (name: string, schema: Schema): Schema => ({
  type: 'object',
  properties: [{ name, schema, required: true }],
});

describe('a validator', () => {
  it('exposes its id and its responder', () => {
    const checked = validator({ id: 'my-validator', condition: () => true });
    expect(checked.getId()).toBe('my-validator');
    expect(checked.getResponder()).toBe(responder);
    expect(validator({ condition: () => true }).getId()).toBeUndefined();
  });

  it('needs a part or a condition, and a responder', () => {
    expect(() => validator()).toThrow('A validator needs at least one of: Body, Query, Headers, Path, condition');
    expect(() => validator({ id: 'empty' })).toThrow(
      "Validator 'empty' needs at least one of: Body, Query, Headers, Path, condition",
    );
    expect(
      () =>
        new Validator(
          'mute',
          undefined,
          undefined,
          undefined,
          undefined,
          resolver(() => true),
          undefined as unknown as ValidatorResponder,
        ),
    ).toThrow("Validator 'mute' needs a responder");
  });

  it('refuses a schema that is not valid, as one written in code can be', () => {
    const wrong = { type: 'text' } as unknown as Schema;
    expect(() => validator({ query: wrong })).toThrow(/^The Query schema of a validator is not valid: /);
    expect(() => validator({ id: 'Typed', body: wrong })).toThrow(
      /^The Body schema of validator 'Typed' is not valid: /,
    );
  });

  it('passes a request whose parts match, as they leave it', async () => {
    const checked = validator({
      path: required('year', integer),
      query: { type: 'object', properties: [{ name: 'page', schema: integer, default: 1 }] },
      headers: required('x-retries', integer),
      body: required('name', { type: 'string' }),
    });
    const given = request({
      params: { year: '2026' },
      headers: { host: 'localhost', 'x-retries': '2' },
      body: { name: 'Ada' },
    });
    expect(await checked.check({ request: given })).toEqual({
      passed: true,
      request: {
        method: 'POST',
        path: '/bookings',
        params: { year: 2026 },
        query: { page: 1 },
        headers: { host: 'localhost', 'x-retries': 2 },
        body: { name: 'Ada' },
      },
    });
    // The request it was given is not changed.
    expect(given.params).toEqual({ year: '2026' });
  });

  it('keeps what else a request holds, such as what a listener built on this one adds', async () => {
    const given = { ...request({ body: { name: 'Ada' } }), operation: 'sayHello' };
    const result = await validator({ body: required('name', { type: 'string' }) }).check({ request: given });
    expect(result).toMatchObject({ passed: true, request: { operation: 'sayHello' } });
  });

  it('reports the problems of every part, in the order a request is read', async () => {
    const checked = validator({
      body: required('name', { type: 'string' }),
      headers: required('x-retries', integer),
      query: required('page', integer),
      path: required('year', integer),
    });
    const result = await checked.check({
      request: request({ params: { year: 'x' }, query: { page: 'y' }, headers: {}, body: {} }),
    });
    expect(result).toMatchObject({
      passed: false,
      errors: [
        { in: 'path', name: 'year' },
        { in: 'query', name: 'page' },
        { in: 'header', name: 'x-retries' },
        { in: 'body', path: 'name' },
      ],
    });
  });

  it('checks its condition only when its parts pass, with the request as they leave it', async () => {
    const seen: unknown[] = [];
    const checked = validator({
      query: required('page', integer),
      condition: ({ request: converted, vars }) => {
        const { page } = (converted as HttpRequest).query as unknown as { page: number };
        seen.push(page);
        return page <= (vars as { pages: number }).pages;
      },
    });
    const values = (page: string) => ({ request: request({ query: { page } }), vars: { pages: 3 } });

    expect(await checked.check(values('two'))).toMatchObject({ passed: false, errors: [{ name: 'page' }] });
    expect(seen).toEqual([]);

    expect(await checked.check(values('2'))).toMatchObject({ passed: true, request: { query: { page: 2 } } });
    // A condition that doesn't hold has nothing to list.
    expect(await checked.check(values('4'))).toEqual({ passed: false, errors: undefined });
    expect(seen).toEqual([2, 4]);
  });

  it('takes a truthy value of its condition as a request that passes', async () => {
    const given = request({ headers: { authorization: 'Bearer abc' } });
    const checked = validator({ condition: ({ request: read }) => (read as HttpRequest).headers.authorization });
    expect(await checked.check({ request: given })).toEqual({ passed: true, request: given });
    expect(await checked.check({ request: request() })).toEqual({ passed: false, errors: undefined });
  });

  it('fails as its condition does, which is a mistake in the script', async () => {
    const checked = validator({
      condition: ({ request: read }) => ((read as HttpRequest).body as { until: string }).until > '2026',
    });
    await expect(checked.check({ request: request() })).rejects.toThrow(TypeError);
  });
});

describe("a validator's responder", () => {
  it('always matches, and answers with the status it is given unless it sets one', async () => {
    const plain = new ValidatorResponder('refused', undefined, undefined, undefined);
    expect(plain.getId()).toBe('refused');
    expect(await plain.matches({})).toBe(true);
    expect(await plain.respond({}, 400)).toEqual({ statusCode: 400, headers: {}, body: undefined });

    const own = new ValidatorResponder(
      undefined,
      422,
      resolver(() => ({ 'x-reason': 'shape' })),
      resolver(({ errors }) => ({ errors })),
    );
    expect(await own.respond({ errors: [] }, 400)).toEqual({
      statusCode: 422,
      headers: { 'x-reason': 'shape' },
      body: { errors: [] },
    });
  });
});
