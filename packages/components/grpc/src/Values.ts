// Messages as values, as proto3's JSON mapping has them
// (https://protobuf.dev/programming-guides/json/), both ways. Reading gives
// every field; writing refuses what doesn't fit, naming its path, rather than
// send it changed, as protobuf.js's own conversion would.
import { ValueError } from './Errors';
import type { Protobuf } from './Libraries';
import { protobuf } from './Libraries';

// protobuf.js's Long, which its types give without its methods.
type Long = Protobuf.Long & { toString(): string };

// protobuf.js's Long, which its types give as a bare constructor.
const LONG = protobuf.util.Long as unknown as {
  isLong(value: unknown): value is Long;
  fromString(text: string, unsigned?: boolean): Long;
  fromNumber(value: number): Long;
};

// The type of a map's keys, such as `string` or `int64`.
function keyTypeOf(field: Field): string {
  return (field as unknown as Protobuf.MapField).keyType;
}
type Field = Protobuf.Field;
type Type = Protobuf.Type;
type OneOf = Protobuf.OneOf;

const INT32 = new Set(['int32', 'sint32', 'sfixed32']);
const UINT32 = new Set(['uint32', 'fixed32']);
const INT64 = new Set(['int64', 'sint64', 'sfixed64']);
const UINT64 = new Set(['uint64', 'fixed64']);
const FLOATS = new Set(['double', 'float']);
const FLOAT_MAX = 3.4028234663852886e38;
const MIN_INT64 = -(2n ** 63n);
const MAX_INT64 = 2n ** 63n - 1n;
const MAX_UINT64 = 2n ** 64n - 1n;
// The range of a Timestamp, 0001-01-01T00:00:00Z to 9999-12-31T23:59:59Z, and
// of a Duration, about 10000 years, in seconds.
const MIN_TIMESTAMP = -62135596800;
const MAX_TIMESTAMP = 253402300799;
const MAX_DURATION = 315576000000;

const WRAPPERS = new Set([
  '.google.protobuf.DoubleValue',
  '.google.protobuf.FloatValue',
  '.google.protobuf.Int64Value',
  '.google.protobuf.UInt64Value',
  '.google.protobuf.Int32Value',
  '.google.protobuf.UInt32Value',
  '.google.protobuf.BoolValue',
  '.google.protobuf.StringValue',
  '.google.protobuf.BytesValue',
]);

/**
 * The JSON name of a field: its `json_name`, or its name in lowerCamelCase,
 * as protoc makes it, each letter after a `_` in upper case and the `_` gone.
 */
export function jsonName(field: Field): string {
  const given = (field.options as Record<string, unknown> | undefined)?.json_name;
  return typeof given === 'string' ? given : lowerCamel(field.name);
}

function lowerCamel(name: string): string {
  let result = '';
  let upper = false;
  for (const char of name) {
    if (char === '_') {
      upper = true;
    } else {
      result += upper ? char.toUpperCase() : char;
      upper = false;
    }
  }
  return result;
}

function snakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function describe(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'a list';
  }
  if (typeof value === 'string') {
    return 'a text';
  }
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

// A path below another, as an expression reads it: `items[1].quantity`.
function child(path: string, key: string | number): string {
  if (typeof key === 'number') {
    return `${path}[${String(key)}]`;
  }
  return path === '' ? key : /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

function at(path: string): string {
  return path === '' ? 'the message' : path;
}

// A synthetic oneof, which protoc makes for a proto3 `optional` field: it
// isn't one the script sees.
function isSynthetic(oneof: OneOf): boolean {
  return oneof.name.startsWith('_') && oneof.fieldsArray.length === 1;
}

/** A message type of a `.proto`, which turns messages into values and back. */
export class MessageType {
  /** @internal Made by `loadProtos`. */
  constructor(readonly type: Type) {}

  /** Its name, with its package, such as `shop.v1.PlaceOrderRequest`. */
  get name(): string {
    return this.type.fullName.replace(/^\./, '');
  }

  /**
   * Encodes a value as a message of this type.
   *
   * @param path Where the value is, for the problems, such as `body`.
   * @throws ValueError with every problem of the value, each naming where it is.
   */
  encode(value: unknown, path = ''): Uint8Array {
    const problems: string[] = [];
    let written: Record<string, unknown> = {};
    if (value === undefined || value === null) {
      requireFields(this.type, written, path, problems);
    } else {
      written = writeMessage(this.type, value, path, problems);
    }
    if (problems.length > 0) {
      throw new ValueError(problems);
    }
    return this.type.encode(written).finish();
  }

  /**
   * Decodes a message of this type into a value: an object, by the JSON
   * names of its fields, or the JSON form of a well-known type, such as a
   * text for `google.protobuf.Timestamp`.
   *
   * @throws ValueError if the bytes aren't a message of this type.
   */
  decode(bytes: Uint8Array): unknown {
    let message: Protobuf.Message;
    try {
      message = this.type.decode(bytes);
    } catch (error) {
      throw new ValueError([
        `the bytes aren't a ${this.name}: ${error instanceof Error ? error.message : String(error)}`,
      ]);
    }
    const problems: string[] = [];
    const value = readMessage(this.type, message as unknown as Record<string, unknown>, '', problems);
    if (problems.length > 0) {
      throw new ValueError(problems);
    }
    return value;
  }
}

// ---------------------------------------------------------------- reading

function readMessage(type: Type, message: Record<string, unknown>, path: string, problems: string[]): unknown {
  const special = readWellKnown(type, message, path, problems);
  if (special !== NOT_SPECIAL) {
    return special;
  }
  const value: Record<string, unknown> = {};
  for (const field of type.fieldsArray) {
    const key = jsonName(field);
    const set = Object.hasOwn(message, field.name) && message[field.name] !== null && message[field.name] !== undefined;
    const raw = message[field.name];
    if (field.map) {
      value[key] = readMap(field, set ? (raw as Record<string, unknown>) : {}, child(path, key), problems);
    } else if (field.repeated) {
      value[key] = (set ? (raw as unknown[]) : []).map((item, index) =>
        readValue(field, item, child(child(path, key), index), problems),
      );
    } else if (field.partOf !== null) {
      if (set) {
        value[key] = readValue(field, raw, child(path, key), problems);
      }
    } else if (field.resolvedType instanceof protobuf.Type) {
      value[key] = set ? readValue(field, raw, child(path, key), problems) : null;
    } else {
      value[key] = readValue(field, set ? raw : field.typeDefault, child(path, key), problems);
    }
  }
  for (const oneof of type.oneofsArray) {
    if (isSynthetic(oneof)) {
      continue;
    }
    const chosen = oneof.fieldsArray.find(
      (field) =>
        Object.hasOwn(message, field.name) && message[field.name] !== null && message[field.name] !== undefined,
    );
    if (chosen !== undefined) {
      value[lowerCamel(oneof.name)] = jsonName(chosen);
    }
  }
  return value;
}

function readMap(
  field: Field,
  raw: Record<string, unknown>,
  path: string,
  problems: string[],
): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  const keyType = keyTypeOf(field);
  for (const [key, item] of Object.entries(raw)) {
    // protobuf.js keeps the keys of 64-bit types as 8 bytes of their bits.
    const name =
      INT64.has(keyType) || UINT64.has(keyType) ? digits(protobuf.util.longFromHash(key, UINT64.has(keyType))) : key;
    value[name] = readValue(field, item, child(path, name), problems);
  }
  return value;
}

// One value of a field: a scalar, an enum or a message.
function readValue(field: Field, raw: unknown, path: string, problems: string[]): unknown {
  const resolved = field.resolvedType;
  if (resolved instanceof protobuf.Type) {
    return readMessage(resolved, raw as Record<string, unknown>, path, problems);
  }
  if (resolved instanceof protobuf.Enum) {
    if (resolved.fullName === '.google.protobuf.NullValue') {
      return null;
    }
    const number = Number(raw);
    return resolved.valuesById[number] ?? number;
  }
  return readScalar(field.type, raw);
}

// The digits of a 64-bit integer, which protobuf.js gives as a Long, or as a
// number without the long package; 0 for none.
function digits(raw: unknown): string {
  if (LONG.isLong(raw)) {
    return raw.toString();
  }
  return typeof raw === 'number' ? String(raw) : '0';
}

// A field that one of Protocol Buffers' own types has, by its name or number.
function fieldOf(type: Type, key: string | number): Field {
  const field = typeof key === 'number' ? type.fieldsById[key] : type.fields[key];
  if (field === undefined) {
    throw new Error(`${type.fullName} has no field ${String(key)}`);
  }
  return field;
}

function readScalar(type: string, raw: unknown): unknown {
  if (INT64.has(type) || UINT64.has(type)) {
    return digits(raw);
  }
  if (type === 'bytes') {
    return Buffer.from((raw as Uint8Array | undefined) ?? []).toString('base64');
  }
  if (FLOATS.has(type)) {
    const number = Number(raw ?? 0);
    if (Number.isNaN(number)) {
      return 'NaN';
    }
    if (!Number.isFinite(number)) {
      return number > 0 ? 'Infinity' : '-Infinity';
    }
    return type === 'float' ? shortestFloat(number) : number;
  }
  return raw;
}

// A float as the shortest number that is the same float, so that 0.1 reads
// as 0.1 rather than 0.10000000149011612.
function shortestFloat(value: number): number {
  for (let digits = 1; digits <= 9; digits += 1) {
    const candidate = Number(value.toPrecision(digits));
    if (Math.fround(candidate) === value) {
      return candidate;
    }
  }
  return value;
}

const NOT_SPECIAL = Symbol('not special');

function readWellKnown(type: Type, message: Record<string, unknown>, path: string, problems: string[]): unknown {
  switch (type.fullName) {
    case '.google.protobuf.Timestamp': {
      const seconds = Number(readScalar('int64', message.seconds ?? 0));
      const nanos = Number(message.nanos ?? 0);
      if (seconds < MIN_TIMESTAMP || seconds > MAX_TIMESTAMP || nanos < 0 || nanos > 999_999_999) {
        problems.push(`${at(path)} is a Timestamp out of its range`);
        return null;
      }
      return `${new Date(seconds * 1000).toISOString().slice(0, 19)}${fraction(nanos)}Z`;
    }
    case '.google.protobuf.Duration': {
      const seconds = BigInt(String(readScalar('int64', message.seconds ?? 0)));
      const nanos = Number(message.nanos ?? 0);
      const negative = seconds < 0n || nanos < 0;
      const whole = seconds < 0n ? -seconds : seconds;
      return `${negative ? '-' : ''}${whole.toString()}${fraction(Math.abs(nanos))}s`;
    }
    case '.google.protobuf.Struct': {
      const fields = fieldOf(type, 'fields');
      return readMap(fields, (message.fields as Record<string, unknown> | undefined) ?? {}, path, problems);
    }
    case '.google.protobuf.Value': {
      // The field of its oneof that is set; null for none, or null_value.
      const set = type.fieldsArray.find(
        (field) =>
          Object.hasOwn(message, field.name) && message[field.name] !== null && message[field.name] !== undefined,
      );
      return set === undefined ? null : readValue(set, message[set.name], path, problems);
    }
    case '.google.protobuf.ListValue': {
      const values = fieldOf(type, 'values');
      return ((message.values as unknown[] | undefined) ?? []).map((item, index) =>
        readValue(values, item, child(path, index), problems),
      );
    }
    case '.google.protobuf.Empty':
      return {};
    case '.google.protobuf.FieldMask':
      return ((message.paths as string[] | undefined) ?? [])
        .map((item) => item.split('.').map(lowerCamel).join('.'))
        .join(',');
    default:
      if (WRAPPERS.has(type.fullName)) {
        const field = fieldOf(type, 'value');
        return readScalar(field.type, Object.hasOwn(message, 'value') ? message.value : field.typeDefault);
      }
      return NOT_SPECIAL;
  }
}

// Nanoseconds as the fraction of a second, with 0, 3, 6 or 9 digits, as
// proto3's JSON mapping writes them.
function fraction(nanos: number): string {
  if (nanos === 0) {
    return '';
  }
  const digits = String(nanos).padStart(9, '0');
  return `.${nanos % 1_000_000 === 0 ? digits.slice(0, 3) : nanos % 1_000 === 0 ? digits.slice(0, 6) : digits}`;
}

// ---------------------------------------------------------------- writing

// A value as the plain object protobuf.js encodes: its fields by their names
// in the .proto, with each value in the form protobuf.js writes, such as a
// Long for an int64. Each problem is added, with where it is.
function writeMessage(type: Type, value: unknown, path: string, problems: string[]): Record<string, unknown> {
  const special = writeWellKnown(type, value, path, problems);
  if (special !== NOT_SPECIAL) {
    return special as Record<string, unknown>;
  }
  if (!isRecord(value)) {
    problems.push(
      `${at(path)} must be an object of the fields of ${type.fullName.replace(/^\./, '')}, not ${describe(value)}`,
    );
    return {};
  }
  const written: Record<string, unknown> = {};
  const given = new Map<Field, string>();
  const choices = new Map<OneOf, string>();
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) {
      continue;
    }
    const field = fieldByKey(type, key);
    if (field === undefined) {
      // The name of a oneof, as reading gives it or as the .proto writes it,
      // which says which of its fields is set: it must name one of them.
      const oneof = type.oneofsArray.find(
        (candidate) => !isSynthetic(candidate) && (lowerCamel(candidate.name) === key || candidate.name === key),
      );
      if (oneof !== undefined) {
        if (
          typeof item !== 'string' ||
          !oneof.fieldsArray.some((member) => jsonName(member) === item || member.name === item)
        ) {
          problems.push(`${child(path, key)} must name one of the fields of the oneof ${oneof.name}`);
        } else {
          choices.set(oneof, item);
        }
        continue;
      }
      problems.push(`${child(path, key)} isn't a field of ${type.fullName.replace(/^\./, '')}`);
      continue;
    }
    const before = given.get(field);
    if (before !== undefined) {
      problems.push(`${child(path, key)} gives the field ${field.name} again, after ${before}`);
      continue;
    }
    given.set(field, key);
    if (item === null && !holdsJson(field)) {
      // null leaves a field unset, as proto3's JSON mapping says.
      continue;
    }
    written[field.name] = writeField(field, item, child(path, key), problems);
  }
  for (const oneof of type.oneofsArray) {
    if (isSynthetic(oneof)) {
      continue;
    }
    const set = oneof.fieldsArray.filter((field) => Object.hasOwn(written, field.name));
    if (set.length > 1) {
      problems.push(
        `${at(path)} sets ${set.map((field) => jsonName(field)).join(' and ')}, which are fields of the oneof ${oneof.name}: set one`,
      );
    }
    const choice = choices.get(oneof);
    const [chosen] = set;
    if (choice !== undefined && chosen !== undefined && jsonName(chosen) !== choice && chosen.name !== choice) {
      problems.push(`${child(path, lowerCamel(oneof.name))} names ${choice}, but ${jsonName(chosen)} is set`);
    }
  }
  requireFields(type, written, path, problems);
  return written;
}

// A problem for each required field of a proto2 message that isn't written:
// not given, or given as null, which leaves it unset.
function requireFields(type: Type, written: Record<string, unknown>, path: string, problems: string[]): void {
  for (const field of type.fieldsArray) {
    if (field.required && !Object.hasOwn(written, field.name)) {
      problems.push(
        `${child(path, jsonName(field))} must be given: it is a required field of ${type.fullName.replace(/^\./, '')}`,
      );
    }
  }
}

function fieldByKey(type: Type, key: string): Field | undefined {
  return (
    type.fieldsArray.find((field) => jsonName(field) === key) ?? type.fieldsArray.find((field) => field.name === key)
  );
}

function writeField(field: Field, value: unknown, path: string, problems: string[]): unknown {
  if (field.map) {
    if (!isRecord(value)) {
      problems.push(`${path} must be an object, a map, not ${describe(value)}`);
      return undefined;
    }
    const keyType = keyTypeOf(field);
    const written: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) {
        continue;
      }
      const name = writeMapKey(keyType, key, child(path, key), problems);
      if (item === null && !holdsJson(field)) {
        problems.push(`${child(path, key)} can't be null: a map holds values`);
        continue;
      }
      if (name !== undefined) {
        written[name] = writeValue(field, item, child(path, key), problems);
      }
    }
    return written;
  }
  if (field.repeated) {
    if (!Array.isArray(value)) {
      problems.push(`${path} must be a list, not ${describe(value)}`);
      return undefined;
    }
    return value.map((item: unknown, index) => {
      if (item === undefined || (item === null && !holdsJson(field))) {
        problems.push(`${child(path, index)} can't be null: a list holds values`);
        return undefined;
      }
      return writeValue(field, item, child(path, index), problems);
    });
  }
  return writeValue(field, value, path, problems);
}

// A map's key as protobuf.js writes it: a text, of a number for the number
// types. protobuf.js writes a bool key as the truth of the text, so false is
// the empty text.
function writeMapKey(keyType: string, key: string, path: string, problems: string[]): string | undefined {
  if (keyType === 'bool') {
    if (key !== 'true' && key !== 'false') {
      problems.push(`${path}: the keys of this map are true or false`);
      return undefined;
    }
    return key === 'true' ? 'true' : '';
  }
  if (keyType === 'string') {
    return key;
  }
  const number = writeInteger(keyType, key, path, problems);
  return number === undefined ? undefined : String(number);
}

// Whether a field holds google.protobuf.Value, for which null is a value: a
// Struct's fields and a ListValue's values.
function holdsJson(field: Field): boolean {
  return field.resolvedType?.fullName === '.google.protobuf.Value';
}

function writeValue(field: Field, value: unknown, path: string, problems: string[]): unknown {
  const resolved = field.resolvedType;
  if (resolved instanceof protobuf.Type) {
    return writeMessage(resolved, value, path, problems);
  }
  if (resolved instanceof protobuf.Enum) {
    return writeEnum(resolved, value, path, problems);
  }
  return writeScalar(field.type, value, path, problems);
}

function writeEnum(type: Protobuf.Enum, value: unknown, path: string, problems: string[]): number | undefined {
  if (typeof value === 'string') {
    const number = type.values[value];
    if (number === undefined) {
      const names = Object.keys(type.values);
      problems.push(
        `${path} must be one of ${names.slice(0, 10).join(', ')}${names.length > 10 ? ', …' : ''}, not '${value}'`,
      );
    }
    return number;
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31) {
    return value;
  }
  problems.push(`${path} must be the name of a value of ${type.name}, not ${describe(value)}`);
  return undefined;
}

function writeScalar(type: string, value: unknown, path: string, problems: string[]): unknown {
  if (type === 'string') {
    if (typeof value !== 'string') {
      problems.push(`${path} must be a text, not ${describe(value)}`);
    }
    return value;
  }
  if (type === 'bool') {
    if (typeof value !== 'boolean') {
      problems.push(`${path} must be true or false, not ${describe(value)}`);
    }
    return value;
  }
  if (type === 'bytes') {
    if (typeof value !== 'string' || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(value)) {
      problems.push(`${path} must be bytes in Base64, as a text`);
      return undefined;
    }
    return Buffer.from(value, 'base64');
  }
  if (FLOATS.has(type)) {
    return writeFloat(type, value, path, problems);
  }
  return writeInteger(type, value, path, problems);
}

function writeFloat(type: string, value: unknown, path: string, problems: string[]): number | undefined {
  let number: number | undefined;
  if (typeof value === 'number') {
    number = value;
  } else if (value === 'NaN') {
    number = Number.NaN;
  } else if (value === 'Infinity' || value === '-Infinity') {
    number = value === 'Infinity' ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  } else if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    number = Number(value);
  }
  if (number === undefined) {
    problems.push(
      typeof value === 'string'
        ? `${path} must be a number, or one in a text, such as "1.5"`
        : `${path} must be a number, not ${describe(value)}`,
    );
    return undefined;
  }
  if (type === 'float' && Number.isFinite(number) && Math.abs(number) > FLOAT_MAX) {
    problems.push(`${path} is out of the range of a float`);
    return undefined;
  }
  return number;
}

// What is wrong with a value that isn't a whole number.
function integerProblem(value: unknown): string {
  if (typeof value === 'string') {
    return 'must be a whole number, or one in a text, such as "12"';
  }
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? 'is too large for a number to hold exactly: give its digits in a text'
      : 'must be a whole number';
  }
  return `must be a whole number, or one in a text, not ${describe(value)}`;
}

// A whole number of one of the integer types, from a number or a text, in
// the form protobuf.js writes it: a number for 32 bits, a Long for 64.
function writeInteger(type: string, value: unknown, path: string, problems: string[]): number | Long | undefined {
  let big: bigint | undefined;
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    big = BigInt(value);
  } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    big = BigInt(value);
  }
  const [least, most] = INT32.has(type)
    ? [-(2n ** 31n), 2n ** 31n - 1n]
    : UINT32.has(type)
      ? [0n, 2n ** 32n - 1n]
      : UINT64.has(type)
        ? [0n, MAX_UINT64]
        : [MIN_INT64, MAX_INT64];
  if (big === undefined) {
    problems.push(`${path} ${integerProblem(value)}`);
    return undefined;
  }
  if (big < least || big > most) {
    problems.push(`${path} is out of the range of ${type}, ${least.toString()} to ${most.toString()}`);
    return undefined;
  }
  if (INT64.has(type) || UINT64.has(type)) {
    return LONG.fromString(big.toString(), UINT64.has(type));
  }
  return Number(big);
}

function writeWellKnown(type: Type, value: unknown, path: string, problems: string[]): unknown {
  switch (type.fullName) {
    case '.google.protobuf.Timestamp':
      return writeTimestamp(value, path, problems);
    case '.google.protobuf.Duration':
      return writeDuration(value, path, problems);
    case '.google.protobuf.Struct':
      if (!isRecord(value)) {
        problems.push(`${path} must be an object, not ${describe(value)}`);
        return {};
      }
      return { fields: writeField(fieldOf(type, 'fields'), value, path, problems) };
    case '.google.protobuf.Value':
      return writeJsonValue(type, value, path, problems);
    case '.google.protobuf.ListValue':
      if (!Array.isArray(value)) {
        problems.push(`${path} must be a list, not ${describe(value)}`);
        return {};
      }
      return { values: writeField(fieldOf(type, 'values'), value, path, problems) };
    case '.google.protobuf.Empty':
      if (!isRecord(value) || Object.keys(value).length > 0) {
        problems.push(`${path} must be {}, the empty message`);
      }
      return {};
    case '.google.protobuf.FieldMask':
      if (typeof value !== 'string') {
        problems.push(`${path} must be a text of paths with commas between them, not ${describe(value)}`);
        return {};
      }
      return { paths: value === '' ? [] : value.split(',').map((item) => item.split('.').map(snakeCase).join('.')) };
    default:
      if (WRAPPERS.has(type.fullName)) {
        const field = fieldOf(type, 'value');
        return { value: writeScalar(field.type, value, path, problems) };
      }
      return NOT_SPECIAL;
  }
}

// A JSON value as a google.protobuf.Value: the field of its oneof `kind`
// that holds it, by its number, so that the names don't matter. Its Struct
// and ListValue are written as any message is, which comes back here for
// each value they hold.
function writeJsonValue(type: Type, value: unknown, path: string, problems: string[]): Record<string, unknown> {
  const field = (id: number): Field => fieldOf(type, id);
  if (value === null) {
    return { [field(1).name]: 0 };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      problems.push(`${path} must be a finite number`);
    }
    return { [field(2).name]: value };
  }
  if (typeof value === 'string') {
    return { [field(3).name]: value };
  }
  if (typeof value === 'boolean') {
    return { [field(4).name]: value };
  }
  if (isRecord(value)) {
    return { [field(5).name]: writeValue(field(5), value, path, problems) };
  }
  if (Array.isArray(value)) {
    return { [field(6).name]: writeValue(field(6), value, path, problems) };
  }
  problems.push(`${path} must be a JSON value, not ${describe(value)}`);
  return { [field(1).name]: 0 };
}

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;

function writeTimestamp(value: unknown, path: string, problems: string[]): Record<string, unknown> {
  const match = typeof value === 'string' ? TIMESTAMP.exec(value) : null;
  if (match === null) {
    problems.push(`${path} must be a time in RFC 3339, such as "2026-12-02T10:00:00Z"`);
    return {};
  }
  const [, year, month, day, hour, minute, second, fractionText, , sign, offsetHours, offsetMinutes] = match;
  // setUTCFullYear, since Date.UTC reads the years 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), 0);
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second)
  ) {
    problems.push(`${path} isn't a time that exists`);
    return {};
  }
  const offset =
    sign === undefined ? 0 : (sign === '-' ? -1 : 1) * (Number(offsetHours) * 3600 + Number(offsetMinutes) * 60);
  const seconds = date.getTime() / 1000 - offset;
  if (seconds < MIN_TIMESTAMP || seconds > MAX_TIMESTAMP) {
    problems.push(`${path} is out of the range of a Timestamp, the years 1 to 9999`);
    return {};
  }
  return {
    seconds: LONG.fromNumber(seconds),
    nanos: Number((fractionText ?? '').padEnd(9, '0')),
  };
}

function writeDuration(value: unknown, path: string, problems: string[]): Record<string, unknown> {
  const match = typeof value === 'string' ? /^(-)?(\d+)(?:\.(\d{1,9}))?s$/.exec(value) : null;
  if (match === null) {
    problems.push(`${path} must be a duration in seconds, such as "1.5s"`);
    return {};
  }
  const [, minus, whole, fractionText] = match;
  const seconds = BigInt(whole ?? '0');
  if (seconds > BigInt(MAX_DURATION)) {
    problems.push(`${path} is out of the range of a Duration, about 10000 years`);
    return {};
  }
  const nanos = Number((fractionText ?? '').padEnd(9, '0'));
  const sign = minus === undefined ? 1 : -1;
  return {
    seconds: LONG.fromString(String(seconds * BigInt(sign))),
    nanos: nanos * sign,
  };
}
