import { fileURLToPath } from 'node:url';
import { readDistribution } from '@tessere/framework';
import type { Distribution } from '@tessere/framework';

/**
 * The distribution the end-to-end tests run scripts on (NFR-019): the name
 * and version of this package, and its service definition, `services.yaml`,
 * which wires the components the tests use.
 */
export const distribution: Distribution = readDistribution(fileURLToPath(new URL('..', import.meta.url)));
