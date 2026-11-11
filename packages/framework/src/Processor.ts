import type { ILogger, IListener, IProject, WorkflowResolver } from '@tessere/core';

/**
 * Runs a project (FW-005): starts its listeners, with a WorkflowResolver over
 * its workflows and its global config, and stops them again.
 */
export class Processor {
  private startedListeners: IListener[] = [];

  constructor(
    private readonly project: IProject,
    private readonly logger: ILogger,
  ) {}

  /**
   * Starts every listener. If one cannot start, the ones already started are
   * stopped again.
   *
   * @throws Error from the listener that could not start.
   */
  async start(): Promise<void> {
    const config = this.project.getConfig();
    const workflowResolver: WorkflowResolver = (workflowId, params) =>
      this.project.getWorkflow(workflowId).run(params, config);

    for (const listener of this.project.getListeners()) {
      try {
        await listener.start(workflowResolver, config);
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

  /** Stops the listeners, letting requests in flight finish (LSN-002). */
  async stop(): Promise<void> {
    const results = await Promise.allSettled(this.startedListeners.map((listener) => listener.stop()));
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        this.logger.error('A listener failed to stop', {
          listener: this.startedListeners[index]?.getId(),
          error: String(result.reason),
        });
      } else {
        this.startedListeners.splice(index, 1);
      }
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
  }
}
