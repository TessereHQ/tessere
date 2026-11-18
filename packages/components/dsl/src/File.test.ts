import { describe, expect, it } from '@jest/globals';
import type { ExpressionEngines } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Dsl } from './Dsl';
import { FilePlaceholder } from './Node';
import { Parser } from './Parser';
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
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        additionalProperties: false,
        properties: {
          page: { 'x-tessere': { placeholders: true } },
          other: {},
        },
      },
    },
  },
};

function parseValue(source: string): unknown {
  const [root] = new Parser(`Project {\n page = ${source}\n}`).parse();
  return root?.attributes[0]?.value;
}

// Processes a script in `scripts/main.tess` that reads `page`, with the
// files there are.
function process(page: string, files: Record<string, string> = {}, attribute = 'page') {
  const script = `Project {\n ${attribute} = ${page}\n}`;
  const read = (path: string): Promise<string> => {
    const source = path === 'scripts/main.tess' ? script : files[path];
    return source === undefined ? Promise.reject(new Error(`No such file: ${path}`)) : Promise.resolve(source);
  };
  return new Dsl({ read, manifests: [manifest], engines, rootType: 'Project' }).process('scripts/main.tess');
}

describe('%file(path)%', () => {
  it('is parsed with its path, where it is written, and written back as it reads', () => {
    const value = parseValue('%file( "chat.html" )%');
    expect(value).toBeInstanceOf(FilePlaceholder);
    expect(value).toMatchObject({ path: 'chat.html', location: { line: 1, column: 8 } });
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

  it('reads nothing, but checks that the file can be read, relative to the script', async () => {
    const result = await process('%file("chat.html")%', { 'scripts/chat.html': '<h1>Chat</h1>' });
    expect(result.diagnostics).toEqual([]);
    expect(result.model?.attributes.page).toEqual({
      $__value__: 'placeholder',
      source: 'file',
      name: 'chat.html',
      secret: false,
      location: { file: 'scripts/main.tess', importChain: [], line: 1, column: 8 },
    });
  });

  it('reports a file that cannot be read, a path outside the script, and a place that takes no placeholder', async () => {
    const codes = async (page: string, attribute?: string) =>
      (await process(page, {}, attribute)).diagnostics.map(({ code, message }) => `${code}: ${message}`);
    expect(await codes('%file("missing.html")%')).toEqual([
      "DSL_FILE_NOT_FOUND: The file 'missing.html' cannot be read",
    ]);
    expect(await codes('%file("../secret.txt")%')).toEqual([
      "DSL_INVALID_VALUE: 'page' reads '../secret.txt', which is outside the directory of the script",
    ]);
    expect((await codes('%file("chat.html")%', 'other'))[0]).toMatch(/^DSL_NOT_ALLOWED/);
  });
});
