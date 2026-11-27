import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { parse } from 'yaml';

type Type = {
  schema: { properties: { Config: { properties: Record<string, unknown>; required: string[] } } };
  request: { properties: Record<string, unknown> };
  response: unknown;
  events: Record<string, { level: string; message: string; data: { properties: Record<string, unknown> } }>;
};

async function connectorType(file: string, name: string): Promise<Type> {
  const manifest = parse(await readFile(new URL(file, import.meta.url), 'utf8')) as { types: Record<string, Type> };
  const type = manifest.types[name];
  if (type === undefined) {
    throw new Error(`The manifest ${file} has no type ${name}`);
  }
  return type;
}

// The OpenAPI connector's manifest copies the HTTP connector's, which it
// calls through (its header comment says why), so a change to one must
// reach the other.
describe("the OpenAPI connector's manifest", () => {
  it("has the HTTP connector's config, and the document", async () => {
    const http = await connectorType('../../connector-http/manifest.yaml', 'HttpConnector');
    const openapi = await connectorType('../manifest.yaml', 'OpenApiConnector');
    const { spec, ...copied } = openapi.schema.properties.Config.properties;
    expect(copied).toEqual(http.schema.properties.Config.properties);
    expect(spec).toEqual(expect.objectContaining({ type: 'object' }));
    expect(openapi.schema.properties.Config.required).toEqual(['spec', ...http.schema.properties.Config.required]);
  });

  it("has the HTTP connector's response, and what its request sends beside the path", async () => {
    const http = await connectorType('../../connector-http/manifest.yaml', 'HttpConnector');
    const openapi = await connectorType('../manifest.yaml', 'OpenApiConnector');
    expect(openapi.response).toEqual(http.response);
    expect(openapi.request.properties.method).toMatchObject({
      enum: (http.request.properties.method as { enum: string[] }).enum,
    });
    for (const name of ['query', 'headers', 'body']) {
      expect([name, Object.hasOwn(openapi.request.properties, name)]).toEqual([name, true]);
    }
  });

  it('has every event of the HTTP connector, with what its data holds, and the operation', async () => {
    const http = await connectorType('../../connector-http/manifest.yaml', 'HttpConnector');
    const openapi = await connectorType('../manifest.yaml', 'OpenApiConnector');
    for (const [name, event] of Object.entries(http.events)) {
      const own = openapi.events[name];
      expect([name, own?.level, own?.message]).toEqual([name, event.level, event.message]);
      expect([name, Object.keys(own?.data.properties ?? {})]).toEqual([
        name,
        ['operationId', ...Object.keys(event.data.properties)],
      ]);
    }
  });
});
