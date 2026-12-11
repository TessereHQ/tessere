import { isIPv4, isIPv6 } from 'node:net';
import type { SchemaFormat, SchemaFormats, SchemaType } from '@tessere/core';

/** A built-in format: what it accepts, and how a problem names it. */
type BuiltIn = SchemaFormat & {
  /** As a problem says it, such as `an email address`. */
  readonly noun: string;
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;
const DURATION = /^P(?!$)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/;
// The HTML specification's valid email address.
const EMAIL =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const LABEL = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
// An absolute URI (RFC 3986): a scheme, then characters a URI may hold, with
// each `%` starting an escape.
const URI = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?:[a-zA-Z0-9\-._~!$&'()*+,;=:@/?#[\]]|%[0-9a-fA-F]{2})*$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isDate(value: string): boolean {
  const match = DATE.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
}

// RFC 3339's full-time: a time with an offset. A second of 60 is a leap second.
function isTime(value: string): boolean {
  const [hour, minute, second, offset] = TIME.exec(value)?.slice(1) ?? [];
  if (hour === undefined || minute === undefined || second === undefined || offset === undefined) {
    return false;
  }
  // `Z` has no hours or minutes of offset.
  const [offsetHour = '', offsetMinute = ''] = offset.slice(1).split(':');
  return (
    Number(hour) <= 23 &&
    Number(minute) <= 59 &&
    Number(second) <= 60 &&
    Number(offsetHour) <= 23 &&
    Number(offsetMinute) <= 59
  );
}

function isDateTime(value: string): boolean {
  const separator = value.search(/[Tt]/);
  return separator !== -1 && isDate(value.slice(0, separator)) && isTime(value.slice(separator + 1));
}

// RFC 1123: labels of letters, digits and `-`, separated by dots.
function isHostname(value: string): boolean {
  const name = value.endsWith('.') ? value.slice(0, -1) : value;
  return name.length > 0 && name.length <= 253 && name.split('.').every((label) => LABEL.test(label));
}

function stringFormat(noun: string, description: string, test: (value: string) => boolean): BuiltIn {
  return {
    type: 'string',
    noun,
    description,
    test: (value) => typeof value === 'string' && test(value),
  };
}

/** The formats every schema can name (SCH-020), by name. */
export const BUILT_IN_FORMATS: Readonly<Record<string, BuiltIn>> = {
  date: stringFormat('a date', 'A date, as RFC 3339 writes it, such as 2026-11-19', isDate),
  time: stringFormat(
    'a time with an offset',
    'A time with an offset, as RFC 3339 writes it, such as 09:30:00Z',
    isTime,
  ),
  'date-time': stringFormat(
    'a date and time with an offset',
    'A date and time with an offset, as RFC 3339 writes it, such as 2026-11-19T09:30:00+01:00',
    isDateTime,
  ),
  duration: stringFormat('a duration', 'A duration, as ISO 8601 writes it, such as P3DT4H', (value) =>
    DURATION.test(value),
  ),
  email: stringFormat('an email address', 'An email address', (value) => EMAIL.test(value)),
  hostname: stringFormat('a host name', 'A host name, as RFC 1123 defines it', isHostname),
  ipv4: stringFormat('an IPv4 address', 'An IPv4 address', isIPv4),
  ipv6: stringFormat('an IPv6 address', 'An IPv6 address', isIPv6),
  uri: stringFormat('an absolute URI', 'An absolute URI, as RFC 3986 defines it', (value) => URI.test(value)),
  uuid: stringFormat('a UUID', 'A UUID of any version, in upper or lower case', (value) => UUID.test(value)),
};

/** A format, built-in or of the distribution, by name. Undefined if there is none. */
export function findFormat(name: string, formats: SchemaFormats = {}): SchemaFormat | undefined {
  if (Object.hasOwn(BUILT_IN_FORMATS, name)) {
    return BUILT_IN_FORMATS[name];
  }
  return Object.hasOwn(formats, name) ? formats[name] : undefined;
}

/** The names of the formats there are: the built-in ones, then the distribution's. */
export function formatNames(formats: SchemaFormats = {}): string[] {
  return [...new Set([...Object.keys(BUILT_IN_FORMATS), ...Object.keys(formats)])];
}

/** How a problem names a format's values, such as `an email address`. */
export function formatNoun(name: string): string {
  return Object.hasOwn(BUILT_IN_FORMATS, name) ? (BUILT_IN_FORMATS[name]?.noun ?? name) : `in the format '${name}'`;
}

/**
 * A regular expression that the whole of a string must match: a pattern as
 * a schema writes it, an ECMAScript regular expression with the `u` flag.
 *
 * @throws SyntaxError if the pattern is not valid.
 */
export function wholePattern(pattern: string): RegExp {
  return new RegExp(`^(?:${pattern})$`, 'u');
}

/** What a format of a distribution is declared as, in a component manifest (SCH-021). */
export type FormatDeclaration = {
  type: SchemaType;
  description?: string;
  /** For a pattern-based format: the pattern the whole value matches. */
  pattern?: string;
  /** For a code-based format: the package export that checks a value. */
  export?: string;
};

/**
 * A format of a distribution, made from its declaration.
 *
 * @param exports The exports of the package that declares it, for a
 *   code-based format.
 * @throws Error if the declaration names neither a pattern nor an export,
 *   both, an export that isn't a function, or a pattern that isn't valid.
 */
export function formatOf(
  name: string,
  declaration: FormatDeclaration,
  exports: Readonly<Record<string, unknown>> = {},
): SchemaFormat {
  const { type, description, pattern } = declaration;
  const exported = declaration.export;
  if ((pattern === undefined) === (exported === undefined)) {
    throw new Error(`The format '${name}' must give either a pattern or an export`);
  }
  const fits = (value: unknown): boolean => (type === 'string' ? typeof value === 'string' : true);
  if (pattern !== undefined) {
    let regex: RegExp;
    try {
      regex = wholePattern(pattern);
    } catch (error) {
      throw new Error(`The pattern of the format '${name}' is not valid: ${(error as Error).message}`, {
        cause: error,
      });
    }
    return { type, description, pattern, test: (value) => fits(value) && regex.test(String(value)) };
  }
  const check = exported === undefined ? undefined : exports[exported];
  if (typeof check !== 'function') {
    throw new Error(`The format '${name}' names the export '${exported ?? ''}', which is not a function`);
  }
  return { type, description, test: (value) => fits(value) && (check as (value: unknown) => unknown)(value) === true };
}
