import { describe, expect, it } from '@jest/globals';
import type { LogRecord } from '@tessere/core';
import { SplunkSink } from '.';

const record: LogRecord = { timestamp: '2026-11-17T09:00:00.000Z', level: 'INFO', stream: 'app', message: 'Hi' };

describe('SplunkSink', () => {
  it('meets the sink contract, and refuses a batch until it is implemented', async () => {
    const sink = new SplunkSink();
    await expect(sink.write([])).resolves.toBeUndefined();
    await expect(sink.write([{ record, output: record }])).rejects.toThrow('The Splunk sink is not implemented yet');
    await expect(sink.flush()).resolves.toBeUndefined();
  });
});
