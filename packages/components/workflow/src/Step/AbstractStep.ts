import type { IResolver, LogLevel, LogLevelName, Schema, SourceLocation } from '@tessere/core';
import { parseLogLevel } from '@tessere/core';
import type { IStep, IStepRunner, StepContext, StepOutcome, StepResultSpec, StepStart } from '../Context';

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
  /**
   * The step's `traced` map: values, by name, that its span records once
   * the step is done (OBS-013), which the runner evaluates. Undefined for
   * none.
   */
  traced?: Readonly<Record<string, IResolver>> | undefined;
  /** The step's `logLevel` attribute (LOG-014). Undefined to keep the level of the workflow. */
  logLevel?: LogLevelName | undefined;
  /** Where the step is written, `$source`, which its span names. Undefined for a step written in code. */
  source?: SourceLocation | undefined;
};

export abstract class AbstractStep implements IStep {
  protected readonly id: string;
  protected readonly description: string | undefined;
  private readonly result: Schema | undefined;
  private readonly condition: IResolver | undefined;
  private readonly traced: Readonly<Record<string, IResolver>> | undefined;
  private readonly logLevel: LogLevel | undefined;
  private readonly source: SourceLocation | undefined;

  /**
   * @param id Undefined, or empty, for a step written without an id, such as
   *   the step of a switch's case, whose value is the switch's.
   * @throws Error if `options.logLevel` is not a level.
   */
  constructor(
    id: string | undefined,
    protected readonly type: string,
    options: StepOptions = {},
  ) {
    this.id = id ?? '';
    this.description = options.description;
    this.result = options.result?.schema;
    this.condition = options.condition;
    this.traced = options.traced;
    this.logLevel = options.logLevel === undefined ? undefined : parseLogLevel(options.logLevel);
    this.source = options.source;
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

  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.traced;
  }

  getResult(): Schema | undefined {
    return this.result;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  storesValue(): boolean {
    return true;
  }

  /**
   * @param runner Runs the steps this step holds, if any; most steps leave it out.
   * @param start What the step chose before it started, for a step that implements `start`.
   */
  abstract run(context: StepContext, runner: IStepRunner, start?: StepStart): Promise<StepOutcome>;
}
