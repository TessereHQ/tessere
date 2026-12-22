import type { Session } from './ExecutionContext';
import type { Secrets } from './Secrets';
import type { TelemetryValue } from './Telemetry';

/**
 * The most characters a value that a span holds by `Telemetry` or by capture
 * is cut to (OBS-016), unless the provider's own limit on an attribute's
 * length is smaller, which it gives as `length`.
 */
export const TELEMETRY_VALUE_LENGTH = 4096;

/**
 * What a span captures at most (OBS-016): 32 attributes, and 32 KiB of
 * text, so that a span stays within a provider's limit on its attributes,
 * and a batch of spans within what a collector takes.
 */
export const CAPTURE_BUDGET: Readonly<{ attributes: number; size: number }> = Object.freeze({
  attributes: 32,
  size: 32 * 1024,
});

/** How values are written for a span. */
export type TelemetryValueOptions = {
  /**
   * The script's secrets, masked in every string of a value, in the name of
   * every entry, and as a number whose text is one, at any depth, before it
   * is written.
   */
  readonly secrets?: Secrets | undefined;
  /** The most characters a value is cut to: `TELEMETRY_VALUE_LENGTH` by default. */
  readonly length?: number | undefined;
};

/** How captured values are written for a span, and how many it keeps. */
export type CaptureOptions = TelemetryValueOptions & {
  /**
   * The most attributes it captures: those of `CAPTURE_BUDGET` by default.
   * A provider whose spans keep a limited count of attributes gives fewer if
   * its limit, less the attributes the span already has, leaves fewer, and
   * one for `tessere.capture.dropped`.
   */
  readonly attributes?: number | undefined;
  /** The most characters of text, of all its values together: those of `CAPTURE_BUDGET` by default. */
  readonly size?: number | undefined;
};

/**
 * A list of strings that a span captures as a list, rather than as its JSON
 * text, as OpenTelemetry's conventions give a header's values and as
 * `tessere.error.causes` lists an error's causes: each string masked for the
 * script's secrets, and cut. A component makes one with Core's helpers, such
 * as `headerAttributes` and `errorCauses`, or itself for a list of its own.
 */
export class CapturedList {
  constructor(readonly items: readonly string[]) {}
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type JsonObject = Exclude<Json, null | boolean | number | string | readonly Json[]>;

function isBinary(value: unknown): value is ArrayBufferView | ArrayBuffer | Blob {
  return (
    ArrayBuffer.isView(value) || value instanceof ArrayBuffer || (typeof Blob !== 'undefined' && value instanceof Blob)
  );
}

function bytes(size: number): string {
  return size === 1 ? '1 byte' : `${size} bytes`;
}

// A binary value, by its type, if it has one, and its size (OBS-016).
function binaryText(value: ArrayBufferView | ArrayBuffer | Blob): string {
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return value.type === '' ? `‹binary ${bytes(value.size)}›` : `‹binary ${value.type}, ${bytes(value.size)}›`;
  }
  return `‹binary ${bytes((value as ArrayBufferView | ArrayBuffer).byteLength)}›`;
}

// Writes a BigInt as its digits, which JSON can't write, and a binary value,
// at any depth, as its size, rather than byte by byte. The holder's own
// entry is read, since JSON gives the replacer a Buffer as its `toJSON`.
function writable(this: unknown, key: string, value: unknown): unknown {
  const original = (this as Record<string, unknown>)[key];
  if (isBinary(original)) {
    return binaryText(original);
  }
  return typeof value === 'bigint' ? value.toString() : value;
}

// A value as JSON has it, or undefined for one that JSON writes as nothing,
// such as a function, or can't write, such as one that holds itself.
function plain(value: unknown): Json | undefined {
  try {
    // JSON.stringify gives undefined, which its type leaves out, for a value
    // it writes as nothing.
    const text = JSON.stringify(value, writable) as string | undefined;
    return text === undefined ? undefined : (JSON.parse(text) as Json);
  } catch {
    return undefined;
  }
}

// A value with the script's secrets masked wherever they show: in its
// strings, in the names of its entries, and as a number.
function masked(value: Json, secrets: Secrets | undefined): Json {
  return secrets === undefined ? value : (secrets.deep(value, { whole: true }) as Json);
}

// The most characters of a value, at least 1.
function lengthOf(options: TelemetryValueOptions): number {
  const { length = TELEMETRY_VALUE_LENGTH } = options;
  return Math.max(1, Math.min(length, TELEMETRY_VALUE_LENGTH));
}

// The first `count` characters of a text, not splitting a character that
// takes two code units.
function head(text: string, count: number): string {
  const code = text.charCodeAt(count - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? count - 1 : count);
}

/** A string cut at a character, with `…`, to at most `length` characters. */
function cutText(text: string, length: number): string {
  return text.length <= length ? text : `${head(text, length - 1)}…`;
}

// A string as JSON writes it, in at most `budget` characters, cut with `…`
// if it doesn't fit, or undefined if not even `"…"` fits.
function quoted(text: string, budget: number): string | undefined {
  const whole = JSON.stringify(text);
  if (whole.length <= budget) {
    return whole;
  }
  if (budget < 3) {
    return undefined;
  }
  // Each character takes at least one of the budget, so no more than it
  // fits: the most that does, found by halves.
  let low = 0;
  let high = Math.min(text.length, budget);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (JSON.stringify(`${head(text, middle)}…`).length <= budget) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return JSON.stringify(`${head(text, low)}…`);
}

// The least room in which an entry that doesn't fit whole is cut, rather
// than left out: less would keep only a few characters of it.
const LEAST_CUT = 16;

// A list's or an object's entries as JSON writes them, in at most `budget`
// characters, cut by its structure: the entries that fit whole, the first
// first, then one cut, if it is a string, a list or an object and has room
// enough, and then a mark of how many were left out, `"… 120 more"` in a
// list, `"…": "8 more"` in an object. Undefined if not even the mark fits.
function container(value: readonly Json[] | JsonObject, budget: number): string | undefined {
  const list = Array.isArray(value);
  const entries: [string | undefined, Json][] = list
    ? (value as readonly Json[]).map((item) => [undefined, item])
    : Object.entries(value);
  const mark = (count: number) =>
    list ? JSON.stringify(`… ${count} more`) : `${JSON.stringify('…')}:${JSON.stringify(`${count} more`)}`;
  const parts: string[] = [];
  // The opening bracket, and the closing one.
  let used = 2;
  for (const [index, [key, item]] of entries.entries()) {
    const rest = entries.length - index;
    const separator = parts.length === 0 ? 0 : 1;
    const name = key === undefined ? '' : `${JSON.stringify(key)}:`;
    // Room is kept for the mark of the entries after this one, so that it
    // fits wherever the entries stop.
    const after = rest - 1 === 0 ? 0 : 1 + mark(rest - 1).length;
    const room = budget - used - separator - name.length - after;
    const whole = JSON.stringify(item);
    const fits = whole.length <= room;
    const text = fits ? whole : room >= LEAST_CUT ? written(item, room) : undefined;
    if (text === undefined) {
      const stop = mark(rest);
      if (used + separator + stop.length > budget) {
        return undefined;
      }
      parts.push(stop);
      break;
    }
    parts.push(`${name}${text}`);
    used += separator + name.length + text.length;
    if (!fits) {
      // What follows an entry that was cut is left out.
      if (rest > 1) {
        parts.push(mark(rest - 1));
      }
      break;
    }
  }
  return list ? `[${parts.join(',')}]` : `{${parts.join(',')}}`;
}

// A value as JSON writes it, in at most `budget` characters, cut by its
// structure, or undefined if it doesn't fit at all.
function written(value: Json, budget: number): string | undefined {
  if (typeof value === 'string') {
    return quoted(value, budget);
  }
  if (value === null || typeof value !== 'object') {
    const text = JSON.stringify(value);
    return text.length <= budget ? text : undefined;
  }
  const whole = JSON.stringify(value);
  return whole.length <= budget ? whole : container(value, budget);
}

// A structured value's JSON text, cut by its structure to `length`.
function jsonText(value: Json, length: number): string | undefined {
  return written(value, length);
}

function isPrimitiveList(value: readonly Json[]): value is readonly string[] | readonly number[] | readonly boolean[] {
  return (['string', 'number', 'boolean'] as const).some((type) => value.every((item) => typeof item === type));
}

/**
 * A value that the script names for a span (OBS-013), as its attribute
 * holds it: converted as a session's values are (LSN-011), a string, a
 * number or a boolean as it is, a list of one of them as a list, and
 * anything else as its JSON text, with a BigInt as its digits and a binary
 * value as its size; with the script's secrets masked in each string, in
 * each name of an entry and in a number whose text is one, at any depth,
 * before it is written; and cut (OBS-016): a string at a
 * character, with `…`, a structured value by its structure, so that its text
 * stays valid JSON, and a list too long as its JSON text. A value that
 * converts to nothing or to null, such as a function, NaN or one that holds
 * itself, gives undefined.
 */
export function tracedValue(value: unknown, options: TelemetryValueOptions = {}): TelemetryValue | undefined {
  const json = plain(value);
  if (json === undefined || json === null) {
    return undefined;
  }
  const length = lengthOf(options);
  const shown = masked(json, options.secrets);
  if (typeof shown === 'string') {
    return cutText(shown, length);
  }
  if (typeof shown === 'number' || typeof shown === 'boolean') {
    return shown;
  }
  const list = Array.isArray(shown) ? (shown as readonly Json[]) : undefined;
  if (list !== undefined && isPrimitiveList(list) && JSON.stringify(list).length <= length) {
    return list;
  }
  return jsonText(shown, length);
}

// A `CapturedList` as its attribute holds it: each string masked for the
// script's secrets, and the list within `length` characters, as its JSON
// text would be: the strings that fit whole, the first first, then one cut,
// if it has room, and `… 3 more` for those left out. Undefined for an empty
// list, which says nothing.
function capturedList(items: readonly string[], options: TelemetryValueOptions): readonly string[] | undefined {
  if (items.length === 0) {
    return undefined;
  }
  const length = lengthOf(options);
  const shown = items.map((item) => (options.secrets === undefined ? item : options.secrets.mask(item)));
  const kept: string[] = [];
  let used = 0;
  for (const [index, item] of shown.entries()) {
    const rest = shown.length - index;
    const after = rest - 1 === 0 ? 0 : `… ${rest - 1} more`.length;
    const room = length - used - after;
    if (item.length <= room) {
      kept.push(item);
      used += item.length;
      continue;
    }
    if (room >= LEAST_CUT) {
      kept.push(cutText(item, room));
      if (rest > 1) {
        kept.push(`… ${rest - 1} more`);
      }
    } else {
      kept.push(`… ${rest} more`);
    }
    break;
  }
  return kept;
}

/**
 * A value of a kind that a span captures (OBS-014), as its attribute holds
 * it: a string as it is, a number or a boolean as it is, and anything else,
 * null and lists included, as its JSON text, with a BigInt as its digits and
 * a binary value, at any depth, as its type and size, such as
 * `‹binary application/pdf, 48213 bytes›`; with the script's secrets masked
 * in each string, in each name of an entry and in a number whose text is
 * one, at any depth, before it is written, so that JSON's escapes can't hide
 * one; and cut (OBS-016): a string at a character, with `…`, a
 * structured value by its structure, so that its text stays valid JSON that
 * marks what was cut. A `CapturedList` stays a list of strings, each masked,
 * within `length` characters in all, with `… 3 more` as its last item for
 * those left out. Undefined, an empty `CapturedList`, and a value that JSON
 * can't write, such as a function or one that holds itself, give undefined.
 */
export function capturedValue(value: unknown, options: TelemetryValueOptions = {}): TelemetryValue | undefined {
  if (value instanceof CapturedList) {
    return capturedList(value.items, options);
  }
  const json = plain(value);
  if (json === undefined) {
    return undefined;
  }
  const length = lengthOf(options);
  const shown = masked(json, options.secrets);
  if (typeof shown === 'string') {
    return cutText(shown, length);
  }
  if (typeof shown === 'number' || typeof shown === 'boolean') {
    return shown;
  }
  return jsonText(shown, length);
}

/**
 * The attributes of the values that the script names for a span in its
 * block's `Telemetry` (OBS-013): each as `tessere.telemetry.<name>`, written
 * by `tracedValue`. A value that
 * writes nothing adds nothing.
 */
export function tracedAttributes(
  values: Readonly<Record<string, unknown>>,
  options: TelemetryValueOptions = {},
): Record<string, TelemetryValue> {
  const attributes: Record<string, TelemetryValue> = {};
  for (const [name, value] of Object.entries(values)) {
    const written = tracedValue(value, options);
    if (written !== undefined) {
      attributes[`tessere.telemetry.${name}`] = written;
    }
  }
  return attributes;
}

/**
 * The attributes of the values a span captures (OBS-014 to OBS-016), in the
 * order they were captured, each written by `capturedValue`, within the
 * budget: at most `attributes` of them, and `size` characters of text in all,
 * a number or a boolean counting as many as it writes. What doesn't fit is
 * left out, the first captured kept first, and `tessere.capture.dropped`
 * gives how many were. A value that writes nothing adds nothing, and isn't
 * counted.
 */
export function capturedAttributes(
  values: Iterable<readonly [string, unknown]>,
  options: CaptureOptions = {},
): Record<string, TelemetryValue> {
  const { attributes: most = CAPTURE_BUDGET.attributes, size = CAPTURE_BUDGET.size } = options;
  const attributes: Record<string, TelemetryValue> = {};
  let kept = 0;
  let used = 0;
  let dropped = 0;
  for (const [name, value] of values) {
    const written = capturedValue(value, options);
    if (written === undefined) {
      continue;
    }
    const characters = typeof written === 'string' ? written.length : String(written).length;
    if (kept >= most || used + characters > size) {
      dropped += 1;
      continue;
    }
    attributes[name] = written;
    kept += 1;
    used += characters;
  }
  if (dropped > 0) {
    attributes['tessere.capture.dropped'] = dropped;
  }
  return attributes;
}

/**
 * What a span takes of its session at most (OBS-017), beside its id: 16 of
 * its values, and 4 KiB of their text, so that a session of many values
 * leaves room for what the span records after them.
 */
export const SESSION_BUDGET: Readonly<{ values: number; size: number }> = Object.freeze({
  values: 16,
  size: 4 * 1024,
});

/** The attributes of a session for a span, as `sessionTelemetry` gives them. */
export type SessionTelemetry = {
  /**
   * `tessere.session.id`, and `tessere.session.<name>` for each value kept,
   * in the order the session gives them.
   */
  readonly attributes: Readonly<Record<string, TelemetryValue>>;
  /** The names of the attributes of the values left out, `tessere.session.<name>`, in the session's order. */
  readonly dropped: readonly string[];
};

/**
 * The attributes of a session that a span carries (OBS-017): its id, as
 * `tessere.session.id`, and each of its values, as `tessere.session.<name>`,
 * written by `tracedValue`, with the script's secrets masked, and cut. Within
 * `SESSION_BUDGET`: at most 16 values, and 4 KiB of their text, a value that
 * isn't a string counting as many characters as its JSON text, the first in
 * the session's order kept first; what doesn't fit is left out, and named in
 * `dropped`, so that the provider gives their number as
 * `tessere.session_dropped`. A value that writes nothing adds nothing, and
 * isn't counted. `id`, the runtime's, is never taken as a value. What it
 * gives is frozen, so that a provider keeps it for each session.
 */
export function sessionTelemetry(session: Session, options: TelemetryValueOptions = {}): SessionTelemetry {
  const attributes: Record<string, TelemetryValue> = { 'tessere.session.id': session.id };
  const dropped: string[] = [];
  let kept = 0;
  let used = 0;
  for (const [name, value] of Object.entries(session)) {
    if (name === 'id') {
      continue;
    }
    const written = tracedValue(value, options);
    if (written === undefined) {
      continue;
    }
    const characters = typeof written === 'string' ? written.length : JSON.stringify(written).length;
    if (kept >= SESSION_BUDGET.values || used + characters > SESSION_BUDGET.size) {
      dropped.push(`tessere.session.${name}`);
      continue;
    }
    attributes[`tessere.session.${name}`] = written;
    kept += 1;
    used += characters;
  }
  return Object.freeze({ attributes: Object.freeze(attributes), dropped: Object.freeze(dropped) });
}
