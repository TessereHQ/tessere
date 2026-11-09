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

/**
 * Base type for CLI parameters (arguments and options)
 */
interface BaseParameter {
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
}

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
 * Represents a CLI command with its arguments and options
 */
export interface Command {
  /** Command name (e.g., 'server') */
  name: string;
  /** Human-readable description */
  description: string;
  /** Required arguments */
  arguments?: Argument[];
  /** Optional parameters */
  options?: Option[];
}

/**
 * Represents the entire CLI program configuration
 */
export interface Program {
  /** Application title */
  title: string;
  /** Version string */
  version: string;
  /** Executable name */
  name: string;
  /** Global options available to all commands */
  options: Option[];
  /** Available commands */
  commands: Command[];
}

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

  constructor(
    program: Program,
    argsOrConsole?: string[] | Console,
    consoleOrArgs?: Console | string[],
  ) {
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
      this.console = isConsoleCandidate(consoleOrArgs)
        ? consoleOrArgs
        : new Console();
      return;
    }

    if (isConsoleCandidate(argsOrConsole)) {
      this.console = argsOrConsole;
      this.args = Array.isArray(consoleOrArgs)
        ? consoleOrArgs
        : process.argv.slice(2);
      return;
    }

    this.console = new Console();
    this.args = process.argv.slice(2);
  }

  /**
   * Initializes the interpreter and displays help if no arguments provided
   * @returns true if initialization successful, false otherwise
   */
  public init(): boolean {
    if (!this.args.length) {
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
   * Finds and returns the command matching the first argument
   * @returns The matching command or null if not found
   */
  public getCommand(): Command | null {
    const commandName = this.args[0]?.trim().toLowerCase();

    if (!commandName) {
      return null;
    }

    return (
      this.program.commands.find(
        (cmd) => cmd.name.trim().toLowerCase() === commandName,
      ) ?? null
    );
  }

  /**
   * Gets the banner string with title and version
   * @returns Formatted banner string
   */
  public getBanner(): string {
    return `<command>${this.program.title}</command> version <highlight>${this.program.version}</highlight>\n`;
  }

  /**
   * Displays general help information
   * @param command Optional command name that was not found
   */
  public displayHelp(command?: string): void {
    // Help that was asked for is the result of the command; help shown because
    // of a mistake is not, so it must stay out of stdout (CLI-008).
    const write = this.writerFor(command !== undefined && command !== '');

    write(this.getBanner());

    if (command) {
      this.console.writeError(`<error>Unknown command: '${command}'</error>\n`);
    }

    write(
      `<highlight>Usage:</highlight>\n  ${this.program.name} <command> [arguments] [options]\n`,
    );

    write('<highlight>Available commands:</highlight>');
    for (const cmd of this.program.commands) {
      write(`  <command>${cmd.name.padEnd(30)}</command> ${cmd.description}`);
    }
    write('');

    this.displayOptions(this.program.options, 'Global options:', write);
  }

  /**
   * Displays help for a specific command
   * @param command The command to display help for
   */
  public displayCommandHelp(command: Command): void {
    const write = this.writerFor(true);

    write(this.getBanner());

    this.console.writeError(
      `<error>Missing or invalid arguments for command: ${command.name}</error>\n`,
    );

    // Display example usage
    if (command.arguments && command.arguments.length > 0) {
      write('<highlight>Example:</highlight>');
      const exampleArgs = command.arguments.map((arg) => arg.example).join(' ');
      write(`  ${command.name} ${exampleArgs}`);
      write('');
    }

    write(
      `<highlight>Usage:</highlight>\n  ${this.program.name} ${command.name} [arguments] [options]\n`,
    );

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

  /**
   * Returns the function that writes help text
   * @param afterMistake Whether the help is shown because of a mistake
   */
  private writerFor(afterMistake: boolean): OutputFunction {
    return afterMistake
      ? (...args) => {
          this.console.writeLog(...args);
        }
      : (...args) => {
          this.console.write(...args);
        };
  }

  /**
   * Helper method to display a single parameter (argument or option)
   * @param param The parameter to display
   * @param write Where to write it
   */
  private displayParameter(
    param: Argument | Option,
    write: OutputFunction,
  ): void {
    const directives = param.directives.join(', ').padEnd(30);
    const values = param.values
      ? ` Possible values: ${param.values.join(', ')}`
      : '';
    write(`  <command>${directives}</command> ${param.description}${values}`);
  }

  /**
   * Helper method to display a list of options
   * @param options Options to display
   * @param title Section title
   * @param write Where to write it
   */
  private displayOptions(
    options: Option[],
    title: string,
    write: OutputFunction,
  ): void {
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
      const globalArgs = this.getGlobalParsingArgs();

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
      const commandArgs = this.getCommandParsingArgs(command);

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

  /**
   * Parses a single parameter (argument or option) from command line
   * @param param Parameter definition
   * @param parameters Object to populate with parsed values
   * @param required Whether this parameter is required
   * @throws ParameterError if validation fails
   */
  private parseParameter(
    param: Argument | Option,
    parameters: Parameters,
    required: boolean,
    args: string[],
  ): void {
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

  /**
   * Finds the first occurrence of any directive in the argument list
   * @param directives List of possible directives
   * @returns Object containing the found directive and its index, or null values if not found
   */
  private findDirective(
    directives: string[],
    args: string[],
  ): { directive: string | null; index: number } {
    for (const directive of directives) {
      const index = args.indexOf(directive);
      if (index !== -1) {
        // Check for duplicate usage
        const lastIndex = args.lastIndexOf(directive);
        if (lastIndex !== index) {
          throw new ParameterError(
            `Directive '${directive}' specified multiple times`,
          );
        }
        return { directive, index };
      }
    }

    return { directive: null, index: -1 };
  }

  /**
   * Parses a parameter value based on its type
   * @param param The parameter definition (Argument or Option)
   * @param directive The directive that was found
   * @param index The index of the directive in args
   * @returns The parsed value
   * @throws ParameterError if validation fails
   */
  private parseParameterValue(
    param: Argument | Option,
    directive: string,
    index: number,
    args: string[],
  ): unknown {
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
          throw new ParameterError(
            `Directive '${directive}' requires a value, got '${value}'`,
          );
        }
        // Reject empty string values
        if (value === '') {
          throw new ParameterError(
            `Directive '${directive}' requires a non-empty value`,
          );
        }
        return value;
      }

      case ParameterType.ENUM: {
        const value = args[index + 1];
        if (value === undefined) {
          throw new ParameterError(`Directive '${directive}' requires a value`);
        }

        if (!param.values || param.values.length === 0) {
          throw new ParameterError(
            `No valid values defined for '${param.name}'`,
          );
        }

        if (!param.values.includes(value)) {
          const validValues = param.values.join(', ');
          throw new ParameterError(
            `Invalid value '${value}' for '${directive}'. Valid values: ${validValues}`,
          );
        }

        return value;
      }

      default:
        throw new ParameterError(
          `Unknown parameter type: ${String(param.type)}`,
        );
    }
  }

  /**
   * Returns the argument list used for global-option parsing.
   * If the first token is a command, it is excluded so globals are independent from command resolution.
   */
  private getGlobalParsingArgs(): string[] {
    const command = this.getCommand();
    if (!command) {
      return this.args;
    }

    const firstArg = this.args[0]?.trim().toLowerCase();
    if (firstArg === command.name.trim().toLowerCase()) {
      return this.args.slice(1);
    }

    return this.args;
  }

  /**
   * Returns the argument list used for command parsing.
   * If the first token is the command name, it is excluded from command parameter parsing.
   */
  private getCommandParsingArgs(command: Command): string[] {
    const firstArg = this.args[0]?.trim().toLowerCase();
    if (firstArg === command.name.trim().toLowerCase()) {
      return this.args.slice(1);
    }

    return this.args;
  }
}
