import {
  APPLICATION_JSON,
  CLIENT_ACCEPT,
  GRAPHQL_RESPONSE_JSON,
  chooseMediaType,
  isJsonRequest,
  mediaTypeOf,
  readRequestParams,
  readResponse,
  responseStatus,
} from './Http';

describe('chooseMediaType', () => {
  it.each([
    [CLIENT_ACCEPT, GRAPHQL_RESPONSE_JSON],
    ['application/graphql-response+json', GRAPHQL_RESPONSE_JSON],
    ['application/json, application/graphql-response+json', GRAPHQL_RESPONSE_JSON],
    ['application/graphql-response+json; charset=utf-8', GRAPHQL_RESPONSE_JSON],
    ['*/*, application/json;q=0', GRAPHQL_RESPONSE_JSON],
    ['application/json', APPLICATION_JSON],
    ['application/json; charset=UTF-8', APPLICATION_JSON],
    ['*/*', APPLICATION_JSON],
    ['application/*', APPLICATION_JSON],
    ['application/graphql-response+json;q=0.5, application/json', APPLICATION_JSON],
    ['application/*;q=0.5, application/graphql-response+json;q=0', APPLICATION_JSON],
    ['text/html, */*;q=0.1', APPLICATION_JSON],
    [undefined, APPLICATION_JSON],
    ['', APPLICATION_JSON],
  ])('answers %j with %s', (accept, type) => {
    expect(chooseMediaType(accept)).toBe(type);
  });

  it.each([
    ['text/html'],
    ['application/xml, text/*'],
    ['application/graphql-response+json;q=0'],
    ['application/json; charset=iso-8859-1'],
    ['application/json;q=nothing'],
  ])('takes neither for %j', (accept) => {
    expect(chooseMediaType(accept)).toBeUndefined();
  });
});

describe('isJsonRequest', () => {
  it.each([
    ['application/json', true],
    ['Application/JSON; charset=utf-8', true],
    ['application/json;charset="UTF-8"', true],
    ['application/json; charset=utf-16', false],
    ['application/graphql', false],
    ['text/plain', false],
    [undefined, false],
  ])('takes %j: %s', (contentType, json) => {
    expect(isJsonRequest(contentType)).toBe(json);
  });
});

describe('mediaTypeOf', () => {
  it('gives the media type, in lower case, without its parameters', () => {
    expect(mediaTypeOf('Application/GraphQL-Response+JSON; charset=utf-8')).toBe(GRAPHQL_RESPONSE_JSON);
    expect(mediaTypeOf(' ')).toBeUndefined();
    expect(mediaTypeOf(undefined)).toBeUndefined();
  });
});

describe('readRequestParams', () => {
  it('reads the parameters of a request', () => {
    expect(
      readRequestParams({ query: '{ a }', operationName: 'A', variables: { id: 1 }, extensions: { x: 1 }, other: 1 }),
    ).toEqual({ query: '{ a }', operationName: 'A', variables: { id: 1 }, extensions: { x: 1 } });
  });

  it('takes null for an optional parameter, as leaving it out', () => {
    expect(readRequestParams({ query: '{ a }', operationName: null, variables: null, extensions: null })).toEqual({
      query: '{ a }',
      operationName: undefined,
      variables: undefined,
      extensions: undefined,
    });
  });

  it.each([
    [
      'a list',
      [{ query: '{ a }' }],
      ["The body must be a JSON object, of the request's query, operationName and variables"],
    ],
    ['a text', '{ a }', ["The body must be a JSON object, of the request's query, operationName and variables"]],
    ['no query', { variables: {} }, ['query must be a text, the GraphQL document']],
    [
      'parameters of the wrong kinds',
      { query: 7, operationName: 1, variables: [7], extensions: 'x' },
      [
        'query must be a text, the GraphQL document',
        'operationName must be a text, or null',
        'variables must be an object, or null',
        'extensions must be an object, or null',
      ],
    ],
  ])('says what is wrong with %s', (_name, body, problems) => {
    expect(readRequestParams(body)).toEqual({ problems });
  });
});

describe('responseStatus', () => {
  it("answers 200 a response without errors, and 294 one with errors with the draft's media type", () => {
    expect(responseStatus(0, GRAPHQL_RESPONSE_JSON)).toBe(200);
    expect(responseStatus(2, GRAPHQL_RESPONSE_JSON)).toBe(294);
    expect(responseStatus(0, APPLICATION_JSON)).toBe(200);
    expect(responseStatus(2, APPLICATION_JSON)).toBe(200);
  });
});

describe('readResponse', () => {
  it('reads a response with data, errors and extensions', () => {
    const body = { data: { a: 1 }, errors: [{ message: 'b' }], extensions: { cost: 1 } };

    expect(readResponse(GRAPHQL_RESPONSE_JSON, body)).toEqual(body);
    expect(readResponse('application/json; charset=utf-8', body)).toEqual(body);
  });

  it('gives null data, no errors and no extensions for those a response leaves out', () => {
    expect(readResponse(APPLICATION_JSON, { data: null })).toEqual({ data: null, errors: [], extensions: {} });
    expect(readResponse(APPLICATION_JSON, { errors: [{ message: 'Bad' }] })).toEqual({
      data: null,
      errors: [{ message: 'Bad' }],
      extensions: {},
    });
  });

  it.each([
    ['another media type', 'text/html', { data: {} }],
    ['no media type', undefined, { data: {} }],
    ['a body that is a text', APPLICATION_JSON, '<html>Bad gateway</html>'],
    ['a body without data or errors', APPLICATION_JSON, { message: 'Not found' }],
    ['data that is a list', APPLICATION_JSON, { data: [1] }],
    ['errors that are not a list', APPLICATION_JSON, { errors: { message: 'x' } }],
    ['extensions that are not an object', APPLICATION_JSON, { data: {}, extensions: 'x' }],
  ])("doesn't read %s as GraphQL's", (_name, contentType, body) => {
    expect(readResponse(contentType, body)).toBeUndefined();
  });
});
