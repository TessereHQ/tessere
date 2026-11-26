import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@jest/globals';
import { readDistribution } from './Distribution';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A package directory of the test's own, with the package.json it is given,
// if any.
async function packageDir(metadata?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-distribution-'));
  dirs.push(dir);
  if (metadata !== undefined) {
    await writeFile(join(dir, 'package.json'), metadata);
  }
  return dir;
}

describe('readDistribution', () => {
  it("gives a package's name and version, and the services.yaml beside its package.json", async () => {
    const dir = await packageDir(JSON.stringify({ name: '@acme/tessere', version: '1.2.3', private: true }));
    expect(readDistribution(dir)).toEqual({
      name: '@acme/tessere',
      version: '1.2.3',
      services: join(dir, 'services.yaml'),
    });
  });

  it("refuses a package.json that can't be read, or that gives no name or version", async () => {
    expect(() => readDistribution(join(tmpdir(), 'tessere-no-such-package'))).toThrow(
      "The distribution's package.json can't be read",
    );
    expect(() => readDistribution(join(tmpdir(), 'tessere-no-such-package'))).toThrow(
      expect.objectContaining({ cause: expect.anything() }),
    );
    for (const metadata of [
      '{ "name": "@acme/tessere" }',
      '{ "version": "1.0.0" }',
      '{ "name": "", "version": "1" }',
    ]) {
      const dir = await packageDir(metadata);
      expect(() => readDistribution(dir)).toThrow(
        `The distribution's package.json, ${join(dir, 'package.json')}, gives no name or version`,
      );
    }
    const dir = await packageDir('[]');
    expect(() => readDistribution(dir)).toThrow('gives no name or version');
    const broken = await packageDir('{ "name": ');
    expect(() => readDistribution(broken)).toThrow("The distribution's package.json can't be read");
  });
});
