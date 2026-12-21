import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest } from '@jest/globals';
import type { IEventEmitter, SourceLocation } from '@tessere/core';
import { blockSpan, RecordingTelemetry } from '@tessere/core';
import type { HttpConnectorConfig, HttpConnectorRequest } from '.';
import {
  TYPE,
  HttpConnector,
  HttpConnectorError,
  HttpConnectorConfigError,
  HttpConnectorRequestError,
  HttpConnectorMethod,
} from '.';

// The real fetch, for the tests that call a server of their own: the others
// replace it.
const realFetch = global.fetch;

const createMockResponse = (options: {
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): Response => {
  const { status = 200, statusText = 'OK', headers = {}, body } = options;

  let bodyText: string;
  if (body === undefined) {
    bodyText = '';
  } else if (typeof body === 'string') {
    bodyText = body;
  } else {
    bodyText = JSON.stringify(body);
  }

  return {
    status,
    statusText,
    headers: new Headers(headers),
    text: jest.fn<() => Promise<string>>().mockResolvedValue(bodyText),
  } as unknown as Response;
};

type Emitted = { name: string; data: unknown };

class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data });
  }
}

const createConnector = (
  configOverrides: Partial<HttpConnectorConfig> = {},
): { connector: HttpConnector; events: Events } => {
  const config: HttpConnectorConfig = {
    baseUrl: 'http://localhost:3000',
    ...configOverrides,
  };
  const events = new Events();
  const connector = new HttpConnector('test-connector', 'Test HTTP Connector', config, events);
  return { connector, events };
};

describe('HttpConnector', () => {
  const mockFetch = jest.fn<typeof fetch>();

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = mockFetch;
  });

  describe('constructor', () => {
    it('should store default configuration', () => {
      const { connector } = createConnector();
      const config = connector.getConfig();

      expect(config.baseUrl).toBe('http://localhost:3000');
      expect(config.timeout).toBeUndefined();
      expect(config.headers).toBeUndefined();
      expect(config.retryCount).toBeUndefined();
      expect(config.retryDelay).toBeUndefined();
    });

    it('should store custom configuration', () => {
      const headers = {
        Authorization: 'Bearer token123',
        'X-Api-Key': 'api-key',
      };
      const { connector } = createConnector({
        timeout: 10_000,
        headers,
      });
      const config = connector.getConfig();

      expect(config.timeout).toBe(10_000);
      expect(config.headers).toEqual(headers);
    });

    it('should throw when retryCount is negative', () => {
      expect(() => {
        createConnector({ retryCount: -1 });
      }).toThrow(HttpConnectorConfigError);
    });

    it('should throw when retryDelay is negative', () => {
      expect(() => {
        createConnector({ retryDelay: -100 });
      }).toThrow(HttpConnectorConfigError);
    });

    it('should throw when retryCount is fractional', () => {
      expect(() => {
        createConnector({ retryCount: 2.9 });
      }).toThrow(HttpConnectorConfigError);
    });

    it('should accept a retryDelay in milliseconds', () => {
      expect(createConnector({ retryDelay: 500 }).connector.getConfig().retryDelay).toBe(500);
    });

    it('should throw when retryDelay is fractional', () => {
      expect(() => {
        createConnector({ retryDelay: 0.5 });
      }).toThrow('HttpConnector retryDelay must be a non-negative integer of milliseconds');
    });

    it('should throw when retryDelay is not a finite number', () => {
      expect(() => {
        createConnector({ retryDelay: Number.NaN });
      }).toThrow('HttpConnector retryDelay must be a non-negative integer of milliseconds');
    });
  });

  describe('getConfig', () => {
    it('should return the connector configuration', () => {
      const config: HttpConnectorConfig = {
        baseUrl: 'http://localhost:3000',
        timeout: 3000,
        headers: { 'X-Custom': 'value' },
        retryCount: 0,
        retryDelay: 0,
      };
      const { connector } = createConnector(config);

      expect(connector.getConfig()).toEqual(config);
    });
  });

  describe('getId', () => {
    it('should return the connector id', () => {
      const { connector } = createConnector();
      expect(connector.getId()).toBe('test-connector');
    });
  });

  describe('getDescription', () => {
    it('should return the connector description', () => {
      const { connector } = createConnector();
      expect(connector.getDescription()).toBe('Test HTTP Connector');
    });
  });

  describe('getType', () => {
    it('should return HTTP connector type', () => {
      const { connector } = createConnector();
      expect(connector.getType()).toBe(TYPE);
    });
  });

  describe('do', () => {
    it('should make a GET request with correct URL and query parameters', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          headers: { 'content-type': 'application/json' },
          body: { message: 'success' },
        }),
      );

      await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/users',
        query: { page: '1', limit: '10' },
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [url, init] = call;
      expect((url as URL).href).toBe('http://localhost:3000/users?page=1&limit=10');
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
    });

    it('should make a POST request with JSON body', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          status: 201,
          statusText: 'Created',
          headers: { 'content-type': 'application/json' },
          body: { id: 1 },
        }),
      );

      await connector.do({
        method: HttpConnectorMethod.POST,
        path: '/users',
        body: { name: 'John', email: 'john@example.com' },
        headers: { 'content-type': 'application/json' },
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify({ name: 'John', email: 'john@example.com' }));
    });

    it('should serialize body as string when body is present and no content-type header is set', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.POST,
        path: '/data',
        body: 'hello world',
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      const headers = init?.headers as Headers;
      expect(headers.get('content-type')).toBeNull();
      expect(init?.body).toBe('hello world');
    });

    it('should send a body that is not text as JSON, and say so, when no content-type is set', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.POST,
        path: '/data',
        body: { key: 'value' },
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      const headers = init?.headers as Headers;
      expect(headers.get('content-type')).toBe('application/json');
      expect(init?.body).toBe(JSON.stringify({ key: 'value' }));
    });

    it('should fail a call whose body is not text, for a content-type that is neither JSON nor a form', async () => {
      const { connector, events } = createConnector();

      const request: HttpConnectorRequest = {
        method: HttpConnectorMethod.POST,
        path: '/data',
        body: { key: 'value' },
        headers: { 'content-type': 'application/xml' },
      };
      const failure = connector.do(request);

      await expect(failure).rejects.toThrow(HttpConnectorRequestError);
      await expect(failure).rejects.toHaveProperty(
        'reason.message',
        "The body of a request whose content-type is 'application/xml' must be text",
      );
      expect(mockFetch).not.toHaveBeenCalled();
      expect(events.emitted).toMatchObject([
        {
          name: 'call.failed',
          data: { error: "The body of a request whose content-type is 'application/xml' must be text" },
        },
      ]);
    });

    it('should serialize body as JSON when content-type is application/json', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.POST,
        path: '/data',
        body: { key: 'value' },
        headers: { 'content-type': 'application/json' },
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      expect(init?.body).toBe(JSON.stringify({ key: 'value' }));
    });

    it('should serialize body as form-urlencoded when content-type is application/x-www-form-urlencoded', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.POST,
        path: '/data',
        body: { username: 'john', password: 'secret' },
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      expect(init?.body).toBe('username=john&password=secret');
    });

    it('should serialize body as string for unrecognized content-type', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.POST,
        path: '/data',
        body: '<root><item>1</item></root>',
        headers: { 'content-type': 'application/xml' },
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      expect(init?.body).toBe('<root><item>1</item></root>');
    });

    it('should use content-type from config headers for body serialization', async () => {
      const { connector } = createConnector({
        headers: { 'content-type': 'application/json' },
      });
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.POST,
        path: '/data',
        body: { key: 'value' },
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      expect(init?.body).toBe(JSON.stringify({ key: 'value' }));
    });

    it('should include custom headers in request', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/protected',
        headers: { Authorization: 'Bearer token' },
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      const headers = init?.headers as Headers;
      expect(headers.get('authorization')).toBe('Bearer token');
    });

    it('should merge config headers with request headers', async () => {
      const { connector } = createConnector({
        headers: { 'X-Api-Key': 'default-key', 'X-Tenant': 'acme' },
      });
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/data',
        headers: { 'X-Api-Key': 'override-key' },
      });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      const headers = init?.headers as Headers;
      expect(headers.get('x-api-key')).toBe('override-key');
      expect(headers.get('x-tenant')).toBe('acme');
    });

    it('should return response with status, statusText, headers, and data', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          headers: {
            'content-type': 'application/json',
            'x-request-id': 'abc123',
          },
          body: { users: [{ id: 1, name: 'John' }] },
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/users',
      });

      expect(response.status).toBe(200);
      expect(response.statusText).toBe('OK');
      expect(response.headers['content-type']).toBe('application/json');
      expect(response.headers['x-request-id']).toBe('abc123');
      expect(response.data).toEqual({ users: [{ id: 1, name: 'John' }] });
    });

    it('should handle 4xx error responses without throwing', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          status: 404,
          statusText: 'Not Found',
          headers: { 'content-type': 'application/json' },
          body: { error: 'Resource not found' },
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/nonexistent',
      });

      expect(response.status).toBe(404);
      expect(response.statusText).toBe('Not Found');
      expect(response.data).toEqual({ error: 'Resource not found' });
    });

    it('should handle 5xx error responses without throwing', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          status: 500,
          statusText: 'Internal Server Error',
          headers: { 'content-type': 'application/json' },
          body: { error: 'Server error' },
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/error',
      });

      expect(response.status).toBe(500);
      expect(response.statusText).toBe('Internal Server Error');
    });

    it('should not retry when retryCount is undefined', async () => {
      const { connector } = createConnector();
      const networkError = new Error('Network Error');
      mockFetch.mockRejectedValue(networkError);

      await expect(
        connector.do({
          method: HttpConnectorMethod.GET,
          path: '/users',
        }),
      ).rejects.toThrow(HttpConnectorRequestError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should not retry when retryCount is zero', async () => {
      const { connector } = createConnector({ retryCount: 0 });
      const networkError = new Error('Network Error');
      mockFetch.mockRejectedValue(networkError);

      await expect(
        connector.do({
          method: HttpConnectorMethod.GET,
          path: '/users',
        }),
      ).rejects.toThrow(HttpConnectorRequestError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should retry once when retryCount is one and second attempt succeeds', async () => {
      const { connector } = createConnector({ retryCount: 1 });
      mockFetch.mockRejectedValueOnce(new Error('Transient network failure')).mockResolvedValueOnce(
        createMockResponse({
          headers: { 'content-type': 'application/json' },
          body: { message: 'success' },
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/retry-success',
      });

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(response.status).toBe(200);
      expect(response.data).toEqual({ message: 'success' });
    });

    it('should stop after retryCount plus one total attempts', async () => {
      const { connector } = createConnector({ retryCount: 2 });
      const firstError = new Error('First failure');
      const secondError = new Error('Second failure');
      const thirdError = new Error('Third failure');
      mockFetch.mockRejectedValueOnce(firstError).mockRejectedValueOnce(secondError).mockRejectedValueOnce(thirdError);

      try {
        await connector.do({
          method: HttpConnectorMethod.GET,
          path: '/retry-fail',
        });
        fail('Expected HttpConnectorError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(HttpConnectorError);
        expect(error).toBeInstanceOf(HttpConnectorRequestError);
        if (error instanceof HttpConnectorRequestError) {
          expect(error.reason).toBe(thirdError);
          expect(error.attempts).toBe(3);
        }
      }

      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should not retry non-idempotent methods even when retryCount is greater than zero', async () => {
      const { connector } = createConnector({ retryCount: 2 });
      mockFetch.mockRejectedValue(new Error('Network Error'));

      await expect(
        connector.do({
          method: HttpConnectorMethod.POST,
          path: '/create',
          body: { name: 'item' },
        }),
      ).rejects.toThrow(HttpConnectorRequestError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should retry a call that a connector built on it says is safe to repeat, whatever its method', async () => {
      const { connector } = createConnector({ retryCount: 2 });
      mockFetch
        .mockRejectedValueOnce(new Error('Network Error'))
        .mockResolvedValueOnce(
          createMockResponse({ headers: { 'content-type': 'application/json' }, body: { data: {} } }),
        );

      const response = await connector.do(
        { method: HttpConnectorMethod.POST, path: '/graphql', body: { query: '{ a }' } },
        { idempotent: true },
      );

      expect(response.data).toEqual({ data: {} });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('should not retry a call that a connector built on it says is not safe to repeat, whatever its method', async () => {
      const { connector } = createConnector({ retryCount: 2 });
      mockFetch.mockRejectedValue(new Error('Network Error'));

      await expect(
        connector.do({ method: HttpConnectorMethod.PUT, path: '/item' }, { idempotent: false }),
      ).rejects.toThrow(HttpConnectorRequestError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should wait retryDelay milliseconds between retries', async () => {
      jest.useFakeTimers();

      try {
        const { connector } = createConnector({
          retryCount: 1,
          retryDelay: 100,
        });
        mockFetch.mockRejectedValueOnce(new Error('Transient network failure')).mockResolvedValueOnce(
          createMockResponse({
            headers: { 'content-type': 'application/json' },
            body: { message: 'success' },
          }),
        );

        const requestPromise = connector.do({
          method: HttpConnectorMethod.GET,
          path: '/retry-with-delay',
        });

        expect(mockFetch).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(99);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(1);
        await requestPromise;
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should not retry on 5xx responses because they are returned, not thrown', async () => {
      const { connector } = createConnector({ retryCount: 3 });
      mockFetch.mockResolvedValue(
        createMockResponse({
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'content-type': 'application/json' },
          body: { error: 'temporary outage' },
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/service',
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(503);
      expect(response.statusText).toBe('Service Unavailable');
    });

    it('should support all HTTP methods', async () => {
      const { connector } = createConnector();
      const methods = [
        HttpConnectorMethod.GET,
        HttpConnectorMethod.HEAD,
        HttpConnectorMethod.TRACE,
        HttpConnectorMethod.DELETE,
        HttpConnectorMethod.OPTIONS,
        HttpConnectorMethod.PATCH,
        HttpConnectorMethod.PUT,
        HttpConnectorMethod.POST,
      ] as const;

      for (const method of methods) {
        mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

        await connector.do({ method, path: '/test' });

        const call = mockFetch.mock.lastCall;
        if (call === undefined) {
          throw new Error('Expected fetch to have been called');
        }
        const [, init] = call;
        expect(init?.method).toBe(method);
      }
    });

    it('should throw HttpConnectorError on network errors', async () => {
      const { connector } = createConnector();
      const networkError = new Error('Network Error');
      mockFetch.mockRejectedValue(networkError);

      const request: HttpConnectorRequest = {
        method: HttpConnectorMethod.GET,
        path: '/unreachable',
      };

      await expect(connector.do(request)).rejects.toThrow(HttpConnectorError);
      await expect(connector.do(request)).rejects.toThrow(HttpConnectorRequestError);
    });

    it('should throw HttpConnectorError on timeout errors', async () => {
      const { connector } = createConnector();
      const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      mockFetch.mockRejectedValue(timeoutError);

      const request: HttpConnectorRequest = {
        method: HttpConnectorMethod.GET,
        path: '/slow',
      };

      await expect(connector.do(request)).rejects.toThrow(HttpConnectorError);
      await expect(connector.do(request)).rejects.toThrow(HttpConnectorRequestError);
    });

    it('should include connector id and request in HttpConnectorError', async () => {
      const { connector } = createConnector();
      const networkError = new Error('ECONNREFUSED');
      mockFetch.mockRejectedValue(networkError);

      const request: HttpConnectorRequest = {
        method: HttpConnectorMethod.POST,
        path: '/api/users',
        query: { filter: 'active' },
        body: { name: 'John' },
      };

      try {
        await connector.do(request);
        fail('Expected HttpConnectorError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(HttpConnectorError);
        expect(error).toBeInstanceOf(HttpConnectorRequestError);
        if (error instanceof HttpConnectorRequestError) {
          expect(error.id).toBe('test-connector');
          expect(error.request).toEqual(request);
          expect(error.reason).toBe(networkError);
          expect(error.attempts).toBe(1);
        }
      }
    });

    it('should pass an AbortSignal that times the call out after the timeout, in milliseconds', async () => {
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      const { connector } = createConnector({ timeout: 10_000 });
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      try {
        await connector.do({ method: HttpConnectorMethod.GET, path: '/test' });
        expect(timeout).toHaveBeenCalledWith(10_000);
      } finally {
        timeout.mockRestore();
      }

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [, init] = call;
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('should time a call out after 30000 milliseconds when no timeout is configured, or 0', async () => {
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      try {
        await createConnector().connector.do({ method: HttpConnectorMethod.GET, path: '/test' });
        await createConnector({ timeout: 0 }).connector.do({ method: HttpConnectorMethod.GET, path: '/test' });
        expect(timeout.mock.calls).toEqual([[30_000], [30_000]]);
      } finally {
        timeout.mockRestore();
      }
    });

    it('should handle empty response body', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          status: 204,
          statusText: 'No Content',
          body: '',
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.DELETE,
        path: '/users/1',
      });

      expect(response.status).toBe(204);
      expect(response.data).toBe('');
    });

    it('should handle null response data', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          headers: { 'content-type': 'application/json' },
          body: null,
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/null-response',
      });

      expect(response.data).toBeNull();
    });

    it('should handle array response data', async () => {
      const { connector } = createConnector();
      const arrayData = [{ id: 1 }, { id: 2 }, { id: 3 }];
      mockFetch.mockResolvedValue(
        createMockResponse({
          headers: { 'content-type': 'application/json' },
          body: arrayData,
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/list',
      });

      expect(response.data).toEqual(arrayData);
    });

    it('should handle plain text response data', async () => {
      const { connector } = createConnector();
      mockFetch.mockResolvedValue(
        createMockResponse({
          headers: { 'content-type': 'text/plain' },
          body: 'Hello, world!',
        }),
      );

      const response = await connector.do({
        method: HttpConnectorMethod.GET,
        path: '/text',
      });

      expect(response.data).toBe('Hello, world!');
    });

    it('should construct URL with baseUrl path segments', async () => {
      const { connector } = createConnector({
        baseUrl: 'http://localhost:3000/v1/',
      });
      mockFetch.mockResolvedValue(createMockResponse({ body: {} }));

      await connector.do({ method: HttpConnectorMethod.GET, path: '/users' });

      const call = mockFetch.mock.calls[0];
      if (call === undefined) {
        throw new Error('Expected fetch to have been called');
      }
      const [url] = call;
      expect((url as URL).href).toBe('http://localhost:3000/v1/users');
    });
  });

  describe('events', () => {
    it('reports a call that was answered, without the query string', async () => {
      const { connector, events } = createConnector();
      mockFetch.mockResolvedValue(createMockResponse({ status: 503, body: {} }));

      await connector.do({ method: HttpConnectorMethod.GET, path: 'users', query: { token: 'secret' } });

      expect(events.emitted).toEqual([
        {
          name: 'call.completed',
          data: {
            method: 'GET',
            url: 'http://localhost:3000/users',
            statusCode: 503,
            duration: expect.any(Number) as number,
          },
        },
      ]);
    });

    it('does not try again a request that cannot be built, such as a body that does not fit its content type', async () => {
      const { connector, events } = createConnector({ retryCount: 2 });

      const failure = connector.do({
        method: HttpConnectorMethod.PUT,
        path: '/users/1',
        body: { name: 'John' },
        headers: { 'content-type': 'text/plain' },
      });

      await expect(failure).rejects.toThrow(HttpConnectorRequestError);
      await expect(failure).rejects.toHaveProperty('attempts', 0);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(events.emitted.map(({ name }) => name)).toEqual(['call.failed']);
    });

    it('reports each retry, then a call that failed for good', async () => {
      const { connector, events } = createConnector({ retryCount: 1 });
      mockFetch.mockRejectedValue(new Error('Connection refused'));

      await expect(connector.do({ method: HttpConnectorMethod.GET, path: '/users' })).rejects.toThrow(
        HttpConnectorRequestError,
      );

      expect(events.emitted).toEqual([
        {
          name: 'call.retried',
          data: { method: 'GET', url: 'http://localhost:3000/users', attempt: 1, error: 'Connection refused' },
        },
        {
          name: 'call.failed',
          data: {
            method: 'GET',
            url: 'http://localhost:3000/users',
            error: 'Connection refused',
            duration: expect.any(Number) as number,
          },
        },
      ]);
    });
  });
});

// What a connector built on this one, such as the OpenAPI connector, adds to
// a call, against a server of the test's own (NFR-017).
describe('HttpConnector, for a connector built on it', () => {
  const received: { method: string | undefined; url: string | undefined }[] = [];
  const server = createServer((request, response) => {
    received.push({ method: request.method, url: request.url });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ok: true }));
  });
  let baseUrl = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    global.fetch = realFetch;
    received.length = 0;
  });

  const connect = (url = baseUrl): { connector: HttpConnector; events: Events } => {
    const events = new Events();
    return { connector: new HttpConnector('stock', 'Stock', { baseUrl: url }, events), events };
  };

  it("adds the call's keys and values to the URL after the request's query, a key as often as it is given", async () => {
    const { connector } = connect();

    const response = await connector.do(
      { method: HttpConnectorMethod.GET, path: '/stock', query: { warehouse: 'north' } },
      {
        query: [
          ['tag', 'a b'],
          ['tag', 'c&d'],
          ['filter[role]', 'x'],
        ],
      },
    );

    expect(response.data).toEqual({ ok: true });
    expect(received).toEqual([{ method: 'GET', url: '/stock?warehouse=north&tag=a+b&tag=c%26d&filter%5Brole%5D=x' }]);
  });

  it("reports the call's path and fields in its events, in place of the path it sent", async () => {
    const { connector, events } = connect();

    await connector.do(
      { method: HttpConnectorMethod.GET, path: '/stock/ada%40example.com' },
      { eventPath: '/stock/{customer}', eventFields: { operationId: 'getStock' } },
    );

    expect(received).toEqual([{ method: 'GET', url: '/stock/ada%40example.com' }]);
    expect(events.emitted).toEqual([
      {
        name: 'call.completed',
        data: {
          operationId: 'getStock',
          method: 'GET',
          url: `${baseUrl}/stock/{customer}`,
          statusCode: 200,
          duration: expect.any(Number) as number,
        },
      },
    ]);
  });

  it('reports them for a call that fails, too', async () => {
    // A port that nothing listens on: one of a server that has closed.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise((resolve) => closed.close(resolve));
    const { connector, events } = connect(url);

    await expect(
      connector.do(
        { method: HttpConnectorMethod.POST, path: '/stock/7' },
        { eventPath: '/stock/{item}', eventFields: { operationId: 'reserve' } },
      ),
    ).rejects.toThrow(HttpConnectorRequestError);

    expect(events.emitted).toEqual([
      {
        name: 'call.failed',
        data: {
          operationId: 'reserve',
          method: 'POST',
          url: `${url}/stock/{item}`,
          error: expect.any(String) as string,
          duration: expect.any(Number) as number,
        },
      },
    ]);
  });

  it("doesn't report a query string that a request writes in its path", async () => {
    const { connector, events } = connect();

    await connector.do({ method: HttpConnectorMethod.GET, path: '/stock?token=secret#top' });

    expect(received).toEqual([{ method: 'GET', url: '/stock?token=secret' }]);
    expect(events.emitted.map(({ data }) => (data as { url: string }).url)).toEqual([`${baseUrl}/stock`]);
  });
});

// A request that fetch refuses fails at once, against a server of the test's
// own (NFR-017).
describe('HttpConnector, for a GET or a HEAD with a body', () => {
  const received: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    received.push(request.method);
    response.end();
  });
  let baseUrl = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    global.fetch = realFetch;
    received.length = 0;
  });

  it.each([
    [HttpConnectorMethod.GET, { a: 1 }],
    [HttpConnectorMethod.HEAD, null],
  ])("doesn't try a %s with a body again, and sends nothing", async (method, body) => {
    const events = new Events();
    const connector = new HttpConnector('stock', 'Stock', { baseUrl, retryCount: 2 }, events);

    const failure = connector.do({ method, path: '/stock', body });

    await expect(failure).rejects.toThrow(HttpConnectorRequestError);
    await expect(failure).rejects.toHaveProperty('attempts', 0);
    await expect(failure).rejects.toHaveProperty('reason.message', `A ${method} request can't have a body`);
    expect(received).toEqual([]);
    expect(events.emitted.map(({ name }) => name)).toEqual(['call.failed']);
  });
});

describe('telemetry (OBS-003, OBS-004)', () => {
  // The traceparent of each request the server received.
  const sent: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    sent.push(request.headers.traceparent as string | undefined);
    const status = Number(/\/status\/(\d+)/.exec(request.url ?? '')?.[1] ?? '200');
    response.statusCode = status;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ status }));
  });
  let baseUrl = '';
  let port = 0;

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    global.fetch = realFetch;
    sent.length = 0;
  });

  // Where the script defines the connector: line 79, as an editor counts.
  const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 78, column: 2 };

  const traced = (telemetry: RecordingTelemetry, config: Partial<HttpConnectorConfig> = {}) =>
    new HttpConnector(
      'stock',
      'Stock',
      { baseUrl, ...config },
      new Events(),
      telemetry.handle('HttpConnector', 'stock'),
      { source },
    );

  it('makes each call in a client span named for the connector as the script reaches it, beneath the span of the code that calls, and sends its trace on', async () => {
    const telemetry = new RecordingTelemetry();
    const connector = traced(telemetry);
    await telemetry
      .handle('ConnectorStep', 'stock')
      .span('ConnectorStep(ask)', {}, () => connector.do({ method: HttpConnectorMethod.GET, path: '/stock?secret=1' }));

    const [step, call] = telemetry.spans;
    expect(call).toEqual(
      expect.objectContaining({
        name: 'HttpConnector(@stock)',
        kind: 'client',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'HttpConnector',
          'tessere.component.id': 'stock',
          'tessere.block.type': 'HttpConnector',
          'tessere.block.id': 'stock',
          'code.file.path': 'shop.tess',
          'code.line.number': 79,
          'http.request.method': 'GET',
          'server.address': '127.0.0.1',
          'server.port': port,
          'url.full': `${baseUrl}/stock`,
          'http.response.status_code': 200,
        },
        failure: undefined,
      }),
    );
    expect(sent).toEqual([`00-${call?.traceId ?? ''}-${call?.spanId ?? ''}-01`]);
  });

  it("gives a call the path's template, when a connector built on this one gives it, with its attributes", async () => {
    const telemetry = new RecordingTelemetry();
    await traced(telemetry).do(
      { method: HttpConnectorMethod.GET, path: '/stock/7' },
      { eventPath: '/stock/{item}', spanAttributes: { 'tessere.operation.id': 'getStock' } },
    );
    expect(telemetry.spans[0]).toEqual(
      expect.objectContaining({
        name: 'HttpConnector(@stock)',
        attributes: expect.objectContaining({
          'url.template': '/stock/{item}',
          'url.full': `${baseUrl}/stock/{item}`,
          'tessere.operation.id': 'getStock',
        }) as unknown,
      }),
    );
  });

  it('names each span for the connector built on this one, with its id and source, when it gives its type', async () => {
    const telemetry = new RecordingTelemetry();
    const connector = new HttpConnector(
      'stock',
      undefined,
      { baseUrl },
      new Events(),
      telemetry.handle('OpenApiConnector', 'stock'),
      { source, spanType: 'OpenApiConnector' },
    );
    await connector.do({ method: HttpConnectorMethod.GET, path: '/stock' });
    await connector.do({ method: HttpConnectorMethod.GET, path: '/stock' });
    expect(telemetry.spans.map(({ name }) => name)).toEqual(['OpenApiConnector(@stock)', 'OpenApiConnector(@stock)']);
    expect(telemetry.spans[0]?.attributes).toEqual(
      expect.objectContaining({
        'tessere.block.type': 'OpenApiConnector',
        'tessere.block.id': 'stock',
        'code.file.path': 'shop.tess',
        'code.line.number': 79,
      }),
    );
  });

  it("names a call's spans for the block a connector built on this one gives for it, such as its query", async () => {
    const telemetry = new RecordingTelemetry();
    const query = blockSpan('Query', 'orders', {
      reference: true,
      source: { file: 'shop.tess', importChain: [], line: 90, column: 4 },
    });
    await traced(telemetry).do({ method: HttpConnectorMethod.POST, path: '/graphql' }, { span: query });
    expect(telemetry.spans[0]).toEqual(
      expect.objectContaining({
        name: 'Query(@orders)',
        kind: 'client',
        attributes: expect.objectContaining({
          'tessere.block.type': 'Query',
          'tessere.block.id': 'orders',
          'code.line.number': 91,
          'http.request.method': 'POST',
        }) as unknown,
      }),
    );
  });

  it('gives a connector made in code no place in a script', async () => {
    const telemetry = new RecordingTelemetry();
    await new HttpConnector(
      'stock',
      undefined,
      { baseUrl },
      new Events(),
      telemetry.handle('HttpConnector', 'stock'),
    ).do({ method: HttpConnectorMethod.GET, path: '/stock' });
    expect(telemetry.spans[0]?.name).toBe('HttpConnector(@stock)');
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).filter((name) => name.startsWith('code.'))).toEqual([]);
  });

  it('fails the span of a call that gets a status of 400 or above', async () => {
    const telemetry = new RecordingTelemetry();
    const connector = traced(telemetry);
    await connector.do({ method: HttpConnectorMethod.GET, path: '/status/404' });
    await connector.do({ method: HttpConnectorMethod.GET, path: '/status/503' });
    expect(telemetry.spans.map(({ failure }) => failure)).toEqual([{ type: '404' }, { type: '503' }]);
  });

  it('makes a span for each attempt, which says how many came before, and records the duration of each', async () => {
    // A port that nothing listens on: one of a server that has closed.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise((resolve) => closed.close(resolve));
    const telemetry = new RecordingTelemetry();
    const connector = new HttpConnector(
      'stock',
      'Stock',
      { baseUrl: url, retryCount: 1 },
      new Events(),
      telemetry.handle('HttpConnector', 'stock'),
    );
    await expect(connector.do({ method: HttpConnectorMethod.GET, path: '/stock' })).rejects.toThrow(
      HttpConnectorRequestError,
    );

    const [first, second] = telemetry.spans;
    expect([first?.name, second?.name]).toEqual(['HttpConnector(@stock)', 'HttpConnector(@stock)']);
    expect(first?.parentSpanId).toBe(second?.parentSpanId);
    expect(first?.attributes['http.request.resend_count']).toBeUndefined();
    expect(second?.attributes['http.request.resend_count']).toBe(1);
    expect(telemetry.spans.map(({ failure }) => failure?.type)).toEqual(['TypeError', 'TypeError']);
    expect(telemetry.values('http.client.request.duration').map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ 'error.type': 'TypeError', 'tessere.component.id': 'stock' }),
      expect.objectContaining({ 'error.type': 'TypeError', 'tessere.component.id': 'stock' }),
    ]);
  });

  it('records the duration of a call with its status', async () => {
    const telemetry = new RecordingTelemetry();
    await traced(telemetry).do({ method: HttpConnectorMethod.POST, path: '/status/201' });
    const [duration] = telemetry.values('http.client.request.duration');
    expect(duration?.attributes).toEqual({
      'http.request.method': 'POST',
      'server.address': '127.0.0.1',
      'server.port': port,
      'http.response.status_code': 201,
      'tessere.component.id': 'stock',
    });
    expect(duration?.options).toEqual({ description: 'Duration of HTTP client requests', duration: true });
  });

  it('records no telemetry while it is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const response = await traced(telemetry).do({ method: HttpConnectorMethod.POST, path: '/status/201' });
    expect(response.status).toBe(201);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });
});

describe('capture of calls (OBS-012, OBS-014)', () => {
  const server = createServer((request, response) => {
    const status = Number(/\/status\/(\d+)/.exec(request.url ?? '')?.[1] ?? '200');
    response.statusCode = status;
    response.setHeader('content-type', 'application/json');
    response.setHeader('x-request-id', 'answer-1');
    response.setHeader('set-cookie', 'session=s3cr3t');
    response.end(request.url?.startsWith('/broken') === true ? '{"stock": ' : JSON.stringify({ status, left: 2 }));
  });
  let baseUrl = '';
  let port = 0;

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    global.fetch = realFetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // The operator names credential headers too, which are never captured.
  const HEADERS = ['x-request-id', 'content-type', 'authorization', 'x-api-key', 'set-cookie'];

  const connector = (telemetry: RecordingTelemetry, config: Partial<HttpConnectorConfig> = {}) =>
    new HttpConnector(
      'stock',
      'Stock',
      { baseUrl, headers: { Authorization: 'Bearer t0k3n', 'X-API-Key': 'k3y' }, ...config },
      new Events(),
      telemetry.handle('HttpConnector', 'stock'),
    );

  const ORDER: HttpConnectorRequest = {
    method: HttpConnectorMethod.POST,
    path: '/status/201?token=abc&item=7',
    query: { Signature: 'f00', page: '2' },
    headers: { 'X-Request-Id': 'call-1' },
    body: { item: 7, count: 2 },
  };

  it('captures what each attempt sent and got back, with the query redacted, and never a credential header', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    await connector(telemetry).do(ORDER);

    const [span] = telemetry.spans;
    expect(span?.attributes).toEqual(
      expect.objectContaining({
        'url.full': `${baseUrl}/status/201?token=REDACTED&item=7&Signature=REDACTED&page=2`,
        'http.request.header.x-request-id': ['call-1'],
        'http.request.header.content-type': ['application/json'],
        'http.request.body.content': '{"item":7,"count":2}',
        'http.response.header.x-request-id': ['answer-1'],
        'http.response.header.content-type': ['application/json'],
        'http.response.body.content': '{"status":201,"left":2}',
      }),
    );
    const names = Object.keys(span?.attributes ?? {});
    expect(names.filter((name) => /authorization|api-key|cookie/.test(name))).toEqual([]);
    expect(JSON.stringify(span?.attributes)).not.toMatch(/t0k3n|k3y|s3cr3t|abc|f00/);
    expect(span?.captured.map(({ kind }) => kind)).toEqual(['calls']);
  });

  it("captures under 'failed' only on an attempt that failed, and builds nothing for one that succeeded", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], headers: HEADERS });
    const calls = connector(telemetry);
    await calls.do({ method: HttpConnectorMethod.GET, path: '/status/200' });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    await calls.do({ method: HttpConnectorMethod.GET, path: '/status/404?item=7' });

    const [succeeded, failed] = telemetry.spans;
    expect(succeeded?.attributes['url.full']).toBe(`${baseUrl}/status/200`);
    expect(succeeded?.attributes).not.toHaveProperty(['http.response.body.content']);
    expect(failed?.attributes).toEqual(
      expect.objectContaining({
        'url.full': `${baseUrl}/status/404?item=7`,
        'http.response.body.content': '{"status":404,"left":2}',
      }),
    );
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await connector(other).do(ORDER);
    expect(other.captureCalls).toBe(0);
    expect(other.spans[0]?.attributes['url.full']).toBe(`${baseUrl}/status/201`);

    const off = new RecordingTelemetry(false, { capture: 'all', when: 'always', headers: HEADERS });
    await connector(off).do(ORDER);
    expect(off.captureCalls).toBe(0);
    expect(off.capturesBuilt).toBe(0);
    expect(off.spans).toEqual([]);
  });

  it('captures the causes of the error an attempt failed with', async () => {
    // A port that nothing listens on: one of a server that has closed.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise((resolve) => closed.close(resolve));
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    await expect(
      connector(telemetry, { baseUrl: url }).do({ method: HttpConnectorMethod.GET, path: '/stock' }),
    ).rejects.toThrow(HttpConnectorRequestError);

    expect(telemetry.spans[0]?.attributes['tessere.error.causes']).toEqual([expect.stringMatching(/ECONNREFUSED/)]);
  });

  it('never records the user and the password of a base URL, captured or not', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    await expect(
      connector(telemetry, { baseUrl: `http://ann:pw@127.0.0.1:${port}` }).do({
        method: HttpConnectorMethod.GET,
        path: '/stock?key=1',
      }),
    ).rejects.toThrow(HttpConnectorRequestError);

    expect(telemetry.spans[0]?.attributes['url.full']).toBe(
      `http://REDACTED:REDACTED@127.0.0.1:${port}/stock?key=REDACTED`,
    );
    expect(JSON.stringify(telemetry.spans[0]?.attributes)).not.toMatch(/ann|pw@/);
  });

  it('captures the text of a body that says it is JSON, but is not', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    await expect(connector(telemetry).do({ method: HttpConnectorMethod.GET, path: '/broken' })).rejects.toThrow(
      HttpConnectorRequestError,
    );

    expect(telemetry.spans[0]?.attributes['http.response.body.content']).toBe('{"stock": ');
  });

  it('reads no body again, nor copies one, to capture it', async () => {
    const clone = jest.spyOn(Response.prototype, 'clone');
    const text = jest.spyOn(Response.prototype, 'text');
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    await connector(telemetry).do(ORDER);

    expect(clone).not.toHaveBeenCalled();
    expect(text).toHaveBeenCalledTimes(1);
    expect(telemetry.spans[0]?.attributes['http.response.body.content']).toBe('{"status":201,"left":2}');
  });
});
