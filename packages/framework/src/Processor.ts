import type {
  ILogger,
  IListener,
  IProject,
  WorkflowResolver,
} from '@tessere/core';

/** A signal that asks the process to stop. */
export type StopSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';

/**
 * Runs a project (FW-005): starts its listeners, with a WorkflowResolver over
 * its workflows and its global config, and stops them again.
 */
export class Processor {
  private started: IListener[] = [];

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
      this.started.push(listener);
    }
    this.logger.info('The service started', {
      project: this.project.getTitle(),
      listeners: this.started.map((listener) => listener.getId()),
    });
  }

  /** Stops the listeners, letting requests in flight finish (LSN-002). */
  async stop(): Promise<void> {
    const listeners = this.started;
    this.started = [];
    const results = await Promise.allSettled(
      listeners.map((listener) => listener.stop()),
    );
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        this.logger.error('A listener failed to stop', {
          listener: listeners[index]?.getId(),
          error: String(result.reason),
        });
      }
    });
    if (listeners.length > 0) {
      this.logger.info('The service stopped', {
        project: this.project.getTitle(),
      });
    }
  }

  /** Resolves with the first of the signals the process receives. */
  static waitForSignal(
    signals: readonly StopSignal[] = ['SIGINT', 'SIGTERM'],
  ): Promise<StopSignal> {
    return new Promise((resolve) => {
      const handler = (signal: StopSignal) => {
        for (const each of signals) process.off(each, handler);
        resolve(signal);
      };
      for (const signal of signals) process.on(signal, handler);
    });
  }
}
