import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { readsCredentialHeader } from '@tessere/core';
import { parse } from 'yaml';

type Traced = { type: unknown; 'x-tessere'?: { traced?: boolean; headers?: string[] } };
type Type = { schema: { properties: { traced?: Traced } }; types?: Record<string, Type> };

async function listenerType(): Promise<Type> {
  const manifest = parse(await readFile(new URL('../manifest.yaml', import.meta.url), 'utf8')) as {
    types: Record<string, Type>;
  };
  const type = manifest.types.SoapListener;
  if (type === undefined) {
    throw new Error('The manifest has no type SoapListener');
  }
  return type;
}

// `tessere validate` refuses a traced value that reads an HTTP header that
// holds credentials, or all of them, where the map's `headers` say they are
// (OBS-012, DSL-140): the listener's map and a route's name the call's HTTP
// headers, `httpHeaders`, and not its SOAP header blocks, `headers`.
describe("the SOAP listener's traced maps", () => {
  it("are a list or a map on the listener, and a map on a route, each naming where a call's HTTP headers are", async () => {
    const listener = await listenerType();
    const route = listener.types?.Route;
    expect(listener.schema.properties.traced).toMatchObject({
      type: ['array', 'object'],
      'x-tessere': { traced: true, headers: ['httpHeaders'] },
    });
    expect(route?.schema.properties.traced).toMatchObject({
      type: 'object',
      'x-tessere': { traced: true, headers: ['httpHeaders'] },
    });
  });

  it('refuse a value that reads a header that holds credentials, in any case, or all of them, but not one by another name', async () => {
    const listener = await listenerType();
    for (const traced of [listener.schema.properties.traced, listener.types?.Route?.schema.properties.traced]) {
      const headers = traced?.['x-tessere']?.headers ?? [];
      expect(readsCredentialHeader('httpHeaders.Authorization', headers)).toBe(true);
      expect(readsCredentialHeader('httpHeaders.cookie', headers)).toBe(true);
      expect(readsCredentialHeader('httpHeaders', headers)).toBe(true);
      expect(readsCredentialHeader('httpHeaders.x-request-id', headers)).toBe(false);
      expect(readsCredentialHeader('headers.Authorization', headers)).toBe(false);
    }
  });
});
