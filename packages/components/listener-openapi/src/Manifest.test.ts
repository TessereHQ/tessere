import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { parse } from 'yaml';

type Type = {
  schema: { properties: Record<string, { properties?: Record<string, unknown> }> };
  events: Record<string, { level: string; message: string; data: { properties: Record<string, unknown> } }>;
  types: Record<string, unknown>;
};

async function listenerType(file: string, name: string): Promise<Type> {
  const manifest = parse(await readFile(new URL(file, import.meta.url), 'utf8')) as { types: Record<string, Type> };
  const type = manifest.types[name];
  if (type === undefined) {
    throw new Error(`The manifest ${file} has no type ${name}`);
  }
  return type;
}

// The OpenAPI listener's manifest copies the HTTP listener's types, which
// it runs (its header comment says why), so a change to one must reach the
// other.
describe("the OpenAPI listener's manifest", () => {
  it("has the HTTP listener's handlers, calls, streams, events of streams and responders", async () => {
    const http = await listenerType('../../listener-http/manifest.yaml', 'HttpListener');
    const openapi = await listenerType('../manifest.yaml', 'OpenApiListener');
    for (const name of ['Handler', 'Stream', 'Event', 'Responder']) {
      expect([name, openapi.types[name]]).toEqual([name, http.types[name]]);
    }
    for (const name of ['Session', 'Handlers']) {
      expect([name, openapi.schema.properties[name]]).toEqual([name, http.schema.properties[name]]);
    }
  });

  it("has the HTTP listener's config, and its own", async () => {
    const http = await listenerType('../../listener-http/manifest.yaml', 'HttpListener');
    const openapi = await listenerType('../manifest.yaml', 'OpenApiListener');
    expect(openapi.schema.properties.Config?.properties).toMatchObject(http.schema.properties.Config?.properties ?? {});
  });

  it('has every event of the HTTP listener, with what its data holds, and more', async () => {
    const http = await listenerType('../../listener-http/manifest.yaml', 'HttpListener');
    const openapi = await listenerType('../manifest.yaml', 'OpenApiListener');
    for (const [name, event] of Object.entries(http.events)) {
      const own = openapi.events[name];
      expect([name, own?.level, own?.message]).toEqual([name, event.level, event.message]);
      expect([name, Object.keys(own?.data.properties ?? {})]).toEqual([
        name,
        expect.arrayContaining(Object.keys(event.data.properties)),
      ]);
    }
  });
});
