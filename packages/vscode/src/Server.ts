import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readExport } from '@tessere/dsl';
import type { DistributionExport } from '@tessere/dsl';
import { DiagnosticSeverity, MarkupKind, TextDocuments, TextDocumentSyncKind } from 'vscode-languageserver/node';
import type { Connection, Diagnostic, Hover, InitializeResult, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Checker } from './Checker';
import type { CheckingDistribution, CheckResult, Problem } from './Checker';
import { DIAGNOSTICS_HELP, DISTRIBUTION_REQUEST, DISTRIBUTIONS_CHANGED } from './Protocol';
import type { DistributionParams, DistributionResult } from './Protocol';

/**
 * The largest file the server reads, so that a file that a script names,
 * such as a link to a device, can't keep a check from ending.
 */
export const MAX_FILE_SIZE = 16 * 1024 * 1024;

export type ServerOptions = {
  /** How long after a change, in milliseconds, a file is checked. */
  readonly delay?: number;
};

const SEVERITIES: Readonly<Record<Problem['severity'], DiagnosticSeverity>> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  information: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
};

// The token at a position: a string, an expression's start, a placeholder's,
// a word such as a name or a reference, or one character.
const TOKEN = /^(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\{\{|%[A-Za-z]+\(|[@\w$][\w$.-]*|\S)/;

// An import, with the path it names.
const IMPORT = /^(\s*import\s+)(["'])((?:(?!\2).)*)\2/;

/**
 * The range of the token at a position of a text, or of the one character
 * there, such as a space, or none at the end of its line.
 */
export function rangeAt(text: string, line: number, column: number): Range {
  const lineText = text.split(/\r\n|\n|\r/)[line] ?? '';
  const length = TOKEN.exec(lineText.slice(column))?.[0].length ?? Math.min(1, Math.max(0, lineText.length - column));
  return { start: { line, character: column }, end: { line, character: column + length } };
}

/** Where the import of a file is in the text of the file that imports it, at its quoted path. */
export function importAt(
  text: string,
  importer: string,
  imported: string,
): { line: number; column: number } | undefined {
  const lines = text.split(/\r\n|\n|\r/);
  for (const [line, lineText] of lines.entries()) {
    const match = IMPORT.exec(lineText);
    const path = match?.[3];
    if (match?.[1] !== undefined && path !== undefined) {
      if ((isAbsolute(path) ? path : join(dirname(importer), path)) === imported) {
        return { line, column: match[1].length };
      }
    }
  }
  return undefined;
}

/** A problem as a diagnostic of the protocol, in the text of its file. */
export function diagnosticOf(problem: Problem, text: string): Diagnostic {
  const at = (problem.imports === undefined ? undefined : importAt(text, problem.file, problem.imports)) ?? problem;
  return {
    range: rangeAt(text, at.line, at.column),
    severity: SEVERITIES[problem.severity],
    ...(problem.code === undefined ? {} : { code: problem.code, codeDescription: { href: DIAGNOSTICS_HELP } }),
    source: 'tessere',
    message: problem.message,
  };
}

// The problems of a file, each once, in the order they were found.
function distinct(problems: readonly Problem[]): Problem[] {
  const seen = new Set<string>();
  return problems.filter((problem) => {
    const key = JSON.stringify([
      problem.severity,
      problem.code,
      problem.line,
      problem.column,
      problem.message,
      problem.imports,
    ]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Serves the Language Server Protocol on a connection: it checks each script
 * file as it is opened and changed, against the distribution that the
 * client finds for its project, and publishes the problems of every file of
 * the scripts that hold it.
 */
export function startServer(connection: Connection, options: ServerOptions = {}): void {
  const delay = options.delay ?? 200;
  const documents = new TextDocuments(TextDocument);
  let folders: string[] = [];
  const exports = new Map<string, Promise<DistributionExport>>();

  const openText = (path: string): string | undefined => documents.get(pathToFileURL(path).href)?.getText();

  // A file as the editor has it: its text, if it is open, or else the file,
  // if it is a regular one that isn't too large.
  const read = async (path: string): Promise<string> => {
    const open = openText(path);
    if (open !== undefined) {
      return open;
    }
    const info = await stat(path);
    if (!info.isFile()) {
      throw new Error(`${path} is not a file`);
    }
    if (info.size > MAX_FILE_SIZE) {
      throw new Error(`${path} is larger than ${MAX_FILE_SIZE} bytes`);
    }
    return readFile(path, 'utf8');
  };

  // The client finds the distribution; its export is read once for each key.
  const distributionOf = async (directory: string): Promise<CheckingDistribution> => {
    const params: DistributionParams = { directory };
    const result = await connection.sendRequest<DistributionResult>(DISTRIBUTION_REQUEST, params);
    let exported = exports.get(result.key);
    if (exported === undefined) {
      exported = readFile(result.file, 'utf8').then((text) => readExport(JSON.parse(text)));
      exports.set(result.key, exported);
      exported.catch(() => exports.delete(result.key));
    }
    return { key: result.key, exported: await exported, root: result.root };
  };

  const checker = new Checker(read, distributionOf, () => folders);

  // The problems of each file, by the script they were found in, and the
  // scripts that each file checked was last found in.
  const found = new Map<string, ReadonlyMap<string, readonly Problem[]>>();
  const scriptsOf = new Map<string, readonly string[]>();

  const publish = async (files: Iterable<string>): Promise<void> => {
    for (const file of files) {
      const problems = distinct([...found.values()].flatMap((byFile) => byFile.get(file) ?? []));
      const text = openText(file) ?? (problems.length === 0 ? '' : await read(file).catch(() => ''));
      await connection.sendDiagnostics({
        uri: pathToFileURL(file).href,
        diagnostics: problems.map((problem) => diagnosticOf(problem, text)),
      });
    }
  };

  // Writes to the client's output, unless the connection has closed, as it
  // has when VS Code stops the server while a check runs.
  const log = (message: string): void => {
    try {
      connection.console.error(message);
    } catch {
      // Nobody is listening any more.
    }
  };

  const runs = new Map<string, number>();
  const check = async (uri: string): Promise<void> => {
    const file = fileURLToPath(uri);
    const run = (runs.get(file) ?? 0) + 1;
    runs.set(file, run);
    const result: CheckResult = await checker.check(file);
    // A newer check of the file has started: it publishes instead.
    if (runs.get(file) !== run) {
      return;
    }
    const touched = new Set<string>();
    for (const script of scriptsOf.get(file) ?? []) {
      if (!result.has(script)) {
        for (const each of found.get(script)?.keys() ?? []) {
          touched.add(each);
        }
        found.delete(script);
      }
    }
    for (const [script, byFile] of result) {
      for (const each of [...(found.get(script)?.keys() ?? []), ...byFile.keys()]) {
        touched.add(each);
      }
      found.set(script, byFile);
    }
    scriptsOf.set(file, [...result.keys()]);
    await publish(touched);
  };

  const timers = new Map<string, NodeJS.Timeout>();
  const schedule = (uri: string): void => {
    clearTimeout(timers.get(uri));
    timers.set(
      uri,
      setTimeout(() => {
        timers.delete(uri);
        check(uri).catch((error: unknown) => {
          log(`Checking ${uri} failed: ${messageOf(error)}`);
        });
      }, delay),
    );
  };
  const checkOpen = (): void => {
    for (const document of documents.all()) {
      schedule(document.uri);
    }
  };

  connection.onInitialize((params): InitializeResult => {
    folders = (params.workspaceFolders ?? []).map(({ uri }) => fileURLToPath(uri));
    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
      },
      serverInfo: { name: 'Tessere' },
    };
  });
  connection.onInitialized(() => {
    connection.workspace.onDidChangeWorkspaceFolders(({ added, removed }) => {
      const gone = new Set(removed.map(({ uri }) => fileURLToPath(uri)));
      folders = [...folders.filter((folder) => !gone.has(folder)), ...added.map(({ uri }) => fileURLToPath(uri))];
    });
  });
  // What the word under the pointer is, from the manifests of the
  // distribution that checks the file's scripts.
  connection.onHover(async ({ textDocument, position }): Promise<Hover | null> => {
    const document = documents.get(textDocument.uri);
    if (document === undefined) {
      return null;
    }
    try {
      const language = await checker.languageOf(dirname(fileURLToPath(textDocument.uri)));
      const hover = language.hover(document.getText(), { line: position.line, column: position.character });
      return hover === undefined
        ? null
        : {
            contents: { kind: MarkupKind.Markdown, value: hover.contents },
            range: {
              start: { line: hover.line, character: hover.start },
              end: { line: hover.line, character: hover.end },
            },
          };
    } catch (error) {
      log(`Hovering in ${textDocument.uri} failed: ${messageOf(error)}`);
      return null;
    }
  });
  documents.onDidChangeContent(({ document }) => {
    schedule(document.uri);
  });
  connection.onDidChangeWatchedFiles(checkOpen);
  connection.onNotification(DISTRIBUTIONS_CHANGED, () => {
    exports.clear();
    checker.forget();
    checkOpen();
  });
  documents.listen(connection);
  connection.listen();
}
