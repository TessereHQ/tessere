import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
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

// An Ajv for the document's copies: one that applies defaults, for requests,
// whose values the handlers then read with them, and one that doesn't, for
// responses, which are sent as they are, and for explanations.
function ajvFor(data: Readonly<Record<Direction, Record<string, unknown>>>, useDefaults: boolean): Ajv2020 {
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
  for (const direction of ['request', 'response'] as const) {
    ajv.addSchema(data[direction], DOCUMENT_IDS[direction]);
  }
  return ajv;
}

/**
 * The document's schemas, compiled: validators for the places of requests
 * and responses, compiled when the service starts, and the explainer of the
 * values they refuse.
 */
export class Compiler {
  readonly explainer: Explainer;
  private readonly data: Readonly<Record<Direction, Record<string, unknown>>>;
  private readonly applying: Ajv2020;
  private readonly checking: Ajv2020;

  constructor(document: OpenApiDocument) {
    this.data = { request: documentFor(document, 'request'), response: documentFor(document, 'response') };
    this.applying = ajvFor(this.data, true);
    this.checking = ajvFor(this.data, false);
    this.explainer = new Explainer(this.checking, this.resolve);
  }

  /** The schema an absolute `$ref` of a copy names. */
  readonly resolve = (ref: string): unknown => {
    for (const direction of ['request', 'response'] as const) {
      const id = `${DOCUMENT_IDS[direction]}#`;
      if (ref.startsWith(id)) {
        return valueAt(this.data[direction], decodeURIComponent(ref.slice(id.length)));
      }
    }
    return undefined;
  };

  /** The schema at a place of a direction's copy of the document. */
  schemaAt(direction: Direction, pointer: string): unknown {
    return valueAt(this.data[direction], pointer);
  }

  /**
   * A validator for the schema at a place of the document: for a request,
   * one that applies the schema's defaults to the value it checks.
   *
   * @throws Error if the schema can't be compiled, such as for a pattern
   *   that isn't a regular expression.
   */
  compile(direction: Direction, pointer: string): ValidateFunction {
    const fragment = (parsePointer(pointer) ?? [])
      .map((key) => `/${encodeURIComponent(key.replaceAll('~', '~0').replaceAll('/', '~1'))}`)
      .join('');
    const ajv = direction === 'request' ? this.applying : this.checking;
    return ajv.compile({ $ref: `${DOCUMENT_IDS[direction]}#${fragment}` });
  }
}
