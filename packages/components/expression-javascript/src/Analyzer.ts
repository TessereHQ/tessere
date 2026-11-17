import { traverse, types as t } from '@babel/core';
import type { NodePath } from '@babel/core';
import { parse, parseExpression } from '@babel/parser';
import type { ParserOptions } from '@babel/parser';
import { LANGUAGE_NAMES, isBuiltin } from './Builtins';

// The name of the run-time check that dynamic property keys are rewritten to
// call. An expression cannot use this name itself.
export const KEY_GUARD = '__tessereKey';

// Blocking these properties keeps an expression from reaching the Function
// constructor or changing an object's prototype.
export const BLOCKED_PROPERTIES: ReadonlySet<string> = new Set([
  'constructor',
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const ALLOWED_SYNTAX: ReadonlySet<string> = new Set([
  'File',
  'Program',
  'Directive',
  'DirectiveLiteral',
  'InterpreterDirective',
  // Statements
  'ExpressionStatement',
  'BlockStatement',
  'VariableDeclaration',
  'VariableDeclarator',
  'IfStatement',
  'ReturnStatement',
  'SwitchStatement',
  'SwitchCase',
  'ForOfStatement',
  'ForInStatement',
  'BreakStatement',
  'ContinueStatement',
  'TryStatement',
  'CatchClause',
  'ThrowStatement',
  // Literals
  'StringLiteral',
  'NumericLiteral',
  'BooleanLiteral',
  'NullLiteral',
  'RegExpLiteral',
  'TemplateLiteral',
  'TemplateElement',
  // Expressions
  'Identifier',
  'MemberExpression',
  'OptionalMemberExpression',
  'CallExpression',
  'OptionalCallExpression',
  'BinaryExpression',
  'LogicalExpression',
  'UnaryExpression',
  'UpdateExpression',
  'AssignmentExpression',
  'ConditionalExpression',
  'ArrayExpression',
  'ObjectExpression',
  'ObjectProperty',
  'SpreadElement',
  'ArrowFunctionExpression',
  // Destructuring
  'ObjectPattern',
  'ArrayPattern',
  'RestElement',
  'AssignmentPattern',
]);

const PARSER_OPTIONS: ParserOptions = {
  sourceType: 'script',
  allowReturnOutsideFunction: true,
};

type Position = {
  line: number;
  column: number;
};

/** An expression that is invalid or not allowed. */
export class Rejection extends Error {
  constructor(
    message: string,
    public readonly position: Position,
  ) {
    super(message);
  }
}

export type Analysis = {
  /** The expression, with dynamic property keys rewritten to be checked. */
  file: t.File;
  /** True for a single expression, false for a body of statements. */
  isExpression: boolean;
  hasReturn: boolean;
  /** The context names the expression uses, with where each is first used. */
  names: Map<string, Position>;
  reads: Set<string>;
  /** False when the expression may use a helper that differs between runs. */
  deterministic: boolean;
  /**
   * The names a body of statements declares at its top level with `let` or
   * `const`, which must not be names the body is given (DSL-110).
   */
  declared: Map<string, Position>;
};

// The names a body declares at its top level, where a name it is given as a
// parameter cannot be declared again.
function topLevelDeclarations(file: t.File): Map<string, Position> {
  const declared = new Map<string, Position>();
  const add = (id: t.Identifier): void => {
    const start = id.loc?.start ?? { line: 1, column: 0 };
    if (!declared.has(id.name)) {
      declared.set(id.name, { line: start.line - 1, column: start.column });
    }
  };
  for (const statement of file.program.body) {
    if (t.isVariableDeclaration(statement) && statement.kind !== 'var') {
      for (const declaration of statement.declarations) {
        Object.values(t.getBindingIdentifiers(declaration.id)).forEach(add);
      }
    }
  }
  return declared;
}

function reject(message: string, node: t.Node): never {
  const start = node.loc?.start ?? { line: 1, column: 0 };
  throw new Rejection(message, { line: start.line - 1, column: start.column });
}

function toRejection(error: unknown): Rejection {
  const { message, loc } = error as SyntaxError & {
    loc: { line: number; column: number };
  };
  return new Rejection(message.replace(/ \(\d+:\d+\)$/, ''), {
    line: loc.line - 1,
    column: loc.column,
  });
}

function isFurtherThan(a: unknown, b: unknown): boolean {
  return (a as { pos: number }).pos > (b as { pos: number }).pos;
}

function parseSource(source: string): {
  file: t.File;
  isExpression: boolean;
} {
  let expressionError: unknown;
  try {
    const expression = parseExpression(source, PARSER_OPTIONS);
    return {
      file: t.file(t.program([t.expressionStatement(expression)])),
      isExpression: true,
    };
  } catch (error) {
    expressionError = error;
  }
  try {
    return { file: parse(source, PARSER_OPTIONS), isExpression: false };
  } catch (error) {
    // Whichever way of reading the source got furthest explains it best.
    throw toRejection(isFurtherThan(expressionError, error) ? expressionError : error);
  }
}

function hasLocalBinding(path: NodePath, name: string): boolean {
  return path.scope.hasBinding(name, { noGlobals: true });
}

function staticKey(node: t.MemberExpression | t.OptionalMemberExpression): string | null {
  if (node.computed) {
    return t.isStringLiteral(node.property) ? node.property.value : null;
  }
  return t.isIdentifier(node.property) ? node.property.name : null;
}

function isMember(node: t.Node | null | undefined): node is t.MemberExpression | t.OptionalMemberExpression {
  return t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
}

// The dotted path read at this identifier, such as "config.key_a".
function readPath(path: NodePath<t.Identifier>): string {
  const parts = [path.node.name];
  let current: NodePath = path;
  for (;;) {
    const parent = current.parent;
    if (!isMember(parent) || parent.object !== current.node) {
      break;
    }
    const key = staticKey(parent);
    if (key === null || current.parentPath === null) {
      break;
    }
    parts.push(key);
    current = current.parentPath;
  }
  return parts.join('.');
}

function assignmentRoot(target: t.Node): string | null {
  let node = target;
  while (isMember(node)) {
    node = node.object;
  }
  return t.isIdentifier(node) ? node.name : null;
}

function checkAssignment(path: NodePath, target: t.Node): void {
  const root = assignmentRoot(target);
  if (root === null || !hasLocalBinding(path, root)) {
    reject(
      `Only local variables can be assigned to, the context is read-only${root === null ? '' : `: ${root}`}`,
      target,
    );
  }
}

function checkObjectProperty(path: NodePath<t.ObjectProperty>): void {
  const { key, computed } = path.node;
  if (computed) {
    if (path.parentPath.isObjectPattern()) {
      reject('Computed keys are not allowed when destructuring', key);
    }
    return;
  }
  const name = t.isIdentifier(key) ? key.name : t.isStringLiteral(key) ? key.value : null;
  if (name !== null && BLOCKED_PROPERTIES.has(name)) {
    reject(`The property '${name}' is not allowed`, key);
  }
}

// `util` on its own may be passed around and used to reach `util.uuid`.
const VARYING_PATHS: ReadonlySet<string> = new Set(['util', 'util.uuid']);

function checkIdentifier(
  path: NodePath<t.Identifier>,
  analysis: Pick<Analysis, 'names' | 'reads' | 'deterministic'>,
): void {
  const { node } = path;
  if (node.name === KEY_GUARD) {
    reject(`The name '${KEY_GUARD}' is reserved`, node);
  }
  if (!path.isReferencedIdentifier() || hasLocalBinding(path, node.name) || LANGUAGE_NAMES.has(node.name)) {
    return;
  }
  if (isBuiltin(node.name)) {
    if (VARYING_PATHS.has(readPath(path))) {
      analysis.deterministic = false;
    }
    return;
  }
  if (!analysis.names.has(node.name)) {
    const start = node.loc?.start ?? { line: 1, column: 0 };
    analysis.names.set(node.name, {
      line: start.line - 1,
      column: start.column,
    });
  }
  analysis.reads.add(readPath(path));
}

/**
 * Parses an expression and checks it against what expressions may do.
 *
 * @throws Rejection if the expression is invalid or not allowed.
 */
export function analyze(source: string): Analysis {
  const { file, isExpression } = parseSource(source);
  const analysis: Analysis = {
    file,
    isExpression,
    hasReturn: false,
    names: new Map(),
    reads: new Set(),
    deterministic: true,
    declared: isExpression ? new Map<string, Position>() : topLevelDeclarations(file),
  };

  traverse(file, {
    enter(path) {
      const { node } = path;
      if (!ALLOWED_SYNTAX.has(node.type)) {
        reject(`${node.type} is not allowed in an expression`, node);
      }
      if (path.isIdentifier()) {
        checkIdentifier(path, analysis);
      } else if (path.isUnaryExpression({ operator: 'delete' })) {
        reject('delete is not allowed in an expression', node);
      } else if (path.isArrowFunctionExpression({ async: true })) {
        reject('async functions are not allowed in an expression', node);
      } else if (path.isForOfStatement() || path.isForInStatement()) {
        if (path.isForOfStatement({ await: true })) {
          reject('for await is not allowed in an expression', node);
        }
        if (!t.isVariableDeclaration(path.node.left)) {
          reject('A loop must declare its variable', path.node.left);
        }
      } else if (path.isAssignmentExpression()) {
        checkAssignment(path, path.node.left);
      } else if (path.isUpdateExpression()) {
        checkAssignment(path, path.node.argument);
      } else if (path.isReturnStatement()) {
        if (path.getFunctionParent() === null) {
          analysis.hasReturn = true;
        }
      } else if (path.isObjectProperty()) {
        checkObjectProperty(path);
      } else if (isMember(node)) {
        const key = staticKey(node);
        if (key !== null && BLOCKED_PROPERTIES.has(key)) {
          reject(`The property '${key}' is not allowed`, node.property);
        }
      }
    },
    exit(path) {
      const { node } = path;
      if (isMember(node) && node.computed && !t.isStringLiteral(node.property) && !t.isNumericLiteral(node.property)) {
        node.property = t.callExpression(t.identifier(KEY_GUARD), [node.property as t.Expression]);
      } else if (path.isObjectProperty() && path.node.computed && path.parentPath.isObjectExpression()) {
        path.node.key = t.callExpression(t.identifier(KEY_GUARD), [path.node.key as t.Expression]);
      }
    },
  });

  return analysis;
}
