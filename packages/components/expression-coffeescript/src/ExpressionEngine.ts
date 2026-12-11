import { ExpressionError } from '@tessere/core';
import type {
  ExpressionCheck,
  ExpressionDiagnostic,
  ExpressionScan,
  IExpressionEngine,
  IResolver,
  UtilDescription,
} from '@tessere/core';
import type { ExpressionEngine as JavaScriptEngine } from '@tessere/expression-javascript';
import { translate } from './Translator';

function isJavaScriptEngine(value: unknown): value is JavaScriptEngine {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { compiled, names } = value as Partial<JavaScriptEngine>;
  return typeof compiled === 'function' && Array.isArray(names);
}

/**
 * Pours CoffeeScript: compiles it to JavaScript, which the JavaScript engine
 * it is given then checks and evaluates (EXCS-001), with the same names,
 * helpers and limits.
 */
export class ExpressionEngine implements IExpressionEngine {
  // CoffeeScript seldom needs braces, while its comments, `//` operator and
  // multi-line strings would confuse a scan for JavaScript (EXCS-004).
  readonly scan: ExpressionScan = 'text';

  // The JavaScript engine in its mode for compiled code (EXJS-005), with the
  // helpers mounted on it.
  private readonly javascript: JavaScriptEngine;

  /**
   * @param javascript The distribution's JavaScript engine, which checks and
   *   evaluates what CoffeeScript compiles to, with its helpers and its
   *   limits: in `services.yaml`, `args: ['@JavaScriptExpressions']`.
   * @throws Error if it isn't `@tessere/expression-javascript`'s engine.
   */
  constructor(javascript: JavaScriptEngine) {
    if (!isJavaScriptEngine(javascript)) {
      throw new Error(
        "The CoffeeScript engine runs on the JavaScript engine of @tessere/expression-javascript: give it as its argument, as args: ['@JavaScriptExpressions']",
      );
    }
    this.javascript = javascript.compiled();
  }

  /** What its expressions find on `util`: the JavaScript engine's helpers (CORE-051). */
  get util(): UtilDescription {
    return this.javascript.util;
  }

  check(source: string, scope?: readonly string[]): ExpressionCheck {
    const translation = translate(source, [...this.javascript.names, ...(scope ?? [])]);
    if ('error' in translation) {
      return {
        errors: [translation.error],
        warnings: [],
        reads: [],
        readsComplete: false,
        deterministic: true,
      };
    }
    const result = this.javascript.check(translation.javascript, scope);
    const original = (diagnostic: ExpressionDiagnostic): ExpressionDiagnostic => ({
      ...diagnostic,
      ...translation.original(diagnostic),
    });
    return { ...result, errors: result.errors.map(original), warnings: result.warnings.map(original) };
  }

  compile(source: string, scope: readonly string[]): IResolver {
    const translation = translate(source, [...this.javascript.names, ...scope]);
    if ('error' in translation) {
      const { message, line, column } = translation.error;
      throw new ExpressionError(message, line, column);
    }
    try {
      return this.javascript.compile(translation.javascript, scope);
    } catch (error) {
      if (!(error instanceof ExpressionError) || error.line === undefined || error.column === undefined) {
        throw error;
      }
      const { line, column } = translation.original({ line: error.line, column: error.column });
      throw new ExpressionError(error.message, line, column);
    }
  }
}
