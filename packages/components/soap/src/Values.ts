// Messages as values (the proposal's section 14): `XmlType` reads an element
// into a value as its schema's types say, and writes a value back into an
// element, giving every problem with its path.
import { XmlError } from './Errors';
import { clark, NS, parseClark } from './Names';
import type { QName } from './Names';
import { isDerivedFrom } from './Schema';
import type { ComplexType, ElementDecl, ElementParticle, Particle, SchemaSet, TypeDef, Wildcard } from './Schema';
import { describe, readSimple, writeSimple } from './Types';
import type { SimpleType } from './Types';
import {
  attributeOf,
  childElements,
  hasText,
  hoistNamespaces,
  readXmlFragment,
  resolveQName,
  textOf,
  writeXmlNodes,
  xmlAttribute,
  xmlElement,
  xmlText,
} from './Xml';
import type { XmlAttribute, XmlElement, XmlNode } from './Xml';

/** How an element is read: strictly, refusing what its type doesn't declare, or leniently, leaving it out. */
export type ReadOptions = {
  /** Whether an element or attribute the type doesn't declare is a problem, rather than left out. */
  readonly strict: boolean;
  /** Where the element is, for problems: its path, such as `PlaceOrder`, by default its local name. */
  readonly path?: string;
};

/** What reading an element gave: its value, what was wrong, and, when lenient, the paths of what was left out. */
export type ReadResult = {
  readonly value: unknown;
  readonly problems: readonly string[];
  readonly ignored: readonly string[];
};

/** What writing a value gave: its element, or what was wrong. */
export type WriteResult = {
  readonly element: XmlElement | undefined;
  readonly problems: readonly string[];
};

/** How a value is written. */
export type WriteOptions = {
  /** Where the value is, for problems, as an expression reads it, such as `body.item[1]`. */
  readonly path?: string;
  /** The prefixes of the namespaces, shared by the elements of one message. */
  readonly prefixes?: Prefixes;
};

/** The prefixes of the namespaces of a message: `ns1`, `ns2`, …, and `xsi`. */
export class Prefixes {
  private readonly byNamespace = new Map<string, string>([
    [NS.xsi, 'xsi'],
    [NS.xml, 'xml'],
  ]);

  constructor(known: Record<string, string> = {}) {
    for (const [prefix, ns] of Object.entries(known)) {
      this.byNamespace.set(ns, prefix);
    }
  }

  /** The prefix of a namespace, `''` for no namespace. */
  of(ns: string): string {
    if (ns === '') {
      return '';
    }
    let prefix = this.byNamespace.get(ns);
    if (prefix === undefined) {
      prefix = `ns${String(this.byNamespace.size - 1)}`;
      this.byNamespace.set(ns, prefix);
    }
    return prefix;
  }
}

/**
 * The type of an element, as its schema declares it, which reads such an
 * element into a value, and writes a value into one.
 */
export class XmlType {
  constructor(
    private readonly schemas: SchemaSet,
    private readonly decl: ElementDecl,
  ) {}

  /** The element's name. */
  get name(): QName {
    return this.decl.name;
  }

  /** Reads an element into a value, with every problem, each with its path. */
  read(element: XmlElement, options: ReadOptions): ReadResult {
    const state: ReadState = { schemas: this.schemas, strict: options.strict, problems: [], ignored: [] };
    const path = options.path ?? element.local;
    if (element.ns !== this.decl.name.ns || element.local !== this.decl.name.local) {
      state.problems.push(`${path}: is ${clark(element)}, where ${clark(this.decl.name)} is expected`);
      return { value: undefined, problems: state.problems, ignored: [] };
    }
    const value = readElement(this.decl, element, path, state);
    return { value, problems: state.problems, ignored: state.ignored };
  }

  /** Writes a value as the element, with every problem, each with its path. */
  write(value: unknown, options: WriteOptions = {}): WriteResult {
    const state: WriteState = { schemas: this.schemas, problems: [], prefixes: options.prefixes ?? new Prefixes() };
    const path = options.path ?? this.decl.name.local;
    if (value === undefined || (value === null && !this.decl.nillable)) {
      state.problems.push(
        `${path} is required${value === null ? `, and can't be null: its element isn't nillable` : ''}`,
      );
      return { element: undefined, problems: state.problems };
    }
    const element = writeElement(this.decl, value, path, state);
    return {
      element: element === undefined || state.problems.length > 0 ? undefined : hoistNamespaces(element),
      problems: state.problems,
    };
  }
}

type ReadState = {
  readonly schemas: SchemaSet;
  readonly strict: boolean;
  readonly problems: string[];
  readonly ignored: string[];
};

type WriteState = {
  readonly schemas: SchemaSet;
  readonly problems: string[];
  readonly prefixes: Prefixes;
};

// The attributes of the envelope's and XML Schema instance's namespaces, which
// any element may have, and WS-Security's ids, which signatures refer to.
const PASSED_NAMESPACES = new Set<string>([NS.xsi, NS.soap11, NS.soap12, NS.wsu, NS.xmlns]);

// --- Keys: how a complex type's elements and attributes are named in its values.

type ElementKey = {
  readonly key: string;
  readonly list: boolean;
  readonly inChoice: boolean;
};

type Keys = {
  readonly elements: Map<string, ElementKey>;
  readonly attributes: Map<string, string>;
  readonly wildcard: boolean;
  readonly names: Set<string>;
};

const KEYS = new WeakMap<ComplexType, Keys>();

function keysOf(type: ComplexType): Keys {
  const known = KEYS.get(type);
  if (known !== undefined) {
    return known;
  }
  const occurrences = new Map<string, { name: QName; max: number; count: number; inChoice: boolean }>();
  let wildcard = false;
  const visit = (particle: Particle, max: number, inChoice: boolean): void => {
    switch (particle.kind) {
      case 'element': {
        const key = clark(particle.decl.name);
        const seen = occurrences.get(key);
        occurrences.set(key, {
          name: particle.decl.name,
          max: max * particle.max,
          count: (seen?.count ?? 0) + 1,
          inChoice: (seen?.inChoice ?? true) && inChoice,
        });
        return;
      }
      case 'any':
        wildcard = true;
        return;
      case 'sequence':
      case 'choice':
      case 'all':
        for (const child of particle.particles) {
          visit(child, max * particle.max, inChoice || particle.kind === 'choice');
        }
        return;
    }
  };
  if (type.content.kind === 'elements') {
    visit(type.content.particle, 1, false);
  }
  const elements = new Map<string, ElementKey>();
  const used = new Set<string>();
  for (const [name, occurrence] of occurrences) {
    const key = used.has(occurrence.name.local) ? name : occurrence.name.local;
    used.add(key);
    elements.set(name, { key, list: occurrence.max > 1 || occurrence.count > 1, inChoice: occurrence.inChoice });
  }
  const attributes = new Map<string, string>();
  for (const attribute of type.attributes) {
    let key = used.has(attribute.name.local) ? `@${attribute.name.local}` : attribute.name.local;
    if (used.has(key)) {
      key = `@${clark(attribute.name)}`;
    }
    used.add(key);
    attributes.set(clark(attribute.name), key);
  }
  const keys = { elements, attributes, wildcard, names: used };
  KEYS.set(type, keys);
  return keys;
}

// --- Reading.

function readElement(decl: ElementDecl, element: XmlElement, path: string, state: ReadState): unknown {
  const nil = attributeOf(element, 'nil', NS.xsi);
  if (nil === 'true' || nil === '1') {
    if (!decl.nillable) {
      state.problems.push(`${path}: is nil, but its element isn't nillable`);
    } else if (childElements(element).length > 0 || hasText(element)) {
      state.problems.push(`${path}: is nil, but has content`);
    }
    return null;
  }
  if (decl.abstract) {
    state.problems.push(`${path}: is an abstract element, which can't be given`);
    return undefined;
  }
  let type = decl.type;
  let typeKey: string | undefined;
  const xsiType = attributeOf(element, 'type', NS.xsi);
  if (xsiType !== undefined) {
    const name = resolveQName(element, xsiType);
    let derived: TypeDef | undefined;
    try {
      derived = name === undefined ? undefined : state.schemas.findType(name);
    } catch {
      derived = undefined;
    }
    if (name === undefined || derived === undefined) {
      state.problems.push(`${path}: its xsi:type names a type that its schemas don't declare`);
      return undefined;
    }
    if (!isDerivedFrom(derived, type)) {
      state.problems.push(`${path}: its xsi:type, ${name.local}, isn't derived from the type of its element`);
      return undefined;
    }
    if (derived !== type && derived.kind === 'complex') {
      typeKey = typeKeyOf(derived, type, state.schemas);
    }
    type = derived;
  }
  if (type.kind === 'complex' && type.abstract) {
    state.problems.push(`${path}: is of an abstract type, ${type.name?.local ?? ''}, without an xsi:type`);
    return undefined;
  }
  const value = readType(type, element, path, state, typeKey);
  if (decl.fixed !== undefined && type.kind === 'simple' && value !== undefined) {
    const fixed = readSimple(type, decl.fixed, (text) => resolveQName(element, text));
    if (fixed.ok && JSON.stringify(fixed.value) !== JSON.stringify(value)) {
      state.problems.push(`${path}: isn't its element's fixed value`);
    }
  }
  return value;
}

// The `$type` of a value of a derived type: its local name, or `{namespace}local` where another type derived from the base has it.
function typeKeyOf(derived: ComplexType, base: TypeDef, schemas: SchemaSet): string {
  const name = derived.name;
  if (name === undefined) {
    return '';
  }
  const others = schemas.derivedTypes(base).filter((type) => type.name?.local === name.local);
  return others.length > 1 ? clark(name) : name.local;
}

function readType(type: TypeDef, element: XmlElement, path: string, state: ReadState, typeKey?: string): unknown {
  if (type.kind === 'simple') {
    if (childElements(element).length > 0) {
      state.problems.push(`${path}: has elements, where its type holds a text`);
      return undefined;
    }
    return readText(type, element, textOf(element), path, state);
  }
  if (type.content.kind === 'any' || type.mixed) {
    return writeXmlNodes(element.children);
  }
  const keys = keysOf(type);
  const value: Record<string, unknown> = {};
  readAttributes(type, keys, element, path, value, state);
  switch (type.content.kind) {
    case 'empty':
      if (childElements(element).length > 0 || hasText(element)) {
        if (state.strict) {
          state.problems.push(`${path}: has content, where its type has none`);
        } else {
          state.ignored.push(`${path}/*`);
        }
      }
      break;
    case 'simple':
      if (childElements(element).length > 0) {
        state.problems.push(`${path}: has elements, where its type holds a text`);
      } else {
        const text = readText(type.content.type, element, textOf(element), path, state);
        if (text !== undefined) {
          value.$value = text;
        }
      }
      break;
    case 'elements':
      readContent(type.content.particle, keys, element, path, value, state);
      break;
  }
  if (typeKey !== undefined) {
    value.$type = typeKey;
  }
  return value;
}

function readText(type: SimpleType, element: XmlElement, text: string, path: string, state: ReadState): unknown {
  const read = readSimple(type, text, (qname) => resolveQName(element, qname));
  if (!read.ok) {
    state.problems.push(`${path}: ${read.problem}`);
    return undefined;
  }
  return read.value;
}

function readAttributes(
  type: ComplexType,
  keys: Keys,
  element: XmlElement,
  path: string,
  value: Record<string, unknown>,
  state: ReadState,
): void {
  const given = new Set<string>();
  for (const attribute of element.attributes) {
    const name = clark(attribute);
    const decl = type.attributes.find((known) => clark(known.name) === name);
    if (decl === undefined) {
      if (PASSED_NAMESPACES.has(attribute.ns) || type.anyAttribute) {
        continue;
      }
      if (state.strict) {
        state.problems.push(`${path}/@${attribute.local}: isn't an attribute of its type`);
      } else {
        state.ignored.push(`${path}/@${attribute.local}`);
      }
      continue;
    }
    given.add(name);
    const read = readText(decl.type, element, attribute.value, `${path}/@${attribute.local}`, state);
    if (read !== undefined) {
      value[keys.attributes.get(name) ?? attribute.local] = read;
    }
  }
  for (const decl of type.attributes) {
    if (decl.required && !given.has(clark(decl.name))) {
      state.problems.push(`${path}/@${decl.name.local}: is required`);
    }
  }
}

type MatchContext = {
  readonly children: readonly XmlElement[];
  index: number;
  readonly keys: Keys;
  readonly value: Record<string, unknown>;
  readonly counts: Map<string, number>;
  readonly path: string;
  readonly tns: string;
  readonly state: ReadState;
};

function readContent(
  particle: Particle,
  keys: Keys,
  element: XmlElement,
  path: string,
  value: Record<string, unknown>,
  state: ReadState,
): void {
  if (hasText(element)) {
    if (state.strict) {
      state.problems.push(`${path}: has text, where its type holds elements`);
    } else {
      state.ignored.push(`${path}/text()`);
    }
  }
  for (const known of keys.elements.values()) {
    if (known.list && !known.inChoice) {
      value[known.key] = [];
    }
  }
  if (keys.wildcard) {
    value.$any = [];
  }
  // Elements the type doesn't have are set aside first, so that the others
  // are matched as though they weren't there.
  let children = childElements(element);
  if (!keys.wildcard) {
    children = children.filter((child) => {
      if (keys.elements.has(clark(child))) {
        return true;
      }
      if (state.strict) {
        state.problems.push(`${path}/${child.local}: isn't an element of its type`);
      } else {
        state.ignored.push(`${path}/${child.local}`);
      }
      return false;
    });
  }
  const context: MatchContext = {
    children,
    index: 0,
    keys,
    value,
    counts: new Map(),
    path,
    tns: element.ns,
    state,
  };
  match(particle, context);
  for (const child of children.slice(context.index)) {
    if (state.strict) {
      state.problems.push(`${path}/${child.local}: isn't expected here`);
    } else {
      state.ignored.push(`${path}/${child.local}`);
    }
  }
}

function match(particle: Particle, context: MatchContext): void {
  let repeats = 0;
  while (repeats < particle.max) {
    const next = context.children[context.index];
    if (next === undefined || !canStart(particle, next)) {
      break;
    }
    const before = context.index;
    matchOnce(particle, context);
    repeats += 1;
    if (context.index === before) {
      break;
    }
  }
  if (repeats < particle.min && !isEmptiable(particle, true)) {
    reportMissing(particle, context);
  }
}

function matchOnce(particle: Particle, context: MatchContext): void {
  switch (particle.kind) {
    case 'element': {
      const child = context.children[context.index];
      if (child === undefined) {
        return;
      }
      context.index += 1;
      const name = clark(particle.decl.name);
      const known = context.keys.elements.get(name);
      const key = known?.key ?? particle.decl.name.local;
      const count = (context.counts.get(key) ?? 0) + 1;
      context.counts.set(key, count);
      const path = `${context.path}/${child.local}${known?.list === true ? `[${String(count)}]` : ''}`;
      const value = readElement(particle.decl, child, path, context.state);
      if (known?.list === true) {
        const list = (context.value[key] as unknown[] | undefined) ?? [];
        list.push(value);
        context.value[key] = list;
      } else if (value !== undefined) {
        context.value[key] = value;
      }
      return;
    }
    case 'any': {
      const child = context.children[context.index];
      if (child === undefined) {
        return;
      }
      context.index += 1;
      (context.value.$any as unknown[]).push(writeXmlNodes([child]));
      return;
    }
    case 'sequence':
      for (const child of particle.particles) {
        match(child, context);
      }
      return;
    case 'choice': {
      const next = context.children[context.index];
      const chosen = next === undefined ? undefined : particle.particles.find((child) => canStart(child, next));
      if (chosen !== undefined) {
        match(chosen, context);
      }
      return;
    }
    case 'all': {
      const seen = new Set<Particle>();
      for (;;) {
        const next = context.children[context.index];
        const chosen =
          next === undefined
            ? undefined
            : particle.particles.find((child) => !seen.has(child) && canStart(child, next));
        if (chosen === undefined) {
          break;
        }
        seen.add(chosen);
        match(chosen, context);
      }
      for (const child of particle.particles) {
        if (!seen.has(child) && !isEmptiable(child, false)) {
          reportMissing(child, context);
        }
      }
      return;
    }
  }
}

function reportMissing(particle: Particle, context: MatchContext): void {
  switch (particle.kind) {
    case 'element':
      context.state.problems.push(`${context.path}/${particle.decl.name.local}: is required, and missing`);
      return;
    case 'any':
      context.state.problems.push(`${context.path}: needs an element its wildcard takes`);
      return;
    case 'sequence':
    case 'all':
      for (const child of particle.particles) {
        if (!isEmptiable(child, false)) {
          reportMissing(child, context);
        }
      }
      return;
    case 'choice':
      context.state.problems.push(`${context.path}: needs one of ${namesOf(particle).join(', ')}`);
      return;
  }
}

// Whether an element can be the first of a particle.
function canStart(particle: Particle, element: XmlElement): boolean {
  switch (particle.kind) {
    case 'element':
      return particle.decl.name.ns === element.ns && particle.decl.name.local === element.local;
    case 'any':
      return wildcardTakes(particle.wildcard, element.ns);
    case 'choice':
    case 'all':
      return particle.particles.some((child) => canStart(child, element));
    case 'sequence':
      for (const child of particle.particles) {
        if (canStart(child, element)) {
          return true;
        }
        if (!isEmptiable(child, false)) {
          return false;
        }
      }
      return false;
  }
}

function wildcardTakes(wildcard: Wildcard, ns: string): boolean {
  switch (wildcard.kind) {
    case 'any':
      return true;
    case 'other':
      return ns !== wildcard.ns && ns !== '';
    case 'list':
      return wildcard.namespaces.includes(ns);
  }
}

// Whether a particle may match nothing: once, ignoring its own minimum, or as it is.
function isEmptiable(particle: Particle, once: boolean): boolean {
  if (!once && particle.min === 0) {
    return true;
  }
  switch (particle.kind) {
    case 'element':
    case 'any':
      return false;
    case 'sequence':
    case 'all':
      return particle.particles.every((child) => isEmptiable(child, false));
    case 'choice':
      return particle.particles.length === 0 || particle.particles.some((child) => isEmptiable(child, false));
  }
}

function namesOf(particle: Particle): string[] {
  switch (particle.kind) {
    case 'element':
      return [particle.decl.name.local];
    case 'any':
      return ['$any'];
    case 'sequence':
    case 'choice':
    case 'all':
      return particle.particles.flatMap(namesOf);
  }
}

// --- Writing.

/** A path below another, as an expression reads it: `items[1].quantity`. */
export function childPath(path: string, key: string | number): string {
  if (typeof key === 'number') {
    return `${path}[${String(key)}]`;
  }
  return path === '' ? key : /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function writeElement(decl: ElementDecl, value: unknown, path: string, state: WriteState): XmlElement | undefined {
  const element = xmlElement(decl.name, { prefix: state.prefixes.of(decl.name.ns) });
  if (value === null) {
    if (!decl.nillable) {
      state.problems.push(`${path} can't be null: its element isn't nillable`);
      return undefined;
    }
    element.attributes.push(xmlAttribute({ ns: NS.xsi, local: 'nil' }, 'true', 'xsi'));
    return element;
  }
  if (decl.abstract) {
    state.problems.push(`${path} is of an abstract element, which can't be given`);
    return undefined;
  }
  let type = decl.type;
  if (isRecord(value) && typeof value.$type === 'string' && type.kind === 'complex') {
    const derived = derivedType(value.$type, type, path, state);
    if (derived === undefined) {
      return undefined;
    }
    if (derived !== type && derived.name !== undefined) {
      const name = derived.name;
      element.attributes.push(
        xmlAttribute({ ns: NS.xsi, local: 'type' }, `${declare(element, name.ns, state)}:${name.local}`, 'xsi'),
      );
    }
    type = derived;
  } else if (type.kind === 'complex' && type.abstract) {
    state.problems.push(`${path} is of an abstract type, ${type.name?.local ?? ''}: give "$type", the type it is`);
    return undefined;
  }
  return writeType(type, value, element, path, state) ? element : undefined;
}

function derivedType(name: string, base: ComplexType, path: string, state: WriteState): ComplexType | undefined {
  const candidates = state.schemas.derivedTypes(base);
  const wanted = parseClark(name);
  const found = name.startsWith('{')
    ? candidates.filter((type) => type.name !== undefined && clark(type.name) === clark(wanted))
    : candidates.filter((type) => type.name?.local === name);
  if (found.length === 1 && found[0] !== undefined) {
    return found[0];
  }
  state.problems.push(
    found.length === 0
      ? `${childPath(path, '$type')} must name a type derived from ${base.name?.local ?? "its element's type"}`
      : `${childPath(path, '$type')} names more than one type: give it as {namespace}local`,
  );
  return undefined;
}

// Declares a namespace on an element, for a qualified name in its text or attributes, and gives its prefix.
function declare(element: XmlElement, ns: string, state: WriteState): string {
  const prefix = state.prefixes.of(ns);
  if (prefix !== '' && prefix !== 'xml') {
    element.namespaces[prefix] = ns;
  }
  return prefix;
}

function writeType(type: TypeDef, value: unknown, element: XmlElement, path: string, state: WriteState): boolean {
  if (type.kind === 'simple') {
    return writeText(type, value, element, path, state);
  }
  if (type.content.kind === 'any' || type.mixed) {
    return writeAny(value, element, path, state);
  }
  if (!isRecord(value)) {
    state.problems.push(`${path} must be an object, not ${describe(value)}`);
    return false;
  }
  const keys = keysOf(type);
  const before = state.problems.length;
  for (const key of Object.keys(value)) {
    const allowed =
      keys.names.has(key) ||
      key === '$type' ||
      (key === '$value' && type.content.kind === 'simple') ||
      (key === '$any' && keys.wildcard);
    if (!allowed) {
      state.problems.push(`${childPath(path, key)} isn't a field of ${type.name?.local ?? 'its type'}`);
    }
  }
  writeAttributes(type, keys, value, element, path, state);
  switch (type.content.kind) {
    case 'empty':
      break;
    case 'simple':
      if (value.$value === undefined || value.$value === null) {
        state.problems.push(`${childPath(path, '$value')} is required: the element's text`);
      } else {
        writeText(type.content.type, value.$value, element, childPath(path, '$value'), state);
      }
      break;
    case 'elements':
      writeContent(type.content.particle, keys, value, element, path, state);
      break;
  }
  return state.problems.length === before;
}

function writeText(type: SimpleType, value: unknown, element: XmlElement, path: string, state: WriteState): boolean {
  const written = writeSimple(type, value, (ns) => declare(element, ns, state));
  if (!written.ok) {
    state.problems.push(`${path} ${written.problem}`);
    return false;
  }
  if (written.text !== '') {
    element.children.push(xmlText(written.text));
  }
  return true;
}

function writeAny(value: unknown, element: XmlElement, path: string, state: WriteState): boolean {
  if (typeof value === 'string') {
    const nodes = parseXml(value, path, state);
    if (nodes === undefined) {
      return false;
    }
    element.children.push(...nodes);
    return true;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    element.children.push(xmlText(String(value)));
    return true;
  }
  state.problems.push(`${path} must be its XML, a text, not ${describe(value)}`);
  return false;
}

function parseXml(text: string, path: string, state: WriteState): XmlNode[] | undefined {
  try {
    return readXmlFragment(text);
  } catch (error) {
    state.problems.push(
      `${path} must be well-formed XML: ${error instanceof XmlError ? error.message : String(error)}`,
    );
    return undefined;
  }
}

function writeAttributes(
  type: ComplexType,
  keys: Keys,
  value: Record<string, unknown>,
  element: XmlElement,
  path: string,
  state: WriteState,
): void {
  for (const decl of type.attributes) {
    const key = keys.attributes.get(clark(decl.name)) ?? decl.name.local;
    const given = value[key];
    if (given === undefined || given === null) {
      if (decl.required) {
        state.problems.push(`${childPath(path, key)} is required`);
      }
      continue;
    }
    const written = writeSimple(decl.type, given, (ns) => declare(element, ns, state));
    if (!written.ok) {
      state.problems.push(`${childPath(path, key)} ${written.problem}`);
      continue;
    }
    const attribute: XmlAttribute = xmlAttribute(decl.name, written.text, state.prefixes.of(decl.name.ns));
    element.attributes.push(attribute);
  }
}

type WriteContext = {
  readonly keys: Keys;
  readonly queues: Map<string, unknown[]>;
  readonly taken: Map<string, number>;
  readonly element: XmlElement;
  readonly path: string;
  readonly state: WriteState;
  readonly reported: Set<string>;
};

function writeContent(
  particle: Particle,
  keys: Keys,
  value: Record<string, unknown>,
  element: XmlElement,
  path: string,
  state: WriteState,
): void {
  const queues = new Map<string, unknown[]>();
  const listed = [...keys.elements.values()].map((known) => [known.key, known.list] as const);
  if (keys.wildcard) {
    listed.push(['$any', true]);
  }
  for (const [key, list] of listed) {
    const given = value[key];
    if (given === undefined) {
      queues.set(key, []);
    } else if (list) {
      if (!Array.isArray(given)) {
        state.problems.push(`${childPath(path, key)} must be a list, not ${describe(given)}`);
        queues.set(key, []);
      } else {
        queues.set(key, [...(given as unknown[])]);
      }
    } else {
      queues.set(key, given === null ? [null] : [given]);
    }
  }
  const context: WriteContext = {
    keys,
    queues,
    taken: new Map(),
    element,
    path,
    state,
    reported: new Set(),
  };
  walk(particle, context);
  for (const [key, queue] of queues) {
    if (queue.length > 0 && !context.reported.has(key)) {
      const list = listed.find(([known]) => known === key)?.[1] === true;
      state.problems.push(
        list
          ? `${childPath(path, key)} has more items than its type takes`
          : `${childPath(path, key)} can't be given with what else is given, which its type's choice excludes`,
      );
    }
  }
}

function keyOfParticle(particle: Particle, keys: Keys): string {
  if (particle.kind === 'any') {
    return '$any';
  }
  if (particle.kind === 'element') {
    return keys.elements.get(clark(particle.decl.name))?.key ?? particle.decl.name.local;
  }
  return '';
}

// The keys of the elements and wildcards of a particle.
function keysOfParticles(particle: Particle, keys: Keys): string[] {
  switch (particle.kind) {
    case 'element':
    case 'any':
      return [keyOfParticle(particle, keys)];
    case 'sequence':
    case 'choice':
    case 'all':
      return particle.particles.flatMap((child) => keysOfParticles(child, keys));
  }
}

// Whether any key of a particle has a value left to write.
function hasValues(particle: Particle, context: WriteContext): boolean {
  switch (particle.kind) {
    case 'element':
    case 'any':
      return (context.queues.get(keyOfParticle(particle, context.keys))?.length ?? 0) > 0;
    case 'sequence':
    case 'choice':
    case 'all':
      return particle.particles.some((child) => hasValues(child, context));
  }
}

function queued(context: WriteContext): number {
  let total = 0;
  for (const queue of context.queues.values()) {
    total += queue.length;
  }
  return total;
}

function walk(particle: Particle, context: WriteContext): void {
  switch (particle.kind) {
    case 'element':
      walkElement(particle, context);
      return;
    case 'any': {
      const queue = context.queues.get('$any') ?? [];
      let count = 0;
      while (count < particle.max && queue.length > 0) {
        const index = context.taken.get('$any') ?? 0;
        context.taken.set('$any', index + 1);
        const given = queue.shift();
        const path = childPath(childPath(context.path, '$any'), index);
        if (typeof given !== 'string') {
          context.state.problems.push(`${path} must be XML, a text, not ${describe(given)}`);
          continue;
        }
        const nodes = parseXml(given, path, context.state);
        if (nodes !== undefined) {
          context.element.children.push(...nodes);
        }
        count += 1;
      }
      if (count < particle.min) {
        context.state.problems.push(
          `${childPath(context.path, '$any')} needs at least ${String(particle.min)} elements`,
        );
      }
      return;
    }
    case 'sequence': {
      let repeats = 0;
      while (repeats < particle.max) {
        if (repeats >= particle.min && !hasValues(particle, context)) {
          break;
        }
        const before = queued(context);
        for (const child of particle.particles) {
          walk(child, context);
        }
        repeats += 1;
        if (queued(context) === before) {
          break;
        }
      }
      return;
    }
    case 'choice': {
      let repeats = 0;
      while (repeats < particle.max) {
        const options = particle.particles.filter((child) => hasValues(child, context));
        const chosen = options[0];
        if (chosen === undefined) {
          if (repeats < particle.min && !isEmptiable(particle, true)) {
            context.state.problems.push(`${context.path} needs one of ${namesOf(particle).join(', ')}`);
          }
          return;
        }
        if (options.length > 1 && particle.max === 1) {
          const given = options.flatMap((option) =>
            keysOfParticles(option, context.keys).filter((key) => (context.queues.get(key)?.length ?? 0) > 0),
          );
          context.state.problems.push(`${context.path} gives ${given.join(' and ')}, of which its type takes one`);
          for (const key of given) {
            context.reported.add(key);
          }
        }
        const before = queued(context);
        walk(chosen, context);
        repeats += 1;
        if (queued(context) === before) {
          return;
        }
      }
      return;
    }
    case 'all':
      for (const child of particle.particles) {
        walk(child, context);
      }
      return;
  }
}

function walkElement(particle: ElementParticle, context: WriteContext): void {
  const known = context.keys.elements.get(clark(particle.decl.name));
  const key = known?.key ?? particle.decl.name.local;
  const list = known?.list === true;
  const queue = context.queues.get(key) ?? [];
  let count = 0;
  while (count < particle.max && queue.length > 0) {
    const index = context.taken.get(key) ?? 0;
    context.taken.set(key, index + 1);
    const given = queue.shift();
    const path = list ? childPath(childPath(context.path, key), index) : childPath(context.path, key);
    if (given === null && !particle.decl.nillable) {
      if (list) {
        context.state.problems.push(`${path} can't be null: its element isn't nillable`);
      }
      continue;
    }
    const element = writeElement(particle.decl, given, path, context.state);
    if (element !== undefined) {
      context.element.children.push(element);
    }
    count += 1;
  }
  if (count < particle.min && !context.reported.has(key)) {
    context.reported.add(key);
    context.state.problems.push(
      list && particle.min > 1
        ? `${childPath(context.path, key)} needs at least ${String(particle.min)} items`
        : `${childPath(context.path, key)} is required`,
    );
  }
}
