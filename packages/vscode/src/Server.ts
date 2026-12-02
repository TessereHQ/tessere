import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readExport } from '@tessere/dsl';
import type { Completion, DistributionExport, IdSite, OutlineSymbol, SourceLocation } from '@tessere/dsl';
import {
  CodeActionKind,
  CompletionItemKind,
  DiagnosticSeverity,
  InsertTextFormat,
  InsertTextMode,
  MarkupKind,
  SemanticTokensBuilder,
  SymbolKind,
  TextDocuments,
  TextDocumentSyncKind,
} from 'vscode-languageserver/node';
import type {
  CodeAction,
  CompletionItem,
  Connection,
  Diagnostic,
  DocumentLink,
  DocumentSymbol,
  Hover,
  InitializeResult,
  Location,
  Range,
  TextEdit,
} from 'vscode-languageserver/node';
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

// How an outline shows each kind of block.
const SYMBOL_KINDS: Readonly<Record<OutlineSymbol['kind'], SymbolKind>> = {
  block: SymbolKind.Class,
  collection: SymbolKind.Array,
  child: SymbolKind.Object,
  schema: SymbolKind.Struct,
  property: SymbolKind.Property,
  unknown: SymbolKind.Object,
};

// How completion shows each kind of entry or value.
const COMPLETION_KINDS: Readonly<Record<Completion['kind'], CompletionItemKind>> = {
  block: CompletionItemKind.Class,
  collection: CompletionItemKind.Module,
  child: CompletionItemKind.Struct,
  attribute: CompletionItemKind.Property,
  schema: CompletionItemKind.Interface,
  value: CompletionItemKind.Value,
  reference: CompletionItemKind.Reference,
  file: CompletionItemKind.File,
};

/** The characters after which completion starts by itself, besides those of a name. */
export const COMPLETION_TRIGGERS: readonly string[] = ['@', '(', '%', '"', '='];

/**
 * What the DSL completes at a position, as an item of the protocol: a
 * snippet that replaces the range of the line it gives, indented as the line
 * is, and that completes again after it where it says so, as after `@`.
 */
export function completionItemOf(completion: Completion, line: number, index: number): CompletionItem {
  return {
    label: completion.label,
    kind: COMPLETION_KINDS[completion.kind],
    ...(completion.detail === undefined ? {} : { detail: completion.detail }),
    sortText: completion.order,
    textEdit: {
      range: { start: { line, character: completion.start }, end: { line, character: completion.end } },
      newText: completion.insert,
    },
    insertTextFormat: InsertTextFormat.Snippet,
    insertTextMode: InsertTextMode.adjustIndentation,
    ...(completion.again ? { command: { title: 'Suggest', command: 'editor.action.triggerSuggest' } } : {}),
    data: index,
  };
}

// The token at a position: a string, an expression's start, a placeholder's,
// a word such as a name or a reference, or one character.
const TOKEN = /^(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\{\{|%[A-Za-z]+\(|[@\w$][\w$.-]*|\S)/;

/**
 * The range of the token at a position of a text, or of the one character
 * there, such as a space, or none at the end of its line.
 */
export function rangeAt(text: string, line: number, column: number): Range {
  const lineText = text.split(/\r\n|\n|\r/)[line] ?? '';
  const length = TOKEN.exec(lineText.slice(column))?.[0].length ?? Math.min(1, Math.max(0, lineText.length - column));
  return { start: { line, character: column }, end: { line, character: column + length } };
}

/** The kinds of semantic tokens the server gives: the keys of objects that the grammar misreads. */
export const SEMANTIC_TOKEN_TYPES: readonly string[] = ['property'];

/** A fix the DSL suggests, as the edits of the protocol that make it, by the URI of each file. */
export type QuickFix = { readonly title: string; readonly changes: Readonly<Record<string, TextEdit[]>> };

// The range of a location of the DSL.
function rangeOf(location: SourceLocation): Range {
  const { line, column, end } = location;
  return {
    start: { line, character: column },
    end: end === undefined ? { line, character: column } : { line: end.line, character: end.column },
  };
}

// The fixes of a problem as edits of the protocol, without the edits that
// its file's text doesn't hold, such as indenting an empty line less.
function quickFixesOf(problem: Problem, text: string): QuickFix[] {
  const lines = text.split(/\r\n|\n|\r/);
  return (problem.fixes ?? []).map(({ title, edits }) => {
    const changes: Record<string, TextEdit[]> = {};
    for (const { location, text: newText } of edits) {
      const file = location.file ?? problem.file;
      const range = rangeOf(location);
      const held = file !== problem.file || (lines[range.end.line] ?? '').length >= range.end.character;
      if (held) {
        const uri = pathToFileURL(file).href;
        changes[uri] = [...(changes[uri] ?? []), { range, newText }];
      }
    }
    return { title, changes };
  });
}

/**
 * A problem as a diagnostic of the protocol, in the text of its file: over
 * the range the DSL gives it, or else the token where it is. The fixes the
 * DSL suggests go with it, for the editor to give back when it asks for
 * them as code actions.
 */
export function diagnosticOf(problem: Problem, text: string): Diagnostic {
  const { line, column, end } = problem;
  const fixes = quickFixesOf(problem, text);
  return {
    range:
      end === undefined
        ? rangeAt(text, line, column)
        : { start: { line, character: column }, end: { line: end.line, character: end.column } },
    severity: SEVERITIES[problem.severity],
    ...(problem.code === undefined ? {} : { code: problem.code, codeDescription: { href: DIAGNOSTICS_HELP } }),
    source: 'tessere',
    message: problem.message,
    ...(fixes.length === 0 ? {} : { data: { fixes } }),
  };
}

/** The quick fixes of the diagnostics an editor gives back, as code actions. */
export function codeActionsOf(diagnostics: readonly Diagnostic[]): CodeAction[] {
  return diagnostics.flatMap((diagnostic) => {
    const fixes = (diagnostic.data as { fixes?: QuickFix[] } | undefined)?.fixes ?? [];
    return fixes.map(({ title, changes }) => ({
      title,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      edit: { changes: { ...changes } },
      isPreferred: fixes.length === 1,
    }));
  });
}

// An id where it is written, as a location of the protocol.
function locationOf({ location }: IdSite): Location | undefined {
  return location.file === null ? undefined : { uri: pathToFileURL(location.file).href, range: rangeOf(location) };
}

/** A block of a file's outline as a symbol of the protocol, with those inside it. */
export function documentSymbolOf(symbol: OutlineSymbol): DocumentSymbol {
  const { start, end, header } = symbol;
  return {
    name: symbol.name,
    ...(symbol.detail === undefined ? {} : { detail: symbol.detail }),
    kind: SYMBOL_KINDS[symbol.kind],
    range: { start: { line: start.line, character: start.column }, end: { line: end.line, character: end.column } },
    selectionRange: {
      start: { line: header.start.line, character: header.start.column },
      end: { line: header.end.line, character: header.end.column },
    },
    children: symbol.children.map(documentSymbolOf),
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
      problem.end,
      problem.message,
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
        documentSymbolProvider: true,
        completionProvider: { triggerCharacters: [...COMPLETION_TRIGGERS], resolveProvider: true },
        definitionProvider: true,
        referencesProvider: true,
        documentLinkProvider: { resolveProvider: false },
        codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
        semanticTokensProvider: {
          legend: { tokenTypes: [...SEMANTIC_TOKEN_TYPES], tokenModifiers: [] },
          full: true,
        },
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
      const file = fileURLToPath(textDocument.uri);
      const language = await checker.languageOf(dirname(file));
      const text = document.getText();
      const at = { line: position.line, column: position.character };
      // Over a reference, what it refers to, from the scripts that hold the file.
      const definitions = language.referenceAt(text, at) === undefined ? [] : await checker.definitionsOf(file);
      const hover = language.hover(text, at, definitions);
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
  // What may be written at a position, from the manifests of the
  // distribution that checks the file's scripts, and from the scripts that
  // hold it, for references. The documentation of each item is made when the
  // editor asks for it, from the last list.
  let documented: readonly Completion[] = [];
  connection.onCompletion(async ({ textDocument, position }): Promise<CompletionItem[]> => {
    const document = documents.get(textDocument.uri);
    if (document === undefined) {
      return [];
    }
    try {
      const file = fileURLToPath(textDocument.uri);
      const language = await checker.languageOf(dirname(file));
      const completions = await language.complete(
        document.getText(),
        { line: position.line, column: position.character },
        { definitions: () => checker.definitionsOf(file), importable: () => checker.importableFrom(file) },
      );
      documented = completions;
      return completions.map((completion, index) => completionItemOf(completion, position.line, index));
    } catch (error) {
      log(`Completing in ${textDocument.uri} failed: ${messageOf(error)}`);
      return [];
    }
  });
  connection.onCompletionResolve((item): CompletionItem => {
    const completion = typeof item.data === 'number' ? documented[item.data] : undefined;
    const documentation = completion?.label === item.label ? completion.documentation() : undefined;
    return documentation === undefined
      ? item
      : { ...item, documentation: { kind: MarkupKind.Markdown, value: documentation } };
  });
  // Where what is at a position leads: the file an import or a file
  // placeholder names, or what an id refers to, in the scripts that hold
  // the file. An alias leads to the blocks of its type with its id
  // (DSL-108).
  connection.onDefinition(async ({ textDocument, position }): Promise<Location[]> => {
    const document = documents.get(textDocument.uri);
    if (document === undefined) {
      return [];
    }
    try {
      const file = fileURLToPath(textDocument.uri);
      const language = await checker.languageOf(dirname(file));
      const text = document.getText();
      const link = language
        .linksOf(text)
        .find(
          ({ line, start, end }) => line === position.line && position.character >= start && position.character <= end,
        );
      if (link !== undefined) {
        const start = { line: 0, character: 0 };
        return [{ uri: pathToFileURL(resolve(dirname(file), link.path)).href, range: { start, end: start } }];
      }
      const at = language.idAt(text, { line: position.line, column: position.character });
      if (at?.reference !== true) {
        return [];
      }
      const definitions = (await checker.definitionsOf(file)).filter(({ id }) => id === at.id);
      if (definitions.length > 0 && at.type === undefined) {
        return definitions.flatMap(({ location }) =>
          location === null ? [] : [{ uri: pathToFileURL(location.file ?? file).href, range: rangeOf(location) }],
        );
      }
      const { blocks } = await checker.idsOf(file);
      const named = blocks.filter(({ id }) => id === at.id);
      const typed = named.filter(({ type }) => type === at.type);
      return (typed.length > 0 ? typed : named).flatMap((site) => locationOf(site) ?? []);
    } catch (error) {
      log(`Finding a definition in ${textDocument.uri} failed: ${messageOf(error)}`);
      return [];
    }
  });
  // The references to the id at a position, in the scripts that hold the
  // file, with the blocks that have it, if the editor asks for them.
  connection.onReferences(async ({ textDocument, position, context }): Promise<Location[]> => {
    const document = documents.get(textDocument.uri);
    if (document === undefined) {
      return [];
    }
    try {
      const file = fileURLToPath(textDocument.uri);
      const language = await checker.languageOf(dirname(file));
      const at = language.idAt(document.getText(), { line: position.line, column: position.character });
      if (at === undefined) {
        return [];
      }
      const { blocks, references } = await checker.idsOf(file);
      const named = blocks.filter(({ id }) => id === at.id);
      // The blocks the id is: its own, or those it refers to, by their types,
      // so that a block of another type with the same id isn't one of them.
      const meant = at.reference
        ? (await checker.definitionsOf(file)).filter(({ id }) => id === at.id).map(({ type }) => type)
        : [];
      const targets = named.filter(({ type }) => type === at.type || meant.includes(type ?? ''));
      const types = new Set(targets.map(({ type }) => type));
      const sites = [
        ...(context.includeDeclaration ? (targets.length > 0 ? targets : named) : []),
        ...references.filter(
          ({ id, type }) => id === at.id && (types.size === 0 || type === undefined || types.has(type)),
        ),
      ];
      return sites.flatMap((site) => locationOf(site) ?? []);
    } catch (error) {
      log(`Finding references in ${textDocument.uri} failed: ${messageOf(error)}`);
      return [];
    }
  });
  // The files that imports and file placeholders name, as links.
  connection.onDocumentLinks(async ({ textDocument }): Promise<DocumentLink[]> => {
    const document = documents.get(textDocument.uri);
    if (document === undefined) {
      return [];
    }
    try {
      const file = fileURLToPath(textDocument.uri);
      const language = await checker.languageOf(dirname(file));
      return language.linksOf(document.getText()).map(({ path, line, start, end }) => ({
        range: { start: { line, character: start }, end: { line, character: end } },
        target: pathToFileURL(resolve(dirname(file), path)).href,
      }));
    } catch (error) {
      log(`Linking ${textDocument.uri} failed: ${messageOf(error)}`);
      return [];
    }
  });
  // The words that the grammar reads wrong, with what they are.
  connection.languages.semanticTokens.on(async ({ textDocument }) => {
    const builder = new SemanticTokensBuilder();
    const document = documents.get(textDocument.uri);
    if (document === undefined) {
      return builder.build();
    }
    try {
      const language = await checker.languageOf(dirname(fileURLToPath(textDocument.uri)));
      const tokens = language.semanticTokens(document.getText()).sort((a, b) => a.line - b.line || a.start - b.start);
      for (const { line, start, length, type } of tokens) {
        builder.push(line, start, length, SEMANTIC_TOKEN_TYPES.indexOf(type), 0);
      }
    } catch (error) {
      log(`Reading the tokens of ${textDocument.uri} failed: ${messageOf(error)}`);
    }
    return builder.build();
  });
  // The fixes the DSL suggests for the problems at a range.
  connection.onCodeAction(({ context }) => codeActionsOf(context.diagnostics));
  // The blocks of a file, for the editor's outline and breadcrumbs, from the
  // manifests of the distribution that checks the file's scripts.
  connection.onDocumentSymbol(async ({ textDocument }): Promise<DocumentSymbol[]> => {
    const document = documents.get(textDocument.uri);
    if (document === undefined) {
      return [];
    }
    try {
      const language = await checker.languageOf(dirname(fileURLToPath(textDocument.uri)));
      return language.symbols(document.getText()).map(documentSymbolOf);
    } catch (error) {
      log(`Outlining ${textDocument.uri} failed: ${messageOf(error)}`);
      return [];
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
