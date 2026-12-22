import { debugName, NOOP_DEBUGGER } from '@tessere/core';
import type {
  ComponentEvent,
  IDebugger,
  IEventSubscriber,
  ILogSink,
  ListenerContext,
  LogEntry,
  LogRecord,
  SourceLocation,
} from '@tessere/core';
import type { AgentCall, CommandCall, ITestCall, ListenerCall, WorkflowCall } from './Calls';
import { Expect } from './Expect';
import type { IMock } from './Mocks';
import type { TestFailure } from './Report';

/** What a test runs with. */
export type TestContext = {
  /** What the service's listeners would be started with (LSN-001). */
  readonly listener: ListenerContext;
  /** The mocks in place for the test, whose use it checks once its call has run. */
  readonly mocks: readonly IMock[];
  /** Its fixtures, as its expressions read them, which its debug point exposes. */
  readonly fixtures?: unknown;
};

/**
 * One test: a call, of a workflow, one of its steps, an agent, a listener or
 * a command, and what it must give. The script type `TestSuite/Test`.
 */
export class Test {
  private readonly call: ITestCall;
  private readonly expect: Expect;

  /**
   * @param expect Undefined for none: the call must then complete, and what
   *   it finds wrong names the test's own place.
   * @param debug Reports its points, and those of its call and its
   *   expectations, in debug mode (`tessere test --debug`).
   * @param command The call of a command, after the others' parameters, so
   *   that those keep their places.
   * @throws Error if it gives no call, or several.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    workflow: WorkflowCall | undefined,
    agent: AgentCall | undefined,
    listener: ListenerCall | undefined,
    expect?: Expect,
    private readonly source?: SourceLocation,
    private readonly debug: IDebugger = NOOP_DEBUGGER,
    command?: CommandCall,
  ) {
    this.expect = expect ?? Expect.completes(source);
    const calls = [workflow, agent, listener, command].filter((call) => call !== undefined);
    const [call] = calls;
    if (call === undefined || calls.length > 1) {
      throw new Error(`The test '${id}' must call one workflow, agent, listener or command`);
    }
    this.call = call;
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /**
   * Runs its call and checks what it gave, and then how the mocks were used.
   * In debug mode, it runs in a frame of its own, `Test(id)`, on a thread
   * named after it, which holds what its call runs, with a point before its
   * call, at the test, exposing its `fixtures`, and one at its call.
   *
   * @returns What it found wrong. Empty if the test passed.
   */
  async run(context: TestContext): Promise<TestFailure[]> {
    const { debug } = this;
    if (!debug.enabled) {
      return this.check(context);
    }
    const name = debugName('Test', this.id);
    return debug.frame({ name, thread: this.description ?? name, source: this.source }, async () => {
      await debug.point({ name: 'test', source: this.source, values: { fixtures: context.fixtures ?? {} } });
      await debug.point({ name: 'call', source: this.call.getSource(), values: this.call.debugValues() });
      return this.check(context);
    });
  }

  private async check(context: TestContext): Promise<TestFailure[]> {
    const outcome = await this.call.run(context.listener);
    const { debug } = this;
    const failures = await this.expect.failures(
      outcome,
      context.listener.config,
      debug.enabled ? { debug, shown: this.call.shown(outcome) } : undefined,
    );
    for (const mock of context.mocks) {
      failures.push(...mock.verify());
    }
    return failures;
  }
}

/**
 * Tests, and suites of tests, with the environment and the mocks they
 * share: the script type `TestSuite`, the root block of a test file, which
 * can hold suites of its own, at any depth. `tessere test` builds each test
 * on its own, with the mocks in place, rather than the suite, which holds
 * them for a library user.
 */
export class TestSuite {
  /** @param tests Its tests and the suites nested in it, in order. */
  constructor(
    private readonly id: string | undefined,
    private readonly description: string | undefined,
    private readonly env: Readonly<Record<string, string>> = {},
    private readonly process: Readonly<Record<string, unknown>> = {},
    private readonly mocks: unknown,
    private readonly tests: readonly (Test | TestSuite)[] = [],
  ) {}

  getId(): string | undefined {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getEnv(): Readonly<Record<string, string>> {
    return this.env;
  }

  /** The values of `process` it pins, in place of the machine's (CORE-045). */
  getProcess(): Readonly<Record<string, unknown>> {
    return this.process;
  }

  getMocks(): unknown {
    return this.mocks;
  }

  getTests(): readonly (Test | TestSuite)[] {
    return this.tests;
  }
}

/**
 * Takes the place of a script's `Logger` in a test, so that its sinks are
 * not built: the script type `TestSuite/Log`. The runner records the app log
 * itself, with a `LogRecorder`.
 */
export class TestLog {}

/**
 * A sink that keeps the records it is given, for the report of a test
 * (LOG-017), and a subscriber to the events of what the test builds, which
 * keeps the `telemetry.failed` ones, whatever their level, since a block's log
 * level may keep them out of the log (TEST-016).
 */
export class LogRecorder implements ILogSink, IEventSubscriber {
  private readonly records: LogRecord[] = [];
  // The data of each telemetry.failed event received.
  private readonly failedTraces: unknown[] = [];

  receive(event: ComponentEvent): void {
    if (event.name === 'telemetry.failed') {
      this.failedTraces.push(event.data);
    }
  }

  write(entries: readonly LogEntry[]): Promise<void> {
    this.records.push(...entries.map(({ record }) => record));
    return Promise.resolve();
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }

  getRecords(): readonly LogRecord[] {
    return this.records;
  }

  /**
   * A failure for each value of a block's `Telemetry` that failed
   * (TEST-016): each `telemetry.failed` event a component emitted, such as the workflow's, which
   * names its block, the value and where its expression is, as it received
   * it, whatever its level. A mistake in one would otherwise show only once
   * the service runs with telemetry on.
   */
  tracedFailures(): TestFailure[] {
    return this.failedTraces.flatMap((data) => {
      if (typeof data !== 'object' || data === null) {
        return [];
      }
      const { block, name: value, location, error } = data as Record<string, unknown>;
      const message = (error as { message?: unknown } | undefined)?.message;
      const what = typeof value === 'string' ? `The Telemetry value '${value}'` : 'A Telemetry value';
      const of = typeof block === 'string' ? ` of ${block}` : '';
      const why = typeof message === 'string' ? `: ${message}` : '';
      const source = typeof location === 'string' ? sourceOf(location) : undefined;
      return [{ message: `${what}${of} failed${why}`, ...(source === undefined ? {} : { source }) }];
    });
  }
}

// A place in a script written file:line:column, counted from one, as a
// component's records give it.
function sourceOf(place: string): SourceLocation | undefined {
  const match = /^(.*):(\d+):(\d+)$/.exec(place);
  if (match === null) {
    return undefined;
  }
  const [, file = '', line = '1', column = '1'] = match;
  return { file, importChain: [], line: Number(line) - 1, column: Number(column) - 1 };
}
