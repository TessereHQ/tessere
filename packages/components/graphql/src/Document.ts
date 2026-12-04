import type {
  DocumentNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  OperationDefinitionNode,
  SelectionSetNode,
  ValidationRule,
} from 'graphql';
import {
  GraphQLError,
  Kind,
  NoSchemaIntrospectionCustomRule,
  parse,
  recommendedRules,
  specifiedRules,
  validate,
} from 'graphql';

/** The kinds of operation of a document. */
export type OperationType = 'query' | 'mutation' | 'subscription';

/** How a document is validated, besides GraphQL's own rules. */
export type DocumentRules = {
  /**
   * Whether it may ask for introspection, `__schema` and `__type`, with
   * which a client reads the schema. Without it, validation doesn't suggest
   * names either, such as "Did you mean `orders`?". True if not given.
   */
  readonly introspection?: boolean | undefined;
  /**
   * How deep fields may nest, counting each field of a selection, and not
   * fragments, nor the fields of introspection. Undefined for any depth.
   */
  readonly maxDepth?: number | undefined;
};

// GraphQL validates no more errors than this, as graphql-js does by default.
const MAX_ERRORS = 100;

/**
 * Parses a document.
 *
 * @throws GraphQLError for a document that can't be parsed, with where.
 */
export function parseDocument(text: string): DocumentNode {
  return parse(text);
}

/**
 * The errors of a document against a schema: GraphQL's validation, with
 * graphql-js's recommended rules, which limit how deep introspection nests,
 * introspection refused unless allowed, and the depth of its fields checked.
 * Empty for a document that passes.
 */
export function validateDocument(
  schema: GraphQLSchema,
  document: DocumentNode,
  rules: DocumentRules = {},
): readonly GraphQLError[] {
  const introspection = rules.introspection ?? true;
  const all: ValidationRule[] = [...specifiedRules, ...recommendedRules];
  if (!introspection) {
    all.push(NoSchemaIntrospectionCustomRule);
  }
  const errors = validate(schema, document, all, { maxErrors: MAX_ERRORS, hideSuggestions: !introspection });
  if (errors.length > 0 || rules.maxDepth === undefined) {
    return errors;
  }
  return checkDepth(document, rules.maxDepth);
}

/**
 * The operation of a document that a request runs: the one `operationName`
 * names, or else the document's only one.
 *
 * @returns The operation, or GraphQL's error, with graphql-js's message, for
 *   a document without operations, a name that none of its operations has,
 *   or none for a document of several.
 */
export function selectOperation(
  document: DocumentNode,
  operationName: string | undefined,
): OperationDefinitionNode | GraphQLError {
  const operations = document.definitions.filter(
    (definition): definition is OperationDefinitionNode => definition.kind === Kind.OPERATION_DEFINITION,
  );
  if (operationName !== undefined) {
    const named = operations.find((operation) => operation.name?.value === operationName);
    return named ?? new GraphQLError(`Unknown operation named "${operationName}".`);
  }
  if (operations.length === 0) {
    return new GraphQLError('Must provide an operation.');
  }
  const [only] = operations;
  if (operations.length > 1 || only === undefined) {
    return new GraphQLError('Must provide operation name if query contains multiple operations.');
  }
  return only;
}

/** The kind of an operation: `query`, `mutation` or `subscription`. */
export function operationTypeOf(operation: OperationDefinitionNode): OperationType {
  return operation.operation;
}

// The errors of the operations that nest fields deeper than `maxDepth`. A
// fragment's depth is reckoned once, however often it is spread, so that a
// document can't make the check slow.
function checkDepth(document: DocumentNode, maxDepth: number): readonly GraphQLError[] {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  const depths = new Map<string, number>();
  const visiting = new Set<string>();

  // How deep the fields of a selection set nest, 1 for fields without
  // fields of their own, and 0 for none.
  const depthOf = (selectionSet: SelectionSetNode): number => {
    let deepest = 0;
    for (const selection of selectionSet.selections) {
      let depth: number;
      if (selection.kind === Kind.FIELD) {
        // The fields of introspection, which graphql-js limits itself.
        if (selection.name.value.startsWith('__')) {
          continue;
        }
        depth = 1 + (selection.selectionSet === undefined ? 0 : depthOf(selection.selectionSet));
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        depth = depthOf(selection.selectionSet);
      } else {
        depth = fragmentDepth(selection.name.value);
      }
      deepest = Math.max(deepest, depth);
    }
    return deepest;
  };
  const fragmentDepth = (name: string): number => {
    const known = depths.get(name);
    if (known !== undefined) {
      return known;
    }
    const fragment = fragments.get(name);
    // Validation refuses a fragment that is missing, or spreads itself.
    if (fragment === undefined || visiting.has(name)) {
      return 0;
    }
    visiting.add(name);
    const depth = depthOf(fragment.selectionSet);
    visiting.delete(name);
    depths.set(name, depth);
    return depth;
  };

  const errors: GraphQLError[] = [];
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) {
      continue;
    }
    const depth = depthOf(definition.selectionSet);
    if (depth > maxDepth) {
      const name = definition.name === undefined ? 'The operation' : `The operation "${definition.name.value}"`;
      errors.push(
        new GraphQLError(`${name} nests fields ${String(depth)} deep: fields may nest only ${String(maxDepth)} deep.`, {
          nodes: definition,
        }),
      );
    }
  }
  return errors;
}
