import { SERVICE_MODEL_VALUE_KEY } from '@tessere/core';
import type { ServiceModelExpression, ServiceModelNode, ServiceModelReference, ServiceModelValue } from '@tessere/core';
import { linkManifests, propertyOf, selectorsOf } from '@tessere/manifest';
import type { Manifest, ManifestSchema, ManifestType, TypeTable } from '@tessere/manifest';
import {
  EnvPlaceholder,
  Expression,
  FilePlaceholder,
  IdReference,
  ListValue,
  NodeKind,
  SecretPlaceholder,
  Template,
} from './Node';
import type { Attribute, AttributeValue, Node } from './Node';
import { findAliasTarget, isReferenceRule } from './Definitions';
import { cook, literalValue } from './Values';

// A table of types, with the qualified name of the type that declares them.
type TypeScope = {
  table: TypeTable;
  qualifier: string;
};

type ResolvedType = {
  name: string;
  type: ManifestType;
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

  /** @param defaultEngine The indicator of the distribution's default engine. */
  constructor(
    manifests: readonly Manifest[],
    private readonly defaultEngine: string,
  ) {
    this.topLevel = linkManifests(manifests);
  }

  /**
   * @param root The root block of a script that validated without errors.
   * @throws Error if the script does not match the manifests.
   */
  build(root: Node): ServiceModelNode {
    return new Build(this.topLevel, this.defaultEngine).run(root);
  }
}

// The state of building one model.
class Build {
  private readonly nodes = new Map<Node, ServiceModelNode>();
  private readonly definitions = new Map<string, ServiceModelNode>();
  // The blocks enclosing the one being filled, the root first.
  private readonly ancestors: Node[] = [];

  constructor(
    private readonly topLevel: TypeTable,
    private readonly defaultEngine: string,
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
      if (selectorsOf(items) === undefined) {
        continue;
      }
      for (const member of collection.children) {
        if (member.id === null || member.reference) {
          continue;
        }
        const node = this.createNode(member, this.resolve(member.name, scopes));
        this.nodes.set(member, node);
        this.definitions.set(member.id, node);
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
      ...(node.location === null ? {} : { source: node.location }),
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
      this.convert(value, propertyOf(schema, name)),
    ]);
    const children: Entry<ServiceModelNode | ServiceModelNode[]>[] = [];

    for (const child of node.children) {
      const property = propertyOf(schema, child.name);
      if (child.kind === NodeKind.Collection) {
        const items = property?.items;
        if (selectorsOf(items) === undefined) {
          attributes.push([child.name, child.children.map((member) => this.data(member, items))]);
        } else {
          children.push([child.name, child.children.map((member) => this.component(member, scopes))]);
        }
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
      return this.reference(value);
    }
    if (value instanceof EnvPlaceholder) {
      return {
        $__value__: 'placeholder',
        source: 'env',
        name: value.name,
        ...(value.defaultValue === undefined ? {} : { default: value.defaultValue }),
        secret: false,
        ...(value.location === null ? {} : { location: value.location }),
      };
    }
    if (value instanceof FilePlaceholder) {
      return {
        $__value__: 'placeholder',
        source: 'file',
        name: value.path,
        secret: false,
        ...(value.location === null ? {} : { location: value.location }),
      };
    }
    if (value instanceof SecretPlaceholder) {
      return {
        $__value__: 'placeholder',
        source: 'secret',
        name: value.name,
        secret: true,
        ...(value.location === null ? {} : { location: value.location }),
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
      ...(expression.location === null ? {} : { location: expression.location }),
    };
  }

  private reference(reference: IdReference): ServiceModelValue {
    const target = this.definitions.get(reference.id);
    if (target === undefined) {
      throw new Error(`Cannot build a service model: nothing is defined with the id '${reference.id}'`);
    }
    return { $__value__: 'reference', id: reference.id, target };
  }
}
