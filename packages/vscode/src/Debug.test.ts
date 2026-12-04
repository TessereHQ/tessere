import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import {
  attachTarget,
  configurationToDebug,
  defaultConfiguration,
  DEFAULT_DEBUG_PORT,
  freePort,
  LAUNCH_KEY,
  launchCommand,
  LaunchPlans,
  planLaunch,
  TOKEN_VARIABLE,
  versionWarning,
} from './Debug';

// The debugger's configurations, as VS Code gives them once it has
// substituted their variables.

const folder = resolve('/work/shop');
const files: Record<string, string> = {
  [resolve(folder, '.env.debug')]: 'BANK_URL=http://localhost:9000\nGREETING=Hi\n',
};
const read = (path: string): Promise<string> => {
  const content = files[path];
  return content === undefined ? Promise.reject(new Error(`ENOENT: ${path}`)) : Promise.resolve(content);
};
const launch = (config: Record<string, unknown>, env: Record<string, string | undefined> = { PATH: '/usr/bin' }) =>
  planLaunch({ type: 'tessere', request: 'launch', name: 'Debug', ...config }, { folder, port: 51234, env, read });

describe('the default configuration', () => {
  it('launches the script open in the editor', () => {
    expect(defaultConfiguration('/work/shop/index.tess')).toEqual({
      type: 'tessere',
      request: 'launch',
      name: 'Debug the script',
      script: '/work/shop/index.tess',
    });
  });

  it('is none for a file that is not a script, or none', () => {
    expect(defaultConfiguration('/work/shop/README.md')).toBeUndefined();
    expect(defaultConfiguration(undefined)).toBeUndefined();
  });
});

describe('the configuration F5 debugs', () => {
  it('is the one given, or the script open in the editor when VS Code gives an empty one', () => {
    const given = { type: 'tessere', request: 'attach', name: 'Attach' };
    expect(configurationToDebug(given, '/work/shop/index.tess')).toBe(given);
    expect(configurationToDebug({}, '/work/shop/index.tess')).toEqual(defaultConfiguration('/work/shop/index.tess'));
    expect(configurationToDebug({}, '/work/shop/README.md')).toBeUndefined();
    expect(configurationToDebug({}, undefined)).toBeUndefined();
  });
});

describe('a launch', () => {
  it('runs tessere debug on its script, from the workspace folder, with the session on the port it is given', async () => {
    const plan = await launch({ script: 'index.tess' });
    expect(plan.script).toBe(resolve(folder, 'index.tess'));
    expect(plan.args).toEqual(['debug', '--script', resolve(folder, 'index.tess'), '--debug-port', '51234']);
    expect(plan.cwd).toBe(folder);
    expect(plan.port).toBe(51234);
  });

  it('runs the tessere command that checks the script', () => {
    expect(launchCommand({ kind: 'command', command: '/work/shop/tessere', origin: 'project' })).toBe(
      '/work/shop/tessere',
    );
  });

  it("runs nothing for an image, or for the export built into the extension, which can't run a script", () => {
    expect(() => launchCommand({ kind: 'image', image: 'ghcr.io/acme/orders:1.4' })).toThrow(
      "Launching a script on a Docker image, ghcr.io/acme/orders:1.4, isn't supported yet",
    );
    expect(() => launchCommand({ kind: 'builtin' })).toThrow(
      'Debugging runs a tessere command, and there is none for this script: choose one with Tessere: Select Distribution',
    );
  });

  it('gives the session a configuration that names its plan, with its script and its token, and keeps the rest', async () => {
    const plans = new LaunchPlans();
    const plan = await launch({ script: 'index.tess', env: { API_KEY: 'kept-in-the-extension' } });
    const config = plans.add({ type: 'tessere', request: 'launch', name: 'Debug', script: 'index.tess' }, plan);
    expect(config).toMatchObject({ script: plan.script, token: plan.token, [LAUNCH_KEY]: expect.any(String) });
    expect(JSON.stringify(config)).not.toContain('kept-in-the-extension');
    expect(plans.take(config)).toBe(plan);
    // A plan is taken once.
    expect(() => plans.take(config)).toThrow('The launch configuration was not resolved by the Tessere extension');
    expect(() => plans.take({ type: 'tessere', request: 'launch' })).toThrow(
      'The launch configuration was not resolved by the Tessere extension',
    );
  });

  it('passes its root and its args on, and runs in its cwd', async () => {
    const plan = await launch({ script: 'src/index.tess', root: '.', args: ['--no-wait'], cwd: 'src' });
    expect(plan.args).toEqual([
      'debug',
      '--script',
      resolve(folder, 'src/index.tess'),
      '--root',
      folder,
      '--debug-port',
      '51234',
      '--no-wait',
    ]);
    expect(plan.cwd).toBe(resolve(folder, 'src'));
  });

  it("runs in the script's folder without a workspace folder", async () => {
    const plan = await planLaunch(
      { type: 'tessere', request: 'launch', script: '/elsewhere/app/index.tess' },
      { port: 1, env: {}, read },
    );
    expect(plan.cwd).toBe(resolve('/elsewhere/app'));
  });

  it('gives the command the environment, then its envFile, then its env, in which null unsets a variable', async () => {
    const plan = await launch(
      { script: 'index.tess', envFile: '.env.debug', env: { GREETING: 'Hello', PATH: null, LOG_LEVEL: 'debug' } },
      { PATH: '/usr/bin', HOME: '/home/ada', GREETING: 'Hey', UNSET: undefined },
    );
    expect(plan.env).toEqual({
      HOME: '/home/ada',
      BANK_URL: 'http://localhost:9000',
      GREETING: 'Hello',
      LOG_LEVEL: 'debug',
      [TOKEN_VARIABLE]: plan.token,
    });
  });

  it('gives the session a token of its own, unless the configuration or the environment gives one (DBG-018)', async () => {
    const first = await launch({ script: 'index.tess' });
    const second = await launch({ script: 'index.tess' });
    expect(first.token).toMatch(/^[\w-]{32}$/);
    expect(first.token).not.toBe(second.token);
    expect(first.env[TOKEN_VARIABLE]).toBe(first.token);
    expect((await launch({ script: 'index.tess', token: 'letmein' })).env[TOKEN_VARIABLE]).toBe('letmein');
    expect((await launch({ script: 'index.tess', env: { [TOKEN_VARIABLE]: 's3cret' } })).token).toBe('s3cret');
  });

  it('refuses a configuration without a script, or with entries it cannot use', async () => {
    await expect(launch({})).rejects.toThrow('A launch configuration needs script, the script to debug');
    await expect(launch({ script: '  ' })).rejects.toThrow(
      "The launch configuration's script must be a path or a text",
    );
    await expect(launch({ script: 'index.tess', args: '--no-wait' })).rejects.toThrow(
      "The launch configuration's args must be a list of texts",
    );
    await expect(launch({ script: 'index.tess', env: ['A=1'] })).rejects.toThrow(
      "The launch configuration's env must be an object of variables and their values",
    );
    await expect(launch({ script: 'index.tess', env: { PORT: 8080 } })).rejects.toThrow(
      "The launch configuration's env gives PORT 8080: a variable's value is a text, or null to unset it",
    );
    await expect(launch({ script: 'index.tess', envFile: '.env.missing' })).rejects.toThrow(
      `The launch configuration's envFile can't be read: ${resolve(folder, '.env.missing')}`,
    );
  });
});

describe('an attach', () => {
  it('connects to 127.0.0.1:4711 by default, or where it says', () => {
    expect(attachTarget({ request: 'attach' })).toEqual({ host: '127.0.0.1', port: DEFAULT_DEBUG_PORT });
    expect(
      attachTarget({
        request: 'attach',
        host: 'orders.internal',
        port: 9229,
        pathMappings: [{ localRoot: folder, remoteRoot: '/srv/app' }],
      }),
    ).toEqual({ host: 'orders.internal', port: 9229 });
  });

  it('refuses an address it cannot connect to, and path mappings that are not pairs of folders', () => {
    expect(() => attachTarget({ port: 0 })).toThrow("The attach configuration's port must be a port");
    expect(() => attachTarget({ port: '4711' })).toThrow("The attach configuration's port must be a port");
    expect(() => attachTarget({ host: '' })).toThrow("The attach configuration's host must be an address");
    expect(() => attachTarget({ pathMappings: [{ localRoot: 'src', remoteRoot: '/srv/app' }] })).toThrow(
      "The attach configuration's pathMappings must be a list of pairs",
    );
    expect(() => attachTarget({ pathMappings: { localRoot: folder } })).toThrow(
      "The attach configuration's pathMappings must be a list of pairs",
    );
  });
});

describe('the versions a session gives', () => {
  const versions = (runtime: string) => ({
    service: { name: 'Orders', version: '1.4.0' },
    distribution: { name: '@tessere/tessere', version: '0.1.0' },
    runtime,
  });

  it('warn of a service on a runtime of another line than the extension (VER-007)', () => {
    expect(versionWarning(versions('1.2.0'), '0.1.0')).toBe(
      'Orders runs on version 1.2.0 of Tessere, and the extension is made for version 0.1.0, so debugging may not work as it should',
    );
    expect(versionWarning(versions('0.2.0'), '0.1.3')).toContain('version 0.2.0 of Tessere');
  });

  it('say nothing for one of the same line, or when either version is unknown', () => {
    expect(versionWarning(versions('0.1.7'), '0.1.0')).toBeUndefined();
    expect(versionWarning(versions('2.3.0'), '2.0.1')).toBeUndefined();
    expect(versionWarning(versions('2.3.0'), undefined)).toBeUndefined();
    expect(versionWarning({ service: {} }, '0.1.0')).toBeUndefined();
    expect(versionWarning({ runtime: '3.0.0' }, '0.1.0')).toContain('The service runs on version 3.0.0');
  });
});

describe('freePort', () => {
  it('gives a port of the loopback interface', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThan(65536);
  });
});
