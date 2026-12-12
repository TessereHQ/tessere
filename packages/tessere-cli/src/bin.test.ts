import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

// The CLI Distribution's bin: the `tessere` command of @tessere/distro, given
// this distribution, named tessere-cli after the bin (DIST-014), which sets
// the exit code of the process.

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

const { argv, exitCode } = process;

afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  jest.restoreAllMocks();
});

describe('the tessere-cli command of the CLI Distribution', () => {
  it('names the distribution, as its services.yaml does (DIST-011), and its version (DIST-004), and exits with 0', async () => {
    const results: string[] = [];
    jest.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      results.push(args.map(String).join(' '));
    });
    process.argv = [argv[0] ?? 'node', 'tessere-cli', '--version'];
    await import('./bin');
    expect(results).toEqual([`Tessere CLI Distribution ${version}`]);
    expect(process.exitCode).toBe(0);
  });
});
