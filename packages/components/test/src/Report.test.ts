import { describe, expect, it } from '@jest/globals';
import type { LogRecord } from '@tessere/core';
import { logLine, passed, reportLines, summarize } from './Report';
import type { FileResult } from './Report';

const record: LogRecord = {
  timestamp: '2026-11-25T08:00:00.000Z',
  level: 'DEBUG',
  stream: 'app',
  message: 'The step completed',
  event: { name: 'step.completed', type: 'Workflow', data: { output: 6.5 } },
  workflow: { id: 'cost', stepId: 'price' },
};

const files: FileResult[] = [
  {
    file: '/project/index.test.tess',
    problems: [],
    warnings: ['index.test.tess:3:1: warning DSL_NO_EFFECT: never used'],
    tests: [
      { id: 'quotes', description: 'A parcel', failures: [], log: [record] },
      {
        id: 'fails',
        failures: [
          {
            message: 'result.cost: expected 7, got 6.5',
            source: { file: '/project/index.test.tess', importChain: [], line: 23, column: 4 },
          },
          { message: 'One\ntwo' },
        ],
        log: [record, { ...record, workflow: { id: 'cost' }, event: { name: 'workflow.completed', type: 'Workflow' } }],
      },
    ],
  },
  { file: '/elsewhere/broken.test.tess', problems: ['broken.test.tess:1:1: error DSL_SYNTAX: bad'], tests: [] },
];

describe('summarize and passed', () => {
  it('counts the tests and the files that could not run', () => {
    expect(summarize(files)).toEqual({ files: 2, tests: 2, passed: 1, failed: 1, broken: 1 });
    expect(passed(files)).toBe(false);
    expect(passed([{ file: 'a', problems: [], tests: [{ id: 'ok', failures: [], log: [] }] }])).toBe(true);
    expect(passed([{ file: 'a', problems: ['bad'], tests: [] }])).toBe(false);
  });
});

describe('logLine', () => {
  it('gives the level, the event, the message, the workflow and step, and the data', () => {
    expect(logLine(record)).toBe('debug step.completed       The step completed [cost.price] {"output":6.5}');
    // In the run of a collection step for an item.
    expect(logLine({ ...record, workflow: { id: 'cost', stepId: 'prices', index: 2 } })).toBe(
      'debug step.completed       The step completed [cost.prices[2]] {"output":6.5}',
    );
    const { event: _event, workflow: _workflow, ...bare } = record;
    expect(logLine(bare)).toBe('debug                      The step completed');
  });
});

describe('reportLines', () => {
  it('reports each file and test, what a failed test found and its log, and the numbers', () => {
    expect(reportLines(files, { relativeTo: '/project' })).toEqual([
      'index.test.tess',
      '  ! index.test.tess:3:1: warning DSL_NO_EFFECT: never used',
      '  ✓ quotes: A parcel',
      '  ✗ fails',
      '      result.cost: expected 7, got 6.5 (index.test.tess:24)',
      '      One\n        two',
      '      The app log of the run:',
      '        debug step.completed       The step completed [cost.price] {"output":6.5}',
      '        debug workflow.completed   The step completed [cost]',
      '',
      '/elsewhere/broken.test.tess',
      '  ! broken.test.tess:1:1: error DSL_SYNTAX: bad',
      '',
      '2 files, 2 tests: 1 passed, 1 failed, 1 file could not run',
    ]);
  });

  it('names the script each file was checked against, only if there is more than one', () => {
    const run = (file: string, script: string) => ({ file, script, problems: [], tests: [] });
    expect(
      reportLines([run('/p/src/a.test.tess', '/p/src/index.tess'), run('/p/src/a.test.tess', '/p/src/dev.tess')], {
        relativeTo: '/p',
      }).filter((line) => line.endsWith('.tess')),
    ).toEqual(['src/a.test.tess, against src/index.tess', 'src/a.test.tess, against src/dev.tess']);
    expect(reportLines([run('/p/src/a.test.tess', '/p/src/index.tess')], { relativeTo: '/p' })[0]).toBe(
      'src/a.test.tess',
    );
  });

  it("names a file by its suite's description, before its path, if it gives one", () => {
    const run = (file: string, script: string, description?: string) => ({
      file,
      script,
      description,
      problems: [],
      tests: [],
    });
    expect(
      reportLines(
        [
          run('/p/src/a.test.tess', '/p/src/index.tess', 'The checkout'),
          run('/p/src/b.test.tess', '/p/src/index.tess'),
        ],
        { relativeTo: '/p' },
      ).filter((line) => line.includes('.tess')),
    ).toEqual(['The checkout (src/a.test.tess)', 'src/b.test.tess']);
    // The script it was checked against comes after it.
    expect(
      reportLines(
        [run('/p/src/a.test.tess', '/p/src/index.tess', 'The checkout'), run('/p/src/a.test.tess', '/p/src/dev.tess')],
        { relativeTo: '/p' },
      )[0],
    ).toBe('The checkout (src/a.test.tess), against src/index.tess');
  });

  it('marks what to color with the console tags', () => {
    const lines = reportLines(files, { relativeTo: '/project', tags: true });
    // A file is headed by its path, without a description.
    expect(lines[0]).toBe('<highlight>index.test.tess</highlight>');
    const described = files.slice(0, 1).map((file) => ({ ...file, description: 'Prices' }));
    expect(reportLines(described, { relativeTo: '/project', tags: true })[0]).toBe(
      '<highlight>Prices</highlight> <muted>(index.test.tess)</muted>',
    );
    expect(lines).toContain('  <command>✓</command> quotes: A parcel');
    expect(lines).toContain('  <error>✗</error> fails');
    expect(lines).toContain('  <highlight>!</highlight> index.test.tess:3:1: warning DSL_NO_EFFECT: never used');
  });

  it('names files relative to the working directory, and a test without a log', () => {
    const lines = reportLines([
      {
        file: `${process.cwd()}/a.test.tess`,
        problems: [],
        tests: [{ id: 'x', failures: [{ message: 'no' }], log: [] }],
      },
    ]);
    expect(lines).toEqual(['a.test.tess', '  ✗ x', '      no', '', '1 file, 1 test: 0 passed, 1 failed']);
  });
});

describe('reportLines with suites', () => {
  it('reports each test under the suites that hold it, indented one step for each', () => {
    const suite = (id: string, description?: string) => ({ id, ...(description === undefined ? {} : { description }) });
    const lines = reportLines(
      [
        {
          file: '/project/index.test.tess',
          problems: [],
          tests: [
            { id: 'outside', failures: [], log: [] },
            { id: 'a', suites: [suite('submitting', 'Once fetched')], failures: [], log: [] },
            {
              id: 'b',
              suites: [suite('submitting', 'Once fetched'), suite('deeper')],
              failures: [{ message: 'value: expected 1, got 2\nmore' }],
              log: [record],
            },
            { id: 'c', suites: [suite('submitting', 'Once fetched')], failures: [], log: [] },
            { id: 'd', suites: [suite('other')], failures: [], log: [] },
          ],
        },
      ],
      { relativeTo: '/project' },
    );
    expect(lines).toEqual([
      'index.test.tess',
      '  ✓ outside',
      '  submitting: Once fetched',
      '    ✓ a',
      '    deeper',
      '      ✗ b',
      '          value: expected 1, got 2\n            more',
      '          The app log of the run:',
      '            debug step.completed       The step completed [cost.price] {"output":6.5}',
      '    ✓ c',
      '  other',
      '    ✓ d',
      '',
      '1 file, 5 tests: 4 passed, 1 failed',
    ]);
  });
});
