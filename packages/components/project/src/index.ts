import type {
  Config,
  ExpressionContext,
  IConnector,
  IListener,
  IProject,
  IResolver,
  IWorkflow,
  WorkflowRequest,
} from '@tessere/core';

/** The project's `Config`, as `@tessere/config` provides it. */
export interface IProjectConfig {
  getValues(): Config;
}

export type ProjectAuthor = {
  name: string;
  email?: string;
};

/**
 * The root of a script (CORE-038): the components it configures, and its
 * global config. The framework starts and stops them.
 */
export class Project implements IProject {
  private sinks: readonly unknown[] = [];
  private logger: Record<string, unknown> | undefined;
  private connectors: readonly IConnector[] = [];
  private workflows: readonly IWorkflow[] = [];
  private listeners: readonly IListener[] = [];

  constructor(
    private readonly title: string,
    private readonly description: string | undefined,
    private readonly version: string | undefined,
    private readonly authors: readonly ProjectAuthor[] | undefined,
    private readonly license: string | undefined,
    private readonly config: IProjectConfig | undefined,
  ) {}

  getTitle(): string {
    return this.title;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getVersion(): string | undefined {
    return this.version;
  }

  getAuthors(): readonly ProjectAuthor[] {
    return this.authors ?? [];
  }

  getLicense(): string | undefined {
    return this.license;
  }

  getConfig(): Config {
    return this.config?.getValues() ?? {};
  }

  /** The sinks the app log can be delivered to. Not used yet. */
  setSinks(sinks: readonly unknown[] | undefined): void {
    this.sinks = sinks ?? [];
  }

  getSinks(): readonly unknown[] {
    return this.sinks;
  }

  /** The app log's settings. Not used yet. */
  setLogger(logger: Record<string, unknown> | undefined): void {
    this.logger = logger;
  }

  getLogger(): Record<string, unknown> | undefined {
    return this.logger;
  }

  setConnectors(connectors: readonly IConnector[] | undefined): void {
    this.connectors = connectors ?? [];
  }

  getConnectors(): readonly IConnector[] {
    return this.connectors;
  }

  setWorkflows(workflows: readonly IWorkflow[] | undefined): void {
    this.workflows = workflows ?? [];
  }

  getWorkflows(): readonly IWorkflow[] {
    return this.workflows;
  }

  getWorkflow(id: string): IWorkflow {
    const workflow = this.workflows.find((each) => each.getId() === id);
    if (workflow === undefined) {
      throw new Error(`The project has no workflow '${id}'`);
    }
    return workflow;
  }

  setListeners(listeners: readonly IListener[] | undefined): void {
    this.listeners = listeners ?? [];
  }

  getListeners(): readonly IListener[] {
    return this.listeners;
  }
}

/**
 * Starts a workflow with parameters mapped from an event (LSN-008). Core
 * defines no handler interface (CORE-019); this class meets the one each
 * listener declares, such as `IHandler` in `@tessere/listener-http`.
 */
export class Handler {
  /**
   * @param workflow The workflow `workflow = @id` refers to.
   * @param params Produces the parameters from the context the listener gives,
   *   such as `config` and `request`. Undefined for no parameters.
   */
  constructor(
    private readonly workflow: IWorkflow,
    private readonly params: IResolver | undefined,
  ) {}

  getWorkflowId(): string {
    return this.workflow.getId();
  }

  async getParams(context: ExpressionContext): Promise<WorkflowRequest> {
    if (this.params === undefined) return {};
    return (await this.params.resolve(context)) as WorkflowRequest;
  }
}
