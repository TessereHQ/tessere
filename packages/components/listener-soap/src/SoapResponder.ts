import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import type { FaultReply, SoapReply } from '@tessere/soap';

/**
 * What a responder may take (RSP-001). Each resolver is evaluated for each
 * call, with the execution's values in its context, such as `request` and
 * `workflow`.
 */
export type SoapResponderOptions = {
  /** Undefined for a responder that nothing refers to. */
  readonly id?: string | undefined;
  /** Undefined to always answer. */
  readonly condition?: IResolver | undefined;
  /** Produces the response message. Undefined for the empty message. */
  readonly body?: IResolver | undefined;
  /** Produces the SOAP header blocks to send, by local name. */
  readonly headers?: IResolver | undefined;
  /** Produces the HTTP headers to send, by name. */
  readonly httpHeaders?: IResolver | undefined;
  /**
   * Produces the fault to answer with, in place of a response message:
   * `name`, `code`, `subcodes`, `reason`, `lang`, `role`, `node` and `detail`.
   */
  readonly fault?: IResolver | undefined;
  /** Where it is written, which the reply it gives is at (`$source`). */
  readonly source?: SourceLocation | undefined;
};

/** What of a responder's answer can't be given, each problem with its path. */
export class ReplyError extends Error {
  constructor(
    message: string,
    readonly problems: readonly string[],
  ) {
    super(message);
    this.name = 'ReplyError';
  }
}

const TEXT_FIELDS = ['name', 'code', 'reason', 'lang', 'role', 'node'] as const;
const FAULT_FIELDS: readonly string[] = [...TEXT_FIELDS, 'subcodes', 'detail'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Turns what an execution holds, such as the result of a workflow, into a
 * SOAP answer (RSP-001): the response message, or a fault, with header
 * blocks and HTTP headers. The script type `SoapListener/Responder`. The
 * listener checks the answer against the operation before it sends it.
 */
export class SoapResponder {
  /** @throws Error if it gives both a body and a fault. */
  constructor(private readonly options: SoapResponderOptions = {}) {
    if (options.body !== undefined && options.fault !== undefined) {
      throw new Error(`${this.what()} gives a body and a fault: a SOAP answer has one or the other`);
    }
  }

  getId(): string | undefined {
    return this.options.id;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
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
   * @param replaces The fault of the listener's own that it answers in place
   *   of, whose fields its fault's take the place of: without a body, it
   *   answers with a fault, if only that one.
   * @throws ReplyError if its fault, headers or HTTP headers aren't of the
   *   kinds they must be; Error if one of its expressions fails.
   */
  async respond(context: ExpressionContext, replaces?: FaultReply): Promise<SoapReply> {
    const problems: string[] = [];
    const fault = this.options.fault === undefined ? undefined : await this.options.fault.resolve(context);
    const given = faultOf(fault, problems);
    const headers = this.options.headers === undefined ? undefined : await this.options.headers.resolve(context);
    if (headers !== undefined && headers !== null && !isRecord(headers)) {
      problems.push('headers: must be an object, of header blocks by local name');
    }
    const httpHeaders = httpHeadersOf(
      this.options.httpHeaders === undefined ? undefined : await this.options.httpHeaders.resolve(context),
      problems,
    );
    const body = this.options.body === undefined ? undefined : await this.options.body.resolve(context);
    if (problems.length > 0) {
      throw new ReplyError(`The answer of ${this.what(false)} can't be given: ${problems.join('; ')}`, problems);
    }
    const answered = given ?? (replaces !== undefined && this.options.body === undefined ? {} : undefined);
    return {
      ...(body === undefined ? {} : { body }),
      ...(isRecord(headers) ? { headers } : {}),
      ...(httpHeaders === undefined ? {} : { httpHeaders }),
      ...(answered === undefined ? {} : { fault: { ...replaces, ...answered } }),
    };
  }

  // Names the responder in an error, at the start of a sentence or within one.
  private what(start = true): string {
    if (this.options.id === undefined) {
      return start ? 'A responder' : 'a responder';
    }
    return `${start ? 'The' : 'the'} responder '${this.options.id}'`;
  }
}

// A responder's fault, its fields checked to be of their kinds, with those
// that are null or undefined left out; undefined for none.
function faultOf(value: unknown, problems: string[]): FaultReply | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    problems.push('fault: must be an object');
    return undefined;
  }
  const fault: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (field === undefined || field === null) {
      continue;
    }
    if (!FAULT_FIELDS.includes(key)) {
      problems.push(`fault.${key}: isn't a field of a fault`);
    } else if ((TEXT_FIELDS as readonly string[]).includes(key) && typeof field !== 'string') {
      problems.push(`fault.${key}: must be a text`);
    } else if (key === 'subcodes' && (!Array.isArray(field) || !field.every((code) => typeof code === 'string'))) {
      problems.push('fault.subcodes: must be a list of texts');
    } else {
      fault[key] = field;
    }
  }
  return fault;
}

// A responder's HTTP headers as texts, from texts, numbers and booleans, with
// those that are null or undefined left out; undefined for none.
function httpHeadersOf(value: unknown, problems: string[]): Record<string, string> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    problems.push('httpHeaders: must be an object, of texts by name');
    return undefined;
  }
  const headers: Record<string, string> = {};
  for (const [name, field] of Object.entries(value)) {
    if (field === undefined || field === null) {
      continue;
    }
    if (typeof field === 'string' || typeof field === 'number' || typeof field === 'boolean') {
      headers[name] = String(field);
    } else {
      problems.push(`httpHeaders.${name}: must be a text`);
    }
  }
  return headers;
}
