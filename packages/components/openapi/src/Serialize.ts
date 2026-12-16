import { typeNoun } from '@tessere/schema';
import type { SchemaType } from '@tessere/schema';
import { isJson, mediaKey } from './Check';
import type { Found } from './Explain';
import type { Encoding, Parameter } from './Operations';
import { shapeOf, target, typesOf } from './Parameters';
import type { RawValue } from './Parameters';
import { isRecord } from './Pointer';

/**
 * A parameter's value as a request carries it, which is what `decode` reads
 * back; or why its style can't carry the value.
 */
export type Encoded =
  /**
   * `raw` is undefined for a value that isn't written at all, such as a list
   * without items whose items each have a key of their own. Only a query
   * parameter's is ever several texts, or an object's keys' texts.
   */
  | { readonly ok: true; readonly raw?: RawValue | undefined }
  /**
   * `code` is `type` for a value of another shape than its schema's, and
   * `style` for one the parameter's style has no way to write. `text` ends a
   * sentence that the parameter's name begins.
   */
  | { readonly ok: false; readonly code: 'type' | 'style'; readonly text: string };

// The characters between a parameter's parts, which a part can't hold
// itself: a server would read it as two.
type Marks = { readonly between: string; readonly others?: readonly string[] };

function fail(code: 'type' | 'style', text: string): Encoded {
  return { ok: false, code, text };
}

function nouns(types: readonly string[]): string {
  return types.map((type) => (type === 'null' ? 'null' : typeNoun(type as SchemaType))).join(' or ');
}

// A value that isn't a list or an object, as text. Null is the empty text,
// which `convert` reads as null where the schema allows it, and which
// `nullRefused` keeps from a schema that doesn't.
function textOf(value: unknown): string | undefined {
  if (value === null) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return undefined;
}

// Whether a schema may allow null: its `type`, `enum` and `const` don't
// rule it out, nor do all the branches of its `anyOf` or `oneOf`, or one of
// its `allOf`. OpenAPI 3.0's `nullable` is already a type of `null` here.
function allowsNull(schema: unknown, resolve: (ref: string) => unknown, depth: number): boolean {
  if (depth > 32) {
    return true;
  }
  const described = target(schema, resolve);
  const types = typesOf(described);
  if (types.length > 0 && !types.includes('null')) {
    return false;
  }
  if (Array.isArray(described.enum) && !described.enum.includes(null)) {
    return false;
  }
  if (Object.hasOwn(described, 'const') && described.const !== null) {
    return false;
  }
  const allows = (branch: unknown) => allowsNull(branch, resolve, depth + 1);
  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = described[key];
    if (Array.isArray(branches) && !branches.some(allows)) {
      return false;
    }
  }
  return !Array.isArray(described.allOf) || described.allOf.every(allows);
}

// Why a schema refuses null, which would otherwise be sent as the empty text
// that a string takes: undefined for one that allows it, and for none.
function nullRefused(schema: unknown, resolve: (ref: string) => unknown): string | undefined {
  if (schema === undefined || allowsNull(schema, resolve, 0)) {
    return undefined;
  }
  const types = typesOf(target(schema, resolve));
  // Types that allow null leave it to `enum`, `const` or a branch to refuse.
  return types.length > 0 && !types.includes('null') ? `must be ${nouns(types)}` : 'must not be null';
}

// The texts of a list's items, or of an object's values, by key: undefined
// if one of them is itself a list or an object, which no style writes.
function textsOf(values: readonly unknown[]): string[] | undefined {
  const texts = values.map(textOf);
  return texts.every((text) => text !== undefined) ? texts : undefined;
}

// The first of the marks that a part holds.
function markIn(parts: readonly string[], marks: Marks): string | undefined {
  return [marks.between, ...(marks.others ?? [])].find((mark) => parts.some((part) => part.includes(mark)));
}

function unwritable(mark: string): Encoded {
  return fail('style', `has a value with '${mark}' in it, which its style separates values with`);
}

// The text between the parts of a list or an object written as one text.
function delimiterOf(parameter: Parameter): string {
  switch (parameter.style) {
    case 'label':
      return parameter.explode ? '.' : ',';
    case 'spaceDelimited':
      return ' ';
    case 'pipeDelimited':
      return '|';
    default:
      return ',';
  }
}

function encodeList(
  parameter: Parameter,
  items: readonly unknown[],
  described: Readonly<Record<string, unknown>>,
  resolve: (ref: string) => unknown,
): Encoded {
  const texts = textsOf(items);
  if (texts === undefined) {
    return fail('type', 'must be a list of single values');
  }
  const prefix = Array.isArray(described.prefixItems) ? described.prefixItems : [];
  for (const [index, item] of items.entries()) {
    const refusal =
      item === null ? nullRefused(index < prefix.length ? prefix[index] : described.items, resolve) : undefined;
    if (refusal !== undefined) {
      return fail('type', `has a null item, which ${refusal}`);
    }
  }
  const { name, style, explode } = parameter;
  // Each item under the parameter's own key.
  if (parameter.in === 'query' && style === 'form' && explode) {
    return texts.length === 0 ? { ok: true } : { ok: true, raw: texts };
  }
  if (style === 'matrix' && explode) {
    const mark = markIn(texts, { between: ';' });
    return mark === undefined ? { ok: true, raw: texts.map((text) => `;${name}=${text}`).join('') } : unwritable(mark);
  }
  const between = delimiterOf(parameter);
  const mark = markIn(texts, { between });
  if (mark !== undefined) {
    return unwritable(mark);
  }
  const joined = texts.join(between);
  return { ok: true, raw: style === 'matrix' ? `;${name}=${joined}` : style === 'label' ? `.${joined}` : joined };
}

function encodeObject(
  parameter: Parameter,
  value: Readonly<Record<string, unknown>>,
  described: Readonly<Record<string, unknown>>,
  resolve: (ref: string) => unknown,
): Encoded {
  // A property that is undefined is one the object doesn't have.
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
  const keys = entries.map(([key]) => key);
  const texts = textsOf(entries.map(([, entry]) => entry));
  if (texts === undefined) {
    return fail('type', 'must be an object of single values');
  }
  const properties = isRecord(described.properties) ? described.properties : {};
  const additional = isRecord(described.additionalProperties) ? described.additionalProperties : undefined;
  for (const [key, entry] of entries) {
    const refusal =
      entry === null ? nullRefused(Object.hasOwn(properties, key) ? properties[key] : additional, resolve) : undefined;
    if (refusal !== undefined) {
      return fail('type', `has null for '${key}', which ${refusal}`);
    }
  }
  const { name, style, explode } = parameter;
  // Each property under a key of its own: `name[key]`, or the key itself,
  // which a server only reads for the properties the schema declares.
  if (parameter.in === 'query' && (style === 'deepObject' || (style === 'form' && explode))) {
    if (style === 'form') {
      const declared = isRecord(described.properties) ? described.properties : {};
      const unknown = keys.find((key) => !Object.hasOwn(declared, key));
      if (unknown !== undefined) {
        return fail(
          'style',
          `has the property '${unknown}', which its schema doesn't declare and its style can't carry`,
        );
      }
    }
    return keys.length === 0
      ? { ok: true }
      : { ok: true, raw: Object.fromEntries(keys.map((key, index) => [key, texts[index] ?? ''])) };
  }
  if (style === 'matrix' && explode) {
    const mark = markIn([...keys, ...texts], { between: ';', others: ['='] });
    return mark === undefined
      ? { ok: true, raw: keys.map((key, index) => `;${key}=${texts[index] ?? ''}`).join('') }
      : unwritable(mark);
  }
  const between = delimiterOf(parameter);
  const mark = markIn([...keys, ...texts], { between, others: explode ? ['='] : [] });
  if (mark !== undefined) {
    return unwritable(mark);
  }
  const joined = keys
    .map((key, index) => (explode ? `${key}=${texts[index] ?? ''}` : `${key}${between}${texts[index] ?? ''}`))
    .join(between);
  return { ok: true, raw: style === 'matrix' ? `;${name}=${joined}` : style === 'label' ? `.${joined}` : joined };
}

// What is wrong with the text a parameter is written as, for its place in a
// request. A path parameter that is empty would leave its segment out, and
// one that is `.` or `..` would be read as a step in the path, not as a
// value, also when it is percent-encoded. A header can't hold a line break.
function refused(parameter: Parameter, raw: RawValue | undefined): Encoded | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  if (parameter.in === 'path' && raw === '') {
    return fail('style', 'must not be empty');
  }
  if (parameter.in === 'path' && (raw === '.' || raw === '..')) {
    return fail('style', "must not be '.' or '..'");
  }
  if (parameter.in === 'header' && /[\r\n\0]/.test(raw)) {
    return fail('style', 'must not have a line break in it');
  }
  return undefined;
}

/**
 * Writes a parameter's value as its style and explode say: what `decode`
 * reads, the other way around. The value must have the shape its schema
 * gives it, a list, an object or a single value, whose texts are then for
 * the check to judge, as a server would. A null, written as the empty text,
 * is refused where its schema doesn't allow null, since the check would take
 * that text for a string.
 *
 * @param value The value, as JSON data. Undefined for a parameter that is
 *   left out.
 */
export function encode(
  parameter: Parameter,
  value: unknown,
  schema: unknown,
  resolve: (ref: string) => unknown,
): Encoded {
  if (value === undefined) {
    return { ok: true };
  }
  let encoded: Encoded;
  if (parameter.mediaType !== undefined) {
    // A parameter given with `content`: JSON, or else text.
    if (/^application\/(.+\+)?json$/.test(parameter.mediaType)) {
      encoded = { ok: true, raw: JSON.stringify(value) };
    } else {
      encoded = typeof value === 'string' ? { ok: true, raw: value } : fail('type', 'must be a string');
    }
  } else {
    const described = target(schema, resolve);
    const shape = shapeOf(described);
    const types = typesOf(described);
    const text = textOf(value);
    const refusal = value === null ? nullRefused(described, resolve) : undefined;
    if (value === null && shape !== 'value' && refusal === undefined) {
      // Its schema allows null, which no style writes for a list or an object.
      encoded = fail(
        'style',
        `is null, which can't be written for ${shape === 'array' ? 'a list' : 'an object'}: leave it out instead`,
      );
    } else if (shape === 'array' && !Array.isArray(value)) {
      encoded = fail('type', 'must be a list');
    } else if (shape === 'object' && !isRecord(value)) {
      encoded = fail('type', 'must be an object');
    } else if (shape === 'value' && types.length > 0 && text === undefined) {
      encoded = fail('type', `must be ${nouns(types)}`);
    } else if (refusal !== undefined) {
      encoded = fail('type', refusal);
    } else if (Array.isArray(value)) {
      encoded = encodeList(parameter, value, described, resolve);
    } else if (isRecord(value)) {
      encoded = encodeObject(parameter, value, described, resolve);
    } else if (text === undefined) {
      encoded = fail('type', 'must be a single value, a list or an object');
    } else {
      const { name, style } = parameter;
      encoded = { ok: true, raw: style === 'matrix' ? `;${name}=${text}` : style === 'label' ? `.${text}` : text };
    }
  }
  return (encoded.ok ? refused(parameter, encoded.raw) : undefined) ?? encoded;
}

/**
 * A form body as the text it is sent as, or what keeps each of its
 * properties from being written, as `errorsOf` takes it for the body.
 */
export type EncodedForm =
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly found: readonly Found[] };

// Whether a value is a list or an object that holds a list or an object,
// which no style writes.
function isNested(value: unknown): boolean {
  const inside = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
  return inside.some((entry) => Array.isArray(entry) || isRecord(entry));
}

// A schema with the properties and `additionalProperties` of its `allOf`,
// `anyOf` and `oneOf` gathered into its own, through their `$ref`s, so that a
// property that any of them declares is declared: what a form and the
// objects in it are written by. The rest of the schema is kept as it is.
function gathered(schema: unknown, resolve: (ref: string) => unknown, depth = 0): Record<string, unknown> {
  const described = target(schema, resolve);
  const parts = (['allOf', 'anyOf', 'oneOf'] as const).flatMap((key) => {
    const branches = described[key];
    return depth < 32 && Array.isArray(branches) ? branches.map((branch) => gathered(branch, resolve, depth + 1)) : [];
  });
  if (parts.length === 0) {
    return described;
  }
  const properties = Object.assign(
    {},
    ...[...parts, described].map((part) => (isRecord(part.properties) ? part.properties : {})),
  ) as Record<string, unknown>;
  const additional = [described, ...parts].map((part) => part.additionalProperties).find(isRecord);
  return { ...described, properties, ...(additional === undefined ? {} : { additionalProperties: additional }) };
}

/**
 * Writes a body as `application/x-www-form-urlencoded`, as OpenAPI says:
 * each property is a query parameter of its name, written as the media
 * type's `encoding` gives it, by default with the style `form`, exploded.
 * One whose encoding gives a JSON `contentType`, and no `style` or
 * `explode`, is written as JSON. A list or an object inside a property is
 * written only as JSON, and is otherwise refused with the code `style`, as is
 * whatever else its style can't carry.
 *
 * @param value The body, as JSON data, already checked against its schema.
 * @param encoding The media type's `encoding`, by property.
 */
export function encodeForm(
  value: unknown,
  schema: unknown,
  encoding: Readonly<Record<string, Encoding>> | undefined,
  resolve: (ref: string) => unknown,
): EncodedForm {
  if (!isRecord(value)) {
    return {
      ok: false,
      found: [
        { keys: [], code: 'type', text: 'must be an object, for the media type application/x-www-form-urlencoded' },
      ],
    };
  }
  const described = gathered(schema, resolve);
  const properties = isRecord(described.properties) ? described.properties : {};
  const additional = isRecord(described.additionalProperties) ? described.additionalProperties : undefined;
  const pairs: [string, string][] = [];
  const found: Found[] = [];
  // The property that wrote each key, since an exploded object writes its
  // own keys, which a server can't tell from another property's.
  const writers = new Map<string, string>();
  for (const [name, entry] of Object.entries(value)) {
    const own = (encoding !== undefined && Object.hasOwn(encoding, name) ? encoding[name] : undefined) ?? {};
    const styled = own.style !== undefined || own.explode !== undefined;
    const json = !styled && (own.contentType ?? '').split(',').map(mediaKey).some(isJson);
    const style = own.style ?? 'form';
    const parameter: Parameter = {
      name,
      in: 'query',
      required: false,
      style,
      explode: own.explode ?? style === 'form',
      ...(json ? { mediaType: 'application/json' } : {}),
    };
    if (!json && isNested(entry)) {
      found.push({
        keys: [name],
        code: 'style',
        text: 'has a list or an object inside it, which a form only carries as JSON, where its encoding gives it the contentType application/json',
      });
      continue;
    }
    const propertySchema = Object.hasOwn(properties, name) ? properties[name] : additional;
    const encoded = encode(
      parameter,
      entry,
      propertySchema === undefined ? undefined : gathered(propertySchema, resolve),
      resolve,
    );
    if (!encoded.ok) {
      found.push({ keys: [name], code: encoded.code, text: encoded.text });
      continue;
    }
    const written = encoded.raw === undefined ? [] : queryPairs(parameter, encoded.raw);
    const taken = written
      .map(([key]) => [key, writers.get(key)] as const)
      .find(([, by]) => by !== undefined && by !== name);
    if (taken !== undefined) {
      found.push({
        keys: [name],
        code: 'style',
        text: `writes the key '${taken[0]}', which '${taken[1]}' writes too, so a server would read them as one`,
      });
      continue;
    }
    written.forEach(([key]) => writers.set(key, name));
    pairs.push(...written);
  }
  return found.length > 0 ? { ok: false, found } : { ok: true, text: new URLSearchParams(pairs).toString() };
}

/**
 * The keys and texts a query parameter is written as, in order, before they
 * are percent-encoded: a key repeats for a list whose items each have it,
 * and an object's properties have keys of their own.
 */
export function queryPairs(parameter: Parameter, raw: RawValue): [string, string][] {
  if (typeof raw === 'string') {
    return [[parameter.name, raw]];
  }
  if (Array.isArray(raw)) {
    return (raw as readonly string[]).map((text) => [parameter.name, text]);
  }
  return Object.entries(raw as Readonly<Record<string, string>>).map(([key, text]) => [
    parameter.style === 'deepObject' ? `${parameter.name}[${key}]` : key,
    text,
  ]);
}

/**
 * A path as a request has it: the document's, with each `{name}` replaced by
 * its parameter's text, percent-encoded as a whole, so that a value can't
 * add a segment. A name without a text is left as it is written.
 */
export function expandPath(template: string, texts: Readonly<Record<string, string>>): string {
  return template.replace(/\{([^{}]*)\}/g, (written, name: string) => {
    const text = Object.hasOwn(texts, name) ? texts[name] : undefined;
    return text === undefined ? written : encodeURIComponent(text);
  });
}

/** The names of the parameters a path has, in the order it writes them. */
export function pathNames(template: string): string[] {
  return [...template.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1] ?? '');
}

/** The value of a `Cookie` header for cookies by name, which `cookiesOf` reads back. */
export function cookieHeader(cookies: readonly (readonly [string, string])[]): string {
  return cookies.map(([name, text]) => `${name}=${encodeURIComponent(text)}`).join('; ');
}
