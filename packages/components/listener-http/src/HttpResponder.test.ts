import { describe, expect, it } from '@jest/globals';
import type { IResolver } from '@tessere/core';
import { HttpResponder } from './HttpResponder';

function value(result: unknown): IResolver {
  return { resolve: () => Promise.resolve(result) };
}

describe('HttpResponder', () => {
  it('always matches without a condition', async () => {
    const responder = new HttpResponder('r', undefined, undefined, undefined, undefined);
    expect(await responder.matches({})).toBe(true);
  });

  it.each([
    [true, true],
    [1, true],
    [false, false],
    [null, false],
    ['', false],
  ])('matches a condition of %j: %j', async (condition, matches) => {
    const responder = new HttpResponder('r', value(condition), undefined, undefined, undefined);
    expect(await responder.matches({})).toBe(matches);
  });

  it('replies 200 with no headers or body by default', async () => {
    const responder = new HttpResponder('r', undefined, undefined, undefined, undefined);
    expect(await responder.respond({})).toEqual({
      statusCode: 200,
      headers: {},
      body: undefined,
    });
  });

  it('answers with the status it is given when it sets none, and its own otherwise', async () => {
    expect(
      (await new HttpResponder(undefined, undefined, undefined, undefined, undefined).respond({}, 404)).statusCode,
    ).toBe(404);
    expect((await new HttpResponder(undefined, undefined, 418, undefined, undefined).respond({}, 404)).statusCode).toBe(
      418,
    );
  });

  it('names a responder without an id as such when its headers are not an object', async () => {
    const responder = new HttpResponder(undefined, undefined, undefined, value('x'), undefined);
    expect(responder.getId()).toBeUndefined();
    await expect(responder.respond({})).rejects.toThrow('The headers of a responder must be an object');
  });

  it('passes the context to each resolver', async () => {
    const echo: IResolver = {
      resolve: (context) => Promise.resolve({ seen: context.result }),
    };
    const responder = new HttpResponder('r', undefined, 201, undefined, echo);
    expect(await responder.respond({ result: 'x' })).toMatchObject({
      statusCode: 201,
      body: { seen: 'x' },
    });
  });

  it('turns numbers and booleans in headers into strings', async () => {
    const responder = new HttpResponder(
      'r',
      undefined,
      undefined,
      value({ 'x-a': 'a', 'x-b': 2, 'x-c': true }),
      undefined,
    );
    expect((await responder.respond({})).headers).toEqual({
      'x-a': 'a',
      'x-b': '2',
      'x-c': 'true',
    });
  });

  it.each([
    [['x'], "The headers of responder 'r' must be an object"],
    ['x', "The headers of responder 'r' must be an object"],
    [{ 'x-a': { b: 1 } }, "The header 'x-a' must be a string"],
    [{ 'x-a': null }, "The header 'x-a' must be a string"],
  ])('rejects headers %j', async (headers, message) => {
    const responder = new HttpResponder('r', undefined, undefined, value(headers), undefined);
    await expect(responder.respond({})).rejects.toThrow(message);
  });
});

describe('the status of a responder', () => {
  it('is the one it gives, or undefined when it gives none', () => {
    expect(new HttpResponder('a', undefined, 201, undefined, undefined).getStatusCode()).toBe(201);
    expect(new HttpResponder('a', undefined, undefined, undefined, undefined).getStatusCode()).toBeUndefined();
  });
});
