import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { parse } from 'yaml';

type Type = {
  schema: { properties: { Config: { properties: Record<string, Record<string, unknown>> } } };
  response: { properties: Record<string, unknown> };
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

// The GraphQL connector's manifest copies the HTTP connector's settings and
// events, since it calls through one (its header comment says why), so a
// change to one must reach the other.
describe("the GraphQL connector's manifest", () => {
  it("has the HTTP connector's settings, but retries only queries", async () => {
    const http = await connectorType('../../connector-http/manifest.yaml', 'HttpConnector');
    const graphql = await connectorType('../manifest.yaml', 'GraphqlConnector');
    const own = graphql.schema.properties.Config.properties;
    const theirs = http.schema.properties.Config.properties;
    for (const name of ['timeout', 'headers', 'retryDelay']) {
      expect([name, own[name]]).toEqual([name, theirs[name]]);
    }
    const { description: _own, ...retryCount } = own.retryCount ?? {};
    const { description: _theirs, ...httpRetryCount } = theirs.retryCount ?? {};
    expect(retryCount).toEqual(httpRetryCount);
  });

  it("has the HTTP connector's headers in its response", async () => {
    const http = await connectorType('../../connector-http/manifest.yaml', 'HttpConnector');
    const graphql = await connectorType('../manifest.yaml', 'GraphqlConnector');
    expect(graphql.response.properties.headers).toEqual(http.response.properties.headers);
  });

  it("has every event of the HTTP connector, with what its data holds, and the call's query and operation", async () => {
    const http = await connectorType('../../connector-http/manifest.yaml', 'HttpConnector');
    const graphql = await connectorType('../manifest.yaml', 'GraphqlConnector');
    for (const [name, event] of Object.entries(http.events)) {
      const own = graphql.events[name];
      expect([name, own?.level, own?.message]).toEqual([name, event.level, event.message]);
      expect([name, Object.keys(own?.data.properties ?? {})]).toEqual([
        name,
        ['query', 'operation', 'operationName', ...Object.keys(event.data.properties)],
      ]);
    }
  });
});
