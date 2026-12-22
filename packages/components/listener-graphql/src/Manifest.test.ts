import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { readsCredentialHeader } from '@tessere/core';
import { parse } from 'yaml';

type Span = { scope?: unknown; headers?: unknown; schemas?: unknown; description?: unknown };
type Resolver = { span?: Span; schema: { $ref?: string }; construct: { args: unknown[] } };
type Manifest = {
  $defs: { resolver: { properties: Record<string, unknown> } };
  types: {
    GraphqlListener: {
      span?: Span;
      schema: { properties: Record<string, unknown> };
      events: Record<string, { level: string }>;
      types: Record<string, Resolver & { types?: Record<string, Resolver> }>;
    };
  };
};

async function manifest(): Promise<Manifest> {
  return parse(await readFile(new URL('../manifest.yaml', import.meta.url), 'utf8')) as Manifest;
}

// The types whose blocks take a Telemetry of the resolver's: Query, Mutation
// and Field.
function resolvers(read: Manifest): (Resolver | undefined)[] {
  const { Query, Mutation, Type } = read.types.GraphqlListener.types;
  return [Query, Mutation, Type?.types?.Field];
}

// `tessere validate` refuses a Telemetry value that reads a header that holds
// credentials, or all of them, at the paths its type's `span` gives as
// `headers`, which Tessere copies into its `x-tessere.headers` (CORE-056), as
// Core's readsCredentialHeader tells (DSL-140, OBS-012). The DSL's own tests
// check the refusal; these check that the listener's types say where its
// request's headers are.
describe("the GraphQL listener's manifest (OBS-013)", () => {
  it('gives the listener a Telemetry that reads the request and the session, and no traced of its own', async () => {
    const listener = (await manifest()).types.GraphqlListener;
    expect(listener.span).toMatchObject({ scope: ['request', 'session'], headers: ['request.headers'] });
    expect(listener.schema.properties).not.toHaveProperty('traced');
  });

  it("gives Query, Mutation and Field a Telemetry each, whose headers are the request's, and leaves their definition as it is", async () => {
    const read = await manifest();
    expect(read.$defs.resolver.properties).not.toHaveProperty('traced');
    for (const type of resolvers(read)) {
      expect(type?.schema.$ref).toBe('#/$defs/resolver');
      // What it reads of the result has the shape of what the resolver
      // calls, whose sensitive values validate warns of (DSL-140).
      expect(type?.span).toMatchObject({
        headers: ['request.headers'],
        schemas: { workflow: { child: 'Workflow', of: 'Result' }, agent: { child: 'Agent', of: 'Result' } },
      });
      expect(JSON.stringify(type?.construct)).toContain('"traced":"Telemetry"');
    }
  });

  it('refuses what reads a header that holds credentials, or all of them, where its types say the headers are', async () => {
    const read = await manifest();
    for (const span of [read.types.GraphqlListener.span, ...resolvers(read).map((type) => type?.span)]) {
      const headers = span?.headers as string[];
      expect(readsCredentialHeader('request.headers.authorization', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.Cookie', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.x-request-id', headers)).toBe(false);
      expect(readsCredentialHeader('args.id', headers)).toBe(false);
    }
  });

  it('declares telemetry.failed, a warning', async () => {
    expect((await manifest()).types.GraphqlListener.events['telemetry.failed']?.level).toBe('warn');
  });
});
