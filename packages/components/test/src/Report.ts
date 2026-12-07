import { relative } from 'node:path';
import type { LogRecord, SourceLocation } from '@tessere/core';
import type { SuiteLabel } from './Plan';
import { show } from './Values';

/** One thing a test found wrong, with where in the test file it was expected, if known. */
export type TestFailure = {
  readonly message: string;
  readonly source?: SourceLocation | undefined;
};

/** How one test went. It passed if it found nothing wrong. */
export type TestResult = {
  readonly id: string;
  readonly description?: string | undefined;
  readonly source?: SourceLocation | undefined;
  /** The suites nested in its file that hold it, the outermost first. */
  readonly suites?: readonly SuiteLabel[];
  readonly failures: readonly TestFailure[];
  /** The app log of its run, at every level the script lets through. */
  readonly log: readonly LogRecord[];
};

/** How the tests of one test file went. */
export type FileResult = {
  readonly file: string;
  /**
   * The description of its suite, which the report shows before the file.
   * None for a file that couldn't be read, or that gives none.
   */
  readonly description?: string | undefined;
  /** The script it was checked against, if one was found. */
  readonly script?: string;
  /** Problems that kept its tests from running, such as errors in the file. */
  readonly problems: readonly string[];
  /** What the DSL warns of in the file, which doesn't keep its tests from running. */
  readonly warnings?: readonly string[];
  readonly tests: readonly TestResult[];
};

/** The numbers of a run of tests. */
export type Summary = {
  readonly files: number;
  readonly tests: number;
  readonly passed: number;
  readonly failed: number;
  /** The files whose tests could not run. */
  readonly broken: number;
};

export type ReportOptions = {
  /** The directory files are named relative to. The working directory if not given. */
  readonly relativeTo?: string;
  /**
   * Whether the lines mark what to color with the console's tags, such as
   * `<command>✓</command>`.
   */
  readonly tags?: boolean;
};

/** Counts the tests of a run. */
export function summarize(files: readonly FileResult[]): Summary {
  const tests = files.flatMap((file) => file.tests);
  const failed = tests.filter((test) => test.failures.length > 0).length;
  return {
    files: files.length,
    tests: tests.length,
    passed: tests.length - failed,
    failed,
    broken: files.filter((file) => file.problems.length > 0).length,
  };
}

/** Whether a run of tests passed: every test passed, and every file could run. */
export function passed(files: readonly FileResult[]): boolean {
  const { failed, broken } = summarize(files);
  return failed === 0 && broken === 0;
}

// A file as a report names it: relative to the base, unless it is outside it.
function nameOf(file: string, base: string): string {
  const name = relative(base, file);
  return name.startsWith('..') ? file : name;
}

function placeOf(source: SourceLocation | undefined, base: string): string {
  if (source === undefined || source.file === null) {
    return '';
  }
  return ` (${nameOf(source.file, base)}:${source.line + 1})`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** One record of the app log, as a report shows it: its level, its event and its message. */
export function logLine(record: LogRecord): string {
  const event = (record.event ?? {}) as { name?: unknown; data?: unknown };
  const name = typeof event.name === 'string' ? event.name : '';
  const { workflow } = record;
  const item = workflow?.index === undefined ? '' : `[${String(workflow.index)}]`;
  const step = workflow?.stepId === undefined ? '' : `.${workflow.stepId}${item}`;
  const where = workflow === undefined ? '' : ` [${workflow.id}${step}]`;
  const data = event.data === undefined ? '' : ` ${show(event.data)}`;
  return `${record.level.toLowerCase().padEnd(5)} ${name.padEnd(20)} ${record.message}${where}${data}`;
}

// The number of suites, from the outermost, that two lists of them share.
function shared(a: readonly SuiteLabel[], b: readonly SuiteLabel[]): number {
  let count = 0;
  while (count < a.length && count < b.length && a[count]?.id === b[count]?.id) {
    count += 1;
  }
  return count;
}

/**
 * The lines that report a run of tests: each file, after the description of
 * its suite if it gives one, and the script it was checked against if the
 * files were checked against more than one, then each test under the suites that hold it, indented one step for each, with a ✓ or a ✗
 * and its description; for a test that failed, what it found wrong and the
 * app log of its run; and last, the numbers.
 */
export function reportLines(files: readonly FileResult[], options: ReportOptions = {}): string[] {
  const base = options.relativeTo ?? process.cwd();
  const tag = (name: string, text: string) => (options.tags === true ? `<${name}>${text}</${name}>` : text);
  const lines: string[] = [];
  const scripts = new Set(files.flatMap(({ script }) => (script === undefined ? [] : [script])));
  for (const file of files) {
    const against = scripts.size > 1 && file.script !== undefined ? `, against ${nameOf(file.script, base)}` : '';
    // The description is the heading, and where the file is comes after it,
    // in gray. A file without one is headed by its path.
    const name = nameOf(file.file, base);
    lines.push(
      file.description === undefined
        ? `${tag('highlight', name)}${against === '' ? '' : tag('muted', against)}`
        : `${tag('highlight', file.description)} ${tag('muted', `(${name})${against}`)}`,
    );
    for (const problem of file.problems) {
      lines.push(`  ${tag('error', '!')} ${problem.replaceAll('\n', '\n    ')}`);
    }
    for (const warning of file.warnings ?? []) {
      lines.push(`  ${tag('highlight', '!')} ${warning.replaceAll('\n', '\n    ')}`);
    }
    let shown: readonly SuiteLabel[] = [];
    for (const test of file.tests) {
      const suites = test.suites ?? [];
      // The suites this test is in that the test before it isn't.
      for (let depth = shared(shown, suites); depth < suites.length; depth += 1) {
        const suite = suites[depth];
        if (suite !== undefined) {
          const about = suite.description === undefined ? '' : `: ${suite.description}`;
          lines.push(`${'  '.repeat(depth + 1)}${suite.id}${about}`);
        }
      }
      shown = suites;
      const indent = '  '.repeat(suites.length + 1);
      const description = test.description === undefined ? '' : `: ${test.description}`;
      if (test.failures.length === 0) {
        lines.push(`${indent}${tag('command', '✓')} ${test.id}${description}`);
        continue;
      }
      lines.push(`${indent}${tag('error', '✗')} ${test.id}${description}`);
      for (const failure of test.failures) {
        lines.push(
          `${indent}    ${failure.message.replaceAll('\n', `\n${indent}      `)}${placeOf(failure.source, base)}`,
        );
      }
      if (test.log.length > 0) {
        lines.push(`${indent}    The app log of the run:`);
        lines.push(...test.log.map((record) => `${indent}      ${logLine(record)}`));
      }
    }
    lines.push('');
  }
  const { files: count, tests, passed: passing, failed, broken } = summarize(files);
  const parts = [`${passing} passed`, `${failed} failed`];
  if (broken > 0) {
    parts.push(`${plural(broken, 'file', 'files')} could not run`);
  }
  lines.push(`${plural(count, 'file', 'files')}, ${plural(tests, 'test', 'tests')}: ${parts.join(', ')}`);
  return lines;
}
