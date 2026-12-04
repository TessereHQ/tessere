import { NOOP_DEBUGGER } from '@tessere/core';
import type { Config, IDebugger, IResolver, SourceLocation } from '@tessere/core';
import { failedMatchers, hasMatchers } from './Matchers';
import type { Matchers } from './Matchers';
import type { TestFailure } from './Report';
import { differences, show } from './Values';

/** How a test's call ended: a run's, or, for a step, also `skipped` or `halted`. */
export type CallOutcomeKind = 'completed' | 'rejected' | 'failed' | 'skipped' | 'halted';

/**
 * What a test's call gave, by the names its expectations read: how it ended,
 * and what it gave of a result, a step's value, the state, a listener's
 * reply and an error.
 */
export type CallOutcome = {
  readonly outcome: CallOutcomeKind;
  readonly result?: unknown;
  readonly value?: unknown;
  readonly state?: Readonly<Record<string, unknown>>;
  readonly reply?: unknown;
  readonly error?: Readonly<Record<string, unknown>>;
};

// The code of the error a mock gives for a call nothing in the test answers.
const UNANSWERED = 'TEST_UNANSWERED';

// The names an expectation's expressions read, besides `config`, all of them
// given, undefined for what the call didn't give (DSL-103), which its debug
// point exposes.
function namesOf(outcome: CallOutcome): Record<string, unknown> {
  return {
    outcome: outcome.outcome,
    result: outcome.result,
    value: outcome.value,
    state: outcome.state,
    reply: outcome.reply,
    error: outcome.error,
  };
}

function contextOf(outcome: CallOutcome, config: Config): Record<string, unknown> {
  return { config, ...namesOf(outcome) };
}

/**
 * How the expectations of a test report their debug points: through the
 * test's handle, with what the call gave as its points show it, masked.
 */
export type ExpectDebug = {
  readonly debug: IDebugger;
  readonly shown: CallOutcome;
};

/** Compares one value of what a test's call gave with matchers: the script type `TestSuite/Test/Expect/Check`. */
export class Check {
  private readonly value: IResolver | undefined;
  private readonly matchers: Matchers;

  /** @param attributes The check's `value`, a resolver, and its matchers. */
  constructor(
    private readonly id: string | undefined,
    attributes: Readonly<Record<string, unknown>>,
    private readonly source?: SourceLocation,
  ) {
    const { value, ...matchers } = attributes;
    this.value = value as IResolver | undefined;
    this.matchers = matchers;
  }

  getId(): string | undefined {
    return this.id;
  }

  /** Whether it gives any matcher: a check without one checks nothing. */
  hasMatchers(): boolean {
    return hasMatchers(this.matchers);
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /**
   * What the value fails of the matchers, as one failure. In debug mode, it
   * reports its point first.
   */
  async failures(outcome: CallOutcome, config: Config, debug?: ExpectDebug): Promise<TestFailure[]> {
    if (debug?.debug.enabled === true) {
      await debug.debug.point({ name: 'check', source: this.source, values: namesOf(debug.shown) });
    }
    const label = this.id === undefined ? 'Check' : `Check ${this.id}`;
    let value: unknown;
    try {
      value = await this.value?.resolve(contextOf(outcome, config));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return [{ message: `${label}: its value can't be read: ${message}`, source: this.source }];
    }
    const failed = failedMatchers(this.matchers, value);
    if (failed.length === 0) {
      return [];
    }
    return [{ message: `${label}: expected ${failed.join(' and ')}, got ${show(value)}`, source: this.source }];
  }
}

// The expectations that compare by example, in the order a report names
// them.
const EXAMPLES = ['result', 'value', 'state', 'reply', 'error'] as const;

/**
 * What a test's call must give: the script type `TestSuite/Test/Expect`. Each
 * value is an example: an object checks only the keys it gives. Checks compare
 * one value with matchers, and `that` is an expression that must give true.
 * Without an `outcome`, the call must complete.
 */
export class Expect {
  private readonly examples: Readonly<Record<(typeof EXAMPLES)[number], unknown>>;

  /**
   * @param result Undefined, as each of the examples, for none: `null` is a
   *   value.
   */
  constructor(
    private readonly outcome?: CallOutcomeKind,
    result?: unknown,
    value?: unknown,
    state?: Readonly<Record<string, unknown>>,
    reply?: unknown,
    error?: unknown,
    private readonly that?: IResolver,
    private readonly checks: readonly Check[] = [],
    private readonly source?: SourceLocation,
  ) {
    this.examples = { result, value, state, reply, error };
  }

  /** What a test without `Expect` expects: that its call completes. */
  static completes(source?: SourceLocation): Expect {
    return new Expect(undefined, undefined, undefined, undefined, undefined, undefined, undefined, [], source);
  }

  getChecks(): readonly Check[] {
    return this.checks;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /**
   * What the call's outcome fails of the expectations. Empty if it passes
   * them all. In debug mode, it reports its point first, and each check
   * before it is checked.
   */
  async failures(
    outcome: CallOutcome,
    config: Config,
    debug: ExpectDebug = { debug: NOOP_DEBUGGER, shown: outcome },
  ): Promise<TestFailure[]> {
    if (debug.debug.enabled) {
      await debug.debug.point({ name: 'expect', source: this.source, values: namesOf(debug.shown) });
    }
    const failures: TestFailure[] = [];
    const expected = this.outcome ?? 'completed';
    if (outcome.outcome !== expected) {
      // A call that a mock refused is reported by the mock.
      const message = outcome.error?.message;
      const why = typeof message === 'string' && outcome.error?.code !== UNANSWERED ? `: ${message}` : '';
      failures.push({ message: `outcome: expected ${expected}, got ${outcome.outcome}${why}`, source: this.source });
    }
    for (const name of EXAMPLES) {
      const example = this.examples[name];
      if (example === undefined) {
        continue;
      }
      for (const { path, message } of differences(example, outcome[name], name)) {
        failures.push({ message: `${path}: ${message}`, source: this.source });
      }
    }
    if (this.that !== undefined) {
      failures.push(...(await this.thatFailures(outcome, config)));
    }
    for (const check of this.checks) {
      failures.push(...(await check.failures(outcome, config, debug)));
    }
    return failures;
  }

  // `that` must give true: anything else, or an error, fails.
  private async thatFailures(outcome: CallOutcome, config: Config): Promise<TestFailure[]> {
    let holds: unknown;
    try {
      holds = await this.that?.resolve(contextOf(outcome, config));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return [{ message: `that: can't be evaluated: ${message}`, source: this.source }];
    }
    return holds === true ? [] : [{ message: `that: expected true, got ${show(holds)}`, source: this.source }];
  }
}
