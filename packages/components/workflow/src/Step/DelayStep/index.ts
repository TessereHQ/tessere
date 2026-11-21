import type { IResolver, LogLevelName } from '@tessere/core';
import { DomainError } from '@tessere/core';
import type { StepContext, StepOutcome, StepResultSpec } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'DelayStep';

/**
 * The longest delay, in milliseconds: the most Node's timers can wait. A
 * timer set for longer fires at once.
 */
export const MAX_DELAY = 2_147_483_647;

/** A delay step's duration is not a whole number of milliseconds it can wait. */
export class DelayStepError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_DELAY';

  constructor(
    stepId: string,
    readonly duration: unknown,
  ) {
    super(
      `The duration of step '${stepId}' must be a whole number of milliseconds from 0 to ${MAX_DELAY}, not ${describe(duration)}`,
    );
    this.name = 'DelayStepError';
  }
}

function describe(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : String(value);
}

/**
 * Waits the number of milliseconds its `duration` produces, and stores that
 * number under its id. It stores the duration it was given, not the time it
 * measured, so that the value is the same on every run. The wait happens in
 * the process: long waits that do not hold resources are for durable
 * workflows (DUR-007).
 */
export class DelayStep extends AbstractStep {
  constructor(
    id: string,
    description: string | undefined,
    private readonly duration: IResolver,
    result?: StepResultSpec,
    condition?: IResolver,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, { description, result, condition, logLevel });
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const duration = await this.duration.resolve(context);
    if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 0 || duration > MAX_DELAY) {
      throw new DelayStepError(this.id, duration);
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, duration);
    });
    return { kind: 'value', value: duration };
  }
}
