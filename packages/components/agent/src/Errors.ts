import { DomainError } from '@tessere/core';

/** Why an agent's run, or a model's call, could not finish. */
export type AgentErrorCode =
  | 'AGENT_TURN_LIMIT'
  | 'AGENT_TIMEOUT'
  | 'AGENT_BUDGET'
  | 'AGENT_CANCELLED'
  | 'AGENT_TOOLS_UNAVAILABLE'
  | 'AGENT_TOOL_CONFLICT'
  | 'MODEL_REFUSED'
  | 'MODEL_TRUNCATED'
  | 'MODEL_CALL_FAILED';

/** An agent's run, or a model's call, could not finish (CORE-004). */
export class AgentError extends DomainError {
  constructor(
    readonly code: AgentErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AgentError';
  }
}
