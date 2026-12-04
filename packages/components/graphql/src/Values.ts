import type {
  GraphQLInputType,
  GraphQLLeafType,
  GraphQLOutputType,
  GraphQLSchema,
  OperationDefinitionNode,
} from 'graphql';
import {
  GraphQLError,
  isAbstractType,
  isEnumType,
  isInputObjectType,
  isInputType,
  isListType,
  isNonNullType,
  isObjectType,
  typeFromAST,
} from 'graphql';

/** Where a value is inside another: its keys and indexes, in order. */
export type ValuePath = readonly (string | number)[];

/** What is wrong with a value, at its path, never showing the value. */
export type ValueProblem = {
  readonly path: ValuePath;
  readonly message: string;
};

// The most problems the variables of one request are checked for, as
// graphql-js stops coercing them at 50.
const MAX_PROBLEMS = 50;
// The most names a message lists, of an enum's values or a union's types.
const MAX_NAMES = 10;

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

/**
 * A path as a text, as `items[1].quantity`: a key after a dot, but for the
 * first, and an index in brackets.
 */
export function formatPath(path: ValuePath): string {
  return path
    .map((key, index) => (typeof key === 'number' ? `[${String(key)}]` : index === 0 ? key : `.${key}`))
    .join('');
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Some names, for a message: all of them, or the first few.
function listOf(names: readonly string[]): string {
  return names.length <= MAX_NAMES ? names.join(', ') : `${names.slice(0, MAX_NAMES).join(', ')}, …`;
}

// What is wrong with a value of a scalar or an enum, or undefined if it fits.
// Each is the value as JSON holds it, unconverted: a text isn't taken for a
// number, nor a number for a text. A scalar of the schema's own takes any
// value, since the schema doesn't say what it holds.
function leafProblem(value: unknown, type: GraphQLLeafType, hideNames: boolean): string | undefined {
  if (isEnumType(type)) {
    return typeof value === 'string' && type.getValue(value) !== undefined
      ? undefined
      : hideNames
        ? `must be one of ${type.name}'s values`
        : `must be one of ${type.name}'s values: ${listOf(type.getValues().map((each) => each.name))}`;
  }
  switch (type.name) {
    case 'Int':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return 'must be an Int';
      }
      return value < INT_MIN || value > INT_MAX
        ? `must be an Int, from ${String(INT_MIN)} to ${String(INT_MAX)}`
        : undefined;
    case 'Float':
      return typeof value === 'number' && Number.isFinite(value) ? undefined : 'must be a Float';
    case 'String':
      return typeof value === 'string' ? undefined : 'must be a String';
    case 'Boolean':
      return typeof value === 'boolean' ? undefined : 'must be a Boolean';
    case 'ID':
      return typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value))
        ? undefined
        : 'must be an ID, a text or a whole number';
    default:
      return undefined;
  }
}

// Adds the problems of an input value, which isn't undefined, to `problems`.
function checkInput(
  value: unknown,
  type: GraphQLInputType,
  path: (string | number)[],
  problems: ValueProblem[],
  hideNames: boolean,
): void {
  if (problems.length >= MAX_PROBLEMS) {
    return;
  }
  if (isNonNullType(type)) {
    if (value === null) {
      problems.push({ path: [...path], message: "can't be null" });
      return;
    }
    checkInput(value, type.ofType, path, problems, hideNames);
    return;
  }
  if (value === null) {
    return;
  }
  if (isListType(type)) {
    // A value that isn't a list is taken as a list of that one value.
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        checkInput(item === undefined ? null : item, type.ofType, [...path, index], problems, hideNames);
      }
    } else {
      checkInput(value, type.ofType, path, problems, hideNames);
    }
    return;
  }
  if (isInputObjectType(type)) {
    if (!isRecord(value)) {
      problems.push({ path: [...path], message: 'must be an object' });
      return;
    }
    const fields = type.getFields();
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key) && value[key] !== undefined) {
        problems.push({ path: [...path], message: `has no field "${key}"` });
      }
    }
    for (const field of Object.values(fields)) {
      const fieldValue = value[field.name];
      if (fieldValue === undefined) {
        if (isNonNullType(field.type) && field.default === undefined) {
          problems.push({ path: [...path, field.name], message: 'is required' });
        }
        continue;
      }
      checkInput(fieldValue, field.type, [...path, field.name], problems, hideNames);
    }
    if (type.isOneOf) {
      const given = Object.keys(value).filter((key) => value[key] !== undefined);
      if (given.length !== 1 || value[given[0] ?? ''] === null) {
        problems.push({ path: [...path], message: "must have exactly one field, which isn't null" });
      }
    }
    return;
  }
  const problem = leafProblem(value, type, hideNames);
  if (problem !== undefined) {
    problems.push({ path: [...path], message: problem });
  }
}

/** What `checkVariables` may be told. */
export type VariableRules = {
  /** Whether messages leave out the names of an enum's values, as while introspection is off. */
  readonly hideNames?: boolean | undefined;
};

/**
 * The problems of a request's variables against the definitions of its
 * operation, as GraphQL's errors, each naming the variable and the path in
 * its value, such as `Variable "$input" at "items[1].quantity": must be an
 * Int`, never the value: one that is required and missing, or `null`; a
 * value of the wrong kind, unconverted; an `Int` out of its range; a name
 * its enum doesn't have; a field its input object doesn't have, or one it
 * requires that is missing; and a `@oneOf` input object without exactly one
 * field. A variable the operation doesn't define is left alone, as GraphQL
 * does. Empty for variables that fit, which graphql-js then coerces.
 *
 * The operation must have passed validation against the schema, so that its
 * variables' types are the schema's input types.
 */
export function checkVariables(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  variables: Readonly<Record<string, unknown>> | undefined,
  rules: VariableRules = {},
): readonly GraphQLError[] {
  const errors: GraphQLError[] = [];
  const hideNames = rules.hideNames ?? false;
  for (const definition of operation.variableDefinitions ?? []) {
    const name = definition.variable.name.value;
    const type = typeFromAST(schema, definition.type);
    if (type === undefined || !isInputType(type)) {
      continue;
    }
    const value = variables === undefined || !Object.hasOwn(variables, name) ? undefined : variables[name];
    const problems: ValueProblem[] = [];
    if (value === undefined) {
      if (isNonNullType(type) && definition.defaultValue === undefined) {
        problems.push({ path: [], message: 'is required' });
      }
    } else {
      checkInput(value, type, [], problems, hideNames);
    }
    for (const problem of problems) {
      const where = problem.path.length === 0 ? '' : ` at "${formatPath(problem.path)}"`;
      errors.push(new GraphQLError(`Variable "$${name}"${where}: ${problem.message}`, { nodes: definition }));
      if (errors.length >= MAX_PROBLEMS) {
        return errors;
      }
    }
  }
  return errors;
}

/**
 * The problems of a field's value against the field's type, unconverted, as
 * a field's value is checked where it is given, before graphql-js completes
 * it: `null` for a type that can't be `null`; a list for a list, whose items
 * are checked as values of its type; a scalar's or an enum's value as JSON
 * holds it; an object for an object type, whose fields are checked as they
 * are read; and for an interface or a union, an object whose `__typename`
 * names one of its object types. Empty for a value that fits.
 *
 * @param path Where the value is, which each problem's path starts with.
 */
export function checkOutput(
  schema: GraphQLSchema,
  value: unknown,
  type: GraphQLOutputType,
  path: ValuePath = [],
): readonly ValueProblem[] {
  const problems: ValueProblem[] = [];
  const check = (each: unknown, of: GraphQLOutputType, at: ValuePath): void => {
    if (problems.length >= MAX_PROBLEMS) {
      return;
    }
    if (isNonNullType(of)) {
      if (each === null || each === undefined) {
        problems.push({ path: at, message: "can't be null" });
        return;
      }
      check(each, of.ofType, at);
      return;
    }
    if (each === null || each === undefined) {
      return;
    }
    if (isListType(of)) {
      if (!Array.isArray(each)) {
        problems.push({ path: at, message: 'must be a list' });
        return;
      }
      for (const [index, item] of each.entries()) {
        check(item, of.ofType, [...at, index]);
      }
      return;
    }
    if (isObjectType(of)) {
      if (!isRecord(each)) {
        problems.push({ path: at, message: `must be an object, of the type ${of.name}` });
      }
      return;
    }
    if (isAbstractType(of)) {
      const names = schema.getPossibleTypes(of).map((possible) => possible.name);
      const typename = isRecord(each) ? each.__typename : undefined;
      if (!isRecord(each)) {
        problems.push({ path: at, message: `must be an object, of one of ${of.name}'s types` });
      } else if (typeof typename !== 'string' || !names.includes(typename)) {
        problems.push({
          path: at,
          message: `must name its type with __typename, one of ${of.name}'s: ${listOf(names)}`,
        });
      }
      return;
    }
    const problem = leafProblem(each, of, false);
    if (problem !== undefined) {
      problems.push({ path: at, message: problem });
    }
  };
  check(value, type, path);
  return problems;
}
