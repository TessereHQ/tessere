import type { ExpressionScan, IExpressionEngine, Schema, UtilDescription } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import type { DslOptions } from './Dsl';
import type { SourceReader } from './ParserLoader';

/**
 * The version of the format of a distribution's export that this package
 * reads, and that a distribution writes. Adding a field doesn't change it;
 * removing one, or changing what one means, does.
 */
export const EXPORT_FORMAT = 1;

/** A package of a distribution, by its npm name, with its version if known. */
export type ExportedPackage = {
  readonly package: string;
  readonly version?: string | undefined;
};

/**
 * A component package of a distribution, with its manifest, without the
 * types that the distribution excludes (CORE-022).
 */
export type ExportedComponent = ExportedPackage & {
  readonly manifest: Manifest;
};

/** An expression engine: its package, and how its expressions are scanned for their end. */
export type ExportedEngine = ExportedPackage & {
  readonly scan: ExpressionScan;
  /**
   * What its expressions find on `util`: the helpers that the distribution
   * mounts on it, without their code (CORE-051). Empty for an engine that
   * takes helpers and has none; undefined for one that takes none, and in
   * the export of a distribution of before helpers were mounted.
   */
  readonly util?: UtilDescription | undefined;
};

/**
 * What a distribution exports for the tools that check its scripts without
 * running it, such as an editor (DIST-005): what the DSL needs to check a
 * script against the distribution, as data. `tessere export components
 * --json` prints it, and `readExport` reads it.
 */
export type DistributionExport = {
  /** The version of the export's format, `EXPORT_FORMAT` when it was written. */
  readonly format: number;
  /** The distribution's name and version (DIST-004). */
  readonly distribution: { readonly name: string; readonly version: string };
  /** The version of `@tessere/dsl` that the distribution checks scripts with. */
  readonly dsl: string;
  /** The type of a script's root block (DSL-072). */
  readonly root: string;
  /** The type of a test file's root block. Undefined for a distribution without tests. */
  readonly testRoot?: string | undefined;
  /** The component packages, in the order the service definition lists them. */
  readonly components: readonly ExportedComponent[];
  readonly expressions: {
    /** The selector of the engine that an expression without one uses. */
    readonly default: string;
    /** The engines, by the selector that names them in a script (DSL-098). */
    readonly engines: Readonly<Record<string, ExportedEngine>>;
  };
  /**
   * The shape of what a script's `Config` reads as `process` (CORE-045).
   * Undefined for a distribution that gives none.
   */
  readonly process?: Schema | undefined;
};

/** Why an export can't be read: it isn't one, or it is of a newer format. */
export class ExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportError';
  }
}

const SCANS: readonly string[] = ['code', 'text'] satisfies ExpressionScan[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new ExportError(`The export's ${where} must be an object`);
  }
  return value;
}

function textOf(value: unknown, where: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new ExportError(`The export's ${where} must be a string that isn't empty`);
  }
  return value;
}

function optionalTextOf(value: unknown, where: string): string | undefined {
  return value === undefined ? undefined : textOf(value, where);
}

function packageOf(value: Record<string, unknown>, where: string): ExportedPackage {
  return {
    package: textOf(value.package, `${where}.package`),
    version: optionalTextOf(value.version, `${where}.version`),
  };
}

function componentOf(value: unknown, index: number): ExportedComponent {
  const where = `components[${index}]`;
  const component = recordOf(value, where);
  const manifest = recordOf(component.manifest, `${where}.manifest`);
  recordOf(manifest.types, `${where}.manifest.types`);
  return { ...packageOf(component, where), manifest: manifest as Manifest };
}

// An engine's scan, as a string. One that this version doesn't know, from a
// newer distribution, is read as code, the scan of most engines, so that
// what can be is still checked.
function engineOf(selector: string, value: unknown): ExportedEngine {
  const where = `expressions.engines.${selector}`;
  const engine = recordOf(value, where);
  const { scan } = engine;
  if (typeof scan !== 'string' || scan === '') {
    throw new ExportError(`The export's ${where}.scan must be a string that isn't empty, such as code or text`);
  }
  const { util } = engine;
  if (util !== undefined && !isRecord(util)) {
    throw new ExportError(`The export's ${where}.util must be an object, of the helpers by their names`);
  }
  return {
    ...packageOf(engine, where),
    scan: SCANS.includes(scan) ? (scan as ExpressionScan) : 'code',
    ...(util === undefined ? {} : { util: util as UtilDescription }),
  };
}

/**
 * Reads a distribution's export, as `JSON.parse` gives it, and checks its
 * shape. The manifests are taken as they are, since the distribution has
 * loaded them. Fields that this version doesn't know are left out, so that
 * a newer distribution's export can still be read, unless its format is
 * newer too.
 *
 * @throws ExportError if the value isn't an export, or is of a newer format
 *   than `EXPORT_FORMAT`.
 */
export function readExport(value: unknown): DistributionExport {
  if (!isRecord(value)) {
    throw new ExportError('The export must be an object, as tessere export components --json prints it');
  }
  const { format } = value;
  if (typeof format !== 'number' || !Number.isInteger(format) || format < 1) {
    throw new ExportError(
      "The export's format must be a whole number from 1: is it what tessere export components --json prints?",
    );
  }
  if (format > EXPORT_FORMAT) {
    throw new ExportError(
      `The export is of format ${format}, newer than the format ${EXPORT_FORMAT} that this version of @tessere/dsl reads: update the tool that reads it`,
    );
  }
  const distribution = recordOf(value.distribution, 'distribution');
  if (!Array.isArray(value.components)) {
    throw new ExportError("The export's components must be a list");
  }
  const expressions = recordOf(value.expressions, 'expressions');
  const engines = Object.entries(recordOf(expressions.engines, 'expressions.engines')).map(
    ([selector, engine]) => [selector, engineOf(selector, engine)] as const,
  );
  const fallback = textOf(expressions.default, 'expressions.default');
  if (!engines.some(([selector]) => selector === fallback)) {
    throw new ExportError(`The export's default engine, '${fallback}', is not one of its engines`);
  }
  const { process } = value;
  if (process !== undefined && !(isRecord(process) && process.type === 'object')) {
    throw new ExportError("The export's process must be an object schema");
  }
  return {
    format,
    distribution: {
      name: textOf(distribution.name, 'distribution.name'),
      version: textOf(distribution.version, 'distribution.version'),
    },
    dsl: textOf(value.dsl, 'dsl'),
    root: textOf(value.root, 'root'),
    testRoot: optionalTextOf(value.testRoot, 'testRoot'),
    components: (value.components as unknown[]).map(componentOf),
    expressions: { default: fallback, engines: Object.fromEntries(engines) },
    process: process as Schema | undefined,
  };
}

/** How the DSL is built for an export. */
export type ExportOptions = {
  /**
   * Whether the DSL checks test files, attached to a script, as `tessere
   * test` checks them, rather than scripts alone.
   */
  tests?: boolean;
};

/**
 * What `Dsl` takes to check scripts against an exported distribution, as
 * `tessere validate` checks them, or its test files with `tests`.
 *
 * @param engines An engine for each of the export's selectors, such as the
 *   standard engines for theirs.
 * @throws Error if an engine of the export is not given, or `tests` is asked
 *   of a distribution without tests.
 */
export function dslOptionsOf(
  exported: DistributionExport,
  engines: Readonly<Record<string, IExpressionEngine>>,
  read: SourceReader,
  options: ExportOptions = {},
): DslOptions {
  for (const selector of Object.keys(exported.expressions.engines)) {
    if (!Object.hasOwn(engines, selector)) {
      throw new Error(`No engine is given for the expressions of '${selector}'`);
    }
  }
  if (options.tests === true && exported.testRoot === undefined) {
    throw new Error(`The distribution ${exported.distribution.name} has no tests: its export names no testRoot`);
  }
  return {
    read,
    manifests: exported.components.map(({ manifest }) => manifest),
    engines: { default: exported.expressions.default, engines },
    rootType: exported.root,
    ...(options.tests === true && exported.testRoot !== undefined ? { attachType: exported.testRoot } : {}),
    ...(exported.process === undefined ? {} : { process: exported.process }),
  };
}
