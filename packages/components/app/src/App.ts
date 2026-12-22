import type {
  BlockSpan,
  Config,
  Execution,
  ExpressionContext,
  IApp,
  IConnector,
  IDebugger,
  IEventEmitter,
  IHistogram,
  ILogger,
  Invocation,
  ISpan,
  ITelemetry,
  IWorkflow,
  ListenerContext,
  SourceLocation,
  TracedBlock,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  captureConditionReads,
  captures,
  debugName,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  refuse,
  sessionAttributes,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { calledMask, callees } from '@tessere/schema';
import type { Callees } from '@tessere/schema';
import { runProgram, standardOptions } from '@tessere/cli';
import type { CommandLine, Parameters, Program } from '@tessere/cli';
import { Console } from '@tessere/console';
import type { Command } from './Command';
import { checkParameters } from './Command';
import type { Output, Written } from './Output';
import { FAILED } from './Output';
import { Option } from './Parameter';

/** The app's `Config`, as `@tessere/config` provides it. */
export interface IAppConfig {
  getValues(): Config;
}

export type AppAuthor = {
  name: string;
  email?: string;
};

/** What a script's `App` block says of the app, besides its child blocks. */
export type AppAttributes = {
  /** Its name for people, the title of its help. */
  name: string;
  /** The name users type, such as `teashop`. */
  command: string;
  description?: string | undefined;
  version: string;
  authors?: readonly AppAuthor[] | undefined;
  license?: string | undefined;
};

/** The events an app emits (APP-015). */
export type AppEvent =
  | 'session.unmapped'
  | 'command.started'
  | 'command.completed'
  | 'command.rejected'
  | 'command.failed'
  | 'traced.failed';

/** A run's command, as expressions read it, as `command` (APP-008). */
export type CommandValue = {
  /** The command's name, such as `quote`. */
  readonly name: string;
  /** Its arguments, by name. */
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Its options and the app's, by name, with their defaults; not the built-in ones. */
  readonly options: Readonly<Record<string, unknown>>;
};

/** Why a command failed, as `Output(failed)` reads it, as `error` (APP-012). */
export type CommandError = {
  readonly message: string;
  /** The error's code, if it has one, such as `WORKFLOW_INVALID_PARAMS`. */
  readonly code?: string;
  /** What the workflow or agent found wrong with its parameters. */
  readonly problems?: readonly unknown[];
};

// How a command's run ended.
type Outcome = { readonly outcome: 'completed' | 'failed'; readonly exitCode: number };

// The built-in options, which every app has before its own (APP-013).
const BUILT_IN: readonly Option[] = standardOptions('the app').map(
  (option) =>
    new Option(option.name, {
      description: option.description,
      type: 'switch',
      directives: option.directives,
      example: option.example,
    }),
);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeOf(error: unknown): { code?: string } {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? { code } : {};
}

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// What the debug points of a run expose of its execution (EXC-002): its
// values, without the app's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config'));
}

function pick(parameters: Parameters, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.map((name) => [name, parameters[name]]));
}

/**
 * Writes what an output gives (APP-011): text as it is, through the console,
 * which renders its color tags, with a line break after it unless it ends
 * with one; anything else as JSON, indented by two spaces, straight to the
 * stream; nothing for null or undefined. With `--quiet`, stdout is not
 * written.
 */
class Writer {
  /**
   * What the run wrote, its stdout left out under `--quiet`, while the span
   * of its run captures `results` (OBS-014): undefined otherwise, so that
   * nothing is kept for it.
   */
  kept: { written?: Written } | undefined;

  constructor(
    private readonly console: Console,
    private readonly invocation: Invocation,
    private readonly quiet: boolean,
  ) {}

  // Renders both before writing either, so that a value that can't be
  // written, such as one that refers to itself, writes nothing.
  write(written: Written): void {
    const stdout = this.quiet ? undefined : this.render(written.stdout);
    const stderr = this.render(written.stderr);
    if (this.kept !== undefined) {
      this.kept.written = this.quiet ? { ...written, stdout: undefined } : written;
    }
    if (stdout !== undefined) {
      if (stdout.text) {
        this.console.write(stdout.value);
      } else {
        this.invocation.stdout.write(stdout.value);
      }
    }
    if (stderr !== undefined) {
      if (stderr.text) {
        this.console.writeError(stderr.value);
      } else {
        this.invocation.stderr.write(stderr.value);
      }
    }
  }

  private render(value: unknown): { text: boolean; value: string } | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value === 'string') {
      // The console adds the line break.
      return { text: true, value: value.endsWith('\n') ? value.slice(0, -1) : value };
    }
    const json = JSON.stringify(value, null, 2) as string | undefined;
    return json === undefined ? undefined : { text: false, value: `${json}\n` };
  }
}

/**
 * The root of a script that describes a command-line app (CORE-052, APP-001):
 * the script type `App`. Each run reads one command line with `@tessere/cli`,
 * runs the command it names in an execution of its own, writes its output,
 * and gives the exit code.
 */
export class App implements IApp {
  private readonly name: string;
  private readonly command: string;
  private readonly description: string | undefined;
  private readonly version: string;
  private readonly authors: readonly AppAuthor[] | undefined;
  private readonly license: string | undefined;
  private readonly durations: IHistogram;
  // Evaluates the traced maps of its commands (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;
  private logger: unknown;
  private models: readonly unknown[] = [];
  private connectors: readonly IConnector[] = [];
  private workflows: readonly IWorkflow[] = [];
  private agents: readonly IWorkflow[] = [];
  private options: readonly Option[] = [];
  private outputs: readonly Output[] = [];
  private commands: readonly Command[] = [];
  // The names and attributes of the spans of its commands and outputs, each
  // built the first time telemetry records it, and kept: they are the same
  // for every run (OBS-011). An output reached through a reference has a
  // name of its own, with the `@`.
  private readonly named = new WeakMap<Command | Output, BlockSpan>();
  private readonly referenced = new WeakMap<Output, BlockSpan>();

  /**
   * @param config Undefined for an app without a `Config`, whose config is
   *   empty.
   * @param log The system log, for faults the script did not cause.
   * @param debug Its debugger handle, `$debug`: in debug mode, each run is a
   *   frame, at its command, with points at the command, at its call, at a
   *   failure of the call, and at the output (APP-016).
   */
  constructor(
    attributes: AppAttributes,
    private readonly config: IAppConfig | undefined,
    private readonly log: ILogger,
    private readonly events: IEventEmitter<AppEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    private readonly debug: IDebugger = NOOP_DEBUGGER,
  ) {
    this.name = attributes.name;
    this.command = attributes.command;
    this.description = attributes.description;
    this.version = attributes.version;
    this.authors = attributes.authors;
    this.license = attributes.license;
    this.durations = telemetry.histogram('tessere.command.duration', {
      description: 'How long the commands of an app take',
      duration: true,
    });
    // A command has no headers: its map masks what the Result of the
    // workflow or agent it calls marks sensitive, and the engine the
    // script's secrets.
    this.tracedMaps = new TracedMaps(telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      mask: (resolver, block) => (block.called === undefined ? undefined : calledMask(resolver, block.called)),
    });
  }

  getName(): string {
    return this.name;
  }

  /** The name users type to run the app, such as `teashop`. */
  getCommand(): string {
    return this.command;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getVersion(): string {
    return this.version;
  }

  getAuthors(): readonly AppAuthor[] {
    return this.authors ?? [];
  }

  getLicense(): string | undefined {
    return this.license;
  }

  getConfig(): Config {
    return this.config?.getValues() ?? {};
  }

  /**
   * The script's `Logger` block, a component of kind `logger` (LOG-028). It
   * configures the app log itself when it is built, so the app only holds it.
   */
  setLogger(logger: unknown): void {
    this.logger = logger;
  }

  getLogger(): unknown {
    return this.logger;
  }

  /** The script's models, of kind `model`, which agents and prompt steps refer to. */
  setModels(models: readonly unknown[] | undefined): void {
    this.models = models ?? [];
  }

  getModels(): readonly unknown[] {
    return this.models;
  }

  setConnectors(connectors: readonly IConnector[] | undefined): void {
    this.connectors = connectors ?? [];
  }

  getConnectors(): readonly IConnector[] {
    return this.connectors;
  }

  setWorkflows(workflows: readonly IWorkflow[] | undefined): void {
    this.workflows = workflows ?? [];
  }

  getWorkflows(): readonly IWorkflow[] {
    return this.workflows;
  }

  /** The script's agents, each a workflow to the runtime, which `getWorkflow` finds too. */
  setAgents(agents: readonly IWorkflow[] | undefined): void {
    this.agents = agents ?? [];
  }

  getAgents(): readonly IWorkflow[] {
    return this.agents;
  }

  getWorkflow(id: string): IWorkflow {
    const workflow = [...this.workflows, ...this.agents].find((each) => each.getId() === id);
    if (workflow === undefined) {
      throw new Error(`The app has no workflow or agent '${id}'`);
    }
    return workflow;
  }

  /** The options every command takes, after the built-in ones. */
  setOptions(options: readonly Option[] | undefined): void {
    this.options = options ?? [];
  }

  getOptions(): readonly Option[] {
    return this.options;
  }

  /** The outputs that commands reuse, and `Output(failed)`. */
  setOutputs(outputs: readonly Output[] | undefined): void {
    this.outputs = outputs ?? [];
  }

  getOutputs(): readonly Output[] {
    return this.outputs;
  }

  /**
   * Sets the commands, after the options, which it checks them against
   * (APP-006), and joins each to the app, which runs the lines a test gives
   * it (APP-017).
   *
   * @throws Error if two commands have the same name, if an option of the
   *   app is named as a built-in one, or if two of a command's arguments and
   *   options, the app's and the built-in ones included, have the same name
   *   or meet in a directive.
   */
  setCommands(commands: readonly Command[] | undefined): void {
    const all = commands ?? [];
    const names = new Set<string>();
    for (const command of all) {
      // The CLI finds a command whatever its case.
      const name = command.getName().toLowerCase();
      if (names.has(name)) {
        throw new Error(`The app has two commands named '${command.getName()}'`);
      }
      names.add(name);
    }
    checkParameters([...BUILT_IN, ...this.options], 'the app');
    for (const command of all) {
      checkParameters(
        [...BUILT_IN, ...this.options, ...command.getArguments(), ...command.getOptions()],
        `the command '${command.getName()}'`,
      );
    }
    for (const command of all) {
      command.attach(this);
    }
    this.commands = all;
  }

  getCommands(): readonly Command[] {
    return this.commands;
  }

  /**
   * The CLI definition the app reads its lines with (APP-002): its name as
   * the title, its command as the name, its version, the built-in options
   * and its own, and its commands.
   */
  get program(): Program {
    return {
      title: this.name,
      version: this.version,
      name: this.command,
      options: [...BUILT_IN, ...this.options].map((option) => option.definition),
      commands: this.commands.map((command) => command.definition),
    };
  }

  /**
   * Runs one command line (CORE-052, APP-003): reads it with `@tessere/cli`,
   * which answers `--help`, `--version` and a line it can't read itself, and
   * otherwise runs the command it names, and writes its output.
   *
   * @returns The exit code: 0, 1, or an output's.
   */
  run(context: ListenerContext, invocation: Invocation): Promise<number> {
    const streams = { stdout: invocation.stdout, stderr: invocation.stderr };
    return runProgram(this.program, invocation.args, (line) => this.handle(context, invocation, line), {
      console: (globals) => new Console(globals?.quiet === true, globals?.nocolor !== true, undefined, streams),
      rejected: (command) => {
        this.events.emit('command.rejected', command === null ? {} : { command: command.name });
      },
    });
  }

  // Runs the command a line names in an execution of its own, with the
  // command as `command`, and whose session the runtime gives from the
  // command's session mapping (EXC-004). Each run ends in exactly one of
  // command.completed and command.failed.
  private async handle(context: ListenerContext, invocation: Invocation, line: CommandLine): Promise<number> {
    const command = this.commands.find((each) => each.getName() === line.command.name);
    if (command === undefined) {
      throw new Error(`The app has no command '${line.command.name}'`);
    }
    const value: CommandValue = {
      name: command.getName(),
      arguments: pick(
        line.parameters,
        command.getArguments().map((argument) => argument.getName()),
      ),
      options: {
        ...pick(
          line.globals,
          this.options.map((option) => option.getName()),
        ),
        ...pick(
          line.parameters,
          command.getOptions().map((option) => option.getName()),
        ),
      },
    };
    const writer = new Writer(line.console, invocation, line.globals.quiet === true);
    try {
      // The outputs read `error`, which only a failure sets, as every
      // execution has `workflow` and `agent` before its call sets one.
      return await context.execute(
        { values: { command: value, error: undefined }, session: command.getSession() },
        (execution) => this.execute(context, command, value, execution, writer),
      );
    } catch (error) {
      // No execution could be started for it.
      this.failedUnexpectedly(command.getName(), error);
      this.events.emit('command.failed', { command: command.getName(), reason: 'internal', exitCode: 1 });
      writer.write({ stdout: undefined, stderr: this.defaultMessage(command, 'The command failed'), exitCode: 1 });
      return 1;
    }
  }

  private async execute(
    context: ListenerContext,
    command: Command,
    value: CommandValue,
    execution: Execution,
    writer: Writer,
  ): Promise<number> {
    const name = command.getName();
    // Each run is in its command's span, which starts a trace of its own,
    // since nothing calls it (OBS-003), named as the script writes the
    // command (OBS-011). The app is the resource, and has none. While
    // telemetry is off, nothing is built for it (OBS-006).
    const on = this.telemetry.enabled;
    let span: ISpan = NOOP_SPAN;
    if (on) {
      const named = this.spanOf(command, () => blockSpan('Command', name, { source: command.getSource() }));
      span = this.telemetry.startSpan(named.name, {
        root: true,
        attributes: {
          ...named.attributes,
          'tessere.command.id': name,
          ...sessionAttributes(execution.session, command.getTraced()),
        },
      });
      this.capturing(span, value, writer);
    }
    const start = performance.now();
    // A run is a debug frame of its own, at the command, the first of its
    // execution, on a thread named after the app and the command, without
    // the values of the line, which may be personal or secret (APP-016).
    const source = command.getSource();
    const frame = { name: debugName('Command', name), thread: `${this.command} ${name}`, source };
    const outcome = await span.run(() =>
      this.debug.frame(frame, async (): Promise<Outcome> => {
        if (execution.sessionError !== undefined) {
          this.events.emit('session.unmapped', { command: name, error: execution.sessionError });
        }
        if (this.debug.enabled) {
          await this.debug.point({ name: 'event', source, values: { command: value } });
        }
        try {
          return await this.call(context, command, execution, writer, span);
        } catch (error) {
          span.fail(error);
          this.failedUnexpectedly(name, error);
          const exitCode = await this.fail(command, execution, writer, { message: 'The command failed' });
          this.events.emit('command.failed', { command: name, reason: 'internal', exitCode });
          return { outcome: 'failed', exitCode };
        }
      }),
    );
    if (on) {
      span.setAttributes({ 'tessere.outcome': outcome.outcome, 'tessere.exit_code': outcome.exitCode });
      this.durations.record(since(start), { 'tessere.command.id': name, 'tessere.outcome': outcome.outcome });
    }
    await this.traceRun(command, span, execution);
    span.end();
    return outcome.exitCode;
  }

  // Gives the span of a command's run the values of its traced map
  // (OBS-013), once the run is done, also when it failed, in the scope of
  // its outputs: `command`, `session`, `workflow` or `agent`, `error`, and
  // `config`. `vars` is there, undefined, as no scope of `traced` has it.
  private async traceRun(command: Command, span: ISpan, execution: Execution): Promise<void> {
    const map = command.getTracedMap();
    if (map === undefined || !span.isRecording()) {
      return;
    }
    const name = command.getName();
    const named = this.spanOf(command, () => blockSpan('Command', name, { source: command.getSource() }));
    await this.tracedMaps.record(
      span,
      { key: command, type: 'Command', id: name, name: named.name, traced: map, called: callees([command.getCall()]) },
      { ...execution.values(), vars: undefined },
    );
  }

  // Gives the span of a command's run what it captures when it ends, if it
  // qualifies (OBS-014): under `params`, what the line gave, its arguments
  // and options, as `tessere.params`, which are a command's parameters, also
  // those that what it calls refused; under `results`, what the run wrote,
  // its stdout, its stderr and its exit code, as `tessere.result`. Neither
  // has a schema, so nothing is masked as ‹sensitive›: the engine masks the
  // script's secrets. A command has no request of its own, so it captures
  // nothing under `requests`. Nothing is kept, nor any function made, for a
  // kind the span doesn't capture.
  private capturing(span: ISpan, value: CommandValue, writer: Writer): void {
    if (!span.isRecording()) {
      return;
    }
    if (captures(this.telemetry, 'params')) {
      capture(span, 'params', () => ({
        'tessere.params': { arguments: value.arguments, options: value.options },
      }));
    }
    if (captures(this.telemetry, 'results')) {
      const kept: { written?: Written } = {};
      writer.kept = kept;
      capture(span, 'results', () => {
        const { written } = kept;
        return {
          'tessere.result':
            written === undefined
              ? undefined
              : Object.fromEntries(
                  Object.entries({ stdout: written.stdout, stderr: written.stderr, exitCode: written.exitCode }).filter(
                    ([, part]) => part !== undefined && part !== null,
                  ),
                ),
        };
      });
    }
  }

  // Runs the command's call: maps its parameters, starts its workflow or
  // agent, keeps the result as `workflow` or `agent`, and writes the output.
  // An agent is a workflow to the runtime, so the workflow resolver starts
  // both.
  private async call(
    context: ListenerContext,
    command: Command,
    execution: Execution,
    writer: Writer,
    span: ISpan,
  ): Promise<Outcome> {
    const call = command.getCall();
    const fields = { command: command.getName(), [call.kind]: call.getWorkflowId() };
    this.events.emit('command.started', fields);
    const start = performance.now();
    let params: WorkflowRequest;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      // A mapping that fails is the script's mistake (LSN-009).
      await this.failurePoint(call.getSource(), execution, error);
      span.fail(error);
      const exitCode = await this.fail(command, execution, writer, { message: messageOf(error), ...codeOf(error) });
      this.events.emit('command.failed', { ...fields, reason: 'mapping', error: messageOf(error), exitCode });
      return { outcome: 'failed', exitCode };
    }
    // The call's point, once its parameters are mapped (DBG-011). The run of
    // what it calls has a frame of its own.
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'call',
        source: call.getSource(),
        values: { ...executionValues(execution), params },
      });
    }

    let result: WorkflowResult;
    try {
      result = await context.workflowResolver(call.getWorkflowId(), params);
    } catch (error) {
      span.fail(error);
      // Parameters that are refused came from the command line, so the
      // output says what is wrong with them, for the user to correct it. The
      // command refuses its arguments, which its span captures as a failure
      // (OBS-014).
      if (error instanceof WorkflowParamsError) {
        refuse(span);
        await this.failurePoint(call.getSource(), execution, error, { params });
        const failure = { message: error.message, code: error.code, problems: error.problems };
        const exitCode = await this.fail(command, execution, writer, failure, error.message, true);
        this.events.emit('command.failed', { ...fields, reason: 'parameters', problems: error.problems, exitCode });
        return { outcome: 'failed', exitCode };
      }
      // The workflow or agent reports its own failure, with the error
      // (WF-041).
      const message = messageOf(error);
      const exitCode = await this.fail(command, execution, writer, { message, ...codeOf(error) }, message);
      this.events.emit('command.failed', { ...fields, reason: call.kind, exitCode, duration: since(start) });
      return { outcome: 'failed', exitCode };
    }
    execution.set(call.kind, result);

    let written: { id: string | undefined; exitCode: number };
    try {
      written = await this.complete(command, execution, writer, { [call.kind]: result });
    } catch (error) {
      // An output's expressions are the script's.
      span.fail(error);
      const exitCode = await this.fail(command, execution, writer, { message: messageOf(error), ...codeOf(error) });
      this.events.emit('command.failed', { ...fields, reason: 'output', error: messageOf(error), exitCode });
      return { outcome: 'failed', exitCode };
    }
    this.events.emit('command.completed', {
      ...fields,
      ...(written.id === undefined ? {} : { output: written.id }),
      exitCode: written.exitCode,
      duration: since(start),
    });
    return { outcome: 'completed', exitCode: written.exitCode };
  }

  // Writes the first of the command's outputs whose condition holds, other
  // than `failed` (APP-010). When none holds, nothing is written, and the
  // exit code is 0. One of the app's outputs is reached through a
  // reference, `Output(@json)`.
  private async complete(
    command: Command,
    execution: Execution,
    writer: Writer,
    result: Readonly<Record<string, unknown>>,
  ): Promise<{ id: string | undefined; exitCode: number }> {
    const values = execution.values();
    for (const output of command.getOutputs()) {
      const written = await this.tryOutput(command, output, this.outputs.includes(output), values, async () => {
        const given = await output.write(values);
        await this.replyPoint(output.getSource() ?? command.getSource(), { ...result, ...given });
        writer.write(given);
        return given;
      });
      if (written !== undefined) {
        return { id: output.getId(), exitCode: written.exitCode };
      }
    }
    await this.replyPoint(command.getSource(), { ...result, exitCode: 0 });
    return { id: undefined, exitCode: 0 };
  }

  // Tries an output, in a span of its own inside the command's (OBS-011),
  // named as the script writes it, `Output(done)`, or `Output(@json)` for one
  // reached through a reference: evaluates its condition, which the span
  // gives as `tessere.condition`, if it has one, and, if it holds, writes it
  // with `write`, in the span. A span whose condition is false ends at once;
  // one whose expressions fail fails. What its condition read, what the
  // Result of the workflow or agent the command calls marks sensitive as
  // ‹sensitive›, its span captures when it ends, if the operator captures
  // conditions and it qualifies (OBS-014). An output written for a command
  // that refused its arguments, `refused`, has its span refused, as the
  // command's is, so that it captures under `failed` too. Undefined when the
  // condition doesn't hold.
  private tryOutput(
    command: Command,
    output: Output,
    reference: boolean,
    values: ExpressionContext,
    write: () => Promise<Written>,
    refused = false,
  ): Promise<Written | undefined> {
    const tried = async (span: ISpan): Promise<Written | undefined> => {
      const condition = output.getCondition();
      if (condition !== undefined && captures(this.telemetry, 'conditions')) {
        captureConditionReads(this.telemetry, span, condition, values, (resolver) =>
          calledMask(resolver, callees([command.getCall()])),
        );
      }
      const holds = await output.matches(values);
      if (output.hasCondition() && span.isRecording()) {
        span.setAttributes({ 'tessere.condition': holds });
      }
      if (!holds) {
        return undefined;
      }
      const written = await write();
      if (refused) {
        refuse(span);
      }
      return written;
    };
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return tried(NOOP_SPAN);
    }
    const build = () => blockSpan('Output', output.getId(), { reference, source: output.getSource() });
    const named = reference ? this.referenceOf(output, build) : this.spanOf(output, build);
    return this.telemetry.span(named.name, { attributes: named.attributes }, tried);
  }

  // The name and attributes of a command's or an output's span, built once.
  private spanOf(block: Command | Output, build: () => BlockSpan): BlockSpan {
    let named = this.named.get(block);
    if (named === undefined) {
      named = build();
      this.named.set(block, named);
    }
    return named;
  }

  // The name and attributes of the span of an output reached through a
  // reference, built once.
  private referenceOf(output: Output, build: () => BlockSpan): BlockSpan {
    let named = this.referenced.get(output);
    if (named === undefined) {
      named = build();
      this.referenced.set(output, named);
    }
    return named;
  }

  // Writes the output of a command that failed (APP-012): the command's
  // `Output(failed)`, or else the app's, the first whose condition holds,
  // with the failure as `error`; or else the default, which writes the
  // app's command, the command's name and `message` to stderr, and gives 1.
  // Undefined `message` says only that the command failed: the log says why.
  // Each output tried has a span inside the command's: the command's, with
  // the `@` if it is the app's reached through a reference, and the app's,
  // which replaces the default, without it. Each is tried once: the app's
  // isn't tried again when the command's is that output, reached through a
  // reference. The default has none. For a command that refused its
  // arguments, `refused`, the output written has its span refused, as the
  // command's is (OBS-014).
  private async fail(
    command: Command,
    execution: Execution,
    writer: Writer,
    error: CommandError,
    message?: string,
    refused = false,
  ): Promise<number> {
    const own = command.getFailedOutput();
    const shared = this.outputs.find((output) => output.getId() === FAILED);
    const replacements: [Output | undefined, boolean][] = [
      [own, own !== undefined && this.outputs.includes(own)],
      [shared === own ? undefined : shared, false],
    ];
    try {
      execution.set('error', error);
      const values = execution.values();
      for (const [output, reference] of replacements) {
        if (output === undefined) {
          continue;
        }
        const written = await this.tryOutput(
          command,
          output,
          reference,
          values,
          async () => {
            const given = await output.write(values, true);
            await this.replyPoint(output.getSource(), { error, ...given });
            writer.write(given);
            return given;
          },
          refused,
        );
        if (written !== undefined) {
          return written.exitCode;
        }
      }
    } catch (failure) {
      // The output that replaces the default can't be written: the script's
      // mistake, which the default doesn't hide.
      this.log.warn('The output of a command that failed could not be written', {
        command: command.getName(),
        error: messageOf(failure),
      });
    }
    const stderr = this.defaultMessage(command, message ?? 'The command failed');
    await this.replyPoint(command.getSource(), { error, stderr, exitCode: 1 });
    writer.write({ stdout: undefined, stderr, exitCode: 1 });
    return 1;
  }

  private defaultMessage(command: Command, message: string): string {
    return `${this.command} ${command.getName()}: ${message}`;
  }

  // The output's point, once what it writes is known, before it is written
  // (APP-016).
  private async replyPoint(
    source: SourceLocation | undefined,
    values: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (this.debug.enabled) {
      await this.debug.point({ name: 'reply', source, values });
    }
  }

  // Reports a failure at a call, before the command fails because of it:
  // its parameters can't be mapped, or what it calls rejects them (DBG-011).
  // A failure of the workflow or agent is its own to report.
  private async failurePoint(
    source: SourceLocation | undefined,
    execution: Execution,
    error: unknown,
    values: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    if (this.debug.enabled) {
      await this.debug.point({ name: 'failure', source, values: { ...executionValues(execution), ...values }, error });
    }
  }

  // A command failed for a reason the script did not cause: the operator
  // needs the error itself (LOG-021).
  private failedUnexpectedly(command: string, error: unknown): void {
    this.log.error('A command failed unexpectedly', {
      app: this.command,
      command,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
  }
}
