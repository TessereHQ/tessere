import type { ExpressionContext } from '@tessere/core';

/** What an expression in a workflow step can read. */
export interface Context extends ExpressionContext {
  /** The computed values of the steps that have run so far, by step id. */
  state: unknown;
}
