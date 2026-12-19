import { DomainError } from './Error';
import type { IResolver } from './Resolver';
import type { Util, UtilDescription } from './Util';

/**
 * How the DSL finds the closing `}}` of an expression for this engine:
 * - `code`: skips strings, comments and balanced braces, as in JavaScript.
 * - `text`: counts only `{{` and `}}`, and treats everything else as text.
 */
export type ExpressionScan = 'code' | 'text';

/** A position is zero-based and relative to the expression's source. */
export type ExpressionDiagnostic = {
  message: string;
  line: number;
  column: number;
};

export type ExpressionCheck = {
  errors: ExpressionDiagnostic[];
  warnings: ExpressionDiagnostic[];
  /**
   * What the expression reads from its context, as dotted paths such as
   * `config.key_a`. A path stops at the first part only known at run time.
   */
  reads: string[];
  /** False when the engine cannot tell everything the expression reads. */
  readsComplete: boolean;
  /** False when the same context can give a different result on each run. */
  deterministic: boolean;
};

/** An expression language. */
export interface IExpressionEngine {
  readonly scan: ExpressionScan;

  /**
   * Reports problems with an expression, without evaluating it.
   *
   * @param scope The names the expression can read from its context, when
   *   known, so that a declaration that hides one is reported (DSL-110).
   */
  check(source: string, scope?: readonly string[]): ExpressionCheck;

  /**
   * Compiles an expression once, to evaluate as often as needed.
   *
   * @param scope The names the expression can read from its context.
   * @throws ExpressionError if the expression is invalid.
   */
  compile(source: string, scope: readonly string[]): IResolver;

  /**
   * This engine, with the helpers that a distribution mounts on it, which
   * its expressions find on `util` (CORE-051). The runtime gives every
   * engine that implements it Tessere's own helpers too, as `std`
   * (CORE-053). An engine without it takes none. `mountUtil` gives what to
   * offer them.
   *
   * @throws Error if the helpers can't be mounted, such as an async function.
   */
  withUtil?(util: Util): IExpressionEngine;

  /**
   * What its expressions find on `util`, for a tool that checks them without
   * the helpers, such as an editor: empty for an engine that takes helpers
   * and has none. Undefined for an engine that takes none.
   */
  readonly util?: UtilDescription | undefined;
}

/** The engines of a distribution, by the indicator that selects them. */
export type ExpressionEngines = {
  /** The indicator of the engine used when an expression names none. */
  default: string;
  engines: Readonly<Record<string, IExpressionEngine>>;
};

export class ExpressionError extends DomainError {
  constructor(
    message: string,
    public readonly line?: number,
    public readonly column?: number,
  ) {
    super(message);
    this.name = 'ExpressionError';
  }
}
