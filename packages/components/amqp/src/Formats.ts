/** How a body is read and written: as JSON, as UTF-8 text, or as bytes in Base64. */
export type AmqpFormat = 'json' | 'text' | 'base64';

/** The formats, in the order the documentation gives them. */
export const AMQP_FORMATS: readonly AmqpFormat[] = ['json', 'text', 'base64'];

/**
 * A message's body, as the client gives it: the bytes of its data sections,
 * an AMQP value, its sequences of values, or nothing.
 */
export type AmqpBody =
  | { readonly kind: 'data'; readonly bytes: Uint8Array }
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'sequence'; readonly values: readonly unknown[] }
  | { readonly kind: 'none' };

/** A value of an application property or a message annotation, as a step gives it and a run reads it. */
export type AmqpSimpleValue = string | number | boolean;

/**
 * A body, a property or an annotation that can't be read or written in its
 * format. Its message says why, never with the data itself.
 */
export class FormatError extends Error {}

// Checks of a value's kind that hold for values of another realm, such as
// the buffers of Node, which a test's realm doesn't share.
function tagOf(value: unknown): string {
  return Object.prototype.toString.call(value);
}

/** Whether a value is bytes: a Uint8Array, or a Buffer. */
export function isBytes(value: unknown): value is Uint8Array {
  return tagOf(value) === '[object Uint8Array]';
}

const strict = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The content type that each format writes. */
export const CONTENT_TYPES: Readonly<Record<AmqpFormat, string>> = {
  json: 'application/json',
  text: 'text/plain; charset=utf-8',
  base64: 'application/octet-stream',
};

function text(bytes: Uint8Array): string {
  try {
    return strict.decode(bytes);
  } catch {
    throw new FormatError('its body is not UTF-8 text');
  }
}

function base64Of(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

// What a value is, for a message that must not show the value itself.
function kindOf(value: unknown): string {
  if (Array.isArray(value)) {
    return 'a list';
  }
  if (isBytes(value)) {
    return 'binary';
  }
  return value === null ? 'null' : typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

/**
 * A value of AMQP's, as the client decodes it, as a script reads it: a
 * binary becomes its Base64, a timestamp a text in ISO 8601, a map an object
 * with its keys as texts, and a symbol, which the client gives as a text,
 * stays one.
 */
export function scriptValue(value: unknown): unknown {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (isBytes(value)) {
    return base64Of(value);
  }
  if (tagOf(value) === '[object Date]') {
    const date = value as Date;
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(scriptValue);
  }
  const entries =
    tagOf(value) === '[object Map]' ? [...(value as Map<unknown, unknown>).entries()] : Object.entries(value);
  return Object.fromEntries(entries.map(([key, item]) => [String(key), scriptValue(item)]));
}

/**
 * Reads a body in a format.
 *
 * @returns `null` for no body, and for an empty data section read as JSON.
 * @throws FormatError if the body is not what the format reads.
 */
export function readBody(body: AmqpBody, format: AmqpFormat): unknown {
  if (body.kind === 'none') {
    return null;
  }
  if (body.kind === 'sequence') {
    if (format !== 'json') {
      throw new FormatError(`its body is a sequence of AMQP values, which ${format} doesn't read`);
    }
    return scriptValue(body.values);
  }
  if (body.kind === 'value') {
    const { value } = body;
    if (isBytes(value)) {
      return readBody({ kind: 'data', bytes: value }, format);
    }
    if (typeof value === 'string') {
      if (format === 'base64') {
        return base64Of(encoder.encode(value));
      }
      return format === 'text' ? value : parse(value);
    }
    if (format !== 'json') {
      throw new FormatError(`its body is an AMQP value that is ${kindOf(value)}, which ${format} doesn't read`);
    }
    return scriptValue(value);
  }
  const { bytes } = body;
  if (format === 'base64') {
    return base64Of(bytes);
  }
  if (format === 'text') {
    return text(bytes);
  }
  if (bytes.byteLength === 0) {
    return null;
  }
  return parse(text(bytes));
}

function parse(source: string): unknown {
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new FormatError('its body is not JSON');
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
 * Writes a value as a body's bytes, in a format, with the format's content
 * type.
 *
 * @param what What it is, as an error names it, such as `value` or `messages.2.value`.
 * @throws FormatError if the value is not one the format writes.
 */
export function writeBody(
  value: unknown,
  format: AmqpFormat,
  what: string,
): { bytes: Uint8Array; contentType: string } {
  const contentType = CONTENT_TYPES[format];
  if (format === 'json') {
    if (value === undefined) {
      throw new FormatError(`${what} is undefined, which JSON has no form for`);
    }
    checkJson(value, what);
    return { bytes: encoder.encode(JSON.stringify(value)), contentType };
  }
  if (typeof value !== 'string') {
    throw new FormatError(`${what} must be a text for the format ${format}, not ${kindOf(value)}`);
  }
  if (format === 'text') {
    return { bytes: encoder.encode(value), contentType };
  }
  if (!BASE64.test(value)) {
    throw new FormatError(`${what} is not Base64`);
  }
  return { bytes: new Uint8Array(Buffer.from(value, 'base64')), contentType };
}

/**
 * Checks the application properties, or the message annotations, a step
 * gives: names and texts, numbers or booleans. A name whose value is `null`
 * or `undefined` is left out.
 *
 * @param what What they are, as an error names them, such as `properties`.
 * @param prefix What each name must start with, such as `x-` for annotations.
 * @throws FormatError if they are not an object of such values.
 */
export function writeSimpleValues(values: unknown, what: string, prefix = ''): (readonly [string, AmqpSimpleValue])[] {
  if (values === undefined || values === null) {
    return [];
  }
  if (typeof values !== 'object' || Array.isArray(values)) {
    throw new FormatError(`${what} must be an object of names and values, not ${kindOf(values)}`);
  }
  const pairs: (readonly [string, AmqpSimpleValue])[] = [];
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (!name.startsWith(prefix)) {
      throw new FormatError(`${what}.${name} must be named ${prefix}…`);
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new FormatError(`${what}.${name} is a number that is not finite`);
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new FormatError(`${what}.${name} must be a text, a number or a boolean, not ${kindOf(value)}`);
    }
    pairs.push([name, value]);
  }
  return pairs;
}
