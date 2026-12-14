import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import {
  attachTarget,
  configurationToDebug,
  defaultConfiguration,
  DEFAULT_DEBUG_PORT,
  freePort,
  LAUNCH_KEY,
  LaunchPlans,
  launchRun,
  planLaunch,
  scriptConfiguration,
  testsConfiguration,
  TOKEN_VARIABLE,
  versionWarning,
} from './Debug';
import type { RunOptions } from './Debug';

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

  it('debugs the tests of the test file open in the editor', () => {
    expect(defaultConfiguration('/work/shop/quote.test.tess')).toEqual({
      type: 'tessere',
      request: 'launch',
      name: 'Debug the tests',
      test: '/work/shop/quote.test.tess',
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
    expect(plan.directory).toBe(folder);
    expect(plan.port).toBe(51234);
  });

  it('runs the tessere command that checks the script, as it is', async () => {
    const plan = await launch({ script: 'index.tess' });
    expect(
      launchRun(
        plan,
        { kind: 'command', command: '/work/shop/tessere', origin: 'project' },
        { docker: 'docker', platform: 'linux' },
      ),
    ).toEqual({
      command: '/work/shop/tessere',
      args: plan.args,
      env: plan.env,
      published: false,
      title: 'tessere debug',
    });
  });

  it("runs a distribution's command of another name, and calls it by that name (DIST-014)", async () => {
    const command = '/work/shop/node_modules/.bin/tessere-cli';
    const source = { kind: 'command', command, origin: 'project' } as const;
    const options: RunOptions = { docker: 'docker', platform: 'linux' };
    const script = launchRun(await launch({ script: 'index.tess', args: ['--', 'hello'] }), source, options);
    expect(script).toMatchObject({ command, title: 'tessere-cli debug' });
    expect(script.args.slice(-2)).toEqual(['--', 'hello']);
    expect(launchRun(await launch({ test: '.' }), source, options).title).toBe('tessere-cli test');
  });

  it("runs nothing for the export built into the extension, which can't run a script", async () => {
    const options: RunOptions = { docker: 'docker', platform: 'linux' };
    const script = await launch({ script: 'index.tess' });
    expect(() => launchRun(script, { kind: 'builtin' }, options)).toThrow(
      "Debugging runs a distribution's command, such as tessere, and there is none for this script: choose one with Tessere: Select Distribution, or install a distribution in the project, such as @tessere/tessere, or @tessere/tessere-cli for a command-line app",
    );
    const tests = await launch({ test: '.' });
    expect(() => launchRun(tests, { kind: 'builtin' }, options)).toThrow('there is none for these tests');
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

  it('shows the app log in the debug console from its logLevel, which the session reads (DBG-017)', async () => {
    await expect(launch({ script: 'index.tess', logLevel: 'Debug' })).resolves.toBeDefined();
    await expect(launch({ script: 'index.tess', logLevel: 'verbose' })).rejects.toThrow(
      'The launch configuration\'s logLevel must be a level, one of trace, debug, info, warn, error, fatal, not "verbose"',
    );
    await expect(launch({ script: 'index.tess', logLevel: 3 })).rejects.toThrow('logLevel must be a level');
  });

  it('refuses a configuration without a script, or with entries it cannot use', async () => {
    await expect(launch({})).rejects.toThrow(
      'A launch configuration needs script, the script to debug, such as "${workspaceFolder}/index.tess", or test, the tests to debug',
    );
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

describe('a launch of tests', () => {
  it('runs tessere test --debug on a test file or a folder, from the workspace folder', async () => {
    const file = await launch({ test: 'quotes/quote.test.tess' });
    expect(file.args).toEqual([
      'test',
      '--path',
      resolve(folder, 'quotes/quote.test.tess'),
      '--debug',
      '--debug-port',
      '51234',
    ]);
    expect(file.script).toBeUndefined();
    expect(file.directory).toBe(resolve(folder, 'quotes'));
    expect(file.cwd).toBe(folder);
    expect((await launch({ test: '.' })).directory).toBe(folder);
  });

  it('runs only the tests that only names, checked against its script, with its root and its args', async () => {
    const plan = await launch({
      test: '.',
      script: 'index.tess',
      root: '.',
      only: ['quotes-a-parcel', 'france-weight-limit'],
      args: ['--quiet'],
    });
    expect(plan.args).toEqual([
      'test',
      '--path',
      folder,
      '--debug',
      '--script',
      resolve(folder, 'index.tess'),
      '--root',
      folder,
      '--only',
      'quotes-a-parcel,france-weight-limit',
      '--debug-port',
      '51234',
      '--quiet',
    ]);
    expect((await launch({ test: '.', only: 'quotes-a-parcel' })).args).toContain('quotes-a-parcel');
  });

  it("runs in the tests' folder without a workspace folder", async () => {
    const plan = await planLaunch(
      { type: 'tessere', request: 'launch', test: '/elsewhere/app/tests/quote.test.tess' },
      { port: 1, env: {}, read },
    );
    expect(plan.cwd).toBe(resolve('/elsewhere/app/tests'));
  });

  it('refuses only without test, or ids that are not texts', async () => {
    await expect(launch({ script: 'index.tess', only: 'quotes-a-parcel' })).rejects.toThrow(
      "The launch configuration's only names tests to debug, and needs test",
    );
    for (const only of [[], [''], [7], { id: 'quotes-a-parcel' }]) {
      await expect(launch({ test: '.', only })).rejects.toThrow(
        "The launch configuration's only must name the tests to debug by their ids",
      );
    }
  });

  it('gives the session a configuration that names its plan, with its tests', async () => {
    const plan = await launch({ test: '.' });
    const config = new LaunchPlans().add({ type: 'tessere', request: 'launch', name: 'Debug', test: '.' }, plan);
    expect(config).toMatchObject({ test: folder, token: plan.token });
    expect(config).not.toHaveProperty('script');
  });
});

describe('a launch on an image', () => {
  const home = resolve('/home/ada');
  const project = resolve(home, 'shop');
  const image = { kind: 'image', image: 'ghcr.io/acme/orders:1.4' } as const;
  const linux: RunOptions = { docker: '/usr/bin/docker', platform: 'linux', home, user: { uid: 1000, gid: 1000 } };
  const plan = (config: Record<string, unknown>, env: Record<string, string> = {}) =>
    planLaunch(
      { type: 'tessere', request: 'launch', name: 'Debug', ...config },
      { folder: project, port: 51234, env: { PATH: '/usr/bin', HOME: home, ...env }, read },
    );

  it("runs the image as the Docker script does: on the host's network on Linux, as the user, with the environment by name", async () => {
    const launched = await plan({ script: 'index.tess' }, { LD_PRELOAD: '/lib/x.so', GREETING: 'Hi' });
    const run = launchRun(launched, image, linux);
    expect(run.command).toBe('/usr/bin/docker');
    expect(run.env).toBe(launched.env);
    expect(run.published).toBe(false);
    expect(run.title).toBe('tessere debug');
    expect(run.args).toEqual([
      'run',
      '--rm',
      '--network',
      'host',
      '--mount',
      `type=bind,src=${home},dst=${home}`,
      '--workdir',
      project,
      '--user',
      '1000:1000',
      '--env',
      'HOME',
      '--env',
      'GREETING',
      '--env',
      TOKEN_VARIABLE,
      'ghcr.io/acme/orders:1.4',
      ...launched.args,
    ]);
  });

  it("publishes the session's port to the host's loopback on a network of the container's own, as on macOS", async () => {
    const launched = await plan({ test: '.' });
    const run = launchRun(launched, image, { docker: 'docker', platform: 'darwin', home });
    expect(run.published).toBe(true);
    expect(run.args.slice(0, 4)).toEqual(['run', '--rm', '--network', 'bridge']);
    expect(run.args).not.toContain('--user');
    const at = run.args.indexOf('--publish');
    expect(run.args.slice(at)).toEqual([
      '--publish',
      '127.0.0.1:51234:51234',
      'ghcr.io/acme/orders:1.4',
      ...launched.args,
      '--debug-host',
      '0.0.0.0',
    ]);
    // Unless the configuration's args say where the session listens.
    const placed = await plan({ script: 'index.tess', args: ['--debug-host', '10.0.0.5'] });
    expect(launchRun(placed, image, { docker: 'docker', platform: 'darwin', home }).args.slice(-2)).toEqual([
      '--debug-host',
      '10.0.0.5',
    ]);
    // An app's command line, after --, stays the last.
    const app = await plan({ script: 'index.tess', args: ['--no-wait', '--', 'connect', '--debug-host', 'db'] });
    expect(launchRun(app, image, { docker: 'docker', platform: 'darwin', home }).args.slice(-7)).toEqual([
      '--no-wait',
      '--debug-host',
      '0.0.0.0',
      '--',
      'connect',
      '--debug-host',
      'db',
    ]);
  });

  it('runs on the network TESSERE_NETWORK names, with the options of TESSERE_DOCKER_OPTS, which the container does not get', async () => {
    const launched = await plan(
      { script: 'index.tess' },
      { TESSERE_NETWORK: 'host', TESSERE_DOCKER_OPTS: ' -p 8080:8080  -v /srv/data:/srv/data ' },
    );
    const run = launchRun(launched, image, { docker: 'docker', platform: 'darwin', home });
    expect(run.published).toBe(false);
    expect(run.args.slice(0, 4)).toEqual(['run', '--rm', '--network', 'host']);
    expect(run.args).toEqual(
      expect.arrayContaining(['-p', '8080:8080', '-v', '/srv/data:/srv/data', 'ghcr.io/acme/orders:1.4']),
    );
    expect(run.args).not.toContain('TESSERE_NETWORK');
    expect(run.args).not.toContain('TESSERE_DOCKER_OPTS');
    expect(
      launchRun(await plan({ script: 'index.tess' }, { TESSERE_NETWORK: 'orders' }), image, linux).args.slice(2, 4),
    ).toEqual(['--network', 'orders']);
  });

  it('mounts the folders the command reads that are outside the home folder', async () => {
    const launched = await planLaunch(
      { type: 'tessere', request: 'launch', script: '/srv/app/index.tess', test: '/srv/tests' },
      { folder: '/work/shop', port: 51234, env: {}, read },
    );
    const mounts = launchRun(launched, image, linux).args.filter((arg) => arg.startsWith('type=bind'));
    expect(mounts).toEqual([
      `type=bind,src=${home},dst=${home}`,
      `type=bind,src=${resolve('/work/shop')},dst=${resolve('/work/shop')}`,
      `type=bind,src=${resolve('/srv/app')},dst=${resolve('/srv/app')}`,
      `type=bind,src=${resolve('/srv/tests')},dst=${resolve('/srv/tests')}`,
    ]);
  });

  it("refuses a folder whose mount would hide the image's files, and Windows, as the Docker script does", async () => {
    const launched = await planLaunch(
      { type: 'tessere', request: 'launch', script: '/usr/index.tess', cwd: '/tmp' },
      { port: 51234, env: {}, read },
    );
    expect(() => launchRun(launched, image, linux)).toThrow(
      "/usr can't be mounted in the container, since it would hide the image's own files",
    );
    expect(() => launchRun(launched, image, { docker: 'docker', platform: 'win32' })).toThrow(
      'Launching on a Docker image, ghcr.io/acme/orders:1.4, works on Linux and macOS, as the Docker script does: on Windows, open the folder in WSL',
    );
  });
});

describe('Tessere: Debug Script and Tessere: Debug Tests', () => {
  const script = resolve(folder, 'index.tess');
  const tests = resolve(folder, 'quotes/quote.test.tess');

  it('debug a script, or the tests of a test file or a folder, with a configuration of their own', () => {
    expect(scriptConfiguration(script, folder, undefined)).toEqual({
      type: 'tessere',
      request: 'launch',
      name: 'Debug index.tess',
      script,
    });
    expect(testsConfiguration(tests, folder, [])).toEqual({
      type: 'tessere',
      request: 'launch',
      name: 'Debug quote.test.tess',
      test: tests,
    });
    expect(testsConfiguration(folder, folder, [])).toMatchObject({ name: 'Debug the tests of shop', test: folder });
  });

  it("debug them with the launch.json's configuration that launches them, when it has one", () => {
    const configurations = [
      { type: 'node', request: 'launch', name: 'Node', script },
      { type: 'tessere', request: 'launch', name: 'Any script', script: '${file}' },
      { type: 'tessere', request: 'attach', name: 'Attach', script },
      { type: 'tessere', request: 'launch', name: 'Its tests', script, test: '${workspaceFolder}/quotes' },
      { type: 'tessere', request: 'launch', name: 'The shop', script: '${workspaceFolder}/index.tess', env: {} },
      { type: 'tessere', request: 'launch', name: 'The quotes', test: 'quotes/quote.test.tess' },
    ];
    expect(scriptConfiguration(script, folder, configurations)).toBe(configurations[4]);
    expect(testsConfiguration(tests, folder, configurations)).toBe(configurations[5]);
    expect(testsConfiguration(resolve(folder, 'quotes'), folder, configurations)).toBe(configurations[3]);
    expect(scriptConfiguration(resolve(folder, 'other.tess'), folder, configurations)).toMatchObject({
      name: 'Debug other.tess',
    });
  });

  it('refuse a file of the other kind', () => {
    expect(() => scriptConfiguration(tests, folder, [])).toThrow(
      "quote.test.tess isn't a Tessere script: open a script to debug it, or debug a test file's tests with Tessere: Debug Tests",
    );
    expect(() => scriptConfiguration(resolve(folder, 'README.md'), folder, [])).toThrow("isn't a Tessere script");
    expect(() => testsConfiguration(script, folder, [])).toThrow(
      "index.tess isn't a test file: debug the tests of a file whose name ends in .test.tess",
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

  it('shows the app log from its logLevel, which must be a level (DBG-017)', () => {
    expect(attachTarget({ logLevel: 'warn' })).toEqual({ host: '127.0.0.1', port: DEFAULT_DEBUG_PORT });
    expect(() => attachTarget({ logLevel: 'loud' })).toThrow(
      "The attach configuration's logLevel must be a level, one of trace, debug, info, warn, error, fatal",
    );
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
