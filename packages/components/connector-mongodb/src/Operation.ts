// An operation of the connector: what a Query holds, and what a step gives
// when it runs an operation of its own. It is read once, so that a document
// MongoDB wouldn't take, or a parameter where a value can't come from data,
// is found before anything is sent.
import { DocumentError, DocumentReader, fill, parameterOf } from './Documents';
import type { Context, Template } from './Documents';
import { ValueError } from './Values';

/** The operations a MongoDB connector runs. */
export type OperationName =
  | 'find'
  | 'count'
  | 'aggregate'
  | 'insertOne'
  | 'insertMany'
  | 'updateOne'
  | 'updateMany'
  | 'replaceOne'
  | 'deleteOne'
  | 'deleteMany'
  | 'findOneAndUpdate'
  | 'findOneAndReplace'
  | 'findOneAndDelete';

/** The documents and options an operation may take. */
export type Part =
  | 'filter'
  | 'projection'
  | 'sort'
  | 'skip'
  | 'limit'
  | 'pipeline'
  | 'document'
  | 'documents'
  | 'update'
  | 'replacement'
  | 'upsert';

export const PARTS: readonly Part[] = [
  'filter',
  'projection',
  'sort',
  'skip',
  'limit',
  'pipeline',
  'document',
  'documents',
  'update',
  'replacement',
  'upsert',
];

// What each operation needs, and may take besides.
const TAKES: Readonly<Record<OperationName, { readonly needs: readonly Part[]; readonly may: readonly Part[] }>> = {
  find: { needs: [], may: ['filter', 'projection', 'sort', 'skip', 'limit'] },
  count: { needs: [], may: ['filter'] },
  aggregate: { needs: ['pipeline'], may: [] },
  insertOne: { needs: ['document'], may: [] },
  insertMany: { needs: ['documents'], may: [] },
  updateOne: { needs: ['filter', 'update'], may: ['upsert'] },
  updateMany: { needs: ['filter', 'update'], may: ['upsert'] },
  replaceOne: { needs: ['filter', 'replacement'], may: ['upsert'] },
  deleteOne: { needs: ['filter'], may: [] },
  deleteMany: { needs: ['filter'], may: [] },
  findOneAndUpdate: { needs: ['filter', 'update'], may: ['projection', 'sort', 'upsert'] },
  findOneAndReplace: { needs: ['filter', 'replacement'], may: ['projection', 'sort', 'upsert'] },
  findOneAndDelete: { needs: ['filter'], may: ['projection', 'sort'] },
};

const OPERATIONS = Object.keys(TAKES) as OperationName[];

const READS: ReadonlySet<OperationName> = new Set(['find', 'count', 'aggregate']);

// How MongoDB reads each document, and so each parameter in it.
const CONTEXT: Readonly<Record<Exclude<Part, 'upsert'>, Context>> = {
  filter: 'filter',
  projection: 'expression',
  sort: 'names',
  skip: 'count',
  limit: 'count',
  pipeline: 'pipeline',
  document: 'data',
  documents: 'data',
  update: 'update',
  replacement: 'data',
};

/** An operation, read. */
export type Operation = {
  readonly collection: string;
  readonly operation: OperationName;
  /** Whether it changes documents. */
  readonly writes: boolean;
  /** The parameters its documents use, in the order of their first use. */
  readonly names: readonly string[];
  readonly parts: Readonly<Partial<Record<Exclude<Part, 'upsert'>, Template>>>;
  readonly upsert: boolean;
};

/** An operation's documents, as they are sent. */
export type Filled = {
  filter?: Record<string, unknown>;
  projection?: Record<string, unknown>;
  sort?: Record<string, unknown>;
  skip?: number;
  limit?: number;
  pipeline?: Record<string, unknown>[];
  document?: Record<string, unknown>;
  documents?: Record<string, unknown>[];
  update?: Record<string, unknown> | Record<string, unknown>[];
  replacement?: Record<string, unknown>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function list(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/**
 * Reads an operation: its collection, its name, and the documents it takes.
 *
 * @throws DocumentError if it misses a document it needs, gives one it
 *   doesn't take, or a document MongoDB wouldn't take, naming where.
 */
export function readOperation(spec: Readonly<Record<string, unknown>>): Operation {
  const { collection, operation, upsert } = spec;
  if (typeof collection !== 'string' || collection === '') {
    throw new DocumentError('collection', 'collection must be the name of a collection');
  }
  if (typeof operation !== 'string' || !(OPERATIONS as string[]).includes(operation)) {
    throw new DocumentError('operation', `operation must be one of ${list(OPERATIONS)}`);
  }
  const name = operation as OperationName;
  const { needs, may } = TAKES[name];
  const given = PARTS.filter((part) => spec[part] !== undefined);
  const extra = given.filter((part) => !needs.includes(part) && !may.includes(part));
  if (extra.length > 0) {
    const takes = [...needs, ...may];
    throw new DocumentError(
      extra[0] ?? 'operation',
      `${name} takes no ${list(extra)}${takes.length > 0 ? `; it takes ${list(takes)}` : ''}`,
    );
  }
  const missing = needs.filter((part) => spec[part] === undefined);
  if (missing.length > 0) {
    throw new DocumentError(
      missing[0] ?? 'operation',
      `${name} needs ${list(missing)}${missing.includes('filter') ? '; a filter of {} matches every document' : ''}`,
    );
  }
  if (upsert !== undefined && typeof upsert !== 'boolean') {
    throw new DocumentError('upsert', 'upsert must be true or false');
  }
  const reader = new DocumentReader();
  const parts: Partial<Record<Exclude<Part, 'upsert'>, Template>> = {};
  for (const part of given) {
    if (part !== 'upsert') {
      checkShape(part, spec[part]);
      parts[part] = reader.read(spec[part], CONTEXT[part], part);
    }
  }
  return {
    collection,
    operation: name,
    writes: !READS.has(name),
    names: reader.names,
    parts,
    upsert: upsert === true,
  };
}

// What each document must be, where MongoDB takes only one form.
function checkShape(part: Exclude<Part, 'upsert'>, value: unknown): void {
  const isParameter = parameterOf(value) !== undefined;
  switch (part) {
    case 'projection':
    case 'sort':
      if (!isPlainObject(value)) {
        throw new DocumentError(part, `${part} must be a document, as { "total": 1 }`);
      }
      return;
    case 'document':
    case 'replacement':
      if (!isParameter && !isPlainObject(value)) {
        throw new DocumentError(part, `${part} must be a document, or a parameter whose value is one`);
      }
      if (part === 'replacement' && isPlainObject(value)) {
        const operator = Object.keys(value).find((key) => key.startsWith('$'));
        if (operator !== undefined) {
          throw new DocumentError(
            `replacement.${operator}`,
            'a replacement is a whole document, whose keys are fields, not operators: updateOne changes some of its fields',
          );
        }
      }
      return;
    case 'documents':
      if (!isParameter && !Array.isArray(value)) {
        throw new DocumentError(part, 'documents must be a list of documents, or a parameter whose value is one');
      }
      return;
    case 'filter':
    case 'skip':
    case 'limit':
    case 'pipeline':
    case 'update':
      return;
  }
}

/**
 * An operation's documents as they are sent, with the values of params.
 *
 * @throws ValueError if a value is not what it must be where it is.
 */
export function fillOperation(operation: Operation, params: Readonly<Record<string, unknown>>): Filled {
  const filled = Object.fromEntries(
    Object.entries(operation.parts).map(([part, template]) => [part, fill(template, params)]),
  ) as Filled;
  const { document, replacement, documents } = filled as Record<string, unknown>;
  if (document !== undefined && !isPlainObject(document)) {
    throw new ValueError(where(operation, 'document'), 'must be a document');
  }
  if (replacement !== undefined && !isPlainObject(replacement)) {
    throw new ValueError(where(operation, 'replacement'), 'must be a document');
  }
  if (documents !== undefined && (!Array.isArray(documents) || !documents.every((item) => isPlainObject(item)))) {
    throw new ValueError(where(operation, 'documents'), 'must be a list of documents');
  }
  return filled;
}

// Where a document's value came from: the parameter it is, or the part.
function where(operation: Operation, part: 'document' | 'replacement' | 'documents'): string {
  const template = operation.parts[part];
  return template?.kind === 'param' ? `params.${template.name}` : part;
}
