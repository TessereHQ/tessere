import type { Config as ConfigValues } from '@tessere/core';

/**
 * The project's global config: the values of its `Config` block, with every
 * placeholder and expression already evaluated, top to bottom (DSL-099).
 */
export class Config {
  private readonly values: ConfigValues;

  constructor(values: ConfigValues | undefined) {
    this.values = Object.freeze({ ...values });
  }

  /** The values, as expressions read them through `config`. */
  getValues(): ConfigValues {
    return this.values;
  }
}

export { PROCESS_VALUE_NAMES, ProcessValues } from './ProcessValues';
