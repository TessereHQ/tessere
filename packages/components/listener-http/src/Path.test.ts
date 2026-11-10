import { describe, expect, it } from '@jest/globals';
import { toRoutePattern } from './Path';

describe('toRoutePattern', () => {
  it.each([
    ['/', '/'],
    ['/api/v1/resource', '/api/v1/resource'],
    ['/orders/{orderId}', '/orders/:orderId'],
    ['/a/{x}/b/{y_2}', '/a/:x/b/:y_2'],
    ['/files/{name}.{ext}', '/files/:name.:ext'],
    ['/time/12:00', '/time/12::00'],
  ])('turns %s into %s', (path, pattern) => {
    expect(toRoutePattern(path)).toBe(pattern);
  });

  it.each([
    ['orders', "must start with '/'"],
    ['/orders/{order-id}', "invalid parameter name '{order-id}'"],
    ['/orders/{}', "invalid parameter name '{}'"],
    ['/a/{x}/b/{x}', 'has the parameter {x} twice'],
    ['/a/{x}{y}', 'two parameters with nothing between them'],
    ['/a/{x', "may contain '{' and '}' only around a parameter name"],
    ['/a/*', "and no '*'"],
  ])('rejects %s', (path, message) => {
    expect(() => toRoutePattern(path)).toThrow(message);
  });
});
