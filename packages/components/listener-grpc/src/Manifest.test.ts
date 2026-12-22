import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { readsCredentialHeader } from '@tessere/core';
import { parse } from 'yaml';

type Span = { scope?: string[]; headers?: string[]; description?: string };
type Type = { span?: Span; schema: { properties?: Record<string, unknown> }; types?: Record<string, Type> };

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

// The listener and its routes are marked `span`, so that Tessere gives each
// `Telemetry` (CORE-056), whose `headers` the mark gives: `tessere validate`
// refuses a Telemetry value that reads a header of OBS-012 where they say the
// headers are (DSL-140), which @tessere/dsl's tests check for any manifest:
// here, that the marks say where the call's metadata is, so that the refusal
// applies to their Telemetry.
describe("the gRPC listener's Telemetry (OBS-012, OBS-013)", () => {
  it('is given to the listener and to a route by their span marks, which name where the metadata is', async () => {
    const listener = await listenerType();
    const route = listener.types?.Route;
    expect(listener.span).toMatchObject({ scope: ['request', 'metadata', 'session'], headers: ['metadata'] });
    expect(route?.span).toMatchObject({ headers: ['metadata'] });
    for (const type of [listener, route]) {
      expect(type?.schema.properties).not.toHaveProperty(['traced']);
    }
  });

  it("refuses a value that reads the metadata's credentials, or all of it, but not metadata by another name", async () => {
    const listener = await listenerType();
    for (const headers of [listener.span?.headers, listener.types?.Route?.span?.headers]) {
      expect(
        ['metadata.authorization', 'metadata.X-Api-Key', 'metadata', 'metadata.x-request-id'].map((read) =>
          readsCredentialHeader(read, headers ?? []),
        ),
      ).toEqual([true, true, true, false]);
    }
  });
});
