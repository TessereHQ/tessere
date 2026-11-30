/** How a key or a value is read and written: as JSON, as UTF-8 text, or as bytes in Base64. */
export type KafkaFormat = 'json' | 'text' | 'base64';

/** The formats, in the order the documentation gives them. */
export const KAFKA_FORMATS: readonly KafkaFormat[] = ['json', 'text', 'base64'];

/**
 * A message's headers as a script reads them: each name with its text, or
 * the texts of a name that comes more than once, in order.
 */
export type KafkaHeaders = Readonly<Record<string, string | readonly string[]>>;

/**
 * A key, a value or a header that can't be read or written in its format.
 * Its message says why, never with the data itself.
 */
export class FormatError extends Error {}

const strict = new TextDecoder('utf-8', { fatal: true });
const lenient = new TextDecoder('utf-8');
const encoder = new TextEncoder();
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function text(bytes: Uint8Array): string {
  try {
    return strict.decode(bytes);
  } catch {
    throw new FormatError('it is not UTF-8 text');
  }
}

// What a value is, for a message that must not show the value itself.
function kindOf(value: unknown): string {
  if (Array.isArray(value)) {
    return 'a list';
  }
  return value === null ? 'null' : typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

/**
 * Reads the bytes of a key or a value in a format.
 *
 * @returns `null` for none, and for an empty value read as JSON.
 * @throws FormatError if the bytes are not what the format reads.
 */
export function readBytes(bytes: Uint8Array | null | undefined, format: KafkaFormat): unknown {
  if (bytes === null || bytes === undefined) {
    return null;
  }
  if (format === 'base64') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  if (format === 'text') {
    return text(bytes);
  }
  if (bytes.byteLength === 0) {
    return null;
  }
  const source = text(bytes);
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new FormatError('it is not JSON');
  }
}

// Checks that a value is JSON data, which JSON.stringify writes as it is:
// no undefined, function, symbol or bigint, and no number that isn't finite.
// An object's property whose value is undefined is left out, as JSON does.
function checkJson(value: unknown, path: string): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new FormatError(`${path} is a number that is not finite, which JSON has no form for`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index) => {
      if (item === undefined) {
        throw new FormatError(`${path}.${String(index)} is undefined, which JSON has no form for`);
      }
      checkJson(item, `${path}.${String(index)}`);
    });
    return;
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) {
        checkJson(item, `${path}.${key}`);
      }
    }
    return;
  }
  throw new FormatError(`${path} is ${kindOf(value)}, which JSON has no form for`);
}

/**
 * Writes a key or a value in a format.
 *
 * @param what What it is, as an error names it, such as `value` or `messages.2.key`.
 * @returns `null` for `null`: a message without a key, or without a value, a tombstone.
 * @throws FormatError if the value is not one the format writes.
 */
export function writeBytes(value: unknown, format: KafkaFormat, what: string): Uint8Array | null {
  if (value === null) {
    return null;
  }
  if (format === 'json') {
    if (value === undefined) {
      throw new FormatError(`${what} is undefined, which JSON has no form for`);
    }
    checkJson(value, what);
    return encoder.encode(JSON.stringify(value));
  }
  if (typeof value !== 'string') {
    throw new FormatError(`${what} must be a text for the format ${format}, not ${kindOf(value)}`);
  }
  if (format === 'text') {
    return encoder.encode(value);
  }
  if (!BASE64.test(value)) {
    throw new FormatError(`${what} is not Base64`);
  }
  return new Uint8Array(Buffer.from(value, 'base64'));
}

function headerText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  // Kafka holds a header's value as bytes, which are almost always text: a
  // byte that isn't UTF-8 becomes U+FFFD, so that a header no script reads
  // never stops a message from being handled.
  return value instanceof Uint8Array ? lenient.decode(value) : String(value);
}

/**
 * Reads the headers the client gives: values as bytes or texts, and a list
 * of them for a name that comes more than once.
 */
export function readHeaders(raw: Readonly<Record<string, unknown>> | undefined): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(raw ?? {})) {
    if (value === undefined || value === null) {
      continue;
    }
    headers[name] = Array.isArray(value) ? value.map(headerText) : headerText(value);
  }
  return headers;
}

/**
 * Writes the headers a step gives, as the client sends them: a name and a
 * text for each, in order, a name more than once for a list of values.
 * Numbers and booleans are written as their text, and a header whose value
 * is null or undefined is left out.
 *
 * @param what What they are, as an error names them, such as `headers`.
 * @throws FormatError if they are not an object, or a value is an object.
 */
export function writeHeaders(headers: unknown, what: string): (readonly [string, string])[] {
  if (headers === undefined || headers === null) {
    return [];
  }
  if (typeof headers !== 'object' || Array.isArray(headers)) {
    throw new FormatError(`${what} must be an object of names and texts, not ${kindOf(headers)}`);
  }
  const pairs: (readonly [string, string])[] = [];
  const add = (name: string, value: unknown): void => {
    if (value === undefined || value === null) {
      return;
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new FormatError(`${what}.${name} must be a text, a number or a boolean, not ${kindOf(value)}`);
    }
    pairs.push([name, String(value)]);
  };
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        add(name, item);
      }
    } else {
      add(name, value);
    }
  }
  return pairs;
}
