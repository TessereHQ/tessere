import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

// The tessere-distro bin, which sets the exit code of the process.

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const { argv, exitCode } = process;

afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  jest.restoreAllMocks();
});

describe('the tessere-distro bin', () => {
  it('runs the command with the arguments of the process, and exits with its code', async () => {
    const results: string[] = [];
    jest.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      results.push(args.map(String).join(' '));
    });
    process.argv = [argv[0] ?? 'node', 'tessere-distro', '--version'];
    await import('./bin');
    expect(results).toEqual([`@tessere/distro ${version}`]);
    expect(process.exitCode).toBe(0);
  });
});
