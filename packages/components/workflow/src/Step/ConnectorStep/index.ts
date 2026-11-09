import type {
  IEventDispatcher,
  IWorkflowStep,
  IWorkflowState,
  RootStateResolver,
  IConnector,
  ConnectorRequest,
} from '@tessere/core';
import { State } from '../../State';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'CONNECTOR';

export class ConnectorStep extends AbstractStep implements IWorkflowStep {
  protected connector: IConnector;
  protected options: ConnectorRequest;

  constructor(
    eventDispatcher: IEventDispatcher,
    id: string,
    description: string,
    connector: IConnector,
    options?: ConnectorRequest,
  ) {
    super(eventDispatcher, id, TYPE, description);
    this.connector = connector;
    this.options = options;
  }

  getState(_rootStateResolver: RootStateResolver): Promise<IWorkflowState> {
    const data = {}; // await this.connector.do()

    const state = new State(this.getId());
    state.setValue(data);

    return Promise.resolve(state);
  }
}
