import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import type { HttpResponse, IHttpResponder } from './Http';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function headerValue(name: string, value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  throw new Error(`The header '${name}' must be a string`);
}

/**
 * What a responder may take (RSP-001). Each resolver is evaluated for each
 * request, with the execution's values in its context, such as `request` and
 * `workflow`.
 */
export type HttpResponderOptions = {
  /** Undefined for a responder that nothing refers to. */
  id?: string | undefined;
  /** Undefined to always match. */
  condition?: IResolver | undefined;
  /**
   * Undefined for the status the listener answers with: 200, or that of the
   * built-in response the responder replaces.
   */
  statusCode?: number | undefined;
  /** Produces an object of header names and values. */
  headers?: IResolver | undefined;
  /** Produces the body: an object or list is sent as JSON, a string as text. */
  body?: IResolver | undefined;
  /**
   * Where the responder is written, `$source`, at which the reply it gives is
   * a debug point (DBG-011). Undefined for one written in code.
   */
  source?: SourceLocation | undefined;
};

/**
 * Turns what an execution holds, such as the result of a workflow, into an
 * HTTP response (RSP-001). The script types `HttpListener/Responder`, and
 * `HttpResponder`, top-level so that other HTTP-based listeners can use it.
 */
export class HttpResponder implements IHttpResponder {
  private readonly id: string | undefined;
  private readonly condition: IResolver | undefined;
  private readonly statusCode: number | undefined;
  private readonly headers: IResolver | undefined;
  private readonly body: IResolver | undefined;
  private readonly source: SourceLocation | undefined;

  constructor(options: HttpResponderOptions = {}) {
    this.id = options.id;
    this.condition = options.condition;
    this.statusCode = options.statusCode;
    this.headers = options.headers;
    this.body = options.body;
    this.source = options.source;
  }

  getId(): string | undefined {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  getStatusCode(): number | undefined {
    return this.statusCode;
  }

  hasCondition(): boolean {
    return this.condition !== undefined;
  }

  getCondition(): IResolver | undefined {
    return this.condition;
  }

  async matches(context: ExpressionContext): Promise<boolean> {
    return this.condition === undefined ? true : Boolean(await this.condition.resolve(context));
  }

  async respond(context: ExpressionContext, statusCode = 200): Promise<HttpResponse> {
    return {
      statusCode: this.statusCode ?? statusCode,
      headers: await this.resolveHeaders(context),
      body: await this.body?.resolve(context),
    };
  }

  private async resolveHeaders(context: ExpressionContext): Promise<Record<string, string>> {
    if (this.headers === undefined) {
      return {};
    }
    const headers = await this.headers.resolve(context);
    if (!isRecord(headers)) {
      throw new Error(
        `The headers of ${this.id === undefined ? 'a responder' : `responder '${this.id}'`} must be an object`,
      );
    }
    return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, headerValue(name, value)]));
  }
}
