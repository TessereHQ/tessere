import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

// The Standard Distribution's bin: the `tessere` command of @tessere/distro,
// given this distribution, which sets the exit code of the process.

const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string;
  version: string;
};

const { argv, exitCode } = process;

afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  jest.restoreAllMocks();
});

describe('the tessere command of the Standard Distribution', () => {
  it('names this package and its version (DIST-004), and exits with 0', async () => {
    const results: string[] = [];
    jest.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      results.push(args.map(String).join(' '));
    });
    process.argv = [argv[0] ?? 'node', 'tessere', '--version'];
    await import('./bin');
    expect(results).toEqual([`${name} ${version}`]);
    expect(process.exitCode).toBe(0);
  });
});
