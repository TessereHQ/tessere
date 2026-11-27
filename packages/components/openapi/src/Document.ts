import { Validator } from '@seriousme/openapi-schema-validator';
import { duplicateIds, operationsOf } from './Operations';
import { isRecord, toPointer } from './Pointer';

/** The versions of OpenAPI that are read. */
export type OpenApiVersion = '3.0' | '3.1';

/** An OpenAPI document that `readDocument` checked: its version, and its data. */
export type OpenApiDocument = {
  readonly version: OpenApiVersion;
  readonly data: Readonly<Record<string, unknown>>;
};

/** A document that can't be used, with every reason. */
export class OpenApiDocumentError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join('\n'));
    this.name = 'OpenApiDocumentError';
  }
}

// Every `$ref` of the document that isn't to a place in it, with where it is.
function externalRefs(value: unknown, keys: (string | number)[] = []): { ref: string; at: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => externalRefs(item, [...keys, index]));
  }
  if (!isRecord(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([key, entry]) =>
    key === '$ref' && typeof entry === 'string' && !entry.startsWith('#')
      ? [{ ref: entry, at: toPointer(keys) }]
      : externalRefs(entry, [...keys, key]),
  );
}

// The document's version, or why it can't be read.
function versionOf(data: Record<string, unknown>): { version: OpenApiVersion } | { problem: string } {
  const { openapi, swagger } = data;
  if (typeof openapi === 'string') {
    if (/^3\.0\.\d+$/.test(openapi)) {
      return { version: '3.0' };
    }
    if (/^3\.1\.\d+$/.test(openapi)) {
      return { version: '3.1' };
    }
    return { problem: `The OpenAPI version '${openapi}' isn't supported: the document must be OpenAPI 3.0 or 3.1` };
  }
  if (swagger !== undefined) {
    return { problem: "Swagger 2.0 isn't supported: convert the document to OpenAPI 3.0 or 3.1" };
  }
  return { problem: "The document has no 'openapi' version: it must be OpenAPI 3.0 or 3.1" };
}

/**
 * Checks that `spec` is an OpenAPI 3.0 or 3.1 document that can be used:
 * valid against the specification's schema, in one file, and with
 * operationIds that each name one operation, which the specification asks
 * for and its schema can't say.
 *
 * @throws OpenApiDocumentError if it isn't, with every reason.
 */
export async function readDocument(spec: unknown): Promise<OpenApiDocument> {
  if (!isRecord(spec)) {
    throw new OpenApiDocumentError([
      'The OpenAPI document must be an object, as %yaml(...)% or %json(...)% reads a file',
    ]);
  }
  const read = versionOf(spec);
  if ('problem' in read) {
    throw new OpenApiDocumentError([read.problem]);
  }
  const { version } = read;
  const external = externalRefs(spec);
  if (external.length > 0) {
    throw new OpenApiDocumentError(
      external.map(
        ({ ref, at }) =>
          `The document refers to another file, '${ref}', at ${at || '/'}: bundle it into one file first, such as with redocly bundle`,
      ),
    );
  }
  const { valid, errors } = await new Validator().validate(structuredClone(spec));
  // The validator stops at the first error it finds.
  if (!valid) {
    const listed =
      typeof errors === 'string'
        ? [errors]
        : (errors ?? []).map(({ instancePath, message }) => `${instancePath || '/'} ${message ?? 'is not valid'}`);
    throw new OpenApiDocumentError([`The document isn't valid OpenAPI ${version}: ${listed.join('; ')}`]);
  }
  // An operationId that two operations have would name either of them.
  const duplicates = duplicateIds(operationsOf(spec));
  if (duplicates.length > 0) {
    throw new OpenApiDocumentError(
      duplicates.map(
        ({ id, operations }) =>
          `The document gives the operationId '${id}' to more than one operation: ${operations.map(({ method, path }) => `${method} ${path}`).join(', ')}`,
      ),
    );
  }
  return { version, data: spec };
}
