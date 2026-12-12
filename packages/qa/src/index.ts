import { fileURLToPath } from 'node:url';
import { readDistribution } from '@tessere/runtime';
import type { Distribution } from '@tessere/runtime';

/**
 * The distribution the end-to-end tests run scripts on (NFR-019): the name
 * and version of this package, and its service definition, `services.yaml`,
 * which wires the components the tests use.
 */
export const distribution: Distribution = readDistribution(fileURLToPath(new URL('..', import.meta.url)));

/**
 * The distribution the end-to-end tests of apps run scripts on (NFR-019):
 * this package, with `app.yaml` as its service definition, whose root type is
 * `App` (CORE-052).
 */
export const apps: Distribution = {
  ...distribution,
  name: '@tessere/qa-apps',
  services: fileURLToPath(new URL('../app.yaml', import.meta.url)),
};
