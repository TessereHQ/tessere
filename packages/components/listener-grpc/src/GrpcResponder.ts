import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import type { StatusName } from '@tessere/grpc';
import { STATUS_NAMES, isStatusName } from '@tessere/grpc';

/**
 * What a responder may take (RSP-001). Each resolver is evaluated for each
 * call, with the execution's values in its context, such as `request` and
 * `workflow`.
 */
export type GrpcResponderOptions = {
  /** Undefined for a responder that nothing refers to. */
  readonly id?: string | undefined;
  /** Undefined to always answer. */
  readonly condition?: IResolver | undefined;
  /**
   * The status it answers with. Undefined for `OK`, or the status of the
   * answer the listener gives itself that it replaces.
   */
  readonly code?: StatusName | undefined;
  /** Produces the status message, a text, for a status that isn't `OK`. */
  readonly message?: IResolver | undefined;
  /** Produces the response message, for `OK`. */
  readonly body?: IResolver | undefined;
  /** Produces the metadata to send, by name. */
  readonly metadata?: IResolver | undefined;
  /** Where it is written, which the reply it gives is at (`$source`). */
  readonly source?: SourceLocation | undefined;
};

/** What a responder gives, not yet checked against the method's response type. */
export type GrpcResponse = {
  readonly status: StatusName;
  readonly message?: string | undefined;
  readonly body?: unknown;
  readonly metadata?: unknown;
};

/**
 * Turns what an execution holds, such as the result of a workflow, into a
 * gRPC response (RSP-001): a status, with a message, or the response
 * message, and metadata. The script type `GrpcListener/Responder`.
 */
export class GrpcResponder {
  /** @throws Error if it gives a body with a status other than `OK`, or a status gRPC doesn't have. */
  constructor(private readonly options: GrpcResponderOptions = {}) {
    const { code, body } = options;
    const what = options.id === undefined ? 'A responder' : `The responder '${options.id}'`;
    if (code !== undefined && !isStatusName(code)) {
      throw new Error(`${what}: code must be one of ${STATUS_NAMES.join(', ')}`);
    }
    if (body !== undefined && code !== undefined && code !== 'OK') {
      throw new Error(`${what} gives a body with the code ${code}: gRPC sends a response message only with OK`);
    }
  }

  getId(): string | undefined {
    return this.options.id;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }

  /** The status it sets, if it sets one. */
  getCode(): StatusName | undefined {
    return this.options.code;
  }

  /**
   * Whether it has a condition, whose result its span gives as
   * `tessere.condition` (OBS-011). False for one without, which always answers.
   */
  hasCondition(): boolean {
    return this.options.condition !== undefined;
  }

  /**
   * Its condition, if it has one, whose reads its span captures under
   * `conditions` (OBS-014).
   */
  getCondition(): IResolver | undefined {
    return this.options.condition;
  }

  /** Whether it answers, with the execution's values. */
  async matches(context: ExpressionContext): Promise<boolean> {
    return this.options.condition === undefined ? true : Boolean(await this.options.condition.resolve(context));
  }

  /**
   * @param context The execution's values.
   * @param status The status to answer with when it sets none.
   * @throws Error if its message isn't a text, or one of its expressions fails.
   */
  async respond(context: ExpressionContext, status: StatusName = 'OK'): Promise<GrpcResponse> {
    const code = this.options.code ?? status;
    const message = await this.options.message?.resolve(context);
    if (message !== undefined && message !== null && typeof message !== 'string') {
      throw new Error(
        `The message of ${this.options.id === undefined ? 'a responder' : `the responder '${this.options.id}'`} must be a text`,
      );
    }
    return {
      status: code,
      ...(typeof message === 'string' ? { message } : {}),
      ...(code === 'OK' && this.options.body !== undefined ? { body: await this.options.body.resolve(context) } : {}),
      ...(this.options.metadata === undefined ? {} : { metadata: await this.options.metadata.resolve(context) }),
    };
  }
}
