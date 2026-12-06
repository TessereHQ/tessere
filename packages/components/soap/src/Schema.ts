// XML Schema, as WSDLs use it, compiled into a model of elements, types and
// content models that `XmlType` reads and writes messages by.
import { SoapError } from './Errors';
import { clark, NS } from './Names';
import type { QName } from './Names';
import { builtinType, isBuiltinName, listOf, restrict, translatePattern, unionOf } from './Types';
import type { Facets, SimpleType, WhiteSpace } from './Types';
import { attributeOf, childElements, resolveQName } from './Xml';
import type { XmlElement } from './Xml';

/** An element's declaration: its name, its type, and whether it may be nil. */
export type ElementDecl = {
  readonly name: QName;
  readonly type: TypeDef;
  readonly nillable: boolean;
  readonly abstract: boolean;
  readonly fixed: string | undefined;
};

/** An attribute's declaration, as a complex type uses it. */
export type AttributeDecl = {
  readonly name: QName;
  readonly type: SimpleType;
  readonly required: boolean;
  readonly fixed: string | undefined;
};

/** Which namespaces a wildcard, `xs:any`, takes elements of. */
export type Wildcard =
  | { readonly kind: 'any' }
  | { readonly kind: 'other'; readonly ns: string }
  | { readonly kind: 'list'; readonly namespaces: readonly string[] };

export type ElementParticle = {
  readonly kind: 'element';
  readonly decl: ElementDecl;
  readonly min: number;
  readonly max: number;
};

export type GroupParticle = {
  readonly kind: 'sequence' | 'choice' | 'all';
  readonly particles: readonly Particle[];
  readonly min: number;
  readonly max: number;
};

export type AnyParticle = {
  readonly kind: 'any';
  readonly wildcard: Wildcard;
  readonly min: number;
  readonly max: number;
};

/** A part of a content model: an element, a group of them, or a wildcard, with how often it occurs. */
export type Particle = ElementParticle | GroupParticle | AnyParticle;

/** What a complex type holds: nothing, a text, elements, or anything, as `anyType` does. */
export type Content =
  | { readonly kind: 'empty' }
  | { readonly kind: 'simple'; readonly type: SimpleType }
  | { readonly kind: 'elements'; readonly particle: Particle }
  | { readonly kind: 'any' };

/** A complex type: its attributes and its content, and the type it derives from. */
export type ComplexType = {
  readonly kind: 'complex';
  readonly name: QName | undefined;
  readonly base: TypeDef | undefined;
  readonly abstract: boolean;
  readonly mixed: boolean;
  readonly attributes: readonly AttributeDecl[];
  readonly anyAttribute: boolean;
  readonly content: Content;
};

export type TypeDef = SimpleType | ComplexType;

/** XML Schema's `anyType`, of any attributes and content. */
export const ANY_TYPE: ComplexType = {
  kind: 'complex',
  name: { ns: NS.xsd, local: 'anyType' },
  base: undefined,
  abstract: false,
  mixed: true,
  attributes: [],
  anyAttribute: true,
  content: { kind: 'any' },
};

/** A schema to read: its `xs:schema` element, where it is, for errors, and the namespace it takes when included without one of its own. */
export type SchemaSource = {
  readonly schema: XmlElement;
  readonly where: string;
  readonly targetNamespace?: string;
};

type SchemaInfo = {
  readonly tns: string;
  readonly elementQualified: boolean;
  readonly attributeQualified: boolean;
  readonly where: string;
  // A schema without a target namespace, included into one: its names without a namespace are in that one.
  readonly chameleon: boolean;
};

type Component = {
  readonly node: XmlElement;
  readonly info: SchemaInfo;
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const KINDS = ['element', 'complexType', 'simpleType', 'group', 'attributeGroup', 'attribute'] as const;
type Kind = (typeof KINDS)[number];

const XML_ATTRIBUTES: Record<string, string> = { lang: 'language', space: 'NCName', base: 'anyURI', id: 'ID' };

/**
 * The schemas of a contract, by namespace: those of one target namespace,
 * in a WSDL's `types` or files of their own, are one schema. What they
 * declare is compiled when it is first asked for, and kept.
 */
export class SchemaSet {
  /** What can't be checked, such as a pattern that can't be translated, to say when the service starts. */
  readonly warnings: string[] = [];
  private readonly components = new Map<Kind, Map<string, Component>>(KINDS.map((kind) => [kind, new Map()]));
  private readonly namespaces = new Set<string>();
  private readonly elements = new Map<string, ElementDecl>();
  private readonly types = new Map<string, TypeDef>();
  private readonly groups = new Map<string, Particle | undefined>();
  private readonly attributeGroups = new Map<string, { attributes: AttributeDecl[]; anyAttribute: boolean }>();
  private readonly compiling = new Set<string>();

  /**
   * @throws SoapError `SOAP_INVALID_WSDL` for a schema that uses what isn't
   *   supported, such as `xs:redefine`.
   */
  constructor(sources: readonly SchemaSource[]) {
    for (const source of sources) {
      this.add(source);
    }
  }

  private add(source: SchemaSource): void {
    const schema = source.schema;
    const declared = attributeOf(schema, 'targetNamespace');
    const tns = declared ?? source.targetNamespace ?? '';
    const info: SchemaInfo = {
      tns,
      elementQualified: attributeOf(schema, 'elementFormDefault') === 'qualified',
      attributeQualified: attributeOf(schema, 'attributeFormDefault') === 'qualified',
      where: source.where,
      chameleon: declared === undefined && tns !== '',
    };
    this.namespaces.add(tns);
    for (const node of childElements(schema)) {
      if (node.ns !== NS.xsd) {
        continue;
      }
      if (node.local === 'redefine' || node.local === 'override') {
        throw this.error(info, node, `xs:${node.local} isn't supported`);
      }
      if ((KINDS as readonly string[]).includes(node.local)) {
        const name = attributeOf(node, 'name');
        if (name === undefined) {
          throw this.error(info, node, `a global xs:${node.local} has no name`);
        }
        const key = clark({ ns: tns, local: name });
        const byName = this.components.get(node.local as Kind);
        if (byName !== undefined && !byName.has(key)) {
          byName.set(key, { node, info });
        }
      }
    }
  }

  /** Whether a schema of a namespace is given. */
  hasNamespace(ns: string): boolean {
    return this.namespaces.has(ns) || ns === NS.xsd || ns === NS.xml;
  }

  /**
   * The global element of a name.
   *
   * @throws SoapError `SOAP_INVALID_WSDL` if no schema declares it, or it can't be compiled.
   */
  element(name: QName, from = 'the WSDL'): ElementDecl {
    const key = clark(name);
    const known = this.elements.get(key);
    if (known !== undefined) {
      return known;
    }
    const component = this.components.get('element')?.get(key);
    if (component === undefined) {
      throw new SoapError(`${from}: ${this.missing('element', name)}`, 'SOAP_INVALID_WSDL');
    }
    return this.compileElement(component.node, component.info, true);
  }

  /**
   * The type of a name: a built-in one of XML Schema, or one a schema declares.
   *
   * @throws SoapError `SOAP_INVALID_WSDL` if none is, or it can't be compiled.
   */
  type(name: QName, from = 'the WSDL'): TypeDef {
    const found = this.findType(name);
    if (found === undefined) {
      throw new SoapError(`${from}: ${this.missing('type', name)}`, 'SOAP_INVALID_WSDL');
    }
    return found;
  }

  /** The type of a name, or undefined if no schema declares it. */
  findType(name: QName): TypeDef | undefined {
    if (name.ns === NS.xsd || name.ns === NS.soapEncoding11 || name.ns === NS.soapEncoding12) {
      if (isBuiltinName(name.local)) {
        return builtinType(name.local);
      }
      if (name.ns === NS.xsd && name.local !== 'anyType') {
        return undefined;
      }
      return ANY_TYPE;
    }
    const key = clark(name);
    const known = this.types.get(key);
    if (known !== undefined) {
      return known;
    }
    const complex = this.components.get('complexType')?.get(key);
    if (complex !== undefined) {
      return this.compileComplexType(complex.node, complex.info, name);
    }
    const simple = this.components.get('simpleType')?.get(key);
    if (simple !== undefined) {
      return this.compileSimpleType(simple.node, simple.info, name);
    }
    return undefined;
  }

  /** The named complex types that derive from a type, among all the schemas declare, itself among them. */
  derivedTypes(base: TypeDef): ComplexType[] {
    const found: ComplexType[] = [];
    for (const [key, component] of this.components.get('complexType') ?? []) {
      const name = /^\{([^}]*)\}(.*)$/.exec(key);
      let type: TypeDef | undefined;
      try {
        type = this.findType({ ns: name?.[1] ?? '', local: name?.[2] ?? attributeOf(component.node, 'name') ?? '' });
      } catch {
        continue;
      }
      if (type?.kind === 'complex' && isDerivedFrom(type, base)) {
        found.push(type);
      }
    }
    return found;
  }

  private missing(what: string, name: QName): string {
    return this.hasNamespace(name.ns)
      ? `the ${what} ${clark(name)} isn't declared by the schemas of its namespace`
      : `the ${what} ${clark(name)} is of a namespace that none of the files given declares`;
  }

  private error(info: SchemaInfo, node: XmlElement, message: string): SoapError {
    const line = node.line === undefined ? '' : `, line ${String(node.line)}`;
    return new SoapError(`${info.where}${line}: ${message}`, 'SOAP_INVALID_WSDL');
  }

  // A qualified name in a schema, by the namespaces in scope at its node; in
  // a chameleon schema, a name without a namespace is in the one it takes.
  private resolve(info: SchemaInfo, node: XmlElement, text: string): QName {
    const name = resolveQName(node, text);
    if (name === undefined) {
      throw this.error(info, node, `the name ${text} has a prefix that isn't declared`);
    }
    return name.ns === '' && info.chameleon ? { ns: info.tns, local: name.local } : name;
  }

  private compileElement(node: XmlElement, info: SchemaInfo, global: boolean): ElementDecl {
    const local = attributeOf(node, 'name') ?? '';
    const form = attributeOf(node, 'form');
    const qualified = global || (form === undefined ? info.elementQualified : form === 'qualified');
    const name = { ns: qualified ? info.tns : '', local };
    const key = clark(name);
    if (attributeOf(node, 'substitutionGroup') !== undefined) {
      throw this.error(info, node, `the element ${local} is in a substitution group, which isn't supported`);
    }
    const typeName = attributeOf(node, 'type');
    const compile = (): TypeDef => {
      if (typeName !== undefined) {
        return this.type(this.resolve(info, node, typeName), `${info.where}, line ${String(node.line ?? 0)}`);
      }
      const inline = childElements(node).find(
        (child) => child.ns === NS.xsd && (child.local === 'complexType' || child.local === 'simpleType'),
      );
      if (inline === undefined) {
        return ANY_TYPE;
      }
      return inline.local === 'complexType'
        ? this.compileComplexType(inline, info, undefined)
        : this.compileSimpleType(inline, info, undefined);
    };
    let type: TypeDef | undefined;
    const decl: ElementDecl = {
      name,
      get type(): TypeDef {
        type ??= compile();
        return type;
      },
      nillable: attributeOf(node, 'nillable') === 'true',
      abstract: attributeOf(node, 'abstract') === 'true',
      fixed: attributeOf(node, 'fixed'),
    };
    if (global) {
      this.elements.set(key, decl);
    }
    return decl;
  }

  private compileSimpleType(node: XmlElement, info: SchemaInfo, name: QName | undefined): SimpleType {
    const key = name === undefined ? undefined : clark(name);
    if (key !== undefined) {
      if (this.compiling.has(key)) {
        throw this.error(info, node, `the type ${name?.local ?? ''} derives from itself`);
      }
      this.compiling.add(key);
    }
    try {
      const type = this.simpleTypeOf(node, info, name);
      if (key !== undefined) {
        this.types.set(key, type);
      }
      return type;
    } finally {
      if (key !== undefined) {
        this.compiling.delete(key);
      }
    }
  }

  private simpleTypeOf(node: XmlElement, info: SchemaInfo, name: QName | undefined): SimpleType {
    for (const child of childElements(node)) {
      if (child.ns !== NS.xsd) {
        continue;
      }
      switch (child.local) {
        case 'restriction': {
          const base = this.simpleBase(child, info);
          return restrict(base, name, this.facetsOf(child, info, base, name));
        }
        case 'list': {
          const itemType = attributeOf(child, 'itemType');
          const inline = childElements(child).find((c) => c.ns === NS.xsd && c.local === 'simpleType');
          const item =
            itemType !== undefined
              ? this.simpleType(this.resolve(info, child, itemType), info, child)
              : inline !== undefined
                ? this.compileSimpleType(inline, info, undefined)
                : builtinType('anySimpleType');
          return listOf(item, name);
        }
        case 'union': {
          const members: SimpleType[] = [];
          for (const text of (attributeOf(child, 'memberTypes') ?? '').split(/\s+/).filter(Boolean)) {
            members.push(this.simpleType(this.resolve(info, child, text), info, child));
          }
          for (const inline of childElements(child)) {
            if (inline.ns === NS.xsd && inline.local === 'simpleType') {
              members.push(this.compileSimpleType(inline, info, undefined));
            }
          }
          return unionOf(members, name);
        }
      }
    }
    throw this.error(info, node, `the simple type ${name?.local ?? ''} has no restriction, list or union`);
  }

  private simpleType(name: QName, info: SchemaInfo, node: XmlElement): SimpleType {
    const type = this.type(name, `${info.where}, line ${String(node.line ?? 0)}`);
    if (type.kind !== 'simple') {
      throw this.error(info, node, `${clark(name)} is a complex type, where a simple one is needed`);
    }
    return type;
  }

  // The base of a restriction: its `base`, or the simple type it holds.
  private simpleBase(restriction: XmlElement, info: SchemaInfo): SimpleType {
    const base = attributeOf(restriction, 'base');
    if (base !== undefined) {
      return this.simpleType(this.resolve(info, restriction, base), info, restriction);
    }
    const inline = childElements(restriction).find((c) => c.ns === NS.xsd && c.local === 'simpleType');
    return inline === undefined ? builtinType('anySimpleType') : this.compileSimpleType(inline, info, undefined);
  }

  private facetsOf(
    restriction: XmlElement,
    info: SchemaInfo,
    base: SimpleType,
    name: QName | undefined,
  ): Partial<Facets> {
    const facets: Mutable<Partial<Facets>> = {};
    const enumeration: string[] = [];
    const patterns: RegExp[] = [];
    let untranslated = false;
    for (const facet of childElements(restriction)) {
      if (facet.ns !== NS.xsd) {
        continue;
      }
      const value = attributeOf(facet, 'value') ?? '';
      switch (facet.local) {
        case 'enumeration':
          enumeration.push(
            base.variety === 'atomic' && (base.builtin === 'QName' || base.builtin === 'NOTATION')
              ? clark(this.resolve(info, facet, value))
              : value,
          );
          break;
        case 'pattern': {
          const pattern = translatePattern(value);
          if (pattern === undefined) {
            untranslated = true;
          } else {
            patterns.push(pattern);
          }
          break;
        }
        case 'length':
        case 'minLength':
        case 'maxLength':
        case 'totalDigits':
        case 'fractionDigits':
          facets[facet.local] = Number(value);
          break;
        case 'minInclusive':
        case 'maxInclusive':
        case 'minExclusive':
        case 'maxExclusive':
          facets[facet.local] = value.trim();
          break;
        case 'whiteSpace':
          facets.whiteSpace = value as WhiteSpace;
          break;
      }
    }
    if (enumeration.length > 0) {
      facets.enumeration = enumeration;
    }
    if (untranslated) {
      const what = name === undefined ? 'a type' : `the type ${name.local}`;
      this.warnings.push(
        `${info.where}, line ${String(restriction.line ?? 0)}: a pattern of ${what} can't be translated to JavaScript's regular expressions, and is left unchecked`,
      );
    } else if (patterns.length > 0) {
      facets.patterns = [patterns];
    }
    return facets;
  }

  private compileComplexType(node: XmlElement, info: SchemaInfo, name: QName | undefined): ComplexType {
    const key = name === undefined ? undefined : clark(name);
    const type: Mutable<ComplexType> = {
      kind: 'complex',
      name,
      base: ANY_TYPE,
      abstract: attributeOf(node, 'abstract') === 'true',
      mixed: attributeOf(node, 'mixed') === 'true',
      attributes: [],
      anyAttribute: false,
      content: { kind: 'empty' },
    };
    if (key !== undefined) {
      // Kept before it is filled in, so that a type that holds itself, as a tree does, finds it.
      this.types.set(key, type);
      this.compiling.add(key);
    }
    try {
      this.fillComplexType(type, node, info);
    } catch (error) {
      if (key !== undefined) {
        this.types.delete(key);
      }
      throw error;
    } finally {
      if (key !== undefined) {
        this.compiling.delete(key);
      }
    }
    return type;
  }

  private fillComplexType(type: Mutable<ComplexType>, node: XmlElement, info: SchemaInfo): void {
    const children = childElements(node).filter((child) => child.ns === NS.xsd && child.local !== 'annotation');
    const simpleContent = children.find((child) => child.local === 'simpleContent');
    const complexContent = children.find((child) => child.local === 'complexContent');
    if (simpleContent !== undefined) {
      const derivation = childElements(simpleContent).find(
        (child) => child.ns === NS.xsd && (child.local === 'extension' || child.local === 'restriction'),
      );
      if (derivation === undefined) {
        throw this.error(info, simpleContent, 'xs:simpleContent has no extension or restriction');
      }
      const base = this.baseOf(derivation, info);
      type.base = base;
      let simple: SimpleType;
      if (base.kind === 'simple') {
        simple = base;
      } else if (base.content.kind === 'simple') {
        simple = base.content.type;
        type.attributes = [...base.attributes];
        type.anyAttribute = base.anyAttribute;
      } else {
        throw this.error(info, derivation, `xs:simpleContent derives from a type without simple content`);
      }
      if (derivation.local === 'restriction') {
        simple = restrict(simple, undefined, this.facetsOf(derivation, info, simple, type.name));
      }
      type.content = { kind: 'simple', type: simple };
      this.addAttributes(type, childElements(derivation), info);
      return;
    }
    if (complexContent !== undefined) {
      const derivation = childElements(complexContent).find(
        (child) => child.ns === NS.xsd && (child.local === 'extension' || child.local === 'restriction'),
      );
      if (derivation === undefined) {
        throw this.error(info, complexContent, 'xs:complexContent has no extension or restriction');
      }
      const base = this.baseOf(derivation, info);
      if (base.kind === 'simple') {
        throw this.error(info, derivation, `xs:complexContent derives from a simple type`);
      }
      if (base.name !== undefined && this.compiling.has(clark(base.name)) && base !== ANY_TYPE) {
        throw this.error(info, derivation, `the type ${base.name.local} derives from itself`);
      }
      type.base = base;
      type.mixed = type.mixed || attributeOf(complexContent, 'mixed') === 'true';
      const own = this.particleOf(childElements(derivation), info);
      if (derivation.local === 'extension') {
        type.attributes = [...base.attributes];
        type.anyAttribute = base.anyAttribute;
        if (base.content.kind === 'any') {
          type.content = { kind: 'any' };
        } else {
          const inherited = base.content.kind === 'elements' ? base.content.particle : undefined;
          const particle =
            inherited === undefined
              ? own
              : own === undefined
                ? inherited
                : { kind: 'sequence' as const, particles: [inherited, own], min: 1, max: 1 };
          type.content = particle === undefined ? { kind: 'empty' } : { kind: 'elements', particle };
        }
        type.mixed = type.mixed || base.mixed;
      } else {
        type.attributes = [...base.attributes];
        type.content = own === undefined ? { kind: 'empty' } : { kind: 'elements', particle: own };
      }
      this.addAttributes(type, childElements(derivation), info);
      return;
    }
    const particle = this.particleOf(children, info);
    type.content = particle === undefined ? { kind: 'empty' } : { kind: 'elements', particle };
    this.addAttributes(type, children, info);
  }

  private baseOf(derivation: XmlElement, info: SchemaInfo): TypeDef {
    const base = attributeOf(derivation, 'base');
    if (base === undefined) {
      throw this.error(info, derivation, `xs:${derivation.local} has no base`);
    }
    return this.type(this.resolve(info, derivation, base), `${info.where}, line ${String(derivation.line ?? 0)}`);
  }

  // The particle of a type's or a derivation's children: its sequence, choice, all or group.
  private particleOf(children: readonly XmlElement[], info: SchemaInfo): Particle | undefined {
    for (const child of children) {
      if (child.ns === NS.xsd && ['sequence', 'choice', 'all', 'group'].includes(child.local)) {
        return this.particle(child, info);
      }
    }
    return undefined;
  }

  private particle(node: XmlElement, info: SchemaInfo): Particle | undefined {
    const min = Number(attributeOf(node, 'minOccurs') ?? '1');
    const maxText = attributeOf(node, 'maxOccurs') ?? '1';
    const max = maxText === 'unbounded' ? Infinity : Number(maxText);
    if (max === 0) {
      return undefined;
    }
    switch (node.local) {
      case 'element': {
        const ref = attributeOf(node, 'ref');
        const decl =
          ref === undefined
            ? this.compileElement(node, info, false)
            : this.element(this.resolve(info, node, ref), `${info.where}, line ${String(node.line ?? 0)}`);
        return { kind: 'element', decl, min, max };
      }
      case 'sequence':
      case 'choice':
      case 'all': {
        const particles: Particle[] = [];
        for (const child of childElements(node)) {
          if (child.ns === NS.xsd && ['element', 'sequence', 'choice', 'group', 'any'].includes(child.local)) {
            const particle = this.particle(child, info);
            if (particle !== undefined) {
              particles.push(particle);
            }
          }
        }
        return { kind: node.local, particles, min, max };
      }
      case 'group': {
        const ref = attributeOf(node, 'ref');
        if (ref === undefined) {
          throw this.error(info, node, 'a local xs:group has no ref');
        }
        const group = this.group(this.resolve(info, node, ref), info, node);
        return group === undefined ? undefined : { ...group, min: group.min * min, max: group.max * max };
      }
      case 'any':
        return { kind: 'any', wildcard: this.wildcard(node, info), min, max };
    }
    throw this.error(info, node, `xs:${node.local} isn't a particle`);
  }

  private group(name: QName, info: SchemaInfo, from: XmlElement): Particle | undefined {
    const key = clark(name);
    if (this.groups.has(key)) {
      return this.groups.get(key);
    }
    const component = this.components.get('group')?.get(key);
    if (component === undefined) {
      throw this.error(info, from, this.missing('group', name));
    }
    if (this.compiling.has(`group ${key}`)) {
      throw this.error(info, from, `the group ${name.local} holds itself`);
    }
    this.compiling.add(`group ${key}`);
    try {
      const particle = this.particleOf(childElements(component.node), component.info);
      this.groups.set(key, particle);
      return particle;
    } finally {
      this.compiling.delete(`group ${key}`);
    }
  }

  private wildcard(node: XmlElement, info: SchemaInfo): Wildcard {
    const namespace = (attributeOf(node, 'namespace') ?? '##any').trim();
    if (namespace === '##any') {
      return { kind: 'any' };
    }
    if (namespace === '##other') {
      return { kind: 'other', ns: info.tns };
    }
    return {
      kind: 'list',
      namespaces: namespace
        .split(/\s+/)
        .map((ns) => (ns === '##targetNamespace' ? info.tns : ns === '##local' ? '' : ns)),
    };
  }

  private addAttributes(type: Mutable<ComplexType>, children: readonly XmlElement[], info: SchemaInfo): void {
    const attributes = [...type.attributes];
    const set = (decl: AttributeDecl | undefined, name: QName): void => {
      const index = attributes.findIndex((known) => clark(known.name) === clark(name));
      if (index >= 0) {
        attributes.splice(index, 1);
      }
      if (decl !== undefined) {
        attributes.push(decl);
      }
    };
    for (const child of children) {
      if (child.ns !== NS.xsd) {
        continue;
      }
      if (child.local === 'attribute') {
        const [decl, name] = this.attribute(child, info);
        set(attributeOf(child, 'use') === 'prohibited' ? undefined : decl, name);
      } else if (child.local === 'attributeGroup') {
        const ref = attributeOf(child, 'ref');
        if (ref !== undefined) {
          const group = this.attributeGroup(this.resolve(info, child, ref), info, child);
          for (const decl of group.attributes) {
            set(decl, decl.name);
          }
          type.anyAttribute = type.anyAttribute || group.anyAttribute;
        }
      } else if (child.local === 'anyAttribute') {
        type.anyAttribute = true;
      }
    }
    type.attributes = attributes;
  }

  private attribute(node: XmlElement, info: SchemaInfo): [AttributeDecl, QName] {
    const ref = attributeOf(node, 'ref');
    const required = attributeOf(node, 'use') === 'required';
    if (ref !== undefined) {
      const name = this.resolve(info, node, ref);
      if (name.ns === NS.xml) {
        return [
          {
            name,
            type: builtinType(XML_ATTRIBUTES[name.local] ?? 'string'),
            required,
            fixed: attributeOf(node, 'fixed'),
          },
          name,
        ];
      }
      const component = this.components.get('attribute')?.get(clark(name));
      if (component === undefined) {
        throw this.error(info, node, this.missing('attribute', name));
      }
      const [decl] = this.attributeDecl(component.node, component.info, name);
      return [{ ...decl, required, fixed: attributeOf(node, 'fixed') ?? decl.fixed }, name];
    }
    const local = attributeOf(node, 'name') ?? '';
    const form = attributeOf(node, 'form');
    const qualified = form === undefined ? info.attributeQualified : form === 'qualified';
    return this.attributeDecl(node, info, { ns: qualified ? info.tns : '', local }, required);
  }

  private attributeDecl(node: XmlElement, info: SchemaInfo, name: QName, required = false): [AttributeDecl, QName] {
    const typeName = attributeOf(node, 'type');
    const inline = childElements(node).find((child) => child.ns === NS.xsd && child.local === 'simpleType');
    const type =
      typeName !== undefined
        ? this.simpleType(this.resolve(info, node, typeName), info, node)
        : inline !== undefined
          ? this.compileSimpleType(inline, info, undefined)
          : builtinType('anySimpleType');
    return [{ name, type, required, fixed: attributeOf(node, 'fixed') }, name];
  }

  private attributeGroup(
    name: QName,
    info: SchemaInfo,
    from: XmlElement,
  ): { attributes: AttributeDecl[]; anyAttribute: boolean } {
    const key = clark(name);
    const known = this.attributeGroups.get(key);
    if (known !== undefined) {
      return known;
    }
    const component = this.components.get('attributeGroup')?.get(key);
    if (component === undefined) {
      throw this.error(info, from, this.missing('attribute group', name));
    }
    if (this.compiling.has(`attributeGroup ${key}`)) {
      throw this.error(info, from, `the attribute group ${name.local} holds itself`);
    }
    this.compiling.add(`attributeGroup ${key}`);
    try {
      const holder: Mutable<ComplexType> = { ...ANY_TYPE, attributes: [], anyAttribute: false };
      this.addAttributes(holder, childElements(component.node), component.info);
      const group = { attributes: [...holder.attributes], anyAttribute: holder.anyAttribute };
      this.attributeGroups.set(key, group);
      return group;
    } finally {
      this.compiling.delete(`attributeGroup ${key}`);
    }
  }
}

/** Whether a type is another, or derives from it, by extension or restriction. Every type derives from `anyType`. */
export function isDerivedFrom(type: TypeDef, base: TypeDef): boolean {
  if (base === ANY_TYPE) {
    return true;
  }
  for (let current: TypeDef | undefined = type; current !== undefined; current = current.base) {
    if (current === base) {
      return true;
    }
    if (current.name !== undefined && base.name !== undefined && clark(current.name) === clark(base.name)) {
      return true;
    }
  }
  return false;
}

/**
 * Compiles every type that an element or a type holds, so that a schema
 * that can't be compiled, or names what isn't declared, is found when the
 * WSDL is read rather than when a message is.
 */
export function compileAll(type: TypeDef, seen = new Set<TypeDef>()): void {
  if (seen.has(type)) {
    return;
  }
  seen.add(type);
  if (type.kind === 'simple') {
    if (type.item !== undefined) {
      compileAll(type.item, seen);
    }
    for (const member of type.members) {
      compileAll(member, seen);
    }
    return;
  }
  if (type.base !== undefined) {
    compileAll(type.base, seen);
  }
  const visit = (particle: Particle): void => {
    if (particle.kind === 'element') {
      compileAll(particle.decl.type, seen);
    } else if (particle.kind !== 'any') {
      particle.particles.forEach(visit);
    }
  };
  if (type.content.kind === 'elements') {
    visit(type.content.particle);
  }
}
