import type { IResolver, LogLevel, LogLevelName, Schema } from '@tessere/core';
import { parseLogLevel } from '@tessere/core';
import type { IStep, IStepRunner, StepContext, StepOutcome, StepResultSpec } from '../Context';

/** What every step type may take, besides its own attributes. */
export type StepOptions = {
  description?: string | undefined;
  /**
   * The step's `Result` block, whose schema the runner checks the step's
   * value against. Undefined to leave the value unchecked.
   */
  result?: StepResultSpec | undefined;
  /**
   * The step's `condition` attribute, which the runner evaluates before the
   * step runs. Undefined to run every time.
   */
  condition?: IResolver | undefined;
  /** The step's `logLevel` attribute (LOG-014). Undefined to keep the level of the workflow. */
  logLevel?: LogLevelName | undefined;
};

export abstract class AbstractStep implements IStep {
  protected readonly description: string | undefined;
  private readonly result: Schema | undefined;
  private readonly condition: IResolver | undefined;
  private readonly logLevel: LogLevel | undefined;

  /** @throws Error if `options.logLevel` is not a level. */
  constructor(
    protected readonly id: string,
    protected readonly type: string,
    options: StepOptions = {},
  ) {
    this.description = options.description;
    this.result = options.result?.schema;
    this.condition = options.condition;
    this.logLevel = options.logLevel === undefined ? undefined : parseLogLevel(options.logLevel);
  }

  getId(): string {
    return this.id;
  }

  getType(): string {
    return this.type;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getLogLevel(): LogLevel | undefined {
    return this.logLevel;
  }

  getCondition(): IResolver | undefined {
    return this.condition;
  }

  getResult(): Schema | undefined {
    return this.result;
  }

  storesValue(): boolean {
    return true;
  }

  /** @param runner Runs the steps this step holds, if any; most steps leave it out. */
  abstract run(context: StepContext, runner: IStepRunner): Promise<StepOutcome>;
}
