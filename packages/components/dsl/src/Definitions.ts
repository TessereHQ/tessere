import type { ComponentSelector, IdReferenceRule, IdRule, ManifestType, TypeTable } from '@tessere/manifest';
import { NodeKind } from './Node';
import type { Node } from './Node';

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
 * @returns The definition, and the index in `ancestors` of the block whose
 *   collection holds it.
 */
export function findAliasTarget(ancestors: readonly Node[], alias: Node): { node: Node; owner: number } | undefined {
  for (let owner = ancestors.length - 1; owner >= 0; owner -= 1) {
    for (const child of ancestors[owner]?.children ?? []) {
      if (child.kind !== NodeKind.Collection) {
        continue;
      }
      const node = child.children.find(
        (member) =>
          member.kind === NodeKind.Instance &&
          !member.reference &&
          member.name === alias.name &&
          member.id === alias.id,
      );
      if (node !== undefined) {
        return { node, owner };
      }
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
