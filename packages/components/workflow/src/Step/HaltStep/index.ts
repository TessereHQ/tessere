import type { IResolver } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'HaltStep';

/**
 * What a HaltStep may take besides its id. It has no description and no
 * `Result`, since its result is the workflow's.
 */
export type HaltStepOptions = Pick<StepOptions, 'condition' | 'traced' | 'logLevel' | 'source'> & {
  /** Produces the workflow's result. Undefined for `null`. */
  resolver?: IResolver | undefined;
};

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
  private readonly resolver: IResolver | undefined;

  constructor(id: string, options: HaltStepOptions = {}) {
    super(id, TYPE, {
      condition: options.condition,
      traced: options.traced,
      logLevel: options.logLevel,
      source: options.source,
    });
    this.resolver = options.resolver;
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const result = this.resolver === undefined ? null : await this.resolver.resolve(context);
    return { kind: 'halt', result };
  }
}
