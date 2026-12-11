import { propertyOf, selectorsOf } from '@tessere/manifest';
import type {
  ComponentSelector,
  IdReferenceRule,
  IdRule,
  ManifestSchema,
  ManifestType,
  TypeTable,
} from '@tessere/manifest';
import { NodeKind } from './Node';
import type { Node, SourceLocation } from './Node';
import { unquote } from './Values';

/** A block that a script's references can refer to (DSL-062). */
export type Definition = {
  readonly node: Node;
  /** The kind of its type, `schema` for a named schema, or undefined where the manifests don't describe it. */
  readonly kind: string | undefined;
  readonly type: ManifestType | undefined;
};

/** A definition of a script, as an editor shows it, such as where a reference leads. */
export type ScriptDefinition = {
  readonly id: string;
  /** The block's type, as written, such as `Workflow`. */
  readonly type: string;
  /** Its type's kind, such as `workflow`, `schema` for a named schema, or undefined where the manifests don't say. */
  readonly kind: string | undefined;
  readonly location: SourceLocation | null;
  /** What its `description` attribute says, if it has one. */
  readonly description: string | undefined;
};

/**
 * The definitions of a script, by id: the blocks with ids directly in the
 * collections of its root block (DSL-062), once its collections are known
 * (DSL-043, DSL-126), with the blocks whose id a definition before them
 * already has.
 *
 * @param tables The type tables of the root block, nearest first.
 */
export function collectDefinitions(
  root: Node,
  rootSchema: ManifestSchema | undefined,
  tables: readonly TypeTable[],
): { definitions: Map<string, Definition>; repeated: Node[] } {
  const definitions = new Map<string, Definition>();
  const repeated: Node[] = [];
  for (const collection of root.children) {
    if (collection.kind !== NodeKind.Collection) {
      continue;
    }
    const items = propertyOf(rootSchema, collection.name)?.items;
    for (const member of collection.children) {
      if (member.id === null || member.reference) {
        continue;
      }
      if (definitions.has(member.id)) {
        repeated.push(member);
        continue;
      }
      if (items?.['x-tessere']?.schema !== undefined) {
        definitions.set(member.id, { node: member, kind: 'schema', type: undefined });
        continue;
      }
      const type = selectorsOf(items) ? findType(tables, member.name) : undefined;
      definitions.set(member.id, { node: member, kind: type?.kind, type });
    }
  }
  return { definitions, repeated };
}

/** A definition as an editor shows it. */
export function scriptDefinitionOf(id: string, { node, kind }: Definition): ScriptDefinition {
  const description = node.attributes.find(({ name }) => name === 'description')?.value;
  return {
    id,
    type: node.name,
    kind,
    location: node.location,
    description: typeof description === 'string' && /^["']/.test(description) ? unquote(description) : undefined,
  };
}

/** Whether a type's id refers to a definition of a kind (DSL-107). */
export function isReferenceRule(rule: IdRule): rule is IdReferenceRule {
  return typeof rule === 'object';
}

/**
 * The type a block's name resolves to (DSL-070): the first of the tables,
 * nearest first, that has a type of that name.
 */
export function findType(tables: readonly TypeTable[], name: string): ManifestType | undefined {
  for (const table of tables) {
    if (Object.hasOwn(table, name)) {
      return table[name];
    }
  }
  return undefined;
}

/** Whether a component child or collection accepts a type, by its kind or its name (DSL-071). */
export function isAccepted(selectors: readonly ComponentSelector[], name: string, type: ManifestType): boolean {
  return selectors.some((selector) => selector.kind === type.kind || selector.type === name);
}

/**
 * The definition an alias such as `Handler(@id)` stands for (DSL-106,
 * DSL-108): the nearest block with that type name and id, among the entries
 * of the collections of the blocks enclosing the alias, nearest first, the
 * root last. An alias is never the definition of another.
 *
 * @param ancestors The blocks enclosing the alias, the root first.
 * @param except A block that is not the definition, such as one written with
 *   an id of its own in place of the alias (DSL-135).
 * @returns The definition, the collection that holds it, and the index in
 *   `ancestors` of the block whose collection that is.
 */
export function findAliasTarget(
  ancestors: readonly Node[],
  alias: Node,
  except?: Node,
): { node: Node; collection: Node; owner: number } | undefined {
  for (let owner = ancestors.length - 1; owner >= 0; owner -= 1) {
    for (const child of ancestors[owner]?.children ?? []) {
      if (child.kind !== NodeKind.Collection) {
        continue;
      }
      const node = child.children.find(
        (member) =>
          member !== except &&
          member.kind === NodeKind.Instance &&
          !member.reference &&
          member.name === alias.name &&
          member.id === alias.id,
      );
      if (node !== undefined) {
        return { node, collection: child, owner };
      }
    }
  }
  return undefined;
}

/**
 * The id that the nearest block written `Type(@id)` refers to, among a block
 * and those enclosing it, the root first and the block last: the definition
 * a `schemaOf` schema, a `$target` of `keysOf`, or a reference `within` a
 * definition belongs to, when the block itself does not name one, such as a
 * call of a test's mock of a connector. Undefined if there is none.
 */
export function nearestTarget(ancestors: readonly Node[]): string | undefined {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index];
    if (node?.reference === true && node.id !== null) {
      return node.id;
    }
  }
  return undefined;
}

/**
 * The ids an alias of this type name could refer to from where it is: those
 * of the definitions with that name in the collections of the blocks
 * enclosing it.
 */
export function aliasCandidates(ancestors: readonly Node[], name: string): string[] {
  const ids = ancestors.flatMap((ancestor) =>
    ancestor.children
      .filter((child) => child.kind === NodeKind.Collection)
      .flatMap((collection) =>
        collection.children.flatMap((member) =>
          member.kind === NodeKind.Instance && !member.reference && member.name === name && member.id !== null
            ? [member.id]
            : [],
        ),
      ),
  );
  return [...new Set(ids)];
}
