import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import type { DebugPlace } from '@tessere/core';
import { Breakpoints, NO_PLACE } from './Breakpoints';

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

  it("say where they go, by Core's kinds", () => {
    expect(NO_PLACE).toBe(
      'A breakpoint goes on a definition of kind route, call, responder, workflow, agent, step, test or mock, and this line has none',
    );
  });
});
