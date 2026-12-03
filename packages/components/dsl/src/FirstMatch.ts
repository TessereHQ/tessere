import { type Node, NodeKind } from './Node';
import { plainValue } from './Values';

/**
 * A block of a collection whose blocks are tried in order, the first that
 * matches being used (`x-tessere.firstMatch`, DSL-127), or that run in order
 * until one that gives an entry of `x-tessere.stopsAt` (DSL-136).
 */
export type Contender = {
  /** The block as it is written, which a warning is about. */
  block: Node;
  /**
   * The block whose attribute says whether it matches: the block itself, or
   * the definition an alias stands for. Undefined when that is not known,
   * such as for an alias that resolves to nothing.
   */
  decides: Node | undefined;
  /**
   * With `per`: what the block competes for, such as the events its `on`
   * takes. Undefined when that is not known, such as when it is not written
   * as a literal.
   */
  takes?: ReadonlySet<string> | undefined;
  /** With `per`: whether what it competes for is events. */
  events?: boolean;
};

export type FirstMatchOptions = {
  /** The attribute that says whether a block matches, such as `condition`. */
  attribute?: string | undefined;
  /** The attribute that says what a block competes for, such as `on`. */
  per?: string | undefined;
  /**
   * The entries a block always matches with, after which no block runs
   * (`x-tessere.stopsAt`, DSL-136), such as the `Workflow` of a route's
   * handler, which answers every request.
   */
  always?: readonly string[] | undefined;
};

/** A block that a block above it always takes first, and why. */
export type Unreached = { block: Node; message: string };

// A block above that always matches: one that gives an entry of `always`,
// which is its `entry`, or doesn't give the attribute, or gives `true`.
type Blocker = {
  block: Node;
  reason: 'given' | 'missing' | 'true';
  entry?: string;
  takes: ReadonlySet<string> | undefined;
};

/**
 * The blocks of a collection that are never reached, because a block above
 * them always matches first (DSL-127). Without `per`, every block competes for
 * everything, so the first block that always matches hides every block after
 * it. With `per`, a block is hidden only when the blocks above it that always
 * match take everything it takes between them. A block that gives an entry of
 * `always` always matches. A block whose attribute is an expression may or may
 * not match, so it hides nothing, and neither does one that is hidden itself,
 * nor, with `always` alone, one that gives none of its entries.
 */
export function unreachedBlocks(contenders: readonly Contender[], options: FirstMatchOptions): Unreached[] {
  const always: Blocker[] = [];
  const unreached: Unreached[] = [];
  for (const contender of contenders) {
    const blockers = blockersOf(contender, always, options.per !== undefined);
    if (blockers.length > 0) {
      unreached.push({ block: contender.block, message: messageOf(contender, blockers, options) });
      continue;
    }
    const matches = contender.decides === undefined ? undefined : alwaysMatches(contender.decides, options);
    if (matches !== undefined && (options.per === undefined || contender.takes !== undefined)) {
      always.push({ block: contender.block, ...matches, takes: contender.takes });
    }
  }
  return unreached;
}

function alwaysMatches(
  node: Node,
  { attribute, always = [] }: FirstMatchOptions,
): Pick<Blocker, 'reason' | 'entry'> | undefined {
  const entries = [...node.attributes, ...node.children.filter(({ kind }) => kind === NodeKind.Instance)];
  const entry = entries.find(({ name }) => always.includes(name))?.name;
  if (entry !== undefined) {
    return { reason: 'given', entry };
  }
  if (attribute === undefined) {
    return undefined;
  }
  const given = node.attributes.find(({ name }) => name === attribute);
  if (given === undefined) {
    return { reason: 'missing' };
  }
  return plainValue(given.value) === true ? { reason: 'true' } : undefined;
}

// The blocks above that hide this one: without `per`, the first that always
// matches; with it, those that take part of what this one takes, if together
// they take all of it. A block that takes nothing hides behind nothing, since
// it is reported as taking nothing on its own (DSL-113).
function blockersOf(contender: Contender, always: readonly Blocker[], competing: boolean): Blocker[] {
  if (!competing) {
    return always.slice(0, 1);
  }
  const { takes } = contender;
  if (takes === undefined || takes.size === 0) {
    return [];
  }
  const blockers = always.filter((blocker) => [...takes].some((each) => blocker.takes?.has(each) === true));
  const covered = [...takes].every((each) => blockers.some((blocker) => blocker.takes?.has(each) === true));
  return covered ? blockers : [];
}

function labelOf(block: Node): string | undefined {
  if (block.id === null) {
    return undefined;
  }
  return block.reference ? `${block.name}(@${block.id})` : `${block.name}(${block.id})`;
}

function joined(names: readonly string[], last = 'and'): string {
  return names.length === 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${last} ${names.at(-1) ?? ''}`;
}

// Such as "a Workflow or an Agent".
function anyOf(entries: readonly string[]): string {
  return joined(
    entries.map((entry) => `${/^[aeiou]/i.test(entry) ? 'an' : 'a'} ${entry}`),
    'or',
  );
}

// Such as "Responder(missing) is never reached: Responder(greeting) above it
// has no condition, so it always matches first", or "Handler(late) is never
// reached: Handler(@check) above it has a Workflow, so no Handler after it
// runs".
function messageOf(contender: Contender, blockers: readonly Blocker[], { attribute, per }: FirstMatchOptions): string {
  const label = labelOf(contender.block);
  const one = blockers.length === 1;
  const names = joined(blockers.map(({ block }) => labelOf(block) ?? `a ${block.name}`));
  let lacks: string;
  if (blockers.every(({ reason }) => reason === 'given')) {
    lacks = `${one ? 'has' : 'each have'} ${anyOf([...new Set(blockers.map(({ entry }) => entry ?? ''))])}`;
  } else if (blockers.some(({ reason }) => reason === 'given')) {
    lacks = 'always match';
  } else if (blockers.every(({ reason }) => reason === 'missing')) {
    lacks = `${one ? 'has' : 'have'} no ${attribute}`;
  } else if (blockers.every(({ reason }) => reason === 'true')) {
    lacks = `${one ? 'has' : 'each have'} a ${attribute} that is always true`;
  } else {
    lacks = `have no ${attribute}, or one that is always true`;
  }
  let why: string;
  if (per === undefined && blockers.every(({ reason }) => reason === 'given')) {
    why = `so no ${contender.block.name} after it runs`;
  } else if (per === undefined) {
    why = 'so it always matches first';
  } else if (contender.events === true) {
    why = `and ${one ? 'takes' : 'between them take'} every event that ${label ?? 'this one'} takes`;
  } else {
    why = `and ${one ? 'has' : 'between them have'} every ${per} that ${label ?? 'this one'} has`;
  }
  return `${label ?? `This ${contender.block.name}`} is never reached: ${names} above it ${lacks}, ${why}`;
}
