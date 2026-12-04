import { resolve } from 'node:path';
import type { DebugPlace } from '@tessere/core';
import { BREAKPOINT_KINDS } from '@tessere/core';

/** A breakpoint the session pauses at, on a line that has a place. */
export type Breakpoint = {
  /** Its id, which the debugger knows it by. */
  readonly id: number;
  /** Its line, zero-based, as places count them. */
  readonly line: number;
  /** An expression, which pauses where its value is truthy. Undefined to pause every time. */
  readonly condition?: string | undefined;
};

/** Why a breakpoint is unverified on a line that has no place: where breakpoints go. */
export const NO_PLACE = `A breakpoint goes on a definition of kind ${list(BREAKPOINT_KINDS)}, and this line has none`;

function list(kinds: readonly string[]): string {
  return kinds.length < 2 ? kinds.join('') : `${kinds.slice(0, -1).join(', ')} or ${kinds.at(-1) ?? ''}`;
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

  /** Sets the breakpoints of a file, in place of those it had. */
  replace(file: string, breakpoints: readonly Breakpoint[]): void {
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

  /** Whether a file has any breakpoint, so that a point elsewhere needs no more look. */
  inFile(file: string): boolean {
    return this.set.has(file);
  }

  /** Clears every breakpoint, for a debugger that leaves. */
  clear(): void {
    this.set.clear();
  }
}
