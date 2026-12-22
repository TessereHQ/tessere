import type { HttpConnectorHeaders, HttpConnectorMethod } from '.';

const normalizeHeaderKey = (key: string): string => key.toLowerCase();

const cloneHeaderValue = (value: string | string[] | undefined): string | string[] | undefined => {
  if (Array.isArray(value)) {
    return [...value];
  }

  return value;
};

const cloneHeaders = (headers: HttpConnectorHeaders): HttpConnectorHeaders => {
  const clonedHeaders: HttpConnectorHeaders = {};

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }

    clonedHeaders[key] = cloneHeaderValue(value);
  }

  return clonedHeaders;
};

export const buildHeaders = (headerConfig?: HttpConnectorHeaders): HttpConnectorHeaders => {
  const headers: HttpConnectorHeaders = {};

  if (headerConfig) {
    for (const [key, value] of Object.entries(headerConfig)) {
      if (value === undefined) {
        continue;
      }

      headers[normalizeHeaderKey(key)] = cloneHeaderValue(value);
    }
  }

  return headers;
};

export const mergeHeaders = (
  originalHeaders: HttpConnectorHeaders,
  additionalHeaders?: HttpConnectorHeaders,
): HttpConnectorHeaders => {
  const mergedHeaders: HttpConnectorHeaders = cloneHeaders(originalHeaders);

  if (additionalHeaders) {
    for (const [key, value] of Object.entries(additionalHeaders)) {
      if (value === undefined) {
        continue;
      }

      mergedHeaders[normalizeHeaderKey(key)] = cloneHeaderValue(value);
    }
  }

  return mergedHeaders;
};

export const getHeaderValue = (headers: HttpConnectorHeaders, key: string): string | undefined => {
  const value = headers[normalizeHeaderKey(key)];

  if (Array.isArray(value)) {
    return value[0];
  }

  return value;
};

// Whether a content type is JSON: `application/json`, or a `+json` type such
// as `application/problem+json`.
export const isJsonContentType = (contentType: string): boolean => {
  const type = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  return type === 'application/json' || type.endsWith('+json');
};

// The text of a request's body: JSON for a JSON content type, and for a body
// that is not text when there is no content type; a form for a form content
// type; and otherwise the body itself, which must then be text. It throws for
// a body that is not, rather than send it as `[object Object]`.
export const serializeBody = (body: unknown, contentType: string | undefined): string => {
  if (!contentType) {
    return typeof body === 'string' ? body : JSON.stringify(body);
  }

  if (isJsonContentType(contentType)) {
    return JSON.stringify(body);
  }

  if (contentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
    return new URLSearchParams(body as Record<string, string>).toString();
  }

  if (typeof body !== 'string') {
    throw new Error(`The body of a request whose content-type is '${contentType}' must be text`);
  }
  return body;
};

// The headers of a request, saying that its body is JSON if the body is not
// text and the headers give no content type, since it is then sent as JSON.
export const withBodyContentType = (headers: HttpConnectorHeaders, body: unknown): HttpConnectorHeaders => {
  if (body === undefined || typeof body === 'string' || getHeaderValue(headers, 'content-type') !== undefined) {
    return headers;
  }
  return { ...headers, 'content-type': 'application/json' };
};

export const getFetchBody = (body: unknown, headers: HttpConnectorHeaders): string | undefined => {
  if (body === undefined) {
    return undefined;
  }

  const contentType = getHeaderValue(headers, 'content-type');

  return serializeBody(body, contentType);
};

export const getFetchHeaders = (headers: HttpConnectorHeaders): Headers => {
  const fetchHeaders = new Headers();

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        fetchHeaders.append(key, item);
      }
    } else {
      fetchHeaders.set(key, value);
    }
  }

  return fetchHeaders;
};

// The body of a response, from its text: parsed for a JSON content type, and
// otherwise the text itself. It throws for a JSON body that isn't JSON.
export const parseResponseText = (text: string, contentType: string | null): unknown => {
  if (!text) {
    return text;
  }

  if (contentType !== null && isJsonContentType(contentType)) {
    return JSON.parse(text);
  }

  return text;
};

export const parseResponseBody = async (response: Response): Promise<unknown> =>
  parseResponseText(await response.text(), response.headers.get('content-type'));

// Headers that contain commas as part of their value (e.g., dates) and should not be split
export const NO_SPLIT_HEADERS = new Set([
  'date',
  'expires',
  'last-modified',
  'if-modified-since',
  'if-unmodified-since',
  'retry-after',
]);

export const parseResponseHeaders = (responseHeaders: Headers): HttpConnectorHeaders => {
  const headers: HttpConnectorHeaders = {};

  // Handle set-cookie separately as it cannot be safely combined with commas
  const setCookies = responseHeaders.getSetCookie();
  if (setCookies.length > 0) {
    headers['set-cookie'] = setCookies;
  }

  for (const [key, value] of responseHeaders.entries()) {
    if (key === 'set-cookie') {
      continue;
    }

    if (value.includes(',') && !NO_SPLIT_HEADERS.has(key)) {
      headers[key] = value.split(',').map((v) => v.trim());
    } else {
      headers[key] = value;
    }
  }

  return headers;
};

const IDEMPOTENT_HTTP_METHODS = new Set(['GET', 'HEAD', 'TRACE', 'DELETE', 'OPTIONS', 'PUT']);

export const shouldRetry = (method: HttpConnectorMethod): boolean => {
  return IDEMPOTENT_HTTP_METHODS.has(method);
};

/** Resolves after `delay` milliseconds. */
export const sleep = async (delay: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, delay);
  });
};
