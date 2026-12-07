import type { Schema } from '@tessere/core';
import { SENSITIVE_MASK } from '@tessere/core';
import { redact } from '@tessere/schema';
import type { IStep } from './Context';

/**
 * What a workflow's debug points expose (DBG-011), with what its schemas mark
 * `sensitive` masked (WF-024): its parameters by its `Params`, the value of
 * each of its steps by the step's `Result` and the `Result` of what the step
 * calls, and its result by its `Result`. The debugger shows that a masked value
 * is there, not what it is.
 */
export class DebugValues {
  private readonly steps = new Map<string, IStep>();

  /**
   * @param steps The workflow's steps, at any depth, whose values the state
   *   holds by their ids.
   */
  constructor(
    private readonly paramsSchema?: Schema,
    private readonly resultSchema?: Schema,
    steps: Iterable<IStep> = [],
  ) {
    // A step without an id, such as the step of a switch's case, stores no
    // value of its own.
    for (const step of steps) {
      if (step.getId() !== '') {
        this.steps.set(step.getId(), step);
      }
    }
  }

  params(params: unknown): unknown {
    return redact(this.paramsSchema, params, { mask: SENSITIVE_MASK });
  }

  /** The values of the steps, by step id; a value of no step of the workflow is shown as it is. */
  state(state: Readonly<Record<string, unknown>>): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(state).map(([id, value]) => {
        const step = this.steps.get(id);
        if (step === undefined) {
          return [id, value];
        }
        const shown = redact(step.getCalledResult?.(), value, { mask: SENSITIVE_MASK });
        return [id, redact(step.getResult?.(), shown, { mask: SENSITIVE_MASK })];
      }),
    );
  }

  result(result: unknown): unknown {
    return redact(this.resultSchema, result, { mask: SENSITIVE_MASK });
  }

  /** An item of a collection step, by its `Item`; without one, as it is. */
  item(schema: Schema | undefined, item: unknown): unknown {
    return redact(schema, item, { mask: SENSITIVE_MASK });
  }
}
