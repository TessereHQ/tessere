import { describe, expect, it } from '@jest/globals';
import { RecordingTelemetry } from './RecordingTelemetry';
import { Secrets } from './Secrets';
import { NOOP_TELEMETRY, type ITelemetry } from './Telemetry';
import {
  capturedBody,
  capturedHeaders,
  CREDENTIAL_HEADERS,
  errorCauses,
  headerAttributes,
  isCredentialHeader,
  isRedactedQueryParameter,
  readsCredentialHeader,
  readsCredentials,
  readsRedactedQueryParameter,
  redactedQuery,
  redactedUrl,
} from './TelemetryCapture';
import { CapturedList, capturedAttributes } from './TelemetryValues';

// A handle that captures the headers named, as the operator names them.
function naming(...headers: string[]): ITelemetry {
  return new RecordingTelemetry(true, { capture: ['calls'], headers }).handle('HttpConnector', 'shop');
}

// The items of a list a helper gives, or undefined for anything else.
function items(value: unknown): readonly string[] | undefined {
  return value instanceof CapturedList ? value.items : undefined;
}

describe('capturedHeaders', () => {
  it('gives the headers the handle names, in lower case, without those of OBS-012', () => {
    expect(capturedHeaders(naming('X-Request-Id', 'Authorization', 'content-type', 'X-API-Key'))).toEqual([
      'x-request-id',
      'content-type',
    ]);
  });

  it('gives none for a handle that is off, or that names none', () => {
    expect(capturedHeaders(NOOP_TELEMETRY)).toEqual([]);
    expect(
      capturedHeaders(new RecordingTelemetry(false, { headers: ['x-request-id'] }).handle('HttpConnector', 'shop')),
    ).toEqual([]);
    expect(capturedHeaders(new RecordingTelemetry().handle('HttpConnector', 'shop'))).toEqual([]);
  });
});

describe('readsCredentialHeader', () => {
  const HEADERS = ['request.headers'];

  it.each([
    'request.headers.authorization',
    'request.headers.Authorization',
    'request.headers.X-Api-Key',
    'request.headers.cookie.value',
    // A method of its value, as authorization.trim() reads it.
    'request.headers.authorization.trim',
    // All of them, or what holds them.
    'request.headers',
    'request',
  ])('tells that %s reads a header of OBS-012', (read) => {
    expect(readsCredentialHeader(read, HEADERS)).toBe(true);
  });

  it.each(['request.headers.x-request-id', 'request.body.authorization', 'request.params.id', 'session.token'])(
    "tells that %s doesn't",
    (read) => {
      expect(readsCredentialHeader(read, HEADERS)).toBe(false);
    },
  );

  it('reads nothing of headers that no path holds', () => {
    expect(readsCredentialHeader('request.headers.authorization', [])).toBe(false);
    expect(readsCredentialHeader('message.headers.cookie', ['message.headers'])).toBe(true);
  });
});

describe('readsCredentials', () => {
  const COOKIES = ['request.cookies'];

  it.each([
    'request.cookies.session',
    'request.cookies.anything',
    'request.cookies.session.trim',
    'request.cookies',
    'request',
  ])('tells that %s reads a value where every value holds credentials', (read) => {
    expect(readsCredentials(read, COOKIES)).toBe(true);
  });

  it.each(['request.headers.x-request-id', 'request.params.id', 'session.cookies'])("tells that %s doesn't", (read) => {
    expect(readsCredentials(read, COOKIES)).toBe(false);
  });

  it('reads nothing where no path holds credentials', () => {
    expect(readsCredentials('request.cookies.session', [])).toBe(false);
  });
});

describe('readsRedactedQueryParameter', () => {
  const QUERY = ['request.query'];

  it.each([
    'request.query.token',
    'request.query.access_token',
    'request.query.Access_Token',
    'request.query.X-Amz-Signature',
    'request.query.key.length',
    'request.query.token.slice',
    // All of it, or what holds it.
    'request.query',
    'request',
  ])('tells that %s reads a query parameter of OBS-012', (read) => {
    expect(readsRedactedQueryParameter(read, QUERY)).toBe(true);
  });

  it.each(['request.query.page', 'request.body.token', 'request.headers.token', 'session.token'])(
    "tells that %s doesn't",
    (read) => {
      expect(readsRedactedQueryParameter(read, QUERY)).toBe(false);
    },
  );

  it('reads nothing of a query that no path holds', () => {
    expect(readsRedactedQueryParameter('request.query.token', [])).toBe(false);
  });

  it('tells a parameter of OBS-012 in any case', () => {
    expect(isRedactedQueryParameter('Client_Secret')).toBe(true);
    expect(isRedactedQueryParameter('page')).toBe(false);
  });
});

describe('headerAttributes', () => {
  it('gives each header the operator names, by its name in lower case, its values as a list of strings', () => {
    const attributes = headerAttributes(naming('x-request-id', 'Accept', 'x-retry'), 'http.request.header.', {
      'X-Request-Id': 'r-1',
      accept: ['application/json', 'text/plain'],
      'x-retry': 2,
      'x-other': 'left out',
    });
    expect(Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, items(value)]))).toEqual({
      'http.request.header.x-request-id': ['r-1'],
      'http.request.header.accept': ['application/json', 'text/plain'],
      'http.request.header.x-retry': ['2'],
    });
  });

  it('reads headers that are a list of names and values, such as fetch gives, and bytes as their text', () => {
    const headers = new Headers({ 'X-Request-Id': 'r-1' });
    expect(items(headerAttributes(naming('x-request-id'), 'p.', headers)['p.x-request-id'])).toEqual(['r-1']);
    expect(
      items(headerAttributes(naming('x-tenant'), 'p.', { 'x-tenant': [Buffer.from('acme')] })['p.x-tenant']),
    ).toEqual(['acme']);
  });

  it('merges the values of a header given in several cases', () => {
    expect(
      items(
        headerAttributes(naming('x-tag'), 'p.', [
          ['X-Tag', 'a'],
          ['x-tag', 'b'],
        ] as const)['p.x-tag'],
      ),
    ).toEqual(['a', 'b']);
  });

  it('never gives a header of OBS-012, in any case, even when the handle names it', () => {
    // A provider that doesn't leave them out itself.
    const telemetry: ITelemetry = { ...NOOP_TELEMETRY, enabled: true, capturedHeaders: () => [...CREDENTIAL_HEADERS] };
    const headers = Object.fromEntries([...CREDENTIAL_HEADERS].map((name) => [name.toUpperCase(), 'secret']));
    expect(headerAttributes(telemetry, 'http.request.header.', headers)).toEqual({});
    expect(isCredentialHeader('Set-Cookie')).toBe(true);
    expect(isCredentialHeader('x-request-id')).toBe(false);
  });

  it('gives nothing while the handle names no header, or for no headers', () => {
    expect(headerAttributes(naming(), 'p.', { 'x-request-id': 'r-1' })).toEqual({});
    expect(headerAttributes(naming('x-request-id'), 'p.', undefined)).toEqual({});
    expect(headerAttributes(naming('x-request-id'), 'p.', { 'x-request-id': null })).toEqual({});
  });

  it('gives lists that a span holds as lists, with the secrets masked', () => {
    const attributes = headerAttributes(naming('x-request-id'), 'h.', { 'x-request-id': ['r-1', 'hunter2'] });
    expect(capturedAttributes(Object.entries(attributes), { secrets: new Secrets(['hunter2']) })).toEqual({
      'h.x-request-id': ['r-1', '‹secret›'],
    });
  });
});

describe('redactedQuery', () => {
  it('replaces the values of the parameters of OBS-012 with REDACTED, in any case, keeping their keys', () => {
    expect(redactedQuery('item=7&Token=abc&X-Amz-Signature=f00&sig=1&page=2')).toBe(
      'item=7&Token=REDACTED&X-Amz-Signature=REDACTED&sig=REDACTED&page=2',
    );
    expect(redactedQuery('access%5Ftoken=abc&api+key=1&apikey=2')).toBe(
      'access%5Ftoken=REDACTED&api+key=1&apikey=REDACTED',
    );
  });

  it('keeps everything else as it is written', () => {
    expect(redactedQuery('')).toBe('');
    expect(redactedQuery('flag&token&q=a%20b&%zz=1')).toBe('flag&token&q=a%20b&%zz=1');
  });
});

describe('redactedUrl', () => {
  it("replaces a URL's user and password with REDACTED:REDACTED, and redacts its query", () => {
    expect(redactedUrl('https://ann:pw@shop.example/stock?item=7&password=x#top')).toBe(
      'https://REDACTED:REDACTED@shop.example/stock?item=7&password=REDACTED#top',
    );
    expect(redactedUrl(new URL('http://ann@shop.example:8080/a?code=1'))).toBe(
      'http://REDACTED:REDACTED@shop.example:8080/a?code=REDACTED',
    );
  });

  it('keeps a URL without them as it is, and redacts the query of a relative one', () => {
    expect(redactedUrl('https://shop.example/stock/{item}')).toBe('https://shop.example/stock/{item}');
    expect(redactedUrl('https://shop.example/a?')).toBe('https://shop.example/a?');
    expect(redactedUrl('/stock?key=1&item=2')).toBe('/stock?key=REDACTED&item=2');
  });
});

describe('errorCauses', () => {
  it("lists what each cause in an error's chain says, outermost first, without the error's own message", () => {
    const error = new TypeError('fetch failed', {
      cause: new Error('connect ECONNREFUSED 127.0.0.1:1', { cause: 'socket closed' }),
    });
    expect(items(errorCauses(error))).toEqual(['connect ECONNREFUSED 127.0.0.1:1', 'socket closed']);
  });

  it("gives an AggregateError's errors, and a cause's code when it has no message", () => {
    const refused = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:1')], ''), {
      code: 'ECONNREFUSED',
    });
    expect(items(errorCauses(new TypeError('fetch failed', { cause: refused })))).toEqual([
      'ECONNREFUSED',
      'connect ECONNREFUSED ::1:1',
    ]);
  });

  it('gives nothing for an error without a cause, or for what is not an error, and ends a cycle', () => {
    expect(errorCauses(new Error('failed'))).toBeUndefined();
    expect(errorCauses('404')).toBeUndefined();
    expect(errorCauses(undefined)).toBeUndefined();
    const outer = new Error('outer');
    const inner = new Error('inner', { cause: outer });
    outer.cause = inner;
    expect(items(errorCauses(outer))).toEqual(['inner']);
  });
});

describe('capturedBody', () => {
  it('gives bytes as their type and size, never byte by byte', () => {
    expect(capturedBody(Buffer.from('%PDF-1.7'), 'application/pdf; charset=binary')).toBe(
      '‹binary application/pdf, 8 bytes›',
    );
    expect(capturedBody(new Uint8Array(3))).toBe('‹binary 3 bytes›');
    expect(capturedBody(new Uint8Array(1))).toBe('‹binary 1 byte›');
    expect(capturedBody(new Blob(['abc'], { type: 'text/csv' }))).toBe('‹binary text/csv, 3 bytes›');
  });

  it('gives a stream as its type, without reading it', () => {
    let pulled = false;
    const stream = new ReadableStream(
      {
        pull() {
          pulled = true;
        },
      },
      { highWaterMark: 0 },
    );
    expect(capturedBody(stream, 'text/event-stream')).toBe('‹stream text/event-stream›');
    expect(capturedBody({ pipe: () => undefined })).toBe('‹stream›');
    expect(pulled).toBe(false);
    expect(stream.locked).toBe(false);
  });

  it('gives anything else as it is, and an empty body as nothing', () => {
    const order = { id: 3 };
    expect(capturedBody(order, 'application/json')).toBe(order);
    expect(capturedBody('plain', 'text/plain')).toBe('plain');
    expect(capturedBody('')).toBeUndefined();
    expect(capturedBody(undefined)).toBeUndefined();
  });
});
