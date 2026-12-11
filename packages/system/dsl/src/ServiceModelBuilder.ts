import { SERVICE_MODEL_VALUE_KEY } from '@tessere/core';
import type {
  SchemaFormats,
  ServiceModelExpression,
  ServiceModelNode,
  ServiceModelReference,
  ServiceModelValue,
} from '@tessere/core';
import { fieldSchemaOf, linkManifests, partialSchema, propertyOf, selectorsOf } from '@tessere/manifest';
import type { Manifest, ManifestSchema, ManifestType, TypeTable } from '@tessere/manifest';
import {
  EnvPlaceholder,
  Expression,
  FilePlaceholder,
  IdReference,
  ListValue,
  modelLocation,
  NodeKind,
  SecretPlaceholder,
  Template,
} from './Node';
import type { Attribute, AttributeValue, Node } from './Node';
import { findAliasTarget, isReferenceRule, nearestTarget } from './Definitions';
import { groupInline } from './Inline';
import { shapeTree } from './Shapes';
import { childOf, manifestFormats, readSchema } from './Schemas';
import type { NamedSchemas } from './Schemas';
import { cook, literalValue, plainValue } from './Values';

// A table of types, with the qualified name of the type that declares them.
type TypeScope = {
  table: TypeTable;
  qualifier: string;
};

type ResolvedType = {
  name: string;
  type: ManifestType;
};

// One of the root's definitions, with its type and the scopes its own
// blocks resolve in.
type DefinitionEntry = {
  node: Node;
  type: ManifestType;
  scopes: readonly TypeScope[];
};

type Entry<T> = [string, T];

function hasReservedKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasReservedKey);
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return Object.hasOwn(value, SERVICE_MODEL_VALUE_KEY) || Object.values(value).some(hasReservedKey);
}

// Entries built with Object.fromEntries become own properties, whatever their
// name, so a key such as `__proto__` cannot change an object's prototype.
function defaultsOf(schema: ManifestSchema | undefined, present: ReadonlySet<string>): Entry<ServiceModelValue>[] {
  return Object.entries(schema?.properties ?? {}).flatMap(([name, property]) => {
    if (property.default === undefined || present.has(name)) {
      return [];
    }
    // Plain data with this key would be read as a marked value (CORE-036).
    if (hasReservedKey(property.default)) {
      throw new Error(
        `Cannot build a service model: the default of '${name}' uses the reserved key '${SERVICE_MODEL_VALUE_KEY}'`,
      );
    }
    return [[name, structuredClone(property.default) as ServiceModelValue]];
  });
}

/** Turns a validated script into a service model (CORE-015). */
export class ServiceModelBuilder {
  private readonly topLevel: TypeTable;
  private readonly formats: SchemaFormats;

  /** @param defaultEngine The indicator of the distribution's default engine. */
  constructor(
    manifests: readonly Manifest[],
    private readonly defaultEngine: string,
  ) {
    this.topLevel = linkManifests(manifests);
    this.formats = manifestFormats(manifests);
  }

  /**
   * @param root The root block of a script that validated without errors.
   * @throws Error if the script does not match the manifests.
   */
  build(root: Node): ServiceModelNode {
    shapeTree(root, this.topLevel);
    groupInline(root, this.topLevel);
    return new Build(this.topLevel, this.defaultEngine, this.formats).run(root);
  }
}

// The state of building one model.
class Build {
  private readonly nodes = new Map<Node, ServiceModelNode>();
  private readonly definitions = new Map<string, ServiceModelNode>();
  // The root's definitions as written, for requests and the references
  // within them (CONN-008).
  private readonly written = new Map<string, DefinitionEntry>();
  // The blocks enclosing the one being filled, the root first.
  private readonly ancestors: Node[] = [];
  // The project's named schemas, by id (DSL-120).
  private readonly schemas = new Map<string, Node>();
  private readonly named: NamedSchemas = (id) => this.schemas.get(id);

  constructor(
    private readonly topLevel: TypeTable,
    private readonly defaultEngine: string,
    private readonly formats: SchemaFormats,
  ) {}

  run(root: Node): ServiceModelNode {
    const outer = [{ table: this.topLevel, qualifier: '' }];
    const resolved = this.resolve(root.name, outer);
    const scopes = this.inside(resolved, outer);
    this.createDefinitions(root, resolved.type.schema, scopes);
    const model = this.createNode(root, resolved);
    this.fill(model, root, resolved.type.schema, scopes);
    return model;
  }

  // Definitions exist before anything is filled in, so that a reference can
  // point at a definition written later in the script.
  private createDefinitions(root: Node, schema: ManifestSchema, scopes: readonly TypeScope[]): void {
    for (const collection of root.children) {
      if (collection.kind !== NodeKind.Collection) {
        continue;
      }
      const items = propertyOf(schema, collection.name)?.items;
      if (items?.['x-tessere']?.schema !== undefined) {
        for (const member of collection.children) {
          if (member.id !== null) {
            this.schemas.set(member.id, member);
          }
        }
        continue;
      }
      if (selectorsOf(items) === undefined) {
        continue;
      }
      for (const member of collection.children) {
        if (member.id === null || member.reference) {
          continue;
        }
        const resolved = this.resolve(member.name, scopes);
        const node = this.createNode(member, resolved);
        this.nodes.set(member, node);
        this.definitions.set(member.id, node);
        this.written.set(member.id, { node: member, type: resolved.type, scopes: this.inside(resolved, scopes) });
      }
    }
  }

  private resolve(name: string, scopes: readonly TypeScope[]): ResolvedType {
    for (const { table, qualifier } of scopes) {
      const type = Object.hasOwn(table, name) ? table[name] : undefined;
      if (type !== undefined) {
        return { name: qualifier === '' ? name : `${qualifier}/${name}`, type };
      }
    }
    throw new Error(`Cannot build a service model: unknown type '${name}'`);
  }

  private inside({ name, type }: ResolvedType, scopes: readonly TypeScope[]): TypeScope[] {
    return [{ table: type.types ?? {}, qualifier: name }, ...scopes];
  }

  private createNode(node: Node, { name, type }: ResolvedType): ServiceModelNode {
    return {
      type: name,
      kind: type.kind,
      ...(node.id === null ? {} : { id: node.id }),
      attributes: {},
      children: {},
      ...(node.location === null ? {} : { source: modelLocation(node.location) }),
    };
  }

  // A block of a component child or collection. An alias stands for the
  // definition it refers to (DSL-106), whose node is made here if the
  // definition comes later in the script, and filled where it is written. A
  // block whose id is a reference records the definition it refers to.
  private component(node: Node, scopes: readonly TypeScope[]): ServiceModelNode {
    const resolved = this.resolve(node.name, scopes);
    if (node.reference && !isReferenceRule(resolved.type.id)) {
      const found = findAliasTarget(this.ancestors, node);
      if (found === undefined) {
        throw new Error(`Cannot build a service model: nothing here is ${node.name}(${node.id ?? ''})`);
      }
      const target = this.nodes.get(found.node) ?? this.createNode(found.node, resolved);
      this.nodes.set(found.node, target);
      const alias: ServiceModelReference = { $__value__: 'reference', id: node.id ?? '', target };
      return { ...this.createNode(node, resolved), alias };
    }
    const model = this.nodes.get(node) ?? this.createNode(node, resolved);
    this.nodes.set(node, model);
    if (node.reference && node.id !== null) {
      model.target = this.reference(new IdReference(node.id, node.location)) as ServiceModelReference;
    }
    this.fill(model, node, resolved.type.schema, this.inside(resolved, scopes));
    return model;
  }

  private fill(model: ServiceModelNode, node: Node, schema: ManifestSchema, scopes: readonly TypeScope[]): void {
    this.ancestors.push(node);
    try {
      this.fillEntries(model, node, schema, scopes);
    } finally {
      this.ancestors.pop();
    }
  }

  private fillEntries(model: ServiceModelNode, node: Node, schema: ManifestSchema, scopes: readonly TypeScope[]): void {
    const attributes: Entry<ServiceModelValue>[] = node.attributes.map(({ name, value }) => [
      name,
      this.convert(value, this.requestOr(node, propertyOf(schema, name))),
    ]);
    const children: Entry<ServiceModelNode | ServiceModelNode[]>[] = [];

    for (const child of node.children) {
      const property = propertyOf(schema, child.name);
      if (child.kind === NodeKind.Collection) {
        const items = property?.items;
        if (items?.['x-tessere']?.schema !== undefined) {
          attributes.push([child.name, child.children.map((member) => this.namedSchema(member))]);
        } else if (selectorsOf(items) === undefined) {
          attributes.push([child.name, child.children.map((member) => this.data(member, items))]);
        } else {
          children.push([child.name, child.children.map((member) => this.component(member, scopes))]);
        }
      } else if (property?.['x-tessere']?.schema !== undefined) {
        attributes.push([child.name, this.schemaBlock(child, property)]);
      } else if (selectorsOf(property) === undefined) {
        // A data child is data, with no type or kind of its own.
        attributes.push([child.name, this.data(child, property)]);
      } else {
        children.push([child.name, this.component(child, scopes)]);
      }
    }

    const present = new Set([...attributes, ...children].map(([name]) => name));
    model.attributes = Object.fromEntries([...attributes, ...defaultsOf(schema, present)]);
    model.children = Object.fromEntries(children);
  }

  // A schema block, such as a workflow's `Params` (DSL-115): its `schema`,
  // the `rules` of its `Rules`, if any (WF-045), and its own entries, such as
  // a `Result`'s `resolver`. A block that gives no schema has none.
  private schemaBlock(node: Node, property: ManifestSchema): ServiceModelValue {
    const value: Record<string, ServiceModelValue> = {};
    const schema = readSchema(node, this.named, this.formats);
    if (schema !== undefined) {
      value.schema = structuredClone(schema) as unknown as ServiceModelValue;
    }
    const rules = childOf(node, 'Rules', NodeKind.Collection);
    if (rules !== undefined) {
      value.rules = rules.children.map((rule) => {
        const entry = (name: string): ServiceModelValue => {
          const attribute = rule.attributes.find((each) => each.name === name);
          return attribute === undefined ? null : this.convert(attribute.value, undefined);
        };
        const when = rule.attributes.find((each) => each.name === 'when')?.value;
        const path = rule.attributes.find((each) => each.name === 'path')?.value;
        const paths = when === undefined ? undefined : plainValue(when);
        return {
          id: rule.id ?? '',
          ...(paths === undefined ? {} : { when: [paths].flat() as ServiceModelValue[] }),
          ...(path === undefined ? {} : { path: plainValue(path) as ServiceModelValue }),
          condition: entry('condition'),
          error: entry('error'),
        };
      });
    }
    for (const attribute of node.attributes) {
      const declared = property.properties?.[attribute.name];
      if (declared !== undefined && Object.hasOwn(property.properties ?? {}, attribute.name)) {
        value[attribute.name] = this.convert(attribute.value, declared);
      }
    }
    return Object.fromEntries(Object.entries(value));
  }

  // A named schema of the project's `Schemas` (DSL-120), as data: its id and
  // its schema. A block that refers to it has it written out in place.
  private namedSchema(node: Node): ServiceModelValue {
    const schema = readSchema(node, this.named, this.formats) ?? { type: 'any' };
    return { id: node.id ?? '', schema: structuredClone(schema) as unknown as ServiceModelValue };
  }

  // A request, such as a ConnectorStep's `options`, has the schema its
  // connector's type declares (CONN-008), so that its references and
  // defaults are those of the request.
  private requestOr(node: Node, property: ManifestSchema | undefined): ManifestSchema | undefined {
    // A value whose schema another type declares, such as the request a
    // test's mock of a connector expects: that of the definition the nearest
    // block written Type(@id) refers to, without defaults for a partial one.
    const schemaOf = property?.['x-tessere']?.schemaOf;
    if (schemaOf !== undefined) {
      const id = nearestTarget(this.ancestors);
      const declared = fieldSchemaOf(id === undefined ? undefined : this.written.get(id)?.type, schemaOf.field);
      return declared === undefined || schemaOf.partial !== true ? declared : partialSchema(declared);
    }
    const of = property?.['x-tessere']?.requestOf;
    if (of === undefined) {
      return property;
    }
    const reference = node.attributes.find(({ name }) => name === of)?.value;
    return reference instanceof IdReference ? this.written.get(reference.id)?.type.request : undefined;
  }

  private data(node: Node, schema: ManifestSchema | undefined): ServiceModelValue {
    return this.object(node.attributes, schema);
  }

  private object(entries: readonly Attribute[], schema: ManifestSchema | undefined): ServiceModelValue {
    const given = entries.map(({ name, value }): Entry<ServiceModelValue> => [
      name,
      this.convert(value, propertyOf(schema, name)),
    ]);
    const present = new Set(entries.map(({ name }) => name));
    return Object.fromEntries([...given, ...defaultsOf(schema, present)]);
  }

  private convert(value: AttributeValue, schema: ManifestSchema | undefined): ServiceModelValue {
    if (typeof value === 'string') {
      return literalValue(value);
    }
    if (value instanceof Expression) {
      return this.expression(value);
    }
    if (value instanceof Template) {
      return {
        $__value__: 'template',
        parts: value.parts.map((part) => (part instanceof Expression ? this.expression(part) : cook(part))),
      };
    }
    if (value instanceof IdReference) {
      const { within, reference: kind } = schema?.['x-tessere'] ?? {};
      return within === undefined || kind === undefined
        ? this.reference(value)
        : this.nestedReference(value, within, kind);
    }
    if (value instanceof EnvPlaceholder) {
      return {
        $__value__: 'placeholder',
        source: 'env',
        name: value.name,
        ...(value.defaultValue === undefined ? {} : { default: value.defaultValue }),
        secret: false,
        ...(value.location === null ? {} : { location: modelLocation(value.location) }),
      };
    }
    if (value instanceof FilePlaceholder) {
      return {
        $__value__: 'placeholder',
        source: value.source,
        name: value.path,
        secret: false,
        ...(value.location === null ? {} : { location: modelLocation(value.location) }),
      };
    }
    if (value instanceof SecretPlaceholder) {
      return {
        $__value__: 'placeholder',
        source: 'secret',
        name: value.name,
        secret: true,
        ...(value.location === null ? {} : { location: modelLocation(value.location) }),
      };
    }
    if (value instanceof ListValue) {
      return value.items.map((item) => this.convert(item, schema?.items));
    }
    return this.object(value.entries, schema);
  }

  private expression(expression: Expression): ServiceModelExpression {
    return {
      $__value__: 'expression',
      source: expression.source,
      engine: expression.engine ?? this.defaultEngine,
      ...(expression.location === null ? {} : { location: modelLocation(expression.location) }),
    };
  }

  // A reference to a block nested in the definition that an attribute of the
  // block being filled refers to, such as a query of a step's connector. Its
  // target is that block's own node, made here if the definition is filled
  // later, as an alias's is.
  private nestedReference(reference: IdReference, within: string, kind: string): ServiceModelValue {
    const named = this.ancestors.at(-1)?.attributes.find(({ name }) => name === within)?.value;
    // Or else the definition the nearest block written Type(@id) refers to,
    // as for a test's mock of a connector.
    const nearest = nearestTarget(this.ancestors);
    const owner = named instanceof IdReference || nearest === undefined ? named : new IdReference(nearest, null);
    const definition = owner instanceof IdReference ? this.written.get(owner.id) : undefined;
    const found = definition?.node.children
      .filter((child) => child.kind === NodeKind.Collection)
      .flatMap((collection) => collection.children)
      .filter((child) => child.id === reference.id && !child.reference)
      .map((child) => ({ child, resolved: this.resolve(child.name, definition.scopes) }))
      .find(({ resolved }) => resolved.type.kind === kind);
    if (found === undefined) {
      const where = owner instanceof IdReference ? `@${owner.id}` : within;
      throw new Error(`Cannot build a service model: ${where} has no ${kind} '${reference.id}'`);
    }
    const target = this.nodes.get(found.child) ?? this.createNode(found.child, found.resolved);
    this.nodes.set(found.child, target);
    return { $__value__: 'reference', id: reference.id, target };
  }

  private reference(reference: IdReference): ServiceModelValue {
    const target = this.definitions.get(reference.id);
    if (target === undefined) {
      throw new Error(`Cannot build a service model: nothing is defined with the id '${reference.id}'`);
    }
    return { $__value__: 'reference', id: reference.id, target };
  }
}
