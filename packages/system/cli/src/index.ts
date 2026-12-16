import Console from '@tessere/console';

/**
 * Output function type for CLI display
 */
export type OutputFunction = (...args: unknown[]) => void;

/**
 * Defines the type of a CLI parameter
 */
export enum ParameterType {
  /** A parameter that takes a value (e.g., --source file.yaml) */
  VALUE = 'value',
  /** A boolean flag (e.g., --verbose) */
  SWITCH = 'switch',
  /** A parameter that takes one of a predefined set of values */
  ENUM = 'enum',
}

// Base type for CLI parameters (arguments and options)
type BaseParameter = {
  /** Internal name used as key in parameters object */
  name: string;
  /** Human-readable description shown in help */
  description: string;
  /** Type of the parameter */
  type: ParameterType;
  /** Valid directive flags (e.g., ['-s', '--source']) */
  directives: string[];
  /** Example value shown in help */
  example: string;
  /** Valid values for ENUM type */
  values?: string[];
  /** Internal value holder */
  value?: unknown;
};

/**
 * Represents a required command argument
 */
export type Argument = BaseParameter;

/**
 * Represents an optional command option
 */
export type Option = BaseParameter & {
  /** Default value when option is not specified */
  default: unknown;
};

/**
 * Represents a CLI command, which runs, with its arguments and options
 */
export type Command = {
  /** Command name (e.g., 'server') */
  name: string;
  /** Human-readable description */
  description: string;
  /** Required arguments */
  arguments?: Argument[];
  /** Optional parameters */
  options?: Option[];
  /** A command holds no commands: a group does. */
  commands?: never;
};

/**
 * Represents a group of commands, such as the `export` of `export skills`.
 * It holds commands and other groups, and doesn't run itself (CLI-015).
 */
export type CommandGroup = {
  /** Group name (e.g., 'export') */
  name: string;
  /** Human-readable description */
  description: string;
  /** The commands and groups in it */
  commands: (Command | CommandGroup)[];
  /** A group takes no arguments of its own: its commands do. */
  arguments?: never;
  /** A group takes no options of its own: its commands do. */
  options?: never;
};

/**
 * Represents the entire CLI program configuration
 */
export type Program = {
  /** Application title */
  title: string;
  /** Version string */
  version: string;
  /** Executable name */
  name: string;
  /** Global options available to all commands */
  options: Option[];
  /** Available commands, and groups of commands */
  commands: (Command | CommandGroup)[];
};

/**
 * What the first words of a line lead to (CLI-015)
 */
export type Selection = {
  /** The names of the groups and the command, from the program down, as the definition writes them. */
  readonly path: readonly string[];
  /** The command or group at the path; null for the program itself. */
  readonly target: Command | CommandGroup | null;
  /**
   * The item after the path, as typed, when it names no command there.
   * Undefined if the line ends at the path, or target is a command.
   */
  readonly unknown: string | undefined;
};

/**
 * Parsed parameter values
 */
export type Parameters = Record<string, unknown>;

/**
 * Interface that all commands must implement
 */
export interface ICommand {
  run(parameters: Parameters): Promise<unknown>;
}

/**
 * Error type for parameter parsing failures
 */
export class ParameterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParameterError';
  }
}

/**
 * CLI interpreter that parses arguments and executes commands
 */
export class Interpreter {
  private readonly program: Program;
  private readonly args: string[];
  private console: Console;

  constructor(program: Program, argsOrConsole?: string[] | Console, consoleOrArgs?: Console | string[]) {
    this.program = program;

    const isConsoleCandidate = (value: unknown): value is Console => {
      if (value instanceof Console) {
        return true;
      }

      return (
        !!value &&
        typeof value === 'object' &&
        'write' in value &&
        typeof (value as Console).write === 'function' &&
        typeof (value as Console).writeLog === 'function' &&
        typeof (value as Console).writeError === 'function' &&
        'isQuiet' in value &&
        'isColor' in value &&
        'colorMap' in value &&
        'dump' in value
      );
    };

    if (Array.isArray(argsOrConsole)) {
      this.args = argsOrConsole;
      this.console = isConsoleCandidate(consoleOrArgs) ? consoleOrArgs : new Console();
      return;
    }

    if (isConsoleCandidate(argsOrConsole)) {
      this.console = argsOrConsole;
      this.args = Array.isArray(consoleOrArgs) ? consoleOrArgs : process.argv.slice(2);
      return;
    }

    this.console = new Console();
    this.args = process.argv.slice(2);
  }

  /**
   * Initializes the interpreter and displays help if no arguments provided,
   * or only the name of a group
   * @returns true if initialization successful, false otherwise
   */
  public init(): boolean {
    if (this.getSelection().unknown === undefined && this.getCommand() === null) {
      this.displayHelp();
      return false;
    }

    return true;
  }

  /**
   * Manage the Console after creation.
   * @param console The Console instance to set
   */
  public setConsole(console: Console): void {
    this.console = console;
  }

  /**
   * Get the current Console instance
   * @returns The Console instance
   */
  public getConsole(): Console {
    return this.console;
  }

  /**
   * Follows the line from its first item, through the groups it names, to a
   * command, to an item that names nothing there, or to its end
   * @returns What the line leads to
   */
  public getSelection(): Selection {
    const path: string[] = [];
    let target: Command | CommandGroup | null = null;
    let commands: (Command | CommandGroup)[] | undefined = this.program.commands;

    for (const item of this.args) {
      if (commands === undefined) {
        break;
      }

      const name = item.trim().toLowerCase();
      const found: Command | CommandGroup | undefined =
        name === '' ? undefined : commands.find((cmd) => cmd.name.trim().toLowerCase() === name);
      if (found === undefined) {
        return { path, target, unknown: item };
      }

      path.push(found.name);
      target = found;
      commands = found.commands;
    }

    return { path, target, unknown: undefined };
  }

  /**
   * Finds and returns the command that the line names
   * @returns The matching command, or null if the line names none, or only a group
   */
  public getCommand(): Command | null {
    const { target } = this.getSelection();
    return target === null || target.commands !== undefined ? null : target;
  }

  /**
   * Gets the banner string with title and version
   * @returns Formatted banner string
   */
  public getBanner(): string {
    return `<command>${this.program.title}</command> version <highlight>${this.program.version}</highlight>\n`;
  }

  /**
   * Displays the help of what the line names: a command, a group, or the
   * program
   * @param unknown Optional item that named no command there, as
   * `getSelection` gives it, which the error shows after the groups before it
   */
  public displayHelp(unknown?: string): void {
    const { path, target } = this.getSelection();
    // Help that was asked for is the result of the command; help shown because
    // of a mistake is not, so it must stay out of stdout (CLI-008).
    const afterMistake = unknown !== undefined && unknown !== '';
    const write = this.writerFor(afterMistake);

    write(this.getBanner());

    if (afterMistake) {
      this.console.writeError(`<error>Unknown command: '${[...path, unknown].join(' ')}'</error>\n`);
    } else if (target !== null) {
      write(`${target.description}\n`);
    }

    if (target !== null && target.commands === undefined) {
      this.writeCommandHelp(target, write);
      return;
    }

    const name = [this.program.name, ...path].join(' ');
    write(`<highlight>Usage:</highlight>\n  ${name} <command> [arguments] [options]\n`);

    write('<highlight>Available commands:</highlight>');
    for (const cmd of (target ?? this.program).commands) {
      write(`  <command>${cmd.name.padEnd(30)}</command> ${cmd.description}`);
    }
    write('');

    this.displayOptions(this.program.options, 'Global options:', write);
  }

  /**
   * Displays help for a specific command, after a mistake in its arguments or
   * options
   * @param command The command to display help for
   */
  public displayCommandHelp(command: Command): void {
    const write = this.writerFor(true);

    write(this.getBanner());

    this.console.writeError(`<error>Missing or invalid arguments for command: ${this.nameOf(command)}</error>\n`);

    this.writeCommandHelp(command, write);
  }

  // Writes the help of a command, from its example on: what help that was
  // asked for and help after a mistake have in common.
  private writeCommandHelp(command: Command, write: OutputFunction): void {
    const name = this.nameOf(command);

    // Display example usage
    if (command.arguments && command.arguments.length > 0) {
      write('<highlight>Example:</highlight>');
      const exampleArgs = command.arguments.map((arg) => arg.example).join(' ');
      write(`  ${name} ${exampleArgs}`);
      write('');
    }

    write(`<highlight>Usage:</highlight>\n  ${this.program.name} ${name} [arguments] [options]\n`);

    // Display required arguments
    if (command.arguments && command.arguments.length > 0) {
      write('<highlight>Arguments (required):</highlight>');
      for (const arg of command.arguments) {
        this.displayParameter(arg, write);
      }
      write('');
    }

    // Display command-specific options
    if (command.options && command.options.length > 0) {
      this.displayOptions(command.options, 'Options:', write);
    }

    // Display global options
    this.displayOptions(this.program.options, 'Global options:', write);
  }

  // What the help calls a command: the words that select it, such as
  // `export skills`, if it is the one the line names, and its own name
  // otherwise, since the definition doesn't say where a command is.
  private nameOf(command: Command): string {
    const { path, target } = this.getSelection();
    return target === command ? path.join(' ') : command.name;
  }

  // The function that writes help text: as a log message when the help is
  // shown because of a mistake, as normal output otherwise.
  private writerFor(afterMistake: boolean): OutputFunction {
    return afterMistake
      ? (...args) => {
          this.console.writeLog(...args);
        }
      : (...args) => {
          this.console.write(...args);
        };
  }

  // Writes the help line of one parameter, an argument or an option.
  private displayParameter(param: Argument | Option, write: OutputFunction): void {
    const directives = param.directives.join(', ').padEnd(30);
    const values = param.values ? ` Possible values: ${param.values.join(', ')}` : '';
    write(`  <command>${directives}</command> ${param.description}${values}`);
  }

  // Writes a list of options under a section title.
  private displayOptions(options: Option[], title: string, write: OutputFunction): void {
    if (options.length === 0) {
      return;
    }

    write(`<highlight>${title}</highlight>`);
    for (const option of options) {
      this.displayParameter(option, write);
    }
    write('');
  }

  /**
   * Parses global options from command line
   * @returns Parsed global options or null if validation fails
   */
  public getGlobalOptions(): Parameters | null {
    try {
      const parameters: Parameters = {};
      const globalArgs = this.getParsingArgs();

      // Parse global options only
      for (const option of this.program.options) {
        this.parseParameter(option, parameters, false, globalArgs);
      }

      return parameters;
    } catch {
      // Return null for backward compatibility
      return null;
    }
  }

  /**
   * Parses command-line arguments and returns parameter values
   * @param command The command to parse parameters for
   * @returns Parsed parameters or null if validation fails
   */
  public getParameters(command: Command): Parameters | null {
    try {
      const parameters: Parameters = {};
      const commandArgs = this.getParsingArgs();

      // Parse required arguments
      if (command.arguments) {
        for (const arg of command.arguments) {
          this.parseParameter(arg, parameters, true, commandArgs);
        }
      }

      // Parse command-specific options only
      if (command.options) {
        for (const option of command.options) {
          this.parseParameter(option, parameters, false, commandArgs);
        }
      }

      return parameters;
    } catch {
      // Return null for backward compatibility
      return null;
    }
  }

  // Parses one parameter, an argument or an option, from the command line
  // into `parameters`. Throws ParameterError if a required parameter is
  // missing or its value is not valid.
  private parseParameter(param: Argument | Option, parameters: Parameters, required: boolean, args: string[]): void {
    const { directive, index } = this.findDirective(param.directives, args);

    if (!directive) {
      if (required) {
        throw new ParameterError(`Missing required argument: ${param.name}`);
      }
      // Use default value if option not specified
      parameters[param.name] = (param as Option).default;
      return;
    }

    // Parse the value based on parameter type
    const value = this.parseParameterValue(param, directive, index, args);
    parameters[param.name] = value;
  }

  // The first of the directives that appears in the argument list, and its
  // index, or nulls if none appears.
  private findDirective(directives: string[], args: string[]): { directive: string | null; index: number } {
    for (const directive of directives) {
      const index = args.indexOf(directive);
      if (index !== -1) {
        // Check for duplicate usage
        const lastIndex = args.lastIndexOf(directive);
        if (lastIndex !== index) {
          throw new ParameterError(`Directive '${directive}' specified multiple times`);
        }
        return { directive, index };
      }
    }

    return { directive: null, index: -1 };
  }

  // The value of a parameter whose directive was found at `index` in the
  // arguments, parsed according to the parameter's type. Throws
  // ParameterError if the value is not valid.
  private parseParameterValue(param: Argument | Option, directive: string, index: number, args: string[]): unknown {
    switch (param.type) {
      case ParameterType.SWITCH:
        return true;

      case ParameterType.VALUE: {
        const value = args[index + 1];
        if (value === undefined) {
          throw new ParameterError(`Directive '${directive}' requires a value`);
        }
        // Check if the next argument looks like a directive (starts with -)
        if (value.startsWith('-')) {
          throw new ParameterError(`Directive '${directive}' requires a value, got '${value}'`);
        }
        // Reject empty string values
        if (value === '') {
          throw new ParameterError(`Directive '${directive}' requires a non-empty value`);
        }
        return value;
      }

      case ParameterType.ENUM: {
        const value = args[index + 1];
        if (value === undefined) {
          throw new ParameterError(`Directive '${directive}' requires a value`);
        }

        if (!param.values || param.values.length === 0) {
          throw new ParameterError(`No valid values defined for '${param.name}'`);
        }

        if (!param.values.includes(value)) {
          const validValues = param.values.join(', ');
          throw new ParameterError(`Invalid value '${value}' for '${directive}'. Valid values: ${validValues}`);
        }

        return value;
      }

      default:
        throw new ParameterError(`Unknown parameter type: ${String(param.type)}`);
    }
  }

  // The argument list that options and arguments are read from: the line
  // without the words that name the command or the group.
  private getParsingArgs(): string[] {
    return this.args.slice(this.getSelection().path.length);
  }
}

/**
 * The global options of every program that the runner answers the line of,
 * as the `tessere` command has them (CLI-013): `-q` and `--quiet`, `-c` and
 * `--nocolor`, `-v` and `--version`, and `-h` and `--help`, in that order.
 * A program gives them first, before options of its own.
 *
 * @param subject What `--version` shows the name and version of, such as
 *   `the distribution`.
 */
export function standardOptions(subject: string): Option[] {
  return [
    {
      name: 'quiet',
      description: 'Only show errors',
      type: ParameterType.SWITCH,
      directives: ['-q', '--quiet'],
      example: '--quiet',
      default: false,
    },
    {
      name: 'nocolor',
      description: 'Do not use colors',
      type: ParameterType.SWITCH,
      directives: ['-c', '--nocolor'],
      example: '--nocolor',
      default: false,
    },
    {
      name: 'version',
      description: `Show the name and version of ${subject}`,
      type: ParameterType.SWITCH,
      directives: ['-v', '--version'],
      example: '--version',
      default: false,
    },
    {
      name: 'help',
      description: 'Show this help',
      type: ParameterType.SWITCH,
      directives: ['-h', '--help'],
      example: '--help',
      default: false,
    },
  ];
}

// The directives of `--version` and `--help`, as `standardOptions` gives them.
const ANSWERS = new Set(
  standardOptions('')
    .filter(({ name }) => name === 'version' || name === 'help')
    .flatMap(({ directives }) => directives),
);

/**
 * Whether `runProgram` answers a line without running a command, whatever
 * the program, as long as it has the options of `standardOptions` and no
 * command or group named as one of their directives (CLI-016): an empty
 * line, and one that has an item that is a directive of `--version` or
 * `--help`, such as `greet --help` or `-v`. Such a line gives the help or
 * the version, or, given twice, a mistake, so that a program can answer it
 * without what its commands need.
 */
export function answersWithoutCommand(args: readonly string[]): boolean {
  return args.length === 0 || args.some((item) => ANSWERS.has(item));
}

/** A command line that names a command, with what it gives, read. */
export type CommandLine = {
  /** The command the line names. */
  readonly command: Command;
  /**
   * The names of the groups it is in and its own, such as `['export', 'skills']`,
   * as the definition writes them: two groups may each have a command of the
   * same name (CLI-015).
   */
  readonly path: readonly string[];
  /** Its arguments and its options, by name. */
  readonly parameters: Parameters;
  /** The program's global options, by name. */
  readonly globals: Parameters;
  /** The console the line is answered on, quiet and colored as the global options say. */
  readonly console: Console;
};

export type RunOptions = {
  /**
   * Makes the console that the line is answered on, from the global options,
   * or null when the line gives them wrong. Defaults to the process's
   * console, quiet with `--quiet`, and without color with `--nocolor`.
   */
  console?: (globals: Parameters | null) => Console;
  /**
   * Told of a line that can't be read, before its help is written: the
   * command it names, or null for a command the program, or the group it
   * names, doesn't have.
   */
  rejected?: (command: Command | null) => void;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Answers a command line of a program, as the `tessere` command answers its
 * own, and resolves with the exit code (CLI-012):
 *
 * - `--version` writes the program's title and version, and gives 0;
 * - a line without arguments writes the program's help to stdout, and gives 0,
 *   and one that only names a group, the group's (CLI-015);
 * - `--help` writes the help of what the line names, the program, a group or a
 *   command, to stdout, and gives 0;
 * - a command the program, or the group the line names, doesn't have writes
 *   the help of the program, or of the group, to stderr, after the error, and
 *   gives 1;
 * - arguments or options that can't be read write the command's help to
 *   stderr, after the error, and give 1;
 * - otherwise, it runs the command with `run`, and gives its exit code. An
 *   error it throws is written to stderr, and gives 1.
 *
 * The global options are those whose names are `quiet`, `nocolor`, `version`
 * and `help`, as `standardOptions` gives them. It never calls `run` for a
 * line that `answersWithoutCommand` holds (CLI-016).
 */
export async function runProgram(
  program: Program,
  args: readonly string[],
  run: (line: CommandLine) => Promise<number>,
  options: RunOptions = {},
): Promise<number> {
  const interpreter = new Interpreter(program, [...args]);
  const globals = interpreter.getGlobalOptions();
  const output = options.console?.(globals) ?? new Console(globals?.quiet === true, globals?.nocolor !== true);
  interpreter.setConsole(output);

  if (globals?.version === true) {
    output.write(`${program.title} ${program.version}`);
    return 0;
  }
  if (!interpreter.init()) {
    return 0;
  }
  if (globals?.help === true) {
    interpreter.displayHelp();
    return 0;
  }
  const { path, unknown } = interpreter.getSelection();
  const command = interpreter.getCommand();
  if (command === null) {
    options.rejected?.(null);
    interpreter.displayHelp(unknown);
    return 1;
  }
  const parameters = interpreter.getParameters(command);
  if (globals === null || parameters === null) {
    options.rejected?.(command);
    interpreter.displayCommandHelp(command);
    return 1;
  }
  try {
    return await run({ command, path, parameters, globals, console: output });
  } catch (error) {
    output.writeError(messageOf(error));
    return 1;
  }
}
