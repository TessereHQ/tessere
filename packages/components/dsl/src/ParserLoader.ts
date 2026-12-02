import { dirname, isAbsolute, join, normalize } from 'node:path';
import { Diagnostic } from './Diagnostics';
import { isInside } from './Files';
import { NodeKind } from './Node';
import type { Node, SourceLocation } from './Node';
import { Parser } from './Parser';
import type { ParseResult } from './Parser';
import type { ExpressionScans } from './Tokenizer';

export type SourceReader = (path: string) => Promise<string>;

export type LoadOptions = {
  /**
   * The directory that imports may not leave (DSL-123). Defaults to the
   * directory of the main file.
   */
  projectRoot?: string;
};

/** A script, as far as it can be loaded. */
export type LoadResult = {
  /**
   * The root block of its main file, with the blocks of its imports in place
   * of each import. Undefined when the main file can't be read, or holds no
   * block that can be read.
   */
  readonly root: Node | undefined;
  /** The problems of its files: their syntax errors, and the imports that failed. */
  readonly diagnostics: readonly Diagnostic[];
};

/**
 * Loads a script and its imports into one AST, using a parser per file. It
 * loads what it can (DSL-101): a file with a syntax error gives the blocks
 * that can be read, and an import that fails is reported where it is
 * written and left out, its block marked incomplete.
 */
export class ParserLoader {
  /**
   * @param engines How each engine's expressions are scanned for their end
   *   (DSL-090).
   */
  constructor(
    private readonly read: SourceReader,
    private readonly engines?: ExpressionScans,
  ) {}

  async load(path: string, options: LoadOptions = {}): Promise<LoadResult> {
    const file = normalize(path);
    const diagnostics: Diagnostic[] = [];
    const start: SourceLocation = { file, importChain: [], line: 0, column: 0 };
    const parsed = await this.parseFile(file, [], start, diagnostics);
    const [root, second] = parsed?.nodes ?? [];
    if (parsed !== undefined && (second !== undefined || (root === undefined && !parsed.incomplete))) {
      diagnostics.push(
        new Diagnostic(
          'error',
          'DSL_IMPORT',
          'The main file must contain exactly one root block',
          second?.location ?? start,
        ),
      );
    }
    if (root !== undefined) {
      await this.resolveImports([root], file, [], options.projectRoot ?? dirname(file), diagnostics);
    }
    return { root, diagnostics };
  }

  // The blocks of a file and its syntax errors, or undefined, reported at
  // `at`, if it can't be read.
  private async parseFile(
    file: string,
    importChain: readonly string[],
    at: SourceLocation,
    diagnostics: Diagnostic[],
  ): Promise<ParseResult | undefined> {
    let source: string;
    try {
      source = await this.read(file);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      diagnostics.push(new Diagnostic('error', 'DSL_IMPORT', `Cannot read file: ${reason}`, at));
      return undefined;
    }
    const parsed = new Parser(source, this.engines, { file, importChain }).parseAll();
    diagnostics.push(...parsed.diagnostics);
    return parsed;
  }

  // Replaces every import below `nodes` with the blocks of the imported file.
  // A block an import of which fails, or lacks a block it couldn't read, is
  // incomplete.
  private async resolveImports(
    nodes: Node[],
    file: string,
    importChain: readonly string[],
    root: string,
    diagnostics: Diagnostic[],
  ): Promise<void> {
    for (const node of nodes) {
      const children: Node[] = [];
      for (const child of node.children) {
        if (child.kind !== NodeKind.Import) {
          await this.resolveImports([child], file, importChain, root, diagnostics);
          children.push(child);
          continue;
        }
        const imported = await this.loadImport(child, file, importChain, root, diagnostics);
        if (imported === undefined || imported.incomplete) {
          node.incomplete = true;
        }
        children.push(...(imported?.nodes ?? []));
      }
      node.children = children;
    }
  }

  // The blocks of an imported file, its own imports in place, or undefined,
  // reported at the import, if it can't be imported.
  private async loadImport(
    node: Node,
    importer: string,
    importerChain: readonly string[],
    root: string,
    diagnostics: Diagnostic[],
  ): Promise<ParseResult | undefined> {
    const path = node.path ?? '';
    const at = node.location ?? { file: importer, importChain: importerChain, line: 0, column: 0 };
    const file = join(dirname(importer), path);
    const importChain = [importer, ...importerChain];
    let reason: string | undefined;
    if (isAbsolute(path)) {
      reason = `Import path must be relative: ${path}`;
    } else if (!isInside(file, root)) {
      reason = `Import path is outside the project root: ${path}`;
    } else if (importChain.includes(file)) {
      reason = `Circular import: ${path} imports this file, directly or through others`;
    }
    const parsed = reason === undefined ? await this.parseFile(file, importChain, at, diagnostics) : undefined;
    // A file whose blocks can't be read gives its syntax errors instead.
    if (parsed?.nodes.length === 0 && !parsed.incomplete) {
      reason = `Imported file contains no blocks: ${path}`;
    }
    if (reason !== undefined) {
      diagnostics.push(new Diagnostic('error', 'DSL_IMPORT', reason, at));
    }
    if (parsed === undefined || parsed.nodes.length === 0) {
      return undefined;
    }
    await this.resolveImports(parsed.nodes, file, importChain, root, diagnostics);
    return parsed;
  }
}
