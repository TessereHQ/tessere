import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { standInUtil } from '@tessere/core';
import type { IExpressionEngine } from '@tessere/core';
import type { ExportedEngine } from '@tessere/dsl';
import { Dsl, dslOptionsOf, readExport } from '@tessere/dsl';
import { ExpressionEngine as CoffeeScriptEngine } from '@tessere/expression-coffeescript';
import { ExpressionEngine as JavaScriptEngine } from '@tessere/expression-javascript';
import { ExpressionEngine as MustacheEngine } from '@tessere/expression-mustache';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The export of a distribution holds everything the DSL needs (DIST-005): a
// DSL built from the export, read back from its JSON, with the standard
// engines, as the VS Code extension builds it, gives the same diagnostics as
// `tessere validate`, on the distribution of the end-to-end tests (NFR-019),
// for scripts of the test's own (NFR-018).

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const SCRIPTS: Record<string, string> = {
  'valid.tess': `Service
  name = "A service that uses each engine"

  Config
    port = %env(PORT, "8080")%
    greeting = "Hello"
    pool = {{ process.cpus * 2 }}

  HttpConnector(api)
    Config
      baseUrl = "https://api.example.com"

  HttpListener(web)
    Config
      port = {{ Number(config.port) }}

    Routes
      Route(hello)
        method = "POST"
        path = "/hello"

        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}

            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}
                  note = (mus){{ Greetings }}

  Workflow(greet)
    Params
      name: string

    Result
      message: string

    Steps
      DataStep(message)
        resolver = (pour){{
            message: "#{config.greeting}, #{util.lodash.capitalize params.name}!"
          }}
`,
  'mistakes.tess': `Service
  name = "A service with mistakes"

  Config
    pool = {{ process.nothing * 2 }}

  HttpListener(web)
    Config
      port = 8080
      colour = "blue"

    Routes
      Route(hello)
        method = "FETCH"
        path = "/hello"

        Handlers
          Handler
            Workflow(@missing)

            Responders
              Responder(ok)
                statusCode = 200
                body
                  message = {{ unknown.name }}
                  id = {{ util.uid() }}

  Workflow(stamp)
    Result
      id: string

    Steps
      DataStep(id)
        resolver = {{ ({ id: util.uuid() }) }}
`,
  'expression.tess': `Service
  name = "A service with an expression that doesn't parse"

  Config
    pool = {{ 2 * }}
`,
};

// The standard engines, with stand-ins for the helpers the export describes,
// as the extension builds them.
const ENGINES: Readonly<Record<string, (engine: ExportedEngine) => IExpressionEngine>> = {
  '@tessere/expression-javascript': ({ util }) => new JavaScriptEngine().withUtil(standInUtil(util ?? {})),
  '@tessere/expression-coffeescript': ({ util }) =>
    new CoffeeScriptEngine(new JavaScriptEngine().withUtil(standInUtil(util ?? {}))),
  '@tessere/expression-mustache': ({ util }) => new MustacheEngine().withUtil(standInUtil(util ?? {})),
};

let dir: string;
let runtime: Runtime;
let fromExport: Dsl;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tessere-export-'));
  for (const [name, source] of Object.entries(SCRIPTS)) {
    await writeFile(join(dir, name), source);
  }
  runtime = await Runtime.create(distribution, { env });
  // Through JSON, as the extension reads what tessere export components --json
  // prints.
  const exported = readExport(JSON.parse(JSON.stringify(await Runtime.export(distribution, { env }))));
  const engines = Object.fromEntries(
    Object.entries(exported.expressions.engines).map(([selector, engine]) => {
      const create = ENGINES[engine.package];
      if (create === undefined) {
        throw new Error(`The distribution's engine ${engine.package} is not a standard one`);
      }
      return [selector, create(engine)];
    }),
  );
  fromExport = new Dsl(dslOptionsOf(exported, engines, (path) => readFile(path, 'utf8')));
});

afterAll(async () => {
  await runtime.close();
  await rm(dir, { recursive: true, force: true });
});

describe('a DSL built from the export', () => {
  it.each(Object.keys(SCRIPTS))('gives the diagnostics tessere validate gives, for %s', async (name) => {
    const script = join(dir, name);
    const expected = (await runtime.validate(script)).diagnostics.map(String);
    const actual = (await fromExport.process(script)).diagnostics.map(String);
    expect(actual).toEqual(expected);
    // The scripts are written so that the comparison means something.
    expect(expected.length > 0).toBe(name !== 'valid.tess');
  });
});
