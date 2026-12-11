// XML Schema's simple types: the built-in ones, restrictions of them by
// facets, lists and unions, and how their texts become values and back
// (the proposal's section 14).
import { clark, NS, parseClark } from './Names';
import type { QName } from './Names';
import { isXmlText } from './Xml';

/** XML Schema's built-in simple types, by local name. */
export type Builtin =
  | 'anySimpleType'
  | 'anyAtomicType'
  | 'string'
  | 'normalizedString'
  | 'token'
  | 'language'
  | 'Name'
  | 'NCName'
  | 'ID'
  | 'IDREF'
  | 'ENTITY'
  | 'NMTOKEN'
  | 'anyURI'
  | 'NOTATION'
  | 'QName'
  | 'boolean'
  | 'decimal'
  | 'integer'
  | 'nonPositiveInteger'
  | 'negativeInteger'
  | 'long'
  | 'int'
  | 'short'
  | 'byte'
  | 'nonNegativeInteger'
  | 'unsignedLong'
  | 'unsignedInt'
  | 'unsignedShort'
  | 'unsignedByte'
  | 'positiveInteger'
  | 'float'
  | 'double'
  | 'duration'
  | 'yearMonthDuration'
  | 'dayTimeDuration'
  | 'dateTime'
  | 'dateTimeStamp'
  | 'time'
  | 'date'
  | 'gYearMonth'
  | 'gYear'
  | 'gMonthDay'
  | 'gDay'
  | 'gMonth'
  | 'hexBinary'
  | 'base64Binary';

export type WhiteSpace = 'preserve' | 'replace' | 'collapse';

/** The facets of a simple type, as its restrictions give them. */
export type Facets = {
  readonly enumeration?: readonly string[];
  /** Each restriction's patterns, any of which a text matches; a text matches one of each. */
  readonly patterns: readonly (readonly RegExp[])[];
  readonly length?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minInclusive?: string;
  readonly maxInclusive?: string;
  readonly minExclusive?: string;
  readonly maxExclusive?: string;
  readonly totalDigits?: number;
  readonly fractionDigits?: number;
  readonly whiteSpace: WhiteSpace;
};

/**
 * A simple type: an atomic one, a restriction of a built-in type, which
 * says what its values are; a list of an item type; or a union of member
 * types, tried in order.
 */
export type SimpleType = {
  readonly kind: 'simple';
  readonly name: QName | undefined;
  readonly base: SimpleType | undefined;
  readonly builtin: Builtin;
  readonly variety: 'atomic' | 'list' | 'union';
  readonly item: SimpleType | undefined;
  readonly members: readonly SimpleType[];
  readonly facets: Facets;
};

// Each built-in type, and the one it is derived from.
const DERIVATIONS: readonly (readonly [Builtin, Builtin | undefined])[] = [
  ['anySimpleType', undefined],
  ['anyAtomicType', 'anySimpleType'],
  ['string', 'anyAtomicType'],
  ['normalizedString', 'string'],
  ['token', 'normalizedString'],
  ['language', 'token'],
  ['Name', 'token'],
  ['NMTOKEN', 'token'],
  ['NCName', 'Name'],
  ['ID', 'NCName'],
  ['IDREF', 'NCName'],
  ['ENTITY', 'NCName'],
  ['anyURI', 'anyAtomicType'],
  ['NOTATION', 'anyAtomicType'],
  ['QName', 'anyAtomicType'],
  ['boolean', 'anyAtomicType'],
  ['decimal', 'anyAtomicType'],
  ['integer', 'decimal'],
  ['nonPositiveInteger', 'integer'],
  ['negativeInteger', 'nonPositiveInteger'],
  ['long', 'integer'],
  ['int', 'long'],
  ['short', 'int'],
  ['byte', 'short'],
  ['nonNegativeInteger', 'integer'],
  ['unsignedLong', 'nonNegativeInteger'],
  ['unsignedInt', 'unsignedLong'],
  ['unsignedShort', 'unsignedInt'],
  ['unsignedByte', 'unsignedShort'],
  ['positiveInteger', 'nonNegativeInteger'],
  ['float', 'anyAtomicType'],
  ['double', 'anyAtomicType'],
  ['duration', 'anyAtomicType'],
  ['yearMonthDuration', 'duration'],
  ['dayTimeDuration', 'duration'],
  ['dateTime', 'anyAtomicType'],
  ['dateTimeStamp', 'dateTime'],
  ['time', 'anyAtomicType'],
  ['date', 'anyAtomicType'],
  ['gYearMonth', 'anyAtomicType'],
  ['gYear', 'anyAtomicType'],
  ['gMonthDay', 'anyAtomicType'],
  ['gDay', 'anyAtomicType'],
  ['gMonth', 'anyAtomicType'],
  ['hexBinary', 'anyAtomicType'],
  ['base64Binary', 'anyAtomicType'],
];

const BUILTINS = new Map<string, SimpleType>();
for (const [builtin, base] of DERIVATIONS) {
  BUILTINS.set(builtin, {
    kind: 'simple',
    name: { ns: NS.xsd, local: builtin },
    base: base === undefined ? undefined : BUILTINS.get(base),
    builtin,
    variety: 'atomic',
    item: undefined,
    members: [],
    facets: {
      patterns: [],
      whiteSpace: builtin === 'string' ? 'preserve' : builtin === 'normalizedString' ? 'replace' : 'collapse',
    },
  });
}
for (const [list, item] of [
  ['IDREFS', 'IDREF'],
  ['ENTITIES', 'ENTITY'],
  ['NMTOKENS', 'NMTOKEN'],
] as const) {
  BUILTINS.set(list, { ...listOf(builtinType(item)), name: { ns: NS.xsd, local: list } });
}

/** A built-in simple type of XML Schema, by its local name. */
export function builtinType(local: string): SimpleType {
  const type = BUILTINS.get(local);
  if (type === undefined) {
    throw new Error(`${local} isn't a built-in type of XML Schema`);
  }
  return type;
}

/** Whether a name is of a built-in simple type of XML Schema. */
export function isBuiltinName(local: string): boolean {
  return BUILTINS.has(local);
}

/** A restriction of a simple type, by facets that add to its own. */
export function restrict(base: SimpleType, name: QName | undefined, facets: Partial<Facets>): SimpleType {
  const own = base.facets;
  return {
    ...base,
    name,
    base,
    facets: {
      ...own,
      ...facets,
      patterns: [...own.patterns, ...(facets.patterns ?? [])],
      whiteSpace: facets.whiteSpace ?? own.whiteSpace,
    },
  };
}

/** A list of an item type. */
export function listOf(item: SimpleType, name?: QName): SimpleType {
  return {
    kind: 'simple',
    name,
    base: BUILTINS.get('anySimpleType'),
    builtin: 'anySimpleType',
    variety: 'list',
    item,
    members: [],
    facets: { patterns: [], whiteSpace: 'collapse' },
  };
}

/** A union of member types. */
export function unionOf(members: readonly SimpleType[], name?: QName): SimpleType {
  return {
    kind: 'simple',
    name,
    base: BUILTINS.get('anySimpleType'),
    builtin: 'anySimpleType',
    variety: 'union',
    item: undefined,
    members,
    facets: { patterns: [], whiteSpace: 'collapse' },
  };
}

/** Whether a type is a type, or derived from it by restriction. */
export function derivesFrom(type: SimpleType, base: SimpleType): boolean {
  for (let current: SimpleType | undefined = type; current !== undefined; current = current.base) {
    if (
      current === base ||
      (current.name !== undefined && base.name !== undefined && sameQName(current.name, base.name))
    ) {
      return true;
    }
  }
  return false;
}

function sameQName(a: QName, b: QName): boolean {
  return a.ns === b.ns && a.local === b.local;
}

/** A type's name, as a problem names it: its local name, or the built-in type it restricts. */
export function describeType(type: SimpleType): string {
  if (type.variety === 'list') {
    return `list of ${describeType(type.item ?? builtinType('anySimpleType'))}`;
  }
  if (type.variety === 'union') {
    return 'union';
  }
  return type.name?.local ?? type.builtin;
}

/** A text with its whitespace as a type says: kept, replaced by spaces, or collapsed. */
export function normalizeWhiteSpace(text: string, whiteSpace: WhiteSpace): string {
  switch (whiteSpace) {
    case 'preserve':
      return text;
    case 'replace':
      return text.replace(/[\t\n\r]/g, ' ');
    case 'collapse':
      return text.replace(/[\t\n\r ]+/g, ' ').trim();
  }
}

const NUMBERS = new Set<Builtin>(['int', 'short', 'byte', 'unsignedInt', 'unsignedShort', 'unsignedByte']);
const INTEGERS = new Set<Builtin>([
  'integer',
  'nonPositiveInteger',
  'negativeInteger',
  'long',
  'nonNegativeInteger',
  'unsignedLong',
  'positiveInteger',
  ...NUMBERS,
]);

const RANGES: Partial<Record<Builtin, readonly [bigint | undefined, bigint | undefined]>> = {
  nonPositiveInteger: [undefined, 0n],
  negativeInteger: [undefined, -1n],
  long: [-(2n ** 63n), 2n ** 63n - 1n],
  int: [-(2n ** 31n), 2n ** 31n - 1n],
  short: [-32768n, 32767n],
  byte: [-128n, 127n],
  nonNegativeInteger: [0n, undefined],
  unsignedLong: [0n, 2n ** 64n - 1n],
  unsignedInt: [0n, 2n ** 32n - 1n],
  unsignedShort: [0n, 65535n],
  unsignedByte: [0n, 255n],
  positiveInteger: [1n, undefined],
};

const TZ = '(?:Z|[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00))';
const YEAR = '-?(?:[1-9]\\d{4,}|\\d{4})';
const MONTH = '(?:0[1-9]|1[0-2])';
const DAY = '(?:0[1-9]|[12]\\d|3[01])';
const TIME = '(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?|24:00:00(?:\\.0+)?)';
const DURATION = '-?P(?=\\d|T\\d)(?:\\d+Y)?(?:\\d+M)?(?:\\d+D)?(?:T(?=\\d)(?:\\d+H)?(?:\\d+M)?(?:\\d+(?:\\.\\d+)?S)?)?';

const LEXICAL: Partial<Record<Builtin, RegExp>> = {
  language: /^[a-zA-Z]{1,8}(?:-[a-zA-Z0-9]{1,8})*$/,
  Name: /^[\p{L}_:][\p{L}\p{N}\p{M}._:·‿⁀-]*$/u,
  NCName: /^[\p{L}_][\p{L}\p{N}\p{M}._·‿⁀-]*$/u,
  NMTOKEN: /^[\p{L}\p{N}\p{M}._:·‿⁀-]+$/u,
  boolean: /^(?:true|false|1|0)$/,
  decimal: /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/,
  integer: /^[+-]?\d+$/,
  float: /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+-]?INF|NaN)$/,
  duration: new RegExp(`^${DURATION}$`),
  yearMonthDuration: /^-?P(?=\d)(?:\d+Y)?(?:\d+M)?$/,
  dayTimeDuration: /^-?P(?=\d|T\d)(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/,
  dateTime: new RegExp(`^${YEAR}-${MONTH}-${DAY}T${TIME}${TZ}?$`),
  dateTimeStamp: new RegExp(`^${YEAR}-${MONTH}-${DAY}T${TIME}${TZ}$`),
  time: new RegExp(`^${TIME}${TZ}?$`),
  date: new RegExp(`^${YEAR}-${MONTH}-${DAY}${TZ}?$`),
  gYearMonth: new RegExp(`^${YEAR}-${MONTH}${TZ}?$`),
  gYear: new RegExp(`^${YEAR}${TZ}?$`),
  gMonthDay: new RegExp(`^--${MONTH}-${DAY}${TZ}?$`),
  gDay: new RegExp(`^---${DAY}${TZ}?$`),
  gMonth: new RegExp(`^--${MONTH}${TZ}?$`),
  hexBinary: /^(?:[0-9a-fA-F]{2})*$/,
  base64Binary: /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
};

// The built-in type whose lexical form a type's texts have, among those of LEXICAL.
function lexicalOf(builtin: Builtin): Builtin | undefined {
  for (let current: SimpleType | undefined = builtinType(builtin); current !== undefined; current = current.base) {
    if (LEXICAL[current.builtin] !== undefined) {
      return current.builtin;
    }
    if (current.builtin === 'double') {
      return 'float';
    }
  }
  return undefined;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// Whether a text is of a type's lexical form, and, for a date, its day is one its month has.
function isLexical(builtin: Builtin, text: string): boolean {
  const kind = lexicalOf(builtin);
  const pattern = kind === undefined ? undefined : LEXICAL[kind];
  if (pattern === undefined) {
    return true;
  }
  if (!pattern.test(text)) {
    return false;
  }
  if (kind === 'gMonthDay') {
    const [, month = '', day = ''] = /^--(\d{2})-(\d{2})/.exec(text) ?? [];
    return Number(day) <= (DAYS_IN_MONTH[Number(month) - 1] ?? 0);
  }
  if (kind === 'date' || kind === 'dateTime' || kind === 'dateTimeStamp') {
    const [, year = '', month = '', day = ''] = /^(-?\d+)-(\d{2})-(\d{2})/.exec(text) ?? [];
    const number = BigInt(year);
    const leap = number % 4n === 0n && (number % 100n !== 0n || number % 400n === 0n);
    const days = month === '02' && !leap ? 28 : (DAYS_IN_MONTH[Number(month) - 1] ?? 0);
    return Number(day) <= days;
  }
  return true;
}

/** How a text of a type becomes a value, or why it can't. */
export type SimpleRead =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly problem: string };

/** How a value becomes a text of a type, or why it can't. */
export type SimpleWrite =
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly problem: string };

/**
 * Reads a text of a simple type into its value: a text, a number, a
 * boolean, or a list, as section 14 says, after its whitespace is
 * normalized, and checks it against the type's facets.
 *
 * @param resolve Resolves a qualified name in the text, for `QName`.
 */
export function readSimple(type: SimpleType, text: string, resolve: (qname: string) => QName | undefined): SimpleRead {
  const lexical = normalizeWhiteSpace(text, type.facets.whiteSpace);
  switch (type.variety) {
    case 'list': {
      const item = type.item ?? builtinType('anySimpleType');
      const values: unknown[] = [];
      const items = lexical === '' ? [] : lexical.split(' ');
      for (const [index, part] of items.entries()) {
        const read = readSimple(item, part, resolve);
        if (!read.ok) {
          return { ok: false, problem: `item ${String(index + 1)} ${read.problem}` };
        }
        values.push(read.value);
      }
      const problem = checkFacets(type, lexical, items.length);
      return problem === undefined ? { ok: true, value: values } : { ok: false, problem };
    }
    case 'union': {
      for (const member of type.members) {
        const read = readSimple(member, text, resolve);
        if (read.ok) {
          const problem = checkFacets(type, lexical, undefined);
          return problem === undefined ? read : { ok: false, problem };
        }
      }
      return { ok: false, problem: `isn't a value of any of its union's types` };
    }
    case 'atomic':
      return readAtomic(type, lexical, resolve);
  }
}

function readAtomic(type: SimpleType, text: string, resolve: (qname: string) => QName | undefined): SimpleRead {
  const builtin = type.builtin;
  // Base64 may be broken into lines, as MIME breaks it.
  const lexical = builtin === 'base64Binary' ? text.replace(/\s+/g, '') : text;
  if (!isLexical(builtin, lexical)) {
    return { ok: false, problem: `isn't ${article(builtin)} ${builtin}` };
  }
  let value: unknown = lexical;
  let checked = lexical;
  if (builtin === 'boolean') {
    value = lexical === 'true' || lexical === '1';
  } else if (INTEGERS.has(builtin)) {
    const integer = BigInt(lexical);
    const range = rangeProblem(builtin, integer);
    if (range !== undefined) {
      return { ok: false, problem: range };
    }
    value = NUMBERS.has(builtin) ? Number(integer) : integer.toString();
  } else if (isFloat(builtin)) {
    value =
      lexical === 'NaN'
        ? 'NaN'
        : lexical.endsWith('INF')
          ? lexical.startsWith('-')
            ? '-INF'
            : 'INF'
          : Number(lexical);
  } else if (builtin === 'QName' || builtin === 'NOTATION') {
    const name = resolve(lexical);
    if (name === undefined) {
      return { ok: false, problem: `isn't a qualified name whose prefix is declared` };
    }
    value = clark(name);
    checked = value as string;
  }
  const problem = checkFacets(type, checked, undefined);
  return problem === undefined ? { ok: true, value } : { ok: false, problem };
}

/**
 * Writes a value of a simple type as its text: a text, a number, a boolean
 * or a list, as section 14 says, and a text where a number is taken, and
 * checks it against the type's facets.
 *
 * @param prefixOf Gives the prefix of a namespace, declared where the text
 *   goes, for `QName`.
 */
export function writeSimple(type: SimpleType, value: unknown, prefixOf: (ns: string) => string): SimpleWrite {
  switch (type.variety) {
    case 'list': {
      if (!Array.isArray(value)) {
        return { ok: false, problem: `must be a list, not ${describe(value)}` };
      }
      const item = type.item ?? builtinType('anySimpleType');
      const texts: string[] = [];
      for (const [index, entry] of (value as unknown[]).entries()) {
        const written = writeSimple(item, entry, prefixOf);
        if (!written.ok) {
          return { ok: false, problem: `[${String(index)}] ${written.problem}` };
        }
        if (/[\t\n\r ]/.test(written.text) || written.text === '') {
          return { ok: false, problem: `[${String(index)}] can't be in a list: it is empty or holds whitespace` };
        }
        texts.push(written.text);
      }
      const text = texts.join(' ');
      const problem = checkFacets(type, text, texts.length);
      return problem === undefined ? { ok: true, text } : { ok: false, problem };
    }
    case 'union': {
      for (const member of type.members) {
        const written = writeSimple(member, value, prefixOf);
        if (written.ok) {
          return written;
        }
      }
      return {
        ok: false,
        problem: `must be a value of one of its union's types, ${type.members.map(describeType).join(', ')}`,
      };
    }
    case 'atomic':
      return writeAtomic(type, value, prefixOf);
  }
}

function writeAtomic(type: SimpleType, value: unknown, prefixOf: (ns: string) => string): SimpleWrite {
  const builtin = type.builtin;
  let text: string;
  let checked: string;
  if (builtin === 'boolean') {
    if (typeof value !== 'boolean') {
      return { ok: false, problem: `must be true or false, not ${describe(value)}` };
    }
    text = String(value);
    checked = text;
  } else if (INTEGERS.has(builtin)) {
    let integer: bigint;
    if (typeof value === 'number' && Number.isSafeInteger(value)) {
      integer = BigInt(value);
    } else if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) {
      integer = BigInt(value.trim());
    } else if (typeof value === 'bigint') {
      integer = value;
    } else {
      return {
        ok: false,
        problem:
          typeof value === 'number' && Number.isInteger(value)
            ? `is too large for a number to hold exactly: give its digits in a text`
            : `must be a whole number, or one in a text, not ${describe(value)}`,
      };
    }
    const range = rangeProblem(builtin, integer);
    if (range !== undefined) {
      return { ok: false, problem: range };
    }
    text = integer.toString();
    checked = text;
  } else if (builtin === 'decimal') {
    if (typeof value === 'number' && Number.isFinite(value)) {
      text = decimalText(value);
    } else if (typeof value === 'string' && (LEXICAL.decimal?.test(value.trim()) ?? false)) {
      text = value.trim();
    } else {
      return {
        ok: false,
        problem: `must be a decimal number, or one in a text, such as "12.50", not ${describe(value)}`,
      };
    }
    checked = text;
  } else if (isFloat(builtin)) {
    if (typeof value === 'number') {
      text = Number.isNaN(value) ? 'NaN' : value === Infinity ? 'INF' : value === -Infinity ? '-INF' : String(value);
    } else if (typeof value === 'string' && (LEXICAL.float?.test(value.trim()) ?? false)) {
      text = value.trim().replace(/^\+INF$/, 'INF');
    } else {
      return { ok: false, problem: `must be a number, or "NaN", "INF" or "-INF", not ${describe(value)}` };
    }
    checked = text;
  } else if (builtin === 'QName' || builtin === 'NOTATION') {
    if (typeof value !== 'string' || !/^(?:\{[^}]*\})?[^\s{}:]+$/.test(value)) {
      return { ok: false, problem: `must be a qualified name in a text, {namespace}local, not ${describe(value)}` };
    }
    const name = parseClark(value);
    text = name.ns === '' ? name.local : `${prefixOf(name.ns)}:${name.local}`;
    checked = clark(name);
  } else {
    if (typeof value !== 'string') {
      return { ok: false, problem: `must be a text, not ${describe(value)}` };
    }
    if (!isXmlText(value)) {
      return { ok: false, problem: `holds a character that XML can't hold` };
    }
    text = builtin === 'base64Binary' ? value.replace(/\s+/g, '') : value;
    checked = normalizeWhiteSpace(text, type.facets.whiteSpace);
    if (!isLexical(builtin, checked)) {
      return { ok: false, problem: `must be ${article(builtin)} ${builtin}${EXAMPLES[builtin] ?? ''}` };
    }
  }
  const problem = checkFacets(type, checked, undefined);
  return problem === undefined ? { ok: true, text } : { ok: false, problem };
}

const EXAMPLES: Partial<Record<Builtin, string>> = {
  dateTime: ', such as "2026-12-06T10:00:00Z"',
  dateTimeStamp: ', such as "2026-12-06T10:00:00Z"',
  date: ', such as "2026-12-06"',
  time: ', such as "10:00:00"',
  duration: ', such as "P1DT2H"',
  gYearMonth: ', such as "2026-12"',
  gYear: ', such as "2026"',
  base64Binary: ', in Base64',
  hexBinary: ', in hex',
};

function isFloat(builtin: Builtin): boolean {
  return builtin === 'float' || builtin === 'double';
}

function article(word: string): string {
  return /^[aeiouAEIOU]/.test(word) ? 'an' : 'a';
}

function rangeProblem(builtin: Builtin, integer: bigint): string | undefined {
  for (let current: SimpleType | undefined = builtinType(builtin); current !== undefined; current = current.base) {
    const range = RANGES[current.builtin];
    if (range !== undefined) {
      const [least, most] = range;
      if ((least !== undefined && integer < least) || (most !== undefined && integer > most)) {
        const bounds =
          least === undefined
            ? `${String(most)} or less`
            : most === undefined
              ? `${least.toString()} or more`
              : `${least.toString()} to ${most.toString()}`;
        return `is out of the range of ${builtin}, ${bounds}`;
      }
      return undefined;
    }
  }
  return undefined;
}

// A number as a decimal's text, without an exponent.
function decimalText(value: number): string {
  const text = String(value);
  if (!/e/i.test(text)) {
    return text;
  }
  return Number.isInteger(value) ? BigInt(value).toString() : value.toFixed(20).replace(/\.?0+$/, '');
}

function isDecimalType(type: SimpleType): boolean {
  return type.builtin === 'decimal' || INTEGERS.has(type.builtin);
}

// The first facet a lexical value breaks, as a phrase, or undefined.
function checkFacets(type: SimpleType, lexical: string, items: number | undefined): string | undefined {
  const facets = type.facets;
  if (facets.enumeration !== undefined && !facets.enumeration.some((value) => sameValue(type, value, lexical))) {
    return `isn't one of the values its type allows`;
  }
  for (const alternatives of facets.patterns) {
    if (!alternatives.some((pattern) => pattern.test(lexical))) {
      return `doesn't match the pattern of its type`;
    }
  }
  const length = items ?? lengthOf(type, lexical);
  if (length !== undefined) {
    const unit =
      items !== undefined
        ? 'items'
        : type.builtin === 'hexBinary' || type.builtin === 'base64Binary'
          ? 'bytes'
          : 'characters';
    if (facets.length !== undefined && length !== facets.length) {
      return `is ${String(length)} ${unit} long, where its type needs ${String(facets.length)}`;
    }
    if (facets.minLength !== undefined && length < facets.minLength) {
      return `is shorter than ${String(facets.minLength)} ${unit}`;
    }
    if (facets.maxLength !== undefined && length > facets.maxLength) {
      return `is longer than ${String(facets.maxLength)} ${unit}`;
    }
  }
  if (type.variety === 'atomic') {
    const compare = isDecimalType(type) ? compareDecimals : isFloat(type.builtin) ? compareFloats : undefined;
    if (compare !== undefined) {
      if (facets.minInclusive !== undefined && compare(lexical, facets.minInclusive) < 0) {
        return `is less than ${facets.minInclusive}, its type's least`;
      }
      if (facets.minExclusive !== undefined && compare(lexical, facets.minExclusive) <= 0) {
        return `is ${facets.minExclusive} or less, where its type needs more`;
      }
      if (facets.maxInclusive !== undefined && compare(lexical, facets.maxInclusive) > 0) {
        return `is more than ${facets.maxInclusive}, its type's most`;
      }
      if (facets.maxExclusive !== undefined && compare(lexical, facets.maxExclusive) >= 0) {
        return `is ${facets.maxExclusive} or more, where its type needs less`;
      }
    }
    if (isDecimalType(type) && (facets.totalDigits !== undefined || facets.fractionDigits !== undefined)) {
      const [whole = '', fraction = ''] = lexical.replace(/^[+-]/, '').split('.');
      const integerDigits = whole.replace(/^0+/, '');
      const fractionDigits = withoutTrailingZeros(fraction);
      if (facets.fractionDigits !== undefined && fractionDigits.length > facets.fractionDigits) {
        return `has more than ${String(facets.fractionDigits)} digits after its point`;
      }
      if (facets.totalDigits !== undefined && integerDigits.length + fractionDigits.length > facets.totalDigits) {
        return `has more than ${String(facets.totalDigits)} digits`;
      }
    }
  }
  return undefined;
}

// The digits of a fraction without the zeros it ends with. Trimmed with a
// loop, since /0+$/ takes time quadratic in a run of zeros that isn't at the
// end, which a request's value can hold.
function withoutTrailingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === '0') {
    end -= 1;
  }
  return digits.slice(0, end);
}

function lengthOf(type: SimpleType, lexical: string): number | undefined {
  if (type.variety !== 'atomic' || type.builtin === 'QName' || type.builtin === 'NOTATION') {
    return undefined;
  }
  if (type.builtin === 'hexBinary') {
    return lexical.length / 2;
  }
  if (type.builtin === 'base64Binary') {
    return Buffer.from(lexical, 'base64').byteLength;
  }
  // XML Schema counts a text's characters, Unicode's code points.
  return Array.from(lexical).length;
}

function sameValue(type: SimpleType, enumerated: string, lexical: string): boolean {
  if (type.variety === 'atomic' && isDecimalType(type)) {
    return LEXICAL.decimal?.test(enumerated) === true && compareDecimals(enumerated, lexical) === 0;
  }
  if (type.variety === 'atomic' && isFloat(type.builtin)) {
    return compareFloats(enumerated, lexical) === 0;
  }
  return normalizeWhiteSpace(enumerated, type.facets.whiteSpace) === lexical;
}

/** Compares two decimal numbers in texts, exactly: negative if the first is less, 0 if they are equal. */
export function compareDecimals(a: string, b: string): number {
  const [aWhole, aFraction] = splitDecimal(a);
  const [bWhole, bFraction] = splitDecimal(b);
  const digits = Math.max(aFraction.length, bFraction.length);
  const scaled = (whole: bigint, fraction: string, negative: boolean): bigint => {
    const magnitude = whole * 10n ** BigInt(digits) + BigInt(fraction.padEnd(digits, '0') || '0');
    return negative ? -magnitude : magnitude;
  };
  const left = scaled(aWhole, aFraction, a.trim().startsWith('-'));
  const right = scaled(bWhole, bFraction, b.trim().startsWith('-'));
  return left < right ? -1 : left > right ? 1 : 0;
}

function splitDecimal(text: string): [bigint, string] {
  const [whole = '', fraction = ''] = text.trim().replace(/^[+-]/, '').split('.');
  return [BigInt(whole === '' ? '0' : whole), fraction];
}

function compareFloats(a: string, b: string): number {
  const number = (text: string): number =>
    text === 'INF' || text === '+INF' ? Infinity : text === '-INF' ? -Infinity : Number(text);
  const left = number(a);
  const right = number(b);
  return left < right ? -1 : left > right ? 1 : left === right ? 0 : NaN;
}

/** How a value is described in a problem: `a text`, `a list`, `null`. */
export function describe(value: unknown): string {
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

/**
 * Translates a regular expression of XML Schema, as a `pattern` facet gives
 * it, into one of JavaScript's, which matches a whole text, or gives
 * undefined for one it can't translate, such as one with a character class
 * subtraction or a Unicode block.
 */
export function translatePattern(pattern: string): RegExp | undefined {
  let out = '';
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i] ?? '';
    if (char === '\\') {
      const next = pattern[i + 1];
      if (next === undefined) {
        return undefined;
      }
      i += 1;
      if (next === 'p' || next === 'P') {
        const end = pattern.indexOf('}', i);
        const name = end < 0 ? '' : pattern.slice(i + 2, end);
        if (end < 0 || name.startsWith('Is')) {
          return undefined;
        }
        out += `\\${next}{${name}}`;
        i = end;
        continue;
      }
      const escape = inClass ? CLASS_ESCAPES[next] : ESCAPES[next];
      if (escape !== undefined) {
        out += escape;
      } else if (next === '-' && !inClass) {
        out += '-';
      } else if ('nrt\\|.?*+(){}-[]^$'.includes(next)) {
        out += `\\${next}`;
      } else {
        return undefined;
      }
      continue;
    }
    if (inClass) {
      if (char === '[') {
        return undefined;
      }
      if (char === '-' && pattern[i + 1] === '[') {
        return undefined;
      }
      if (char === ']') {
        inClass = false;
      }
      out += char === '/' ? '\\/' : char;
      continue;
    }
    if (char === '[') {
      inClass = true;
      out += char;
      if (pattern[i + 1] === '^') {
        out += '^';
        i += 1;
      }
      continue;
    }
    out += char === '^' || char === '$' ? `\\${char}` : char;
  }
  try {
    return new RegExp(`^(?:${out})$`, 'u');
  } catch {
    return undefined;
  }
}

const NAME_START = '_:\\p{L}';
const NAME_CHAR = '\\-._:\\p{L}\\p{N}\\p{M}\\u00B7\\u203F\\u2040';
const ESCAPES: Record<string, string> = {
  d: '\\p{Nd}',
  D: '\\P{Nd}',
  s: '[ \\t\\n\\r]',
  S: '[^ \\t\\n\\r]',
  w: '[^\\p{P}\\p{Z}\\p{C}]',
  W: '[\\p{P}\\p{Z}\\p{C}]',
  i: `[${NAME_START}]`,
  I: `[^${NAME_START}]`,
  c: `[${NAME_CHAR}]`,
  C: `[^${NAME_CHAR}]`,
};
const CLASS_ESCAPES: Record<string, string> = {
  d: '\\p{Nd}',
  s: ' \\t\\n\\r',
  i: NAME_START,
  c: NAME_CHAR,
};
