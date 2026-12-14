import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { LOG_LEVEL_NAMES } from '@tessere/core';
import { commandName, isInside } from './Distribution';
import type { Source } from './Distribution';
import { lineOf } from './Exporter';

// The debugger the extension contributes (DBG-012): how it reads launch and
// attach configurations, what it runs to launch a script, and what it
// connects to. Nothing here uses VS Code, so that it can be tested.

/** The type of the extension's debugger, which a launch configuration names. */
export const DEBUG_TYPE = 'tessere';

/** The address of a debug session unless a configuration gives another, as `tessere debug` has it. */
export const DEFAULT_DEBUG_HOST = '127.0.0.1';
export const DEFAULT_DEBUG_PORT = 4711;

/** The variable that gives `tessere debug` the token a debugger must give (DBG-018). */
export const TOKEN_VARIABLE = 'TESSERE_DEBUG_TOKEN';

/** A debug configuration, as VS Code gives it, with its variables substituted. */
export type Configuration = Readonly<Record<string, unknown>>;

/** The end of the name of a test file, such as `quote.test.tess`, which `tessere test` runs. */
export const TEST_FILE_SUFFIX = '.test.tess';

/** Whether a file is a test file, whose tests `tessere test` runs, rather than a script. */
export function isTestFile(path: string): boolean {
  return path.endsWith(TEST_FILE_SUFFIX);
}

/**
 * The configuration that debugs the file open in the editor without a
 * launch.json: a script, or the tests of a test file.
 */
export function defaultConfiguration(file: string | undefined): Configuration | undefined {
  if (file?.endsWith('.tess') !== true) {
    return undefined;
  }
  if (isTestFile(file)) {
    return { type: DEBUG_TYPE, request: 'launch', name: 'Debug the tests', test: file };
  }
  return { type: DEBUG_TYPE, request: 'launch', name: 'Debug the script', script: file };
}

/** How a launch runs `tessere debug`, or `tessere test --debug`. */
export type LaunchPlan = {
  /** The script, as an absolute path: the one `tessere debug` runs, or the one the tests are checked against. */
  readonly script?: string | undefined;
  /** The tests that `tessere test --debug` runs, a test file or a folder, as an absolute path. */
  readonly test?: string | undefined;
  /** The project root, as an absolute path, when the configuration gives one. */
  readonly root?: string | undefined;
  /** The directory whose distribution runs the launch: the script's, or the tests'. */
  readonly directory: string;
  /** The arguments of the distribution's command, such as `tessere`. */
  readonly args: readonly string[];
  /** Its working folder. */
  readonly cwd: string;
  /** Its environment. */
  readonly env: Readonly<Record<string, string>>;
  /** The token the session wants, which the launch request gives. */
  readonly token: string;
  /** The port the session listens on. */
  readonly port: number;
};

export type LaunchOptions = {
  /** The workspace folder of the configuration, as an absolute path, if it has one. */
  readonly folder?: string | undefined;
  /** The port the session is to listen on. */
  readonly port: number;
  /** The environment the command starts from: the extension's. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Reads a file, for `envFile`. */
  readonly read: (path: string) => Promise<string>;
};

// A configuration's entry that must be a string, if it is given.
function text(config: Configuration, name: string): string | undefined {
  const value = config[name];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`The launch configuration's ${name} must be a path or a text, not ${JSON.stringify(value)}`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The folder of a test file, or the folder of tests itself.
function testFolder(test: string): string {
  return test.endsWith('.tess') ? dirname(test) : test;
}

// A configuration's `logLevel`, the level from which the debug console shows
// the app log (DBG-017), which the session reads from the launch or attach
// request: checked here, so that a launch fails before it runs anything.
function checkLogLevel(config: Configuration, request: 'launch' | 'attach'): void {
  const level = config.logLevel;
  if (level === undefined || level === null) {
    return;
  }
  if (typeof level !== 'string' || !(LOG_LEVEL_NAMES as readonly string[]).includes(level.trim().toLowerCase())) {
    throw new Error(
      `The ${request} configuration's logLevel must be a level, one of ${LOG_LEVEL_NAMES.join(', ')}, not ${JSON.stringify(level)}`,
    );
  }
}

// A configuration's `only`, the ids of the tests to debug, as `--only` takes
// them: a text, or a list of texts.
function onlyOf(config: Configuration): string | undefined {
  const only = config.only;
  if (only === undefined || only === null) {
    return undefined;
  }
  const ids: unknown = typeof only === 'string' ? [only] : only;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    !ids.every((id): id is string => typeof id === 'string' && id.trim() !== '')
  ) {
    throw new Error(
      'The launch configuration\'s only must name the tests to debug by their ids, as a text such as "quotes-a-parcel", or a list of them',
    );
  }
  return ids.join(',');
}

/**
 * What a launch configuration runs (section 10 of the debugging proposal):
 * `tessere debug` on its `script`, or, with `test`, `tessere test --debug`
 * on its tests, the ones `only` names, checked against `script` if it is
 * given, with its `root` and `args`, in its `cwd`, the workspace folder by
 * default, with the extension's environment, then the variables of its
 * `envFile`, then its `env`, in which `null` unsets a variable. The session
 * listens on `port`, and wants a token of the launch's own, unless the
 * configuration gives one, so that no other program on the machine can take
 * the session first.
 */
export async function planLaunch(config: Configuration, options: LaunchOptions): Promise<LaunchPlan> {
  const base = options.folder ?? process.cwd();
  const scriptGiven = text(config, 'script');
  const testGiven = text(config, 'test');
  if (scriptGiven === undefined && testGiven === undefined) {
    throw new Error(
      'A launch configuration needs script, the script to debug, such as "${workspaceFolder}/index.tess", or test, the tests to debug, such as "${workspaceFolder}/quote.test.tess" or "${workspaceFolder}"',
    );
  }
  const script = scriptGiven === undefined ? undefined : resolve(base, scriptGiven);
  const test = testGiven === undefined ? undefined : resolve(base, testGiven);
  const only = onlyOf(config);
  if (only !== undefined && test === undefined) {
    throw new Error("The launch configuration's only names tests to debug, and needs test, the tests they are among");
  }
  checkLogLevel(config, 'launch');
  // The directory whose distribution runs the command.
  const directory = test === undefined ? dirname(script ?? base) : testFolder(test);
  const cwdGiven = text(config, 'cwd');
  const cwd = cwdGiven === undefined ? (options.folder ?? directory) : resolve(base, cwdGiven);
  const rootGiven = text(config, 'root');
  const root = rootGiven === undefined ? undefined : resolve(base, rootGiven);
  const extra: unknown = config.args ?? [];
  if (!Array.isArray(extra) || !extra.every((arg): arg is string => typeof arg === 'string')) {
    throw new Error('The launch configuration\'s args must be a list of texts, such as ["--no-wait"]');
  }

  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.env)) {
    if (value !== undefined) {
      env[name] = value;
    }
  }
  const envFile = text(config, 'envFile');
  if (envFile !== undefined) {
    const path = resolve(base, envFile);
    let content: string;
    try {
      content = await options.read(path);
    } catch (error) {
      throw new Error(`The launch configuration's envFile can't be read: ${path}`, { cause: error });
    }
    for (const [name, value] of Object.entries(parseEnv(content))) {
      if (value !== undefined) {
        env[name] = value;
      }
    }
  }
  const variables = config.env ?? {};
  if (!isRecord(variables)) {
    throw new Error("The launch configuration's env must be an object of variables and their values");
  }
  for (const [name, value] of Object.entries(variables)) {
    if (value === null) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete env[name];
    } else if (typeof value === 'string') {
      env[name] = value;
    } else {
      throw new Error(
        `The launch configuration's env gives ${name} ${JSON.stringify(value)}: a variable's value is a text, or null to unset it`,
      );
    }
  }
  const token = text(config, 'token') ?? env[TOKEN_VARIABLE] ?? randomBytes(24).toString('base64url');
  env[TOKEN_VARIABLE] = token;

  const rootArgs = root === undefined ? [] : ['--root', root];
  const portArgs = ['--debug-port', String(options.port)];
  const scriptArgs = script === undefined ? [] : ['--script', script];
  const args =
    test === undefined
      ? ['debug', ...scriptArgs, ...rootArgs, ...portArgs, ...extra]
      : [
          'test',
          '--path',
          test,
          '--debug',
          ...scriptArgs,
          ...rootArgs,
          ...(only === undefined ? [] : ['--only', only]),
          ...portArgs,
          ...extra,
        ];
  return {
    script,
    test,
    root,
    directory,
    args,
    cwd,
    env,
    token,
    port: options.port,
  };
}

/**
 * The configuration that F5 debugs: the one given, or, when it is empty, as
 * VS Code gives it without a launch.json, the script open in the editor, if
 * there is one.
 */
export function configurationToDebug(config: Configuration, file: string | undefined): Configuration | undefined {
  if (config.type === undefined && config.request === undefined && config.name === undefined) {
    return defaultConfiguration(file);
  }
  return config;
}

/** What a launch runs: a command, its arguments and its environment. */
export type LaunchRun = {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /**
   * Whether the session's port is published from a container's own network,
   * whose port accepts connections before the session listens.
   */
  readonly published: boolean;
  /** The command, as what the launch says names it, such as `tessere debug` or `tessere-cli test`. */
  readonly title: string;
};

export type RunOptions = {
  /** The Docker command, `tessere.docker.command`. */
  readonly docker: string;
  readonly platform: NodeJS.Platform;
  /** The user's home folder, as an absolute path. */
  readonly home?: string | undefined;
  /** The user's ids, which a container runs as on Linux. */
  readonly user?: { readonly uid: number; readonly gid: number } | undefined;
};

// Whether mounting a folder at its own path in the image would hide the
// image's own files, as the Docker script tells (RT-017).
function hidesImage(folder: string): boolean {
  return (
    [
      '/',
      '/bin',
      '/etc',
      '/lib',
      '/lib64',
      '/opt',
      '/opt/tessere',
      '/sbin',
      '/usr',
      '/usr/bin',
      '/usr/lib',
      '/usr/local',
      '/usr/local/bin',
      '/usr/local/lib',
    ].includes(folder) || ['/bin/', '/lib/', '/opt/tessere/'].some((prefix) => folder.startsWith(prefix))
  );
}

// Whether a variable of the launch's environment sets up the host's own
// system, which the container has its own of, or the Docker script: those
// that the Docker script doesn't pass on either.
function isHostVariable(name: string): boolean {
  return (
    [
      'PATH',
      'HOSTNAME',
      'TMPDIR',
      'TMP',
      'TEMP',
      'NODE_OPTIONS',
      'NODE_PATH',
      'TESSERE_IMAGE',
      'TESSERE_NETWORK',
      'TESSERE_DOCKER_OPTS',
    ].includes(name) || name.startsWith('LD_')
  );
}

/**
 * How a launch runs on a distribution's image, as the Docker script runs it
 * (RT-017): in a container that is removed once it ends, with the home
 * folder, and the folders the command reads that are outside it, mounted
 * at their own paths, in the command's working folder, as the user on
 * Linux, with the launch's environment, named variable by variable, so that
 * its values stay off the command line, and the options of its
 * `TESSERE_DOCKER_OPTS`. The network is the launch's `TESSERE_NETWORK`, or
 * else the host's on Linux and a network of the container's own on macOS,
 * whose Docker Desktop has the host's network only when it is turned on. On
 * a network of its own, the session's port is published to the host's
 * loopback only, and the session listens on the container's addresses,
 * unless the configuration's args say where.
 */
function imageRun(plan: LaunchPlan, image: string, options: RunOptions): Omit<LaunchRun, 'title'> {
  if (options.platform !== 'linux' && options.platform !== 'darwin') {
    throw new Error(
      `Launching on a Docker image, ${image}, works on Linux and macOS, as the Docker script does: on Windows, open the folder in WSL, or choose a command with Tessere: Select Distribution`,
    );
  }
  const network = plan.env.TESSERE_NETWORK?.trim() ?? '';
  const chosen = network === '' ? (options.platform === 'linux' ? 'host' : 'bridge') : network;
  const args = ['run', '--rm', '--network', chosen];

  const mounted: string[] = [];
  const home = options.home?.replace(/(?<=.)\/+$/, '');
  if (home !== undefined && home !== '' && !hidesImage(home)) {
    mounted.push(home);
  }
  const read = [plan.cwd, plan.root ?? (plan.script === undefined ? undefined : dirname(plan.script))];
  if (plan.test !== undefined) {
    read.push(testFolder(plan.test));
  }
  for (const folder of read) {
    if (folder === undefined || mounted.some((each) => isInside(folder, each))) {
      continue;
    }
    if (hidesImage(folder)) {
      throw new Error(
        `${folder} can't be mounted in the container, since it would hide the image's own files: debug a project's folder`,
      );
    }
    mounted.push(folder);
  }
  for (const folder of mounted) {
    args.push('--mount', `type=bind,src=${folder},dst=${folder}`);
  }
  args.push('--workdir', plan.cwd);
  if (options.platform === 'linux' && options.user !== undefined) {
    args.push('--user', `${String(options.user.uid)}:${String(options.user.gid)}`);
  }
  for (const name of Object.keys(plan.env)) {
    if (!isHostVariable(name)) {
      args.push('--env', name);
    }
  }
  args.push(...(plan.env.TESSERE_DOCKER_OPTS ?? '').split(/\s+/).filter((option) => option !== ''));

  // An app's own command line follows the first --, and stays the last.
  const end = plan.args.indexOf('--');
  const command = end === -1 ? [...plan.args] : plan.args.slice(0, end);
  const line = end === -1 ? [] : plan.args.slice(end);
  const published = chosen !== 'host';
  if (published) {
    args.push('--publish', `127.0.0.1:${String(plan.port)}:${String(plan.port)}`);
    if (!command.includes('--debug-host')) {
      command.push('--debug-host', '0.0.0.0');
    }
  }
  return { command: options.docker, args: [...args, image, ...command, ...line], env: plan.env, published };
}

/**
 * What runs a launch: the command of the distribution that checks the
 * script or the tests, or its image, which runs as the Docker script runs
 * it. The Standard Distribution built into the extension is an export,
 * which can't run anything.
 */
export function launchRun(plan: LaunchPlan, source: Source, options: RunOptions): LaunchRun {
  const title = `${commandName(source)} ${plan.test === undefined ? 'debug' : 'test'}`;
  switch (source.kind) {
    case 'command':
      return { command: source.command, args: plan.args, env: plan.env, published: false, title };
    case 'image':
      return { ...imageRun(plan, source.image, options), title };
    case 'builtin':
      throw new Error(
        `Debugging runs a distribution's command, such as tessere, and there is none for ${plan.test === undefined ? 'this script' : 'these tests'}: choose one with Tessere: Select Distribution, or install a distribution in the project, such as @tessere/tessere, or @tessere/tessere-cli for a command-line app`,
      );
  }
}

// The launch configuration of a launch.json that launches a path, as a
// script, or as tests: one whose `script` or `test` is the path, as an
// absolute path, one relative to the workspace folder, or one that starts
// with `${workspaceFolder}`. A configuration that has another variable in
// it, such as `${file}`, isn't taken for any one file.
function configured(
  configurations: unknown,
  key: 'script' | 'test',
  path: string,
  folder: string | undefined,
): Configuration | undefined {
  if (!Array.isArray(configurations)) {
    return undefined;
  }
  return configurations.find((config): config is Configuration => {
    if (!isRecord(config) || config.type !== DEBUG_TYPE || config.request !== 'launch') {
      return false;
    }
    if (key === 'script' && config.test !== undefined) {
      return false;
    }
    const given = config[key];
    if (typeof given !== 'string') {
      return false;
    }
    const substituted = folder === undefined ? given : given.replaceAll('${workspaceFolder}', folder);
    if (substituted.includes('${') || (folder === undefined && !isAbsolute(substituted))) {
      return false;
    }
    return resolve(folder ?? '/', substituted) === resolve(path);
  });
}

/**
 * The configuration that **Tessere: Debug Script** debugs a script with
 * (EXT-002): the launch configuration of the folder's launch.json that
 * launches it, or else one of its own.
 *
 * @param configurations The `configurations` of the folder's launch.json.
 */
export function scriptConfiguration(
  script: string,
  folder: string | undefined,
  configurations: unknown,
): Configuration {
  if (!script.endsWith('.tess') || isTestFile(script)) {
    throw new Error(
      `${basename(script)} isn't a Tessere script: open a script to debug it, or debug a test file's tests with Tessere: Debug Tests`,
    );
  }
  return (
    configured(configurations, 'script', script, folder) ?? {
      type: DEBUG_TYPE,
      request: 'launch',
      name: `Debug ${basename(script)}`,
      script,
    }
  );
}

/**
 * The configuration that **Tessere: Debug Tests** debugs the tests of a test
 * file or a folder with (EXT-002): the launch configuration of the folder's
 * launch.json that launches them, or else one of its own.
 *
 * @param configurations The `configurations` of the folder's launch.json.
 */
export function testsConfiguration(test: string, folder: string | undefined, configurations: unknown): Configuration {
  if (test.endsWith('.tess') && !isTestFile(test)) {
    throw new Error(
      `${basename(test)} isn't a test file: debug the tests of a file whose name ends in ${TEST_FILE_SUFFIX}, or of a folder, or debug the script with Tessere: Debug Script`,
    );
  }
  return (
    configured(configurations, 'test', test, folder) ?? {
      type: DEBUG_TYPE,
      request: 'launch',
      name: isTestFile(test) ? `Debug ${basename(test)}` : `Debug the tests of ${basename(test)}`,
      test,
    }
  );
}

/** The entry of a resolved launch configuration that names its plan. */
export const LAUNCH_KEY = '__tessereLaunch';

/**
 * The plans of launches, kept from when their configurations are resolved
 * until they start: a configuration goes to the session, so it only names
 * its plan, whose environment stays in the extension.
 */
export class LaunchPlans {
  private readonly plans = new Map<string, LaunchPlan>();

  /** Keeps a plan, and gives the configuration that names it, with its script or its tests, and its token. */
  add(config: Configuration, plan: LaunchPlan): Configuration {
    const id = randomUUID();
    this.plans.set(id, plan);
    return {
      ...config,
      ...(plan.script === undefined ? {} : { script: plan.script }),
      ...(plan.test === undefined ? {} : { test: plan.test }),
      token: plan.token,
      [LAUNCH_KEY]: id,
    };
  }

  /** Takes the plan that a configuration names, which it gives once. */
  take(config: Configuration): LaunchPlan {
    const id = config[LAUNCH_KEY];
    const plan = typeof id === 'string' ? this.plans.get(id) : undefined;
    if (typeof id !== 'string' || plan === undefined) {
      throw new Error('The launch configuration was not resolved by the Tessere extension');
    }
    this.plans.delete(id);
    return plan;
  }
}

/** Where an attach configuration connects. */
export type AttachTarget = { readonly host: string; readonly port: number };

/** The address an attach configuration gives: `host` and `port`, 127.0.0.1 and 4711 by default. */
export function attachTarget(config: Configuration): AttachTarget {
  checkLogLevel(config, 'attach');
  const host = config.host ?? DEFAULT_DEBUG_HOST;
  if (typeof host !== 'string' || host.trim() === '') {
    throw new Error(
      `The attach configuration's host must be an address, such as "127.0.0.1", not ${JSON.stringify(host)}`,
    );
  }
  const port = config.port ?? DEFAULT_DEBUG_PORT;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `The attach configuration's port must be a port, a whole number from 1 to 65535, not ${JSON.stringify(port)}`,
    );
  }
  const mappings = config.pathMappings;
  if (
    mappings !== undefined &&
    !(
      Array.isArray(mappings) &&
      mappings.every(
        (mapping) =>
          isRecord(mapping) &&
          typeof mapping.localRoot === 'string' &&
          typeof mapping.remoteRoot === 'string' &&
          isAbsolute(mapping.localRoot),
      )
    )
  ) {
    throw new Error(
      "The attach configuration's pathMappings must be a list of pairs of a localRoot, a folder of this machine, and a remoteRoot, the same folder where the service runs",
    );
  }
  return { host, port };
}

/**
 * What the extension warns about when a debug session says what it runs,
 * in its `tessere` event: a service on a runtime of another line than the
 * extension's (VER-007), whose debugging may differ.
 *
 * @param own The version of Tessere the extension is made for, its DSL's.
 */
export function versionWarning(versions: unknown, own: string | undefined): string | undefined {
  if (own === undefined || !isRecord(versions) || typeof versions.runtime !== 'string') {
    return undefined;
  }
  if (lineOf(versions.runtime) === lineOf(own)) {
    return undefined;
  }
  const service =
    isRecord(versions.service) && typeof versions.service.name === 'string' ? versions.service.name : 'The service';
  return `${service} runs on version ${versions.runtime} of Tessere, and the extension is made for version ${own}, so debugging may not work as it should`;
}

/** A port of the loopback interface that no program listens on, for a launch's session. */
export function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, DEFAULT_DEBUG_HOST, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolvePort(port);
      });
    });
  });
}
