import { dirname, join } from 'node:path';
import type { ExpressionEngines, ServiceModelNode } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Bundler } from './Bundler';
import type { Bundle } from './Bundler';
import { decodeDataUrl, isDataUrl } from './DataUrl';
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

export type ProcessOptions = {
  /**
   * The directory that imports and the paths of files may not leave
   * (DSL-123). Defaults to the directory of the main file.
   */
  projectRoot?: string;
};

export type BundleResult = {
  diagnostics: Diagnostic[];
  /** The script as one file, or null if there are any errors (DSL-125). */
  bundle: Bundle | null;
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
  private readonly engines: ExpressionEngines;

  private readonly loader: ParserLoader;
  private readonly validator: Validator;
  private readonly builder: ServiceModelBuilder;

  constructor({ read, manifests, engines, rootType }: DslOptions) {
    this.read = read;
    this.engines = engines;
    this.loader = new ParserLoader(read, engines);
    this.validator = new Validator(manifests, engines, rootType);
    this.builder = new ServiceModelBuilder(manifests, engines.default);
  }

  /** @param path The script's main file. */
  async process(path: string, options: ProcessOptions = {}): Promise<DslResult> {
    const projectRoot = options.projectRoot ?? dirname(path);
    let nodes;
    try {
      nodes = await this.loader.load(path, { projectRoot });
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
    const diagnostics = [
      ...this.validator.validate(root, { projectRoot }),
      ...(await this.checkFiles(root, path, projectRoot)),
    ];
    const failed = diagnostics.some(({ severity }) => severity === 'error');
    return { diagnostics, model: failed ? null : this.builder.build(root) };
  }

  /**
   * Validates a script and, if it has no errors, bundles it into one file
   * (DSL-125): its imports spliced in, and the files it reads embedded as
   * data URLs.
   *
   * @param path The script's main file.
   */
  async bundle(path: string, options: ProcessOptions = {}): Promise<BundleResult> {
    const projectRoot = options.projectRoot ?? dirname(path);
    const { diagnostics, model } = await this.process(path, { projectRoot });
    if (model === null) {
      return { diagnostics, bundle: null };
    }
    const bundle = await new Bundler(this.read, this.engines).bundle(path, projectRoot);
    return { diagnostics, bundle };
  }

  // The files that `%file(...)%`, `%json(...)%` and `%yaml(...)%` read belong
  // to the project, unlike its environment: a file that cannot be read, or
  // that does not hold the data it is read as, is an error of the script.
  private async checkFiles(root: Node, script: string, projectRoot: string): Promise<Diagnostic[]> {
    const diagnostics: Diagnostic[] = [];
    for (const placeholder of filesOf(root)) {
      const location = placeholder.location ?? { file: script, importChain: [], line: 0, column: 0 };
      if (filePathProblem(placeholder.path, location.file ?? script, projectRoot) !== undefined) {
        continue;
      }
      let text: string;
      try {
        text = isDataUrl(placeholder.path)
          ? decodeDataUrl(placeholder.path)
          : await this.read(join(dirname(location.file ?? script), placeholder.path));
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
