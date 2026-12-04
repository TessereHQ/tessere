import type { DefinitionNode, DocumentNode, GraphQLField, GraphQLObjectType, GraphQLSchema } from 'graphql';
import {
  GraphQLError,
  Kind,
  Source,
  buildASTSchema,
  isInterfaceType,
  isObjectType,
  isUnionType,
  parse,
  validateSchema,
} from 'graphql';
import { validateSDL } from 'graphql/validation/validate';
import { GraphqlError } from './Errors';

// What a schema's problem is called by, in its message: where it is, for a
// schema of one text, its line, and of several, its file too.
function placeOf(error: GraphQLError, several: boolean): string {
  const location = error.locations?.[0];
  if (location === undefined) {
    return '';
  }
  const file = several && error.source !== undefined ? `file ${error.source.name}, ` : '';
  return `${file}line ${String(location.line)}: `;
}

// The error for a schema that can't be read, with each of its problems.
function invalid(what: string, errors: readonly GraphQLError[], several: boolean): GraphqlError {
  const problems = errors.map((error) => `${placeOf(error, several)}${error.message}`);
  const message =
    problems.length === 1
      ? `${what} can't read its schema: ${problems[0] ?? ''}`
      : `${what} can't read its schema:\n${problems.map((problem) => `- ${problem}`).join('\n')}`;
  return new GraphqlError(message, 'GRAPHQL_INVALID_SCHEMA', { problems });
}

/**
 * Reads a schema from the text of its SDL, or a list of texts, for a schema
 * in several files, which are read as one: a type of one file may refer to a
 * type of another, and `extend type` adds to it.
 *
 * @param sdl The text, or texts, as `%file("schema.graphql")%` reads them.
 * @param what Names the component in an error, such as `GraphqlListener 'api'`.
 * @throws GraphqlError `GRAPHQL_INVALID_SCHEMA` if `sdl` isn't text, a text
 *   can't be parsed, or the schema isn't valid, naming the file, by its place
 *   in a list, and the line of each problem.
 */
export function loadSchema(sdl: unknown, what: string): GraphQLSchema {
  const texts: readonly unknown[] | undefined = typeof sdl === 'string' ? [sdl] : Array.isArray(sdl) ? sdl : undefined;
  if (texts === undefined || texts.length === 0 || !texts.every((text) => typeof text === 'string')) {
    throw new GraphqlError(
      `${what}: schema must be the text of a GraphQL schema, as %file("schema.graphql")% reads it, or a list of them`,
      'GRAPHQL_INVALID_SCHEMA',
    );
  }
  const several = texts.length > 1;
  const definitions: DefinitionNode[] = [];
  for (const [index, text] of texts.entries()) {
    try {
      definitions.push(...parse(new Source(text, String(index + 1))).definitions);
    } catch (error) {
      if (error instanceof GraphQLError) {
        throw invalid(what, [error], several);
      }
      throw error;
    }
  }
  const document: DocumentNode = { kind: Kind.DOCUMENT, definitions };
  const errors = validateSDL(document);
  if (errors.length > 0) {
    throw invalid(what, errors, several);
  }
  const schema = buildASTSchema(document, { assumeValidSDL: true });
  const problems = validateSchema(schema);
  if (problems.length > 0) {
    throw invalid(what, problems, several);
  }
  return schema;
}

/** A field of an object type, found by its schema coordinate. */
export type SchemaField = {
  readonly type: GraphQLObjectType;
  readonly field: GraphQLField<unknown, unknown>;
};

/**
 * Finds a field of an object type by its schema coordinate, `<Type>.<field>`,
 * such as `Query.order` or `Order.customer`.
 *
 * @returns The field, or what is wrong with the coordinate, as the end of a
 *   sentence: not a coordinate, a type the schema doesn't have, or isn't an
 *   object type, or a field the type doesn't have, listing those it has.
 */
export function findField(schema: GraphQLSchema, coordinate: string): SchemaField | string {
  const match = /^([_A-Za-z][_0-9A-Za-z]*)\.([_A-Za-z][_0-9A-Za-z]*)$/.exec(coordinate);
  if (match === null) {
    return `"${coordinate}" isn't a field's coordinate, <Type>.<field>, such as Query.order`;
  }
  const [, typeName = '', fieldName = ''] = match;
  const type = schema.getType(typeName);
  if (type === undefined) {
    return `the schema has no type ${typeName}`;
  }
  if (!isObjectType(type)) {
    return `${typeName} isn't an object type, whose fields are resolved`;
  }
  const fields = type.getFields();
  const field = Object.hasOwn(fields, fieldName) ? fields[fieldName] : undefined;
  if (field === undefined) {
    return `${typeName} has no field ${fieldName}. Its fields: ${Object.keys(fields).join(', ')}`;
  }
  return { type, field };
}

/**
 * Finds an object type by its name, whose fields are resolved, such as
 * `Order`.
 *
 * @returns The type, or what is wrong with the name, as the end of a
 *   sentence: a type the schema doesn't have; an interface, whose fields are
 *   resolved on the object types that implement it, which it lists; a union,
 *   which has no fields, listing its types; or a type of another kind.
 */
export function findObjectType(schema: GraphQLSchema, name: string): GraphQLObjectType | string {
  const type = schema.getType(name);
  if (type === undefined) {
    return `the schema has no type ${name}`;
  }
  if (isObjectType(type)) {
    return type;
  }
  if (isInterfaceType(type)) {
    const objects = schema.getPossibleTypes(type).map((each) => each.name);
    return objects.length === 0
      ? `${name} is an interface, whose fields are resolved on the object types that implement it, of which it has none`
      : `${name} is an interface, whose fields are resolved on the object types that implement it: ${objects.join(', ')}`;
  }
  if (isUnionType(type)) {
    const objects = type.getTypes().map((each) => each.name);
    return `${name} is a union, which has no fields of its own: its object types' are resolved, ${objects.join(', ')}`;
  }
  return `${name} isn't an object type, whose fields are resolved`;
}
