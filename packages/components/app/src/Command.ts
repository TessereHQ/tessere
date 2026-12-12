import type { ExpressionContext, IResolver, SourceLocation, WorkflowRequest } from '@tessere/core';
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
   */
  constructor(
    private readonly workflowId: string,
    private readonly params: IResolver | undefined,
    private readonly source?: SourceLocation,
  ) {}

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
  /** Exactly one of `workflow` and `agent`. */
  workflow?: WorkflowCall | undefined;
  agent?: WorkflowCall | undefined;
  outputs?: readonly Output[] | undefined;
  /** Where the command is written, `$source`. */
  source?: SourceLocation | undefined;
};

/**
 * A command of an app (APP-004): the script type `App/Command`, such as
 * `quote` in `teashop quote --country NL`. It holds its arguments and
 * options, the workflow or agent it runs, and its outputs; the app reads the
 * line and runs it.
 */
export class Command {
  private readonly description: string;
  private readonly arguments: readonly Argument[];
  private readonly options: readonly Option[];
  private readonly session: IResolver | undefined;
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
