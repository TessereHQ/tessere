import { dirname, join } from 'node:path';
import type { ExpressionEngines, ServiceModelNode } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { parseData } from './Files';
import { FilePlaceholder, ListValue, ObjectValue } from './Node';
import type { AttributeValue, Node } from './Node';
import { ParserLoader, ParserLoaderException } from './ParserLoader';
import type { SourceReader } from './ParserLoader';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { InvalidExpressionException, UnexpectedTokenException } from './Tokenizer';
import { Diagnostic, filePathProblem, Validator } from './Validator';

export type DslOptions = {
  /** Reads a script file, so a script can also come from memory (DSL-083). */
  read: SourceReader;
  /** The manifests of the distribution's components (DSL-021). */
  manifests: readonly Manifest[];
  engines: ExpressionEngines;
  /** The type of a script's root block (DSL-072). */
  rootType: string;
};

export type DslResult = {
  diagnostics: Diagnostic[];
  /** The service model, or null if there are any errors (DSL-022). */
  model: ServiceModelNode | null;
};

function toDiagnostic(error: ParserLoaderException): Diagnostic {
  const { cause, reason, file, importChain } = error;
  if (cause instanceof UnexpectedTokenException) {
    const { line, cursor: column } = cause.getToken();
    return new Diagnostic(
      'error',
      cause instanceof InvalidExpressionException ? 'DSL_INVALID_EXPRESSION' : 'DSL_SYNTAX',
      cause.reason,
      { file, importChain, line, column },
    );
  }
  return new Diagnostic('error', 'DSL_IMPORT', reason, {
    file,
    importChain,
    line: 0,
    column: 0,
  });
}

// The file placeholders of a block and the blocks inside it.
function filesOf(node: Node, found: FilePlaceholder[] = []): FilePlaceholder[] {
  const visit = (value: AttributeValue): void => {
    if (value instanceof FilePlaceholder) {
      found.push(value);
    } else if (value instanceof ListValue) {
      value.items.forEach(visit);
    } else if (value instanceof ObjectValue) {
      value.entries.forEach(({ value: entry }) => {
        visit(entry);
      });
    }
  };
  node.attributes.forEach(({ value }) => {
    visit(value);
  });
  node.children.forEach((child) => filesOf(child, found));
  return found;
}

/** Turns a script into a service model, for one distribution. */
export class Dsl {
  private readonly read: DslOptions['read'];

  private readonly loader: ParserLoader;
  private readonly validator: Validator;
  private readonly builder: ServiceModelBuilder;

  constructor({ read, manifests, engines, rootType }: DslOptions) {
    this.read = read;
    this.loader = new ParserLoader(read, engines);
    this.validator = new Validator(manifests, engines, rootType);
    this.builder = new ServiceModelBuilder(manifests, engines.default);
  }

  /** @param path The script's main file. */
  async process(path: string): Promise<DslResult> {
    let nodes;
    try {
      nodes = await this.loader.load(path);
    } catch (error) {
      if (error instanceof ParserLoaderException) {
        return { diagnostics: [toDiagnostic(error)], model: null };
      }
      throw error;
    }

    const [root] = nodes;
    if (root === undefined) {
      throw new Error('A loaded script always has a root block');
    }
    const diagnostics = [...this.validator.validate(root), ...(await this.checkFiles(root, path))];
    const failed = diagnostics.some(({ severity }) => severity === 'error');
    return { diagnostics, model: failed ? null : this.builder.build(root) };
  }

  // The files that `%file(...)%`, `%json(...)%` and `%yaml(...)%` read belong
  // to the project, unlike its environment: a file that cannot be read, or
  // that does not hold the data it is read as, is an error of the script.
  private async checkFiles(root: Node, script: string): Promise<Diagnostic[]> {
    const diagnostics: Diagnostic[] = [];
    for (const placeholder of filesOf(root)) {
      if (filePathProblem(placeholder.path) !== undefined) {
        continue;
      }
      const location = placeholder.location ?? { file: script, importChain: [], line: 0, column: 0 };
      let text: string;
      try {
        text = await this.read(join(dirname(location.file ?? script), placeholder.path));
      } catch {
        diagnostics.push(
          new Diagnostic('error', 'DSL_FILE_NOT_FOUND', `The file '${placeholder.path}' cannot be read`, location),
        );
        continue;
      }
      const { source } = placeholder;
      if (source === 'file') {
        continue;
      }
      try {
        parseData(source, text);
      } catch (error) {
        const message = `The file '${placeholder.path}' is not valid ${source.toUpperCase()}: ${(error as Error).message}`;
        diagnostics.push(new Diagnostic('error', 'DSL_INVALID_FILE', message, location));
      }
    }
    return diagnostics;
  }
}
