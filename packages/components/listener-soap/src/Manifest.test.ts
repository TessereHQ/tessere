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
  const type = manifest.types.SoapListener;
  if (type === undefined) {
    throw new Error('The manifest has no type SoapListener');
  }
  return type;
}

// The listener and its routes are marked `span`, so that Tessere gives each
// `Telemetry` (CORE-056). `tessere validate` refuses a Telemetry value that
// reads an HTTP header that holds credentials, or all of them, where the
// mark's `headers` say they are (OBS-012, DSL-140): both marks name the call's
// HTTP headers, `httpHeaders`, and not its SOAP header blocks, `headers`.
describe("the SOAP listener's Telemetry", () => {
  it("is given to the listener and to a route by their span marks, each naming where a call's HTTP headers are", async () => {
    const listener = await listenerType();
    const route = listener.types?.Route;
    expect(listener.span).toMatchObject({ headers: ['httpHeaders'] });
    expect(listener.span?.scope).toContain('session');
    expect(route?.span).toMatchObject({ headers: ['httpHeaders'] });
    for (const type of [listener, route]) {
      expect(type?.schema.properties).not.toHaveProperty(['traced']);
    }
  });

  it('refuses a value that reads a header that holds credentials, in any case, or all of them, but not one by another name', async () => {
    const listener = await listenerType();
    for (const span of [listener.span, listener.types?.Route?.span]) {
      const headers = span?.headers ?? [];
      expect(readsCredentialHeader('httpHeaders.Authorization', headers)).toBe(true);
      expect(readsCredentialHeader('httpHeaders.cookie', headers)).toBe(true);
      expect(readsCredentialHeader('httpHeaders', headers)).toBe(true);
      expect(readsCredentialHeader('httpHeaders.x-request-id', headers)).toBe(false);
      expect(readsCredentialHeader('headers.Authorization', headers)).toBe(false);
    }
  });
});
