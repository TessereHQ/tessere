import { IdReference, ListValue, NodeKind, ObjectValue } from './Node';
import type { AttributeValue, Node, SourceLocation, TypeExpression } from './Node';

// Where the ids of a script are written, for an editor to go from a
// reference to what it names, and from a block to the references to it.

/** An id where it is written: its range covers the id alone, without an `@`. */
export type IdSite = {
  readonly id: string;
  /** The type of the block whose header it is in, such as `Workflow`, or undefined for an `@id` value. */
  readonly type: string | undefined;
  readonly location: SourceLocation;
};

/** The ids of a script, in every file of it. */
export type ScriptIds = {
  /** The blocks with an id of their own, at any depth, where their ids are written. */
  readonly blocks: readonly IdSite[];
  /**
   * The references to ids: `@id` values, blocks written `Type(@id)`, and
   * named schemas written as types, as in `address: @address`.
   */
  readonly references: readonly IdSite[];
};

// Where the id of an `@id` is, without its `@`.
function idOf(reference: IdReference): IdSite | undefined {
  const { location } = reference;
  return location === null
    ? undefined
    : { id: reference.id, type: undefined, location: { ...location, column: location.column + 1 } };
}

function referencesIn(value: AttributeValue, found: IdSite[]): void {
  if (value instanceof IdReference) {
    const site = idOf(value);
    if (site !== undefined) {
      found.push(site);
    }
  } else if (value instanceof ListValue) {
    value.items.forEach((item) => {
      referencesIn(item, found);
    });
  } else if (value instanceof ObjectValue) {
    value.entries.forEach((entry) => {
      referencesIn(entry.value, found);
    });
  }
}

function referencesOfType(type: TypeExpression | undefined, found: IdSite[]): void {
  switch (type?.kind) {
    case 'reference': {
      const site = idOf(type.reference);
      if (site !== undefined) {
        found.push(site);
      }
      return;
    }
    case 'list':
      referencesOfType(type.items, found);
      return;
    case 'map':
      referencesOfType(type.values, found);
      return;
    case 'word':
    case 'enum':
    case undefined:
      return;
  }
}

/** The ids of the blocks below `nodes`, imports spliced in, and the references to ids. */
export function idsOf(nodes: readonly Node[]): ScriptIds {
  const blocks: IdSite[] = [];
  const references: IdSite[] = [];
  const visit = (node: Node): void => {
    if (node.kind === NodeKind.Instance && node.id !== null && node.idLocation !== null) {
      (node.reference ? references : blocks).push({ id: node.id, type: node.name, location: node.idLocation });
    }
    for (const attribute of node.attributes) {
      referencesIn(attribute.value, references);
    }
    referencesOfType(node.declaration?.type, references);
    if (node.declaration?.defaultValue !== undefined) {
      referencesIn(node.declaration.defaultValue, references);
    }
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return { blocks, references };
}
