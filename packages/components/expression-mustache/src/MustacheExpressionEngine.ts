import { ExpressionError } from '@tessere/core';
import type {
  ExpressionCheck,
  ExpressionContext,
  ExpressionDiagnostic,
  ExpressionScan,
  IExpressionEngine,
  IResolver,
} from '@tessere/core';
import Mustache from 'mustache';

// A parsed tag: its type, name, start and end offsets, and any nested tokens.
type TemplateToken = [string, string, number, number, TemplateToken[]?];

// Mustache calls any function it finds, so names that lead to the Function
// constructor are refused.
const BLOCKED_PROPERTIES: ReadonlySet<string> = new Set([
  'constructor',
  '__proto__',
  'prototype',
]);

const VALUE_TAGS: ReadonlySet<string> = new Set(['name', '&', '#', '^']);
const SECTION_TAGS: ReadonlySet<string> = new Set(['#', '^']);

function position(
  source: string,
  offset: number,
): Pick<ExpressionDiagnostic, 'line' | 'column'> {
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

function findRefused(
  source: string,
  tokens: TemplateToken[],
): ExpressionDiagnostic | null {
  for (const [type, name, start, , children] of tokens) {
    if (type === '>') {
      return {
        message: 'Partials are not supported',
        ...position(source, start),
      };
    }
    if (VALUE_TAGS.has(type)) {
      const blocked = name
        .split('.')
        .find((part) => BLOCKED_PROPERTIES.has(part));
      if (blocked !== undefined) {
        return {
          message: `The property '${blocked}' is not allowed`,
          ...position(source, start),
        };
      }
    }
    const refused =
      children === undefined ? null : findRefused(source, children);
    if (refused !== null) return refused;
  }
  return null;
}

class MustacheResolver implements IResolver {
  constructor(
    private readonly source: string,
    private readonly scope: readonly string[],
  ) {}

  resolve(context: ExpressionContext): Promise<unknown> {
    const view: Record<string, unknown> = {};
    for (const name of this.scope) {
      if (!Object.hasOwn(context, name)) {
        return Promise.reject(
          new ExpressionError(
            `The expression's context has no value for '${name}'`,
          ),
        );
      }
      view[name] = context[name];
    }
    return Promise.resolve(Mustache.render(this.source, view));
  }
}

/**
 * Renders Mustache templates. A template always produces a string, and has no
 * logic of its own, so it cannot change its context.
 */
export class MustacheExpressionEngine implements IExpressionEngine {
  readonly scan: ExpressionScan = 'text';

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
    const tags = tokens.filter(
      ([type, name]) => VALUE_TAGS.has(type) && name !== '.',
    );
    return {
      errors: [],
      warnings: [],
      // A tag inside a section may read the section's value instead of the
      // context, so only tags at the top level are known to read the context.
      reads: [...new Set(tags.map(([, name]) => name))],
      readsComplete: !tokens.some(([type]) => SECTION_TAGS.has(type)),
      deterministic: true,
    };
  }

  compile(source: string, scope: readonly string[]): IResolver {
    const { errors, reads } = this.check(source);
    const [error] = errors;
    if (error !== undefined) {
      throw new ExpressionError(error.message, error.line, error.column);
    }
    for (const path of reads) {
      const [name = path] = path.split('.');
      if (!scope.includes(name)) {
        throw new ExpressionError(
          `'${name}' is not available here. Available: ${scope.join(', ')}`,
        );
      }
    }
    return new MustacheResolver(source, scope);
  }
}
