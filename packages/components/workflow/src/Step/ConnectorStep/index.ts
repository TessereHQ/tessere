import type { DebugFrame, IConnector, IDebugger, IResolver } from '@tessere/core';
import { debugName, NOOP_DEBUGGER } from '@tessere/core';
import type { IStepRunner, StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'ConnectorStep';

/** What a ConnectorStep may take besides its id and its connector. */
export type ConnectorStepOptions = StepOptions & {
  /** Produces what the step sends the connector, its request (CONN-008). Undefined for `{}`. */
  options?: IResolver | undefined;
};

/**
 * Calls a connector and stores its response under the step's id. In debug
 * mode, the call runs in a frame of its own, named after the connector as the
 * step reaches it, through a reference, such as `HttpConnector(@shop)`, at the
 * step, with a point before it, exposing the `request`, and one after it,
 * exposing the `response`, or the `error` of a call that failed (WF-040,
 * DBG-011), so that every connector has them without code of its own.
 */
export class ConnectorStep extends AbstractStep {
  private readonly options: IResolver | undefined;
  private frame: DebugFrame | undefined;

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

  /** @param runner Gives the workflow's debugger handle. Without one, the call reports nothing. */
  async run(context: StepContext, runner?: IStepRunner): Promise<StepOutcome> {
    const request = this.options === undefined ? {} : await this.options.resolve(context);
    const debug = runner?.debug ?? NOOP_DEBUGGER;
    this.frame ??= {
      name: debugName(this.connector.getType(), this.connector.getId(), { reference: true }),
      source: this.getSource(),
    };
    return { kind: 'value', value: await debug.frame(this.frame, () => this.call(request, debug)) };
  }

  private async call(request: unknown, debug: IDebugger): Promise<unknown> {
    if (debug.enabled) {
      await debug.point({ name: 'call', values: { request } });
    }
    let response: unknown;
    try {
      response = await this.connector.do(request);
    } catch (error) {
      if (debug.enabled) {
        await debug.point({ name: 'response', values: {}, error });
      }
      throw error;
    }
    if (debug.enabled) {
      await debug.point({ name: 'response', values: { response } });
    }
    return response;
  }
}
