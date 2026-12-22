import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { readsCredentialHeader } from '@tessere/core';
import { parse } from 'yaml';

type Span = { scope?: string[]; headers?: string[]; description?: string };
type Tool = { span?: Span; schema: { $ref?: string }; construct: { args: unknown[] } };

type Manifest = {
  $defs: { tool: { properties: Record<string, unknown> } };
  types: {
    McpListener: {
      span?: Span;
      schema: { properties: Record<string, unknown> };
      events: Record<string, unknown>;
      types: Record<string, Tool>;
    };
  };
};

async function manifest(): Promise<Manifest> {
  return parse(await readFile(new URL('../manifest.yaml', import.meta.url), 'utf8')) as Manifest;
}

// The spans of the listener and of its tools, whose `Telemetry` Tessere
// gives them (CORE-056).
function spans({ types }: Manifest): (Span | undefined)[] {
  return [types.McpListener.span, types.McpListener.types.Workflow?.span, types.McpListener.types.Agent?.span];
}

// `tessere validate` refuses a Telemetry value that reads a header that
// holds credentials, or all of them, at the paths its type's `span` gives as
// `headers`, which Tessere copies into its `x-tessere.headers` (CORE-056,
// DSL-140): so each type names where its scope holds the request's headers,
// which the listener masks at run time with the same paths.
describe("the MCP listener's Telemetry (OBS-012, OBS-013)", () => {
  it("is the listener's, and each tool's, each naming where the headers are, and no traced of their own", async () => {
    const read = await manifest();
    const { McpListener } = read.types;
    expect(McpListener.span).toMatchObject({ scope: ['request', 'session'], headers: ['request.headers'] });
    expect(McpListener.schema.properties).not.toHaveProperty('traced');
    expect(read.$defs.tool.properties).not.toHaveProperty('traced');
    for (const name of ['Workflow', 'Agent']) {
      const tool = McpListener.types[name];
      expect([name, tool?.span?.headers]).toEqual([name, ['request.headers']]);
      expect(tool?.schema.$ref).toBe('#/$defs/tool');
      expect(tool?.construct.args).toContain('Telemetry');
    }
    expect(McpListener.events['telemetry.failed']).toMatchObject({ level: 'warn' });
  });

  it('make tessere validate refuse a value that reads a header that holds credentials, in any case, or all of them', async () => {
    for (const span of spans(await manifest())) {
      const headers = span?.headers ?? [];
      expect(readsCredentialHeader('request.headers.authorization', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.X-API-KEY', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers', headers)).toBe(true);
      expect(readsCredentialHeader('request', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.x-request-id', headers)).toBe(false);
      expect(readsCredentialHeader('session.requestId', headers)).toBe(false);
    }
  });
});
