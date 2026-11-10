import type { ExpressionContext, WorkflowRequest } from '@tessere/core';

/**
 * An incoming request, as expressions read it through `request` (LHTTP-004).
 * Header names are lower case.
 */
export type HttpRequest = {
  method: string;
  /** The path as requested, without the query string. */
  path: string;
  /** The values of the route's path parameters, by name. */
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
// for routes, handlers, validators or responders, because they do not apply to
// every listener, so other listeners declare their own.

/**
 * Maps a request to the parameters of a workflow (LSN-008). `Handler` from
 * `@tessere/project` implements it.
 */
export interface IHandler {
  getWorkflowId(): string;
  /** @param context `config` and `request`. */
  getParams(context: ExpressionContext): Promise<WorkflowRequest>;
}

/** Checks a request before its workflow starts (LHTTP-007). */
export interface IValidator {
  /** @param body The request's parsed body. */
  validate(body: unknown): Promise<boolean>;
}

/** Turns a workflow result into a response (RSP-001). */
export interface IHttpResponder {
  getId(): string;
  /** @param context `config`, `request` and `result`. */
  matches(context: ExpressionContext): Promise<boolean>;
  /** @param context `config`, `request` and `result`. */
  respond(context: ExpressionContext): Promise<HttpResponse>;
}
