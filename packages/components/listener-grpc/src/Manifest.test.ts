import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { readsCredentialHeader } from '@tessere/core';
import { parse } from 'yaml';

type Schema = { type?: unknown; properties?: Record<string, Schema>; 'x-tessere'?: Record<string, unknown> };
type Type = { schema: Schema; types?: Record<string, Type> };

async function listenerType(): Promise<Type> {
  const manifest = parse(await readFile(new URL('../manifest.yaml', import.meta.url), 'utf8')) as {
    types: Record<string, Type>;
  };
  const type = manifest.types.GrpcListener;
  if (type === undefined) {
    throw new Error('The manifest has no type GrpcListener');
  }
  return type;
}

// `tessere validate` refuses a traced value that reads a header of OBS-012
// where the manifest says the headers are (DSL-140), which @tessere/dsl's
// tests check for any manifest: here, that the listener's say where its
// metadata is, so that the refusal applies to its maps.
describe("the gRPC listener's traced maps (OBS-012, OBS-013)", () => {
  it("are a list or a map on the listener, and a map on a route, whose metadata's credentials validate refuses", async () => {
    const listener = await listenerType();
    const own = listener.schema.properties?.traced;
    const route = listener.types?.Route?.schema.properties?.traced;
    expect(own?.type).toEqual(['array', 'object']);
    expect(own?.['x-tessere']).toEqual({
      traced: true,
      scope: ['request', 'metadata', 'session'],
      headers: ['metadata'],
    });
    expect(route?.type).toBe('object');
    expect(route?.['x-tessere']).toEqual({ traced: true, headers: ['metadata'] });
    for (const headers of [own?.['x-tessere']?.headers, route?.['x-tessere']?.headers] as string[][]) {
      expect(
        ['metadata.authorization', 'metadata.X-Api-Key', 'metadata', 'metadata.x-request-id'].map((read) =>
          readsCredentialHeader(read, headers),
        ),
      ).toEqual([true, true, true, false]);
    }
  });
});
