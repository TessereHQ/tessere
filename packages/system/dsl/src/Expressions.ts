import type { ExpressionDiagnostic, ExpressionEngines, IExpressionEngine } from '@tessere/core';
import { Diagnostic } from './Diagnostics';
import { Expression, ListValue, ObjectValue, Template } from './Node';
import type { AttributeValue, Node, SourceLocation } from './Node';

/**
 * Where a position that an engine gives, relative to an expression's source,
 * is in the script. Its end isn't known: the position is a point.
 */
export function locationIn(expression: Expression, position: ExpressionDiagnostic): SourceLocation | null {
  const { location, sourceStart } = expression;
  if (location === null || sourceStart === null) {
    return location;
  }
  return {
    file: location.file,
    importChain: location.importChain,
    line: sourceStart.line + position.line,
    // The lines after an expression's first are lines of the script.
    column: position.line === 0 ? sourceStart.column + position.column : position.column,
  };
}

/** The engine of an expression, or undefined if the distribution has none by its selector. */
export function engineOf(expression: Expression, engines: ExpressionEngines): IExpressionEngine | undefined {
  const name = expression.engine ?? engines.default;
  return Object.hasOwn(engines.engines, name) ? engines.engines[name] : undefined;
}

/** That an expression's engine isn't known, listing those that are. */
export function unknownEngine(expression: Expression, engines: ExpressionEngines): Diagnostic {
  const name = expression.engine ?? engines.default;
  const available = Object.keys(engines.engines).join(', ') || 'none';
  return new Diagnostic(
    'error',
    'DSL_INVALID_EXPRESSION',
    `Unknown expression engine '${name}'. Available: ${available}`,
    expression.location,
  );
}

function* expressionsIn(value: AttributeValue): Generator<Expression> {
  if (value instanceof Expression) {
    yield value;
  } else if (value instanceof Template) {
    for (const part of value.parts) {
      if (part instanceof Expression) {
        yield part;
      }
    }
  } else if (value instanceof ListValue) {
    for (const item of value.items) {
      yield* expressionsIn(item);
    }
  } else if (value instanceof ObjectValue) {
    for (const entry of value.entries) {
      yield* expressionsIn(entry.value);
    }
  }
}

/** Every expression of some blocks and the blocks inside them, in the order they are written. */
export function* expressionsOf(nodes: readonly Node[]): Generator<Expression> {
  for (const node of nodes) {
    for (const attribute of node.attributes) {
      yield* expressionsIn(attribute.value);
    }
    if (node.declaration?.defaultValue !== undefined) {
      yield* expressionsIn(node.declaration.defaultValue);
    }
    yield* expressionsOf(node.children);
  }
}

/**
 * The errors of the expressions of some blocks that need no manifest: an
 * engine that isn't known, and what each engine finds wrong with an
 * expression on its own, at its place in the script.
 */
export function expressionErrors(nodes: readonly Node[], engines: ExpressionEngines): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const expression of expressionsOf(nodes)) {
    const engine = engineOf(expression, engines);
    if (engine === undefined) {
      diagnostics.push(unknownEngine(expression, engines));
      continue;
    }
    for (const error of engine.check(expression.source).errors) {
      diagnostics.push(
        new Diagnostic(
          'error',
          'DSL_INVALID_EXPRESSION',
          `Invalid expression: ${error.message}`,
          locationIn(expression, error),
        ),
      );
    }
  }
  return diagnostics;
}
