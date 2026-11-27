import { describe, expect, it } from '@jest/globals';
import { Handler, HttpResponder } from '@tessere/listener-http';
import type { Operation } from '@tessere/openapi';
import { givenStatuses, keyCovers, unanswered } from './Statuses';

function responder(id: string | undefined, status: number | undefined): HttpResponder {
  return new HttpResponder(id, undefined, status, undefined, undefined);
}

describe('the statuses of a route', () => {
  it("are its responders', 200 for one without, named by id or by place", () => {
    const handlers = [
      new Handler('check', undefined, undefined, undefined, [responder(undefined, 401)]),
      new Handler(undefined, undefined, undefined, undefined, [
        responder('found', undefined),
        ...Array.from({ length: 12 }, () => responder(undefined, 404)),
      ]),
    ];
    const given = givenStatuses(handlers);
    expect(given.slice(0, 4)).toEqual([
      { status: 401, responder: "the 1st responder of handler 'check'" },
      { status: 200, responder: "responder 'found'" },
      { status: 404, responder: 'the 2nd responder of the 2nd handler' },
      { status: 404, responder: 'the 3rd responder of the 2nd handler' },
    ]);
    expect(given.map(({ responder: name }) => name.split(' ')[1])).toContain('11th');
  });
});

describe('a documented response', () => {
  it('stands for its status, its range, or with default, every status', () => {
    expect([keyCovers('404', 404), keyCovers('4XX', 404), keyCovers('DEFAULT', 503), keyCovers('5XX', 404)]).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("is unanswered when no responder gives it, or only the listener's own without its body", () => {
    const operation: Operation = {
      method: 'POST',
      path: '/a',
      parameters: [],
      responses: [
        { key: '201', headers: [] },
        { key: '2XX', headers: [] },
        { key: '400', headers: [], content: [{ type: 'application/json' }] },
        { key: '415', headers: [] },
        { key: '409', headers: [] },
        { key: '5XX', headers: [], content: [{ type: 'application/json' }] },
        { key: 'DEFAULT', headers: [] },
      ],
    };
    const replacing = (status: number) => (status === 500 ? 'internal-server-error' : undefined);
    expect(
      unanswered(operation, [201], [400, 415, 500], replacing, { 400: 'bad-request', 500: 'internal-server-error' }),
    ).toEqual([{ status: '400', responder: 'bad-request' }, { status: '409' }]);
  });
});
