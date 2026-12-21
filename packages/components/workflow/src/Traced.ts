import type {
  ICounter,
  IEventEmitter,
  IResolver,
  ISpan,
  ITelemetry,
  Schema,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import { SENSITIVE_MASK, traced } from '@tessere/core';
import { hasSensitive, readsSensitive } from '@tessere/schema';
import type { IStep } from './Context';
import type { WorkflowEvent } from './Runner';
import { ForEachStep } from './Step/ForEachStep';

/**
 * A block whose `traced` map its span records (OBS-013): the workflow, or one
 * of its steps.
 */
export type TracedBlock = {
  /** What the block is, by which its failures are told once: the step, or the workflow. */
  readonly key: object;
  /** Its type as the script writes it, such as `ConnectorStep`. */
  readonly type: string;
  /** Its id, if it has one. */
  readonly id: string | undefined;
  /** It, as its span is named, such as `ConnectorStep(stock)` or `Workflow(@order)`. */
  readonly name: string;
  /** Its map: what each name's value is resolved from. */
  readonly traced: Readonly<Record<string, IResolver>>;
  /** The step, for a step, whose for-each's `Item` its expressions read. Undefined for the workflow. */
  readonly step?: IStep | undefined;
};

/**
 * The values that the `traced` maps of a workflow and of its steps name for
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
 * an `Item`, marks anything sensitive. `params` are the run's own input,
 * masked by `Params` alone. A literal reads nothing,
 * and a template what its expressions read. An expression whose engine
 * can't tell all it reads, or a resolver that doesn't say what it reads,
 * counts as reading every value in its scope. Which values are masked is
 * worked out once for each value.
 *
 * An expression that fails gives nothing, never fails the block, and is
 * reported as `traced.failed` the first time it fails in its block, and
 * counted in `tessere.traced.failures` every time.
 */
export class TracedValues {
  // Each step's value by its id, at any depth, whose Results mask what its
  // value holds.
  private readonly steps = new Map<string, IStep>();
  // The Item of the innermost for-each step that each step runs in, if any.
  private readonly items = new Map<IStep, Schema | undefined>();
  // Whether each expression is masked, once it is known.
  private readonly masked = new WeakMap<IResolver, boolean>();
  // The names whose failure each block has reported.
  private readonly warned = new WeakMap<object, Set<string>>();
  private readonly failures: ICounter;
  // The Item of each for-each step, at any depth.
  private readonly itemSchemas: (Schema | undefined)[] = [];
  // Whether a schema of the workflow marks anything sensitive, once known.
  private holdsSensitive: boolean | undefined;

  /**
   * @param params The workflow's `Params`, if it has one.
   * @param steps The workflow's steps, at any depth.
   * @param result The workflow's `Result`, if it has one, whose sensitive
   *   values a step's value may hold.
   */
  constructor(
    telemetry: ITelemetry,
    private readonly events: IEventEmitter<WorkflowEvent>,
    private readonly params: Schema | undefined,
    steps: readonly IStep[],
    private readonly result?: Schema,
  ) {
    this.failures = telemetry.counter('tessere.traced.failures', {
      description: "The values of blocks' traced maps that couldn't be evaluated",
      unit: '{failure}',
    });
    this.collect(steps, undefined);
  }

  /**
   * Evaluates a block's map, in `context`, which is what its expressions
   * read, and gives its span the values, once the block's work is done. It
   * does nothing for a span that isn't recording, and never throws.
   */
  async record(span: ISpan, block: TracedBlock, context: Readonly<Record<string, unknown>>): Promise<void> {
    const entries = Object.entries(block.traced);
    if (entries.length === 0 || !span.isRecording()) {
      return;
    }
    const values: Record<string, unknown> = {};
    for (const [name, resolver] of entries) {
      let value: unknown;
      try {
        value = await resolver.resolve(context);
      } catch (error) {
        this.failed(block, name, resolver, error);
        continue;
      }
      values[name] = value === undefined || value === null || !this.isMasked(resolver, block) ? value : SENSITIVE_MASK;
    }
    traced(span, values);
  }

  // A value that failed: counted, and told the first time for its block and
  // name, with where its expression is.
  private failed(block: TracedBlock, name: string, resolver: IResolver, error: unknown): void {
    const attributes: TelemetryAttributes = {
      'tessere.block.type': block.type,
      ...(block.id === undefined || block.id === '' ? {} : { 'tessere.block.id': block.id }),
      'tessere.traced.name': name,
    };
    this.failures.add(1, attributes);
    let names = this.warned.get(block.key);
    if (names === undefined) {
      names = new Set();
      this.warned.set(block.key, names);
    }
    if (names.has(name)) {
      return;
    }
    names.add(name);
    const location = resolver.origin?.location;
    this.events.emit('traced.failed', () => ({
      block: block.name,
      name,
      ...(location === undefined ? {} : { location: placeOf(location) }),
      error: { message: error instanceof Error ? error.message : String(error) },
    }));
  }

  // Whether a value is recorded as ‹sensitive›: its expression reads, or may
  // read, what a schema marks sensitive.
  private isMasked(resolver: IResolver, block: TracedBlock): boolean {
    let masked = this.masked.get(resolver);
    if (masked === undefined) {
      masked = this.readsSensitive(resolver, block.step === undefined ? undefined : this.items.get(block.step));
      this.masked.set(resolver, masked);
    }
    return masked;
  }

  // `item` is the Item of the for-each whose run the block is in: undefined
  // when it has none, or the block is in no for-each, where `item` is
  // nothing and gives no value to mask.
  private readsSensitive(resolver: IResolver, item: Schema | undefined): boolean {
    const { reads } = resolver;
    if (reads === undefined || resolver.readsComplete === false) {
      return this.holdsSensitiveAnywhere();
    }
    return reads.some((read) => {
      const [root = '', ...path] = read.split('.');
      switch (root) {
        case 'params':
          return readsSensitive(this.params, path);
        case 'item':
          return item === undefined
            ? this.holdsSensitiveAnywhere()
            : readsSensitive(item, path, { any: this.holdsSensitiveAnywhere() });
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
    const any = this.holdsSensitiveAnywhere();
    return results.length === 0 ? any : results.some((schema) => readsSensitive(schema, path, { any }));
  }

  // Whether the workflow's Params or Result, a step's Result or a for-each's
  // Item marks anything sensitive: what a value that no schema describes may
  // hold, and what an expression that reads all its scope may read.
  private holdsSensitiveAnywhere(): boolean {
    this.holdsSensitive ??=
      [this.params, this.result].some((schema) => schema !== undefined && hasSensitive(schema)) ||
      [...this.items.keys()].some((step) => resultsOf(step).some(hasSensitive)) ||
      this.itemSchemas.some((item) => item !== undefined && hasSensitive(item));
    return this.holdsSensitive;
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

// A place in a script as editors and terminals link it: file:line:column,
// counted from one.
function placeOf({ file, line, column }: SourceLocation): string {
  return `${file ?? '(script)'}:${line + 1}:${column + 1}`;
}
