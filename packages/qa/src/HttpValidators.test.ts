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

// The validators of the HTTP listener end to end, on the distribution of the
// end-to-end tests (NFR-019), from a script of the test's own, written to a
// directory of its own, so that what the examples hold can't change what is
// tested.

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const SCRIPT = `Project
  title = "Bookings"

  Config
    port = %env(PORT, "8080")%

  HttpListener(api)
    Config
      port = {{ config.port }}
      host = "127.0.0.1"

    Validators
      Validator(valid-request-id)
        Headers
          x-request-id: uuid

        Responder
          statusCode = 400
          body
            error = "Invalid request ID"

    Routes
      Route(book)
        method = "POST"
        path = "/bookings"

        Handlers
          Handler
            Validators
              Validator(@valid-request-id)

              Validator(dates)
                Body
                  from: date
                  until: date

                Responder(not-valid)
                  statusCode = 422
                  body
                    message = "The booking is not valid"
                    errors = {{ errors }}

              Validator
                condition = {{ request.body.until > request.body.from }}

                Responder
                  statusCode = 422
                  body
                    error = "until must be after from"

            Workflow(@book)
              params
                from = {{ request.body.from }}
                until = {{ request.body.until }}

            Responders
              Responder
                statusCode = 201
                body = {{ workflow }}

      Route(list)
        method = "GET"
        path = "/bookings/{year}"

        Handlers
          Handler
            Validators
              Validator
                Path
                  year: integer
                Query
                  page: integer = 1
                  tag?: [string]

                Responder
                  body
                    errors = {{ errors }}

            Workflow(@list)
              params
                year = {{ request.params.year }}
                page = {{ request.query.page }}

            Responders
              Responder
                body = {{ workflow }}

  Workflow(book)
    Params
      from: date
      until: date

    Result: any

    Steps
      DataStep(booked)
        resolver = {{ params }}

  Workflow(list)
    Params
      year: integer
      page: integer

    Result: any

    Steps
      DataStep(listed)
        resolver = {{ params }}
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

// The script, with `edit` applied, in a directory of its own.
async function written(edit: (source: string) => string = (source) => source): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-validators-'));
  dirs.push(dir);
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

const REQUEST_ID = '3f2c1a9e-8b7d-4c6a-9e5f-1a2b3c4d5e6f';

describe("an HttpListener's validators", () => {
  it('validate, with the types nested in the listener and in a validator', async () => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics, model } = await runtime.validate(await written());
    await runtime.close();
    expect(diagnostics).toEqual([]);
    const [listener] = collection(model ?? undefined, 'Listeners');
    const [shared] = collection(listener, 'Validators');
    expect([shared?.type, shared?.id]).toEqual(['HttpListener/Validator', 'valid-request-id']);
    expect((shared?.children.Responder as ServiceModelNode).type).toBe('HttpListener/Validator/Responder');
  });

  it.each([
    // A validator says what a client gets, and checks something.
    [
      '        Responder\n          statusCode = 400\n          body\n            error = "Invalid request ID"\n',
      '',
      'DSL_MISSING_REQUIRED',
      "Validator is missing 'Responder'",
    ],
    [
      '                condition = {{ request.body.until > request.body.from }}\n',
      '',
      'DSL_MISSING_REQUIRED',
      'Validator needs at least one of: Body, Query, Headers, Path, condition',
    ],
    // The validator decides whether its responder answers, so the condition is the validator's.
    [
      '                Responder(not-valid)\n',
      '                Responder(not-valid)\n                  condition = {{ true }}\n',
      'DSL_UNKNOWN_ATTRIBUTE',
      "Responder has no 'condition'. Available: statusCode, headers, body. Validator(dates) takes 'condition': is it indented one level too deep?",
    ],
    // A part is a schema, in the schema language of scripts.
    ['from: date', 'from: dat', 'DSL_INVALID_VALUE', undefined],
    // Only a validator's responder reads errors.
    ['body = {{ workflow }}', 'body = {{ errors }}', 'DSL_UNKNOWN_NAME', undefined],
    // A listener's own validators need an id, and a handler refers to one that is there.
    ['Validator(valid-request-id)', 'Validator', 'DSL_ID_REQUIRED', undefined],
    ['Validator(@valid-request-id)', 'Validator(@valid-id)', 'DSL_UNRESOLVED_REFERENCE', undefined],
  ])('refuse %j changed to %j', async (from, to, code, message) => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics } = await runtime.validate(await written(replacing(from, to)));
    await runtime.close();
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain(code);
    if (message !== undefined) {
      expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(message);
    }
  });

  it('answer a request that does not pass, and let one that passes reach the workflow', async () => {
    const [port, { diagnostics }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(port) } });
      running.push(runtime);
      return runtime.start(await written());
    });
    expect(diagnostics).toEqual([]);

    const book = async (body: unknown, headers: Record<string, string> = { 'x-request-id': REQUEST_ID }) => {
      const response = await fetch(`http://127.0.0.1:${port}/bookings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      return [response.status, await response.json()];
    };

    // The listener's validator, which it holds once, and the handler refers to.
    expect(await book({ from: '2026-12-01', until: '2026-12-03' }, {})).toEqual([400, { error: 'Invalid request ID' }]);
    expect(await book({ from: '2026-12-01', until: '2026-12-03' }, { 'x-request-id': 'abc' })).toEqual([
      400,
      { error: 'Invalid request ID' },
    ]);

    // The shape of the body, with every problem.
    expect(await book({ from: '2026-12-01', until: 'tomorrow', note: 'window seat' })).toEqual([
      422,
      {
        message: 'The booking is not valid',
        errors: [
          {
            in: 'body',
            path: 'until',
            pointer: '/until',
            problems: [{ code: 'format', message: 'until must be a date' }],
          },
          {
            in: 'body',
            path: 'note',
            pointer: '/note',
            problems: [{ code: 'unknown', message: 'note is not a property. Available: from, until' }],
          },
        ],
      },
    ]);

    // What a shape can't say, checked once the shape is right.
    expect(await book({ from: '2026-12-05', until: '2026-12-03' })).toEqual([
      422,
      { error: 'until must be after from' },
    ]);

    expect(await book({ from: '2026-12-01', until: '2026-12-03' })).toEqual([
      201,
      { from: '2026-12-01', until: '2026-12-03' },
    ]);
  });

  it('give the handlers the path and query parameters as the types their schemas say', async () => {
    const [port] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(port) } });
      running.push(runtime);
      return runtime.start(await written());
    });

    const list = async (path: string) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      return [response.status, await response.json()];
    };

    // The workflow's parameters are integers, which the texts of a request are not.
    expect(await list('/bookings/2026?page=2')).toEqual([200, { year: 2026, page: 2 }]);
    expect(await list('/bookings/2026')).toEqual([200, { year: 2026, page: 1 }]);

    // Without a status of its own, the validator's responder answers 400.
    expect(await list('/bookings/soon?page=two&sort=name')).toEqual([
      400,
      {
        errors: [
          {
            in: 'path',
            name: 'year',
            path: '',
            pointer: '/year',
            problems: [{ code: 'type', message: 'year must be an integer' }],
          },
          {
            in: 'query',
            name: 'page',
            path: '',
            pointer: '/page',
            problems: [{ code: 'type', message: 'page must be an integer' }],
          },
          {
            in: 'query',
            name: 'sort',
            path: '',
            pointer: '/sort',
            problems: [{ code: 'unknown', message: 'sort is not a parameter. Available: page, tag' }],
          },
        ],
      },
    ]);
  });
});
