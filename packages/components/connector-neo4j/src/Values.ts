// Converts what a step gives to the values the driver sends, and what Neo4j
// gives back to JSON data: numbers never rounded, times never shifted, and
// nodes, relationships and paths as plain objects.
import {
  isDate,
  isDateTime,
  isDuration,
  isInt,
  isLocalDateTime,
  isLocalTime,
  isNode,
  isPath,
  isPoint,
  isRelationship,
  isTime,
  isUnsupportedType,
  isUUID,
  Vector,
} from 'neo4j-driver-lite';
import type { DateTime, Node, Path, Point, Relationship } from 'neo4j-driver-lite';

/** A value that can't be given exactly, such as an integer beyond 2^53, in a column. */
export class UnsafeNumberError extends Error {
  constructor(
    message: string,
    readonly column: string,
  ) {
    super(message);
  }
}

/** A value that can't be sent, or given, at a place: a parameter, or a column. */
export class InvalidValueError extends Error {
  constructor(
    message: string,
    readonly column?: string,
  ) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Whether a list of numbers must be sent as floats: when any of its numbers
// isn't whole, so that the list is of one kind, as a property must be.
function hasFraction(values: readonly unknown[]): boolean {
  return values.some((value) => typeof value === 'number' && !Number.isSafeInteger(value));
}

/**
 * A value of a step as the driver sends it: a whole number within 2^53 as
 * an integer, other numbers as floats, a list of numbers of one kind, and
 * texts, booleans, null, lists and objects as Cypher's own.
 *
 * @param where What the value is, for an error, such as `the parameter 'id'`.
 * @throws InvalidValueError for a value that isn't JSON data, such as a
 *   number that isn't finite, a function or `undefined` in a list.
 */
export function toNeo4j(value: unknown, where: string, floats = false): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new InvalidValueError(`${where} is a number that isn't finite, which Cypher can't take`);
    }
    return !floats && Number.isSafeInteger(value) ? BigInt(value) : value;
  }
  if (Array.isArray(value)) {
    const asFloats = hasFraction(value);
    return value.map((item: unknown, index) => {
      if (item === undefined) {
        throw new InvalidValueError(`${where} holds no value at ${index}: give null for Cypher's null`);
      }
      return toNeo4j(item, where, asFloats);
    });
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, toNeo4j(item, where)]),
    );
  }
  throw new InvalidValueError(
    `${where} is not JSON data: give a text, a number, a boolean, null, a list or an object; a date is given as text, which the query converts, as date($day)`,
  );
}

function number(value: unknown, column: string): number {
  if (typeof value === 'bigint') {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new UnsafeNumberError(
        `the column '${column}' holds an integer beyond 2^53, which can't be a number exactly: give it as text, with toString()`,
        column,
      );
    }
    return Number(value);
  }
  if (isInt(value)) {
    if (!value.inSafeRange()) {
      throw new UnsafeNumberError(
        `the column '${column}' holds an integer beyond 2^53, which can't be a number exactly: give it as text, with toString()`,
        column,
      );
    }
    return value.toNumber();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new UnsafeNumberError(
        `the column '${column}' holds a number that isn't finite, which JSON can't hold`,
        column,
      );
    }
    return value;
  }
  return Number(value);
}

// Seconds and their fraction as ISO 8601 writes them: the fraction without
// the zeros that end it, and none when it is 0.
function fraction(nanosecond: unknown, column: string): string {
  const nanos = number(nanosecond, column);
  return nanos === 0 ? '' : `.${String(nanos).padStart(9, '0').replace(/0+$/, '')}`;
}

function two(value: unknown, column: string): string {
  return String(number(value, column)).padStart(2, '0');
}

function offsetOf(seconds: unknown, column: string): string {
  const total = number(seconds, column);
  if (total === 0) {
    return 'Z';
  }
  const sign = total < 0 ? '-' : '+';
  const absolute = Math.abs(total);
  const hours = Math.floor(absolute / 3600);
  const minutes = Math.floor((absolute % 3600) / 60);
  const rest = absolute % 60;
  return `${sign}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}${rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`}`;
}

function time(value: { hour: unknown; minute: unknown; second: unknown; nanosecond: unknown }, column: string): string {
  return `${two(value.hour, column)}:${two(value.minute, column)}:${two(value.second, column)}${fraction(value.nanosecond, column)}`;
}

function date(value: { year: unknown; month: unknown; day: unknown }, column: string): string {
  const year = number(value.year, column);
  const written =
    year >= 0 && year <= 9999
      ? String(year).padStart(4, '0')
      : `${year < 0 ? '-' : '+'}${String(Math.abs(year)).padStart(6, '0')}`;
  return `${written}-${two(value.month, column)}-${two(value.day, column)}`;
}

// A duration as ISO 8601, as Cypher writes it: its months as years and
// months, its days, and its seconds as hours, minutes and seconds, each left
// out when it is 0; PT0S for none.
function durationOf(
  value: { months: unknown; days: unknown; seconds: unknown; nanoseconds: unknown },
  column: string,
): string {
  const big = (part: unknown): bigint => (typeof part === 'bigint' ? part : BigInt(number(part, column)));
  const months = big(value.months);
  const days = big(value.days);
  const nanos = big(value.seconds) * 1_000_000_000n + big(value.nanoseconds);
  const date = [
    [months / 12n, 'Y'],
    [months % 12n, 'M'],
    [days, 'D'],
  ] as const;
  const sign = nanos < 0n ? '-' : '';
  const absolute = nanos < 0n ? -nanos : nanos;
  const seconds = absolute / 1_000_000_000n;
  const rest = absolute % 1_000_000_000n;
  const time = [
    [seconds / 3600n, 'H'],
    [(seconds % 3600n) / 60n, 'M'],
  ] as const;
  let written = 'P';
  for (const [amount, unit] of date) {
    written += amount === 0n ? '' : `${amount}${unit}`;
  }
  let clock = '';
  for (const [amount, unit] of time) {
    clock += amount === 0n ? '' : `${sign}${amount}${unit}`;
  }
  const second = seconds % 60n;
  if (second !== 0n || rest !== 0n) {
    clock += `${sign}${second}${rest === 0n ? '' : `.${String(rest).padStart(9, '0').replace(/0+$/, '')}`}S`;
  }
  if (clock !== '') {
    written += `T${clock}`;
  }
  return written === 'P' ? 'PT0S' : written;
}

function nodeOf(node: Node, column: string): Record<string, unknown> {
  return { elementId: node.elementId, labels: [...node.labels], properties: fromNeo4j(node.properties, column) };
}

function relationshipOf(relationship: Relationship, column: string): Record<string, unknown> {
  return {
    elementId: relationship.elementId,
    type: relationship.type,
    start: relationship.startNodeElementId,
    end: relationship.endNodeElementId,
    properties: fromNeo4j(relationship.properties, column),
  };
}

function pathOf(path: Path, column: string): Record<string, unknown> {
  return {
    nodes: [path.start, ...path.segments.map(({ end }) => end)].map((node) => nodeOf(node, column)),
    relationships: path.segments.map(({ relationship }) => relationshipOf(relationship, column)),
  };
}

function pointOf(point: Point, column: string): Record<string, unknown> {
  return {
    srid: number(point.srid, column),
    x: number(point.x, column),
    y: number(point.y, column),
    ...(point.z === undefined ? {} : { z: number(point.z, column) }),
  };
}

function dateTimeOf(value: DateTime, column: string): string {
  const local = `${date(value, column)}T${time(value, column)}`;
  return value.timeZoneOffsetSeconds === undefined ? local : `${local}${offsetOf(value.timeZoneOffsetSeconds, column)}`;
}

/**
 * A value Neo4j gave, in a column, as JSON data.
 *
 * @throws UnsafeNumberError for an integer beyond 2^53, or a float that
 *   isn't finite.
 * @throws InvalidValueError for a value of a type the connector doesn't know.
 */
export function fromNeo4j(value: unknown, column: string): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'bigint' || isInt(value)) {
    return number(value, column);
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => fromNeo4j(item, column));
  }
  // The driver reads a ByteArray into an Int8Array.
  if (value instanceof Int8Array || value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64');
  }
  if (isNode(value)) {
    return nodeOf(value, column);
  }
  if (isRelationship(value)) {
    return relationshipOf(value, column);
  }
  if (isPath(value)) {
    return pathOf(value, column);
  }
  if (isPoint(value)) {
    return pointOf(value, column);
  }
  if (isDate(value)) {
    return date(value, column);
  }
  if (isLocalTime(value)) {
    return time(value, column);
  }
  if (isTime(value)) {
    return `${time(value, column)}${offsetOf(value.timeZoneOffsetSeconds, column)}`;
  }
  if (isLocalDateTime(value)) {
    return `${date(value, column)}T${time(value, column)}`;
  }
  if (isDateTime(value)) {
    return dateTimeOf(value, column);
  }
  if (isDuration(value)) {
    return durationOf(value, column);
  }
  if (isUUID(value)) {
    return value.toString();
  }
  if (value instanceof Vector) {
    return Array.from(value.asTypedArray() as ArrayLike<number | bigint>, (item) => number(item, column));
  }
  if (isUnsupportedType(value)) {
    throw new InvalidValueError(`the column '${column}' holds a value of a type the driver doesn't know`, column);
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fromNeo4j(item, column)]));
  }
  throw new InvalidValueError(`the column '${column}' holds a value of a type the connector doesn't know`, column);
}
