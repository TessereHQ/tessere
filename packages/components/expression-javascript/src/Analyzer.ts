import { traverse, types as t } from '@babel/core';
import type { NodePath } from '@babel/core';
import { parse, parseExpression } from '@babel/parser';
import type { ParserOptions } from '@babel/parser';
import { readUtil } from '@tessere/core';
import type { UtilDescription } from '@tessere/core';
import { LANGUAGE_NAMES, isBuiltin } from './Builtins';

/** The name under which expressions find the helpers a distribution mounts (CORE-051). */
export const UTIL = 'util';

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

// Also accepted in code a compiler emits (EXJS-005): its closures, the
// indexed loops it writes for loops over arrays and ranges, and the comma
// operator that sets up their counters.
const COMPILED_SYNTAX: ReadonlySet<string> = new Set(['FunctionExpression', 'ForStatement', 'SequenceExpression']);

/** How an expression is checked. */
export type AnalyzeOptions = {
  /** True for JavaScript that a compiler emits rather than a person writes. */
  compiled?: boolean;
  /**
   * The helpers that expressions find on `util`, which they are checked
   * against. Undefined for an engine without helpers, whose expressions have
   * no `util`.
   */
  util?: UtilDescription | undefined;
};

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
  /** True when a body of statements has a `return` outside its functions. */
  hasReturn: boolean;
  /**
   * False when a body of statements can't run past its last statement,
   * because each of its paths ends in a `return` or a `throw`.
   */
  endReachable: boolean;
  /** The context names the expression uses, with where each is first used. */
  names: Map<string, Position>;
  reads: Set<string>;
  /** False when the expression may use a helper that gives a different value on each run. */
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

// The names read at this identifier, such as ["config", "key_a"], up to the
// first that is only known at run time.
function readParts(path: NodePath<t.Identifier>): string[] {
  const parts = [path.node.name];
  let current: NodePath = path;
  for (;;) {
    const parent = current.parent;
    if (!isMember(parent) || parent.object !== current.node) {
      break;
    }
    const key = staticKey(parent);
    if (key === null) {
      break;
    }
    parts.push(key);
    current = current.parentPath;
  }
  return parts;
}

// The dotted path read at this identifier, such as "config.key_a".
function readPath(path: NodePath<t.Identifier>): string {
  return readParts(path).join('.');
}

function assignmentRoot(target: t.Node): string | null {
  let node = target;
  while (isMember(node)) {
    node = node.object;
  }
  return t.isIdentifier(node) ? node.name : null;
}

// What a destructuring pattern assigns to: variables, or properties of them.
function assignmentTargets(target: t.Node): t.Node[] {
  if (t.isObjectPattern(target)) {
    return target.properties.flatMap((property) =>
      assignmentTargets(t.isRestElement(property) ? property.argument : property.value),
    );
  }
  if (t.isArrayPattern(target)) {
    return target.elements.flatMap((element) => (element === null ? [] : assignmentTargets(element)));
  }
  if (t.isAssignmentPattern(target)) {
    return assignmentTargets(target.left);
  }
  if (t.isRestElement(target)) {
    return assignmentTargets(target.argument);
  }
  return [target];
}

function checkAssignment(path: NodePath, target: t.Node): void {
  for (const node of assignmentTargets(target)) {
    const root = assignmentRoot(node);
    if (root === null || !hasLocalBinding(path, root)) {
      reject(
        `Only local variables can be assigned to, the context is read-only${root === null ? '' : `: ${root}`}`,
        node,
      );
    }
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

function checkIdentifier(
  path: NodePath<t.Identifier>,
  analysis: Pick<Analysis, 'names' | 'reads' | 'deterministic'>,
  util: UtilDescription | undefined,
): void {
  const { node } = path;
  if (node.name === KEY_GUARD) {
    reject(`The name '${KEY_GUARD}' is reserved`, node);
  }
  if (!path.isReferencedIdentifier() || hasLocalBinding(path, node.name) || LANGUAGE_NAMES.has(node.name)) {
    return;
  }
  if (isBuiltin(node.name)) {
    return;
  }
  // What it reads of the helpers must be mounted, and makes the expression
  // vary if it can reach a helper that does (EXJS-011, EXJS-012). `util`
  // read as a whole, or by a key only known at run time, can reach them all.
  if (node.name === UTIL && util !== undefined) {
    const read = readUtil(util, readParts(path).slice(1));
    if (read.problem !== undefined) {
      reject(read.problem, node);
    }
    if (read.varies) {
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
 * Whether running a statement can go on to the statement after it: false for
 * a `return` or a `throw`, and for a block, an `if` or a `try` whose every
 * path ends in one. Loops and `switch` count as going on.
 */
function canComplete(statement: t.Statement): boolean {
  if (t.isReturnStatement(statement) || t.isThrowStatement(statement)) {
    return false;
  }
  if (t.isBlockStatement(statement)) {
    return statement.body.every(canComplete);
  }
  if (t.isIfStatement(statement)) {
    const { consequent, alternate } = statement;
    return !alternate || canComplete(consequent) || canComplete(alternate);
  }
  if (t.isTryStatement(statement)) {
    const { block, handler, finalizer } = statement;
    if (finalizer && !canComplete(finalizer)) {
      return false;
    }
    return canComplete(block) || (handler ? canComplete(handler.body) : false);
  }
  return true;
}

/**
 * Parses an expression and checks it against what expressions may do.
 *
 * @throws Rejection if the expression is invalid or not allowed.
 */
export function analyze(source: string, options: AnalyzeOptions = {}): Analysis {
  const compiled = options.compiled === true;
  const { file, isExpression } = parseSource(source);
  const analysis: Analysis = {
    file,
    isExpression,
    hasReturn: false,
    endReachable: file.program.body.every(canComplete),
    names: new Map(),
    reads: new Set(),
    deterministic: true,
    declared: isExpression ? new Map<string, Position>() : topLevelDeclarations(file),
  };

  traverse(file, {
    enter(path) {
      const { node } = path;
      if (!ALLOWED_SYNTAX.has(node.type) && !(compiled && COMPILED_SYNTAX.has(node.type))) {
        reject(`${node.type} is not allowed in an expression`, node);
      }
      if (path.isIdentifier()) {
        checkIdentifier(path, analysis, options.util);
      } else if (path.isUnaryExpression({ operator: 'delete' })) {
        reject('delete is not allowed in an expression', node);
      } else if ((path.isArrowFunctionExpression() || path.isFunctionExpression()) && path.node.async) {
        reject('async functions are not allowed in an expression', node);
      } else if (path.isFunctionExpression({ generator: true })) {
        reject('Generators are not allowed in an expression', node);
      } else if (path.isForOfStatement() || path.isForInStatement()) {
        if (path.isForOfStatement({ await: true })) {
          reject('for await is not allowed in an expression', node);
        }
        // A compiler declares its variables at the top of their function.
        const { left } = path.node;
        if (compiled && !t.isVariableDeclaration(left)) {
          checkAssignment(path, left);
        } else if (!t.isVariableDeclaration(left)) {
          reject('A loop must declare its variable', left);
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
        node.property = t.callExpression(t.identifier(KEY_GUARD), [node.property]);
      } else if (path.isObjectProperty() && path.node.computed && path.parentPath.isObjectExpression()) {
        path.node.key = t.callExpression(t.identifier(KEY_GUARD), [path.node.key]);
      }
    },
  });

  return analysis;
}
