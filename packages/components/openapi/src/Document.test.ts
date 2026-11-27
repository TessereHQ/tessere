import { describe, expect, it } from '@jest/globals';
import { OpenApiDocumentError, readDocument } from './Document';

const info = { title: 'T', version: '1' };

async function problemsOf(spec: unknown): Promise<readonly string[]> {
  try {
    await readDocument(spec);
  } catch (error) {
    if (error instanceof OpenApiDocumentError) {
      return error.problems;
    }
    throw error;
  }
  return [];
}

describe('reading a document', () => {
  it('gives the version of a valid OpenAPI 3.0 or 3.1 document, and its data', async () => {
    const v30 = { openapi: '3.0.3', info, paths: {} };
    await expect(readDocument(v30)).resolves.toEqual({ version: '3.0', data: v30 });
    const v31 = { openapi: '3.1.1', info, paths: {} };
    await expect(readDocument(v31)).resolves.toEqual({ version: '3.1', data: v31 });
  });

  it.each([
    ['a list', [], 'The OpenAPI document must be an object, as %yaml(...)% or %json(...)% reads a file'],
    ['Swagger 2.0', { swagger: '2.0' }, "Swagger 2.0 isn't supported: convert the document to OpenAPI 3.0 or 3.1"],
    [
      'OpenAPI 3.2',
      { openapi: '3.2.0', info, paths: {} },
      "The OpenAPI version '3.2.0' isn't supported: the document must be OpenAPI 3.0 or 3.1",
    ],
    ['no version', { info }, "The document has no 'openapi' version: it must be OpenAPI 3.0 or 3.1"],
  ])('refuses %s', async (_name, spec, problem) => {
    await expect(problemsOf(spec)).resolves.toEqual([problem]);
  });

  it('refuses a document in several files, saying where each $ref to another file is', async () => {
    const spec = {
      openapi: '3.1.0',
      info,
      paths: { '/a': { get: { responses: { '200': { $ref: './responses.yaml#/ok' } } } } },
      components: { schemas: { A: { $ref: 'schemas.yaml' } } },
    };
    await expect(problemsOf(spec)).resolves.toEqual([
      "The document refers to another file, './responses.yaml#/ok', at /paths/~1a/get/responses/200: bundle it into one file first, such as with redocly bundle",
      "The document refers to another file, 'schemas.yaml', at /components/schemas/A: bundle it into one file first, such as with redocly bundle",
    ]);
  });

  it("refuses a document that isn't valid against OpenAPI's schema, saying where", async () => {
    const problems = await problemsOf({ openapi: '3.1.0', paths: { a: 1 } });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^The document isn't valid OpenAPI 3\.1: \/ must have required property 'info'/);
  });

  it('refuses an operationId that more than one operation has, naming them', async () => {
    const response = { responses: { '200': { description: 'ok' } } };
    const spec = {
      openapi: '3.1.0',
      info,
      paths: {
        '/orders': { get: { operationId: 'orders', ...response }, post: { operationId: 'orders', ...response } },
        '/items': { get: { operationId: 'items', ...response } },
      },
    };
    await expect(problemsOf(spec)).resolves.toEqual([
      "The document gives the operationId 'orders' to more than one operation: GET /orders, POST /orders",
    ]);
  });
});
