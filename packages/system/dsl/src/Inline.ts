import { propertyOf, selectorsOf } from '@tessere/manifest';
import type { ManifestSchema, TypeTable } from '@tessere/manifest';
import { findType, isAccepted } from './Definitions';
import { Node, NodeKind } from './Node';

/** The name of the blocks of a collection of named schemas (DSL-120). */
export const SCHEMA_BLOCK = 'Schema';

/** Whether a property is a collection whose blocks are written directly in a body (DSL-126). */
export function isInline(property: ManifestSchema | undefined): boolean {
  return property?.['x-tessere']?.inline === true && property.items !== undefined;
}

/** The inline collections of a schema, by name, in the order it declares them. */
export function inlineCollections(schema: ManifestSchema | undefined): [string, ManifestSchema][] {
  return Object.entries(schema?.properties ?? {}).filter(([, property]) => isInline(property));
}

/**
 * The inline collection that a block written in a body belongs to (DSL-126):
 * for a block whose name is not one of the schema's properties, the first
 * inline collection that accepts the type its name resolves to, or, named
 * `Schema`, the one that holds schema blocks. Undefined for any other block.
 *
 * @param tables The types the block's name resolves against, nearest first.
 */
export function inlineCollectionOf(
  schema: ManifestSchema | undefined,
  node: Node,
  tables: readonly TypeTable[],
): string | undefined {
  if (node.kind !== NodeKind.Instance || Object.hasOwn(schema?.properties ?? {}, node.name)) {
    return undefined;
  }
  const type = findType(tables, node.name);
  for (const [name, { items }] of inlineCollections(schema)) {
    if (items?.['x-tessere']?.schema !== undefined) {
      if (node.name === SCHEMA_BLOCK) {
        return name;
      }
      continue;
    }
    const selectors = selectorsOf(items);
    if (selectors !== undefined && type !== undefined && isAccepted(selectors, node.name, type)) {
      return name;
    }
  }
  return undefined;
}

/**
 * Gathers the blocks written directly in a body into the inline collections
 * they belong to (DSL-126), throughout the tree below a script's root block.
 * Each such collection becomes a collection node marked `inline`, at the
 * position of its first block, with its blocks in the order they are written,
 * so that every later step treats it as any other collection. A block that no
 * collection accepts stays where it is, for the validator to report.
 *
 * It changes the tree in place, and does nothing to a tree it has already
 * gathered.
 *
 * @param topLevel The distribution's top-level types.
 */
export function groupInline(root: Node, topLevel: TypeTable): void {
  const type = findType([topLevel], root.name);
  if (type !== undefined) {
    group(root, type.schema, [type.types ?? {}, topLevel]);
  }
}

// Gathers the blocks of one body, then does the same inside each component
// block of it.
function group(node: Node, schema: ManifestSchema, tables: readonly TypeTable[]): void {
  const children: Node[] = [];
  const collections = new Map<string, Node>();
  for (const child of node.children) {
    const name = inlineCollectionOf(schema, child, tables);
    if (name === undefined) {
      children.push(child);
      descend(child, propertyOf(schema, child.name), tables);
      continue;
    }
    let collection = collections.get(name);
    if (collection === undefined) {
      collection = Node.createCollection(name);
      collection.location = child.location;
      collection.inline = true;
      // A body an entry of which couldn't be read may hold more of its blocks.
      collection.incomplete = node.incomplete;
      collections.set(name, collection);
      children.push(collection);
    }
    collection.addChild(child);
    member(child, propertyOf(schema, name)?.items, tables);
  }
  node.children = children;
}

// A component child, or each block of a collection of components. Data
// children and schema blocks hold no components.
function descend(child: Node, property: ManifestSchema | undefined, tables: readonly TypeTable[]): void {
  if (child.kind === NodeKind.Collection) {
    for (const each of child.children) {
      member(each, property?.items, tables);
    }
  } else if (child.kind === NodeKind.Instance) {
    member(child, property, tables);
  }
}

// A block that fills a component child or a collection's item: its own body,
// against its type, if the property accepts it.
function member(node: Node, property: ManifestSchema | undefined, tables: readonly TypeTable[]): void {
  const selectors = selectorsOf(property);
  const type = node.kind === NodeKind.Instance ? findType(tables, node.name) : undefined;
  if (selectors === undefined || type === undefined || !isAccepted(selectors, node.name, type)) {
    return;
  }
  group(node, type.schema, [type.types ?? {}, ...tables]);
}
