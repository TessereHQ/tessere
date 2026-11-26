import { fileURLToPath } from 'node:url';
import { readDistribution } from '@tessere/framework';
import type { Distribution } from '@tessere/framework';

/**
 * The Standard Distribution (DIST-003): the name and version of this package,
 * and its service definition, `services.yaml`, which wires the standard
 * components. Its `tessere` command runs scripts on it, and so can
 * `Runtime.create` from `@tessere/framework`.
 */
export const distribution: Distribution = readDistribution(fileURLToPath(new URL('..', import.meta.url)));
