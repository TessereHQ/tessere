import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A distribution (DIST-001): the framework wired with a chosen set of
 * components, which the `tessere` command runs scripts on. The Standard
 * Distribution, `@tessere/runtime`, is one, and a custom distribution is
 * built the same way.
 */
export type Distribution = {
  /** The name of the distribution's npm package, such as `@tessere/runtime`, which it reports at start-up (DIST-004). */
  name: string;
  /** The version of the distribution's npm package, such as `0.1.0` (DIST-004). */
  version: string;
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

/**
 * The distribution that an npm package in `directory` holds: its name and
 * version from its `package.json`, and its service definition, the
 * `services.yaml` beside it. A distribution's own code calls this with the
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
  const { name, version } = (typeof metadata === 'object' && metadata !== null ? metadata : {}) as {
    name?: unknown;
    version?: unknown;
  };
  if (typeof name !== 'string' || name === '' || typeof version !== 'string' || version === '') {
    throw new Error(`The distribution's package.json, ${file}, gives no name or version`);
  }
  return { name, version, services: join(directory, 'services.yaml') };
}
