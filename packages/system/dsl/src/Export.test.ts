import { describe, expect, it } from '@jest/globals';
import type { IExpressionEngine } from '@tessere/core';
import { Dsl } from './Dsl';
import { dslOptionsOf, EXPORT_FORMAT, ExportError, readExport } from './Export';
import type { DistributionExport } from './Export';

// A distribution's export (DIST-005), as `tessere export components --json`
// prints it, with manifests of the test's own (NFR-018), read back and turned
// into what the DSL checks scripts with.

const engine: IExpressionEngine = {
  scan: 'code',
  check: () => ({ errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true }),
  compile: () => {
    throw new Error('not used');
  },
};

function exportOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 1,
    distribution: { name: '@acme/tessere', version: '1.4.0' },
    dsl: '1.4.0',
    root: 'Service',
    testRoot: 'TestSuite',
    components: [
      {
        package: '@acme/service',
        version: '1.4.0',
        manifest: {
          types: {
            Service: {
              kind: 'service',
              id: 'none',
              schema: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false },
            },
            TestSuite: { kind: 'test', id: 'none', schema: { type: 'object' } },
          },
        },
      },
    ],
    expressions: { default: 'js', engines: { js: { package: '@acme/expression', version: '2.0.0', scan: 'code' } } },
    process: { type: 'object', properties: [{ name: 'cpus', schema: { type: 'integer' }, required: true }] },
    ...overrides,
  };
}

describe('readExport', () => {
  it('reads an export, as tessere export components --json prints it', () => {
    const exported = readExport(JSON.parse(JSON.stringify(exportOf())));
    expect(exported).toEqual({ ...exportOf(), format: EXPORT_FORMAT });
  });

  it('leaves out the fields it does not know, so that a newer distribution can still be read', () => {
    const exported = readExport(exportOf({ formats: { postcode: {} }, origin: 'later' }));
    expect(exported).not.toHaveProperty('formats');
    expect(exported).not.toHaveProperty('origin');
  });

  it('reads an export without tests, versions or process', () => {
    const exported = readExport(
      exportOf({
        testRoot: undefined,
        process: undefined,
        components: [{ package: '@acme/service', manifest: { types: {} } }],
        expressions: { default: 'js', engines: { js: { package: '@acme/expression', scan: 'text' } } },
      }),
    );
    expect(exported.testRoot).toBeUndefined();
    expect(exported.process).toBeUndefined();
    expect(exported.components).toEqual([{ package: '@acme/service', version: undefined, manifest: { types: {} } }]);
    expect(exported.expressions.engines.js).toEqual({ package: '@acme/expression', version: undefined, scan: 'text' });
  });

  it("reads the helpers an engine's expressions find on util (CORE-051)", () => {
    const util = { uuid: { kind: 'function', varies: true }, text: { kind: 'object', members: {} } };
    const exported = readExport(
      exportOf({
        expressions: { default: 'js', engines: { js: { package: '@acme/expression', scan: 'code', util } } },
      }),
    );
    expect(exported.expressions.engines.js?.util).toEqual(util);
    expect(readExport(exportOf()).expressions.engines.js).not.toHaveProperty('util');
  });

  it('refuses an export of a newer format, asking for the reader to be updated', () => {
    expect(() => readExport(exportOf({ format: 2 }))).toThrow(
      new ExportError(
        'The export is of format 2, newer than the format 1 that this version of @tessere/dsl reads: update the tool that reads it',
      ),
    );
  });

  it('refuses what is not an export, naming what is wrong', () => {
    expect(() => readExport([])).toThrow('The export must be an object, as tessere export components --json prints it');
    expect(() => readExport({})).toThrow("The export's format must be a whole number from 1");
    expect(() => readExport(exportOf({ distribution: { name: '@acme/tessere' } }))).toThrow(
      "The export's distribution.version must be a string that isn't empty",
    );
    expect(() => readExport(exportOf({ components: {} }))).toThrow("The export's components must be a list");
    expect(() => readExport(exportOf({ components: [{ package: '@acme/service', manifest: {} }] }))).toThrow(
      "The export's components[0].manifest.types must be an object",
    );
    expect(() =>
      readExport(exportOf({ expressions: { default: 'js', engines: { js: { package: '@acme/x', scan: 3 } } } })),
    ).toThrow("The export's expressions.engines.js.scan must be a string that isn't empty, such as code or text");
    expect(() =>
      readExport(exportOf({ expressions: { default: 'mus', engines: { js: { package: '@acme/x', scan: 'code' } } } })),
    ).toThrow("The export's default engine, 'mus', is not one of its engines");
    expect(() =>
      readExport(
        exportOf({ expressions: { default: 'js', engines: { js: { package: '@acme/x', scan: 'code', util: [] } } } }),
      ),
    ).toThrow("The export's expressions.engines.js.util must be an object, of the helpers by their names");
    expect(() => readExport(exportOf({ process: { type: 'string' } }))).toThrow(
      "The export's process must be an object schema",
    );
  });
});

describe('dslOptionsOf', () => {
  const exported: DistributionExport = readExport(exportOf());
  const read = (): Promise<string> => Promise.resolve('');

  it("gives what the DSL takes for the distribution's scripts", () => {
    const options = dslOptionsOf(exported, { js: engine }, read);
    expect(options).toEqual({
      read,
      manifests: [exported.components[0]?.manifest],
      engines: { default: 'js', engines: { js: engine } },
      rootType: 'Service',
      process: exported.process,
    });
  });

  it('attaches test files when asked to, as tessere test checks them', () => {
    expect(dslOptionsOf(exported, { js: engine }, read, { tests: true }).attachType).toBe('TestSuite');
    expect(() => dslOptionsOf({ ...exported, testRoot: undefined }, { js: engine }, read, { tests: true })).toThrow(
      'The distribution @acme/tessere has no tests: its export names no testRoot',
    );
  });

  it('needs an engine for each of the export’s engines', () => {
    expect(() => dslOptionsOf(exported, {}, read)).toThrow("No engine is given for the expressions of 'js'");
  });

  it('checks a script against the exported manifests', async () => {
    const files: Record<string, string> = { '/p/index.tess': 'Service\n  name = "Shop"\n  colour = "blue"\n' };
    const dsl = new Dsl(
      dslOptionsOf(exported, { js: engine }, (path) =>
        files[path] === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(files[path]),
      ),
    );
    const { diagnostics } = await dsl.process('/p/index.tess');
    expect(diagnostics.map(({ code, location }) => [code, location?.line])).toEqual([['DSL_UNKNOWN_ATTRIBUTE', 2]]);
  });
});
