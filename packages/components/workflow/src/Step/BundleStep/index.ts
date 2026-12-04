import type { DebugFrame, IResolver } from '@tessere/core';
import { debugName } from '@tessere/core';
import type { IStep, IStepRunner, StepContext, StepOutcome } from '../../Context';
import { storedValue } from '../../Runner';
import { State, StateDuplicateError } from '../../State';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'BundleStep';

/** What a BundleStep may take besides its id, its steps and its resolver. */
export type BundleStepOptions = StepOptions & {
  /** Whether its steps run all at once. Undefined for one after another. */
  concurrent?: boolean | undefined;
};

/**
 * Groups steps. It runs them one after another, or all at once if it is
 * `concurrent`, and once all of them have finished, its `resolver` builds the value
 * the bundle stores under its id.
 *
 * Its steps read the state of the steps before the bundle; unless it is
 * concurrent, also the values of the steps before them inside it. Its resolver
 * reads the state of the steps before the bundle and the values of all of its
 * steps. Steps after the bundle read only the bundle's value: the values of
 * its steps are its own.
 *
 * A step that fails fails the bundle: in a concurrent one, at once, while the
 * others go on until they end, and their results are discarded. A step that
 * halts ends the workflow, and the resolver does not run; in a concurrent
 * bundle, the first in the order the steps are given wins, so that the result
 * does not depend on timing.
 *
 * In debug mode, its steps run in a frame of its own, and each step of a
 * concurrent bundle in a frame, and on a thread, of its own (DBG-011).
 */
export class BundleStep extends AbstractStep {
  private readonly concurrent: boolean;
  private readonly frame: DebugFrame;
  private readonly frames: readonly DebugFrame[];

  /**
   * @param concurrent Whether the steps run all at once. Undefined for one
   *   after another.
   */
  /** @param resolver Gives the bundle's value from the values of its steps. */
  constructor(
    id: string,
    private readonly steps: readonly IStep[],
    private readonly resolver: IResolver,
    options: BundleStepOptions = {},
  ) {
    super(id, TYPE, options);
    this.concurrent = options.concurrent ?? false;
    this.frame = { name: debugName(TYPE, id), source: options.source };
    this.frames = steps.map((step) => ({
      name: debugName(step.getType(), step.getId()),
      source: step.getSource?.(),
      concurrent: true,
    }));
  }

  isConcurrent(): boolean {
    return this.concurrent;
  }

  getSteps(): readonly IStep[] {
    return this.steps;
  }

  run(context: StepContext, runner: IStepRunner): Promise<StepOutcome> {
    return runner.debug.frame(this.frame, () => this.runSteps(context, runner));
  }

  private async runSteps(context: StepContext, runner: IStepRunner): Promise<StepOutcome> {
    let values: Readonly<Record<string, unknown>>;
    if (this.concurrent) {
      const outcomes = await Promise.all(
        this.steps.map((step, index) =>
          runner.debug.frame(this.frames[index] ?? { name: step.getId() }, () => runner.runStep(step, context)),
        ),
      );
      const halt = outcomes.find((outcome) => outcome.kind === 'halt');
      if (halt !== undefined) {
        return halt;
      }
      values = this.collect(outcomes, context);
    } else {
      const outcome = await runner.runSteps(this.steps, context);
      if (outcome.kind === 'halt') {
        return outcome;
      }
      values = outcome.values;
    }
    const value = await this.resolver.resolve({ ...context, state: { ...context.state, ...values } });
    return { kind: 'value', value };
  }

  // The values the steps of a concurrent bundle produced, by step id.
  private collect(outcomes: readonly StepOutcome[], context: StepContext): Record<string, unknown> {
    const values = new State(this.id);
    for (const [index, step] of this.steps.entries()) {
      const outcome = outcomes[index];
      const stored = outcome === undefined ? undefined : storedValue(step, outcome);
      if (stored === undefined) {
        continue;
      }
      const id = step.getId();
      if (Object.hasOwn(context.state, id)) {
        throw new StateDuplicateError(id);
      }
      const state = new State(id);
      state.setValue(stored.value);
      values.addState(state);
    }
    return values.getValue() as Record<string, unknown>;
  }
}
