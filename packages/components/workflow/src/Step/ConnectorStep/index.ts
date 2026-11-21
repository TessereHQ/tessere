import type { IConnector, IResolver, LogLevelName } from '@tessere/core';
import type { StepContext, StepOutcome, StepResultSpec } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'ConnectorStep';

/** Calls a connector and stores its response under the step's id. */
export class ConnectorStep extends AbstractStep {
  /**
   * @param options Produces the connector's request, whose shape depends on
   *   the connector (CORE-007). Undefined for an empty request.
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly connector: IConnector,
    private readonly options: IResolver | undefined,
    result?: StepResultSpec,
    condition?: IResolver,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, { description, result, condition, logLevel });
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const request = this.options === undefined ? {} : await this.options.resolve(context);
    return { kind: 'value', value: await this.connector.do(request) };
  }
}
