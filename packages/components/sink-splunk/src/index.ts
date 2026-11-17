import type { ILogSink, LogEntry } from '@tessere/core';

/**
 * Delivers log records to a Splunk HTTP Event Collector (LOG-018). Not
 * implemented yet: it meets the sink contract, and refuses every batch.
 */
export class SplunkSink implements ILogSink {
  write(entries: readonly LogEntry[]): Promise<void> {
    return entries.length === 0
      ? Promise.resolve()
      : Promise.reject(new Error('The Splunk sink is not implemented yet'));
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }
}
