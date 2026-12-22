import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import type { KafkaFormat } from '@tessere/kafka';
import { KAFKA_FORMATS } from '@tessere/kafka';
import type { AgentCall, WorkflowCall } from './WorkflowCall';

/** What happens to a message a route can't handle. */
export type OnFailure = 'retry' | 'skip' | 'dead-letter';

/** What the listener does next with a message. */
export type MessageAction = 'commit' | 'retry' | 'stop' | 'skip' | 'dead-letter';

/** What a `KafkaRoute` may be made without. */
export type KafkaRouteOptions = {
  readonly description?: string | undefined;
  /** Which of its topic's messages it takes: every one, without it. */
  readonly condition?: IResolver | undefined;
  /** How the topic's values are read: `json` if not given. */
  readonly format?: KafkaFormat | undefined;
  /** How the topic's keys are read: `text` if not given. */
  readonly keyFormat?: KafkaFormat | undefined;
  /** `retry` if not given. */
  readonly onFailure?: OnFailure | undefined;
  /** Milliseconds before the first retry, doubled for each after it: 1000 if not given. */
  readonly retryDelay?: number | undefined;
  /** The most milliseconds between two attempts: 60000 if not given. */
  readonly maxRetryDelay?: number | undefined;
  /** Retries before `skip` or `dead-letter` give a message up: 3 if not given. Not with `retry`. */
  readonly retryCount?: number | undefined;
  /** The topic `dead-letter` sends a message it gives up to. */
  readonly deadLetter?: string | undefined;
  /** The call of a workflow: exactly one of `workflow` and `agent`. */
  readonly workflow?: WorkflowCall | undefined;
  readonly agent?: AgentCall | undefined;
  /** Where it is written, which the debug points of the messages it takes are at (`$source`). */
  readonly source?: SourceLocation | undefined;
  /**
   * Values, by name, that the route's span records as
   * `tessere.telemetry.<name>`, once a message it takes is handled (OBS-013).
   * Undefined for none.
   */
  readonly traced?: Readonly<Record<string, IResolver>> | undefined;
};

const ON_FAILURE: readonly string[] = ['retry', 'skip', 'dead-letter'];
const DEFAULT_RETRY_DELAY = 1_000;
const DEFAULT_MAX_RETRY_DELAY = 60_000;
const DEFAULT_RETRY_COUNT = 3;

/**
 * A topic a Kafka listener reads, and the workflow or agent it runs for each
 * of the topic's messages it takes: the script type `KafkaListener/Route`.
 * It says what happens to a message it can't handle.
 */
export class KafkaRoute {
  readonly format: KafkaFormat;
  readonly keyFormat: KafkaFormat;
  readonly onFailure: OnFailure;
  private readonly retryDelay: number;
  private readonly maxRetryDelay: number;
  private readonly retryCount: number;
  private readonly call: WorkflowCall;

  /**
   * @throws Error if the route makes no call or two, or its failure handling
   *   doesn't hold together, naming the route.
   */
  constructor(
    private readonly id: string,
    readonly topic: string,
    private readonly options: KafkaRouteOptions = {},
  ) {
    const what = `The route '${id}'`;
    if (typeof topic !== 'string' || topic === '') {
      throw new Error(`${what} has no topic`);
    }
    const call = options.workflow ?? options.agent;
    if (call === undefined || (options.workflow !== undefined && options.agent !== undefined)) {
      throw new Error(`${what} must call exactly one workflow or agent`);
    }
    this.call = call;
    this.format = options.format ?? 'json';
    this.keyFormat = options.keyFormat ?? 'text';
    for (const [name, value] of [
      ['format', this.format],
      ['keyFormat', this.keyFormat],
    ] as const) {
      if (!KAFKA_FORMATS.includes(value)) {
        throw new Error(`${what}: ${name} must be one of ${KAFKA_FORMATS.join(', ')}`);
      }
    }
    this.onFailure = options.onFailure ?? 'retry';
    if (!ON_FAILURE.includes(this.onFailure)) {
      throw new Error(`${what}: onFailure must be one of ${ON_FAILURE.join(', ')}`);
    }
    if (this.onFailure === 'dead-letter' && options.deadLetter === undefined) {
      throw new Error(`${what}: onFailure = "dead-letter" needs deadLetter, the topic to send a message to`);
    }
    if (this.onFailure !== 'dead-letter' && options.deadLetter !== undefined) {
      throw new Error(`${what}: deadLetter is used only with onFailure = "dead-letter"`);
    }
    if (this.onFailure === 'retry' && options.retryCount !== undefined) {
      throw new Error(
        `${what}: retryCount is used only with onFailure = "skip" or "dead-letter": with "retry", a message is tried ` +
          'again until its run completes',
      );
    }
    this.retryDelay = options.retryDelay ?? DEFAULT_RETRY_DELAY;
    this.maxRetryDelay = options.maxRetryDelay ?? DEFAULT_MAX_RETRY_DELAY;
    this.retryCount = options.retryCount ?? DEFAULT_RETRY_COUNT;
    for (const [name, value] of [
      ['retryDelay', this.retryDelay],
      ['maxRetryDelay', this.maxRetryDelay],
      ['retryCount', this.retryCount],
    ] as const) {
      if (!Number.isInteger(value) || value < 0) {
        throw new Error(`${what}: ${name} must be a whole number, 0 or more`);
      }
    }
  }

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  /** The topic it sends a message it gives up to, for `dead-letter`. */
  getDeadLetter(): string | undefined {
    return this.options.deadLetter;
  }

  getCall(): WorkflowCall {
    return this.call;
  }

  /** Its `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.options.traced;
  }

  /**
   * Its condition, whose reads its span captures under `conditions`
   * (OBS-014). Undefined for one without, which takes every message of its
   * topic.
   */
  getCondition(): IResolver | undefined {
    return this.options.condition;
  }

  /** Whether it has a condition: one without takes every message of its topic. */
  hasCondition(): boolean {
    return this.options.condition !== undefined;
  }

  /**
   * Whether it takes a message, from the execution's values.
   *
   * @throws What the condition throws.
   */
  async takes(context: ExpressionContext): Promise<boolean> {
    return this.options.condition === undefined ? true : Boolean(await this.options.condition.resolve(context));
  }

  /**
   * What happens after an attempt of a message's run failed: it is tried
   * again, after a delay, or it is given up as `onFailure` says.
   *
   * @param attempt The attempt that failed, from 1.
   */
  afterFailure(attempt: number): { action: 'retry'; delay: number } | { action: 'skip' | 'dead-letter' } {
    if (this.onFailure === 'retry' || attempt <= this.retryCount) {
      return { action: 'retry', delay: this.delay(attempt) };
    }
    return { action: this.onFailure };
  }

  /**
   * What happens to a message that can't be handled as it is, which would
   * fail the same way again: its partition stops at it, for `retry`, or it
   * is given up as `onFailure` says.
   */
  afterRejection(): 'stop' | 'skip' | 'dead-letter' {
    return this.onFailure === 'retry' ? 'stop' : this.onFailure;
  }

  /**
   * Milliseconds to wait after an attempt that failed: `retryDelay`, doubled
   * for each attempt after the first, up to `maxRetryDelay`.
   */
  delay(attempt: number): number {
    return Math.min(this.retryDelay * 2 ** Math.max(0, attempt - 1), this.maxRetryDelay);
  }
}
