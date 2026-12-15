import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * A distribution (DIST-001): the runtime wired with a chosen set of
 * components, which the `tessere` command runs scripts on. The Standard
 * Distribution, `@tessere/tessere`, is one, and a custom distribution is
 * built the same way.
 */
export type Distribution = {
  /** The name of the distribution's npm package, such as `@tessere/tessere`, which it reports at start-up (DIST-004). */
  name: string;
  /**
   * The name the `tessere` command shows for the distribution, such as
   * `Tessere Standard Distribution`: in its help, with `--version` and in
   * `tessere export components` (DIST-011). Undefined for a distribution that gives
   * none, which the command shows by its package's `name`.
   */
  title?: string;
  /** The version of the distribution's npm package, such as `0.1.0` (DIST-004). */
  version: string;
  /**
   * The name users type to run the distribution's `tessere` command, the bin
   * of its package, such as `tessere-cli`, which its help shows in its usage
   * lines (DIST-014). Undefined for `tessere`.
   */
  command?: string;
  /**
   * The path of the distribution's service definition, its `services.yaml`
   * (DIST-007). The component packages it lists are resolved from there, so
   * they are the distribution's own dependencies.
   */
  services: string;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The name a service definition gives its distribution (DIST-011), if it
// gives one as text. A definition that can't be read gives none here: the
// commands that load it say what is wrong with it, which the service locator
// does for a name that isn't text too, while --help and --version still work.
function titleOf(services: string): string | undefined {
  let definition: unknown;
  try {
    definition = parse(readFileSync(services, 'utf8'));
  } catch {
    return undefined;
  }
  const { name } = (typeof definition === 'object' && definition !== null ? definition : {}) as { name?: unknown };
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : undefined;
}

// The name of a package's command: its bin's, if it has exactly one, or its
// name without its scope, for a bin given as a path alone, as npm names it.
function commandOf(name: string, bin: unknown): string | undefined {
  if (typeof bin === 'string') {
    return name.replace(/^@[^/]+\//, '');
  }
  const names = typeof bin === 'object' && bin !== null ? Object.keys(bin) : [];
  return names.length === 1 ? names[0] : undefined;
}

/**
 * The distribution that an npm package in `directory` holds: its name and
 * version from its `package.json`, the name of its command from its bin
 * (DIST-014), and its service definition, the `services.yaml` beside it,
 * with the name the definition gives the distribution, if any, as its
 * `title` (DIST-011). A distribution's own code calls this with the
 * directory of its package.
 *
 * @throws Error if the package.json can't be read, or gives no name or
 *   version.
 */
export function readDistribution(directory: string): Distribution {
  const file = join(directory, 'package.json');
  let metadata: unknown;
  try {
    metadata = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`The distribution's package.json can't be read: ${messageOf(error)}`, { cause: error });
  }
  const { name, version, bin } = (typeof metadata === 'object' && metadata !== null ? metadata : {}) as {
    name?: unknown;
    version?: unknown;
    bin?: unknown;
  };
  if (typeof name !== 'string' || name === '' || typeof version !== 'string' || version === '') {
    throw new Error(`The distribution's package.json, ${file}, gives no name or version`);
  }
  const services = join(directory, 'services.yaml');
  const title = titleOf(services);
  const command = commandOf(name, bin);
  return {
    name,
    ...(title === undefined ? {} : { title }),
    version,
    ...(command === undefined || command === 'tessere' ? {} : { command }),
    services,
  };
}
