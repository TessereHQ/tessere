import { Ajv2020 } from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import type { OpenApiDocument } from './Document';
import { Explainer } from './Explain';
import { parsePointer, valueAt } from './Pointer';
import { DOCUMENT_IDS, documentFor } from './Schemas';
import type { Direction } from './Schemas';

// ajv-formats is CommonJS, whose default export arrives as the module itself
// or under `default`, depending on how it is loaded.
const addFormats = (formats as unknown as { default?: typeof formats }).default ?? formats;

const INT32 = 2 ** 31;

const DIRECTIONS: readonly Direction[] = ['request', 'response'];

/**
 * Whether a value matches the schema a validator was compiled for. One that
 * applies defaults also gives the value what its schema has for the
 * properties it leaves out.
 */
export type Validate = (value: unknown) => boolean;

/** How a validator is compiled. */
export type CompileOptions = {
  /**
   * Whether the validator applies the schema's defaults to the value it
   * checks, as a server does to a request it reads, and a client mustn't to
   * one it sends. Undefined for true for a request, and false for a response.
   */
  readonly defaults?: boolean | undefined;
};

// An Ajv that reads the document's copies: one that applies defaults, or one
// that doesn't.
function createAjv(useDefaults: boolean): Ajv2020 {
  const ajv = new Ajv2020({
    allErrors: true,
    // The document holds keywords of OpenAPI's, such as discriminator,
    // example and xml, which check nothing.
    strict: false,
    validateSchema: false,
    logger: false,
    useDefaults,
  });
  addFormats(ajv);
  ajv.addFormat('int32', {
    type: 'number',
    validate: (value: number) => Number.isInteger(value) && value >= -INT32 && value < INT32,
  });
  return ajv;
}

/**
 * The document's schemas, compiled: validators for the places of requests
 * and responses, and the explainer of the values they refuse. Each
 * direction's copy of the document, and each validator, is made when it is
 * first asked for, so that a document costs only what is used of it.
 */
export class Compiler {
  private readonly copies: Partial<Record<Direction, Record<string, unknown>>> = {};
  // The Ajv that applies defaults, and the one that doesn't, each of which
  // holds every copy made so far.
  private readonly ajvs = new Map<boolean, Ajv2020>();
  private explaining: Explainer | undefined;

  constructor(private readonly document: OpenApiDocument) {}

  /** Says what is wrong with a value that a validator refused. */
  get explainer(): Explainer {
    this.explaining ??= new Explainer(this.ajv(false), this.resolve);
    return this.explaining;
  }

  /** The schema an absolute `$ref` of a copy names. */
  readonly resolve = (ref: string): unknown => {
    for (const direction of DIRECTIONS) {
      const id = `${DOCUMENT_IDS[direction]}#`;
      if (ref.startsWith(id)) {
        return valueAt(this.copy(direction), decodeURIComponent(ref.slice(id.length)));
      }
    }
    return undefined;
  };

  /** The schema at a place of a direction's copy of the document. */
  schemaAt(direction: Direction, pointer: string): unknown {
    return valueAt(this.copy(direction), pointer);
  }

  /**
   * A validator for the schema at a place of the document.
   *
   * @throws Error if the schema can't be compiled, such as for a pattern
   *   that isn't a regular expression.
   */
  compile(direction: Direction, pointer: string, options: CompileOptions = {}): Validate {
    this.copy(direction);
    const fragment = (parsePointer(pointer) ?? [])
      .map((key) => `/${encodeURIComponent(key.replaceAll('~', '~0').replaceAll('/', '~1'))}`)
      .join('');
    const validate = this.ajv(options.defaults ?? direction === 'request').compile({
      $ref: `${DOCUMENT_IDS[direction]}#${fragment}`,
    });
    return (value) => validate(value);
  }

  // A direction's copy of the document, which every Ajv reads under the
  // copy's id. A schema of a copy refers only to its own copy, so an Ajv
  // needs a copy only once something has been read from it.
  private copy(direction: Direction): Record<string, unknown> {
    let data = this.copies[direction];
    if (data === undefined) {
      data = documentFor(this.document, direction);
      this.copies[direction] = data;
      for (const ajv of this.ajvs.values()) {
        ajv.addSchema(data, DOCUMENT_IDS[direction]);
      }
    }
    return data;
  }

  private ajv(useDefaults: boolean): Ajv2020 {
    let ajv = this.ajvs.get(useDefaults);
    if (ajv === undefined) {
      ajv = createAjv(useDefaults);
      for (const direction of DIRECTIONS) {
        const data = this.copies[direction];
        if (data !== undefined) {
          ajv.addSchema(data, DOCUMENT_IDS[direction]);
        }
      }
      this.ajvs.set(useDefaults, ajv);
    }
    return ajv;
  }
}
