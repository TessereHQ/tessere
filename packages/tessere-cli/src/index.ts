import { fileURLToPath } from 'node:url';
import { readDistribution } from '@tessere/distro';
import type { Distribution } from '@tessere/distro';

/**
 * The CLI Distribution (DIST-013): the name and version of this package, and
 * its service definition, `services.yaml`, which wires the components of
 * command-line apps. Its `tessere-cli` command runs scripts on it, and so can
 * `Runtime.create` from `@tessere/runtime`.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-annotations -- without it, the published types import @tessere/runtime, which isn't a dependency
export const distribution: Distribution = readDistribution(fileURLToPath(new URL('..', import.meta.url)));
