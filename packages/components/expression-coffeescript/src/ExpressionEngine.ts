import { ExpressionError } from '@tessere/core';
import type {
  ExpressionCheck,
  ExpressionDiagnostic,
  ExpressionScan,
  IExpressionEngine,
  IResolver,
} from '@tessere/core';
import { ExpressionEngine as JavaScriptEngine, HELPER_NAMES } from '@tessere/expression-javascript';
import { translate } from './Translator';

/**
 * Pours CoffeeScript: compiles it to JavaScript, which the JavaScript engine
 * then checks and evaluates (EXCS-001), with the same names, helpers and
 * limits.
 */
export class ExpressionEngine implements IExpressionEngine {
  // CoffeeScript seldom needs braces, while its comments, `//` operator and
  // multi-line strings would confuse a scan for JavaScript (EXCS-004).
  readonly scan: ExpressionScan = 'text';

  private readonly javascript = new JavaScriptEngine({ compiled: true });

  check(source: string, scope?: readonly string[]): ExpressionCheck {
    const translation = translate(source, [...HELPER_NAMES, ...(scope ?? [])]);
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
    const translation = translate(source, [...HELPER_NAMES, ...scope]);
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
