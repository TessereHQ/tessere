import { extname } from 'node:path';

// data:[<mediatype>][;base64],<data> (RFC 2397). The media type may carry
// parameters, such as `;charset=utf-8`.
const DATA_URL = /^data:([^,]*),([\s\S]*)$/i;

// What base64 data may hold, in its standard alphabet or the URL-safe one,
// with optional padding.
const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/;

/** True if a file placeholder's path is a `data:` URL (DSL-124). */
export function isDataUrl(path: string): boolean {
  return /^data:/i.test(path);
}

/**
 * The text a `data:` URL holds (DSL-124), read as UTF-8. The data is base64
 * if the URL says `;base64`, and percent-encoded otherwise. The media type is
 * not checked: the placeholder says how to read the text.
 *
 * @throws Error saying what is wrong with the URL.
 */
export function decodeDataUrl(url: string): string {
  const match = DATA_URL.exec(url);
  if (match === null) {
    throw new Error('A data URL must have a comma before its data, as in data:;base64,aGVsbG8=');
  }
  const [, header = '', data = ''] = match;
  if (/;base64$/i.test(header)) {
    const compact = data.replace(/\s+/g, '');
    if (!BASE64.test(compact) || compact.replace(/=+$/, '').length % 4 === 1) {
      throw new Error('The data of a base64 data URL is not valid base64');
    }
    return Buffer.from(compact, 'base64').toString('utf8');
  }
  try {
    return decodeURIComponent(data);
  } catch {
    throw new Error('The data of a data URL is not validly percent-encoded');
  }
}

/** A base64 `data:` URL that holds `text`, as UTF-8. */
export function encodeDataUrl(text: string, mediaType: string): string {
  return `data:${mediaType};base64,${Buffer.from(text, 'utf8').toString('base64')}`;
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.json': 'application/json',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'application/xml',
  '.csv': 'text/csv',
};

/**
 * The media type of a file, from its extension, for the data URL that embeds
 * it. It is informational only (DSL-124).
 */
export function mediaTypeOf(path: string): string {
  return MEDIA_TYPES[extname(path).toLowerCase()] ?? 'text/plain';
}
