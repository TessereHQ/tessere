import type { Parameter } from './Operations';
import { isRecord } from './Pointer';

/** A parameter's value as the request gives it: text, texts, or for an object written over several keys, its keys' texts. */
export type RawValue = string | readonly string[] | Readonly<Record<string, string>>;

// Whether a parameter's raw value is a list: TypeScript doesn't narrow a
// readonly list with Array.isArray.
function isList(raw: RawValue): raw is readonly string[] {
  return Array.isArray(raw);
}

/** A parameter's value, decoded, or what is wrong with it. */
export type Decoded = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly text: string };

/** The schema a schema's `$ref`s lead to. Empty for one that leads nowhere. */
export function target(schema: unknown, resolve: (ref: string) => unknown): Record<string, unknown> {
  let current = schema;
  for (let hops = 0; hops < 32 && isRecord(current) && typeof current.$ref === 'string'; hops += 1) {
    current = resolve(current.$ref);
  }
  return isRecord(current) ? current : {};
}

/** The types a schema gives its values. Empty for a schema without `type`. */
export function typesOf(schema: Record<string, unknown>): string[] {
  return [schema.type].flat().filter((type): type is string => typeof type === 'string');
}

/** Whether a parameter's schema makes its value a list, an object, or one value. */
export function shapeOf(schema: Record<string, unknown>): 'array' | 'object' | 'value' {
  const types = typesOf(schema);
  if (types.includes('array') || (types.length === 0 && schema.items !== undefined)) {
    return 'array';
  }
  if (types.includes('object') || (types.length === 0 && schema.properties !== undefined)) {
    return 'object';
  }
  return 'value';
}

/**
 * The value a request gives for a parameter, before it is decoded:
 * undefined for one it doesn't give.
 *
 * @param given The path parameters, by the name the route gave each.
 * @param alias The name the route gave a path parameter.
 */
export function rawValueOf(
  parameter: Parameter,
  schema: unknown,
  resolve: (ref: string) => unknown,
  request: {
    readonly params: Readonly<Record<string, string>>;
    readonly query: Readonly<Record<string, string | string[]>>;
    readonly headers: Readonly<Record<string, string | string[]>>;
    readonly cookies: Readonly<Record<string, string>>;
  },
  alias?: string,
): RawValue | undefined {
  const { name } = parameter;
  switch (parameter.in) {
    case 'path':
      return request.params[alias ?? name];
    case 'header': {
      const value = request.headers[name.toLowerCase()];
      return Array.isArray(value) ? value.join(',') : value;
    }
    case 'cookie':
      return request.cookies[name];
    case 'query': {
      const shape = parameter.schema === undefined ? 'value' : shapeOf(target(schema, resolve));
      // An object written over several keys: as `name[key]` in a
      // deepObject, or as its own keys in an exploded form.
      if (
        shape === 'object' &&
        (parameter.style === 'deepObject' || (parameter.style === 'form' && parameter.explode))
      ) {
        const properties = target(schema, resolve).properties;
        const entries = Object.entries(request.query).flatMap(([key, value]): [string, string][] => {
          const text = [value].flat()[0] ?? '';
          if (parameter.style === 'deepObject') {
            const match = /^(.+)\[([^\]]*)\]$/.exec(key);
            return match?.[1] === name && match[2] !== undefined ? [[match[2], text]] : [];
          }
          return isRecord(properties) && Object.hasOwn(properties, key) ? [[key, text]] : [];
        });
        return entries.length === 0 ? undefined : Object.fromEntries(entries);
      }
      return request.query[name];
    }
  }
}

// The texts of a list or an object written in one text, by the delimiter of
// its style.
function split(text: string, delimiter: string): string[] {
  return text === '' ? [] : text.split(delimiter);
}

// An object from texts that alternate between keys and values.
function pairs(texts: readonly string[]): Record<string, string> {
  const object: Record<string, string> = {};
  for (let index = 0; index + 1 < texts.length; index += 2) {
    const key = texts[index];
    const value = texts[index + 1];
    if (key !== undefined && value !== undefined) {
      object[key] = value;
    }
  }
  return object;
}

// An object from texts of the form key=value.
function assignments(texts: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    texts.map((text) => {
      const at = text.indexOf('=');
      return at === -1 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
    }),
  );
}

// A parameter's text, decoded as its style writes a list, an object or a
// value, without converting the texts.
function decodeText(parameter: Parameter, text: string, shape: 'array' | 'object' | 'value'): unknown {
  const { style, explode, name } = parameter;
  let body = text;
  let delimiter = ',';
  if (style === 'label') {
    body = text.startsWith('.') ? text.slice(1) : text;
    delimiter = explode ? '.' : ',';
  } else if (style === 'matrix') {
    if (explode && shape === 'array') {
      return split(text, ';')
        .filter((part) => part !== '')
        .map((part) => (part.startsWith(`${name}=`) ? part.slice(name.length + 1) : part));
    }
    if (explode && shape === 'object') {
      return assignments(split(text, ';').filter((part) => part !== ''));
    }
    const prefix = `;${name}=`;
    body = text.startsWith(prefix) ? text.slice(prefix.length) : text;
  } else if (style === 'spaceDelimited') {
    delimiter = ' ';
  } else if (style === 'pipeDelimited') {
    delimiter = '|';
  }
  if (shape === 'array') {
    return split(body, delimiter);
  }
  if (shape === 'object') {
    const parts = split(body, delimiter);
    return explode ? assignments(parts) : pairs(parts);
  }
  return body;
}

/**
 * A parameter's value, decoded as its style says, and with its texts
 * converted to the types of its schema, such as `"2"` to `2` for an integer,
 * so that it can be checked against the schema.
 */
export function decode(
  parameter: Parameter,
  raw: RawValue,
  schema: unknown,
  resolve: (ref: string) => unknown,
): Decoded {
  if (parameter.mediaType !== undefined) {
    const text = typeof raw === 'string' ? raw : isList(raw) ? (raw[0] ?? '') : JSON.stringify(raw);
    if (!/^application\/(.+\+)?json$/.test(parameter.mediaType)) {
      return { ok: true, value: text };
    }
    try {
      return { ok: true, value: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, text: 'must be JSON' };
    }
  }
  const shape = shapeOf(target(schema, resolve));
  let value: unknown;
  if (typeof raw !== 'string' && !isList(raw)) {
    value = raw;
  } else if (isList(raw)) {
    // A key given more than once: the items of an exploded list, or else
    // each a part of it.
    value =
      shape === 'array'
        ? raw.flatMap((text) => {
            const decoded = decodeText(parameter, text, shape);
            return parameter.explode ? [text] : (decoded as string[]);
          })
        : decodeText(parameter, raw[0] ?? '', shape);
  } else {
    value =
      shape === 'array' && parameter.in === 'query' && parameter.explode && parameter.style === 'form'
        ? [raw]
        : decodeText(parameter, raw, shape);
  }
  return { ok: true, value: convert(schema, value, resolve, 0) };
}

/**
 * A value whose texts are converted to the types its schema gives them,
 * where the text is one of that type; others are left as they are, for the
 * check to refuse.
 */
export function convert(schema: unknown, value: unknown, resolve: (ref: string) => unknown, depth: number): unknown {
  if (depth > 32) {
    return value;
  }
  const described = target(schema, resolve);
  if (typeof value === 'string') {
    for (const type of typesOf(described)) {
      if (type === 'string') {
        return value;
      }
      if (type === 'integer' && /^-?(0|[1-9]\d*)$/.test(value)) {
        return Number(value);
      }
      if (type === 'number' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return Number(value);
      }
      if (type === 'boolean' && (value === 'true' || value === 'false')) {
        return value === 'true';
      }
      if (type === 'null' && (value === '' || value === 'null')) {
        return null;
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    const prefix = Array.isArray(described.prefixItems) ? described.prefixItems : [];
    return value.map((item, index) =>
      convert(index < prefix.length ? prefix[index] : described.items, item, resolve, depth + 1),
    );
  }
  if (isRecord(value)) {
    const properties = isRecord(described.properties) ? described.properties : {};
    const additional = isRecord(described.additionalProperties) ? described.additionalProperties : undefined;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        convert(Object.hasOwn(properties, key) ? properties[key] : additional, entry, resolve, depth + 1),
      ]),
    );
  }
  return value;
}

/** The cookies of a request, by name, from its `Cookie` header. */
export function cookiesOf(header: string | readonly string[] | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of [header ?? []].flat().join(';').split(';')) {
    const at = part.indexOf('=');
    if (at === -1) {
      continue;
    }
    const name = part.slice(0, at).trim();
    const text = part.slice(at + 1).trim();
    try {
      cookies[name] = decodeURIComponent(text);
    } catch {
      cookies[name] = text;
    }
  }
  return cookies;
}
