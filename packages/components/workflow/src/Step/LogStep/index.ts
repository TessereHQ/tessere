import type { IEventEmitter, IResolver, LogLevelName } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'LogStep';

/** The one event a log step emits. */
export type LogStepEvent = 'outcome.logged';

/**
 * Writes an app record on purpose, with a level, a message and data of the
 * author's choosing (LOG-015). Each time it runs, it emits `outcome.logged`,
 * whose level and message are the block's, as the manifest declares
 * (CORE-039); its `condition`, which the runner evaluates, decides whether it
 * runs. It produces no value, so it leaves the state and the workflow's
 * result as they were, even when it is skipped.
 */
export class LogStep extends AbstractStep {
  /**
   * @param data Produces the event's data. Undefined for none.
   * @param events The step's emitter, which gives the event the block's level
   *   and message.
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly data: IResolver | undefined,
    private readonly events: IEventEmitter<LogStepEvent>,
    condition?: IResolver,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, { description, condition, logLevel });
  }

  /** A log step never stores a value, so it stores none when it is skipped either. */
  override storesValue(): boolean {
    return false;
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const data = this.data === undefined ? undefined : await this.data.resolve(context);
    this.events.emit('outcome.logged', data);
    return { kind: 'none' };
  }
}
