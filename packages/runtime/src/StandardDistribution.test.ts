import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { Runtime } from '@tessere/framework';
import { distribution } from './index';

// What the Standard Distribution adds to its components: its name, version
// and service definition, and the wiring in that definition. What the
// components do is tested in their packages, and end to end in packages/qa
// (NFR-019).

describe('the Standard Distribution', () => {
  it('is this package, by its name and version (DIST-004), with its services.yaml (DIST-007)', () => {
    const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      name: string;
      version: string;
    };
    expect(distribution).toEqual({
      name,
      version,
      services: fileURLToPath(new URL('../services.yaml', import.meta.url)),
    });
    expect(name).toBe('@tessere/runtime');
  });

  it('writes the system log in the format LOG_FORMAT names (RT-016), which its console sink checks', async () => {
    await expect(Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', LOG_FORMAT: 'xml' } })).rejects.toThrow(
      "'xml' is not a format of the console sink: auto, json or pretty",
    );
  });
});
