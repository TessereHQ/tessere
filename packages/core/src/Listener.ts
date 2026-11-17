import type { Config } from '.';
import type { ExecutionStarter } from './ExecutionContext';
import type { WorkflowResolver } from './Workflow';

/** What the framework starts a listener with (LSN-001). */
export type ListenerContext = {
  /**
   * Runs a workflow of the project, by its id, and returns its result. The
   * listener decides when, and what to do with the result.
   */
  readonly workflowResolver: WorkflowResolver;
  /**
   * The project's global config, which every expression the listener
   * evaluates can read as `config` (DSL-103).
   */
  readonly config: Config;
  /**
   * Starts the execution of an event the listener receives, and runs the
   * event's handling in it (EXC-003, LSN-007).
   */
  readonly execute: ExecutionStarter;
};

export interface IListener {
  getId(): string;
  getDescription(): string | undefined;
  getType(): string;
  getConfig(): Config;
  /**
   * Starts receiving events (LSN-001). Resolves once the listener is ready to
   * receive them, and rejects if it cannot start.
   */
  start(context: ListenerContext): Promise<void>;
  /** Stops accepting events and lets in-flight executions finish (LSN-002). */
  stop(): Promise<void>;
}
