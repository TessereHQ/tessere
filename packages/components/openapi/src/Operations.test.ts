import { describe, expect, it } from '@jest/globals';
import { duplicateIds, nameOf, operationsOf } from './Operations';

describe('the operations of a document', () => {
  it('have their parameters, those of their path merged in, their body and their responses', () => {
    const operations = operationsOf({
      paths: {
        '/orders/{id}': {
          parameters: [
            { name: 'id', in: 'path', schema: { type: 'string' } },
            { name: 'trace', in: 'header', schema: { type: 'string' } },
          ],
          put: {
            operationId: 'updateOrder',
            parameters: [
              { name: 'id', in: 'path', schema: { type: 'integer' } },
              { $ref: '#/components/parameters/Page' },
              { name: 'Content-Type', in: 'header', schema: { type: 'string' } },
              { name: 'bad', in: 'nowhere' },
              { name: 'filter', in: 'query', content: { 'application/json': { schema: { type: 'object' } } } },
              { name: 'tags', in: 'query', style: 'pipeDelimited', schema: { type: 'array' } },
            ],
            requestBody: { $ref: '#/components/requestBodies/Order' },
            responses: {
              '2xx': { $ref: '#/components/responses/Ok' },
              default: { description: 'error' },
            },
          },
          trace: { responses: {} },
        },
      },
      components: {
        parameters: { Page: { name: 'page', in: 'query', explode: false, schema: { type: 'integer' } } },
        requestBodies: {
          Order: { required: true, content: { 'application/json; charset=utf-8': { schema: { type: 'object' } } } },
        },
        responses: {
          Ok: {
            headers: {
              Location: { $ref: '#/components/headers/Location' },
              'Content-Type': { schema: { type: 'string' } },
              Plain: { content: { 'text/plain': {} } },
            },
            content: { 'application/json': {} },
          },
        },
        headers: { Location: { required: true, schema: { type: 'string' } } },
      },
    });
    expect(operations).toEqual([
      {
        id: 'updateOrder',
        method: 'PUT',
        path: '/orders/{id}',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            style: 'simple',
            explode: false,
            schema: '/paths/~1orders~1{id}/put/parameters/0/schema',
          },
          {
            name: 'trace',
            in: 'header',
            required: false,
            style: 'simple',
            explode: false,
            schema: '/paths/~1orders~1{id}/parameters/1/schema',
          },
          {
            name: 'page',
            in: 'query',
            required: false,
            style: 'form',
            explode: false,
            schema: '/components/parameters/Page/schema',
          },
          {
            name: 'filter',
            in: 'query',
            required: false,
            style: 'form',
            explode: true,
            mediaType: 'application/json',
            schema: '/paths/~1orders~1{id}/put/parameters/4/content/application~1json/schema',
          },
          {
            name: 'tags',
            in: 'query',
            required: false,
            style: 'pipeDelimited',
            explode: false,
            schema: '/paths/~1orders~1{id}/put/parameters/5/schema',
          },
        ],
        body: {
          required: true,
          content: [
            {
              type: 'application/json',
              schema: '/components/requestBodies/Order/content/application~1json; charset=utf-8/schema',
            },
          ],
        },
        responses: [
          {
            key: '2XX',
            headers: [
              { name: 'Location', required: true, schema: '/components/headers/Location/schema' },
              { name: 'Plain', required: false, mediaType: 'text/plain' },
            ],
            content: [{ type: 'application/json' }],
          },
          { key: 'DEFAULT', headers: [], content: undefined },
        ],
      },
      { method: 'TRACE', path: '/orders/{id}', parameters: expect.any(Array), responses: [] },
    ]);
    expect(operations.map(nameOf)).toEqual(["'updateOrder'", 'TRACE /orders/{id}']);
  });

  it("have the encoding of a form's properties", () => {
    const [operation] = operationsOf({
      paths: {
        '/forms': {
          post: {
            requestBody: {
              content: {
                'application/x-www-form-urlencoded': {
                  schema: { type: 'object' },
                  encoding: {
                    tags: { style: 'pipeDelimited', explode: false, allowReserved: true },
                    extra: { contentType: 'application/json' },
                    plain: {},
                    bad: 1,
                  },
                },
              },
            },
            responses: {},
          },
        },
      },
    });
    expect(operation?.body?.content).toEqual([
      {
        type: 'application/x-www-form-urlencoded',
        schema: '/paths/~1forms/post/requestBody/content/application~1x-www-form-urlencoded/schema',
        encoding: {
          tags: { style: 'pipeDelimited', explode: false },
          extra: { contentType: 'application/json' },
          plain: {},
        },
      },
    ]);
  });

  it('are none for a document without paths', () => {
    expect(operationsOf({})).toEqual([]);
    expect(operationsOf({ paths: { '/a': 1 } })).toEqual([]);
  });
});

describe('the operationIds that more than one operation has', () => {
  it('are given with their operations, in the order the document writes them', () => {
    const operations = operationsOf({
      paths: {
        '/a': { get: { operationId: 'list', responses: {} }, post: { operationId: 'add', responses: {} } },
        '/b': { get: { operationId: 'list', responses: {} }, delete: { responses: {} } },
        '/c': { get: { responses: {} } },
      },
    });
    expect(duplicateIds(operations).map(({ id, operations: having }) => [id, having.map(({ path }) => path)])).toEqual([
      ['list', ['/a', '/b']],
    ]);
  });

  it('are none when every operationId names one operation', () => {
    expect(duplicateIds(operationsOf({ paths: { '/a': { get: { operationId: 'list', responses: {} } } } }))).toEqual(
      [],
    );
  });
});
