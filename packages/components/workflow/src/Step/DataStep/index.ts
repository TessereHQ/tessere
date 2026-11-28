import type { IResolver } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'DataStep';

/** What a DataStep may take besides its id and its resolver. It has no description. */
export type DataStepOptions = Omit<StepOptions, 'description'>;

/** Computes a value and stores it under the step's id. */
export class DataStep extends AbstractStep {
  constructor(
    id: string,
    private readonly resolver: IResolver,
    options: DataStepOptions = {},
  ) {
    super(id, TYPE, options);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    return { kind: 'value', value: await this.resolver.resolve(context) };
  }
}
