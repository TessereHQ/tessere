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

/**
 * A listener that can be given one event to handle, rather than receive it,
 * such as an event a test describes. It handles the event as it would one it
 * receives, in an execution of its own (LSN-007), without being started, and
 * gives back what it would have sent: for a protocol that answers, the reply,
 * and otherwise how the handling ended. Its type declares the shapes of both
 * in its manifest, as `inject` (CORE-016).
 */
export interface IInjectable {
  /**
   * Handles one event.
   *
   * @param context What the listener would be started with (LSN-001).
   * @param event An event of the shape its type declares as `inject.event`.
   * @returns A reply of the shape its type declares as `inject.reply`.
   * @throws Error if the event is not one the listener can handle, such as a
   *   time its schedule is not due at.
   */
  inject(context: ListenerContext, event: unknown): Promise<unknown>;
}

/** Whether a value, such as a listener, can be given an event to handle. */
export function isInjectable(value: unknown): value is IInjectable {
  return typeof value === 'object' && value !== null && typeof (value as Partial<IInjectable>).inject === 'function';
}
