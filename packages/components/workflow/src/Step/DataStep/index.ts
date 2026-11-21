import type { IResolver, LogLevelName } from '@tessere/core';
import type { StepContext, StepOutcome, StepResultSpec } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'DataStep';

/** Computes a value and stores it under the step's id. */
export class DataStep extends AbstractStep {
  constructor(
    id: string,
    private readonly resolver: IResolver,
    result?: StepResultSpec,
    condition?: IResolver,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, { result, condition, logLevel });
  }

  async run(context: StepContext): Promise<StepOutcome> {
    return { kind: 'value', value: await this.resolver.resolve(context) };
  }
}
