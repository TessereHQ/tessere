import { describe, expect, it, jest } from '@jest/globals';
import type { ILogger } from '@tessere/core';
import type { Started } from './Sdk';

// The SDK's packages are loaded only by `./Sdk`, which the engine imports only
// when it starts with telemetry on (OBS-006). This test replaces that module,
// to see when it is loaded.

const loaded = jest.fn();

jest.unstable_mockModule('./Sdk', () => {
  loaded();
  return {
    startSdk: (): Promise<Started> =>
      Promise.resolve({
        backend: {
          tracerProvider: { getTracer: () => ({}) as never },
          meterProvider: { getMeter: () => ({}) as never },
          propagator: { inject: () => undefined, extract: (context) => context },
          logs: false,
          exportLogs: () => Promise.resolve(),
          shutdown: () => Promise.resolve(),
        },
        service: 'orders',
        instance: 'instance',
        signals: { traces: 'none', metrics: 'none', logs: 'none' },
      }),
  };
});

const { OpenTelemetry } = await import('./OpenTelemetry');

const log: ILogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

describe('the SDK', () => {
  it('is never loaded while telemetry is off, and loaded when it starts on', async () => {
    const off = new OpenTelemetry('false');
    await off.start({}, log);
    await off.flush();
    const unset = new OpenTelemetry(undefined);
    await unset.start({}, log);
    expect(loaded).not.toHaveBeenCalled();

    const on = new OpenTelemetry('true');
    expect(loaded).not.toHaveBeenCalled();
    await on.start({}, log);
    expect(loaded).toHaveBeenCalledTimes(1);
    await on.flush();
  });

  it('is not started for a service that stopped while it was loaded', async () => {
    const telemetry = new OpenTelemetry('true');
    const starting = telemetry.start({}, log);
    await telemetry.flush();
    await starting;

    expect(telemetry.forComponent({ type: 'HttpConnector' }).enabled).toBe(false);
    expect(telemetry.logs).toBe('dropped');
  });
});
