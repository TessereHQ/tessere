import { describe, expect, it } from '@jest/globals';
import { Compiler } from './Compiler';
import type { OpenApiDocument } from './Document';

function document(schemas: Record<string, unknown>, version: OpenApiDocument['version'] = '3.1'): OpenApiDocument {
  return {
    version,
    data: { openapi: `${version}.0`, info: { title: 'T', version: '1' }, paths: {}, components: { schemas } },
  };
}

const ORDER = {
  type: 'object',
  properties: {
    id: { type: 'string', readOnly: true },
    secret: { type: 'string', writeOnly: true },
    quantity: { type: 'integer', default: 1 },
    item: { $ref: '#/components/schemas/Item' },
  },
  required: ['id', 'secret'],
};
const ITEM = { type: 'object', properties: { sku: { type: 'string', pattern: '^[A-Z]+$' } } };
const AT = '/components/schemas/Order';

describe('a validator of a place of the document', () => {
  it('checks a value against the schema there, through its $refs', () => {
    const validate = new Compiler(document({ Order: ORDER, Item: ITEM })).compile('request', AT);
    expect(validate({ secret: 's', item: { sku: 'TEA' } })).toBe(true);
    expect(validate({ secret: 's', item: { sku: 'tea' } })).toBe(false);
    expect(validate({ secret: 's', quantity: 'two' })).toBe(false);
  });

  it("applies the schema's defaults for a request, and not for a response, unless it is told otherwise", () => {
    const compiler = new Compiler(document({ Order: ORDER, Item: ITEM }));
    const received: Record<string, unknown> = { secret: 's' };
    expect(compiler.compile('request', AT)(received)).toBe(true);
    expect(received).toEqual({ secret: 's', quantity: 1 });

    const sent: Record<string, unknown> = { secret: 's' };
    expect(compiler.compile('request', AT, { defaults: false })(sent)).toBe(true);
    expect(sent).toEqual({ secret: 's' });

    const answered: Record<string, unknown> = { id: 'a' };
    expect(compiler.compile('response', AT)(answered)).toBe(true);
    expect(answered).toEqual({ id: 'a' });

    const filled: Record<string, unknown> = { id: 'a' };
    expect(compiler.compile('response', AT, { defaults: true })(filled)).toBe(true);
    expect(filled).toEqual({ id: 'a', quantity: 1 });
  });

  it("doesn't require what goes the other way: readOnly in a request, writeOnly in a response", () => {
    const compiler = new Compiler(document({ Order: ORDER, Item: ITEM }));
    expect(compiler.compile('request', AT)({ secret: 's' })).toBe(true);
    expect(compiler.compile('request', AT)({ id: 'a' })).toBe(false);
    expect(compiler.compile('response', AT)({ id: 'a' })).toBe(true);
    expect(compiler.compile('response', AT)({ secret: 's' })).toBe(false);
  });

  it('reads the schemas of OpenAPI 3.0 as JSON Schema 2020-12', () => {
    const compiler = new Compiler(
      document(
        { Size: { type: 'integer', nullable: true, minimum: 0, exclusiveMinimum: true, format: 'int32' } },
        '3.0',
      ),
    );
    const validate = compiler.compile('request', '/components/schemas/Size');
    expect([null, 1, 0, 2 ** 31].map((value) => validate(value))).toEqual([true, true, false, false]);
  });

  it('is for a place whose name has characters a pointer and a URL escape', () => {
    const compiler = new Compiler(document({ 'a/b c~d': { type: 'string' } }));
    expect(compiler.compile('request', '/components/schemas/a~1b c~0d')(1)).toBe(false);
    expect(compiler.schemaAt('request', '/components/schemas/a~1b c~0d')).toEqual({ type: 'string' });
  });

  it("can't be made for a schema that can't be compiled", () => {
    const compiler = new Compiler(document({ Bad: { type: 'string', pattern: '(' } }));
    expect(() => compiler.compile('request', '/components/schemas/Bad')).toThrow();
  });
});

describe('the schemas of a compiler', () => {
  it('are those of a copy of the document for a direction, whose $refs name the copy', () => {
    const compiler = new Compiler(document({ Order: ORDER, Item: ITEM }));
    const order = compiler.schemaAt('request', AT) as { properties: { item: { $ref: string } } };
    expect(order.properties.item.$ref).toBe('openapi-request.json#/components/schemas/Item');
    expect(compiler.resolve(order.properties.item.$ref)).toEqual(ITEM);
    expect(compiler.resolve('openapi-response.json#/components/schemas/Item')).toEqual(ITEM);
    expect(compiler.resolve('#/components/schemas/Item')).toBeUndefined();
    expect(compiler.schemaAt('response', '/components/schemas/None')).toBeUndefined();
  });

  it('explains a value by the schemas of a copy that was read after the explainer was made', () => {
    const compiler = new Compiler(document({ Order: ORDER, Item: ITEM }));
    const { explainer } = compiler;
    const schema = compiler.schemaAt('response', AT);
    expect(explainer.explain(schema, { id: 'a', item: { sku: 'tea' } })).toEqual([
      {
        keys: ['item', 'sku'],
        code: 'pattern',
        text: 'must match the pattern ^[A-Z]+$',
        details: { pattern: '^[A-Z]+$' },
      },
    ]);
    expect(compiler.explainer).toBe(explainer);
  });
});
