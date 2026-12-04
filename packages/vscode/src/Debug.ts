import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parseEnv } from 'node:util';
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

/** The configuration that debugs a script without a launch.json: the one open in the editor. */
export function defaultConfiguration(file: string | undefined): Configuration | undefined {
  if (file?.endsWith('.tess') !== true) {
    return undefined;
  }
  return { type: DEBUG_TYPE, request: 'launch', name: 'Debug the script', script: file };
}

/** How a launch runs `tessere debug`. */
export type LaunchPlan = {
  /** The script, as an absolute path. */
  readonly script: string;
  /** The arguments of the `tessere` command. */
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

/**
 * What a launch configuration runs (section 10 of the debugging proposal):
 * `tessere debug` on its `script`, with its `root` and `args`, in its `cwd`,
 * the workspace folder by default, with the extension's environment, then
 * the variables of its `envFile`, then its `env`, in which `null` unsets a
 * variable. The session listens on `port`, and wants a token of the
 * launch's own, unless the configuration gives one, so that no other
 * program on the machine can take the session first.
 */
export async function planLaunch(config: Configuration, options: LaunchOptions): Promise<LaunchPlan> {
  const base = options.folder ?? process.cwd();
  const given = text(config, 'script');
  if (given === undefined) {
    throw new Error(
      'A launch configuration needs script, the script to debug, such as "${workspaceFolder}/index.tess"',
    );
  }
  const script = resolve(base, given);
  const cwdGiven = text(config, 'cwd');
  const cwd = cwdGiven === undefined ? (options.folder ?? dirname(script)) : resolve(base, cwdGiven);
  const root = text(config, 'root');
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

  return {
    script,
    args: [
      'debug',
      '--script',
      script,
      ...(root === undefined ? [] : ['--root', resolve(base, root)]),
      '--debug-port',
      String(options.port),
      ...extra,
    ],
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

/**
 * The `tessere` command that launches a script: the one whose distribution
 * checks it. An image, and the export built into the extension, can't yet.
 */
export function launchCommand(source: Source): string {
  switch (source.kind) {
    case 'command':
      return source.command;
    case 'image':
      throw new Error(
        `Launching a script on a Docker image, ${source.image}, isn't supported yet: run the image with debug in place of run, with the session's port published, and attach to it`,
      );
    case 'builtin':
      throw new Error(
        'Debugging runs a tessere command, and there is none for this script: choose one with Tessere: Select Distribution, or install @tessere/tessere in the project',
      );
  }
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

  /** Keeps a plan, and gives the configuration that names it, with its script and its token. */
  add(config: Configuration, plan: LaunchPlan): Configuration {
    const id = randomUUID();
    this.plans.set(id, plan);
    return { ...config, script: plan.script, token: plan.token, [LAUNCH_KEY]: id };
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
