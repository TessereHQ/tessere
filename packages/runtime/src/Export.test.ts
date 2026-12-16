import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { readExport } from '@tessere/dsl';
import type { Distribution } from './Distribution';
import { Runtime } from './Runtime';
import { loadWiring, ServiceLocator } from './ServiceLocator';

// A distribution's export (DIST-005), and the wiring it is made from, loaded
// without what checking a script doesn't use (FW-004), on service definitions
// of the tests' own (NFR-018).

const distribution: Distribution = {
  name: '@tessere/test-distribution',
  version: '0.0.0',
  services: fileURLToPath(new URL('../test/services.yaml', import.meta.url)),
};
const wiring = fileURLToPath(new URL('../test/wiring.yaml', import.meta.url));

// The version of a package that the tests' services resolve.
function versionOf(name: string): string {
  const entry = createRequire(distribution.services).resolve(name);
  for (let dir = dirname(entry); ; dir = dirname(dir)) {
    try {
      const metadata = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
        name?: string;
        version: string;
      };
      if (metadata.name === name) {
        return metadata.version;
      }
    } catch {
      // Not the package's folder yet.
    }
    if (dirname(dir) === dir) {
      throw new Error(`No package.json of ${name} above ${entry}`);
    }
  }
}

describe('loadWiring', () => {
  it('creates only the expression engines and process, so that a service that cannot be created is no matter', async () => {
    await expect(ServiceLocator.create(wiring, {})).rejects.toThrow("Cannot create the shared service 'Broken'");
    const loaded = await loadWiring(wiring, {});
    expect(loaded.wiring.rootType).toBe('Service');
    expect(loaded.wiring.testRootType).toBeUndefined();
    expect(loaded.wiring.process).toBeUndefined();
    expect(Object.keys(loaded.wiring.engines.engines)).toEqual(['js']);
    expect(loaded.engines).toEqual({
      js: { name: '@tessere/expression-javascript', version: versionOf('@tessere/expression-javascript') },
    });
  });

  it('leaves out the types a component entry excludes', async () => {
    const { wiring: loaded, components } = await loadWiring(wiring, {});
    expect(components.map(({ name }) => name)).toEqual(['@tessere/service', '@tessere/workflow']);
    const workflow = loaded.manifests[1];
    expect(workflow?.types).toHaveProperty('Workflow');
    expect(workflow?.types).not.toHaveProperty('DelayStep');
  });
});

describe('Runtime.export', () => {
  it('gives what the DSL needs to check scripts against the distribution, as data', async () => {
    const exported = await Runtime.export(distribution, { env: {} });
    expect(JSON.parse(JSON.stringify(exported))).toEqual(exported);
    expect(readExport(exported)).toEqual(exported);
    expect(exported).toMatchObject({
      format: 1,
      distribution: { name: '@tessere/test-distribution', version: '0.0.0' },
      dsl: versionOf('@tessere/dsl'),
      root: 'Service',
      testRoot: 'TestSuite',
      expressions: {
        default: 'js',
        engines: {
          js: {
            package: '@tessere/expression-javascript',
            version: versionOf('@tessere/expression-javascript'),
            scan: 'code',
          },
        },
      },
    });
    expect(exported.components.map((component) => component.package)).toEqual([
      '@tessere/service',
      '@tessere/config',
      '@tessere/workflow',
      '@tessere/listener-http',
      '@tessere/listener-graphql',
      '@tessere/listener-schedule',
      '@tessere/connector-http',
      '@tessere/logger',
      '@tessere/sink-console',
      '@tessere/test',
    ]);
    expect(exported.components[3]?.version).toBe(versionOf('@tessere/listener-http'));
    expect(exported.components[3]?.manifest.types).toHaveProperty('HttpListener');
    // The process values the definition names, and only those.
    expect(exported.process?.properties?.map(({ name }) => name)).toEqual(['pid', 'cpus']);
  });
});
