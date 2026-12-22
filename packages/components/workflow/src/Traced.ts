import type {
  IEventEmitter,
  IResolver,
  ISpan,
  ReadsMask,
  ITelemetry,
  Schema,
  TracedBlock as CoreTracedBlock,
} from '@tessere/core';
import { SENSITIVE_MASK, TracedMaps } from '@tessere/core';
import { hasSensitive, holdsSensitive, readsSensitive } from '@tessere/schema';
import type { IStep } from './Context';
import type { WorkflowEvent } from './Runner';
import { ForEachStep } from './Step/ForEachStep';

/**
 * A block whose `Telemetry` its span records (OBS-013): the workflow, or one
 * of its steps.
 */
export type TracedBlock = CoreTracedBlock & {
  /** The step, for a step, whose for-each's `Item` its expressions read. Undefined for the workflow. */
  readonly step?: IStep | undefined;
};

/**
 * The values that the `Telemetry` of a workflow and of its steps names for
 * their spans (OBS-013), evaluated once a block's work is done, only while
 * its span is recording, so that nothing is evaluated while telemetry is off
 * or the trace isn't sampled (OBS-006).
 *
 * A value whose expression reads what a schema marks `sensitive` is given as
 * `‹sensitive›`, whole: a path of `params` by the workflow's `Params`, of
 * `state` by the `Result` of the step whose value it reads, and of `item` by
 * the `Item` of the for-each step whose run it is in. A step's value or an
 * `item` may hold a sensitive value copied into it: where no schema says
 * what it holds, a step without a `Result`, an `item` without an `Item`, or
 * a part, or the whole, of type `any`, reading it counts as reading one when
 * a schema of the workflow, its `Params`, its `Result`, a step's `Result` or
 * an `Item`, marks anything sensitive, or a workflow or an agent that a step
 * calls holds anything sensitive, as its signature says, which its result
 * may hold a copy of. `params` are the run's own input,
 * masked by `Params` alone. A literal reads nothing,
 * and a template what its expressions read. An expression whose engine
 * can't tell all it reads, or a resolver that doesn't say what it reads,
 * counts as reading every value in its scope. Which values are masked is
 * worked out once for each value.
 *
 * An expression that fails gives nothing, never fails the block, and is
 * reported as `telemetry.failed` the first time it fails in its block, and
 * counted in `tessere.telemetry.failures` every time.
 */
export class TracedValues {
  // Each step's value by its id, at any depth, whose Results mask what its
  // value holds.
  private readonly steps = new Map<string, IStep>();
  // The Item of the innermost for-each step that each step runs in, if any.
  private readonly items = new Map<IStep, Schema | undefined>();
  // Evaluates the maps, counts and reports their failures, as every
  // component does.
  private readonly maps: TracedMaps<TracedBlock>;
  // The Item of each for-each step, at any depth.
  private readonly itemSchemas: (Schema | undefined)[] = [];
  // Whether a schema of the workflow, or what a step calls, marks anything
  // sensitive, once known.
  private holds: boolean | undefined;
  // Whether `holds` is being worked out, so that a call back into this
  // workflow while it is, which a cycle of calls would make, though the DSL
  // refuses one (DSL_REFERENCE_CYCLE), counts as holding something.
  private working = false;

  /**
   * @param params The workflow's `Params`, if it has one.
   * @param steps The workflow's steps, at any depth.
   * @param result The workflow's `Result`, if it has one, whose sensitive
   *   values a step's value may hold.
   */
  constructor(
    telemetry: ITelemetry,
    events: IEventEmitter<WorkflowEvent>,
    private readonly params: Schema | undefined,
    steps: readonly IStep[],
    private readonly result?: Schema,
  ) {
    this.maps = new TracedMaps<TracedBlock>(telemetry, {
      failed: (data) => {
        events.emit('telemetry.failed', data);
      },
      mask: (resolver, block) => (this.isMasked(resolver, block) ? SENSITIVE_MASK : undefined),
    });
    this.collect(steps, undefined);
  }

  /**
   * Evaluates a block's map, in `context`, which is what its expressions
   * read, and gives its span the values, once the block's work is done. It
   * does nothing for a span that isn't recording, and never throws.
   */
  record(span: ISpan, block: TracedBlock, context: Readonly<Record<string, unknown>>): Promise<void> {
    return this.maps.record(span, block, context);
  }

  /**
   * The mask of what a step's condition read, and of the value a switch
   * switched on, as its span captures them under `conditions` (OBS-014):
   * `‹sensitive›` for an expression that reads, or may read, what a schema
   * marks sensitive, as a `Telemetry` value of the step is masked.
   */
  readsMask(step: IStep): ReadsMask {
    const item = this.items.get(step);
    return (resolver) => (this.readsSensitive(resolver, item) ? SENSITIVE_MASK : undefined);
  }

  // Whether a value is recorded as ‹sensitive›: its expression reads, or may
  // read, what a schema marks sensitive. Core's TracedMaps asks once for each
  // expression.
  private isMasked(resolver: IResolver, block: TracedBlock): boolean {
    return this.readsSensitive(resolver, block.step === undefined ? undefined : this.items.get(block.step));
  }

  // `item` is the Item of the for-each whose run the block is in: undefined
  // when it has none, or the block is in no for-each, where `item` is
  // nothing and gives no value to mask.
  private readsSensitive(resolver: IResolver, item: Schema | undefined): boolean {
    const { reads } = resolver;
    if (reads === undefined || resolver.readsComplete === false) {
      return this.holdsSensitive();
    }
    return reads.some((read) => {
      const [root = '', ...path] = read.split('.');
      switch (root) {
        case 'params':
          return readsSensitive(this.params, path);
        case 'item':
          return item === undefined
            ? this.holdsSensitive()
            : readsSensitive(item, path, { any: this.holdsSensitive() });
        case 'state': {
          const [id, ...rest] = path;
          if (id === undefined) {
            return [...this.steps.values()].some((step) => this.stepReadsSensitive(step, []));
          }
          const step = this.steps.get(id);
          return step !== undefined && this.stepReadsSensitive(step, rest);
        }
        default:
          return false;
      }
    });
  }

  // Whether what is read at a path of a step's value may be sensitive: by
  // its Results, or, where none says what it holds, none at all or `any`,
  // whenever the workflow holds anything sensitive, which the step may have
  // copied.
  private stepReadsSensitive(step: IStep, path: readonly string[]): boolean {
    const results = resultsOf(step);
    const any = this.holdsSensitive();
    return results.length === 0 ? any : results.some((schema) => readsSensitive(schema, path, { any }));
  }

  /**
   * Whether the workflow's `Params` or `Result`, a step's `Result`, the
   * `Result` of what a step calls, a for-each's `Item`, or anything that a
   * workflow or an agent a step calls holds, as its signature says, at any
   * depth, marks anything `sensitive`: what a value that no schema describes
   * may hold, and what an expression that reads all its scope may read. Its
   * signature says so to its callers, such as a listener's route, whose
   * `Telemetry` reads its result (OBS-013).
   */
  holdsSensitive(): boolean {
    if (this.holds !== undefined) {
      return this.holds;
    }
    if (this.working) {
      return true;
    }
    this.working = true;
    try {
      this.holds =
        [this.params, this.result].some((schema) => schema !== undefined && hasSensitive(schema)) ||
        [...this.items.keys()].some((step) => resultsOf(step).some(hasSensitive)) ||
        this.itemSchemas.some((item) => item !== undefined && hasSensitive(item)) ||
        [...this.items.keys()].some((step) => {
          const called = step.getCalledSignature?.();
          return called !== undefined && holdsSensitive(called);
        });
    } finally {
      this.working = false;
    }
    return this.holds;
  }

  private collect(steps: readonly IStep[], item: Schema | undefined): void {
    for (const step of steps) {
      this.items.set(step, item);
      // A step without an id, such as the step of a switch's case, stores
      // no value of its own.
      if (step.getId() !== '') {
        this.steps.set(step.getId(), step);
      }
      if (step instanceof ForEachStep) {
        this.itemSchemas.push(step.getItem());
      }
      this.collect(step.getSteps?.() ?? [], step instanceof ForEachStep ? step.getItem() : item);
    }
  }
}

// The schemas that mask a step's value: its own Result, and the Result of
// what it calls.
function resultsOf(step: IStep): Schema[] {
  return [step.getResult?.(), step.getCalledResult?.()].filter((schema) => schema !== undefined);
}
