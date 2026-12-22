import type { DebugFrame, IResolver, SourceLocation } from '@tessere/core';
import { debugName } from '@tessere/core';
import type { IStep, IStepRunner, StepBlock, StepContext, StepOutcome, StepStart } from '../../Context';
import { AbstractStep } from '../AbstractStep';
import type { StepOptions } from '../AbstractStep';

export const TYPE = 'SwitchStep';

/** What a case of a switch may take besides its id and its step. */
export type SwitchCaseOptions = {
  /** The one value the case matches. Given as `null`, it matches `null`. */
  equals?: unknown;
  /** The values the case matches, any of them. */
  oneOf?: readonly unknown[] | undefined;
  description?: string | undefined;
  /**
   * Where the case is written, `$source`, which its debug frame and its span
   * name. Undefined for one written in code.
   */
  source?: SourceLocation | undefined;
};

/**
 * A case of a `SwitchStep`, `Case`, or its `Default`: the one step it runs,
 * and the values it matches, `equals` or any of `oneOf`, compared as
 * JavaScript's `===` does. A default gives neither, and matches no value: the
 * switch runs it when no case matches.
 */
export class SwitchCase {
  private readonly step: IStep;
  private readonly values: readonly unknown[] | undefined;
  private readonly description: string | undefined;
  private readonly source: SourceLocation | undefined;

  /**
   * @param id The case's name in events and the debugger. Undefined for a
   *   case without one, and for a default.
   * @param steps The case's step, as the one item of a list, as a script
   *   gives it.
   * @throws Error if `steps` does not hold exactly one step, or the case gives
   *   both `equals` and `oneOf`.
   */
  constructor(
    private readonly id: string | undefined,
    steps: IStep | readonly IStep[],
    options: SwitchCaseOptions = {},
  ) {
    const list = Array.isArray(steps) ? (steps as readonly IStep[]) : [steps as IStep];
    const [step] = list;
    if (step === undefined || list.length > 1) {
      throw new Error(`A case of a switch runs exactly one step, not ${String(list.length)}`);
    }
    const equals = Object.hasOwn(options, 'equals');
    if (equals && options.oneOf !== undefined) {
      throw new Error('A case of a switch matches either equals or oneOf, not both');
    }
    this.step = step;
    this.values = equals ? [options.equals] : options.oneOf;
    this.description = options.description;
    this.source = options.source;
  }

  getId(): string | undefined {
    return this.id;
  }

  getStep(): IStep {
    return this.step;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /** Whether the case matches a value: one of its values is `===` to it. A default matches none. */
  matches(value: unknown): boolean {
    return this.values?.some((each) => each === value) ?? false;
  }
}

/** What a SwitchStep may take besides its id, its value and its cases. */
export type SwitchStepOptions = StepOptions & {
  /** The case it runs when none of its cases matches. Undefined to store `null` then. */
  default?: SwitchCase | undefined;
};

// A case the switch can run, as the events, the debugger and its span name it.
type Branch = { part: SwitchCase; label: string; frame: DebugFrame; block: StepBlock };

/**
 * Chooses one of several steps by a value, and stores the value of the step
 * it ran under its own id, so that the steps after it read one value,
 * whichever case ran. Each case runs one step, written without an id, since
 * its value is the switch's.
 *
 * Its `value` is evaluated once its condition holds, before it starts, and
 * the first case that matches it runs, else its default; `undefined` matches
 * as `null`. Without a match or a default, it stores `null`, as it does when
 * the step it ran stores nothing, or is skipped: a `null` its `Result` does
 * not check. A halt in a case ends the workflow, and a failure fails the
 * switch.
 *
 * Its `step.started` and its span say which case runs, as `case`: the case's
 * id, else its position among the cases, from 0, as text, or `default`; never
 * the value, which its span captures only as `tessere.switch.value`, when
 * the operator captures `conditions` (OBS-014). Its span holds the span of
 * the case that runs, named as the
 * script writes it, `Case(premium)`, `Case` for one without an id, or
 * `Default`, which holds the span of the case's step (OBS-011). The step of
 * the case has no events of its own: it runs in the scope of the switch. In
 * debug mode, it runs in a frame of its own, named after the switch and the
 * case (DBG-011).
 */
export class SwitchStep extends AbstractStep {
  private readonly branches: readonly Branch[];
  private readonly fallback: Branch | undefined;

  /**
   * @param value Gives what the cases are matched against.
   * @param cases The cases, tried in order.
   */
  constructor(
    id: string,
    private readonly value: IResolver,
    cases: readonly SwitchCase[],
    options: SwitchStepOptions = {},
  ) {
    super(id, TYPE, options);
    const name = debugName(TYPE, id);
    this.branches = cases.map((part, index) => {
      const own = part.getId();
      const label = own ?? String(index);
      const shown = own === undefined ? `Case ${label}` : `Case(${own})`;
      const source = part.getSource();
      return { part, label, frame: { name: `${name} › ${shown}`, source }, block: { type: 'Case', id: own, source } };
    });
    const fallback = options.default;
    this.fallback =
      fallback === undefined
        ? undefined
        : {
            part: fallback,
            label: 'default',
            frame: { name: `${name} › Default`, source: fallback.getSource() },
            block: { type: 'Default', source: fallback.getSource() },
          };
  }

  getCases(): readonly SwitchCase[] {
    return this.branches.map(({ part }) => part);
  }

  getDefault(): SwitchCase | undefined {
    return this.fallback?.part;
  }

  /** The step of each case, and of the default, so that the workflow checks their schemas when it is built. */
  getSteps(): readonly IStep[] {
    return [...this.branches, ...(this.fallback === undefined ? [] : [this.fallback])].map(({ part }) =>
      part.getStep(),
    );
  }

  /** Evaluates the value, and chooses the case that runs: the first that matches it, else the default. */
  async start(context: StepContext): Promise<StepStart> {
    const value = (await this.value.resolve(context)) ?? null;
    const branch = this.branches.find(({ part }) => part.matches(value)) ?? this.fallback;
    if (branch === undefined) {
      return { switched: { value, by: this.value } };
    }
    return {
      choice: branch,
      fields: { case: branch.label },
      values: { case: branch.label },
      switched: { value, by: this.value },
    };
  }

  async run(context: StepContext, runner: IStepRunner, start?: StepStart): Promise<StepOutcome> {
    const begun = start ?? (await this.start(context));
    const branch = this.branchOf(begun.choice);
    if (branch === undefined) {
      return { kind: 'value', value: null, checked: false };
    }
    const outcome = await runner.debug.frame(branch.frame, () =>
      runner.runBlock(branch.block, () => runner.runPart(branch.part.getStep(), context, this.id)),
    );
    if (outcome.kind === 'value' || outcome.kind === 'halt') {
      return outcome;
    }
    // A step that was skipped, or that stores nothing, gave the switch no value.
    return { kind: 'value', value: null, checked: false };
  }

  // The branch a choice names: one of this switch's own, or none.
  private branchOf(choice: unknown): Branch | undefined {
    return this.branches.find((branch) => branch === choice) ?? (choice === this.fallback ? this.fallback : undefined);
  }
}
