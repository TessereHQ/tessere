import type { Config } from '.';
import type { IConnector } from './Connector';
import type { IListener } from './Listener';
import type { IWorkflow } from './Workflow';

/**
 * The root of a script: the instance the framework runs (CORE-038). It holds
 * the components the script configures; the framework starts and stops them
 * (FW-005).
 */
export interface IProject {
  getTitle(): string;
  /** The global config, which every expression reads as `config` (DSL-092). */
  getConfig(): Config;
  getListeners(): readonly IListener[];
  getConnectors(): readonly IConnector[];
  getWorkflows(): readonly IWorkflow[];
  /**
   * A workflow, or an agent, which is a workflow to the framework, by its id.
   *
   * @throws Error if the project has neither with that id.
   */
  getWorkflow(id: string): IWorkflow;
}
