import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import type { DebugPlace } from '@tessere/core';
import { Breakpoints, hitTest, messageParts, NO_PLACE } from './Breakpoints';

function place(file: string | null, line: number): DebugPlace {
  return { kind: 'step', type: 'DataStep', source: { file, importChain: [], line, column: 4 } };
}

describe('breakpoints', () => {
  const places = [place('/app/index.tess', 3), place('/app/index.tess', 7), place('lib/steps.tess', 2), place(null, 1)];

  it('go on the lines of places, by absolute path', () => {
    const breakpoints = new Breakpoints(places);
    expect(breakpoints.hasPlace('/app/index.tess', 3)).toBe(true);
    expect(breakpoints.hasPlace('/app/index.tess', 4)).toBe(false);
    expect(breakpoints.hasPlace(resolve('lib/steps.tess'), 2)).toBe(true);
    expect(breakpoints.hasPlace('/elsewhere.tess', 3)).toBe(false);
  });

  it('are replaced by file, and cleared', () => {
    const breakpoints = new Breakpoints(places);
    breakpoints.replace('/app/index.tess', [
      { id: 1, line: 3 },
      { id: 2, line: 7, condition: 'x' },
    ]);
    expect(breakpoints.inFile('/app/index.tess')).toBe(true);
    expect(breakpoints.at('/app/index.tess', 7)).toEqual([{ id: 2, line: 7, condition: 'x' }]);
    breakpoints.replace('/app/index.tess', [{ id: 3, line: 3 }]);
    expect(breakpoints.at('/app/index.tess', 7)).toEqual([]);
    expect(breakpoints.at('/app/index.tess', 3)).toEqual([{ id: 3, line: 3 }]);
    breakpoints.replace('/app/index.tess', []);
    expect(breakpoints.inFile('/app/index.tess')).toBe(false);
    breakpoints.replace('/app/index.tess', [{ id: 4, line: 3 }]);
    breakpoints.clear();
    expect(breakpoints.at('/app/index.tess', 3)).toEqual([]);
    expect(breakpoints.at('/other.tess', 3)).toEqual([]);
  });

  it('count the times each is reached, which one set again unchanged keeps, and one replaced forgets', () => {
    const breakpoints = new Breakpoints(places);
    breakpoints.replace('/app/index.tess', [
      { id: 1, line: 3, hitCondition: '2' },
      { id: 2, line: 7 },
    ]);
    expect(breakpoints.hit(1)).toBe(1);
    expect(breakpoints.hit(1)).toBe(2);
    expect(breakpoints.hit(2)).toBe(1);
    expect(breakpoints.same('/app/index.tess', { line: 3, hitCondition: '2' })?.id).toBe(1);
    expect(breakpoints.same('/app/index.tess', { line: 3, hitCondition: '2' }, new Set([1]))).toBeUndefined();
    expect(breakpoints.same('/app/index.tess', { line: 3, hitCondition: '3' })).toBeUndefined();
    expect(breakpoints.same('/app/index.tess', { line: 3, condition: 'x', hitCondition: '2' })).toBeUndefined();
    expect(breakpoints.same('/app/index.tess', { line: 3, hitCondition: '2', logMessage: 'x' })).toBeUndefined();
    expect(breakpoints.same('/other.tess', { line: 3, hitCondition: '2' })).toBeUndefined();
    breakpoints.replace('/app/index.tess', [{ id: 1, line: 3, hitCondition: '2' }]);
    expect(breakpoints.hit(1)).toBe(3);
    expect(breakpoints.hit(2)).toBe(1);
    breakpoints.clear();
    expect(breakpoints.hit(1)).toBe(1);
  });

  it("say where they go, by Core's kinds", () => {
    expect(NO_PLACE).toBe(
      'A breakpoint goes on a definition of kind route, command, call, responder, workflow, agent, step, test or mock, and this line has none',
    );
  });
});

describe('hit counts', () => {
  // The times from 1 to 6 at which a hit count holds.
  function holds(text: string): number[] {
    const test = hitTest(text);
    return [1, 2, 3, 4, 5, 6].filter((hits) => test(hits));
  }

  it('pause from the nth time for a number, and as their operator says otherwise', () => {
    expect(holds('3')).toEqual([3, 4, 5, 6]);
    expect(holds(' >= 3 ')).toEqual([3, 4, 5, 6]);
    expect(holds('>3')).toEqual([4, 5, 6]);
    expect(holds('= 3')).toEqual([3]);
    expect(holds('==3')).toEqual([3]);
    expect(holds('<3')).toEqual([1, 2]);
    expect(holds('<= 3')).toEqual([1, 2, 3]);
    expect(holds('%2')).toEqual([2, 4, 6]);
  });

  it.each(['', 'x', '3x', '!= 3', '% 0', '-1', '1.5'])('refuse %j, saying what they take', (text) => {
    expect(() => hitTest(text)).toThrow(
      `'${text}' is not a hit count: give a number, such as 5, to pause from the fifth time, or a number after >, >=, =, <, <= or %`,
    );
  });
});

describe("a logpoint's message", () => {
  it('holds expressions between braces, whose braces may hold others', () => {
    expect(messageParts('Hello, {params.name}!')).toEqual(['Hello, ', { expression: 'params.name' }, '!']);
    expect(messageParts('{a}{ {b: 1}.b }')).toEqual([{ expression: 'a' }, { expression: ' {b: 1}.b ' }]);
    expect(messageParts('(mus){{name}}: {(mus){{ name }}}')).toEqual([
      '(mus)',
      { expression: '{name}' },
      ': ',
      { expression: '(mus){{ name }}' },
    ]);
  });

  it('is text where a brace has no match', () => {
    expect(messageParts('a { b')).toEqual(['a { b']);
    expect(messageParts('a } b')).toEqual(['a } b']);
    expect(messageParts('')).toEqual([]);
  });
});
