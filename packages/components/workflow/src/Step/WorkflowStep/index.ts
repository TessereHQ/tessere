import type {
  IEventDispatcher,
  IWorkflowStep,
  IWorkflowState,
  IWorkflow,
  RootStateResolver,
} from '@tessere/core';
import { State } from '../../State';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'WORKFLOW';

export class WorkflowStep extends AbstractStep implements IWorkflowStep {
  // protected workflowId: string;
  protected request: unknown;
  protected workflow: IWorkflow | undefined;

  constructor(
    eventDispatcher: IEventDispatcher,
    id: string,
    description: string,
  ) {
    super(eventDispatcher, id, TYPE, description);
  }

  // public setWorkflowId(workflowId: string): void {
  //   this.workflowId = workflowId;
  // }

  // public getWorkflowId(): string {
  //   return this.workflowId;
  // }

  public setRequest(request: unknown): void {
    this.request = request;
  }

  public getRequest(): unknown {
    // This request is the workflow request definition.
    return this.request;
  }

  public setWorkflow(workflow: IWorkflow): void {
    this.workflow = workflow;
  }

  public getWorkflow(): IWorkflow | undefined {
    return this.workflow;
  }

  async getState(
    _rootStateResolver: RootStateResolver,
  ): Promise<IWorkflowState> {
    if (!this.workflow) {
      throw new Error(`Workflow not set on step with id '${this.id}'`);
    }

    const state = new State(this.getId());

    // TODO: Validate and transform the request, with the state in its context.
    const request = {};

    const workflowState = await this.workflow.getState(request);
    // TODO: Transform the response into a state node.

    state.setValue(workflowState.getValue());

    return state;
  }
}
