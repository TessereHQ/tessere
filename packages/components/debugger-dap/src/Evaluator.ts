import type { ExpressionEngines, IExpressionEngine, IResolver } from '@tessere/core';

// An expression in the debug console, a watch, a hover or a breakpoint's
// condition: as between `{{ }}` in a script, or as `(engine){{ … }}` for an
// engine other than the default (DSL-090).
const SELECTED = /^\s*(?:\((?<engine>[A-Za-z_][\w-]*)\))?\{\{(?<source>[\s\S]*)\}\}\s*$/;

// The most expressions kept compiled: the debug console can compile any
// number of them.
const KEPT = 500;

/**
 * Evaluates what a debugger asks for, against the names a point exposed and
 * `config` (section 8 of the proposal), with the distribution's engines. Each
 * expression is compiled with exactly those names, once for each set of them.
 */
export class Evaluator {
  private readonly compiled = new Map<string, IResolver>();

  constructor(private readonly engines: ExpressionEngines) {}

  /** What is wrong with an expression, without evaluating it; undefined for nothing. */
  check(text: string): string | undefined {
    try {
      const { engine, source } = this.parse(text);
      const [error] = engine.check(source).errors;
      return error?.message;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /**
   * The value of an expression.
   *
   * @throws Error if it names an engine the distribution doesn't have, it
   *   doesn't compile, such as for a name it reads that isn't there, or it
   *   fails.
   */
  async evaluate(text: string, values: Readonly<Record<string, unknown>>): Promise<unknown> {
    const { name, engine, source } = this.parse(text);
    const scope = Object.keys(values).sort();
    const key = `${name}\u0000${scope.join('\u0000')}\u0000${source}`;
    let resolver = this.compiled.get(key);
    if (resolver === undefined) {
      resolver = engine.compile(source, scope);
      if (this.compiled.size >= KEPT) {
        this.compiled.clear();
      }
      this.compiled.set(key, resolver);
    }
    return resolver.resolve(values);
  }

  private parse(text: string): { name: string; engine: IExpressionEngine; source: string } {
    const selected = SELECTED.exec(text);
    const name = selected?.groups?.engine ?? this.engines.default;
    const source = selected?.groups?.source ?? text;
    const engine = this.engines.engines[name];
    if (engine === undefined) {
      const known = Object.keys(this.engines.engines).join(', ');
      throw new Error(`The distribution has no expression engine '${name}'. It has: ${known}`);
    }
    if (source.trim() === '') {
      throw new Error('The expression is empty');
    }
    return { name, engine, source };
  }
}
