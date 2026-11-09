/**
 * A RootStateResolver is a function that returns the computed value of the root
 * state of the workflow: an object with one entry per step that has run so far,
 * under the step's id. When traversing a nested workflow, a step inside such a
 * workflow needs to have access to the state up until that point. The
 * RootStateResolver allows any step to retrieve it.
 */
export type RootStateResolver = () => unknown;

/**
 * A WorkflowRequest represents the input to a workflow. It can be a complex object,
 * a primitive value, or null.
 */
export type WorkflowRequest =
  Record<string, unknown> | string | number | boolean | null;

/**
 * A Snapshot represents the serialized state of the workflow at a specific point
 * in time. To make a workflow durable, it can be serialized into a Snapshot. A
 * Snapshot can be used to restore a workflow to a specific state. E.g. a workflow
 * might crash. In such a scenario a workflow can continue where it left off.
 */
export type WorkflowSnapshot =
  Record<string, unknown> | string | number | boolean | null;

/**
 * A WorkflowResolver is a function that takes a workflow ID and a workflow request,
 * and returns a promise that resolves to the state of the workflow. This is primarily
 * used by listeners to invoke a workflow.
 */
export type WorkflowResolver = (
  workflowId: string,
  request: WorkflowRequest,
) => Promise<IWorkflowState>;

/**
 * An IState represents the state of a workflow step. It can have a value and child
 * states.
 */
export interface IWorkflowState {
  getId(): string;
  getValue(): unknown;
  setValue(value: unknown): void;
  addState(state: IWorkflowState): void;
  getState(id: string): IWorkflowState;
  getStates(): Map<string, IWorkflowState>;
  hydrate(snapshot: WorkflowSnapshot): void;
  reset(): void;
}

/**
 * An IStep represents a step in a workflow. It has an identifier, description, type,
 * and state.
 */
export interface IWorkflowStep {
  getId(): string;
  getDescription(): string;
  getType(): string;
  getState(rootStateResolver: RootStateResolver): Promise<IWorkflowState>;
}

/**
 * An IWorkflow represents a workflow. It has an identifier, description, and steps.
 */
export interface IWorkflow {
  getId(): string;
  getDescription(): string;
  getSteps(): IWorkflowStep[];
  getStep(id: string): IWorkflowStep;
  addStep(step: IWorkflowStep): void;
  getState(
    request: WorkflowRequest,
    snapshot?: WorkflowSnapshot,
    rootStateResolver?: RootStateResolver,
  ): Promise<IWorkflowState>;
}
