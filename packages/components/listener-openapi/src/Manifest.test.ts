import { readFile } from 'node:fs/promises';
import { describe, expect, it } from '@jest/globals';
import { parse } from 'yaml';

type Type = {
  span?: unknown;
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

type Argument = string | Record<string, string | null>;
type HandlerType = { schema: { properties: Record<string, unknown> }; construct: { args: Argument[] } };

// The HTTP listener's handler without its validators, which are the one
// thing an OpenAPI listener's handler doesn't take: its document checks
// every request of an operation.
function withoutValidators(handler: unknown): unknown {
  const copy = structuredClone(handler) as HandlerType;
  delete copy.schema.properties.Validators;
  copy.construct.args = copy.construct.args.flatMap((arg): Argument[] => {
    if (typeof arg === 'string') {
      return arg === 'Validators' ? [] : [arg];
    }
    return [Object.fromEntries(Object.entries(arg).filter(([, name]) => name !== 'Validators'))];
  });
  return copy;
}

// The OpenAPI listener's manifest copies the HTTP listener's types, which
// it runs (its header comment says why), so a change to one must reach the
// other.
describe("the OpenAPI listener's manifest", () => {
  it("has the HTTP listener's handlers, calls, streams, events of streams and responders", async () => {
    const http = await listenerType('../../listener-http/manifest.yaml', 'HttpListener');
    const openapi = await listenerType('../manifest.yaml', 'OpenApiListener');
    expect(openapi.types.Handler).toEqual(withoutValidators(http.types.Handler));
    for (const name of ['Stream', 'Event', 'Responder']) {
      expect([name, openapi.types[name]]).toEqual([name, http.types[name]]);
    }
    for (const name of ['Session', 'Handlers']) {
      expect([name, openapi.schema.properties[name]]).toEqual([name, http.schema.properties[name]]);
    }
    // Its Telemetry, which Tessere gives it (CORE-056), reads what the HTTP
    // listener's does.
    expect(openapi.span).toEqual(http.span);
  });

  it("has none of the HTTP listener's validators, in its handlers or of its own", async () => {
    const http = await listenerType('../../listener-http/manifest.yaml', 'HttpListener');
    const openapi = await listenerType('../manifest.yaml', 'OpenApiListener');
    expect(Object.keys((http.types.Handler as HandlerType).schema.properties)).toContain('Validators');
    expect(Object.keys((openapi.types.Handler as HandlerType).schema.properties)).not.toContain('Validators');
    expect(openapi.types.Validator).toBeUndefined();
    expect(openapi.schema.properties.Validators).toBeUndefined();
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
      // But for the validator an event names, which its handlers don't have.
      const fields = Object.keys(event.data.properties).filter((field) => field !== 'validator');
      expect([name, Object.keys(own?.data.properties ?? {})]).toEqual([name, expect.arrayContaining(fields)]);
    }
  });
});
