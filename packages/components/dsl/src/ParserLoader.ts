import { dirname, isAbsolute, join, normalize } from 'node:path';
import type { ExpressionEngines } from '@tessere/core';
import { isInside } from './Files';
import { NodeKind } from './Node';
import type { Node } from './Node';
import { Parser } from './Parser';
import { UnexpectedTokenException } from './Tokenizer';

export type SourceReader = (path: string) => Promise<string>;

export type LoadOptions = {
  /**
   * The directory that imports may not leave (DSL-123). Defaults to the
   * directory of the main file.
   */
  projectRoot?: string;
};

/** A problem loading a script, naming the file it occurred in. */
export class ParserLoaderException extends Error {
  /**
   * @param importChain The files that led to `file`, nearest importer first.
   */
  constructor(
    public readonly reason: string,
    public readonly file: string,
    public readonly importChain: readonly string[] = [],
    options?: ErrorOptions,
  ) {
    const imports = importChain.map((path) => `\n  imported from ${path}`);
    super(`${file}: ${reason}${imports.join('')}`, options);
    this.name = 'ParserLoaderException';
  }
}

/** Loads a script and its imports into one AST, using a parser per file. */
export class ParserLoader {
  /**
   * @param engines When given, each expression is checked by its engine.
   */
  constructor(
    private readonly read: SourceReader,
    private readonly engines?: ExpressionEngines,
  ) {}

  async load(path: string, options: LoadOptions = {}): Promise<Node[]> {
    const file = normalize(path);
    const nodes = await this.parseFile(file, []);
    if (nodes.length !== 1) {
      throw new ParserLoaderException('The main file must contain exactly one root block', file);
    }
    await this.resolveImports(nodes, file, [], options.projectRoot ?? dirname(file));
    return nodes;
  }

  private async parseFile(file: string, importChain: readonly string[]): Promise<Node[]> {
    let source: string;
    try {
      source = await this.read(file);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ParserLoaderException(`Cannot read file: ${reason}`, file, importChain, {
        cause: error,
      });
    }
    try {
      return new Parser(source, this.engines, { file, importChain }).parse();
    } catch (error) {
      if (error instanceof UnexpectedTokenException) {
        throw new ParserLoaderException(error.message, file, importChain, {
          cause: error,
        });
      }
      throw error;
    }
  }

  // Replaces every import below `nodes` with the blocks of the imported file.
  private async resolveImports(
    nodes: Node[],
    file: string,
    importChain: readonly string[],
    root: string,
  ): Promise<void> {
    for (const node of nodes) {
      const children: Node[] = [];
      for (const child of node.children) {
        if (child.kind === NodeKind.Import) {
          children.push(...(await this.loadImport(child.path ?? '', file, importChain, root)));
        } else {
          await this.resolveImports([child], file, importChain, root);
          children.push(child);
        }
      }
      node.children = children;
    }
  }

  private async loadImport(
    path: string,
    importer: string,
    importerChain: readonly string[],
    root: string,
  ): Promise<Node[]> {
    if (isAbsolute(path)) {
      throw new ParserLoaderException(`Import path must be relative: ${path}`, importer, importerChain);
    }
    const file = join(dirname(importer), path);
    if (!isInside(file, root)) {
      throw new ParserLoaderException(`Import path is outside the project root: ${path}`, importer, importerChain);
    }
    const importChain = [importer, ...importerChain];
    if (importChain.includes(file)) {
      throw new ParserLoaderException('Circular import', file, importChain);
    }
    const nodes = await this.parseFile(file, importChain);
    if (nodes.length === 0) {
      throw new ParserLoaderException('Imported file contains no blocks', file, importChain);
    }
    await this.resolveImports(nodes, file, importChain, root);
    return nodes;
  }
}
