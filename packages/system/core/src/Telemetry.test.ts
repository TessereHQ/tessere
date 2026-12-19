import { describe, expect, it } from '@jest/globals';
import { DomainError } from './Error';
import { errorType, isTelemetryProvider, NOOP_SPAN, NOOP_TELEMETRY, sessionAttributes } from './Telemetry';

class NotFound extends DomainError {
  readonly code = 'ORDER_NOT_FOUND';
}

describe('errorType', () => {
  it.each([
    ['a string, as it is', '503', '503'],
    ['the code of an error that has one', new NotFound('no order'), 'ORDER_NOT_FOUND'],
    ['the name of another error', new TypeError('not a function'), 'TypeError'],
    ['the name of an object that has one', { name: 'AbortError' }, 'AbortError'],
    ['_OTHER for an empty string', '', '_OTHER'],
    ['_OTHER for anything else', 42, '_OTHER'],
    ['_OTHER for null', null, '_OTHER'],
  ])('gives %s', (_what, error, type) => {
    expect(errorType(error)).toBe(type);
  });
});

describe('isTelemetryProvider', () => {
  const provider = {
    forComponent: () => NOOP_TELEMETRY,
    current: () => undefined,
    start: () => Promise.resolve(),
    flush: () => Promise.resolve(),
  };

  it('accepts a value with the four methods', () => {
    expect(isTelemetryProvider(provider)).toBe(true);
  });

  it.each([
    ['without flush', { ...provider, flush: undefined }],
    ['a telemetry handle', NOOP_TELEMETRY],
    ['null', null],
    ['a string', 'telemetry'],
  ])('refuses %s', (_what, value) => {
    expect(isTelemetryProvider(value)).toBe(false);
  });
});

describe('NOOP_TELEMETRY', () => {
  it('is not enabled', () => {
    expect(NOOP_TELEMETRY.enabled).toBe(false);
  });

  it('runs the function of a span, and gives what it gives', async () => {
    const seen: unknown[] = [];
    const result = await NOOP_TELEMETRY.span('work', {}, (span) => {
      seen.push(span);
      return 42;
    });
    expect(result).toBe(42);
    expect(seen).toEqual([NOOP_SPAN]);
  });

  it('throws on what the function of a span throws', async () => {
    await expect(
      NOOP_TELEMETRY.span('work', {}, () => {
        throw new Error('it failed');
      }),
    ).rejects.toThrow('it failed');
  });

  it('records nothing, and propagates nothing', () => {
    const headers: Record<string, string> = {};
    NOOP_TELEMETRY.inject(headers);
    expect(headers).toEqual({});
    expect(NOOP_TELEMETRY.extract({ traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' })).toBe(
      undefined,
    );
    expect(() => {
      NOOP_TELEMETRY.histogram('h', { description: 'h' }).record(1);
      NOOP_TELEMETRY.counter('c', { description: 'c' }).add(1);
      NOOP_TELEMETRY.upDownCounter('u', { description: 'u' }).add(-1);
      NOOP_TELEMETRY.observableUpDownCounter('o', { description: 'o' }, () => undefined);
    }).not.toThrow();
  });

  it('gives a span that records nothing, and runs code in it', () => {
    const span = NOOP_TELEMETRY.startSpan('work');
    expect(span).toBe(NOOP_SPAN);
    span.setAttributes({ a: 1 });
    span.setName('other');
    span.fail(new Error('failed'));
    span.end();
    expect(span.isRecording()).toBe(false);
    expect(span.run(() => 'ran')).toBe('ran');
  });
});

describe('sessionAttributes', () => {
  it('gives only the id, unless traced names values', () => {
    expect(sessionAttributes({ id: 's-1', customer: 'Ada' })).toEqual({ 'tessere.session.id': 's-1' });
  });

  it('gives nothing without a session', () => {
    expect(sessionAttributes(undefined, ['correlationId'])).toEqual({});
  });

  it('gives each value traced names, under its own name, and only those', () => {
    const session = { id: 's-1', correlationId: 'c-1', tenant: 7, beta: true, customer: 'Ada' };
    expect(sessionAttributes(session, ['correlationId', 'tenant', 'beta'])).toEqual({
      'tessere.session.id': 's-1',
      'tessere.session.correlationId': 'c-1',
      'tessere.session.tenant': 7,
      'tessere.session.beta': true,
    });
  });

  it.each([
    ['a BigInt as its digits', 12345678901234567890n, '12345678901234567890'],
    ['a date as its ISO text', new Date('2026-12-19T10:00:00.000Z'), '2026-12-19T10:00:00.000Z'],
    ['a list of strings as a list', ['a', 'b'], ['a', 'b']],
    ['a list of numbers as a list', [1, 2], [1, 2]],
    ['a list of booleans as a list', [true, false], [true, false]],
    ['an empty list as a list', [], []],
    ['a list of BigInts as a list of their digits', [1n, 2n], ['1', '2']],
    ['a list that mixes types as its JSON text', ['a', 1], '["a",1]'],
    ['a list with null as its JSON text', ['a', null], '["a",null]'],
    ['an object as its JSON text', { region: 'eu', depth: { a: 1 } }, '{"region":"eu","depth":{"a":1}}'],
  ])('gives %s', (_what, value, expected) => {
    expect(sessionAttributes({ id: 's-1', value }, ['value'])).toEqual({
      'tessere.session.id': 's-1',
      'tessere.session.value': expected,
    });
  });

  it.each([
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a function', () => 'x'],
    ['a symbol', Symbol('x')],
    ['undefined', undefined],
  ])('leaves %s out', (_what, value) => {
    expect(sessionAttributes({ id: 's-1', value }, ['value'])).toEqual({ 'tessere.session.id': 's-1' });
  });

  it('leaves out a value that holds itself', () => {
    const value: Record<string, unknown> = { name: 'loop' };
    value.self = value;
    expect(sessionAttributes({ id: 's-1', value }, ['value'])).toEqual({ 'tessere.session.id': 's-1' });
  });

  it('adds nothing for a name the session lacks, nor for one it only inherits', () => {
    expect(sessionAttributes({ id: 's-1' }, ['correlationId', '__proto__', 'toString'])).toEqual({
      'tessere.session.id': 's-1',
    });
  });

  it('keeps the id the runtime gave, even when traced names it', () => {
    expect(sessionAttributes({ id: 's-1' }, ['id'])).toEqual({ 'tessere.session.id': 's-1' });
  });
});
