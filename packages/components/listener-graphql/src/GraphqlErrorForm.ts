import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';

/**
 * The ids by which an error of the listener replaces one it gives a field
 * itself, with the message and code of each, which name only what went
 * wrong, so that they reveal nothing of the service (RSP-002).
 */
export const BUILT_IN_ERRORS: Readonly<Record<string, { readonly message: string; readonly code: string }>> = {
  internal: { message: 'Internal error', code: 'INTERNAL_SERVER_ERROR' },
  'not-implemented': { message: 'Not implemented', code: 'NOT_IMPLEMENTED' },
};

/**
 * What an error may take (RSP-001). Each resolver is evaluated for each
 * field it answers, with the field's values in its context, such as `args`
 * and `workflow`.
 */
export type GraphqlErrorFormOptions = {
  /** Undefined for an error that nothing refers to. */
  readonly id?: string | undefined;
  /** Undefined to always answer. */
  readonly condition?: IResolver | undefined;
  /** Produces the error's message, a text. Undefined only for one that replaces an error of the listener's. */
  readonly message?: IResolver | undefined;
  /** The error's code, in its `extensions`, such as `FORBIDDEN`. */
  readonly code?: string | undefined;
  /** Produces more of the error's `extensions`, an object. */
  readonly extensions?: IResolver | undefined;
  /** Where it is written, which the reply it gives is at (`$source`). */
  readonly source?: SourceLocation | undefined;
};

/** The error a field is answered with: its message, and its `extensions`. */
export type GraphqlFieldAnswer = {
  readonly message: string;
  readonly extensions: Readonly<Record<string, unknown>>;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One of GraphQL's errors, as the script gives it, which answers a field
 * when its condition holds: the script type `GraphqlListener/Error`. A
 * resolver tries its errors after its call, and a handler its own, before
 * the resolver's call.
 */
export class GraphqlErrorForm {
  /**
   * @throws Error if it has no message, unless it replaces an error of the
   *   listener's, or a code that is no text.
   */
  constructor(private readonly options: GraphqlErrorFormOptions = {}) {
    const { id, message, code } = options;
    if (code !== undefined && (typeof code !== 'string' || code === '')) {
      throw new Error(`${this.what()}: code must be a text, such as FORBIDDEN`);
    }
    if (message === undefined && (id === undefined || !Object.hasOwn(BUILT_IN_ERRORS, id))) {
      throw new Error(
        `${this.what()} has no message: only the errors that replace the listener's own, internal and not-implemented, may leave it out`,
      );
    }
  }

  getId(): string | undefined {
    return this.options.id;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }

  /**
   * Its condition, whose reads its span captures under `conditions`
   * (OBS-014). Undefined for one without, which always answers.
   */
  getCondition(): IResolver | undefined {
    return this.options.condition;
  }

  /** Whether it answers whatever the field's values: it has no condition. */
  isUnconditional(): boolean {
    return this.options.condition === undefined;
  }

  /** Whether it answers, with the field's values. */
  async matches(context: ExpressionContext): Promise<boolean> {
    return this.options.condition === undefined ? true : Boolean(await this.options.condition.resolve(context));
  }

  /**
   * @param context The field's values.
   * @param replaced The error the listener gives itself that it replaces,
   *   whose message and code it gives unless it gives its own. Undefined for
   *   an error of a resolver or a handler.
   * @throws Error if its message isn't a text, its extensions aren't an
   *   object, or one of its expressions fails.
   */
  async answer(
    context: ExpressionContext,
    replaced?: { readonly message: string; readonly code: string },
  ): Promise<GraphqlFieldAnswer> {
    const { id, message, code, extensions } = this.options;
    // Undefined only for an error that replaces one of the listener's.
    const fallback = replaced ?? (id === undefined ? undefined : BUILT_IN_ERRORS[id]);
    const text = message === undefined ? fallback?.message : await message.resolve(context);
    if (typeof text !== 'string') {
      throw new Error(`The message of ${this.what(false)} must be a text`);
    }
    const more = await extensions?.resolve(context);
    if (more !== undefined && more !== null && !isRecord(more)) {
      throw new Error(`The extensions of ${this.what(false)} must be an object`);
    }
    const given = code ?? fallback?.code;
    return { message: text, extensions: { ...more, ...(given === undefined ? {} : { code: given }) } };
  }

  // Names the error in an error, at the start of a sentence or within one.
  private what(start = true): string {
    if (this.options.id === undefined) {
      return start ? 'An error' : 'an error';
    }
    return `${start ? 'The' : 'the'} error '${this.options.id}'`;
  }
}
