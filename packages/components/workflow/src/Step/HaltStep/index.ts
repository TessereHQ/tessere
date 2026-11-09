import type {
  IEventDispatcher,
  IWorkflowStep,
  IWorkflowState,
  RootStateResolver,
} from '@tessere/core';
import { State } from '../../State';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'HALT';

export class HaltStep extends AbstractStep implements IWorkflowStep {
  constructor(
    eventDispatcher: IEventDispatcher,
    id: string,
    description: string,
  ) {
    super(eventDispatcher, id, TYPE, description);
  }

  getState(_rootStateResolver: RootStateResolver): Promise<IWorkflowState> {
    const state = new State(this.getId());

    return Promise.resolve(state);
  }
}
