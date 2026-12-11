import { ExpressionError, mountUtil, readUtil } from '@tessere/core';
import type {
  ExpressionCheck,
  ExpressionContext,
  ExpressionDiagnostic,
  ExpressionScan,
  IExpressionEngine,
  IResolver,
  MountedUtil,
  Util,
  UtilDescription,
} from '@tessere/core';
import Mustache from 'mustache';

// The name under which templates find the helpers a distribution mounts
// (CORE-051, EXMU-004).
const UTIL = 'util';

// A parsed tag: its type, name, start and end offsets, and any nested tokens.
type TemplateToken = [string, string, number, number, TemplateToken[]?];

// Mustache calls any function it finds, so names that lead to the Function
// constructor are refused.
const BLOCKED_PROPERTIES: ReadonlySet<string> = new Set(['constructor', '__proto__', 'prototype']);

const VALUE_TAGS: ReadonlySet<string> = new Set(['name', '&', '#', '^']);
const SECTION_TAGS: ReadonlySet<string> = new Set(['#', '^']);

function position(source: string, offset: number): Pick<ExpressionDiagnostic, 'line' | 'column'> {
  const lines = source.slice(0, offset).split(/\r\n|\r|\n/);
  return { line: lines.length - 1, column: lines.at(-1)?.length ?? 0 };
}

function parseError(source: string, error: unknown): ExpressionDiagnostic {
  const message = error instanceof Error ? error.message : String(error);
  const match = / at (\d+)$/.exec(message);
  return {
    message: message.replace(/ at \d+$/, ''),
    ...position(source, match === null ? 0 : Number(match[1])),
  };
}

function findRefused(source: string, tokens: TemplateToken[]): ExpressionDiagnostic | null {
  for (const [type, name, start, , children] of tokens) {
    if (type === '>') {
      return {
        message: 'Partials are not supported',
        ...position(source, start),
      };
    }
    if (VALUE_TAGS.has(type)) {
      const blocked = name.split('.').find((part) => BLOCKED_PROPERTIES.has(part));
      if (blocked !== undefined) {
        return {
          message: `The property '${blocked}' is not allowed`,
          ...position(source, start),
        };
      }
    }
    const refused = children === undefined ? null : findRefused(source, children);
    if (refused !== null) {
      return refused;
    }
  }
  return null;
}

// Every tag of a template, at any depth, with whether it is at the top level.
function* tagsOf(tokens: readonly TemplateToken[], top = true): Generator<{ token: TemplateToken; top: boolean }> {
  for (const token of tokens) {
    if (VALUE_TAGS.has(token[0]) && token[1] !== '.') {
      yield { token, top };
    }
    if (token[4] !== undefined) {
      yield* tagsOf(token[4], false);
    }
  }
}

class Resolver implements IResolver {
  constructor(
    private readonly source: string,
    private readonly scope: readonly string[],
    private readonly util: Readonly<Record<string, unknown>> | undefined,
  ) {}

  resolve(context: ExpressionContext): Promise<unknown> {
    const view: Record<string, unknown> = {};
    for (const name of this.scope) {
      if (!Object.hasOwn(context, name)) {
        return Promise.reject(new ExpressionError(`The expression's context has no value for '${name}'`));
      }
      view[name] = context[name];
    }
    if (this.util !== undefined) {
      view[UTIL] = this.util;
    }
    return Promise.resolve(Mustache.render(this.source, view));
  }
}

/**
 * Renders Mustache templates. A template always produces a string, and has no
 * logic of its own, so it cannot change its context. `withUtil` gives one
 * whose templates find helpers on `util`, which they call as Mustache's
 * lambdas (CORE-051, EXMU-004).
 */
export class ExpressionEngine implements IExpressionEngine {
  readonly scan: ExpressionScan = 'text';

  // The helpers that a distribution mounted, which templates find on
  // `util`. Undefined for none: templates then have no `util`.
  private mounted: MountedUtil | undefined;

  /** What its templates find on `util`: empty without helpers. */
  get util(): UtilDescription {
    return this.mounted?.description ?? {};
  }

  /**
   * This engine, with the helpers a distribution mounts on it, which its
   * templates find on `util` and call as Mustache's lambdas (EXMU-004).
   * Without any, its templates have no `util`.
   *
   * @throws Error if the helpers can't be mounted, such as an async function.
   */
  withUtil(util: Util): ExpressionEngine {
    const engine = new ExpressionEngine();
    engine.mounted = Object.keys(util).length === 0 ? undefined : mountUtil(util);
    return engine;
  }

  check(source: string): ExpressionCheck {
    let tokens: TemplateToken[];
    try {
      tokens = Mustache.parse(source) as TemplateToken[];
    } catch (error) {
      return {
        errors: [parseError(source, error)],
        warnings: [],
        reads: [],
        readsComplete: false,
        deterministic: true,
      };
    }
    const refused = findRefused(source, tokens);
    if (refused !== null) {
      return {
        errors: [refused],
        warnings: [],
        reads: [],
        readsComplete: false,
        deterministic: true,
      };
    }
    // A tag inside a section may read the section's value instead of the
    // context, so only tags at the top level are known to read the context.
    // What a tag reads of the helpers isn't a read of the context: one at the
    // top level must be mounted, and one at any depth makes the template vary
    // if it can reach a helper that does (EXMU-004).
    const reads: string[] = [];
    let deterministic = true;
    for (const { token, top } of tagsOf(tokens)) {
      const [, name, start] = token;
      const [first, ...path] = name.split('.');
      if (this.mounted === undefined || first !== UTIL) {
        if (top) {
          reads.push(name);
        }
        continue;
      }
      const read = readUtil(this.mounted.description, path);
      if (read.problem !== undefined && top) {
        return {
          errors: [{ message: read.problem, ...position(source, start) }],
          warnings: [],
          reads: [],
          readsComplete: false,
          deterministic: true,
        };
      }
      deterministic &&= !read.varies;
    }
    return {
      errors: [],
      warnings: [],
      reads: [...new Set(reads)],
      readsComplete: !tokens.some(([type]) => SECTION_TAGS.has(type)),
      deterministic,
    };
  }

  compile(source: string, scope: readonly string[]): IResolver {
    if (this.mounted !== undefined && scope.includes(UTIL)) {
      throw new ExpressionError(`The name '${UTIL}' is reserved for the engine`);
    }
    const { errors, reads } = this.check(source);
    const [error] = errors;
    if (error !== undefined) {
      throw new ExpressionError(error.message, error.line, error.column);
    }
    for (const path of reads) {
      const [name = path] = path.split('.');
      if (!scope.includes(name)) {
        throw new ExpressionError(`'${name}' is not available here. Available: ${scope.join(', ')}`);
      }
    }
    return new Resolver(source, scope, this.mounted?.value);
  }
}
