import { ScopeKey } from '@tessere/core';
import type { ModelUsage } from './Model';

/**
 * The tokens an agent's run may still spend, shared with the code it runs,
 * such as the agents it calls and the prompt steps of its tools' workflows
 * (AGT-012). A nested budget draws on the one around it too.
 */
export class TokenBudget {
  private left: number;

  /** @param limit The tokens this run may spend. Undefined for no limit of its own. */
  constructor(
    limit: number | undefined,
    private readonly outer: TokenBudget | undefined,
  ) {
    this.left = limit ?? Number.POSITIVE_INFINITY;
  }

  /** The tokens left: this budget's, or the one around it, whichever is less. */
  remaining(): number {
    return Math.min(this.left, this.outer?.remaining() ?? Number.POSITIVE_INFINITY);
  }

  spend(tokens: number): void {
    this.left -= tokens;
    this.outer?.spend(tokens);
  }
}

/**
 * The tokens one call to a model spends from a budget (AGT-012): those it
 * read, from the provider's cache or not, and those it wrote.
 */
export function tokensOf(usage: ModelUsage): number {
  return usage.input + usage.output;
}

/** The key under which an agent keeps its budget for the code it runs (EXC-006). */
export const TOKEN_BUDGET = new ScopeKey<TokenBudget>('agentTokenBudget');

/**
 * The key under which an agent keeps the signal of its run for the code it
 * runs (EXC-006). It is aborted when the run is out of time or cancelled, so
 * that the agents it called, and the prompt steps of its tools' workflows,
 * stop calling their models too (AGT-006).
 */
export const RUN_SIGNAL = new ScopeKey<AbortSignal>('agentRunSignal');
