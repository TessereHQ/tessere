import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ServiceModelNode } from '@tessere/core';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The OpenAPI listener end to end, on the distribution of the end-to-end
// tests (NFR-019), from a script and a document of the test's own, written
// to a directory of its own, so that what the examples hold can't change
// what is tested.

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const DOCUMENT = `openapi: 3.1.0
info:
  title: Hello
  version: 1.0.0
paths:
  /hello:
    post:
      operationId: sayHello
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              additionalProperties: false
              properties:
                name: { type: string, minLength: 1 }
      responses:
        '200':
          description: The greeting
          content:
            application/json:
              schema:
                type: object
                required: [message]
                properties:
                  message: { type: string }
        '400':
          description: The request is not valid
`;

const SCRIPT = `Project
  title = "Hello, OpenAPI"

  Config
    port = %env(PORT, "8080")%

  OpenApiListener(api)
    Config
      port = {{ config.port }}
      spec = %yaml("openapi.yaml")%

    Routes
      Route(sayHello)
        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body.name }}

            Responders
              Responder
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string

    Result
      message: string

    Steps
      DataStep(message)
        resolver = {{ ({ message: \`Hello, \${params.name}!\` }) }}
`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

const dirs: string[] = [];
const running: Runtime[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((runtime) => runtime.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// The script, with `edit` applied, and the document, in a directory of
// their own.
async function written(edit: (source: string) => string = (source) => source): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-openapi-'));
  dirs.push(dir);
  await writeFile(join(dir, 'openapi.yaml'), DOCUMENT);
  await writeFile(join(dir, 'index.tess'), edit(SCRIPT));
  return join(dir, 'index.tess');
}

function replacing(from: string, to: string): (source: string) => string {
  return (source) => {
    if (!source.includes(from)) {
      throw new Error(`Not in the script: ${from}`);
    }
    return source.replace(from, to);
  };
}

function collection(node: ServiceModelNode | undefined, name: string): ServiceModelNode[] {
  return node?.children[name] as ServiceModelNode[];
}

describe('an OpenApiListener', () => {
  it("validates, with the types nested in it its own, and its document as a file's data", async () => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics, model } = await runtime.validate(await written());
    await runtime.close();
    expect(diagnostics).toEqual([]);
    const [listener] = collection(model ?? undefined, 'Listeners');
    expect(listener).toMatchObject({ type: 'OpenApiListener', id: 'api' });
    const [route] = collection(listener, 'Routes');
    expect([route?.type, route?.id]).toEqual(['OpenApiListener/Route', 'sayHello']);
    expect(collection(route, 'Handlers').map(({ type }) => type)).toEqual(['OpenApiListener/Handler']);
    expect((listener?.attributes.Config as Record<string, unknown>).spec).toMatchObject({
      $__value__: 'placeholder',
      source: 'yaml',
      name: 'openapi.yaml',
    });
  });

  it.each([
    // The document is data, never an expression.
    ['spec = %yaml("openapi.yaml")%', 'spec = {{ config.spec }}', 'DSL_NOT_ALLOWED'],
    // Only the listener-level responders read errors.
    ['message = {{ workflow.message }}', 'message = {{ errors }}', 'DSL_UNKNOWN_NAME'],
    // A route's operation is an operationId; its method and path are the document's.
    ['Route(sayHello)\n', 'Route(sayHello)\n        operation = 42\n', 'DSL_INVALID_VALUE'],
    ['Route(sayHello)\n', 'Route(sayHello)\n        method = "POST"\n', 'DSL_UNKNOWN_ATTRIBUTE'],
  ])('refuses %j changed to %j', async (from, to, code) => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics } = await runtime.validate(await written(replacing(from, to)));
    await runtime.close();
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain(code);
  });

  it('answers the operation of its document, and refuses a request the document does not allow', async () => {
    const [port, { diagnostics, project }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(port) } });
      running.push(runtime);
      return runtime.start(await written());
    });
    expect(diagnostics).toEqual([]);
    expect(project?.getListeners().map((listener) => listener.getType())).toEqual(['OpenApiListener']);

    const post = (body: string) =>
      fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    const ok = await post(JSON.stringify({ name: 'Ada' }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ message: 'Hello, Ada!' });

    const refused = await post(JSON.stringify({ name: '', age: 3 }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      message: 'Bad Request',
      errors: [
        {
          in: 'body',
          path: 'name',
          pointer: '/name',
          problems: [{ code: 'minLength', message: 'name must be at least 1 character long', limit: 1 }],
        },
        {
          in: 'body',
          path: 'age',
          pointer: '/age',
          problems: [{ code: 'unknown', message: 'age is not a property. Available: name' }],
        },
      ],
    });

    const malformed = await post('{"name": "Bob",}');
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ message: 'Malformed request body' });

    const wrong = await fetch(`http://127.0.0.1:${port}/hello`);
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toBe('POST');
  });

  it("doesn't start the service for a route whose operation the document doesn't have", async () => {
    const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(await freePort()) } });
    running.push(runtime);
    await expect(runtime.start(await written(replacing('Route(sayHello)', 'Route(sayHelo)')))).rejects.toThrow(
      /Cannot build OpenApiListener 'api' at .*: The OpenAPI listener 'api' can't start: The route 'sayHelo' implements the operation 'sayHelo', which the document doesn't have\. Available: sayHello/,
    );
  });
});
