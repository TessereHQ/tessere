import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';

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
  /**
   * The status the responder answers with. Undefined for one that sets none,
   * which answers with 200, or with the status of the response it replaces.
   */
  getStatusCode?(): number | undefined;
  /**
   * Whether the responder has a condition, whose result its span gives as
   * `tessere.condition` (OBS-011). False, or not implemented, for one
   * without, which always answers.
   */
  hasCondition?(): boolean;
  /**
   * Its condition, which `matches` evaluates with the execution's values,
   * so that its span can capture what it read (OBS-014). Undefined, or not
   * implemented, for one without, or one whose condition isn't an
   * expression the listener can show.
   */
  getCondition?(): IResolver | undefined;
  /** @param context The execution's values. */
  matches(context: ExpressionContext): Promise<boolean>;
  /**
   * @param context The execution's values.
   * @param statusCode The status to answer with when the responder sets none.
   *   Undefined for 200.
   */
  respond(context: ExpressionContext, statusCode?: number): Promise<HttpResponse>;
  /**
   * Where the responder is written, at which the reply it gives is a debug
   * point (DBG-011). Undefined, or not implemented, for one written in code.
   */
  getSource?(): SourceLocation | undefined;
}

// A route's check is how a listener built on the HTTP listener, such as the
// OpenAPI listener, checks what a route receives and sends, around its
// handlers. The HTTP listener's own scripts give routes none.

/** One problem of a value: what kind of problem it is, a sentence that doesn't show the value, and details. */
export type CheckProblem = Readonly<Record<string, unknown>> & {
  /** Such as `required`, `type` or `minimum`. */
  readonly code: string;
  readonly message: string;
};

/** A value of a request or a response that a route's check refuses, with every problem it has. */
export type CheckError = {
  /** Where the value is. `status` is the status of a response. */
  readonly in: 'path' | 'query' | 'header' | 'cookie' | 'body' | 'status';
  /** The parameter or the header. Undefined for the body and the status. */
  readonly name?: string;
  /** Where the value is inside the parameter or the body, as an expression reads it, such as `items[0].quantity`. Empty for the whole value. */
  readonly path: string;
  /** The same as a JSON Pointer, with the parameter's name first, such as `/items/0/quantity`. */
  readonly pointer: string;
  readonly problems: readonly CheckProblem[];
};

/** What a route's check says of a request. */
export type RequestCheckResult =
  /**
   * The request goes on to the handlers, and `request` is what the check
   * gives: the request it checked, or one made from it, such as with its
   * values converted.
   */
  | { readonly kind: 'accepted'; readonly request: Readonly<Record<string, unknown>> }
  /** The request is answered with the response the listener gives itself for the status, such as 400, with the errors. */
  | { readonly kind: 'rejected'; readonly statusCode: number; readonly errors: readonly CheckError[] }
  /** The route is known, but nothing implements it: the request is answered with 501. */
  | { readonly kind: 'unimplemented' };

/** What a route's check says of a response. */
export type ResponseCheckResult =
  | { readonly kind: 'accepted' }
  /** The response isn't sent: the request is answered with 500, as a fault of the script. */
  | { readonly kind: 'rejected'; readonly errors: readonly CheckError[] };

/**
 * Where a response comes from: a handler's responder, or a listener-level
 * responder that replaces a response the listener gives itself.
 */
export type ResponseOrigin = 'responder' | 'replacement';

/** Checks the requests of a route before its handlers, and the responses its responders give. */
export interface IRouteCheck {
  checkRequest(request: HttpRequest): Promise<RequestCheckResult>;
  /** Undefined for a check that doesn't check responses. */
  checkResponse?(response: HttpResponse, origin: ResponseOrigin): Promise<ResponseCheckResult>;
}
