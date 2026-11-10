import type { IResolver } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'DataStep';

/** Computes a value and stores it under the step's id. */
export class DataStep extends AbstractStep {
  constructor(
    id: string,
    private readonly source: IResolver,
  ) {
    super(id, TYPE, undefined);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    return { kind: 'value', value: await this.source.resolve(context) };
  }
}
