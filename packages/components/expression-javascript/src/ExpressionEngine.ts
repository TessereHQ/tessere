import { transformFromAstSync } from '@babel/core';
import { ExpressionError } from '@tessere/core';
import type { ExpressionCheck, ExpressionContext, ExpressionScan, IExpressionEngine, IResolver } from '@tessere/core';
import { BLOCKED_PROPERTIES, KEY_GUARD, Rejection, analyze } from './Analyzer';
import type { Analysis, AnalyzeOptions } from './Analyzer';
import { BUILTIN_NAMES, BUILTIN_VALUES, isBuiltin } from './Builtins';

type CompiledExpression = (...args: unknown[]) => unknown;

function checkKey(key: unknown): unknown {
  const checked = typeof key === 'symbol' ? key : String(key);
  if (typeof checked === 'string' && BLOCKED_PROPERTIES.has(checked)) {
    throw new ExpressionError(`The property '${checked}' is not allowed`);
  }
  return checked;
}

const frozen = new WeakSet();

function isPlainData(value: object): boolean {
  if (Array.isArray(value)) {
    return true;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Enforces that the context is read-only, including through methods that
// change their object in place, such as Array.prototype.sort.
function freezeDeep(value: unknown): void {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  if (frozen.has(value) || !isPlainData(value)) {
    return;
  }
  frozen.add(value);
  Object.freeze(value);
  for (const child of Object.values(value)) {
    freezeDeep(child);
  }
}

class Resolver implements IResolver {
  constructor(
    private readonly compiled: CompiledExpression,
    private readonly scope: readonly string[],
  ) {}

  resolve(context: ExpressionContext): Promise<unknown> {
    try {
      const values = this.scope.map((name) => {
        if (!Object.hasOwn(context, name)) {
          throw new ExpressionError(`The expression's context has no value for '${name}'`);
        }
        freezeDeep(context[name]);
        return context[name];
      });
      return Promise.resolve(this.compiled(checkKey, ...values, ...BUILTIN_VALUES));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

function functionBody(analysis: Analysis): string {
  // The source text only feeds source maps and error code frames, which this
  // compile step uses neither of.
  const result = transformFromAstSync(analysis.file, '', {
    ast: false,
    babelrc: false,
    code: true,
    comments: false,
    compact: true,
    configFile: false,
  });
  const code = result?.code ?? '';
  return analysis.isExpression ? `"use strict";return (${code.replace(/;$/, '')});` : `"use strict";${code}`;
}

/** How the engine checks the expressions it is given. */
export type ExpressionEngineOptions = AnalyzeOptions;

/**
 * Checks and evaluates JavaScript expressions. With `compiled`, it checks
 * the JavaScript that another expression language compiles to (EXJS-005).
 */
export class ExpressionEngine implements IExpressionEngine {
  readonly scan: ExpressionScan = 'code';

  constructor(private readonly options: ExpressionEngineOptions = {}) {}

  check(source: string, scope?: readonly string[]): ExpressionCheck {
    try {
      const analysis = analyze(source, this.options);
      // A name the expression is given cannot be declared again at the top of
      // its body: the builtins always, and the names in scope when known.
      const given = new Set([...BUILTIN_NAMES, ...(scope ?? [])]);
      const errors = [...analysis.declared]
        .filter(([name]) => given.has(name))
        .map(([name, position]) => ({
          message: `'${name}' is already a name of the expression, so it cannot be declared here. Use another name`,
          ...position,
        }));
      return {
        errors,
        warnings:
          analysis.isExpression || analysis.hasReturn
            ? []
            : [
                {
                  message: 'This expression has no return statement, so its value is undefined',
                  line: 0,
                  column: 0,
                },
              ],
        reads: [...analysis.reads],
        readsComplete: true,
        deterministic: analysis.deterministic,
      };
    } catch (error) {
      if (!(error instanceof Rejection)) {
        throw error;
      }
      return {
        errors: [{ message: error.message, ...error.position }],
        warnings: [],
        reads: [],
        readsComplete: false,
        deterministic: true,
      };
    }
  }

  compile(source: string, scope: readonly string[]): IResolver {
    const clash = scope.find(isBuiltin);
    if (clash !== undefined) {
      throw new ExpressionError(`The name '${clash}' is reserved for the engine`);
    }

    let analysis: Analysis;
    try {
      analysis = analyze(source, this.options);
    } catch (error) {
      if (!(error instanceof Rejection)) {
        throw error;
      }
      throw new ExpressionError(error.message, error.position.line, error.position.column);
    }

    for (const [name, position] of analysis.names) {
      if (!scope.includes(name)) {
        throw new ExpressionError(
          `'${name}' is not available here. Available: ${scope.join(', ')}`,
          position.line,
          position.column,
        );
      }
    }

    // Everything the code can reach is passed in by name; the analysis above
    // has refused every way of reaching anything else.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const compiled = new Function(KEY_GUARD, ...scope, ...BUILTIN_NAMES, functionBody(analysis)) as CompiledExpression;
    return new Resolver(compiled, scope);
  }
}
