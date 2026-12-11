import { describe, expect, it } from '@jest/globals';
import type { ExpressionEngines } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Dsl } from './Dsl';
import { FilePlaceholder } from './Node';
import { Parser } from './Parser';
import { parseData } from './Files';
import { filePathProblem } from './Validator';

const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      check: () => ({ errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true }),
      compile: () => {
        throw new Error('not used');
      },
    },
  },
};

const manifest: Manifest = {
  types: {
    Service: {
      kind: 'service',
      id: 'none',
      schema: {
        additionalProperties: false,
        properties: {
          page: { 'x-tessere': { placeholders: true } },
          other: {},
          count: { type: 'integer' },
          target: { 'x-tessere': { reference: 'step' } },
          follow: { type: 'array', items: { type: 'string' }, 'x-tessere': { events: true } },
          Steps: { type: 'array', items: { 'x-tessere': { component: { kind: 'step' } } } },
        },
      },
    },
    Log: {
      kind: 'step',
      id: 'required',
      schema: {
        additionalProperties: false,
        properties: {
          level: { enum: ['info', 'warn'] },
          message: { type: 'string' },
          note: { type: 'string', 'x-tessere': { expression: 'runtime' } },
          data: { 'x-tessere': { expression: 'runtime' } },
        },
      },
      events: {
        'outcome.logged': { level: { attribute: 'level' }, message: { attribute: 'message' } },
        // Its message is a run-time value, which the step gives when it
        // emits the event (CORE-039).
        'note.taken': { level: { attribute: 'level' }, message: { attribute: 'note' } },
      },
    },
  },
};

function parseValue(source: string): unknown {
  const [root] = new Parser(`Service
  page = ${source}`).parse();
  return root?.attributes[0]?.value;
}

// Processes a script in `scripts/main.tess` that reads `page`, with the
// files there are.
function process(page: string, files: Record<string, string> = {}, attribute = 'page') {
  return processScript(
    `Service
  ${attribute} = ${page}`,
    files,
  );
}

function processScript(script: string, files: Record<string, string> = {}, projectRoot?: string) {
  const read = (path: string): Promise<string> => {
    const source = path === 'scripts/main.tess' ? script : files[path];
    return source === undefined ? Promise.reject(new Error(`No such file: ${path}`)) : Promise.resolve(source);
  };
  return new Dsl({ read, manifests: [manifest], engines, rootType: 'Service' }).process(
    'scripts/main.tess',
    projectRoot === undefined ? {} : { projectRoot },
  );
}

async function problems(script: string, files: Record<string, string> = {}): Promise<string[]> {
  return (await processScript(script, files)).diagnostics.map(({ code, message }) => `${code}: ${message}`);
}

describe('%file(path)%', () => {
  it('is parsed with its path, where it is written, and written back as it reads', () => {
    const value = parseValue('%file( "chat.html" )%');
    expect(value).toBeInstanceOf(FilePlaceholder);
    expect(value).toMatchObject({ path: 'chat.html', location: { line: 1, column: 9 } });
    expect(String(value)).toBe('%file("chat.html")%');
    expect(parseValue("%file('a \\{{ b }}.md')%")).toMatchObject({ path: 'a {{ b }}.md' });
  });

  it.each([
    ['%file(chat.html)%', 'The path of a file must be a string'],
    ['%file("chat.html"', 'Expected )% to close the placeholder'],
    ['%file("{{ x }}")%', 'The path of a file cannot contain an expression'],
  ])('rejects %s', (source, message) => {
    expect(() => parseValue(source)).toThrow(message);
  });

  it('must be relative, and stay inside the directory of the script', () => {
    expect(filePathProblem('chat.html')).toBeUndefined();
    expect(filePathProblem('prompts/../chat.html')).toBeUndefined();
    expect(filePathProblem('/etc/passwd')).toBe("'/etc/passwd', which is not a path relative to the script");
    expect(filePathProblem('C:/keys')).toBe("'C:/keys', which is not a path relative to the script");
    expect(filePathProblem('')).toBe("'', which is not a path relative to the script");
    expect(filePathProblem('../keys/id_rsa')).toBe("'../keys/id_rsa', which is outside the directory of the script");
    expect(filePathProblem('a/../../b')).toBe("'a/../../b', which is outside the directory of the script");
  });

  it('may leave the directory of the script, but not the project root', async () => {
    expect(filePathProblem('../data/shop.yaml', 'app/src/main.tess', 'app')).toBeUndefined();
    expect(filePathProblem('../../keys', 'app/src/main.tess', 'app')).toBe(
      "'../../keys', which is outside the project root",
    );
    expect(filePathProblem('/etc/passwd', 'app/src/main.tess', 'app')).toBe(
      "'/etc/passwd', which is not a path relative to the script",
    );

    const files = { 'data/page.html': '<h1>Chat</h1>' };
    const page = '%file("../data/page.html")%';
    expect(
      (
        await processScript(
          `Service
  page = ${page}`,
          files,
          '.',
        )
      ).diagnostics,
    ).toEqual([]);
    expect((await process(page, files)).diagnostics.map(String)).toEqual([
      "scripts/main.tess:2:10: error DSL_INVALID_VALUE: 'page' reads '../data/page.html', which is outside the project root",
    ]);
  });

  it('may be a data URL, whose data is checked as a file is', async () => {
    const base64 = Buffer.from('rate: 3\n').toString('base64');
    expect(filePathProblem(`data:application/yaml;base64,${base64}`)).toBeUndefined();
    expect((await process(`%yaml("data:application/yaml;base64,${base64}")%`)).diagnostics).toEqual([]);
    expect((await process('%file("data:,%3Ch1%3EChat%3C%2Fh1%3E")%')).diagnostics).toEqual([]);
    expect(await problems('Service\n  page = %json("data:application/json,%7Bnope")%')).toEqual([
      expect.stringContaining("DSL_INVALID_FILE: The file 'data:application/json,%7Bnope' is not valid JSON"),
    ]);
    expect(await problems('Service\n  page = %file("data:;base64,@@@")%')).toEqual([
      "DSL_INVALID_VALUE: 'page' reads a data URL that is not valid: The data of a base64 data URL is not valid base64",
    ]);
  });

  it('reads nothing, but checks that the file can be read, relative to the script', async () => {
    const result = await process('%file("chat.html")%', { 'scripts/chat.html': '<h1>Chat</h1>' });
    expect(result.diagnostics).toEqual([]);
    expect(result.model?.attributes.page).toEqual({
      $__value__: 'placeholder',
      source: 'file',
      name: 'chat.html',
      secret: false,
      location: { file: 'scripts/main.tess', importChain: [], line: 1, column: 9 },
    });
  });

  it('reports a file that cannot be read, and a path outside the script', async () => {
    const codes = async (page: string, attribute?: string) =>
      (await process(page, {}, attribute)).diagnostics.map(({ code, message }) => `${code}: ${message}`);
    expect(await codes('%file("missing.html")%')).toEqual([
      "DSL_FILE_NOT_FOUND: The file 'missing.html' cannot be read",
    ]);
    expect(await codes('%file("../secret.txt")%')).toEqual([
      "DSL_INVALID_VALUE: 'page' reads '../secret.txt', which is outside the project root",
    ]);
  });
});

describe('%json(path)% and %yaml(path)%', () => {
  it('are parsed with their path, and written back as they read', () => {
    for (const source of ['json', 'yaml'] as const) {
      const value = parseValue(`%${source}( "rates.${source}" )%`);
      expect(value).toBeInstanceOf(FilePlaceholder);
      expect(value).toMatchObject({ source, path: `rates.${source}`, location: { line: 1, column: 9 } });
      expect(String(value)).toBe(`%${source}("rates.${source}")%`);
    }
    expect(parseValue('%file("chat.html")%')).toMatchObject({ source: 'file' });
  });

  it.each([
    ['%json(rates.json)%', 'The path of a file must be a string, as in %json("rates.json")%'],
    ['%yaml("rates.yaml"', 'Expected )% to close the placeholder, as in %yaml("rates.yaml")%'],
    ['%json("{{ x }}")%', 'The path of a file cannot contain an expression'],
  ])('rejects %s', (source, message) => {
    expect(() => parseValue(source)).toThrow(message);
  });

  it('keep the path in the service model, and check that the file holds the data', async () => {
    const files = { 'scripts/rates.json': '{ "NL": 4.5 }', 'scripts/rates.yaml': 'NL: 4.5\n' };
    for (const source of ['json', 'yaml']) {
      const result = await process(`%${source}("rates.${source}")%`, files);
      expect(result.diagnostics).toEqual([]);
      expect(result.model?.attributes.page).toEqual({
        $__value__: 'placeholder',
        source,
        name: `rates.${source}`,
        secret: false,
        location: { file: 'scripts/main.tess', importChain: [], line: 1, column: 9 },
      });
    }
  });

  it('report a file that does not hold JSON or YAML, or cannot be read', async () => {
    const files = {
      'scripts/broken.json': '{ "NL": }',
      'scripts/broken.yaml': 'NL: [1, 2',
      'scripts/two.yaml': 'NL: 1\n---\nDE: 2\n',
      'scripts/rates.yaml': '{ "NL": 4.5 }',
    };
    const codes = async (page: string) => (await process(page, files)).diagnostics.map(({ code }) => code);
    expect(await codes('%json("broken.json")%')).toEqual(['DSL_INVALID_FILE']);
    expect((await process('%json("broken.json")%', files)).diagnostics[0]?.message).toMatch(
      /^The file 'broken\.json' is not valid JSON: ./,
    );
    expect(await codes('%yaml("broken.yaml")%')).toEqual(['DSL_INVALID_FILE']);
    expect(await codes('%yaml("two.yaml")%')).toEqual(['DSL_INVALID_FILE']);
    // JSON is YAML too.
    expect(await codes('%yaml("rates.yaml")%')).toEqual([]);
    expect(await codes('%json("missing.json")%')).toEqual(['DSL_FILE_NOT_FOUND']);
    expect(await codes('%yaml("../rates.yaml")%')).toEqual(['DSL_INVALID_VALUE']);
  });
});

describe('where a file can be read', () => {
  const files = { 'scripts/a.txt': 'text', 'scripts/a.json': '{}' };

  it('is any place that takes a literal, unlike the environment', async () => {
    expect(
      await problems(
        `Service
  other
    nested = [%file("a.txt")%, %json("a.json")%]
  count = %json("a.json")%
  Steps
    Log(log)
      level = "info"
      message = "Logged"
      note = %file("a.txt")%
      data = %json("a.json")%`,
        files,
      ),
    ).toEqual([]);
    expect(await problems('Service\n  other = %env(PAGE)%')).toEqual([
      "DSL_NOT_ALLOWED: A placeholder is not allowed in 'other'. Set it in Config and read it with {{ config.name }}",
    ]);
  });

  it('is not a reference, nor a value that must be known when the script is validated', async () => {
    expect(
      await problems(
        `Service
  target = %file("a.txt")%
  follow = ["outcome.logged", %file("a.txt")%]
  Steps
    Log(log)
      level = %file("a.txt")%
      message = %file("a.txt")%`,
        files,
      ),
    ).toEqual([
      "DSL_INVALID_VALUE: 'target' must be a reference, as in @my-id",
      "DSL_NOT_ALLOWED: A file is not allowed in 'follow[1]', whose value must be known when the script is validated",
      "DSL_NOT_ALLOWED: A file is not allowed in 'level', whose value must be known when the script is validated",
      "DSL_NOT_ALLOWED: A file is not allowed in 'message', whose value must be known when the script is validated",
    ]);
  });
});

describe('parseData', () => {
  it('reads JSON, and YAML 1.2 as JSON data', () => {
    expect(parseData('json', '\uFEFF{ "a": [1, null] }')).toEqual({ a: [1, null] });
    expect(parseData('yaml', 'a: [1, ~]\nb: no\nc: 0o10\n')).toEqual({ a: [1, null], b: 'no', c: 8 });
    expect(parseData('yaml', '')).toBeNull();
  });

  it.each([
    ['json', '', /JSON/],
    ['yaml', 'a: 1\na: 2', /^Map keys must be unique at line 2, column 1$/],
    ['yaml', 'a: 1\n---\nb: 2', /^The file holds more than one document, the second at line 2, column 1$/],
    ['yaml', 'a: !!binary aGk=', /tag/i],
    ['yaml', 'when: !!timestamp 2026-11-20', /tag/i],
  ] as const)('rejects %s %j', (source, text, message) => {
    expect(() => parseData(source, text)).toThrow(message);
  });
});
