import type { Config } from '.';
import type { WorkflowResolver } from './Workflow';

export interface IListener {
  getId(): string;
  getDescription(): string | undefined;
  getType(): string;
  getConfig(): Config;
  /**
   * Starts receiving events (LSN-001). Resolves once the listener is ready to
   * receive them, and rejects if it cannot start.
   *
   * @param workflowResolver Starts a workflow and returns its result.
   * @param config The project's global config, which every expression the
   *   listener evaluates can read as `config` (DSL-103).
   */
  start(workflowResolver: WorkflowResolver, config: Config): Promise<void>;
  /** Stops accepting events and lets in-flight executions finish (LSN-002). */
  stop(): Promise<void>;
}
