import type { ExecutionScope } from './ExecutionContext';
import { ScopeKey } from './ExecutionContext';
import type { ExpressionContext, IResolver } from './Resolver';

/**
 * One run of a workflow or agent, as a progress channel knows it: the id of
 * what runs, and a number that tells apart runs of the same id in one channel,
 * such as two tool calls of one agent at the same time.
 */
export type ProgressRun = {
  readonly id: string;
  readonly run: number;
};

/**
 * An event that a component emitted during a run, as the emitter offers it to
 * the run's progress channel. `data` is a copy of all of it, for the script's
 * own forms of the event; `public` holds only the fields its manifest marks
 * as safe to show to clients (`x-tessere.public`).
 */
export type ProgressEvent = {
  readonly name: string;
  readonly type: string;
  readonly component: string | undefined;
  readonly message: string;
  /** The workflow or agent it ran in, from the execution's scope (EXC-005). */
  readonly workflow: string | undefined;
  /** The step it ran in, if any. */
  readonly step: string | undefined;
  readonly data: unknown;
  readonly public: Readonly<Record<string, unknown>>;
};

/**
 * What a listener gives the code of a call, under `PROGRESS`, so that a
 * client can follow its run: the start, an agent's text, and the events the
 * script chose. The listener decides what reaches the client; the code only
 * reports.
 */
export interface IProgress {
  /** Aborted when nobody is listening any more, such as when a client went away. */
  readonly signal: AbortSignal;
  /**
   * A workflow or agent accepted its parameters and started. The run it
   * returns is what its text is reported with.
   */
  started(id: string): ProgressRun;
  /** An agent's model wrote more text, for an agent without a `Result`. */
  text(run: ProgressRun, delta: string): void;
  /** The answer so far, for an agent with a `Result`: the JSON written so far, parsed. */
  partial(run: ProgressRun, value: unknown): void;
  /** The answer did not match its `Result`, and the model gets another turn. */
  retry(run: ProgressRun): void;
  /** Whether the channel wants an event, by its name and where it was emitted. */
  accepts(name: string, scope: ExecutionScope): boolean;
  /** An event the channel accepted. */
  event(event: ProgressEvent): void;
}

/** The key under which a listener gives the code of a call its progress channel (EXC-006). */
export const PROGRESS = new ScopeKey<IProgress>('progress');

/**
 * Whether an event's name matches a name a script gives, in which a `*`
 * stands for one word, such as `tool.*` or `*.failed`.
 */
export function matchesEvent(pattern: string, name: string): boolean {
  const words = pattern.split('.');
  const parts = name.split('.');
  return words.length === parts.length && words.every((word, index) => word === '*' || word === parts[index]);
}

/**
 * An event sent in the script's own form: the script types `Event` of a
 * listener's `Stream` or `Progress` block. Its id is the name a client sees.
 */
export class ProgressEventForm {
  /**
   * @param on The event, or with a `*`, the events, it takes.
   * @param condition Undefined to take every event it matches.
   * @param data Produces what the client receives, with `event` in its
   *   context. Undefined for the event's default form.
   */
  constructor(
    private readonly id: string,
    private readonly on: string,
    private readonly condition: IResolver | undefined,
    private readonly data: IResolver | undefined,
  ) {}

  getId(): string {
    return this.id;
  }

  /** Whether it takes an event of this name, whatever its condition. */
  takes(name: string): boolean {
    return matchesEvent(this.on, name);
  }

  /** Whether it takes this occurrence. */
  async applies(context: ExpressionContext): Promise<boolean> {
    return this.condition === undefined || Boolean(await this.condition.resolve(context));
  }

  /** What the client receives: what `data` gives, or the default form. */
  render(context: ExpressionContext, defaultForm: unknown): Promise<unknown> {
    return this.data === undefined ? Promise.resolve(defaultForm) : this.data.resolve(context);
  }
}

/**
 * What a client may see of a run besides its answer: the script types
 * `Stream` of the HTTP listener and `Progress` of the MCP listener.
 */
export class ProgressOptions {
  private readonly events: readonly string[];
  private readonly forms: readonly ProgressEventForm[];

  /**
   * @param events Names of events to send in their default form. Undefined for none.
   * @param nested Whether the events of the workflows and agents the call
   *   runs are sent too. False if not given.
   * @param nestedText Whether the text of the agents the call runs is sent
   *   too. False if not given.
   * @param forms Events sent in the script's own form. Undefined for none.
   */
  constructor(
    events: readonly string[] | undefined,
    readonly nested = false,
    readonly nestedText = false,
    forms?: readonly ProgressEventForm[],
  ) {
    this.events = events ?? [];
    this.forms = forms ?? [];
  }

  /** Whether an event of this name may be sent, in some form. */
  names(name: string): boolean {
    return this.events.some((pattern) => matchesEvent(pattern, name)) || this.forms.some((form) => form.takes(name));
  }

  /** Whether an event of this name is sent in its default form, when no form takes it. */
  sendsAsIs(name: string): boolean {
    return this.events.some((pattern) => matchesEvent(pattern, name));
  }

  /** The forms that take an event of this name, in order. */
  formsFor(name: string): readonly ProgressEventForm[] {
    return this.forms.filter((form) => form.takes(name));
  }
}

/** An event as a client receives it by default, without the data its manifest does not mark public. */
export type DefaultProgressEvent = {
  type: string;
  component: string | undefined;
  workflow: string | undefined;
  step: string | undefined;
  message: string;
  data: Readonly<Record<string, unknown>>;
};

/**
 * The part of a progress channel that every protocol shares: which runs and
 * events a client sees, by the call's `ProgressOptions`, and in which form,
 * in the order they happened. A listener extends it with how its protocol
 * sends them.
 */
export abstract class ProgressChannel implements IProgress {
  private readonly controller = new AbortController();
  private runs = 0;
  private root: ProgressRun | undefined;
  private queue: Promise<void> = Promise.resolve();

  /**
   * @param target The id of the workflow or agent the call runs.
   * @param options What the client may see. Undefined for the answer only.
   * @param values Gives the execution's values, for the forms' expressions.
   */
  constructor(
    private readonly target: string,
    private readonly options: ProgressOptions | undefined,
    private readonly values: () => ExpressionContext,
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Tells the run that nobody follows it any more. */
  cancel(): void {
    this.controller.abort();
  }

  /** Whether the call's own workflow or agent has started. */
  hasStarted(): boolean {
    return this.root !== undefined;
  }

  /** Waits until everything reported so far has been sent. */
  drained(): Promise<void> {
    return this.queue;
  }

  started(id: string): ProgressRun {
    this.runs += 1;
    const run = { id, run: this.runs };
    if (this.root === undefined && id === this.target) {
      this.root = run;
      this.enqueue(() => this.opened());
    }
    return run;
  }

  text(run: ProgressRun, delta: string): void {
    this.answer(run, 'text', { delta });
  }

  partial(run: ProgressRun, value: unknown): void {
    this.answer(run, 'partial', { value });
  }

  retry(run: ProgressRun): void {
    this.answer(run, 'retry', {});
  }

  accepts(name: string, scope: ExecutionScope): boolean {
    if (this.root === undefined || this.options?.names(name) !== true) {
      return false;
    }
    return this.options.nested || scope.workflowId === this.target;
  }

  event(event: ProgressEvent): void {
    // Expressions take time: the event is queued with the data as it was, so
    // that events reach the client in the order they happened.
    this.enqueue(() => this.form(event));
  }

  /** The call's own workflow or agent started: the client can be answered. */
  protected abstract opened(): Promise<void> | void;

  /** Sends one event to the client, under a name. */
  protected abstract send(name: string, data: unknown): Promise<void> | void;

  /** A form's expression failed: nothing was sent for the event. */
  protected abstract formFailed(form: string, event: string, error: unknown): void;

  /** Queues work after what is queued, so that what reaches the client keeps its order. */
  protected enqueue(work: () => Promise<void> | void): void {
    this.queue = this.queue.then(work).catch(() => undefined);
  }

  // The text of the call's own agent goes out as is; that of an agent it
  // runs only when the script asks for it, marked with the agent and its run.
  private answer(run: ProgressRun, name: 'text' | 'partial' | 'retry', data: Record<string, unknown>): void {
    if (run === this.root) {
      this.enqueue(() => this.send(name, data));
    } else if (this.options?.nestedText === true) {
      this.enqueue(() => this.send(`nested-${name}`, { agent: run.id, run: run.run, ...data }));
    }
  }

  // An event in the first form that takes it and whose condition holds, else
  // in its default form if the script names it.
  private async form(event: ProgressEvent): Promise<void> {
    const defaultForm: DefaultProgressEvent = {
      type: event.type,
      component: event.component,
      workflow: event.workflow,
      step: event.step,
      message: event.message,
      data: event.public,
    };
    const context = {
      ...this.values(),
      event: { name: event.name, ...defaultForm, data: event.data },
    };
    for (const form of this.options?.formsFor(event.name) ?? []) {
      let data: unknown;
      try {
        if (!(await form.applies(context))) {
          continue;
        }
        data = await form.render(context, defaultForm);
      } catch (error) {
        this.formFailed(form.getId(), event.name, error);
        return;
      }
      await this.send(form.getId(), data);
      return;
    }
    if (this.options?.sendsAsIs(event.name) === true) {
      await this.send(event.name, defaultForm);
    }
  }
}
