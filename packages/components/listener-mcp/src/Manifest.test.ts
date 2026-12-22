import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { readsCredentialHeader } from '@tessere/core';
import { parse } from 'yaml';

type TracedSchema = {
  type: string | string[];
  'x-tessere'?: { traced?: boolean; scope?: string[]; headers?: string[] };
};

type Manifest = {
  $defs: { tool: { properties: { traced: TracedSchema } } };
  types: { McpListener: { schema: { properties: { traced: TracedSchema } }; events: Record<string, unknown> } };
};

async function manifest(): Promise<Manifest> {
  return parse(await readFile(new URL('../manifest.yaml', import.meta.url), 'utf8')) as Manifest;
}

// `tessere validate` refuses a traced value that reads a header that holds
// credentials, or all of them, at the paths a map's `x-tessere.headers`
// names (DSL-140): so each map names where its scope holds the request's
// headers, which the listener masks at run time with the same paths.
describe("the MCP listener's traced maps (OBS-012, OBS-013)", () => {
  it("are the listener's, a list or a map, and a tool's, a map, each naming where the headers are", async () => {
    const { types, $defs } = await manifest();
    const listener = types.McpListener.schema.properties.traced;
    const tool = $defs.tool.properties.traced;
    expect(listener.type).toEqual(['array', 'object']);
    expect(listener['x-tessere']).toEqual({
      traced: true,
      scope: ['request', 'session'],
      headers: ['request.headers'],
    });
    expect(tool.type).toBe('object');
    expect(tool['x-tessere']).toEqual({ traced: true, headers: ['request.headers'] });
    expect(types.McpListener.events['traced.failed']).toMatchObject({ level: 'warn' });
  });

  it('make tessere validate refuse a value that reads a header that holds credentials, in any case, or all of them', async () => {
    const { types, $defs } = await manifest();
    for (const traced of [types.McpListener.schema.properties.traced, $defs.tool.properties.traced]) {
      const headers = traced['x-tessere']?.headers ?? [];
      expect(readsCredentialHeader('request.headers.authorization', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.X-API-KEY', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers', headers)).toBe(true);
      expect(readsCredentialHeader('request', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.x-request-id', headers)).toBe(false);
      expect(readsCredentialHeader('session.requestId', headers)).toBe(false);
    }
  });
});
