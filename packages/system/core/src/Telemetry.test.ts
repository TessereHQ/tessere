import { describe, expect, it } from '@jest/globals';
import { DomainError } from './Error';
import { errorType, isTelemetryProvider, NOOP_SPAN, NOOP_TELEMETRY } from './Telemetry';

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
