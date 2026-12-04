import { resolve } from 'node:path';
import type { DebugPlace } from '@tessere/core';
import { BREAKPOINT_KINDS } from '@tessere/core';

/** A hit count's test of how many times its breakpoint has been reached, the time it is reached now included. */
export type HitTest = (hits: number) => boolean;

/** A part of a logpoint's message: text, or an expression, written between `{` and `}`, whose value takes its place. */
export type MessagePart = string | { readonly expression: string };

/** A breakpoint the session pauses at, or a logpoint it writes at, on a line that has a place. */
export type Breakpoint = {
  /** Its id, which the debugger knows it by. */
  readonly id: number;
  /** Its line, zero-based, as places count them. */
  readonly line: number;
  /** An expression, which pauses where its value is truthy. Undefined to pause every time. */
  readonly condition?: string | undefined;
  /** Its hit count, as the debugger wrote it, such as `>= 5`. Undefined to pause every time. */
  readonly hitCondition?: string | undefined;
  /** The test of its hit count. */
  readonly hits?: HitTest | undefined;
  /** Its message, as the debugger wrote it, for a logpoint, which writes it rather than pause. */
  readonly logMessage?: string | undefined;
  /** The parts of a logpoint's message. */
  readonly message?: readonly MessagePart[] | undefined;
};

/** What a debugger sets a breakpoint as: the parts that, set again unchanged, keep it. */
export type BreakpointSetting = Pick<Breakpoint, 'line' | 'condition' | 'hitCondition' | 'logMessage'>;

/** Why a breakpoint is unverified on a line that has no place: where breakpoints go. */
export const NO_PLACE = `A breakpoint goes on a definition of kind ${list(BREAKPOINT_KINDS)}, and this line has none`;

function list(kinds: readonly string[]): string {
  return kinds.length < 2 ? kinds.join('') : `${kinds.slice(0, -1).join(', ')} or ${kinds.at(-1) ?? ''}`;
}

const HIT_COUNT = /^\s*(>=|<=|==|=|>|<|%)?\s*(\d+)\s*$/;

/**
 * The test of a hit count: a number, such as `5`, pauses from the fifth time
 * its breakpoint is reached on; `> 5` after the fifth time; `= 5` or `== 5`
 * the fifth time only; `< 5` before it; `<= 5` up to it; and `% 5` every
 * fifth time.
 *
 * @throws Error if the text is none of these.
 */
export function hitTest(text: string): HitTest {
  const match = HIT_COUNT.exec(text);
  const count = match === null ? Number.NaN : Number(match[2]);
  const operator = match?.[1] ?? '>=';
  if (!Number.isSafeInteger(count) || (operator === '%' && count === 0)) {
    throw new Error(
      `'${text}' is not a hit count: give a number, such as 5, to pause from the fifth time, or a number after >, >=, =, <, <= or %`,
    );
  }
  switch (operator) {
    case '>':
      return (hits) => hits > count;
    case '=':
    case '==':
      return (hits) => hits === count;
    case '<':
      return (hits) => hits < count;
    case '<=':
      return (hits) => hits <= count;
    case '%':
      return (hits) => hits % count === 0;
    default:
      return (hits) => hits >= count;
  }
}

/**
 * The parts of a logpoint's message: each expression between `{` and `}`,
 * whose braces may hold others, as an object's, and the text around them. A
 * `{` without its `}` is text.
 */
export function messageParts(text: string): readonly MessagePart[] {
  const parts: MessagePart[] = [];
  let literal = '';
  let index = 0;
  while (index < text.length) {
    const end = text[index] === '{' ? closingBrace(text, index) : -1;
    if (end === -1) {
      literal += text.charAt(index);
      index += 1;
      continue;
    }
    if (literal !== '') {
      parts.push(literal);
      literal = '';
    }
    parts.push({ expression: text.slice(index + 1, end) });
    index = end + 1;
  }
  if (literal !== '') {
    parts.push(literal);
  }
  return parts;
}

// The index of the `}` that closes the `{` at an index, or -1 if none does.
function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') {
      depth += 1;
    } else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return -1;
}

/**
 * The breakpoints a debugger has set, by file, on the lines of the places
 * that breakpoints go on (section 5 of the proposal), which a point's source
 * is matched against, by file and line. A definition that imports put in more
 * than one place is one line, which matches each copy. Files are absolute
 * paths of the service's machine.
 */
export class Breakpoints {
  private readonly places = new Map<string, Set<number>>();
  private readonly set = new Map<string, readonly Breakpoint[]>();
  private readonly counts = new Map<number, number>();

  constructor(places: readonly DebugPlace[]) {
    for (const { source } of places) {
      if (source.file !== null) {
        const file = resolve(source.file);
        const lines = this.places.get(file) ?? new Set<number>();
        lines.add(source.line);
        this.places.set(file, lines);
      }
    }
  }

  /** Whether a breakpoint can go on a line of a file. */
  hasPlace(file: string, line: number): boolean {
    return this.places.get(file)?.has(line) === true;
  }

  /**
   * The breakpoint of a file that a debugger sets again unchanged, on the same
   * line, with the same condition, hit count and message, so that it keeps its
   * id and the times it has been reached: a debugger sends every breakpoint of
   * a file whenever one of them changes. One whose id is taken, by a
   * breakpoint set alike before it, isn't.
   */
  same(file: string, setting: BreakpointSetting, taken: ReadonlySet<number> = new Set()): Breakpoint | undefined {
    return this.set
      .get(file)
      ?.find(
        (breakpoint) =>
          !taken.has(breakpoint.id) &&
          breakpoint.line === setting.line &&
          breakpoint.condition === setting.condition &&
          breakpoint.hitCondition === setting.hitCondition &&
          breakpoint.logMessage === setting.logMessage,
      );
  }

  /** Sets the breakpoints of a file, in place of those it had, which forget the times they were reached. */
  replace(file: string, breakpoints: readonly Breakpoint[]): void {
    const kept = new Set(breakpoints.map(({ id }) => id));
    for (const { id } of this.set.get(file) ?? []) {
      if (!kept.has(id)) {
        this.counts.delete(id);
      }
    }
    if (breakpoints.length === 0) {
      this.set.delete(file);
    } else {
      this.set.set(file, breakpoints);
    }
  }

  /** The breakpoints on a line of a file. */
  at(file: string, line: number): readonly Breakpoint[] {
    return this.set.get(file)?.filter((breakpoint) => breakpoint.line === line) ?? [];
  }

  /** Counts a time a breakpoint is reached, and gives how many times it has been. */
  hit(id: number): number {
    const hits = (this.counts.get(id) ?? 0) + 1;
    this.counts.set(id, hits);
    return hits;
  }

  /** Whether a file has any breakpoint, so that a point elsewhere needs no more look. */
  inFile(file: string): boolean {
    return this.set.has(file);
  }

  /** Clears every breakpoint, for a debugger that leaves. */
  clear(): void {
    this.set.clear();
    this.counts.clear();
  }
}
