import type {
  Config,
  ExpressionContext,
  IConnector,
  IListener,
  IService,
  IResolver,
  IWorkflow,
  WorkflowRequest,
} from '@tessere/core';

/** The service's `Config`, as `@tessere/config` provides it. */
export interface IServiceConfig {
  getValues(): Config;
}

export type ServiceAuthor = {
  name: string;
  email?: string;
};

/** What a script's `Service` block says of the service, besides its child blocks. */
export type ServiceAttributes = {
  name: string;
  description?: string | undefined;
  version?: string | undefined;
  authors?: readonly ServiceAuthor[] | undefined;
  license?: string | undefined;
};

/**
 * The root of a script (CORE-038): the components it configures, and its
 * global config. The runtime starts and stops them.
 */
export class Service implements IService {
  private readonly name: string;
  private readonly description: string | undefined;
  private readonly version: string | undefined;
  private readonly authors: readonly ServiceAuthor[] | undefined;
  private readonly license: string | undefined;
  private logger: unknown;
  private models: readonly unknown[] = [];
  private connectors: readonly IConnector[] = [];
  private workflows: readonly IWorkflow[] = [];
  private agents: readonly IWorkflow[] = [];
  private listeners: readonly IListener[] = [];

  /**
   * @param config Undefined for a service without a `Config`, whose config
   *   is empty.
   */
  constructor(
    attributes: ServiceAttributes,
    private readonly config?: IServiceConfig,
  ) {
    this.name = attributes.name;
    this.description = attributes.description;
    this.version = attributes.version;
    this.authors = attributes.authors;
    this.license = attributes.license;
  }

  getName(): string {
    return this.name;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getVersion(): string | undefined {
    return this.version;
  }

  getAuthors(): readonly ServiceAuthor[] {
    return this.authors ?? [];
  }

  getLicense(): string | undefined {
    return this.license;
  }

  getConfig(): Config {
    return this.config?.getValues() ?? {};
  }

  /**
   * The script's `Logger` block, a component of kind `logger` (LOG-028). It
   * configures the app log itself when it is built, so the service only holds
   * it.
   */
  setLogger(logger: unknown): void {
    this.logger = logger;
  }

  getLogger(): unknown {
    return this.logger;
  }

  /**
   * The script's models, of kind `model`, such as `AnthropicModel`. Agents and
   * prompt steps refer to them, so the service only holds them.
   */
  setModels(models: readonly unknown[] | undefined): void {
    this.models = models ?? [];
  }

  getModels(): readonly unknown[] {
    return this.models;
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

  /**
   * The script's agents, of kind `agent`. Each is a workflow to the
   * runtime, so `getWorkflow` finds them too.
   */
  setAgents(agents: readonly IWorkflow[] | undefined): void {
    this.agents = agents ?? [];
  }

  getAgents(): readonly IWorkflow[] {
    return this.agents;
  }

  getWorkflow(id: string): IWorkflow {
    const workflow = [...this.workflows, ...this.agents].find((each) => each.getId() === id);
    if (workflow === undefined) {
      throw new Error(`The service has no workflow or agent '${id}'`);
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
 * Starts a workflow, or an agent, with parameters mapped from an event
 * (LSN-008). Core defines no handler interface (CORE-019); this class meets
 * the one each listener declares.
 */
export class Handler {
  /** Whether the handler calls a workflow or an agent. */
  readonly kind: 'workflow' | 'agent';
  private readonly target: IWorkflow;

  /**
   * @param workflow The workflow `workflow = @id` refers to, if the handler
   *   calls a workflow.
   * @param agent The agent `agent = @id` refers to, if it calls an agent.
   * @param params Produces the parameters from the context the listener gives,
   *   such as `config` and `request`. Undefined for no parameters.
   * @throws Error unless exactly one of `workflow` and `agent` is given.
   */
  constructor(
    workflow: IWorkflow | undefined,
    agent: IWorkflow | undefined,
    private readonly params: IResolver | undefined,
  ) {
    const target = workflow ?? agent;
    if (target === undefined || (workflow !== undefined && agent !== undefined)) {
      throw new Error('A handler calls exactly one workflow or agent');
    }
    this.target = target;
    this.kind = workflow === undefined ? 'agent' : 'workflow';
  }

  getWorkflowId(): string {
    return this.target.getId();
  }

  async getParams(context: ExpressionContext): Promise<WorkflowRequest> {
    if (this.params === undefined) {
      return {};
    }
    return (await this.params.resolve(context)) as WorkflowRequest;
  }
}
