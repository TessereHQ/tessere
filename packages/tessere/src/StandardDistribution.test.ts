import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, jest } from '@jest/globals';
import { DebugAdapter } from '@tessere/debugger-dap';
import { Runtime, ServiceLocator } from '@tessere/runtime';
import { distribution } from './index';

// The first test to load the distribution's components takes seconds on a busy
// machine.
jest.setTimeout(30_000);

// What the Standard Distribution adds to its components: its name, version
// and service definition, and the wiring in that definition. What the
// components do is tested in their packages, and end to end in packages/qa
// (NFR-019).

describe('the Standard Distribution', () => {
  it('is this package, by its name and version (DIST-004), with its services.yaml (DIST-007), which names it (DIST-011)', () => {
    const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      name: string;
      version: string;
    };
    expect(distribution).toEqual({
      name,
      title: 'Tessere Standard Distribution',
      version,
      services: fileURLToPath(new URL('../services.yaml', import.meta.url)),
    });
    expect(name).toBe('@tessere/tessere');
  });

  it('writes the system log in the format LOG_FORMAT names (RT-016), which its console sink checks', async () => {
    await expect(Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', LOG_FORMAT: 'xml' } })).rejects.toThrow(
      "'xml' is not a format of the console sink: auto, json or pretty",
    );
  });

  it('records telemetry with OpenTelemetry, which TESSERE_TELEMETRY turns on (OBS-005)', async () => {
    // Which log records the engine would export tells its switch, without
    // starting it.
    const logsOf = async (env: Record<string, string>) => {
      const locator = await ServiceLocator.create(distribution.services, { LOG_LEVEL: 'fatal', ...env });
      return (locator.telemetry as { logs?: unknown } | undefined)?.logs;
    };
    expect(await logsOf({})).toBe('dropped');
    expect(await logsOf({ TESSERE_TELEMETRY: 'true' })).toBe('waiting');
  });

  it('mounts its own helpers on the JavaScript engine, which CoffeeScript shares, and none on Mustache (RT-020)', async () => {
    const { expressions } = await Runtime.export(distribution, { env: { LOG_LEVEL: 'fatal' } });
    const { js, pour, mus } = expressions.engines;
    // Each engine has Tessere's own, std, too (CORE-053).
    expect(Object.keys(js?.util ?? {})).toEqual(['std', 'lodash', 'jsonpath', 'date', 'uuid']);
    expect(js?.util?.uuid).toEqual({
      kind: 'function',
      description: 'A random UUID, different on every run.',
      varies: true,
    });
    expect(Object.entries(js?.util ?? {}).filter(([, member]) => member.varies === true)).toHaveLength(1);
    expect(pour?.util).toEqual(js?.util);
    expect(mus?.util).toEqual({ std: js?.util?.std });
  });

  it('debugs scripts with the debug session of @tessere/debugger-dap, once asked to (DBG-008, DBG-012)', async () => {
    const locator = await ServiceLocator.create(distribution.services, { LOG_LEVEL: 'fatal' });
    expect(locator.debugger).toBeInstanceOf(DebugAdapter);
    expect(locator.debugMode).toBe(false);
  });

  it("gives a script's Config pid, arch, platform, cpus, memory, hostname, worker and workers as process (RT-018)", async () => {
    const locator = await ServiceLocator.create(distribution.services, { LOG_LEVEL: 'fatal' });
    expect(locator.wiring.process?.schema.properties?.map(({ name }) => name)).toEqual([
      'pid',
      'arch',
      'platform',
      'cpus',
      'memory',
      'hostname',
      'worker',
      'workers',
    ]);
  });
});
