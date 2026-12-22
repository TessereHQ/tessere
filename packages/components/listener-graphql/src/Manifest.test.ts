import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { readsCredentialHeader } from '@tessere/core';
import { parse } from 'yaml';

type Traced = { type?: unknown; 'x-tessere'?: { traced?: unknown; headers?: unknown; scope?: unknown } };
type Manifest = {
  $defs: { resolver: { properties: { traced?: Traced } } };
  types: {
    GraphqlListener: {
      schema: { properties: { traced?: Traced } };
      events: Record<string, { level: string }>;
      types: Record<string, { schema: { $ref?: string }; construct: { args: unknown[] } }>;
    };
  };
};

async function manifest(): Promise<Manifest> {
  return parse(await readFile(new URL('../manifest.yaml', import.meta.url), 'utf8')) as Manifest;
}

// `tessere validate` refuses a traced value that reads a header that holds
// credentials, or all of them, at the paths a traced map's `x-tessere.headers`
// names, as Core's readsCredentialHeader tells (DSL-140, OBS-012). The DSL's
// own tests check the refusal; these check that the listener's maps name
// where its request's headers are.
describe("the GraphQL listener's manifest (OBS-013)", () => {
  it("takes the listener's traced as a list of the session's names or a map, which reads the request's headers by name", async () => {
    const { traced } = (await manifest()).types.GraphqlListener.schema.properties;
    expect(traced?.type).toEqual(['array', 'object']);
    expect(traced?.['x-tessere']).toEqual({
      traced: true,
      scope: ['request', 'session'],
      headers: ['request.headers'],
    });
  });

  it("takes a map on Query, Mutation and Field, whose headers are the request's", async () => {
    const read = await manifest();
    const { traced } = read.$defs.resolver.properties;
    expect(traced?.type).toBe('object');
    // What it reads of the result has the shape of what the resolver calls,
    // whose sensitive values validate warns of (DSL-140).
    expect(traced?.['x-tessere']).toEqual({
      traced: true,
      headers: ['request.headers'],
      schemas: { workflow: { child: 'Workflow', of: 'Result' }, agent: { child: 'Agent', of: 'Result' } },
    });
    const { Query, Mutation, Type } = read.types.GraphqlListener.types;
    const field = (Type as unknown as { types: Record<string, { schema: { $ref?: string }; construct: unknown }> })
      .types.Field;
    for (const type of [Query, Mutation, field]) {
      expect(type?.schema.$ref).toBe('#/$defs/resolver');
      expect(JSON.stringify(type?.construct)).toContain('"traced"');
    }
  });

  it('refuses what reads a header that holds credentials, or all of them, where its maps say the headers are', async () => {
    const read = await manifest();
    for (const traced of [read.types.GraphqlListener.schema.properties.traced, read.$defs.resolver.properties.traced]) {
      const headers = traced?.['x-tessere']?.headers as string[];
      expect(readsCredentialHeader('request.headers.authorization', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.Cookie', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers', headers)).toBe(true);
      expect(readsCredentialHeader('request.headers.x-request-id', headers)).toBe(false);
      expect(readsCredentialHeader('args.id', headers)).toBe(false);
    }
  });

  it('declares traced.failed, a warning', async () => {
    expect((await manifest()).types.GraphqlListener.events['traced.failed']?.level).toBe('warn');
  });
});
