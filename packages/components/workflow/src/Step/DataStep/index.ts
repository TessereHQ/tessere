import type {
  IEventDispatcher,
  IWorkflowStep,
  IWorkflowState,
  IResolver,
  RootStateResolver,
} from '@tessere/core';
import { State } from '../../State';
import type { Context } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'DATA';

export class DataStep extends AbstractStep implements IWorkflowStep {
  protected resolver: IResolver;

  constructor(
    eventDispatcher: IEventDispatcher,
    id: string,
    description: string,
    resolver: IResolver,
  ) {
    super(eventDispatcher, id, TYPE, description);

    this.resolver = resolver;
  }

  async getState(
    rootStateResolver: RootStateResolver,
  ): Promise<IWorkflowState> {
    // this.logger.app().debug(`Getting state for data step ${this.id} with input state ${JSON.stringify(workflowState.getValue())}`);

    const context: Context = {
      state: rootStateResolver(),
    };

    const value = await this.resolver.resolve(context);

    const state = new State(this.getId());
    state.setValue(value);

    return state;
  }
}
