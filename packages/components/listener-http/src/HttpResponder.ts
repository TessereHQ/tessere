import type { ExpressionContext, IResolver } from '@tessere/core';
import type { HttpResponse, IHttpResponder } from './Http';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function headerValue(name: string, value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  throw new Error(`The header '${name}' must be a string`);
}

/**
 * Turns a workflow result into an HTTP response (RSP-001). The script type
 * `HttpResponder`, top-level so that other HTTP-based listeners can use it.
 */
export class HttpResponder implements IHttpResponder {
  private readonly statusCode: number;

  /**
   * Each resolver is evaluated for each request, with `config`, `request` and
   * `result` in its context.
   *
   * @param condition Undefined to always match.
   * @param statusCode Undefined for 200.
   * @param headers Produces an object of header names and values.
   * @param body Produces the body: an object or list is sent as JSON, a string
   *   as text.
   */
  constructor(
    private readonly id: string,
    private readonly condition: IResolver | undefined,
    statusCode: number | undefined,
    private readonly headers: IResolver | undefined,
    private readonly body: IResolver | undefined,
  ) {
    this.statusCode = statusCode ?? 200;
  }

  getId(): string {
    return this.id;
  }

  async matches(context: ExpressionContext): Promise<boolean> {
    return this.condition === undefined
      ? true
      : Boolean(await this.condition.resolve(context));
  }

  async respond(context: ExpressionContext): Promise<HttpResponse> {
    return {
      statusCode: this.statusCode,
      headers: await this.resolveHeaders(context),
      body: await this.body?.resolve(context),
    };
  }

  private async resolveHeaders(
    context: ExpressionContext,
  ): Promise<Record<string, string>> {
    if (this.headers === undefined) return {};
    const headers = await this.headers.resolve(context);
    if (!isRecord(headers)) {
      throw new Error(
        `The headers of responder '${this.id}' must be an object`,
      );
    }
    return Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name,
        headerValue(name, value),
      ]),
    );
  }
}
