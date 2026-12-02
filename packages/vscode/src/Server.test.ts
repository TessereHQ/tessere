import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { createConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-languageserver/node';
import type { Connection } from 'vscode-languageserver/node';
import { createProtocolConnection } from 'vscode-languageserver-protocol/node';
import type { Diagnostic, ProtocolConnection, PublishDiagnosticsParams } from 'vscode-languageserver-protocol/node';
import { DIAGNOSTICS_HELP, DISTRIBUTION_REQUEST, DISTRIBUTIONS_CHANGED } from './Protocol';
import { diagnosticOf, rangeAt, startServer } from './Server';

// The language server, run in the test's process and driven over a pair of
// streams by a client of the protocol's own library, so that the real library
// speaks the protocol on both sides (NFR-017), against the export of a
// distribution of the test's own (NFR-018).

const EXPORT = {
  format: 1,
  distribution: { name: '@acme/tessere', version: '1.0.0' },
  dsl: '0.1.0',
  root: 'Project',
  components: [
    {
      package: '@acme/project',
      manifest: {
        types: {
          Project: {
            kind: 'project',
            id: 'none',
            schema: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                Workflows: {
                  type: 'array',
                  items: { 'x-tessere': { component: { kind: 'workflow' } } },
                  'x-tessere': { inline: true },
                },
              },
              additionalProperties: false,
            },
          },
          Workflow: {
            kind: 'workflow',
            id: 'required',
            description: 'Steps that run in order.',
            schema: {
              type: 'object',
              properties: { next: { 'x-tessere': { reference: 'workflow' } } },
              additionalProperties: false,
            },
          },
        },
      },
    },
  ],
  expressions: { default: 'js', engines: { js: { package: '@tessere/expression-javascript', scan: 'code' } } },
};

let dir: string;
let server: Connection;
let client: ProtocolConnection;
let asked: string[];
const published = new Map<string, Diagnostic[]>();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tessere-server-'));
  await writeFile(join(dir, 'export.json'), JSON.stringify(EXPORT));
  asked = [];
  published.clear();
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  server = createConnection(new StreamMessageReader(toServer), new StreamMessageWriter(toClient));
  startServer(server, { delay: 0 });
  client = createProtocolConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer));
  client.onRequest(DISTRIBUTION_REQUEST, ({ directory }: { directory: string }) => {
    asked.push(directory);
    return { file: join(dir, 'export.json'), key: `export-${asked.length}` };
  });
  client.onNotification('textDocument/publishDiagnostics', ({ uri, diagnostics }: PublishDiagnosticsParams) => {
    published.set(uri, diagnostics);
  });
  client.listen();
  await client.sendRequest('initialize', {
    processId: null,
    rootUri: null,
    capabilities: {},
    workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'project' }],
  });
  await client.sendNotification('initialized', {});
});

afterEach(async () => {
  client.dispose();
  server.dispose();
  await rm(dir, { recursive: true, force: true });
});

// Waits until the diagnostics of a file are what `expected` accepts.
async function diagnosticsOf(uri: string, expected: (diagnostics: Diagnostic[]) => boolean): Promise<Diagnostic[]> {
  for (let tries = 0; tries < 1000; tries++) {
    const diagnostics = published.get(uri);
    if (diagnostics !== undefined && expected(diagnostics)) {
      return diagnostics;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`No such diagnostics for ${uri}: ${JSON.stringify(published.get(uri))}`);
}

describe('the language server', () => {
  it('checks a script as the editor has it, and clears its problems once fixed', async () => {
    const file = join(dir, 'index.tess');
    await writeFile(file, 'Project\n  title = "Saved"\n');
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text: 'Project\n  title = "Shop"\n  colour = "blue"\n' },
    });
    const [problem] = await diagnosticsOf(uri, (diagnostics) => diagnostics.length > 0);
    expect(problem).toMatchObject({
      range: { start: { line: 2, character: 2 }, end: { line: 2, character: 17 } },
      severity: 1,
      code: 'DSL_UNKNOWN_ATTRIBUTE',
      codeDescription: { href: DIAGNOSTICS_HELP },
      source: 'tessere',
    });
    expect(asked).toContain(dir);

    await client.sendNotification('textDocument/didChange', {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: 'Project\n  title = "Shop"\n' }],
    });
    expect(await diagnosticsOf(uri, (diagnostics) => diagnostics.length === 0)).toEqual([]);
  });

  it('asks for the distribution again when the client says it may have changed', async () => {
    const file = join(dir, 'index.tess');
    await writeFile(file, 'Project\n  title = "Shop"\n');
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text: 'Project\n  title = "Shop"\n' },
    });
    await diagnosticsOf(uri, () => true);
    const before = asked.length;
    published.clear();
    await client.sendNotification(DISTRIBUTIONS_CHANGED);
    // The file is checked again, against the export the client gives now.
    expect(await diagnosticsOf(uri, () => true)).toEqual([]);
    expect(asked.length).toBeGreaterThan(before);
  });
});

describe('hovers', () => {
  it('describe the block, child or attribute under the pointer, from the manifests', async () => {
    const file = join(dir, 'index.tess');
    const text = 'Project\n  title = "Shop"\n';
    await writeFile(file, text);
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text },
    });
    const hover = await client.sendRequest('textDocument/hover', {
      textDocument: { uri },
      position: { line: 0, character: 3 },
    });
    expect(hover).toEqual({
      contents: {
        kind: 'markdown',
        value:
          '**Project** · project · `@acme/project`\n\n---\n\n&nbsp;\n\n| Children | Form | Description |\n| :--- | :--- | :--- |\n| **`Workflows?`** | blocks in its body | `Workflow` |\n\n---\n\n&nbsp;\n\n| Attributes | Description |\n| :--- | :--- |\n| **`title?`** | string |',
      },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
    });
    expect(
      await client.sendRequest('textDocument/hover', { textDocument: { uri }, position: { line: 1, character: 12 } }),
    ).toBeNull();
    expect(
      await client.sendRequest('textDocument/hover', {
        textDocument: { uri: pathToFileURL(join(dir, 'closed.tess')).href },
        position: { line: 0, character: 0 },
      }),
    ).toBeNull();
  });
});

describe('completion', () => {
  it('offers what may be written at a position, as snippets, documented when the editor asks', async () => {
    const file = join(dir, 'index.tess');
    const text = 'Project\n  title = "Shop"\n  Workflow(a)\n    next = @\n  Workflow(b)\n  \n';
    await writeFile(file, text);
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text },
    });
    const references = await client.sendRequest<{ label: string; textEdit: unknown }[]>('textDocument/completion', {
      textDocument: { uri },
      position: { line: 3, character: 12 },
    });
    expect(references.map(({ label, textEdit }) => [label, textEdit])).toEqual([
      ['@a', { range: { start: { line: 3, character: 11 }, end: { line: 3, character: 12 } }, newText: '@a' }],
      ['@b', { range: { start: { line: 3, character: 11 }, end: { line: 3, character: 12 } }, newText: '@b' }],
    ]);

    const entries = await client.sendRequest<Record<string, unknown>[]>('textDocument/completion', {
      textDocument: { uri },
      position: { line: 5, character: 2 },
    });
    const workflow = entries.find(({ label }) => label === 'Workflow');
    expect(workflow).toMatchObject({
      kind: 7,
      detail: 'workflow · in Workflows',
      textEdit: { newText: 'Workflow(${1:id})' },
      insertTextFormat: 2,
      insertTextMode: 2,
    });
    expect(await client.sendRequest('completionItem/resolve', workflow)).toMatchObject({
      documentation: { kind: 'markdown', value: expect.stringContaining('Steps that run in order.') },
    });
  });

  it('describes the definition a reference refers to', async () => {
    const file = join(dir, 'index.tess');
    const text = 'Project\n  Workflow(a)\n    next = @b\n  Workflow(b)\n';
    await writeFile(file, text);
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text },
    });
    expect(
      await client.sendRequest('textDocument/hover', { textDocument: { uri }, position: { line: 2, character: 12 } }),
    ).toEqual({
      contents: {
        kind: 'markdown',
        value: `**@b** · \`Workflow(b)\` · workflow\n\nDefined on [line 4 of \`index.tess\`](${uri}#L4,3).`,
      },
      range: { start: { line: 2, character: 11 }, end: { line: 2, character: 13 } },
    });
  });
});

describe('navigation', () => {
  // Opens a file of the project with this text, and gives its URI.
  async function open(name: string, text: string): Promise<string> {
    const file = join(dir, name);
    await writeFile(file, text);
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text },
    });
    return uri;
  }

  it('goes from a reference to the definition it names, and from an import to its file', async () => {
    await writeFile(join(dir, 'other.tess'), 'Workflow(c)\n');
    const uri = await open(
      'index.tess',
      'Project\n  Workflow(a)\n    next = @b\n  Workflow(b)\n  import "./other.tess"\n',
    );
    expect(
      await client.sendRequest('textDocument/definition', {
        textDocument: { uri },
        position: { line: 2, character: 13 },
      }),
    ).toEqual([{ uri, range: { start: { line: 3, character: 2 }, end: { line: 3, character: 13 } } }]);
    expect(
      await client.sendRequest('textDocument/definition', {
        textDocument: { uri },
        position: { line: 4, character: 12 },
      }),
    ).toEqual([
      {
        uri: pathToFileURL(join(dir, 'other.tess')).href,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      },
    ]);
    expect(
      await client.sendRequest('textDocument/definition', {
        textDocument: { uri },
        position: { line: 1, character: 3 },
      }),
    ).toEqual([]);
  });

  it('finds the references to an id, and the blocks that have it if asked', async () => {
    // A block of another type with the same id is not what the references name.
    const uri = await open(
      'index.tess',
      'Project\n  Workflow(a)\n    next = @b\n  Workflow(b)\n    next = @b\n  Other(b)\n',
    );
    const range = (line: number, from: number, to: number) => ({
      start: { line, character: from },
      end: { line, character: to },
    });
    expect(
      await client.sendRequest('textDocument/references', {
        textDocument: { uri },
        position: { line: 3, character: 11 },
        context: { includeDeclaration: true },
      }),
    ).toEqual([
      { uri, range: range(3, 11, 12) },
      { uri, range: range(2, 12, 13) },
      { uri, range: range(4, 12, 13) },
    ]);
    expect(
      await client.sendRequest('textDocument/references', {
        textDocument: { uri },
        position: { line: 2, character: 12 },
        context: { includeDeclaration: false },
      }),
    ).toHaveLength(2);
  });

  it('links the files that imports and file placeholders name', async () => {
    const uri = await open('index.tess', 'Project\n  import "./other.tess"\n  page = %file("page.html")%\n');
    expect(await client.sendRequest('textDocument/documentLink', { textDocument: { uri } })).toEqual([
      {
        range: { start: { line: 1, character: 10 }, end: { line: 1, character: 22 } },
        target: pathToFileURL(join(dir, 'other.tess')).href,
      },
      {
        range: { start: { line: 2, character: 16 }, end: { line: 2, character: 25 } },
        target: pathToFileURL(join(dir, 'page.html')).href,
      },
    ]);
  });

  it('marks the keys of objects that the grammar would read as blocks', async () => {
    const uri = await open('index.tess', 'Project\n  data\n    Customer\n      name = "Ada"\n');
    expect(await client.sendRequest('textDocument/semanticTokens/full', { textDocument: { uri } })).toMatchObject({
      data: [2, 4, 8, 0, 0],
    });
  });

  it('offers the fixes the DSL suggests as quick fixes', async () => {
    const uri = await open('index.tess', 'Project\n  titel = "Shop"\n');
    const [problem] = await diagnosticsOf(uri, (diagnostics) => diagnostics.length > 0);
    expect(problem?.data).toEqual({
      fixes: [
        {
          title: "Change to 'title'",
          changes: {
            [uri]: [{ range: { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } }, newText: 'title' }],
          },
        },
      ],
    });
    expect(
      await client.sendRequest('textDocument/codeAction', {
        textDocument: { uri },
        range: problem?.range,
        context: { diagnostics: [problem] },
      }),
    ).toEqual([
      {
        title: "Change to 'title'",
        kind: 'quickfix',
        diagnostics: [problem],
        edit: {
          changes: {
            [uri]: [{ range: { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } }, newText: 'title' }],
          },
        },
        isPreferred: true,
      },
    ]);
  });
});

describe('outlines', () => {
  it('list the blocks of a file, with what each is, as far as the file can be read', async () => {
    const file = join(dir, 'index.tess');
    const text = 'Project\n  title = ?\n  Unknown(x)\n    Inner\n';
    await writeFile(file, text);
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text },
    });
    expect(await client.sendRequest('textDocument/documentSymbol', { textDocument: { uri } })).toEqual([
      {
        name: 'Project',
        detail: 'project',
        kind: 5,
        range: { start: { line: 0, character: 0 }, end: { line: 3, character: 9 } },
        selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
        children: [
          {
            name: 'Unknown(x)',
            kind: 19,
            range: { start: { line: 2, character: 2 }, end: { line: 3, character: 9 } },
            selectionRange: { start: { line: 2, character: 2 }, end: { line: 2, character: 12 } },
            children: [
              {
                name: 'Inner',
                kind: 19,
                range: { start: { line: 3, character: 4 }, end: { line: 3, character: 9 } },
                selectionRange: { start: { line: 3, character: 4 }, end: { line: 3, character: 9 } },
                children: [],
              },
            ],
          },
        ],
      },
    ]);
    expect(
      await client.sendRequest('textDocument/documentSymbol', {
        textDocument: { uri: pathToFileURL(join(dir, 'closed.tess')).href },
      }),
    ).toEqual([]);
  });
});

describe('the files the server reads', () => {
  it('reads only regular files, so that an import of a folder is a problem', async () => {
    await mkdir(join(dir, 'folder.tess'));
    const file = join(dir, 'index.tess');
    const text = 'Project\n  title = "Shop"\n  import "folder.tess"\n';
    await writeFile(file, text);
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'tessere', version: 1, text },
    });
    const [problem] = await diagnosticsOf(uri, (diagnostics) => diagnostics.length > 0);
    expect(problem?.code).toBe('DSL_IMPORT');
    expect(problem?.message).toContain('is not a file');
    expect(problem?.range).toEqual({ start: { line: 2, character: 2 }, end: { line: 2, character: 22 } });
  });

  it('checks the open files again when files change, and follows the workspace folders', async () => {
    const file = join(dir, 'index.tess');
    await writeFile(file, 'Project\n  title = "Shop"\n  import "later.tess"\n');
    const uri = pathToFileURL(file).href;
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri,
        languageId: 'tessere',
        version: 1,
        text: 'Project\n  title = "Shop"\n  import "later.tess"\n',
      },
    });
    await diagnosticsOf(uri, (diagnostics) => diagnostics.length > 0);
    await client.sendNotification('workspace/didChangeWorkspaceFolders', {
      event: { added: [{ uri: pathToFileURL(join(dir, 'other')).href, name: 'other' }], removed: [] },
    });

    await writeFile(join(dir, 'later.tess'), 'Project\n');
    published.clear();
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [{ uri: pathToFileURL(join(dir, 'later.tess')).href, type: 1 }],
    });
    expect(await diagnosticsOf(uri, () => true)).not.toContainEqual(expect.objectContaining({ code: 'DSL_IMPORT' }));
  });
});

describe('diagnostics', () => {
  it('cover the token at a problem, or one character', () => {
    const text = 'Project\n  title = "a b"\n  port = {{ 1 + }}\n  x = 1 \n';
    expect(rangeAt(text, 1, 10)).toEqual({ start: { line: 1, character: 10 }, end: { line: 1, character: 15 } });
    expect(rangeAt(text, 2, 9)).toEqual({ start: { line: 2, character: 9 }, end: { line: 2, character: 11 } });
    expect(rangeAt(text, 1, 2)).toEqual({ start: { line: 1, character: 2 }, end: { line: 1, character: 7 } });
    expect(rangeAt(text, 3, 7)).toEqual({ start: { line: 3, character: 7 }, end: { line: 3, character: 8 } });
    expect(rangeAt(text, 3, 8)).toEqual({ start: { line: 3, character: 8 }, end: { line: 3, character: 8 } });
  });

  it('cover the range the DSL gives a problem', () => {
    const problem = {
      severity: 'error',
      code: 'DSL_UNKNOWN_TYPE',
      message: "Unknown type 'Rute'",
      file: '/p/index.tess',
      line: 2,
      column: 4,
      end: { line: 2, column: 11 },
    } as const;
    expect(diagnosticOf(problem, 'Project\n  Routes\n    Rute(a)\n').range).toEqual({
      start: { line: 2, character: 4 },
      end: { line: 2, character: 11 },
    });
  });

  it('give a note of the extension’s own no code', () => {
    const diagnostic = diagnosticOf(
      { severity: 'information', message: 'Checked for its syntax only', file: '/p/a.tess', line: 0, column: 0 },
      'TestSuite\n',
    );
    expect(diagnostic).toEqual({
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } },
      severity: 3,
      source: 'tessere',
      message: 'Checked for its syntax only',
    });
  });
});
