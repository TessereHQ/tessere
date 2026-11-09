import type {
  IEventDispatcher,
  WorkflowSnapshot,
  WorkflowRequest,
  RootStateResolver,
  IWorkflow,
  IWorkflowStep,
  IWorkflowState,
} from '@tessere/core';
import { State } from './State';
import { LogLevel, DomainError, AbstractEventEmitter } from '@tessere/core';

export abstract class WorkflowError extends DomainError {}

export class WorkflowStepNotFoundError extends WorkflowError {
  constructor(id: string) {
    super(`Workflow step with id '${id}' not found`);
  }
}

export class WorkflowStepDuplicateError extends WorkflowError {
  constructor(id: string) {
    super(`Workflow step with id '${id}' already exists`);
  }
}

export class Workflow extends AbstractEventEmitter implements IWorkflow {
  protected id: string;
  protected description: string;
  protected steps: Map<string, IWorkflowStep>;

  constructor(
    eventDispatcher: IEventDispatcher,
    id: string,
    description?: string,
  ) {
    super(eventDispatcher);

    this.id = id;
    this.description = description ?? '';
    this.steps = new Map();
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string {
    return this.description;
  }

  getSteps(): IWorkflowStep[] {
    return Array.from(this.steps.values());
  }

  getStep(id: string): IWorkflowStep {
    const eventScope = 'workflow.step.get';

    const step: IWorkflowStep | undefined = this.steps.get(id);

    if (!step) {
      this.appEmit(`${eventScope}.not_found`, LogLevel.DEBUG, { stepId: id });

      throw new WorkflowStepNotFoundError(id);
    }

    this.appEmit(`${eventScope}.found`, LogLevel.DEBUG, { stepId: id });

    return step;
  }

  addStep(step: IWorkflowStep): void {
    const eventScope = 'workflow.step.add';

    if (this.steps.has(step.getId())) {
      this.appEmit(`${eventScope}.duplicate`, LogLevel.DEBUG, {
        stepId: step.getId(),
      });

      throw new WorkflowStepDuplicateError(step.getId());
    }

    this.appEmit(`${eventScope}.success`, LogLevel.DEBUG, {
      stepId: step.getId(),
    });

    this.steps.set(step.getId(), step);
  }

  // This method resolves the workflow by executing all its steps and returning a response.
  async getState(
    request: WorkflowRequest,
    snapshot?: WorkflowSnapshot,
    rootStateResolver?: RootStateResolver,
  ): Promise<IWorkflowState> {
    // TODO: Validate the workflow request.

    // Create a root state node for this workflow.
    const rootState = new State(this.getId());

    // If a starting state was defined, then hydrate the root state with it.
    if (snapshot !== undefined) {
      rootState.hydrate(snapshot);
    }

    // If no resolver was provided then we create one. Typically a resolver is only
    // provided when workflows are nested. The "root" (top-level) workflow does not
    // typically provide a resolver and we create one here.
    rootStateResolver ??= () => rootState.getValue();

    // Loop over the the steps in this workflow and collect the state of each step.
    // Each step state is added to the root state to construct a complete state graph.
    for (const step of this.getSteps()) {
      // If the step has an existing state then we skip it as it means the state was
      // hydrated from a previous snapshot.
      const existingState = rootState.getStates().get(step.getId());

      if (existingState) {
        this.appEmit('workflow.step.execute.skip', LogLevel.DEBUG, {
          stepId: step.getId(),
          state: existingState.getValue(),
        });
        continue;
      }

      // Resolve the state for this step.
      this.appEmit('workflow.step.execute.start', LogLevel.DEBUG, {
        stepId: step.getId(),
      });
      const stepState = await step.getState(rootStateResolver);
      this.appEmit('workflow.step.execute.end', LogLevel.DEBUG, {
        stepId: step.getId(),
        state: stepState.getValue(),
      });

      // And add the resolved state to the root state.
      rootState.addState(stepState);
    }

    return rootState;
  }
}
