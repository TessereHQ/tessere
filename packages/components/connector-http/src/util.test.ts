import { jest } from '@jest/globals';
import {
  buildHeaders,
  mergeHeaders,
  serializeBody,
  parseResponseBody,
  parseResponseHeaders,
  NO_SPLIT_HEADERS,
  getHeaderValue,
  getFetchHeaders,
  getFetchBody,
  isJsonContentType,
  shouldRetry,
  sleep,
  withBodyContentType,
} from './util';
import { HttpConnectorMethod } from '.';

const createHeaders = (entries: Record<string, string | string[]>): Headers => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(entries)) {
    if (Array.isArray(value)) {
      for (const v of value) {
        headers.append(key, v);
      }
    } else {
      headers.set(key, value);
    }
  }
  return headers;
};

describe('HttpConnector util', () => {
  describe('buildHeaders', () => {
    it('should return empty headers when no config is provided', () => {
      const headers = buildHeaders();
      expect(headers).toEqual({});
    });

    it('should return empty headers for undefined config', () => {
      const headers = buildHeaders(undefined);
      expect(headers).toEqual({});
    });

    it('should set string header values', () => {
      const headers = buildHeaders({
        Authorization: 'Bearer token',
        'X-Api-Key': 'key123',
      });
      expect(headers.authorization).toBe('Bearer token');
      expect(headers['x-api-key']).toBe('key123');
    });

    it('should append array header values', () => {
      const headers = buildHeaders({
        Accept: ['application/json', 'text/html'],
      });
      expect(headers.accept).toEqual(['application/json', 'text/html']);
    });

    it('should skip undefined values', () => {
      const headers = buildHeaders({
        'X-Present': 'yes',
        'X-Missing': undefined,
      });
      expect(headers['x-present']).toBe('yes');
      expect(headers['x-missing']).toBeUndefined();
    });

    it('should clone array values to avoid accidental mutation', () => {
      const source = ['application/json'];
      const headers = buildHeaders({ accept: source });

      source.push('text/plain');

      expect(headers.accept).toEqual(['application/json']);
    });
  });

  describe('mergeHeaders', () => {
    it('should clone base headers when no request headers are provided', () => {
      const base = { 'x-base': 'value' };
      const merged = mergeHeaders(base);
      expect(merged['x-base']).toBe('value');
    });

    it('should not mutate the base headers', () => {
      const base = { 'x-base': 'original' };
      mergeHeaders(base, { 'x-base': 'overridden' });
      expect(base['x-base']).toBe('original');
    });

    it('should override base headers with request headers', () => {
      const base = { 'x-key': 'base-value' };
      const merged = mergeHeaders(base, { 'x-key': 'request-value' });
      expect(merged['x-key']).toBe('request-value');
    });

    it('should add new request headers alongside base headers', () => {
      const base = { 'x-base': 'value' };
      const merged = mergeHeaders(base, { 'x-extra': 'extra-value' });
      expect(merged['x-base']).toBe('value');
      expect(merged['x-extra']).toBe('extra-value');
    });

    it('should replace base values with array request headers', () => {
      const base = { accept: 'text/html' };
      const merged = mergeHeaders(base, {
        accept: ['application/json', 'text/xml'],
      });
      expect(merged.accept).toEqual(['application/json', 'text/xml']);
    });

    it('should skip undefined request header values', () => {
      const base = { 'x-keep': 'yes' };
      const merged = mergeHeaders(base, { 'x-keep': undefined });
      expect(merged['x-keep']).toBe('yes');
    });
  });

  describe('getHeaderValue', () => {
    it('should return string value for existing header', () => {
      const headers = { 'content-type': 'application/json' };

      const contentType = getHeaderValue(headers, 'content-type');

      expect(contentType).toBe('application/json');
    });

    it('should return first value when header has multiple values', () => {
      const headers = { 'content-type': ['application/json', 'text/plain'] };

      const contentType = getHeaderValue(headers, 'content-type');

      expect(contentType).toBe('application/json');
    });

    it('should match header key case-insensitively', () => {
      const headers = { 'content-type': 'application/json' };

      const contentType = getHeaderValue(headers, 'Content-Type');

      expect(contentType).toBe('application/json');
    });

    it('should return undefined for missing header', () => {
      const headers = { accept: 'application/json' };

      const contentType = getHeaderValue(headers, 'content-type');

      expect(contentType).toBeUndefined();
    });
  });

  describe('serializeBody', () => {
    it('should return String(body) when no content-type is set', () => {
      const result = serializeBody('hello', undefined);

      expect(result).toBe('hello');
    });

    it('should send a body that is not text as JSON when no content-type is set', () => {
      expect(serializeBody({ key: 'value' }, undefined)).toBe('{"key":"value"}');
      expect(serializeBody([1, 2], undefined)).toBe('[1,2]');
      expect(serializeBody(42, undefined)).toBe('42');
      expect(serializeBody(null, undefined)).toBe('null');
    });

    it('should JSON.stringify body for a +json content-type', () => {
      expect(serializeBody({ a: 1 }, 'application/problem+json')).toBe('{"a":1}');
      expect(serializeBody({ a: 1 }, 'Application/Vnd.Api+JSON; charset=utf-8')).toBe('{"a":1}');
    });

    it('should refuse a body that is not text for a content-type that is neither JSON nor a form', () => {
      expect(() => serializeBody({ key: 'value' }, 'application/xml')).toThrow(
        "The body of a request whose content-type is 'application/xml' must be text",
      );
    });

    it('should JSON.stringify body when content-type is application/json', () => {
      const result = serializeBody({ key: 'value' }, 'application/json');

      expect(result).toBe(JSON.stringify({ key: 'value' }));
    });

    it('should handle application/json with charset parameter', () => {
      const result = serializeBody({ a: 1 }, 'application/json; charset=utf-8');

      expect(result).toBe(JSON.stringify({ a: 1 }));
    });

    it('should form-encode body when content-type is application/x-www-form-urlencoded', () => {
      const result = serializeBody({ username: 'john', password: 'secret' }, 'application/x-www-form-urlencoded');

      expect(result).toBe('username=john&password=secret');
    });

    it('should return String(body) for unrecognized content-types', () => {
      const result = serializeBody('<root/>', 'application/xml');

      expect(result).toBe('<root/>');
    });

    it('should return String(body) for text/plain content-type', () => {
      const result = serializeBody('raw text', 'text/plain');

      expect(result).toBe('raw text');
    });

    it('should work with content-type resolved by getHeaderValue', () => {
      const headers = { 'content-type': ['application/json', 'text/plain'] };
      const contentType = getHeaderValue(headers, 'content-type');
      const result = serializeBody({ hello: 'world' }, contentType);

      expect(result).toBe(JSON.stringify({ hello: 'world' }));
    });
  });

  describe('getFetchBody', () => {
    it('should return undefined when body is undefined', () => {
      const result = getFetchBody(undefined, {});

      expect(result).toBeUndefined();
    });

    it('should serialize as JSON when content-type is application/json', () => {
      const result = getFetchBody({ key: 'value' }, { 'content-type': 'application/json' });

      expect(result).toBe(JSON.stringify({ key: 'value' }));
    });

    it('should serialize as string when content-type is not set', () => {
      const result = getFetchBody('hello', {});

      expect(result).toBe('hello');
    });

    it('should use first header value when content-type is an array', () => {
      const result = getFetchBody({ hello: 'world' }, { 'content-type': ['application/json', 'text/plain'] });

      expect(result).toBe(JSON.stringify({ hello: 'world' }));
    });
  });

  describe('isJsonContentType', () => {
    it('should accept application/json and +json types, with parameters and in any case', () => {
      expect(isJsonContentType('application/json')).toBe(true);
      expect(isJsonContentType('application/json; charset=utf-8')).toBe(true);
      expect(isJsonContentType('Application/JSON')).toBe(true);
      expect(isJsonContentType('application/problem+json')).toBe(true);
    });

    it('should refuse other types, including ones that only mention json', () => {
      expect(isJsonContentType('text/plain')).toBe(false);
      expect(isJsonContentType('application/jsonl')).toBe(false);
      expect(isJsonContentType('text/plain; note=json')).toBe(false);
    });
  });

  describe('withBodyContentType', () => {
    it('should say that a body that is not text is JSON when no content-type is given', () => {
      expect(withBodyContentType({ accept: 'text/html' }, { key: 'value' })).toEqual({
        accept: 'text/html',
        'content-type': 'application/json',
      });
    });

    it('should leave the headers of a text body, of no body, or with a content-type as they are', () => {
      const headers = { accept: 'text/html' };
      expect(withBodyContentType(headers, 'hello')).toBe(headers);
      expect(withBodyContentType(headers, undefined)).toBe(headers);
      const typed = { 'content-type': 'application/xml' };
      expect(withBodyContentType(typed, { key: 'value' })).toBe(typed);
    });
  });

  describe('getFetchHeaders', () => {
    it('should convert string and array values to fetch Headers', () => {
      const fetchHeaders = getFetchHeaders({
        'x-token': 'abc',
        accept: ['application/json', 'text/plain'],
      });

      expect(fetchHeaders.get('x-token')).toBe('abc');
      expect(fetchHeaders.get('accept')).toBe('application/json, text/plain');
    });

    it('should skip undefined header values', () => {
      const fetchHeaders = getFetchHeaders({
        'x-present': 'yes',
        'x-missing': undefined,
      });

      expect(fetchHeaders.get('x-present')).toBe('yes');
      expect(fetchHeaders.has('x-missing')).toBe(false);
    });
  });

  describe('parseResponseBody', () => {
    it('should parse JSON response body when content-type is application/json', async () => {
      const response = {
        headers: new Headers({ 'content-type': 'application/json' }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('{"key":"value"}'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toEqual({ key: 'value' });
    });

    it('should parse JSON response body when content-type is a +json type', async () => {
      const response = {
        headers: new Headers({ 'content-type': 'application/problem+json' }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('{"title":"Not Found"}'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toEqual({ title: 'Not Found' });
    });

    it('should parse JSON when content-type includes charset', async () => {
      const response = {
        headers: new Headers({
          'content-type': 'application/json; charset=utf-8',
        }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('{"a":1}'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toEqual({ a: 1 });
    });

    it('should return plain text when content-type is text/plain', async () => {
      const response = {
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('Hello, world!'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toBe('Hello, world!');
    });

    it('should return text when content-type is not JSON even if body is valid JSON', async () => {
      const response = {
        headers: new Headers({ 'content-type': 'text/html' }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('{"key":"value"}'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toBe('{"key":"value"}');
    });

    it('should return text when no content-type header is present', async () => {
      const response = {
        headers: new Headers(),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('some data'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toBe('some data');
    });

    it('should return empty string for empty body', async () => {
      const response = {
        headers: new Headers({ 'content-type': 'application/json' }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue(''),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toBe('');
    });

    it('should parse JSON array response', async () => {
      const response = {
        headers: new Headers({ 'content-type': 'application/json' }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('[1,2,3]'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toEqual([1, 2, 3]);
    });

    it('should parse JSON null response', async () => {
      const response = {
        headers: new Headers({ 'content-type': 'application/json' }),
        text: jest.fn<() => Promise<string>>().mockResolvedValue('null'),
      } as unknown as Response;
      const result = await parseResponseBody(response);
      expect(result).toBeNull();
    });
  });

  describe('parseResponseHeaders', () => {
    it('should return an empty object when given empty headers', () => {
      const result = parseResponseHeaders(new Headers());
      expect(result).toEqual({});
    });

    it('should pass through simple string headers unchanged', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'content-type': 'application/json',
          'x-request-id': 'abc123',
        }),
      );
      expect(result).toEqual({
        'content-type': 'application/json',
        'x-request-id': 'abc123',
      });
    });
  });

  describe('shouldRetry', () => {
    it('should return true for idempotent methods', () => {
      expect(shouldRetry(HttpConnectorMethod.GET)).toBe(true);
      expect(shouldRetry(HttpConnectorMethod.HEAD)).toBe(true);
      expect(shouldRetry(HttpConnectorMethod.TRACE)).toBe(true);
      expect(shouldRetry(HttpConnectorMethod.DELETE)).toBe(true);
      expect(shouldRetry(HttpConnectorMethod.OPTIONS)).toBe(true);
      expect(shouldRetry(HttpConnectorMethod.PUT)).toBe(true);
    });

    it('should return false for non-idempotent methods', () => {
      expect(shouldRetry(HttpConnectorMethod.PATCH)).toBe(false);
      expect(shouldRetry(HttpConnectorMethod.POST)).toBe(false);
    });
  });

  describe('sleep', () => {
    it('should resolve after delay', async () => {
      jest.useFakeTimers();

      try {
        const promise = sleep(100);

        let resolved = false;
        void promise.then(() => {
          resolved = true;
        });

        await jest.advanceTimersByTimeAsync(99);
        expect(resolved).toBe(false);

        await jest.advanceTimersByTimeAsync(1);
        await promise;
        expect(resolved).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('set-cookie header handling', () => {
    it('should preserve multiple set-cookie values as arrays', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'set-cookie': ['session=abc; Path=/', 'theme=dark; Path=/'],
        }),
      );
      expect(result['set-cookie']).toEqual(['session=abc; Path=/', 'theme=dark; Path=/']);
    });

    it('should preserve single set-cookie as an array', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'set-cookie': ['session=abc; Path=/'],
        }),
      );
      expect(result['set-cookie']).toEqual(['session=abc; Path=/']);
    });
  });

  describe('comma-separated value splitting', () => {
    it('should split comma-separated string values into arrays', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'accept-encoding': 'gzip, deflate, br',
        }),
      );
      expect(result['accept-encoding']).toEqual(['gzip', 'deflate', 'br']);
    });

    it('should trim whitespace from split values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'cache-control': 'public,  max-age=3600  ,  immutable',
        }),
      );
      expect(result['cache-control']).toEqual(['public', 'max-age=3600', 'immutable']);
    });

    it('should not split strings without commas', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'content-type': 'application/json',
        }),
      );
      expect(result['content-type']).toBe('application/json');
    });
  });

  describe('NO_SPLIT_HEADERS exclusions', () => {
    it('should not split date header values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          date: 'Tue, 04 Feb 2026 12:00:00 GMT',
        }),
      );
      expect(result.date).toBe('Tue, 04 Feb 2026 12:00:00 GMT');
    });

    it('should not split expires header values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          expires: 'Wed, 05 Feb 2026 12:00:00 GMT',
        }),
      );
      expect(result.expires).toBe('Wed, 05 Feb 2026 12:00:00 GMT');
    });

    it('should not split last-modified header values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'last-modified': 'Mon, 03 Feb 2026 10:30:00 GMT',
        }),
      );
      expect(result['last-modified']).toBe('Mon, 03 Feb 2026 10:30:00 GMT');
    });

    it('should not split if-modified-since header values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'if-modified-since': 'Sun, 02 Feb 2026 08:00:00 GMT',
        }),
      );
      expect(result['if-modified-since']).toBe('Sun, 02 Feb 2026 08:00:00 GMT');
    });

    it('should not split if-unmodified-since header values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'if-unmodified-since': 'Sat, 01 Feb 2026 06:00:00 GMT',
        }),
      );
      expect(result['if-unmodified-since']).toBe('Sat, 01 Feb 2026 06:00:00 GMT');
    });

    it('should not split retry-after header values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'retry-after': 'Fri, 07 Feb 2026 14:00:00 GMT',
        }),
      );
      expect(result['retry-after']).toBe('Fri, 07 Feb 2026 14:00:00 GMT');
    });

    it('should normalize header keys to lowercase', () => {
      const result = parseResponseHeaders(
        createHeaders({
          Date: 'Tue, 04 Feb 2026 12:00:00 GMT',
          Expires: 'Wed, 05 Feb 2026 12:00:00 GMT',
          'Last-Modified': 'Mon, 03 Feb 2026 10:30:00 GMT',
        }),
      );
      expect(result.date).toBe('Tue, 04 Feb 2026 12:00:00 GMT');
      expect(result.expires).toBe('Wed, 05 Feb 2026 12:00:00 GMT');
      expect(result['last-modified']).toBe('Mon, 03 Feb 2026 10:30:00 GMT');
    });
  });

  describe('mixed header scenarios', () => {
    it('should handle a mix of header types correctly', () => {
      const headers = new Headers();
      headers.set('content-type', 'application/json');
      headers.set('accept-encoding', 'gzip, deflate');
      headers.append('set-cookie', 'session=abc');
      headers.append('set-cookie', 'theme=dark');
      headers.set('date', 'Tue, 04 Feb 2026 12:00:00 GMT');
      headers.set('x-custom', 'single-value');

      const result = parseResponseHeaders(headers);

      expect(result['content-type']).toBe('application/json');
      expect(result['accept-encoding']).toEqual(['gzip', 'deflate']);
      expect(result['set-cookie']).toEqual(['session=abc', 'theme=dark']);
      expect(result.date).toBe('Tue, 04 Feb 2026 12:00:00 GMT');
      expect(result['x-custom']).toBe('single-value');
    });

    it('should normalize header keys to lowercase', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'Content-Type': 'application/json',
          'X-Request-ID': 'abc123',
        }),
      );
      expect(result['content-type']).toBe('application/json');
      expect(result['x-request-id']).toBe('abc123');
    });
  });

  describe('edge cases', () => {
    it('should handle empty string values', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'x-empty': '',
        }),
      );
      expect(result['x-empty']).toBe('');
    });

    it('should handle values with only commas', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'x-commas': ',,,',
        }),
      );
      expect(result['x-commas']).toEqual(['', '', '', '']);
    });

    it('should handle single comma in value', () => {
      const result = parseResponseHeaders(
        createHeaders({
          'x-single-comma': 'before,after',
        }),
      );
      expect(result['x-single-comma']).toEqual(['before', 'after']);
    });
  });

  describe('NO_SPLIT_HEADERS constant', () => {
    it('should contain all expected date-related headers', () => {
      expect(NO_SPLIT_HEADERS.has('date')).toBe(true);
      expect(NO_SPLIT_HEADERS.has('expires')).toBe(true);
      expect(NO_SPLIT_HEADERS.has('last-modified')).toBe(true);
      expect(NO_SPLIT_HEADERS.has('if-modified-since')).toBe(true);
      expect(NO_SPLIT_HEADERS.has('if-unmodified-since')).toBe(true);
      expect(NO_SPLIT_HEADERS.has('retry-after')).toBe(true);
    });

    it('should have exactly 6 entries', () => {
      expect(NO_SPLIT_HEADERS.size).toBe(6);
    });
  });
});
