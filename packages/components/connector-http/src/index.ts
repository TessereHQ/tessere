import type { Config, IEventDispatcher, IConnector } from '@tessere/core';
import { LogLevel, DomainError } from '@tessere/core';
import { AbstractConnector } from '@tessere/core';
import {
  buildHeaders,
  mergeHeaders,
  parseResponseBody,
  parseResponseHeaders,
  getFetchHeaders,
  getFetchBody,
  shouldRetry,
  sleep,
} from './util';

export const TYPE = 'HTTP';

const DEFAULT_TIMEOUT_MS = 5000;

export type HttpConnectorHeaders = Record<
  string,
  string | string[] | undefined
>;

export enum HttpConnectorMethod {
  GET = 'GET',
  HEAD = 'HEAD',
  TRACE = 'TRACE',
  DELETE = 'DELETE',
  OPTIONS = 'OPTIONS',
  PATCH = 'PATCH',
  PUT = 'PUT',
  POST = 'POST',
}

export interface HttpConnectorRequest {
  headers?: HttpConnectorHeaders;
  method: HttpConnectorMethod;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}

export interface HttpConnectorResponse {
  status: number;
  statusText: string;
  headers: HttpConnectorHeaders;
  data: unknown;
}

export type HttpConnectorConfig = Config & {
  baseUrl: string;
  timeout?: number;
  headers?: HttpConnectorHeaders;
  keepAlive?: boolean;
  retryCount?: number;
  retryDelay?: number;
};

export class HttpConnectorError extends DomainError {
  public readonly id: string;

  constructor(message: string, id: string) {
    super(message);

    this.id = id;
  }
}

export class HttpConnectorConfigError extends HttpConnectorError {
  public readonly field: keyof Pick<
    HttpConnectorConfig,
    'retryCount' | 'retryDelay'
  >;
  public readonly value: unknown;

  constructor(
    message: string,
    id: string,
    field: keyof Pick<HttpConnectorConfig, 'retryCount' | 'retryDelay'>,
    value: unknown,
  ) {
    super(message, id);

    this.field = field;
    this.value = value;
  }
}

export class HttpConnectorRequestError extends HttpConnectorError {
  public readonly request: HttpConnectorRequest;
  public readonly reason?: unknown;
  public readonly attempts: number;

  constructor(
    message: string,
    id: string,
    request: HttpConnectorRequest,
    reason?: unknown,
    attempts = 0,
  ) {
    super(message, id);
    this.request = request;
    this.reason = reason;
    this.attempts = attempts;
  }
}

export class HttpConnector extends AbstractConnector implements IConnector {
  protected readonly config: HttpConnectorConfig;
  protected readonly headers: HttpConnectorHeaders;
  protected readonly baseUrl: string;
  protected readonly retryCount: number;
  protected readonly retryDelay: number;

  constructor(
    eventDispatcher: IEventDispatcher,
    id: string,
    description: string,
    config: HttpConnectorConfig,
  ) {
    super(eventDispatcher, TYPE, id, description);

    const retryCount = config.retryCount;
    const retryDelay = config.retryDelay;

    if (
      retryCount !== undefined &&
      (!Number.isInteger(retryCount) || retryCount < 0)
    ) {
      throw new HttpConnectorConfigError(
        'HttpConnector retryCount must be a non-negative integer',
        this.getId(),
        'retryCount',
        retryCount,
      );
    }

    if (
      retryDelay !== undefined &&
      (!Number.isInteger(retryDelay) || retryDelay < 0)
    ) {
      throw new HttpConnectorConfigError(
        'HttpConnector retryDelay must be a non-negative integer',
        this.getId(),
        'retryDelay',
        retryDelay,
      );
    }

    this.retryCount = retryCount ?? 0;
    this.sysEmit('connector.http.retryCount.set', LogLevel.DEBUG, {
      id: this.getId(),
      retryCount: this.retryCount,
    });

    this.retryDelay = retryDelay ?? 0;
    this.sysEmit('connector.http.retryDelay.set', LogLevel.DEBUG, {
      id: this.getId(),
      retryDelay: this.retryDelay,
    });

    this.config = config;
    this.headers = buildHeaders(config.headers);
    this.sysEmit('connector.http.headers.set', LogLevel.DEBUG, {
      id: this.getId(),
      headers: this.headers,
    });

    // Remove trailing slash from baseUrl if present to ensure consistent URL construction
    this.baseUrl = config.baseUrl = this.config.baseUrl.endsWith('/')
      ? config.baseUrl.slice(0, -1)
      : config.baseUrl;
    this.sysEmit('connector.http.baseUrl.set', LogLevel.DEBUG, {
      id: this.getId(),
      baseUrl: this.baseUrl,
    });

    this.sysEmit('connector.http.created', LogLevel.INFO, {
      id: this.getId(),
    });
  }

  getConfig(): HttpConnectorConfig {
    return this.config;
  }

  async do(request: HttpConnectorRequest): Promise<HttpConnectorResponse> {
    // Ensure path starts with a slash for consistent URL construction
    const path = request.path.startsWith('/')
      ? request.path
      : `/${request.path}`;
    // Construct the full URL
    const url = new URL(`${this.baseUrl}${path}`);

    // Append query parameters to the URL if provided
    if (request.query) {
      for (const [key, value] of Object.entries(request.query)) {
        url.searchParams.append(key, value);
      }
    }

    const maxAttempts = this.retryCount + 1;
    const canRetry = shouldRetry(request.method);
    // A timeout of 0 would abort every request at once, so it means the default.
    const timeout =
      this.config.timeout === 0
        ? DEFAULT_TIMEOUT_MS
        : (this.config.timeout ?? DEFAULT_TIMEOUT_MS);

    let lastError: unknown;
    let attempts = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt;
      try {
        const headers = mergeHeaders(this.headers, request.headers);
        const fetchHeaders = getFetchHeaders(headers);
        const body = getFetchBody(request.body, headers);

        const fetchResponse = await fetch(url, {
          method: request.method,
          headers: fetchHeaders,
          ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(timeout),
        });

        const data = await parseResponseBody(fetchResponse);

        const response: HttpConnectorResponse = {
          status: fetchResponse.status,
          statusText: fetchResponse.statusText,
          headers: parseResponseHeaders(fetchResponse.headers),
          data,
        };

        return response;
      } catch (error: unknown) {
        lastError = error;
        const hasAttemptsRemaining = attempt < maxAttempts;

        if (!canRetry || !hasAttemptsRemaining) {
          break;
        }

        if (this.retryDelay > 0) {
          await sleep(this.retryDelay);
        }
      }
    }

    throw new HttpConnectorRequestError(
      'Failed to execute HTTP request',
      this.getId(),
      request,
      lastError,
      attempts,
    );
  }
}
