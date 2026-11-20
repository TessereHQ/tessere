import type { IResolver, LogLevelName } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'HaltStep';

/**
 * Ends the workflow early when its condition holds. The workflow's result is
 * then what its `resolver` produces, in place of the `Result`'s. Otherwise
 * the step stores `false`.
 */
export class HaltStep extends AbstractStep {
  /** @param resolver Undefined for a result of `null`. */
  constructor(
    id: string,
    private readonly condition: IResolver,
    private readonly resolver: IResolver | undefined,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, undefined, logLevel);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    if (!(await this.condition.resolve(context))) {
      return { kind: 'value', value: false };
    }
    const result = this.resolver === undefined ? null : await this.resolver.resolve(context);
    return { kind: 'halt', result };
  }
}
