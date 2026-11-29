import { describe, expect, it } from '@jest/globals';
import { Diagnostics } from './Diagnostics';

type Written = { level: 'error' | 'warn'; message: string };

function diagnostics() {
  const written: Written[] = [];
  const clock = { now: 0 };
  const reporter = new Diagnostics(
    () => clock.now,
    (level, message) => {
      written.push({ level, message });
    },
  );
  return { reporter, written, clock };
}

function refused(port: number): Error {
  return Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: 'ECONNREFUSED' });
}

describe('Diagnostics', () => {
  it('reports a failed export with its error, without its stack', () => {
    const { reporter, written } = diagnostics();

    reporter.error(refused(4318));
    reporter.error(
      Object.assign(new Error('Unauthorized'), { name: 'OTLPExporterError', code: 401, data: 'no key\n' }),
    );
    reporter.error(42);

    expect(written).toEqual([
      { level: 'error', message: 'Telemetry failed to export: connect ECONNREFUSED 127.0.0.1:4318' },
      // What the collector answered, beside the status.
      { level: 'error', message: 'Telemetry failed to export: Unauthorized (401): no key' },
      { level: 'error', message: 'Telemetry failed to export: 42' },
    ]);
  });

  it('reports one kind of failure once in a minute, then with the count of those left out', () => {
    const { reporter, written, clock } = diagnostics();

    reporter.error(refused(4318));
    clock.now = 30_000;
    // The same kind: only the port differs.
    reporter.error(refused(4319));
    reporter.error(refused(4318));
    clock.now = 60_000;
    reporter.error(refused(4318));
    clock.now = 125_000;
    reporter.error(refused(4318));

    expect(written.map(({ message }) => message)).toEqual([
      'Telemetry failed to export: connect ECONNREFUSED 127.0.0.1:4318',
      'Telemetry failed to export: connect ECONNREFUSED 127.0.0.1:4318 (and 2 more times since it was last reported)',
      'Telemetry failed to export: connect ECONNREFUSED 127.0.0.1:4318',
    ]);
  });

  it('reports different kinds of failure apart', () => {
    const { reporter, written } = diagnostics();

    reporter.error(refused(4318));
    reporter.error(Object.assign(new Error('Bad Request'), { name: 'OTLPExporterError' }));
    reporter.error('a string');

    expect(written).toHaveLength(3);
  });

  it("reports the SDK's warnings and errors, and leaves out what is less", () => {
    const { reporter, written } = diagnostics();

    reporter.logger.warn('Dropped 12 spans because maxQueueSize reached');
    reporter.logger.warn('Dropped 13 spans because maxQueueSize reached');
    reporter.logger.warn('Inconsistent start and end time', [1795941647, 582290283], [1795941647, 1]);
    reporter.logger.error('metrics export failed', new Error('timeout'));
    reporter.logger.info('started');
    reporter.logger.debug('details');
    reporter.logger.verbose('more details');

    expect(written).toEqual([
      { level: 'warn', message: 'Telemetry: Dropped 12 spans because maxQueueSize reached' },
      { level: 'warn', message: 'Telemetry: Inconsistent start and end time: 1795941647,582290283, 1795941647,1' },
      { level: 'error', message: 'Telemetry: metrics export failed: timeout' },
    ]);
  });
});
