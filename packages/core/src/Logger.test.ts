import { describe, expect, it } from '@jest/globals';
import { LogLevel, parseLogLevel } from './Logger';

describe('parseLogLevel', () => {
  it.each([
    [undefined, LogLevel.INFO],
    ['', LogLevel.INFO],
    ['debug', LogLevel.DEBUG],
    [' WARN ', LogLevel.WARN],
  ])('reads %j', (name, level) => {
    expect(parseLogLevel(name)).toBe(level);
  });

  it('rejects a name that is not a level', () => {
    expect(() => parseLogLevel('loud')).toThrow("'loud' is not a log level");
  });
});
