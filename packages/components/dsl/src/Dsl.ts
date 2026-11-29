import { dirname, join } from 'node:path';
import type { ExpressionEngines, Schema, ServiceModelNode } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import { Bundler } from './Bundler';
import type { Bundle } from './Bundler';
import { decodeDataUrl, isDataUrl } from './DataUrl';
import { parseData } from './Files';
import { FilePlaceholder, ListValue, NodeKind, ObjectValue } from './Node';
import type { AttributeValue, Node } from './Node';
import { ParserLoader, ParserLoaderException } from './ParserLoader';
import type { SourceReader } from './ParserLoader';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { InvalidExpressionException, Tokenizer, TokenType, UnexpectedTokenException } from './Tokenizer';
import { Diagnostic, filePathProblem, Validator } from './Validator';

export type DslOptions = {
  /** Reads a script file, so a script can also come from memory (DSL-083). */
  read: SourceReader;
  /** The manifests of the distribution's components (DSL-021). */
  manifests: readonly Manifest[];
  engines: ExpressionEngines;
  /** The type of a script's root block (DSL-072). */
  rootType: string;
  /**
   * The type of the root block of a file that `process` can attach to a
   * script, such as a test file's `TestSuite`: a block of that type is then
   * checked as a block of the script's root, with the script's definitions
   * and `Config`, as an imported block is. The root type accepts one only
   * when it is attached, never written in the script itself.
   */
  attachType?: string;
  /**
   * The shape of what the distribution gives as `process`, an object schema
   * (CORE-045), against which what expressions read of it is checked
   * (DSL-130). Undefined for a distribution that gives none, whose `process`
   * has no properties.
   */
  process?: Schema | undefined;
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
  /**
   * Files whose root blocks, of the type `attachType`, are added to the
   * script's root before it is checked, such as test files. Each is read as
   * a main file, whose imports are relative to it.
   */
  attach?: readonly string[];
};

export type FilesResult = {
  /**
   * The problems that stopped the script from being loaded, such as a syntax
   * error or an import that is missing. `files` is then empty.
   */
  diagnostics: Diagnostic[];
  /**
   * The main file, then every file it imports, at any depth, in the order
   * they are imported, each once, by its path as the imports lead to it.
   */
  files: string[];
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

// The manifests, with the root type also declaring a child of the attached
// type, whose name is the type's: copies of the manifests that change, so
// that those the distribution holds stay as they are.
function attaching(manifests: readonly Manifest[], rootType: string, attachType: string): Manifest[] {
  return manifests.map((manifest) => {
    if (!Object.hasOwn(manifest.types, rootType)) {
      return manifest;
    }
    const copy = structuredClone(manifest);
    const root = copy.types[rootType];
    if (root !== undefined) {
      root.schema.properties = {
        ...root.schema.properties,
        [attachType]: { 'x-tessere': { component: { type: attachType } } },
      };
    }
    return copy;
  });
}

/** Turns a script into a service model, for one distribution. */
export class Dsl {
  private readonly read: DslOptions['read'];
  private readonly engines: ExpressionEngines;
  private readonly rootType: string;
  private readonly attachType: string | undefined;

  private readonly loader: ParserLoader;
  private readonly validator: Validator;
  private readonly builder: ServiceModelBuilder;

  constructor({ read, manifests, engines, rootType, attachType, process }: DslOptions) {
    this.read = read;
    this.engines = engines;
    this.rootType = rootType;
    this.attachType = attachType;
    const types = attachType === undefined ? manifests : attaching(manifests, rootType, attachType);
    this.loader = new ParserLoader(read, engines);
    this.validator = new Validator(types, engines, rootType, process);
    this.builder = new ServiceModelBuilder(types, engines.default);
  }

  /** @param path The script's main file. */
  async process(path: string, options: ProcessOptions = {}): Promise<DslResult> {
    const projectRoot = options.projectRoot ?? dirname(path);
    let nodes;
    const attached: Node[] = [];
    try {
      nodes = await this.loader.load(path, { projectRoot });
      for (const file of options.attach ?? []) {
        attached.push(...(await this.loader.load(file, { projectRoot })));
      }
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
    const diagnostics = this.attach(root, attached);
    diagnostics.push(
      ...this.validator.validate(root, { projectRoot }),
      ...(await this.checkFiles(root, path, projectRoot)),
    );
    const failed = diagnostics.some(({ severity }) => severity === 'error');
    return { diagnostics, model: failed ? null : this.builder.build(root) };
  }

  /**
   * Whether a file is a main file, whose block is of the root type (DSL-072),
   * rather than a file of blocks for a script to import (DSL-081). Only its
   * first block's name is read, so a main file with a mistake further on is
   * still one. A file that can't be read is not one.
   */
  async isMainFile(path: string): Promise<boolean> {
    let source: string;
    try {
      source = await this.read(path);
    } catch {
      return false;
    }
    // The tokenizer skips spaces and comments, but not the ends of lines.
    const tokenizer = new Tokenizer(source);
    let token = tokenizer.peek();
    while (token.type === TokenType.NEW_LINE) {
      tokenizer.advance(token);
      token = tokenizer.peek();
    }
    return token.type === TokenType.IDENTIFIER && token.value === this.rootType;
  }

  /**
   * The files a script is made of: its main file and those it imports, at
   * any depth (DSL-080). The script is loaded, but not checked.
   *
   * @param path The script's main file.
   */
  async files(path: string, options: ProcessOptions = {}): Promise<FilesResult> {
    let nodes;
    try {
      nodes = await this.loader.load(path, { projectRoot: options.projectRoot ?? dirname(path) });
    } catch (error) {
      if (error instanceof ParserLoaderException) {
        return { diagnostics: [toDiagnostic(error)], files: [] };
      }
      throw error;
    }
    // An imported file holds at least one block (DSL-081), so each file is
    // the file of a block.
    const files = new Set<string>();
    const visit = (node: Node): void => {
      const file = node.location?.file ?? null;
      if (file !== null) {
        files.add(file);
      }
      node.children.forEach(visit);
    };
    nodes.forEach(visit);
    return { diagnostics: [], files: [...files] };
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

  // Adds the root blocks of the attached files to the script's root. A block
  // of the attached type that the script writes itself is reported, since
  // the root type accepts one only from a file of its own, and so is an
  // attached file whose root block is of another type.
  private attach(root: Node, attached: readonly Node[]): Diagnostic[] {
    const type = this.attachType;
    if (type === undefined) {
      return attached.map(
        (node) =>
          new Diagnostic('error', 'DSL_NOT_ALLOWED', `${node.name} cannot be attached to a script here`, node.location),
      );
    }
    const diagnostics = root.children
      .filter((child) => child.kind === NodeKind.Instance && child.name === type)
      .map(
        (child) =>
          new Diagnostic(
            'error',
            'DSL_NOT_ALLOWED',
            `A ${type} is written in a file of its own, such as index.test.tess, not in the script`,
            child.location,
          ),
      );
    for (const node of attached) {
      if (node.name !== type) {
        diagnostics.push(
          new Diagnostic(
            'error',
            'DSL_UNKNOWN_TYPE',
            `The root block of ${node.location?.file ?? 'the file'} must be ${type}, not ${node.name}`,
            node.location,
          ),
        );
        continue;
      }
      root.children.push(node);
    }
    return diagnostics;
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
