import type { DebugPlace, ServiceModelNode } from '@tessere/core';
import { BREAKPOINT_KINDS } from '@tessere/core';

/**
 * The definitions of a service model that breakpoints can go on: those whose
 * kind has points a breakpoint pauses at (`BREAKPOINT_KINDS`), each with its
 * place in the script, once. A definition without a place, such as one built
 * in code, has none. A definition that imports put in more than one place
 * (DSL-085) is at one place in its file, and is given once for each copy.
 */
export function debugPlaces(model: ServiceModelNode): DebugPlace[] {
  const kinds = new Set(BREAKPOINT_KINDS);
  const places: DebugPlace[] = [];
  const seen = new Set<ServiceModelNode>();
  const visit = (node: ServiceModelNode): void => {
    if (seen.has(node)) {
      return;
    }
    seen.add(node);
    if (kinds.has(node.kind) && node.source !== undefined) {
      places.push({
        kind: node.kind,
        type: node.type,
        ...(node.id === undefined ? {} : { id: node.id }),
        source: node.source,
      });
    }
    for (const child of Object.values(node.children).flat()) {
      visit(child);
    }
  };
  visit(model);
  return places;
}
