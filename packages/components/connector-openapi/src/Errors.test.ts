import { describe, expect, it } from '@jest/globals';
import { DomainError } from '@tessere/core';
import { OpenApiConnectorConfigError, OpenApiConnectorError, Problem } from './Errors';

describe('the errors of an OpenAPI connector', () => {
  it('are domain errors with a code, the connector and the operation', () => {
    const cause = new Error('refused');
    const errors = [{ in: 'body' as const, path: '', pointer: '', problems: [{ code: 'required', message: 'm' }] }];
    const error = new OpenApiConnectorError(
      'failed',
      'OPENAPI_CALL_FAILED',
      'warehouse',
      'getStock',
      { attempts: 2 },
      { cause },
    );
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toMatchObject({
      message: 'failed',
      code: 'OPENAPI_CALL_FAILED',
      id: 'warehouse',
      operation: 'getStock',
      errors: [],
      attempts: 2,
      cause,
    });
    const refused = new OpenApiConnectorError('refused', 'OPENAPI_INVALID_REQUEST', 'warehouse', undefined, { errors });
    expect(refused).toMatchObject({ operation: undefined, errors, attempts: 0 });
    expect(new OpenApiConnectorError('x', 'OPENAPI_UNKNOWN_OPERATION', 'warehouse', 'a')).toMatchObject({
      errors: [],
      attempts: 0,
    });
  });

  it("say what is wrong with a connector's document", () => {
    const error = new OpenApiConnectorConfigError('bad', 'warehouse', ['one', 'two']);
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toMatchObject({ message: 'bad', id: 'warehouse', problems: ['one', 'two'] });
  });

  it('start as a problem with a code, before the connector names itself', () => {
    expect(new Problem('OPENAPI_UNKNOWN_OPERATION', 'none')).toMatchObject({
      code: 'OPENAPI_UNKNOWN_OPERATION',
      message: 'none',
    });
  });
});
