import type { Schema, SchemaProperty } from '@tessere/core';
import { isObject, keyPath } from './Check';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*/;
const BRACKET = /^\["((?:[^"\\]|\\.)*)"\]/;

/**
 * The keys of a path, written as an expression reads it, such as
 * `account.number`, or `headers["x-request-id"]` for a key that isn't a
 * name (SCH-033). Undefined if the text isn't a path. A path through a list,
 * such as `items[0]`, isn't one.
 */
export function parsePath(text: string): string[] | undefined {
  const keys: string[] = [];
  let rest = text;
  while (rest !== '') {
    const dotted = keys.length > 0 && rest.startsWith('.');
    const name = IDENTIFIER.exec(dotted ? rest.slice(1) : rest);
    if (name !== null && (dotted || keys.length === 0)) {
      keys.push(name[0]);
      rest = rest.slice(name[0].length + (dotted ? 1 : 0));
      continue;
    }
    const quoted = BRACKET.exec(rest);
    if (quoted === null) {
      return undefined;
    }
    keys.push(JSON.parse(`"${quoted[1] ?? ''}"`) as string);
    rest = rest.slice(quoted[0].length);
  }
  return keys.length === 0 ? undefined : keys;
}

/** A path from its keys, as an expression reads it. */
export function formatPath(keys: readonly string[]): string {
  return keys.reduce((path, key) => keyPath(path, key), '');
}

/**
 * What a path names in a schema: the properties along it, or what is wrong
 * with it. A key of an object that takes keys it doesn't declare ends the
 * walk, since nothing more is known there.
 */
export type PathTarget =
  | { ok: true; properties: SchemaProperty[]; open: boolean }
  | { ok: false; code: 'unknown' | 'type'; at: string; key: string; available: string[] };

/** Finds the properties a path names, through the properties of objects only. */
export function findPath(schema: Schema, keys: readonly string[]): PathTarget {
  const properties: SchemaProperty[] = [];
  let current: Schema = schema;
  for (const [index, key] of keys.entries()) {
    const at = formatPath(keys.slice(0, index));
    if (current.type !== 'object') {
      return { ok: false, code: 'type', at, key, available: [] };
    }
    const property = (current.properties ?? []).find(({ name }) => name === key);
    if (property === undefined) {
      if (current.additionalProperties === true) {
        return { ok: true, properties, open: true };
      }
      return { ok: false, code: 'unknown', at, key, available: (current.properties ?? []).map(({ name }) => name) };
    }
    properties.push(property);
    current = property.schema;
  }
  return { ok: true, properties, open: false };
}

/** Whether a value has every key of a path, each present and not null. */
export function isGiven(value: unknown, keys: readonly string[]): boolean {
  let current = value;
  for (const key of keys) {
    if (!isObject(current)) {
      return false;
    }
    current = current[key];
    if (current === undefined || current === null) {
      return false;
    }
  }
  return true;
}
