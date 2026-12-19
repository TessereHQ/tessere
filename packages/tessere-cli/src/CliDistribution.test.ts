import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, jest } from '@jest/globals';
import { DebugAdapter } from '@tessere/debugger-dap';
import { Runtime, ServiceLocator } from '@tessere/runtime';
import { distribution } from './index';

// The first test to load the distribution's components takes seconds on a busy
// machine.
jest.setTimeout(30_000);

// What the CLI Distribution adds to its components: its name, version,
// command and service definition, and the wiring in that definition. What
// the components do is tested in their packages, and end to end in
// packages/qa (NFR-019).

// An app of the test's own (NFR-018), whose one command writes a word.
const ECHO = `App
  name = "Echo"
  command = "echo"
  version = "1.0.0"

  Command(say)
    description = "Says a word"
    Workflow(@speak)
    Outputs
      Output(word)
        stdout = {{ workflow.word }}

  Workflow(speak)
    Result
      word: string
    Steps
      DataStep(word)
        resolver = {{ ({ word: 'said' }) }}
`;

// What a run of \`say\` writes to the process's stdout and stderr, the
// app's output and the log, with the environment \`env\`.
async function written(env: Record<string, string>, script: string): Promise<{ stdout: string; stderr: string }> {
  const out = { stdout: '', stderr: '' };
  const capture = (stream: 'stdout' | 'stderr') =>
    jest.spyOn(process[stream], 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      out[stream] += String(chunk);
      const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
      done?.();
      return true;
    });
  capture('stdout');
  capture('stderr');
  try {
    const runtime = await Runtime.create(distribution, { env });
    try {
      const { exitCode } = await runtime.invoke(script, {
        args: ['say'],
        stdout: process.stdout,
        stderr: process.stderr,
      });
      expect(exitCode).toBe(0);
    } finally {
      await runtime.close();
    }
  } finally {
    jest.restoreAllMocks();
  }
  return out;
}

describe('the CLI Distribution', () => {
  it('is this package, by its name and version (DIST-004), with its services.yaml (DIST-007), which names it (DIST-011), and its command, after its bin (DIST-014)', () => {
    const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      name: string;
      version: string;
    };
    expect(distribution).toEqual({
      name,
      title: 'Tessere CLI Distribution',
      version,
      command: 'tessere-cli',
      services: fileURLToPath(new URL('../services.yaml', import.meta.url)),
    });
    expect(name).toBe('@tessere/tessere-cli');
  });

  it('has App as the root of its scripts (DIST-013), and TestSuite as the root of their tests', async () => {
    const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal' } });
    try {
      expect(runtime.rootType).toEqual({ type: 'App', kind: 'app' });
    } finally {
      await runtime.close();
    }
    const locator = await ServiceLocator.create(distribution.services, { LOG_LEVEL: 'fatal' });
    expect(locator.wiring.testRootType).toBe('TestSuite');
  });

  it("has no listeners, nor the Service root, since an app's commands are its entry points (DIST-013)", async () => {
    const { root, components } = await Runtime.export(distribution, { env: { LOG_LEVEL: 'fatal' } });
    expect(root).toBe('App');
    const types = components.flatMap(({ manifest }) => Object.entries(manifest.types));
    const names = types.map(([name]) => name);
    expect(types.filter(([, type]) => type.kind === 'listener')).toEqual([]);
    expect(names).not.toContain('Service');
    expect(names).toEqual(expect.arrayContaining(['App', 'Workflow', 'Agent']));
  });

  it('writes the system log to stderr, which leaves stdout to the app (CLI-008), from warn up unless LOG_LEVEL says otherwise', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-cli-'));
    try {
      const script = join(dir, 'echo.tess');
      await writeFile(script, ECHO);
      const quiet = await written({}, script);
      expect(quiet).toEqual({ stdout: 'said\n', stderr: '' });
      const verbose = await written({ LOG_LEVEL: 'info' }, script);
      expect(verbose.stdout).toBe('said\n');
      expect(verbose.stderr).toContain('The app is starting');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    await expect(Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', LOG_FORMAT: 'xml' } })).rejects.toThrow(
      "'xml' is not a format of the console sink: auto, json or pretty",
    );
  });

  it('records telemetry with OpenTelemetry, which TESSERE_TELEMETRY turns on (OBS-005)', async () => {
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
    expect(pour?.util).toEqual(js?.util);
    expect(mus?.util).toEqual({ std: js?.util?.std });
  });

  it('debugs apps with the debug session of @tessere/debugger-dap, once asked to (DBG-008, DBG-012)', async () => {
    const locator = await ServiceLocator.create(distribution.services, { LOG_LEVEL: 'fatal' });
    expect(locator.debugger).toBeInstanceOf(DebugAdapter);
    expect(locator.debugMode).toBe(false);
  });
});
