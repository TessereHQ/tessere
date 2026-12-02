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
import { diagnosticOf, importAt, rangeAt, startServer } from './Server';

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
            schema: { type: 'object', properties: { title: { type: 'string' } }, additionalProperties: false },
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
      range: { start: { line: 2, character: 2 }, end: { line: 2, character: 8 } },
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
          '**Project** · project · `@acme/project`\n\n---\n\n&nbsp;\n\n| Attributes | Description |\n| :--- | :--- |\n| **`title?`** | string |',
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
    expect(problem?.range.start).toEqual({ line: 2, character: 9 });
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

  it('show the problem of an import at its path', () => {
    const text = 'Project\n  // import "x.tess"\n  import "workflows/quote.tess"\n';
    expect(importAt(text, '/p/index.tess', '/p/workflows/quote.tess')).toEqual({ line: 2, column: 9 });
    expect(importAt(text, '/p/index.tess', '/p/other.tess')).toBeUndefined();
    expect(
      diagnosticOf(
        {
          severity: 'error',
          code: 'DSL_IMPORT',
          message: 'Cannot read file',
          file: '/p/index.tess',
          line: 0,
          column: 0,
          imports: '/p/workflows/quote.tess',
        },
        text,
      ).range,
    ).toEqual({ start: { line: 2, character: 9 }, end: { line: 2, character: 31 } });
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
