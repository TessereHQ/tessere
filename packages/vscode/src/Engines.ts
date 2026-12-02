import type { ExpressionCheck, ExpressionScan, IExpressionEngine, IResolver } from '@tessere/core';
import type { DistributionExport } from '@tessere/dsl';
import { ExpressionEngine as CoffeeScriptEngine } from '@tessere/expression-coffeescript';
import { ExpressionEngine as JavaScriptEngine } from '@tessere/expression-javascript';
import { ExpressionEngine as MustacheEngine } from '@tessere/expression-mustache';

// The expression engines the language server checks a distribution's
// expressions with: the extension's own copies of the standard engines, and
// stand-ins for the others, whose code it doesn't have.

const STANDARD: Readonly<Record<string, () => IExpressionEngine>> = {
  '@tessere/expression-javascript': () => new JavaScriptEngine(),
  '@tessere/expression-coffeescript': () => new CoffeeScriptEngine(),
  '@tessere/expression-mustache': () => new MustacheEngine(),
};

/**
 * An engine whose code the extension doesn't have, such as an
 * organization's own. Its expressions are found as the export says they are
 * scanned, and accepted as they are: `tessere validate` checks them.
 */
export class UncheckedEngine implements IExpressionEngine {
  constructor(readonly scan: ExpressionScan) {}

  check(): ExpressionCheck {
    return { errors: [], warnings: [], reads: [], readsComplete: false, deterministic: true };
  }

  compile(): IResolver {
    throw new Error("The editor checks expressions; it doesn't evaluate them");
  }
}

/**
 * Keeps the checks an engine has made, by expression and scope, since most
 * expressions don't change between two checks of a script, and checking them
 * is most of a check's work. The oldest are dropped past `limit`.
 */
export class CachingEngine implements IExpressionEngine {
  private readonly checks = new Map<string, ExpressionCheck>();

  constructor(
    private readonly engine: IExpressionEngine,
    private readonly limit = 10_000,
  ) {}

  get scan(): ExpressionScan {
    return this.engine.scan;
  }

  check(source: string, scope?: readonly string[]): ExpressionCheck {
    const key = `${scope?.join('\u0000') ?? '\u0001'}\u0002${source}`;
    const kept = this.checks.get(key);
    if (kept !== undefined) {
      // Most recently used last, so that the oldest go first.
      this.checks.delete(key);
      this.checks.set(key, kept);
      return kept;
    }
    const checked = this.engine.check(source, scope);
    this.checks.set(key, checked);
    if (this.checks.size > this.limit) {
      const [oldest] = this.checks.keys();
      if (oldest !== undefined) {
        this.checks.delete(oldest);
      }
    }
    return checked;
  }

  compile(source: string, scope: readonly string[]): IResolver {
    return this.engine.compile(source, scope);
  }
}

/** The engines for an export's selectors, and the selectors whose expressions aren't checked. */
export type Engines = {
  readonly engines: Readonly<Record<string, IExpressionEngine>>;
  readonly unchecked: readonly string[];
};

/**
 * The engines to check an exported distribution's scripts with: the
 * extension's own for the standard engines, and an `UncheckedEngine` for
 * each other one.
 */
export function enginesFor(exported: DistributionExport): Engines {
  const engines: Record<string, IExpressionEngine> = {};
  const unchecked: string[] = [];
  for (const [selector, engine] of Object.entries(exported.expressions.engines)) {
    const standard = STANDARD[engine.package];
    if (standard === undefined) {
      engines[selector] = new UncheckedEngine(engine.scan);
      unchecked.push(selector);
    } else {
      engines[selector] = new CachingEngine(standard());
    }
  }
  return { engines, unchecked };
}
