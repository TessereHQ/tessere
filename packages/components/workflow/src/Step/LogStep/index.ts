import type { IEventEmitter, IResolver } from '@tessere/core';
import { DomainError } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { describeKind } from '../../Runner';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'LogStep';

/** A log step's message gave something other than text that isn't empty (LOG-015). */
export class LogStepError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_LOG_MESSAGE';

  constructor(
    readonly stepId: string,
    readonly value: unknown,
  ) {
    super(`The message of step '${stepId}' must give text that isn't empty, not ${describeKind(value)}`);
    this.name = 'LogStepError';
  }
}

/**
 * What a LogStep may take besides its id, its message and its emitter, whose
 * level is the block's (CORE-039). It has no `Result`, since it produces no
 * value.
 */
export type LogStepOptions = Pick<StepOptions, 'description' | 'condition' | 'traced' | 'logLevel' | 'source'> & {
  /** Produces the data of the record. Undefined for none. */
  data?: IResolver | undefined;
};

/** The one event a log step emits. */
export type LogStepEvent = 'outcome.logged';

/**
 * Writes an app record on purpose, with a level, a message and data of the
 * author's choosing (LOG-015). Each time it runs, it evaluates its message
 * and its data, and emits `outcome.logged` with them; the event's level is
 * the block's, as the manifest declares (CORE-039). Its `condition`, which
 * the runner evaluates, decides whether it runs. It produces no value, so it
 * leaves the state and the workflow's result as they were, even when it is
 * skipped.
 */
export class LogStep extends AbstractStep {
  private readonly data: IResolver | undefined;

  /**
   * @param message Produces the record's message, which must be text that
   *   isn't empty.
   * @param events The step's emitter, which gives the event the block's
   *   level.
   */
  constructor(
    id: string,
    private readonly message: IResolver,
    private readonly events: IEventEmitter<LogStepEvent>,
    options: LogStepOptions = {},
  ) {
    super(id, TYPE, {
      description: options.description,
      condition: options.condition,
      traced: options.traced,
      logLevel: options.logLevel,
      source: options.source,
    });
    this.data = options.data;
  }

  /** A log step never stores a value, so it stores none when it is skipped either. */
  override storesValue(): boolean {
    return false;
  }

  /** @throws LogStepError if the message gives anything but text that isn't empty. */
  async run(context: StepContext): Promise<StepOutcome> {
    const message = await this.message.resolve(context);
    if (typeof message !== 'string' || message === '') {
      throw new LogStepError(this.id, message);
    }
    const data = this.data === undefined ? undefined : await this.data.resolve(context);
    this.events.emit('outcome.logged', data, message);
    return { kind: 'none' };
  }
}
