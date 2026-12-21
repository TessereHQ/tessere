import type { DebugFrame, IResolver, Problem, Schema, SchemaFormats } from '@tessere/core';
import { debugName, DomainError } from '@tessere/core';
import { checkValue } from '@tessere/schema';
import type { IStep, IStepRunner, StepContext, StepOutcome, StepResultSpec } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'ForEachStep';

/** A for-each step's `collection` is not a list, or an item doesn't match its `Item`. */
export class ForEachStepError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_COLLECTION';

  constructor(
    readonly stepId: string,
    readonly problems: readonly Problem[],
  ) {
    super(`The collection of step '${stepId}' is not valid: ${problems.map(({ message }) => message).join('; ')}`);
    this.name = 'ForEachStepError';
  }
}

/** What a ForEachStep may take besides its id, its `collection` and its step. */
export type ForEachStepOptions = StepOptions & {
  /** How many runs may be in flight at once, at least 1. Undefined for 1, one at a time. */
  concurrency?: number | undefined;
  /**
   * The step's `Item` block, whose schema every item is checked against
   * before any runs, and which masks what it marks `sensitive` where an item
   * is shown. Undefined to leave the items unchecked.
   */
  item?: StepResultSpec | undefined;
  /** The formats of the distribution, `$formats` (SCH-021), that `Item` may name. */
  formats?: SchemaFormats | undefined;
};

// How a run of the step ended, by the item's position.
type Runs = (StepOutcome | undefined)[];

/**
 * Runs its one step once for each item of the list its `collection` gives,
 * and stores the list of the values its runs gave, in the order of the list,
 * whichever ended first; `null` for a run whose step was skipped, or stored
 * nothing. A step that never stores a value, such as a log step, makes a
 * for-each that never stores one either.
 *
 * Each run reads the state before the for-each, never another run's
 * values, and the item and its position as `item` and `index`. At most
 * `concurrency` runs are in flight at once: the first items start together,
 * and each time a run ends, the next item starts, in the order of the list.
 *
 * Every item is checked against `Item`, with its defaults applied, before any
 * runs. A run that fails fails the for-each at once, and no item starts
 * after it; runs in flight go on until they end, and their values are
 * discarded. A run that halts ends the workflow, once the runs in flight have
 * ended, and no item starts after it; of several, the first in the order of
 * the list.
 *
 * Each run is in the scope of the for-each with the item's index, and in the
 * span of its step, beneath the for-each's, named for the step as the script
 * writes it, such as `ConnectorStep`, with the item's index (OBS-011); in
 * debug mode, in a frame of its own, named after its index, on a thread of
 * its own when runs overlap (DBG-011).
 */
export class ForEachStep extends AbstractStep {
  private readonly step: IStep;
  private readonly concurrency: number;
  private readonly item: Schema | undefined;
  private readonly formats: SchemaFormats | undefined;
  private readonly name: string;

  /**
   * @param collection Gives the list of items.
   * @param steps The step it runs for each item, as the one item of a list,
   *   as a script gives it.
   * @throws Error if `steps` does not hold exactly one step, or
   *   `options.concurrency` is not a whole number of at least 1.
   */
  constructor(
    id: string,
    private readonly collection: IResolver,
    steps: IStep | readonly IStep[],
    options: ForEachStepOptions = {},
  ) {
    super(id, TYPE, options);
    const list = Array.isArray(steps) ? (steps as readonly IStep[]) : [steps as IStep];
    const [step] = list;
    if (step === undefined || list.length > 1) {
      throw new Error(`A for-each step runs exactly one step, not ${String(list.length)}`);
    }
    const concurrency = options.concurrency ?? 1;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error(
        `The concurrency of step '${this.id}' must be a whole number of at least 1, not ${String(concurrency)}`,
      );
    }
    this.step = step;
    this.concurrency = concurrency;
    this.item = options.item?.schema;
    this.formats = options.formats;
    this.name = debugName(TYPE, id);
  }

  getStep(): IStep {
    return this.step;
  }

  /** The step, so that the workflow checks its schemas when it is built, and finds the steps inside it. */
  getSteps(): readonly IStep[] {
    return [this.step];
  }

  getConcurrency(): number {
    return this.concurrency;
  }

  /** The schema of each item, from `Item`. Undefined for none. */
  getItem(): Schema | undefined {
    return this.item;
  }

  /** Whether it stores a value: unless its step never stores one, as a log step doesn't. */
  storesValue(): boolean {
    return this.step.storesValue?.() !== false;
  }

  /**
   * The list of what its step gives: by the step's `Result`, else by the
   * `Result` of what the step calls, so that the list is masked as each of
   * its values would be (WF-024).
   */
  getCalledResult(): Schema | undefined {
    const items = this.step.getResult?.() ?? this.step.getCalledResult?.();
    return items === undefined ? undefined : { type: 'array', items };
  }

  /**
   * An item, checked against `Item`, with its defaults applied, as a run
   * reads it: what a test that runs a step inside the for-each gives it.
   *
   * @throws ForEachStepError if it doesn't match.
   */
  checkItem(item: unknown): unknown {
    if (this.item === undefined) {
      return item;
    }
    const checked = checkValue(this.item, item, { formats: this.formats, what: 'The item' });
    if (!checked.ok) {
      throw new ForEachStepError(this.id, checked.problems);
    }
    return checked.value;
  }

  async run(context: StepContext, runner: IStepRunner): Promise<StepOutcome> {
    const items = this.itemsOf(await this.collection.resolve(context));
    const runs = await this.runAll(items, context, runner);
    // Items start in the order of the list, so the first halt in that order
    // is the same on every run.
    const halt = runs.find((outcome) => outcome?.kind === 'halt');
    if (halt !== undefined) {
      return halt;
    }
    if (!this.storesValue()) {
      return { kind: 'none' };
    }
    return { kind: 'value', value: runs.map((outcome) => (outcome?.kind === 'value' ? outcome.value : null)) };
  }

  // The items, once the list is checked against Item, with its defaults
  // applied. Without Item, a list is taken as it is, uncopied.
  private itemsOf(value: unknown): readonly unknown[] {
    if (this.item === undefined && Array.isArray(value)) {
      return value as readonly unknown[];
    }
    const schema: Schema = this.item === undefined ? { type: 'array' } : { type: 'array', items: this.item };
    const checked = checkValue(schema, value, { formats: this.formats, what: 'The collection' });
    if (!checked.ok) {
      throw new ForEachStepError(this.id, checked.problems);
    }
    return checked.value as readonly unknown[];
  }

  // Runs the step for each item, at most `concurrency` at once, each next
  // item starting as a run ends, until a run halts or fails.
  private async runAll(items: readonly unknown[], context: StepContext, runner: IStepRunner): Promise<Runs> {
    const runs: Runs = new Array<StepOutcome | undefined>(items.length).fill(undefined);
    let next = 0;
    let stopped = false;
    const concurrent = this.concurrency > 1 && items.length > 1;
    const worker = async (): Promise<void> => {
      while (!stopped && next < items.length) {
        const index = next++;
        let outcome: StepOutcome;
        try {
          outcome = await this.runOne(items[index], index, concurrent, context, runner);
        } catch (error) {
          stopped = true;
          throw error;
        }
        runs[index] = outcome;
        if (outcome.kind === 'halt') {
          stopped = true;
        }
      }
    };
    const workers = Array.from({ length: Math.min(this.concurrency, items.length) }, worker);
    await Promise.all(workers);
    return runs;
  }

  private runOne(
    item: unknown,
    index: number,
    concurrent: boolean,
    context: StepContext,
    runner: IStepRunner,
  ): Promise<StepOutcome> {
    const frame: DebugFrame = {
      name: `${this.name} › Item ${String(index)}`,
      source: this.step.getSource?.(),
      ...(concurrent ? { concurrent: true } : {}),
    };
    return runner.debug.frame(frame, () =>
      runner.runItem(this.step, { ...context, item, index }, this.id, { index, item, schema: this.item }),
    );
  }
}
