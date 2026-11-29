import type {
  Config,
  ExecutionStarter,
  ILogger,
  IListener,
  IProject,
  IWorkflow,
  ListenerContext,
  WorkflowResolver,
} from '@tessere/core';
import type { ExecutionContextStore } from './ExecutionContextStore';

/**
 * Where a listener context finds the project's config and its workflows and
 * agents: the project itself, or what builds them on demand, as for a test.
 */
export interface IWorkflowSource {
  getConfig(): Config;
  /** @throws Error if it has no workflow or agent with the id. */
  getWorkflow(id: string): IWorkflow | Promise<IWorkflow>;
}

/**
 * What a project's listeners are started with (LSN-001): the project's
 * global config, a starter for the executions of the events they receive
 * (EXC-003), and a resolver that runs the project's workflows by id. It also
 * makes the config what code outside an execution reads (EXC-002), so that
 * one given to a listener that is not started, such as a test's, behaves as
 * the `Processor`'s.
 *
 * @param context The store the project's components were given as
 *   `$context`.
 */
export function listenerContext(project: IWorkflowSource, context: ExecutionContextStore): ListenerContext {
  const config = project.getConfig();
  context.configure(config);
  const execute: ExecutionStarter = (input, fn) => context.execute(input, fn);

  // A workflow always runs in an execution. One that a listener runs
  // outside an execution gets one of its own, so that its records name a
  // session too (OBS-002).
  const workflowResolver: WorkflowResolver = (workflowId, params) => {
    const run = async () => (await project.getWorkflow(workflowId)).run(params, config);
    return context.session() === undefined ? context.execute({}, run) : run();
  };
  return { workflowResolver, config, execute };
}

/**
 * Runs a project (FW-005): starts its listeners, and stops them again, then
 * closes its connectors. Each listener gets the project's global config, a
 * starter for the executions of the events it receives (EXC-003), and a
 * resolver that runs the project's workflows by id. What a listener does with an event is its own: the
 * `Processor` knows nothing of routes, handlers or responders.
 */
export class Processor {
  private startedListeners: IListener[] = [];

  /**
   * @param context The store the project's components were given as
   *   `$context`, so that they read the executions the listeners start.
   */
  constructor(
    private readonly project: IProject,
    private readonly logger: ILogger,
    private readonly context: ExecutionContextStore,
  ) {}

  /**
   * Starts every listener, or those `starts` accepts, such as those that run
   * in every worker of a service that runs on several. If one cannot start,
   * the ones already started are stopped again.
   *
   * @throws Error from the listener that could not start.
   */
  async start(starts: (listener: IListener) => boolean = () => true): Promise<void> {
    const started = listenerContext(this.project, this.context);
    for (const listener of this.project.getListeners().filter(starts)) {
      try {
        await listener.start(started);
      } catch (error) {
        await this.stop();
        throw error;
      }
      this.startedListeners.push(listener);
    }

    this.logger.info('The service started', {
      project: this.project.getTitle(),
      listeners: this.startedListeners.map((listener) => listener.getId()),
    });
  }

  /**
   * Stops the listeners, letting requests in flight finish (LSN-002), then
   * closes the connectors (CONN-005).
   */
  async stop(): Promise<void> {
    // Stop them all at once, and keep the ones that failed to stop.
    const listeners = this.startedListeners;
    const results = await Promise.allSettled(listeners.map((listener) => listener.stop()));
    this.startedListeners = listeners.filter((listener, index) => {
      const result = results[index];
      if (result?.status !== 'rejected') {
        return false;
      }
      this.logger.error('A listener failed to stop', {
        listener: listener.getId(),
        error: String(result.reason),
      });
      return true;
    });

    if (this.startedListeners.length === 0) {
      this.logger.info('The service stopped all listeners', {
        project: this.project.getTitle(),
      });
    } else {
      this.logger.warn('The service could not stop all listeners', {
        project: this.project.getTitle(),
        listeners: this.startedListeners.map((listener) => listener.getId()),
      });
    }

    await this.closeConnectors();
  }

  // Releases what the connectors hold (CONN-005), once nothing runs that
  // could use them, all at once. A connector that fails to close is named,
  // and the others are closed all the same.
  private async closeConnectors(): Promise<void> {
    const closing = this.project
      .getConnectors()
      .flatMap((connector) => (connector.close === undefined ? [] : [{ connector, closed: connector.close() }]));
    const results = await Promise.allSettled(closing.map(({ closed }) => closed));
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        this.logger.error('A connector failed to close', {
          connector: closing[index]?.connector.getId(),
          error: String(result.reason),
        });
      }
    });
  }
}
