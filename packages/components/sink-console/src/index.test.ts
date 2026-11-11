import { describe, expect, it, jest } from '@jest/globals';
import type { LogRecord } from '@tessere/core';
import { ConsoleSink } from '.';

// What the sink writes to stdout for `records`.
async function written(sink: ConsoleSink, records: readonly LogRecord[]): Promise<string> {
  let text = '';
  const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    text += String(chunk);
    const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    done?.();
    return true;
  });
  try {
    await sink.write(records);
  } finally {
    spy.mockRestore();
  }
  return text;
}

const step: LogRecord = {
  timestamp: '2026-11-11T09:30:12.418Z',
  level: 'DEBUG',
  stream: 'app',
  message: 'The step completed',
  event: { name: 'step.completed', type: 'Workflow' },
  component: 'greet',
  session: { id: 's1' },
  workflow: { id: 'greet', stepId: 'text' },
};

const started: LogRecord = {
  timestamp: '2026-11-11T09:30:11.002Z',
  level: 'INFO',
  stream: 'system',
  message: 'The service started',
};

describe('ConsoleSink', () => {
  it('writes one JSON object per line', async () => {
    const text = await written(new ConsoleSink(undefined, undefined, undefined, undefined), [step, started]);
    expect(text.endsWith('\n')).toBe(true);
    expect(
      text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown),
    ).toEqual([step, started]);
  });

  it('writes a line for people, with the names a layout reads', async () => {
    const text = await written(new ConsoleSink(undefined, true, 'stdout', 'pretty'), [step, started]);
    expect(text.split('\n')).toEqual([
      '2026-11-11T09:30:12.418Z DEBUG app    The step completed ' +
        '(component=greet session.id=s1 workflow.id=greet workflow.stepId=text) ' +
        '{"name":"step.completed","type":"Workflow"}',
      '2026-11-11T09:30:11.002Z INFO  system The service started',
      '',
    ]);
  });

  it('writes nothing when it is not enabled', async () => {
    expect(await written(new ConsoleSink(undefined, false, undefined, undefined), [step])).toBe('');
  });
});
