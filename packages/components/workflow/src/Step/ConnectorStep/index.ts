import type { IConnector, IResolver } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'ConnectorStep';

/** What a ConnectorStep may take besides its id and its connector. */
export type ConnectorStepOptions = StepOptions & {
  /** Produces what the step sends the connector, its request (CONN-008). Undefined for `{}`. */
  options?: IResolver | undefined;
};

/** Calls a connector and stores its response under the step's id. */
export class ConnectorStep extends AbstractStep {
  private readonly options: IResolver | undefined;

  /**
   * @param options Produces the connector's request, whose shape depends on
   *   the connector (CORE-007). Undefined for an empty request.
   */
  constructor(
    id: string,
    private readonly connector: IConnector,
    options: ConnectorStepOptions = {},
  ) {
    super(id, TYPE, options);
    this.options = options.options;
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const request = this.options === undefined ? {} : await this.options.resolve(context);
    return { kind: 'value', value: await this.connector.do(request) };
  }
}
