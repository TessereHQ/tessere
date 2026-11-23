// The documents of a script's operations: filters, updates, pipelines and the
// documents to store, written in the script and never an expression. A value
// that a run gives is a parameter, written as a whole string ":name", whose
// value params gives. MongoDB reads a value by where it is: a key of a filter
// is a field, an object whose keys start with $ is an operator, and in an
// aggregation expression a string that starts with $ is a field path. So a
// document is read here once, by the same rules, to know where each parameter
// is, and how its value is sent so that MongoDB can only read it as a value.
import { child, dataOf, TYPED, typedOf, ValueError } from './Values';
import type { Typed } from './Values';

// Where a document, or a value in it, is.
//   filter      a filter: its keys are fields, or operators such as $or.
//   condition   what a filter's field holds: a value, or operators such as $gt.
//   pull        what $pull holds for a field: a condition, of which a
//               parameter can't be a document, whose keys would be conditions.
//   expression  an aggregation expression, where "$total" is a field path.
//   literal     what $literal holds: a value MongoDB reads as it is.
//   data        a document to store, or a value of a field to set.
//   names       names of fields, collections or variables, and sort orders.
//   update      an update: update operators, such as $set, or a pipeline.
//   pipeline    a pipeline: a list of stages.
//   count       a whole number of documents, as $limit and $skip take.
export type Context =
  'filter' | 'condition' | 'pull' | 'expression' | 'literal' | 'data' | 'names' | 'update' | 'pipeline' | 'count';

// How a parameter's value is sent: as the value; inside $literal, in an
// expression; as a whole number; or as a value that isn't a document.
type Use = 'value' | 'expression' | 'count' | 'notDocument';

/** A document of the script, read: what it holds, and where its parameters are. */
export type Template =
  | { readonly kind: 'constant'; readonly value: unknown }
  | { readonly kind: 'object'; readonly entries: readonly (readonly [string, Template])[] }
  | { readonly kind: 'array'; readonly items: readonly Template[] }
  | { readonly kind: 'param'; readonly name: string; readonly use: Use; readonly type: Typed | undefined };

/** A document of the script that the connector doesn't send, with where in it. */
export class DocumentError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = 'DocumentError';
  }
}

const PARAMETER = /^:([A-Za-z_][A-Za-z0-9_]*)$/;

// Operators that run JavaScript on the server, which MongoDB 8.0 deprecates.
// A parameter in one would be code a run gives.
const JAVASCRIPT: ReadonlySet<string> = new Set(['$where', '$function', '$accumulator']);

// Stages that write to a collection: aggregate only reads.
const WRITING: ReadonlySet<string> = new Set(['$out', '$merge']);

// The stages whose arguments are not all expressions, by what each key holds;
// '*' for the keys not named. Every other stage's argument is an expression,
// as for $project, $group and $set.
type Shape = Context | Readonly<Record<string, Context>>;
const STAGES: Readonly<Record<string, Shape>> = {
  $match: 'filter',
  $limit: 'count',
  $skip: 'count',
  $lookup: { pipeline: 'pipeline', let: 'expression', '*': 'names' },
  $unionWith: { pipeline: 'pipeline', '*': 'names' },
  $facet: { '*': 'pipeline' },
  $graphLookup: { startWith: 'expression', restrictSearchWithMatch: 'filter', '*': 'names' },
  $geoNear: {
    query: 'filter',
    near: 'condition',
    maxDistance: 'condition',
    minDistance: 'condition',
    distanceMultiplier: 'condition',
    '*': 'names',
  },
  $vectorSearch: { filter: 'filter', queryVector: 'data', limit: 'data', numCandidates: 'data', '*': 'names' },
  $search: 'data',
  $searchMeta: 'data',
  $sort: 'names',
  $count: 'names',
  $unwind: 'names',
  $sample: 'names',
  $collStats: 'names',
  $indexStats: 'names',
  $planCacheStats: 'names',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

/** The parameter a value is, `:name`, or undefined if it is none. */
export function parameterOf(value: unknown): string | undefined {
  return typeof value === 'string' ? PARAMETER.exec(value)?.[1] : undefined;
}

// A type the script names, as { "$oid" = ":id" }: an object of one key, in a
// place where it stands for a value.
function typedKey(value: Record<string, unknown>, context: Context): Typed | undefined {
  const keys = Object.keys(value);
  const [key] = keys;
  if (keys.length !== 1 || key === undefined || !TYPED.has(key)) {
    return undefined;
  }
  return ['condition', 'pull', 'expression', 'literal', 'data'].includes(context) ? (key as Typed) : undefined;
}

/**
 * Reads the documents of one operation, and gathers the names of their
 * parameters.
 */
export class DocumentReader {
  /** The parameters the documents use, in the order of their first use. */
  readonly names: string[] = [];

  /**
   * Reads a document, or a value, at `path`, for where it is.
   *
   * @throws DocumentError if it isn't what MongoDB takes there, or has a
   *   parameter where a value can't come from data.
   */
  read(value: unknown, context: Context, path: string): Template {
    const name = parameterOf(value);
    if (name !== undefined) {
      return this.parameter(name, context, path, undefined);
    }
    if (Array.isArray(value)) {
      return this.list(value, context, path);
    }
    if (isPlainObject(value)) {
      return this.object(value, context, path);
    }
    return this.scalar(value, context, path);
  }

  private parameter(name: string, context: Context, path: string, type: Typed | undefined): Template {
    switch (context) {
      case 'filter':
        throw new DocumentError(
          path,
          `a parameter can't be a whole filter, whose keys would come from data: write its fields, and :${name} as the value of one`,
        );
      case 'update':
        throw new DocumentError(
          path,
          `a parameter can't be a whole update, or what an update operator holds, whose keys would come from data: write its fields, and :${name} as the value of one`,
        );
      case 'pipeline':
        throw new DocumentError(
          path,
          `a parameter can't be a pipeline or a stage: write the stage, and :${name} in it`,
        );
      case 'names':
        throw new DocumentError(
          path,
          `a parameter can't be here, where MongoDB reads the names of fields, collections or variables, which come from the script`,
        );
      case 'count':
      case 'expression':
      case 'condition':
      case 'pull':
      case 'literal':
      case 'data':
        break;
    }
    if (!this.names.includes(name)) {
      this.names.push(name);
    }
    const use: Use =
      context === 'expression'
        ? 'expression'
        : context === 'count'
          ? 'count'
          : context === 'pull' && type === undefined
            ? 'notDocument'
            : 'value';
    return { kind: 'param', name, use, type };
  }

  private list(value: readonly unknown[], context: Context, path: string): Template {
    switch (context) {
      case 'filter':
        throw new DocumentError(path, 'a filter must be a document, as { status = "open" }');
      case 'count':
        throw new DocumentError(path, 'must be a whole number, 0 or more, or a parameter');
      case 'pipeline':
        return this.pipeline(value, path);
      case 'update':
        // An update written as a list is a pipeline of stages.
        return this.pipeline(value, path);
      case 'pull':
        return this.items(value, 'condition', path);
      case 'condition':
      case 'expression':
      case 'literal':
      case 'data':
      case 'names':
        return this.items(value, context, path);
    }
  }

  private items(value: readonly unknown[], context: Context, path: string): Template {
    return { kind: 'array', items: value.map((item, index) => this.read(item, context, child(path, index))) };
  }

  private object(value: Record<string, unknown>, context: Context, path: string): Template {
    const type = typedKey(value, context);
    if (type !== undefined) {
      return this.typed(type, value[type], context, child(path, type));
    }
    switch (context) {
      case 'filter':
        return this.filter(value, path);
      case 'update':
        return this.update(value, path);
      case 'pipeline':
        throw new DocumentError(path, 'a pipeline must be a list of stages, as [{ "$match" = { ... } }]');
      case 'count':
        throw new DocumentError(path, 'must be a whole number, 0 or more, or a parameter');
      case 'condition':
      case 'pull':
        return this.entries(value, path, (key) => {
          this.refuseJavaScript(key, path);
          return key === '$elemMatch' ? 'filter' : key === '$expr' ? 'expression' : 'condition';
        });
      case 'expression':
        return this.entries(value, path, (key) => {
          this.refuseJavaScript(key, path);
          return key === '$literal' ? 'literal' : 'expression';
        });
      case 'literal':
      case 'data':
      case 'names':
        return this.entries(value, path, () => context);
    }
  }

  private entries(value: Record<string, unknown>, path: string, contextOf: (key: string) => Context): Template {
    return {
      kind: 'object',
      entries: Object.entries(value).map(([key, item]) => [key, this.read(item, contextOf(key), child(path, key))]),
    };
  }

  private scalar(value: unknown, context: Context, path: string): Template {
    switch (context) {
      case 'filter':
        throw new DocumentError(path, 'a filter must be a document, as { status = "open" }');
      case 'update':
        throw new DocumentError(path, 'an update must be a document of update operators, such as $set, or a pipeline');
      case 'pipeline':
        throw new DocumentError(path, 'a pipeline must be a list of stages, as [{ "$match" = { ... } }]');
      case 'count':
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
          throw new DocumentError(path, 'must be a whole number, 0 or more, or a parameter');
        }
        return { kind: 'constant', value };
      case 'condition':
      case 'pull':
      case 'expression':
      case 'literal':
      case 'data':
      case 'names':
        return { kind: 'constant', value };
    }
  }

  // A type the script names, for a literal, which is converted now, or for a
  // parameter, whose value is converted when it is given.
  private typed(type: Typed, operand: unknown, context: Context, path: string): Template {
    const name = parameterOf(operand);
    if (name !== undefined) {
      return this.parameter(name, context, path, type);
    }
    try {
      return { kind: 'constant', value: typedOf(type, operand, path) };
    } catch (error) {
      if (error instanceof ValueError) {
        throw new DocumentError(path, error.message);
      }
      throw error;
    }
  }

  private refuseJavaScript(key: string, path: string): void {
    if (JAVASCRIPT.has(key)) {
      throw new DocumentError(
        child(path, key),
        `${key} runs JavaScript on the server, which MongoDB 8.0 deprecates and the connector doesn't send: write it with MongoDB's operators`,
      );
    }
  }

  private filter(value: Record<string, unknown>, path: string): Template {
    return {
      kind: 'object',
      entries: Object.entries(value).map(([key, item]) => {
        this.refuseJavaScript(key, path);
        const at = child(path, key);
        if (key === '$and' || key === '$or' || key === '$nor') {
          if (!Array.isArray(item)) {
            throw new DocumentError(at, `${key} takes a list of filters`);
          }
          return [key, this.items(item, 'filter', at)];
        }
        return [key, this.read(item, key === '$expr' ? 'expression' : 'condition', at)];
      }),
    };
  }

  private update(value: Record<string, unknown>, path: string): Template {
    return {
      kind: 'object',
      entries: Object.entries(value).map(([operator, fields]) => {
        const at = child(path, operator);
        if (!operator.startsWith('$')) {
          throw new DocumentError(
            at,
            'an update is made of update operators, such as $set; replaceOne and findOneAndReplace replace a whole document',
          );
        }
        if (parameterOf(fields) !== undefined) {
          return [operator, this.read(fields, 'update', at)];
        }
        if (!isPlainObject(fields)) {
          throw new DocumentError(at, `${operator} takes a document of fields, as { status = "paid" }`);
        }
        const context: Context = operator === '$rename' ? 'names' : operator === '$pull' ? 'pull' : 'data';
        return [operator, this.entries(fields, at, () => context)];
      }),
    };
  }

  private pipeline(value: readonly unknown[], path: string): Template {
    return {
      kind: 'array',
      items: value.map((stage, index) => {
        const at = child(path, index);
        if (parameterOf(stage) !== undefined) {
          return this.read(stage, 'pipeline', at);
        }
        const keys = isPlainObject(stage) ? Object.keys(stage) : [];
        const [name] = keys;
        if (!isPlainObject(stage) || keys.length !== 1 || !name?.startsWith('$')) {
          throw new DocumentError(at, 'a stage is a document of one key, its name, as { "$match" = { ... } }');
        }
        const where = child(at, name);
        if (WRITING.has(name)) {
          throw new DocumentError(
            where,
            `${name} writes to a collection, and aggregate only reads: write with insertMany, updateMany or the other writes`,
          );
        }
        return { kind: 'object', entries: [[name, this.stage(stage[name], STAGES[name] ?? 'expression', where)]] };
      }),
    };
  }

  private stage(argument: unknown, shape: Shape, path: string): Template {
    if (typeof shape === 'string') {
      return this.read(argument, shape, path);
    }
    if (parameterOf(argument) !== undefined) {
      return this.read(argument, 'pipeline', path);
    }
    if (!isPlainObject(argument)) {
      return this.read(argument, shape['*'] ?? 'names', path);
    }
    return this.entries(argument, path, (key) => shape[key] ?? shape['*'] ?? 'names');
  }
}

/**
 * A document as it is sent: a copy of what the script wrote, with the value
 * of each parameter where it is, sent as the template says.
 *
 * @throws ValueError if a value is not what it must be, naming it.
 */
export function fill(template: Template, params: Readonly<Record<string, unknown>>): unknown {
  switch (template.kind) {
    case 'constant':
      return template.value;
    case 'object':
      return Object.fromEntries(template.entries.map(([key, value]) => [key, fill(value, params)]));
    case 'array':
      return template.items.map((item) => fill(item, params));
    case 'param': {
      const path = child('params', template.name);
      const data = dataOf(params[template.name], path);
      const value = template.type === undefined ? data : typedOf(template.type, data, path);
      switch (template.use) {
        case 'value':
          return value;
        case 'expression':
          return { $literal: value };
        case 'count':
          if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
            throw new ValueError(path, 'must be a whole number, 0 or more');
          }
          return value;
        case 'notDocument':
          if (isPlainObject(value)) {
            throw new ValueError(path, "can't be a document here, where $pull would read its keys as conditions");
          }
          return value;
      }
    }
  }
}
