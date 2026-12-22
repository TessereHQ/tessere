import type {
  ExpressionContext,
  IApp,
  IInjectable,
  IResolver,
  IWorkflow,
  ListenerContext,
  SourceLocation,
  TextStream,
  WorkflowRequest,
} from '@tessere/core';
import type { Command as CliCommand } from '@tessere/cli';
import type { Output } from './Output';
import { FAILED } from './Output';
import type { Argument } from './Parameter';
import { Option } from './Parameter';

/**
 * A command's call of a workflow, with the parameters to pass it (APP-007):
 * the script type `App/Command/Workflow`, written `Workflow(@my-workflow)`,
 * with its `params` below it. It is not the workflow itself.
 */
export class WorkflowCall {
  /** What the call starts, which also names the value its result is kept as. */
  readonly kind: 'workflow' | 'agent' = 'workflow';

  /**
   * @param workflowId The id of the workflow it calls, from `Workflow(@id)`.
   * @param params Produces the parameters from the execution's values:
   *   `config`, `command` and `session`. Undefined for none.
   * @param source Where the call is written, `$source`.
   * @param target What it calls, `$target`, whose `Result` says what of its
   *   result a `traced` map masks (OBS-013). Undefined for a call written in
   *   code without it, whose result nothing masks.
   */
  constructor(
    private readonly workflowId: string,
    private readonly params: IResolver | undefined,
    private readonly source?: SourceLocation,
    private readonly target?: IWorkflow,
  ) {}

  /** What it calls. Undefined for a call written in code without it. */
  getTarget(): IWorkflow | undefined {
    return this.target;
  }

  getWorkflowId(): string {
    return this.workflowId;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /** @param context The execution's values. */
  async getParams(context: ExpressionContext): Promise<WorkflowRequest> {
    return this.params === undefined ? {} : ((await this.params.resolve(context)) as WorkflowRequest);
  }
}

/**
 * A command's call of an agent: the script type `App/Command/Agent`, written
 * `Agent(@my-agent)`, with its `params` below it. The app starts it as it
 * does a workflow, and keeps its result as `agent`.
 */
export class AgentCall extends WorkflowCall {
  override readonly kind = 'agent';
}

/** What a `Command` block gives. */
export type CommandOptions = {
  /** What the command does, which the app's help shows. */
  description?: string | undefined;
  arguments?: readonly Argument[] | undefined;
  options?: readonly Option[] | undefined;
  /** The session mapping (EXC-004). Undefined for none. */
  session?: IResolver | undefined;
  /**
   * What also goes on the span of the command's run (LSN-011, OBS-013): a
   * list of the names of the session's values, each as
   * `tessere.session.<name>`, beside its id; or a map of values, by name,
   * each as `tessere.traced.<name>`, resolved once the run is done, from
   * `command`, `session`, `workflow` or `agent`, and `error`. Undefined for
   * none.
   */
  traced?: readonly string[] | Readonly<Record<string, IResolver>> | undefined;
  /** Exactly one of `workflow` and `agent`. */
  workflow?: WorkflowCall | undefined;
  agent?: WorkflowCall | undefined;
  outputs?: readonly Output[] | undefined;
  /** Where the command is written, `$source`. */
  source?: SourceLocation | undefined;
};

/**
 * What a test gives a command (APP-017): the command line after the
 * command's name, as a shell splits it. Without `args`, the line is the
 * command's name alone.
 */
export type CommandEvent = { readonly args?: readonly string[] };

/** What a command gives back for an event (APP-017): how its run ended, and what it wrote. */
export type CommandReply = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

// A stream that keeps what is written to it, which is not a terminal, so
// that the console writes no color.
class Kept implements TextStream {
  text = '';

  write(text: string): boolean {
    this.text += text;
    return true;
  }
}

/**
 * A command of an app (APP-004): the script type `App/Command`, such as
 * `quote` in `teashop quote --country NL`. It holds its arguments and
 * options, the workflow or agent it runs, and its outputs; the app reads the
 * line and runs it. A test gives it a line with `inject` (APP-017).
 */
export class Command implements IInjectable {
  // The app that holds it, which reads its lines and runs them.
  private app: IApp | undefined;
  private readonly description: string;
  private readonly arguments: readonly Argument[];
  private readonly options: readonly Option[];
  private readonly session: IResolver | undefined;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly traced: readonly string[];
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  private readonly call: WorkflowCall;
  private readonly outputs: readonly Output[];
  private readonly failed: Output | undefined;
  private readonly source: SourceLocation | undefined;

  /**
   * @throws Error unless exactly one of `workflow` and `agent` is given, or
   *   if two of its arguments and options have the same name, or meet in a
   *   directive.
   */
  constructor(
    private readonly name: string,
    options: CommandOptions = {},
  ) {
    const call = options.workflow ?? options.agent;
    if (call === undefined || (options.workflow !== undefined && options.agent !== undefined)) {
      throw new Error(`The command '${name}' runs exactly one workflow or agent`);
    }
    this.description = options.description ?? '';
    this.arguments = options.arguments ?? [];
    this.options = options.options ?? [];
    this.session = options.session;
    this.traced = isList(options.traced) ? options.traced : [];
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.call = call;
    const outputs = options.outputs ?? [];
    this.outputs = outputs.filter((output) => output.getId() !== FAILED);
    this.failed = outputs.find((output) => output.getId() === FAILED);
    this.source = options.source;
    checkParameters([...this.arguments, ...this.options], `the command '${name}'`);
  }

  getName(): string {
    return this.name;
  }

  getDescription(): string {
    return this.description;
  }

  getArguments(): readonly Argument[] {
    return this.arguments;
  }

  getOptions(): readonly Option[] {
    return this.options;
  }

  /** The session mapping (EXC-004), if the command has one. */
  getSession(): IResolver | undefined {
    return this.session;
  }

  /** The names of the session's values that also go on the span of its run, if its `traced` is a list (LSN-011). */
  getTraced(): readonly string[] {
    return this.traced;
  }

  /** The values that go on the span of its run, if its `traced` is a map (OBS-013). */
  getTracedMap(): Readonly<Record<string, IResolver>> | undefined {
    return this.tracedMap;
  }

  getCall(): WorkflowCall {
    return this.call;
  }

  /** Its outputs, in order, without `Output(failed)`. */
  getOutputs(): readonly Output[] {
    return this.outputs;
  }

  /** Its `Output(failed)`, if it has one. */
  getFailedOutput(): Output | undefined {
    return this.failed;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /** Joins the command to the app that holds it, which runs its lines. The app calls it. */
  attach(app: IApp): void {
    this.app = app;
  }

  /**
   * Runs a line that names the command, as its app runs one from a terminal
   * (APP-017, CORE-048): the event's `args`, after the command's name, with
   * the app's options and outputs, in an execution of its own. What the run
   * writes is kept rather than written, without color.
   *
   * @param event A `CommandEvent`.
   * @returns A `CommandReply`: the exit code, and the text the run wrote to
   *   stdout and to stderr.
   * @throws Error if the event doesn't give its `args` as a list of text, or
   *   if the command is not part of an app.
   */
  async inject(context: ListenerContext, event: unknown): Promise<CommandReply> {
    const args = argsOf(event);
    if (args === undefined) {
      throw new Error(`The command '${this.name}' takes its args as a list of text`);
    }
    if (this.app === undefined) {
      throw new Error(`The command '${this.name}' can't run outside its app`);
    }
    const stdout = new Kept();
    const stderr = new Kept();
    const exitCode = await this.app.run(context, { args: [this.name, ...args], stdout, stderr });
    return { exitCode, stdout: stdout.text, stderr: stderr.text };
  }

  /** The command of the CLI definition (APP-004). */
  get definition(): CliCommand {
    return {
      name: this.name,
      description: this.description,
      arguments: this.arguments.map((argument) => argument.definition),
      options: this.options.map((option) => option.definition),
    };
  }
}

// Whether a command's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: CommandOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

// The args of a command's event: undefined unless the event is an object
// whose args, if it gives any, are a list of text.
function argsOf(event: unknown): readonly string[] | undefined {
  if (event === undefined) {
    return [];
  }
  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    return undefined;
  }
  const { args = [] } = event as { args?: unknown };
  return Array.isArray(args) && args.every((arg) => typeof arg === 'string') ? args : undefined;
}

/**
 * Checks that no two of the parameters have the same name, and that none
 * has a directive that another has, or that it has twice (APP-006).
 *
 * @param where Where they are, such as `the command 'quote'`, for the error.
 * @throws Error naming the two that meet.
 */
export function checkParameters(parameters: readonly (Argument | Option)[], where: string): void {
  const names = new Map<string, Argument | Option>();
  const directives = new Map<string, Argument | Option>();
  for (const parameter of parameters) {
    const name = parameter.getName();
    if (names.has(name)) {
      throw new Error(`Two of the arguments and options of ${where} are named '${name}'`);
    }
    names.set(name, parameter);
    for (const directive of parameter.getDirectives()) {
      const other = directives.get(directive);
      if (other !== undefined) {
        throw new Error(
          other === parameter
            ? `The ${describe(parameter)} of ${where} gives the directive '${directive}' twice`
            : `The ${describe(other)} and the ${describe(parameter)} of ${where} both have the directive '${directive}'`,
        );
      }
      directives.set(directive, parameter);
    }
  }
}

function describe(parameter: Argument | Option): string {
  return `${parameter instanceof Option ? 'option' : 'argument'} '${parameter.getName()}'`;
}
