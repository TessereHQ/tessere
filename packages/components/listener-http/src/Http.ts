import type { ExpressionContext } from '@tessere/core';

/**
 * An incoming request, as expressions read it through `request` (LHTTP-004).
 * Header names are lower case.
 */
export type HttpRequest = {
  method: string;
  /** The path as requested, without the query string. */
  path: string;
  /** The values of the route's path parameters, by name. Empty without a route. */
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Record<string, string | string[]>;
  /** The parsed body: an object or list for JSON, a string for text. */
  body: unknown;
};

export type HttpResponse = {
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
};

// The contracts below are the HTTP listener's own. Core defines no interfaces
// for routes, handlers or responders, because they do not apply to every
// listener (CORE-019), so other listeners declare their own.

/** Turns what the execution holds into a response (RSP-001). */
export interface IHttpResponder {
  /** Undefined for a responder without an id. */
  getId(): string | undefined;
  /** @param context The execution's values. */
  matches(context: ExpressionContext): Promise<boolean>;
  /**
   * @param context The execution's values.
   * @param statusCode The status to answer with when the responder sets none.
   *   Undefined for 200.
   */
  respond(context: ExpressionContext, statusCode?: number): Promise<HttpResponse>;
}
