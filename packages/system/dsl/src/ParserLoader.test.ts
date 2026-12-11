import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { NodeKind } from './Node';
import type { Node } from './Node';
import { ParserLoader } from './ParserLoader';
import type { LoadOptions, LoadResult } from './ParserLoader';

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

function reader(files: Record<string, string>) {
  const reads: string[] = [];
  const read = (path: string): Promise<string> => {
    reads.push(path);
    const source = files[path];
    return source === undefined ? Promise.reject(new Error(`No such file: ${path}`)) : Promise.resolve(source);
  };
  return { read, reads };
}

// A main file whose root's `Items` holds `entries`, each on a line of its
// own from the third line, indented by 4 spaces.
function main(...entries: string[]): string {
  return `Service
  Items
${indent(entries.join('\n'), 4)}`;
}

function load(files: Record<string, string>, path = 'main.tess', options?: LoadOptions): Promise<LoadResult> {
  return new ParserLoader(reader(files).read).load(path, options);
}

function rootOf({ root }: LoadResult): Node {
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  return root;
}

function items(result: LoadResult): Node[] {
  return rootOf(result).children[0]?.children ?? [];
}

// The problems found, each as its code, its message and where it is.
function problems({ diagnostics }: LoadResult) {
  return diagnostics.map(({ code, message, location }) => ({
    code,
    message,
    file: location?.file,
    importChain: location?.importChain,
    line: location?.line,
    column: location?.column,
  }));
}

describe('ParserLoader', () => {
  it('loads a script without imports', async () => {
    const result = await load({ 'main.tess': main('A(a)') });
    expect(result.diagnostics).toEqual([]);
    expect(items(result)).toMatchObject([{ name: 'A', id: 'a' }]);
  });

  it('replaces an import with all its blocks, in position', async () => {
    const result = await load({
      'main.tess': main('A(a)', 'import "./b.tess"', 'D(d)'),
      'b.tess': 'B(b)\nC(c)',
    });
    expect(items(result).map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd']);
    expect(items(result).map(({ kind }) => kind)).not.toContain(NodeKind.Import);
    expect(rootOf(result).children[0]?.incomplete).toBe(false);
  });

  it('resolves imports nested inside blocks', async () => {
    const result = await load({
      'main.tess': `Service
  Outer
    A(a)
      Inner
        import "./b.tess"`,
      'b.tess': 'B(b)',
    });
    // The loader only parses, so Inner is a block: whether it is a collection
    // or a child, the DSL learns from the manifests when it validates.
    expect(rootOf(result).children[0]?.children[0]?.children[0]).toMatchObject({
      kind: NodeKind.Instance,
      children: [{ name: 'B', id: 'b' }],
    });
  });

  it('resolves import paths against the importing file', async () => {
    const { read, reads } = reader({
      'app/main.tess': main('import "./sub/b.tess"'),
      'app/sub/b.tess': `B(b)
  Items
    import "../c.tess"`,
      'app/c.tess': 'C(c)',
    });
    const result = await new ParserLoader(read).load('./app/main.tess');
    expect(reads).toEqual(['app/main.tess', 'app/sub/b.tess', 'app/c.tess']);
    expect(items(result)[0]?.children[0]?.children).toMatchObject([{ name: 'C', id: 'c' }]);
  });

  it("reports an import outside the project root, which defaults to the main file's directory, where it is written", async () => {
    const files = {
      'app/src/main.tess': main('import "../shared/b.tess"'),
      'app/shared/b.tess': 'B(b)',
    };
    const outside = await load(files, 'app/src/main.tess');
    expect(problems(outside)).toEqual([
      {
        code: 'DSL_IMPORT',
        message: 'Import path is outside the project root: ../shared/b.tess',
        file: 'app/src/main.tess',
        importChain: [],
        line: 2,
        column: 4,
      },
    ]);
    expect(outside.diagnostics[0]?.location?.end).toEqual({ line: 2, column: 29 });
    expect(items(outside)).toEqual([]);

    const inside = await load(files, 'app/src/main.tess', { projectRoot: 'app' });
    expect(inside.diagnostics).toEqual([]);
    expect(items(inside)).toMatchObject([{ name: 'B', id: 'b' }]);
  });

  it('gives each import of a file its own copy', async () => {
    const [first, second] = items(
      await load({
        'main.tess': main('import "./b.tess"', 'import "./b.tess"'),
        'b.tess': 'B(b)',
      }),
    );
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });

  it('allows two files to import the same file', async () => {
    const shared = `Items
  import "./c.tess"`;
    const result = await load({
      'main.tess': main('import "./a.tess"', 'import "./b.tess"'),
      'a.tess': `A
${indent(shared, 2)}`,
      'b.tess': `B
${indent(shared, 2)}`,
      'c.tess': 'C',
    });
    expect(result.diagnostics).toEqual([]);
    expect(items(result).map((node) => node.children[0]?.children[0]?.name)).toEqual(['C', 'C']);
  });

  it('names the file of a syntax error in the main file, and loads the rest of it', async () => {
    const result = await load({ 'main.tess': 'Service\n  a = ?\n  b = 1' });
    expect(problems(result)).toEqual([
      {
        code: 'DSL_SYNTAX',
        message: "Unexpected token: '?'",
        file: 'main.tess',
        importChain: [],
        line: 1,
        column: 6,
      },
    ]);
    expect(rootOf(result)).toMatchObject({ incomplete: true, attributes: [{ name: 'b' }] });
  });

  it('names the file and importers of a syntax error in an import', async () => {
    const result = await load({
      'main.tess': main('import "./a.tess"'),
      'a.tess': `A
  Items
    import "./b.tess"`,
      'b.tess': 'B\n  a = 1, b = 2',
    });
    expect(problems(result)).toEqual([
      {
        code: 'DSL_SYNTAX',
        message: "Unexpected ',': each entry is on a line of its own",
        file: 'b.tess',
        importChain: ['a.tess', 'main.tess'],
        line: 1,
        column: 7,
      },
    ]);
    // The imported block is there, with what was read of the line that
    // can't be: its first entry.
    expect(items(result)[0]?.children[0]?.children).toMatchObject([
      { name: 'B', incomplete: true, attributes: [{ name: 'a', value: '1' }] },
    ]);
  });

  it('reports a missing import where it is written, and marks its block incomplete', async () => {
    const result = await load({ 'main.tess': main('A(a)', 'import "./b.tess"') });
    expect(problems(result)).toEqual([
      {
        code: 'DSL_IMPORT',
        message: 'Cannot read file: No such file: b.tess',
        file: 'main.tess',
        importChain: [],
        line: 3,
        column: 4,
      },
    ]);
    expect(rootOf(result).children[0]).toMatchObject({ incomplete: true, children: [{ id: 'a' }] });
  });

  it('reports a file importing itself', async () => {
    const source = `A
  Items
    import "./a.tess"`;
    const result = await load({ 'a.tess': source }, 'a.tess');
    expect(problems(result)).toEqual([
      {
        code: 'DSL_IMPORT',
        message: 'Circular import: ./a.tess imports this file, directly or through others',
        file: 'a.tess',
        importChain: [],
        line: 2,
        column: 4,
      },
    ]);
  });

  it('reports an indirect cycle at the import that closes it', async () => {
    const result = await load({
      'main.tess': main('import "./a.tess"'),
      'a.tess': `A
  Items
    import "./sub/../b.tess"`,
      'b.tess': `B
  Items
    import "./a.tess"`,
    });
    expect(problems(result)).toEqual([
      {
        code: 'DSL_IMPORT',
        message: 'Circular import: ./a.tess imports this file, directly or through others',
        file: 'b.tess',
        importChain: ['a.tess', 'main.tess'],
        line: 2,
        column: 4,
      },
    ]);
  });

  it('reports an imported file with no blocks', async () => {
    const result = await load({
      'main.tess': main('import "./b.tess"'),
      'b.tess': '// nothing here\n',
    });
    expect(problems(result)).toMatchObject([
      { code: 'DSL_IMPORT', message: 'Imported file contains no blocks: ./b.tess', file: 'main.tess', line: 2 },
    ]);
  });

  it('reports only the syntax error of an imported file whose block cannot be read', async () => {
    const result = await load({
      'main.tess': main('import "./b.tess"'),
      'b.tess': 'b = 1',
    });
    expect(problems(result)).toMatchObject([{ code: 'DSL_SYNTAX', file: 'b.tess' }]);
    expect(rootOf(result).children[0]).toMatchObject({ incomplete: true, children: [] });
  });

  it('marks the block that imports a file incomplete when a block of that file cannot be read', async () => {
    const result = await load({
      'main.tess': main('import "./b.tess"'),
      'b.tess': 'B(b)\nc = 1',
    });
    expect(problems(result)).toMatchObject([{ code: 'DSL_SYNTAX', file: 'b.tess', line: 1 }]);
    expect(rootOf(result).children[0]).toMatchObject({ incomplete: true, children: [{ id: 'b' }] });
  });

  it('reports an absolute import path in the importing file', async () => {
    const result = await load({ 'main.tess': main('import "/b.tess"') });
    expect(problems(result)).toMatchObject([
      { code: 'DSL_IMPORT', message: 'Import path must be relative: /b.tess', file: 'main.tess', line: 2 },
    ]);
  });

  it('reports every problem of a script at once', async () => {
    const result = await load({
      'main.tess': main('import "./missing.tess"', 'A(a', 'import "./b.tess"'),
      'b.tess': 'B\n  x = \n  y = [1,',
    });
    expect(problems(result).map(({ code, file, line }) => `${code} ${file}:${line}`)).toEqual([
      'DSL_SYNTAX main.tess:3',
      'DSL_IMPORT main.tess:2',
      'DSL_SYNTAX b.tess:1',
      'DSL_SYNTAX b.tess:2',
    ]);
    expect(items(result).map(({ name, id }) => `${name}(${id ?? ''})`)).toEqual(['A(a)', 'B()']);
  });

  it.each([
    ['', 0],
    ['A\nB', 1],
  ])('requires one root block in the main file: %j', async (source, line) => {
    const result = await load({ 'main.tess': source });
    expect(problems(result)).toMatchObject([
      { code: 'DSL_IMPORT', message: 'The main file must contain exactly one root block', line },
    ]);
  });

  it('reports the main file that cannot be read as the script, by its full path, not as an import (DSL-131)', async () => {
    const result = await load({}, 'main.tess');
    expect(result.root).toBeUndefined();
    // It has no location, since the file has no line to point at.
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'DSL_SCRIPT_NOT_FOUND',
        message: `Cannot read the script ${resolve('main.tess')}: No such file: main.tess`,
        location: null,
      }),
    ]);
  });

  it("says why the file system can't read a main file, without the code and path of its error (DSL-131)", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-loader-'));
    try {
      const script = join(dir, 'src/index.tess');
      const loader = new ParserLoader((path) => readFile(path, 'utf8'));
      // A relative path is named as it resolves from the working directory,
      // which shows where it leads.
      for (const path of [script, relative(process.cwd(), script)]) {
        expect((await loader.load(path)).diagnostics.map(String)).toEqual([
          `error DSL_SCRIPT_NOT_FOUND: Cannot read the script ${script}: no such file or directory`,
        ]);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('splices an import among the blocks of a collection deep in a script', async () => {
    const result = await load({
      'main.tess': `Service
  HttpListener(api)
    Routes
      Route(resource)
        Handlers
          Handler
            Responders
              Responder
                condition = {{ workflow.ok }}
              Responder
                condition = {{ !workflow.ok }}

              import "./server-error.responder.tess"`,
      'server-error.responder.tess': `// Shared by the routes that import it.
Responder(my-error-responder)
  statusCode = 500`,
    });

    const collect = (list: Node[]): Node[] => list.flatMap((node) => [node, ...collect(node.children)]);
    const all = collect([rootOf(result)]);

    expect(all.filter(({ kind }) => kind === NodeKind.Import)).toEqual([]);
    // The responders of the route's handler, with the imported one spliced
    // in last.
    const responders = all.filter(({ name }) => name === 'Responders');
    expect(responders.map(({ children }) => children.map(({ id }) => id))).toEqual([
      [null, null, 'my-error-responder'],
    ]);
  });
});
