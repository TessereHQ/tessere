import type { Config } from '.';
import type { WorkflowResolver } from './Workflow';

export interface IListener {
  getId(): string;
  getDescription(): string | undefined;
  getType(): string;
  getConfig(): Config;
  start(workflowResolver: WorkflowResolver): Promise<void>;
  stop(): Promise<void>;
}
