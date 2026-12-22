import type { IEventEmitter, IResolver, ResolverOrigin, SourceLocation } from '@tessere/core';
import { DomainError } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'AssertStep';

/**
 * What an AssertStep may take besides its id, its condition and its emitter.
 * It has no `Result`, since it produces no value, and its condition is the
 * assertion, not whether it runs.
 */
export type AssertStepOptions = Pick<StepOptions, 'description' | 'traced' | 'logLevel' | 'source'> & {
  /** What should have held, in the author's words. Undefined for none. */
  message?: string | undefined;
  /** Produces the values that explain a failure, evaluated only when the assertion fails. Undefined for none. */
  data?: IResolver | undefined;
};

/** The one event an assert step emits. */
export type AssertStepEvent = 'assertion.failed';

/**
 * An assertion of a workflow did not hold (WF-046): the workflow is wrong, or
 * something it relies on is, rather than the request. A listener answers it
 * as an internal error, as an HTTP listener does with a 500.
 */
export class AssertStepError extends DomainError {
  readonly code = 'WORKFLOW_ASSERTION_FAILED';

  /**
   * @param value What the condition gave, a falsy value.
   * @param origin The condition's expression and its place in the script,
   *   when they are known.
   * @param assertion The step's `message`, what must hold.
   * @param data What the step's `data` gave, the values that explain it.
   */
  constructor(
    readonly stepId: string,
    readonly value: unknown,
    readonly origin: ResolverOrigin | undefined,
    readonly assertion: string | undefined,
    readonly data: unknown,
  ) {
    const condition = origin === undefined ? 'its condition' : `its condition \`${origin.expression}\``;
    const where = origin?.location === undefined ? '' : ` at ${placeOf(origin.location)}`;
    const reason = `${condition}${where} gave ${describe(value)}`;
    super(`The assertion of step '${stepId}' failed: ${assertion === undefined ? reason : `${assertion} (${reason})`}`);
    this.name = 'AssertStepError';
  }
}

// A place in a script as editors and terminals link it: file:line:column,
// counted from one.
function placeOf({ file, line, column }: SourceLocation): string {
  return `${file ?? '(script)'}:${line + 1}:${column + 1}`;
}

// A falsy value as the script would write it.
function describe(value: unknown): string {
  if (typeof value === 'string') {
    return `'${value}'`;
  }
  if (typeof value === 'bigint') {
    return `${value}n`;
  }
  return String(value);
}

/**
 * Checks that something holds that the workflow relies on, such as a value
 * another system must give (WF-046). Its `condition` is the assertion, not
 * whether the step runs: the step runs every time, and when the condition
 * gives a falsy value, it emits `assertion.failed`, an error record that says
 * which step failed, where its condition is in the script, what it gave, and
 * what its `message` and `data` give, and then fails the workflow with an
 * `AssertStepError`. When the condition holds, the step produces no value, so
 * it leaves the state and the result as they were.
 *
 * Unlike a `HaltStep`, which ends a workflow early on purpose, with a result,
 * a failed assertion is an internal error.
 */
export class AssertStep extends AbstractStep {
  private readonly message: string | undefined;
  private readonly data: IResolver | undefined;

  /**
   * @param assertion The step's `condition`: gives a truthy value when all is
   *   as it should be.
   * @param events The step's emitter.
   */
  constructor(
    id: string,
    private readonly assertion: IResolver,
    private readonly events: IEventEmitter<AssertStepEvent>,
    options: AssertStepOptions = {},
  ) {
    // The condition is the step's own: the runner does not see it, so the
    // step is never skipped.
    super(id, TYPE, {
      description: options.description,
      traced: options.traced,
      logLevel: options.logLevel,
      source: options.source,
    });
    this.message = options.message;
    this.data = options.data;
  }

  /** Its `condition`, the assertion, which it evaluates itself. */
  getAssertion(): IResolver {
    return this.assertion;
  }

  /** An assert step never stores a value. */
  override storesValue(): boolean {
    return false;
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const value = await this.assertion.resolve(context);
    if (value) {
      return { kind: 'none' };
    }
    const data = this.data === undefined ? undefined : await this.data.resolve(context);
    const { origin } = this.assertion;
    this.events.emit('assertion.failed', () => ({
      ...(this.message === undefined ? {} : { message: this.message }),
      condition: {
        ...(origin === undefined ? {} : { expression: origin.expression }),
        ...(origin?.location === undefined ? {} : { location: placeOf(origin.location) }),
        value: describe(value),
      },
      ...(data === undefined ? {} : { data }),
    }));
    throw new AssertStepError(this.id, value, origin, this.message, data);
  }
}
