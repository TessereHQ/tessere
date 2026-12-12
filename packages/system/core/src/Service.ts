import type { Config } from '.';
import type { IConnector } from './Connector';
import type { IListener } from './Listener';
import type { IWorkflow } from './Workflow';

/**
 * What every root of a script gives the runtime, whatever runs it (CORE-038):
 * its name, its global config, its connectors and its workflows. `IService`,
 * which runs until it is stopped, and `IApp`, which runs once for each command
 * line, extend it.
 */
export interface IRoot {
  getName(): string;
  /** The global config, which every expression reads as `config` (DSL-092). */
  getConfig(): Config;
  getConnectors(): readonly IConnector[];
  getWorkflows(): readonly IWorkflow[];
  /**
   * A workflow, or an agent, which is a workflow to the runtime, by its id.
   *
   * @throws Error if the root has neither with that id.
   */
  getWorkflow(id: string): IWorkflow;
}

/**
 * The root of a script that describes a service: the instance the runtime
 * starts, and runs until it is stopped (CORE-038). It holds the components
 * the script configures; the runtime starts and stops its listeners (FW-005).
 */
export interface IService extends IRoot {
  getListeners(): readonly IListener[];
}

/** Whether a value, such as the root of a script, is a service. */
export function isService(value: unknown): value is IService {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const service = value as Partial<IService>;
  return (
    typeof service.getListeners === 'function' &&
    typeof service.getWorkflow === 'function' &&
    typeof service.getConfig === 'function'
  );
}
