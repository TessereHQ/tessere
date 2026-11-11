import type { LogLevel, LogLevelName } from '@tessere/core';
import { parseLogLevel } from '@tessere/core';
import type { IStep, StepContext, StepOutcome } from '../Context';

export abstract class AbstractStep implements IStep {
  private readonly logLevel: LogLevel | undefined;

  /**
   * @param logLevel The step's `logLevel` attribute (LOG-014). Undefined to keep
   *   the level of the workflow.
   * @throws Error if `logLevel` is not a level.
   */
  constructor(
    protected readonly id: string,
    protected readonly type: string,
    protected readonly description: string | undefined,
    logLevel?: LogLevelName,
  ) {
    this.logLevel = logLevel === undefined ? undefined : parseLogLevel(logLevel);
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

  abstract run(context: StepContext): Promise<StepOutcome>;
}
