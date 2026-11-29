import type { IEventEmitter, IResolver } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'LogStep';

/**
 * What a LogStep may take besides its id and its emitter, whose level and
 * message are the block's (CORE-039). It has no `Result`, since it produces
 * no value.
 */
export type LogStepOptions = Pick<StepOptions, 'description' | 'condition' | 'logLevel' | 'source'> & {
  /** Produces the data of the record. Undefined for none. */
  data?: IResolver | undefined;
};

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
  private readonly data: IResolver | undefined;

  constructor(
    id: string,
    private readonly events: IEventEmitter<LogStepEvent>,
    options: LogStepOptions = {},
  ) {
    super(id, TYPE, {
      description: options.description,
      condition: options.condition,
      logLevel: options.logLevel,
      source: options.source,
    });
    this.data = options.data;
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
