import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import chalk, { chalkStderr } from 'chalk';
import type { LogRecord } from '@tessere/core';
import { ConsoleSink, type ConsoleSinkFormat } from '.';

// A format as an environment variable gives it, which no manifest checks.
const unchecked = (format: string): ConsoleSinkFormat => format as ConsoleSinkFormat;

// What the sink writes to `stream` for `records`, each with what a layout gave
// for it: the record itself unless `outputs` gives another.
async function written(
  sink: ConsoleSink,
  records: readonly LogRecord[],
  outputs: unknown[] = [],
  stream: NodeJS.WriteStream = process.stdout,
): Promise<string> {
  let text = '';
  const spy = jest.spyOn(stream, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    text += String(chunk);
    const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    done?.();
    return true;
  });
  try {
    await sink.write(
      records.map((record, index) => ({ record, output: index < outputs.length ? outputs[index] : record })),
    );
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
  // In the run of a collection step for an item.
  workflow: { id: 'greet', stepId: 'text', index: 2 },
};

const started: LogRecord = {
  timestamp: '2026-11-11T09:30:11.002Z',
  level: 'INFO',
  stream: 'system',
  message: 'The service started',
};

const PLAIN_STEP =
  '2026-11-11T09:30:12.418Z DEBUG app    The step completed ' +
  '(component=greet session.id=s1 workflow.id=greet workflow.stepId=text workflow.index=2) ' +
  '{"name":"step.completed","type":"Workflow"}';

// Makes `stream` a terminal or not, for one test.
const descriptors = new Map<NodeJS.WriteStream, PropertyDescriptor | undefined>();
function terminal(stream: NodeJS.WriteStream, isTTY: boolean): void {
  if (!descriptors.has(stream)) {
    descriptors.set(stream, Object.getOwnPropertyDescriptor(stream, 'isTTY'));
  }
  Object.defineProperty(stream, 'isTTY', { value: isTTY, configurable: true, writable: true });
}

// Neither stream is a terminal, nor can it show color, unless a test says so,
// whatever runs the tests.
beforeEach(() => {
  terminal(process.stdout, false);
  terminal(process.stderr, false);
  chalk.level = 0;
  chalkStderr.level = 0;
});

afterEach(() => {
  for (const [stream, descriptor] of descriptors) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(stream, 'isTTY');
    } else {
      Object.defineProperty(stream, 'isTTY', descriptor);
    }
  }
  descriptors.clear();
});

describe('ConsoleSink', () => {
  it('writes one JSON object per line', async () => {
    const text = await written(new ConsoleSink(undefined, undefined, undefined, 'json'), [step, started]);
    expect(text.endsWith('\n')).toBe(true);
    expect(
      text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown),
    ).toEqual([step, started]);
  });

  describe('auto, the default format', () => {
    it('writes JSON to a stream that is not a terminal', async () => {
      const text = await written(new ConsoleSink(undefined, undefined, undefined, undefined), [step]);
      expect(text).toBe(`${JSON.stringify(step)}\n`);
    });

    it('writes a line for people to a terminal, in color if it can show color', async () => {
      terminal(process.stdout, true);
      expect(await written(new ConsoleSink(undefined, true, 'stdout', 'auto'), [step])).toBe(`${PLAIN_STEP}\n`);
      chalk.level = 1;
      expect(await written(new ConsoleSink(undefined, true, 'stdout', undefined), [step])).toContain(
        chalk.blue('DEBUG'),
      );
    });

    it('follows whether its own stream is a terminal', async () => {
      terminal(process.stdout, true);
      const toStderr = new ConsoleSink(undefined, true, 'stderr', 'auto');
      expect(await written(toStderr, [step], [], process.stderr)).toBe(`${JSON.stringify(step)}\n`);
      terminal(process.stdout, false);
      terminal(process.stderr, true);
      expect(await written(toStderr, [step], [], process.stderr)).toBe(`${PLAIN_STEP}\n`);
    });

    it('writes what the layout gave when it writes JSON', async () => {
      const sink = new ConsoleSink(undefined, true, 'stdout', 'auto');
      expect(await written(sink, [step], [{ shaped: true }])).toBe('{"shaped":true}\n');
    });
  });

  it('reads a format as an environment variable gives it: in any case, and empty for auto', async () => {
    terminal(process.stdout, true);
    expect(await written(new ConsoleSink(undefined, true, 'stdout', unchecked(' JSON ')), [step])).toBe(
      `${JSON.stringify(step)}\n`,
    );
    expect(await written(new ConsoleSink(undefined, true, 'stdout', unchecked('')), [step])).toBe(`${PLAIN_STEP}\n`);
  });

  it('refuses a format it does not know', () => {
    expect(() => new ConsoleSink(undefined, true, 'stdout', unchecked('xml'))).toThrow(
      "'xml' is not a format of the console sink: auto, json or pretty",
    );
  });

  it('writes a line for people, with the names a layout reads', async () => {
    const text = await written(new ConsoleSink(undefined, true, 'stdout', 'pretty'), [step, started]);
    expect(text.split('\n')).toEqual([PLAIN_STEP, '2026-11-11T09:30:11.002Z INFO  system The service started', '']);
  });

  it('writes what the layout gave as JSON, and the record itself for people', async () => {
    const json = new ConsoleSink(undefined, true, 'stdout', 'json');
    expect(await written(json, [step], [{ shaped: true }])).toBe('{"shaped":true}\n');
    const pretty = new ConsoleSink(undefined, true, 'stdout', 'pretty');
    expect(await written(pretty, [step], [{ shaped: true }])).toContain('The step completed');
  });

  it("shows a session's attributes beside its id, with the names a layout reads", async () => {
    const record: LogRecord = { ...step, session: { id: 's1', tenant: 'acme', retries: 2 } };
    const text = await written(new ConsoleSink(undefined, true, 'stdout', 'pretty'), [record]);
    expect(text).toContain('(component=greet session.id=s1 session.tenant=acme session.retries=2 ');
  });

  it('writes nothing when it is not enabled', async () => {
    terminal(process.stdout, true);
    expect(await written(new ConsoleSink(undefined, false, undefined, undefined), [step])).toBe('');
  });

  describe('color', () => {
    it('colors a line for people by default, on a stream that can show color', async () => {
      chalk.level = 1;
      const text = await written(new ConsoleSink(undefined, true, 'stdout', 'pretty'), [step]);
      expect(text).toBe(
        `${chalk.dim('2026-11-11T09:30:12.418Z')} ${chalk.blue('DEBUG')} ${chalk.dim('app   ')} The step completed ` +
          chalk.cyan('(component=greet session.id=s1 workflow.id=greet workflow.stepId=text workflow.index=2)') +
          ` ${chalk.dim('{"name":"step.completed","type":"Workflow"}')}\n`,
      );
      expect(stripVTControlCharacters(text)).toBe(`${PLAIN_STEP}\n`);
    });

    it.each([
      ['TRACE', '\u001b[2mTRACE\u001b[22m'],
      ['DEBUG', '\u001b[34mDEBUG\u001b[39m'],
      ['INFO', '\u001b[32mINFO\u001b[39m '],
      ['WARN', '\u001b[33mWARN\u001b[39m '],
      ['ERROR', '\u001b[31mERROR\u001b[39m'],
      ['FATAL', '\u001b[41m\u001b[97mFATAL\u001b[39m\u001b[49m'],
    ] as const)('colors %s by its severity, and pads it outside the color', async (level, painted) => {
      chalk.level = 1;
      const text = await written(new ConsoleSink(undefined, true, 'stdout', 'pretty', true), [{ ...started, level }]);
      expect(text).toContain(` ${painted} `);
    });

    it('writes plain text when color is turned off', async () => {
      chalk.level = 1;
      const text = await written(new ConsoleSink(undefined, true, 'stdout', 'pretty', false), [step]);
      expect(text).toBe(`${PLAIN_STEP}\n`);
    });

    it('never colors JSON', async () => {
      chalk.level = 1;
      const text = await written(new ConsoleSink(undefined, true, 'stdout', 'json', true), [step]);
      expect(text).toBe(`${JSON.stringify(step)}\n`);
    });

    it('follows what its own stream can show', async () => {
      // stdout is a terminal, and stderr is redirected to a file.
      chalk.level = 1;
      const toStderr = new ConsoleSink(undefined, true, 'stderr', 'pretty');
      expect(await written(toStderr, [step], [], process.stderr)).toBe(`${PLAIN_STEP}\n`);
      // And the other way round.
      chalk.level = 0;
      chalkStderr.level = 1;
      expect(await written(toStderr, [step], [], process.stderr)).toContain(chalkStderr.blue('DEBUG'));
      const toStdout = new ConsoleSink(undefined, true, 'stdout', 'pretty');
      expect(await written(toStdout, [step])).toBe(`${PLAIN_STEP}\n`);
    });
  });
});
