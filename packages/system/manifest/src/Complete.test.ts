import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@jest/globals';
import type { Manifest, ManifestSchema, ManifestType } from './index';
import { completeManifest, linkManifest, readManifest, TELEMETRY_DESCRIPTION } from './index';

// The Telemetry that a type marked span gets (CORE-056).

const PACKAGE = '@acme/listener';

// A type of kind listener, with these keys besides.
function listener(more: Partial<ManifestType> = {}): ManifestType {
  return {
    kind: 'listener',
    id: 'required',
    schema: { type: 'object', additionalProperties: false, properties: { port: { type: 'integer' } } },
    ...more,
  };
}

function telemetryOf(manifest: Manifest, ...path: string[]): ManifestSchema | undefined {
  let types = manifest.types;
  let type: ManifestType | undefined;
  for (const name of path) {
    type = types[name];
    types = type?.types ?? {};
  }
  return type?.schema.properties?.Telemetry;
}

describe('completeManifest', () => {
  it('gives a type marked span the property Telemetry, of run-time expressions, with its options and description', () => {
    const manifest: Manifest = {
      types: {
        AcmeListener: listener({
          span: {
            scope: ['request', 'session'],
            headers: ['request.headers'],
            query: ['request.query'],
            credentials: ['request.cookies'],
            schemas: { workflow: { child: 'Workflow', of: 'Result' } },
            description: 'They read the request, once it is answered.',
          },
        }),
      },
    };
    const completed = completeManifest(manifest, PACKAGE);
    expect(telemetryOf(completed, 'AcmeListener')).toEqual({
      type: 'object',
      description: `${TELEMETRY_DESCRIPTION} They read the request, once it is answered.`,
      additionalProperties: { 'x-tessere': { expression: 'runtime' } },
      'x-tessere': {
        telemetry: true,
        scope: ['request', 'session'],
        schemas: { workflow: { child: 'Workflow', of: 'Result' } },
        headers: ['request.headers'],
        query: ['request.query'],
        credentials: ['request.cookies'],
      },
    });
    // The other properties stay, and the manifest given doesn't change.
    expect(completed.types.AcmeListener?.schema.properties?.port).toEqual({ type: 'integer' });
    expect(manifest.types.AcmeListener?.schema.properties).not.toHaveProperty('Telemetry');
  });

  it("gives span: true Tessere's description alone, and no options but telemetry", () => {
    const completed = completeManifest({ types: { AcmeListener: listener({ span: true }) } }, PACKAGE);
    expect(telemetryOf(completed, 'AcmeListener')).toEqual({
      type: 'object',
      description: TELEMETRY_DESCRIPTION,
      additionalProperties: { 'x-tessere': { expression: 'runtime' } },
      'x-tessere': { telemetry: true },
    });
  });

  it('completes nested types, and leaves types that are not marked as they are', () => {
    const completed = completeManifest(
      { types: { AcmeListener: listener({ types: { Route: listener({ kind: 'route', span: true }) } }) } },
      PACKAGE,
    );
    expect(telemetryOf(completed, 'AcmeListener', 'Route')).toMatchObject({ 'x-tessere': { telemetry: true } });
    expect(telemetryOf(completed, 'AcmeListener')).toBeUndefined();
  });

  it('gives a type whose schema is a $ref a copy of the definition, which stays as it is written', () => {
    const resolver: ManifestSchema = {
      type: 'object',
      additionalProperties: false,
      properties: { workflow: { $ref: '#/$defs/name' } },
    };
    const manifest: Manifest = {
      $defs: { resolver, name: { type: 'string' } },
      types: {
        Query: listener({ kind: 'route', schema: { $ref: '#/$defs/resolver' }, span: true }),
        Field: listener({ kind: 'route', schema: { $ref: '#/$defs/resolver', description: 'A field' }, span: true }),
        Type: listener({ kind: 'route', schema: { $ref: '#/$defs/resolver' } }),
      },
    };
    const completed = completeManifest(manifest, PACKAGE);
    expect(completed.$defs).toEqual(manifest.$defs);
    expect(completed.types.Type?.schema).toEqual({ $ref: '#/$defs/resolver' });
    expect(completed.types.Query?.schema).toEqual({
      ...resolver,
      properties: { ...resolver.properties, Telemetry: telemetryOf(completed, 'Query') },
    });
    expect(completed.types.Field?.schema.description).toBe('A field');
    // Linked, each marked type has it, beside the definition's properties.
    const linked = linkManifest(completed).types;
    expect(Object.keys(linked.Query?.schema.properties ?? {})).toEqual(['workflow', 'Telemetry']);
    expect(linked.Query?.schema.properties?.workflow).toEqual({ type: 'string' });
    expect(Object.keys(linked.Type?.schema.properties ?? {})).toEqual(['workflow']);
  });

  it('refuses a type that declares Telemetry itself, through a $ref too, naming the package and the type', () => {
    const declared = (schema: ManifestSchema, $defs?: Record<string, ManifestSchema>) => () =>
      completeManifest(
        { ...($defs === undefined ? {} : { $defs }), types: { AcmeListener: listener({ schema }) } },
        PACKAGE,
      );
    const message =
      "The package '@acme/listener' declares 'Telemetry' on its type 'AcmeListener', which is Tessere's: mark the type with 'span', beside 'kind', and name 'Telemetry' in its construct args";
    expect(declared({ type: 'object', properties: { Telemetry: { type: 'object' } } })).toThrow(message);
    expect(declared({ $ref: '#/$defs/own' }, { own: { properties: { Telemetry: {} } } })).toThrow(message);
  });

  it('refuses a type named Telemetry, at any depth', () => {
    const message =
      "The package '@acme/listener' declares a type 'Telemetry', which is the name of Tessere's block: give the type another name";
    expect(() => completeManifest({ types: { Telemetry: listener() } }, PACKAGE)).toThrow(message);
    expect(() =>
      completeManifest({ types: { AcmeListener: listener({ types: { Telemetry: listener() } }) } }, PACKAGE),
    ).toThrow(message);
  });

  it('refuses an x-tessere.telemetry that it did not write, in a type or a definition', () => {
    const own: ManifestSchema = { type: 'object', 'x-tessere': { telemetry: true } };
    expect(() =>
      completeManifest(
        { types: { AcmeListener: listener({ schema: { type: 'object', properties: { trace: own } } }) } },
        PACKAGE,
      ),
    ).toThrow(
      "The package '@acme/listener' gives its type 'AcmeListener' x-tessere.telemetry, which only Tessere writes: mark the type with 'span', beside 'kind', to give its blocks Telemetry",
    );
    expect(() => completeManifest({ $defs: { trace: own }, types: {} }, PACKAGE)).toThrow(
      "The package '@acme/listener' gives its definition 'trace' x-tessere.telemetry",
    );
    expect(() =>
      completeManifest(
        { types: { AcmeListener: listener({ types: { Route: listener({ kind: 'route', request: own }) } }) } },
        PACKAGE,
      ),
    ).toThrow("its type 'Route' x-tessere.telemetry");
  });

  it("refuses a span that isn't true or an object of its keys", () => {
    const span = (value: unknown) => () =>
      completeManifest({ types: { AcmeListener: listener({ span: value as true }) } }, PACKAGE);
    expect(span(false)).toThrow(
      "The package '@acme/listener' gives its type 'AcmeListener' a 'span' of false: it must be true, or an object of description, scope, schemas, headers, query, credentials",
    );
    expect(span({ telemetry: true })).toThrow("a 'span' with 'telemetry'");
    expect(span({ scope: 'request' })).toThrow("a 'span' whose scope isn't a list of names");
    expect(span({ description: 3 })).toThrow("a 'span' whose description isn't text");
    expect(span({ schemas: [] })).toThrow("a 'span' whose schemas isn't an object");
  });

  it('leaves a lower-case traced alone, which is a component’s own', () => {
    const traced: ManifestSchema = { type: 'array', items: { type: 'string' } };
    const completed = completeManifest(
      { types: { AcmeListener: listener({ schema: { type: 'object', properties: { traced } } }) } },
      PACKAGE,
    );
    expect(completed.types.AcmeListener?.schema.properties?.traced).toEqual(traced);
  });
});

describe('readManifest', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  // A folder with an installed package of this manifest, and the file it is
  // found from.
  async function installed(manifest: string): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'tessere-manifest-'));
    dirs.push(root);
    const folder = join(root, 'node_modules', '@acme', 'listener');
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, 'package.json'),
      JSON.stringify({ name: PACKAGE, main: 'index.js', tessere: { manifest: 'manifest.yaml' } }),
    );
    await writeFile(join(folder, 'index.js'), '');
    await writeFile(join(folder, 'manifest.yaml'), manifest);
    return join(root, 'services.yaml');
  }

  it('completes the manifest it reads', async () => {
    const from = await installed(
      'types:\n  AcmeListener:\n    kind: listener\n    id: required\n    span: true\n    schema: { type: object }\n',
    );
    const manifest = await readManifest(PACKAGE, from);
    expect(manifest.types.AcmeListener?.schema.properties?.Telemetry).toMatchObject({
      'x-tessere': { telemetry: true },
    });
  });

  it('refuses a manifest that declares what is Tessere’s, naming the package', async () => {
    const from = await installed(
      'types:\n  AcmeListener:\n    kind: listener\n    id: required\n    schema: { type: object, properties: { Telemetry: { type: object } } }\n',
    );
    await expect(readManifest(PACKAGE, from)).rejects.toThrow("The package '@acme/listener' declares 'Telemetry'");
  });
});
