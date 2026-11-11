import type { IEventEmitter, IResolver, LogLevelName } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'LogStep';

/** The one event a log step emits. */
export type LogStepEvent = 'outcome.logged';

/**
 * Writes an app record on purpose, with a level, a message and data of the
 * author's choosing (LOG-015). If its condition holds, or it has none, it
 * emits `outcome.logged`, whose level and message are the block's, as the
 * manifest declares (CORE-039). It produces no value, so it leaves the state
 * and the workflow's result as they were.
 */
export class LogStep extends AbstractStep {
  /**
   * @param condition Undefined to log every time.
   * @param data Produces the event's data. Undefined for none.
   * @param events The step's emitter, which gives the event the block's level
   *   and message.
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly condition: IResolver | undefined,
    private readonly data: IResolver | undefined,
    private readonly events: IEventEmitter<LogStepEvent>,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, description, logLevel);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    if (this.condition !== undefined && !(await this.condition.resolve(context))) {
      return { kind: 'none' };
    }
    const data = this.data === undefined ? undefined : await this.data.resolve(context);
    this.events.emit('outcome.logged', data);
    return { kind: 'none' };
  }
}
