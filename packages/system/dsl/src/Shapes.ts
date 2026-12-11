import { propertyOf, selectorsOf } from '@tessere/manifest';
import type { ManifestSchema, TypeTable } from '@tessere/manifest';
import { SCHEMA_TYPES } from '@tessere/schema';
import { findType, isAccepted } from './Definitions';
import { inlineCollectionOf } from './Inline';
import { Attribute, ListValue, Node, NodeKind } from './Node';
import type { AttributeValue, SourceLocation, TypeExpression } from './Node';

/**
 * The words that name a type where a schema writes its type (DSL-116). There
 * is no `array`: a list is written with a `-` item, or as `[T]`.
 */
export const TYPE_WORDS: readonly string[] = SCHEMA_TYPES.filter((type) => type !== 'array');

// The roots already shaped, so that shaping a tree twice changes nothing.
const shaped = new WeakSet<Node>();

/**
 * Gives a parsed script the shape its manifests describe, before it is
 * validated and its model built. A script writes a child and a collection
 * alike, as a name with its entries below it (DSL-043), so a block that
 * fills a collection becomes a collection node, with its blocks as members.
 * And a schema block's notation, `name: type`, `- item`, `[T]` and `map(T)`,
 * is read into the blocks and keywords of the schema language (DSL-116), as
 * synthetic `Properties`, `Property`, `Items` and `Values` blocks and `type`,
 * `format`, `enum`, `required` and `default` attributes, which the rest of
 * the DSL reads.
 *
 * It changes the tree in place, and does nothing to a tree it has already
 * shaped. A block whose type isn't known is left as it is, for the
 * validator to report.
 *
 * @param topLevel The distribution's top-level types.
 */
export function shapeTree(root: Node, topLevel: TypeTable): void {
  if (shaped.has(root)) {
    return;
  }
  shaped.add(root);
  const type = findType([topLevel], root.name);
  if (type !== undefined) {
    shapeBlock(root, type.schema, [type.types ?? {}, topLevel]);
  }
}

function shapeBlock(node: Node, schema: ManifestSchema, tables: readonly TypeTable[]): void {
  node.children = node.children.map((child) => shapeEntry(child, schema, tables));
}

// One entry of a component's body: a collection the manifest declares, a
// child, or a block of an inline collection (DSL-126).
function shapeEntry(child: Node, schema: ManifestSchema, tables: readonly TypeTable[]): Node {
  if (child.kind === NodeKind.Collection) {
    const items = propertyOf(schema, child.name)?.items;
    child.children = child.children.map((member) => shapeMember(member, items, tables));
    return child;
  }
  if (child.kind !== NodeKind.Instance || child.item) {
    return child;
  }
  if (Object.hasOwn(schema.properties ?? {}, child.name)) {
    const property = propertyOf(schema, child.name);
    const items = property?.items;
    if (items !== undefined && child.declaration === undefined) {
      const collection = toCollection(child);
      collection.children = collection.children.map((member) => shapeMember(member, items, tables));
      return collection;
    }
    return shapeMember(child, property, tables);
  }
  const inline = inlineCollectionOf(schema, child, tables);
  return inline === undefined ? child : shapeMember(child, propertyOf(schema, inline)?.items, tables);
}

// A block that fills a property: a schema block, read into the schema
// language, or a component, shaped against its own type.
function shapeMember(node: Node, property: ManifestSchema | undefined, tables: readonly TypeTable[]): Node {
  if (node.kind !== NodeKind.Instance) {
    return node;
  }
  if (property?.['x-tessere']?.schema !== undefined) {
    if (!node.reference) {
      readNotation(node, 'block');
    }
    return node;
  }
  const selectors = selectorsOf(property);
  if (selectors === undefined || node.declaration !== undefined) {
    return node;
  }
  const type = findType(tables, node.name);
  if (type !== undefined && isAccepted(selectors, node.name, type)) {
    shapeBlock(node, type.schema, [type.types ?? {}, ...tables]);
  }
  return node;
}

// A block written under a collection's name, as the collection it is. Its id
// and attributes go with it, for the validator to report, since a collection
// has neither.
function toCollection(block: Node): Node {
  const collection = Node.createCollection(block.name);
  collection.location = block.location;
  collection.end = block.end;
  collection.incomplete = block.incomplete;
  collection.id = block.id;
  collection.reference = block.reference;
  collection.attributes = block.attributes;
  collection.children = block.children;
  return collection;
}

function synthetic(name: string, value: AttributeValue, location: SourceLocation | null): Attribute {
  const attribute = new Attribute(name, value, location);
  attribute.synthetic = true;
  return attribute;
}

function syntheticBlock(name: string, location: SourceLocation | null): Node {
  const node = Node.createInstance(name);
  node.location = location;
  node.synthetic = true;
  return node;
}

// Reads a schema's notation (DSL-116) into the schema language: the type
// written after a colon into keywords or a block; each `name: type` below
// it into a `Property(name)` of its `Properties`, required unless it says
// `?` or gives a default; and its `-` item into its `Items`. `Rules`, written
// under their name, become the collection they are.
function readNotation(node: Node, role: 'block' | 'property' | 'item'): void {
  const declaration = node.declaration;
  node.declaration = undefined;
  if (declaration?.type !== undefined) {
    readType(node, declaration.type);
  }
  // In a map, Values is the schema of its values. Elsewhere, Values: type is
  // a property of that name, unless it has an id, which no property has.
  const map = declaration?.type?.kind === 'word' && declaration.type.name === 'map';
  const children: Node[] = [];
  let properties: Node | undefined;
  for (const child of node.children) {
    const values = child.name === 'Values' && (map || child.declaration === undefined || child.id !== null);
    if (child.kind !== NodeKind.Instance) {
      children.push(child);
    } else if (values) {
      readNotation(child, 'item');
      children.push(child);
    } else if (child.item) {
      readNotation(child, 'item');
      child.item = false;
      child.name = 'Items';
      child.synthetic = true;
      children.push(child);
    } else if (child.declaration !== undefined) {
      readNotation(child, 'property');
      if (properties === undefined) {
        properties = Node.createCollection('Properties');
        properties.location = child.location;
        properties.synthetic = true;
        children.push(properties);
      }
      properties.addChild(child);
    } else if (child.name === 'Rules' && role === 'block') {
      children.push(toCollection(child));
    } else {
      children.push(child);
    }
  }
  node.children = children;
  node.optional = declaration?.optional === true;
  if (role !== 'property') {
    return;
  }
  node.id = node.name;
  node.name = 'Property';
  node.synthetic = true;
  if (declaration?.defaultValue !== undefined) {
    node.attributes.push(synthetic('default', declaration.defaultValue, node.location));
  } else if (!node.optional) {
    node.attributes.push(synthetic('required', 'true', node.location));
  }
}

// A type written after a colon, as the keywords or blocks that say it: a
// type word as `type`, another word as the `format` it names, a named schema
// as `type = @name`, the values of an enum as `enum`, `[T]` as `Items` and
// `map(T)` as `Values`.
function readType(node: Node, type: TypeExpression): void {
  const add = (name: string, value: AttributeValue): void => {
    node.attributes.unshift(synthetic(name, value, type.location));
  };
  switch (type.kind) {
    case 'word':
      add(TYPE_WORDS.includes(type.name) ? 'type' : 'format', `"${type.name}"`);
      return;
    case 'reference':
      add('type', type.reference);
      return;
    case 'enum':
      add('enum', new ListValue(type.values));
      return;
    case 'list': {
      const items = syntheticBlock('Items', type.location);
      readType(items, type.items);
      node.children.unshift(items);
      return;
    }
    case 'map': {
      const values = syntheticBlock('Values', type.location);
      readType(values, type.values);
      node.children.unshift(values);
      return;
    }
  }
}
