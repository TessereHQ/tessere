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

// The OpenAPI connector end to end, on the distribution of the end-to-end
// tests (NFR-019), from a script and documents of the test's own, written to
// a directory of its own. One service is both sides: an OpenApiListener
// serves a warehouse's API from its document, and an OpenApiConnector calls
// it from the copy of that document a client keeps, over a real socket, so
// that what the connector writes is read by a server that follows the same
// document.

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const DOCUMENT = `openapi: 3.1.0
info:
  title: Warehouse
  version: 1.0.0
paths:
  /stock/{item}:
    get:
      operationId: getStock
      parameters:
        - { name: item, in: path, required: true, schema: { type: string } }
        - { name: tags, in: query, schema: { type: array, items: { type: string } } }
      responses:
        '200':
          description: The stock of the item
          content:
            application/json:
              schema: { type: object }
  /stock/{item}/reservations:
    post:
      operationId: reserve
      parameters:
        - { name: item, in: path, required: true, schema: { type: string } }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [quantity]
              additionalProperties: false
              properties:
                quantity: { type: integer, minimum: 1 }
      responses:
        '201':
          description: The reservation
          content:
            application/json:
              schema: { type: object }
        '400':
          description: The request is not valid
`;

const SCRIPT = `Project
  title = "Shop"

  Config
    port = %env(PORT, "8080")%
    api_port = %env(API_PORT, "8081")%

  OpenApiConnector(warehouse)
    Config
      spec = %yaml("client.yaml")%
      baseUrl = "http://127.0.0.1:{{ config.api_port }}"
      headers
        X-Client = "shop"

  OpenApiListener(warehouse-api)
    Config
      port = {{ config.api_port }}
      spec = %yaml("warehouse.yaml")%

    Routes
      Route(getStock)
        Handlers
          Handler
            Workflow(@stock)
              params
                item = {{ request.params.item }}
                tags = {{ request.query.tags }}
                client = {{ request.headers['x-client'] }}

            Responders
              Responder
                body = {{ workflow }}

      Route(reserve)
        Handlers
          Handler
            Workflow(@reserved)
              params
                item = {{ request.params.item }}
                quantity = {{ request.body.quantity }}

            Responders
              Responder
                statusCode = 201
                body = {{ workflow }}

  HttpListener(shop)
    Config
      port = {{ config.port }}

    Routes
      Route(check)
        method = "GET"
        path = "/check/{item}"
        Handlers
          Handler
            Workflow(@check)
              params
                item = {{ request.params.item }}

            Responders
              Responder
                body = {{ ({ status: workflow.status, data: workflow.data }) }}

      Route(order)
        method = "POST"
        path = "/order/{item}"
        Handlers
          Handler
            Workflow(@order)
              params
                item = {{ request.params.item }}
                quantity = {{ request.body.quantity }}

            Responders
              Responder
                body = {{ ({ status: workflow.status, data: workflow.data }) }}

  Workflow(stock)
    Params
      item: string
      tags: any
      client: any

    Result: any

    Steps
      DataStep(stock)
        resolver = {{ ({ item: params.item, tags: params.tags, client: params.client, quantity: 12 }) }}

  Workflow(reserved)
    Params
      item: string
      quantity: integer

    Result: any

    Steps
      DataStep(reservation)
        resolver = {{ ({ item: params.item, reserved: params.quantity }) }}

  Workflow(check)
    Params
      item: string

    Result: any

    Steps
      ConnectorStep(stock)
        connector = @warehouse
        options
          operationId = "getStock"
          params
            item = {{ params.item }}
          query
            tags = ["a b", "c"]

  Workflow(order)
    Params
      item: string
      quantity: integer

    Result: any

    Steps
      ConnectorStep(reservation)
        connector = @warehouse
        options
          method = "POST"
          path = "/stock/{item}/reservations"
          params
            item = {{ params.item }}
          body
            quantity = {{ params.quantity }}
`;

const TESTS = `TestSuite
  description = "The shop, without a warehouse"

  env
    PORT = "1"
    API_PORT = "2"

  Mocks
    Connector(@warehouse)
      Call(stock)
        request
          operationId = "getStock"
          params
            item = "tea"
        response
          status = 200
          data
            quantity = 3

  Test(checks-the-stock)
    Workflow(@check)
      params
        item = "tea"

    Expect
      result
        status = 200
        data
          quantity = 3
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

type Edits = {
  /** Changes the script. */
  script?: (source: string) => string;
  /** Changes the client's copy of the document. */
  client?: (source: string) => string;
};

// The script, the document the API serves, the client's copy of it, and the
// script's tests, in a directory of their own.
async function written({ script = (source) => source, client = (source) => source }: Edits = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-openapi-connector-'));
  dirs.push(dir);
  await writeFile(join(dir, 'warehouse.yaml'), DOCUMENT);
  await writeFile(join(dir, 'client.yaml'), client(DOCUMENT));
  await writeFile(join(dir, 'index.tess'), script(SCRIPT));
  await writeFile(join(dir, 'index.test.tess'), TESTS);
  return dir;
}

function replacing(from: string, to: string): (source: string) => string {
  return (source) => {
    if (!source.includes(from)) {
      throw new Error(`Not in the source: ${from}`);
    }
    return source.replace(from, to);
  };
}

// The service, started on two free ports: the shop's, and the warehouse's.
async function started(edits: Edits = {}): Promise<string> {
  const dir = await written(edits);
  const [port, { diagnostics }] = await onFreePort(async (port) => {
    const runtime = await Runtime.create(distribution, {
      env: { ...env, PORT: String(port), API_PORT: String(await freePort()) },
    });
    running.push(runtime);
    return runtime.start(join(dir, 'index.tess'));
  });
  expect(diagnostics).toEqual([]);
  return `http://127.0.0.1:${port}`;
}

describe('an OpenApiConnector', () => {
  it("validates, with its document as a file's data, and its steps' requests checked", async () => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics, model } = await runtime.validate(join(await written(), 'index.tess'));
    await runtime.close();
    expect(diagnostics).toEqual([]);
    const connectors = model?.children.Connectors as ServiceModelNode[];
    expect(connectors.map(({ type, id }) => [type, id])).toEqual([['OpenApiConnector', 'warehouse']]);
    expect((connectors[0]?.attributes.Config as Record<string, unknown>).spec).toMatchObject({
      $__value__: 'placeholder',
      source: 'yaml',
      name: 'client.yaml',
    });
  });

  it.each([
    // The document is data, never an expression.
    ['spec = %yaml("client.yaml")%', 'spec = {{ config.spec }}', 'DSL_NOT_ALLOWED'],
    // What names the operation is fixed in the script.
    ['operationId = "getStock"', 'operationId = {{ params.item }}', 'DSL_NOT_ALLOWED'],
    ['path = "/stock/{item}/reservations"', 'path = {{ params.item }}', 'DSL_NOT_ALLOWED'],
    // An operation is named one way: by its operationId, or by its path.
    ['operationId = "getStock"', 'operationId = "getStock"\n          path = "/stock/{item}"', 'DSL_EXCLUSIVE'],
    ['          operationId = "getStock"\n', '', 'DSL_MISSING_REQUIRED'],
    // A request holds only what the connector takes.
    ['query\n            tags', 'qeury\n            tags', 'DSL_INVALID_VALUE'],
    ['method = "POST"\n          path', 'method = "FETCH"\n          path', 'DSL_INVALID_VALUE'],
  ])('refuses %j changed to %j', async (from, to, code) => {
    const runtime = await Runtime.create(distribution, { env });
    const dir = await written({ script: replacing(from, to) });
    const { diagnostics } = await runtime.validate(join(dir, 'index.tess'));
    await runtime.close();
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain(code);
  });

  it('calls an operation by its operationId, written as the document says, which a listener of that document reads', async () => {
    const shop = await started();

    const response = await fetch(`${shop}/check/green%20tea`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 200,
      data: { item: 'green tea', tags: ['a b', 'c'], client: 'shop', quantity: 12 },
    });
  });

  it('calls an operation by its method and path, with a body', async () => {
    const shop = await started();

    const response = await fetch(`${shop}/order/tea`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quantity: 2 }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 201, data: { item: 'tea', reserved: 2 } });
  });

  it("doesn't send a request that doesn't match the document: its step fails", async () => {
    const shop = await started();

    const response = await fetch(`${shop}/order/tea`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quantity: 0 }),
    });

    // The warehouse would answer such a request with a 400, which is an
    // answer: the workflow would end, and the shop would answer 200 with it.
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
  });

  it("gives the warehouse's answer for a request that the client's copy allows and the warehouse doesn't", async () => {
    // The client's copy of the document is out of date: it allows 0.
    const shop = await started({ client: replacing('minimum: 1', 'minimum: 0') });

    const response = await fetch(`${shop}/order/tea`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quantity: 0 }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 400 });
  });

  it("doesn't start the service for a document it can't use", async () => {
    const runtime = await Runtime.create(distribution, {
      env: { ...env, PORT: String(await freePort()), API_PORT: String(await freePort()) },
    });
    running.push(runtime);
    const dir = await written({ client: replacing('operationId: reserve', 'operationId: getStock') });
    await expect(runtime.start(join(dir, 'index.tess'))).rejects.toThrow(
      /Cannot build OpenApiConnector 'warehouse' at .*: The OpenAPI connector 'warehouse' can't read its document: The document gives the operationId 'getStock' to more than one operation: GET \/stock\/\{item\}, POST \/stock\/\{item\}\/reservations/,
    );
  });

  it('is replaced by a mock in the tests of a script, whose calls name the operation as its steps do', async () => {
    const runtime = await Runtime.create(distribution, { env });
    const result = await runtime.test(join(await written(), 'index.test.tess'));
    await runtime.close();
    expect(result.diagnostics).toEqual([]);
    expect(result.files.map(({ problems }) => problems)).toEqual([[]]);
    expect(result.files.flatMap(({ tests }) => tests.map(({ id, failures }) => [id, failures]))).toEqual([
      ['checks-the-stock', []],
    ]);
  });
});
