import type { ExpressionEngines, ServiceModelNode } from '@tessere/core';
import type { Manifest } from './Manifest';
import { ParserLoader, ParserLoaderException } from './ParserLoader';
import type { SourceReader } from './ParserLoader';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import {
  InvalidExpressionException,
  UnexpectedTokenException,
} from './Tokenizer';
import { Diagnostic, Validator } from './Validator';

export interface DslOptions {
  /** Reads a script file, so a script can also come from memory (DSL-083). */
  read: SourceReader;
  /** The manifests of the distribution's components (DSL-021). */
  manifests: readonly Manifest[];
  engines: ExpressionEngines;
  /** The type of a script's root block (DSL-072). */
  rootType: string;
}

export interface DslResult {
  diagnostics: Diagnostic[];
  /** The service model, or null if there are any errors (DSL-022). */
  model: ServiceModelNode | null;
}

function toDiagnostic(error: ParserLoaderException): Diagnostic {
  const { cause, reason, file, importChain } = error;
  if (cause instanceof UnexpectedTokenException) {
    const { line, cursor: column } = cause.getToken();
    return new Diagnostic(
      'error',
      cause instanceof InvalidExpressionException
        ? 'DSL_INVALID_EXPRESSION'
        : 'DSL_SYNTAX',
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

/** Turns a script into a service model, for one distribution. */
export class Dsl {
  private readonly loader: ParserLoader;
  private readonly validator: Validator;
  private readonly builder: ServiceModelBuilder;

  constructor({ read, manifests, engines, rootType }: DslOptions) {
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
    const diagnostics = this.validator.validate(root);
    const failed = diagnostics.some(({ severity }) => severity === 'error');
    return { diagnostics, model: failed ? null : this.builder.build(root) };
  }
}
