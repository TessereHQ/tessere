import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { standInUtil } from '@tessere/core';
import type { IExpressionEngine } from '@tessere/core';
import type { ExportedEngine } from '@tessere/dsl';
import { Dsl, dslOptionsOf, LanguageService, readExport } from '@tessere/dsl';
import { ExpressionEngine as CoffeeScriptEngine } from '@tessere/expression-coffeescript';
import { ExpressionEngine as JavaScriptEngine } from '@tessere/expression-javascript';
import { ExpressionEngine as MustacheEngine } from '@tessere/expression-mustache';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// Completion never offers what validation rejects: every entry offered at a
// place of a script, written there, is one the validator knows there, on the
// distribution of the end-to-end tests (NFR-019), for a script of the test's
// own (NFR-018). Both decide what may go where by the same rules.

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

// A valid script, with a `|` on each line where completion is asked for: in
// blocks that have entries left to add.
const SCRIPT = `Project
  title = "Shop"
  |
  Config
    port = %env(PORT, "8080")%
  HttpConnector(api)
    Config
      baseUrl = "https://api.example.com"
      |
    |
  HttpListener(web)
    Config
      port = {{ Number(config.port) }}
      |
    |
    Routes
      Route(hello)
        method = "POST"
        path = "/hello"
        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}
            |
            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}
                |
  Workflow(greet)
    Params
      name: string
    Result
      message: string
    |
    Steps
      DataStep(message)
        resolver = {{ ({ message: config.port }) }}
        |
`;

// What a validator never reports of an entry that completion offered there.
const NEVER = ['DSL_UNKNOWN_ATTRIBUTE', 'DSL_UNKNOWN_TYPE', 'DSL_TYPE_NOT_ACCEPTED', 'DSL_DUPLICATE_NAME'];

// The standard engines, with stand-ins for the helpers the export describes,
// as the extension builds them.
const ENGINES: Readonly<Record<string, (engine: ExportedEngine) => IExpressionEngine>> = {
  '@tessere/expression-javascript': ({ util }) => new JavaScriptEngine().withUtil(standInUtil(util ?? {})),
  '@tessere/expression-coffeescript': ({ util }) =>
    new CoffeeScriptEngine(new JavaScriptEngine().withUtil(standInUtil(util ?? {}))),
  '@tessere/expression-mustache': ({ util }) => new MustacheEngine().withUtil(standInUtil(util ?? {})),
};

// What a snippet writes when its tab stops are left as they are: a choice's
// first, a placeholder's text, and nothing for an empty stop.
function expand(snippet: string): string {
  const unescape = (text: string): string => text.replace(/\\(.)/g, '$1');
  return snippet
    .replace(/\$\{\d+\|((?:\\.|[^|\\])*)\|\}/g, (_, choices: string) => unescape(choices.split(/(?<!\\),/)[0] ?? ''))
    .replace(/\$\{\d+:((?:\\.|[^}\\])*)\}/g, (_, text: string) => unescape(text))
    .replace(/\$\d+/g, '');
}

let dsl: Dsl;
let language: LanguageService;
let runtime: Runtime;
// The script the DSL reads, whatever its path.
let source = '';

beforeAll(async () => {
  runtime = await Runtime.create(distribution, { env });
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
  dsl = new Dsl(dslOptionsOf(exported, engines, () => Promise.resolve(source)));
  language = LanguageService.fromExport(exported);
});

afterAll(async () => {
  await runtime.close();
});

const lines = SCRIPT.split('\n');
const holes = lines.flatMap((line, index) => (line.includes('|') ? [index] : []));

describe('completion and validation', () => {
  it('checks the script without the places to complete', async () => {
    source = SCRIPT.replaceAll('|', '');
    expect((await dsl.process('main.tess')).diagnostics.map(String)).toEqual([]);
  });

  it.each(holes)('offers on line %i only entries that validation knows there', async (hole) => {
    const text = lines.map((line) => line.replace('|', '')).join('\n');
    const indent = (lines[hole] ?? '').indexOf('|');
    const completions = await language.complete(text, { line: hole, column: indent });
    expect(completions.length).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const completion of completions) {
      const written = expand(completion.insert).split('\n');
      const script = [
        ...lines.slice(0, hole).map((line) => line.replace('|', '')),
        ...written.map((line) => ' '.repeat(indent) + line),
        ...lines.slice(hole + 1).map((line) => line.replace('|', '')),
      ].join('\n');
      source = script;
      const { diagnostics } = await dsl.process('main.tess');
      for (const diagnostic of diagnostics) {
        const line = diagnostic.location?.line ?? -1;
        if (NEVER.includes(diagnostic.code) && line >= hole && line < hole + written.length) {
          wrong.push(`${completion.label}: ${String(diagnostic)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
