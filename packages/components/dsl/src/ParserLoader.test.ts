import { describe, expect, it } from '@jest/globals';
import { NodeKind } from './Node';
import type { Node } from './Node';
import { ParserLoader, ParserLoaderException } from './ParserLoader';
import { UnexpectedTokenException } from './Tokenizer';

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

function main(...entries: string[]): string {
  return `Project
  Items
${indent(entries.join('\n'), 4)}`;
}

async function failure(files: Record<string, string>, path = 'main.tess'): Promise<ParserLoaderException> {
  try {
    await new ParserLoader(reader(files).read).load(path);
  } catch (error) {
    if (error instanceof ParserLoaderException) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected loading to fail');
}

function items(nodes: Node[]): Node[] {
  return nodes[0]?.children[0]?.children ?? [];
}

describe('ParserLoader', () => {
  it('loads a script without imports', async () => {
    const { read } = reader({ 'main.tess': main('A(a)') });
    const nodes = await new ParserLoader(read).load('main.tess');
    expect(items(nodes)).toMatchObject([{ name: 'A', id: 'a' }]);
  });

  it('replaces an import with all its blocks, in position', async () => {
    const { read } = reader({
      'main.tess': main('A(a)', 'import "./b.tess"', 'D(d)'),
      'b.tess': 'B(b)\nC(c)',
    });
    const nodes = await new ParserLoader(read).load('main.tess');
    expect(items(nodes).map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd']);
    expect(items(nodes).map(({ kind }) => kind)).not.toContain(NodeKind.Import);
  });

  it('resolves imports nested inside blocks', async () => {
    const { read } = reader({
      'main.tess': `Project
  Outer
    A(a)
      Inner
        import "./b.tess"`,
      'b.tess': 'B(b)',
    });
    const nodes = await new ParserLoader(read).load('main.tess');
    // The loader only parses, so Inner is a block: whether it is a collection
    // or a child, the DSL learns from the manifests when it validates.
    expect(nodes[0]?.children[0]?.children[0]?.children[0]).toMatchObject({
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
    const nodes = await new ParserLoader(read).load('./app/main.tess');
    expect(reads).toEqual(['app/main.tess', 'app/sub/b.tess', 'app/c.tess']);
    expect(items(nodes)[0]?.children[0]?.children).toMatchObject([{ name: 'C', id: 'c' }]);
  });

  it("rejects an import outside the project root, which defaults to the main file's directory", async () => {
    const files = {
      'app/src/main.tess': main('import "../shared/b.tess"'),
      'app/shared/b.tess': 'B(b)',
    };
    const error = await failure(files, 'app/src/main.tess');
    expect(error.reason).toBe('Import path is outside the project root: ../shared/b.tess');
    expect(error.file).toBe('app/src/main.tess');

    const nodes = await new ParserLoader(reader(files).read).load('app/src/main.tess', { projectRoot: 'app' });
    expect(items(nodes)).toMatchObject([{ name: 'B', id: 'b' }]);
  });

  it('gives each import of a file its own copy', async () => {
    const { read } = reader({
      'main.tess': main('import "./b.tess"', 'import "./b.tess"'),
      'b.tess': 'B(b)',
    });
    const [first, second] = items(await new ParserLoader(read).load('main.tess'));
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });

  it('allows two files to import the same file', async () => {
    const shared = `Items
  import "./c.tess"`;
    const { read } = reader({
      'main.tess': main('import "./a.tess"', 'import "./b.tess"'),
      'a.tess': `A
${indent(shared, 2)}`,
      'b.tess': `B
${indent(shared, 2)}`,
      'c.tess': 'C',
    });
    await expect(new ParserLoader(read).load('main.tess')).resolves.toHaveLength(1);
  });

  it('names the file of a syntax error in the main file', async () => {
    const error = await failure({ 'main.tess': 'Project\n  a = ?' });
    expect(error.file).toBe('main.tess');
    expect(error.importChain).toEqual([]);
    expect(error.message).toContain('main.tess: Unexpected token');
    expect(error.message).toContain('at line 2, position 7');
    expect(error.cause).toBeInstanceOf(UnexpectedTokenException);
  });

  it('names the file and importers of a syntax error in an import', async () => {
    const error = await failure({
      'main.tess': main('import "./a.tess"'),
      'a.tess': `A
  Items
    import "./b.tess"`,
      'b.tess': 'B\n  a = 1, b = 2',
    });
    expect(error.file).toBe('b.tess');
    expect(error.importChain).toEqual(['a.tess', 'main.tess']);
    expect(error.message).toContain('b.tess: Unexpected');
    expect(error.message).toContain('at line 2, position 8');
    expect(error.message).toContain('imported from a.tess');
    expect(error.message).toContain('imported from main.tess');
  });

  it('reports a missing import', async () => {
    const error = await failure({ 'main.tess': main('import "./b.tess"') });
    expect(error.file).toBe('b.tess');
    expect(error.importChain).toEqual(['main.tess']);
    expect(error.message).toContain('Cannot read file: No such file: b.tess');
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('reports a file importing itself', async () => {
    const source = `A
  Items
    import "./a.tess"`;
    const error = await failure({ 'a.tess': source }, 'a.tess');
    expect(error.file).toBe('a.tess');
    expect(error.importChain).toEqual(['a.tess']);
    expect(error.message).toContain('Circular import');
  });

  it('reports an indirect cycle', async () => {
    const error = await failure({
      'main.tess': main('import "./a.tess"'),
      'a.tess': `A
  Items
    import "./sub/../b.tess"`,
      'b.tess': `B
  Items
    import "./a.tess"`,
    });
    expect(error.file).toBe('a.tess');
    expect(error.importChain).toEqual(['b.tess', 'a.tess', 'main.tess']);
    expect(error.message).toContain('Circular import');
  });

  it('reports an imported file with no blocks', async () => {
    const error = await failure({
      'main.tess': main('import "./b.tess"'),
      'b.tess': '// nothing here\n',
    });
    expect(error.file).toBe('b.tess');
    expect(error.message).toContain('no blocks');
  });

  it('reports an absolute import path in the importing file', async () => {
    const error = await failure({ 'main.tess': main('import "/b.tess"') });
    expect(error.file).toBe('main.tess');
    expect(error.message).toContain('must be relative: /b.tess');
  });

  it.each(['', 'A\nB'])('requires one root block in the main file: %j', async (source) => {
    const error = await failure({ 'main.tess': source });
    expect(error.message).toContain('exactly one root block');
  });

  it('splices an import among the blocks of a collection deep in a script', async () => {
    const { read } = reader({
      'main.tess': `Project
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
    const nodes = await new ParserLoader(read).load('main.tess');

    const collect = (list: Node[]): Node[] => list.flatMap((node) => [node, ...collect(node.children)]);
    const all = collect(nodes);

    expect(all.filter(({ kind }) => kind === NodeKind.Import)).toEqual([]);
    // The responders of the route's handler, with the imported one spliced
    // in last.
    const responders = all.filter(({ name }) => name === 'Responders');
    expect(responders.map(({ children }) => children.map(({ id }) => id))).toEqual([
      [null, null, 'my-error-responder'],
    ]);
  });
});
