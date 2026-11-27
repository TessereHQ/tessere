/** One problem of a value: what kind of problem it is, a sentence that doesn't show the value, and details. */
export type CheckProblem = Readonly<Record<string, unknown>> & {
  /** Such as `required`, `type` or `minimum`. */
  readonly code: string;
  readonly message: string;
};

/**
 * A value of a request or a response that doesn't match the document, with
 * every problem it has. It has the form of the errors a route's check of
 * `@tessere/listener-http` gives, so that those of a request received and of
 * a request sent read alike.
 */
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
