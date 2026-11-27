import { describe, expect, it } from '@jest/globals';
import { documentFor } from './Schemas';

function schemasOf(
  version: '3.0' | '3.1',
  schemas: Record<string, unknown>,
  direction: 'request' | 'response' = 'request',
) {
  const data = documentFor({ version, data: { openapi: `${version}.0`, components: { schemas } } }, direction);
  return (data.components as { schemas: Record<string, unknown> }).schemas;
}

describe("a direction's copy of the document", () => {
  it("reads OpenAPI 3.0's nullable as a type that allows null", () => {
    expect(
      schemasOf('3.0', {
        A: { type: 'string', nullable: true },
        B: { type: 'string', enum: ['a'], nullable: true },
        C: { $ref: '#/components/schemas/A', nullable: true },
        D: { type: 'string', nullable: false },
        E: { type: ['string', 'null'], nullable: true },
      }),
    ).toEqual({
      A: { type: ['string', 'null'] },
      B: { type: ['string', 'null'], enum: ['a', null] },
      C: { anyOf: [{ $ref: 'openapi-request.json#/components/schemas/A' }, { type: 'null' }] },
      D: { type: 'string' },
      E: { type: ['string', 'null'] },
    });
  });

  it("reads OpenAPI 3.0's exclusive limits as the numbers they are in JSON Schema 2020-12", () => {
    expect(
      schemasOf('3.0', {
        A: { type: 'number', minimum: 1, exclusiveMinimum: true, maximum: 9, exclusiveMaximum: false },
      }),
    ).toEqual({ A: { type: 'number', exclusiveMinimum: 1, maximum: 9 } });
  });

  it("leaves OpenAPI 3.1's schemas as they are, but for their $refs", () => {
    const schemas = { A: { type: 'string', nullable: true, exclusiveMinimum: 1 } };
    expect(schemasOf('3.1', schemas)).toEqual(schemas);
  });

  it('makes the $refs of every schema of the document absolute, in the copy of its direction', () => {
    const data = documentFor(
      {
        version: '3.1',
        data: {
          openapi: '3.1.0',
          paths: {
            '/a': {
              parameters: [{ name: 'p', in: 'query', schema: { $ref: '#/components/schemas/A' } }],
              get: {
                requestBody: { content: { 'application/json': { schema: { items: { $ref: '#/x' } } } } },
                responses: {
                  '200': {
                    headers: { H: { schema: { $ref: '#/h' } } },
                    content: { 'text/plain': { schema: { not: { $ref: '#/n' } } } },
                  },
                },
              },
            },
          },
          components: {
            parameters: { P: { content: { 'application/json': { schema: { $ref: '#/p' } } } } },
            requestBodies: { B: { content: { 'application/json': { schema: { $ref: '#/b' } } } } },
            responses: { R: { content: { 'application/json': { schema: { $ref: '#/r' } } } } },
            headers: { H: { schema: { $ref: '#/hh' } } },
          },
        },
      },
      'response',
    );
    const text = JSON.stringify(data);
    expect(text.match(/"\$ref":"#/g)).toBeNull();
    expect(text.match(/openapi-response\.json#/g)).toHaveLength(8);
  });

  it("doesn't require read-only properties in a request, nor write-only ones in a response", () => {
    const schemas = {
      Id: { type: 'integer', readOnly: true },
      User: {
        type: 'object',
        required: ['id', 'ref', 'password', 'name'],
        properties: {
          id: { type: 'integer', readOnly: true },
          ref: { $ref: '#/components/schemas/Id' },
          password: { type: 'string', writeOnly: true },
          name: { type: 'string' },
        },
      },
    };
    expect((schemasOf('3.1', schemas, 'request').User as { required: string[] }).required).toEqual([
      'password',
      'name',
    ]);
    expect((schemasOf('3.1', schemas, 'response').User as { required: string[] }).required).toEqual([
      'id',
      'ref',
      'name',
    ]);
  });

  it('walks a schema that the document shares between places once', () => {
    const shared = { type: 'string', nullable: true };
    const schemas = schemasOf('3.0', { A: { properties: { a: shared, b: shared } } });
    expect(schemas.A).toEqual({ properties: { a: { type: ['string', 'null'] }, b: { type: ['string', 'null'] } } });
  });
});
