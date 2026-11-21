import type { IResolver, LogLevelName } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'HaltStep';

/**
 * Ends the workflow early. The workflow's result is then what its `resolver`
 * produces, in place of the `Result`'s. It halts whenever it runs, so its
 * `condition`, which the runner evaluates, decides whether it halts; when the
 * condition does not hold, the step is skipped and stores `null`.
 */
export class HaltStep extends AbstractStep {
  /**
   * @param resolver Undefined for a result of `null`.
   * @param condition Undefined to halt every time.
   */
  constructor(
    id: string,
    private readonly resolver: IResolver | undefined,
    condition?: IResolver,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, { condition, logLevel });
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const result = this.resolver === undefined ? null : await this.resolver.resolve(context);
    return { kind: 'halt', result };
  }
}
