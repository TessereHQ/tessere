import type { SourceLocation } from '@tessere/core';
import { ParameterType } from '@tessere/cli';
import type { Argument as CliArgument, Option as CliOption } from '@tessere/cli';

/** How a parameter is written on the command line (APP-005). */
export type ParameterKind = 'value' | 'switch' | 'enum';

/** What an `Argument` or an `Option` block gives. */
export type ParameterOptions = {
  /** What it is, which the help shows. */
  description?: string | undefined;
  /** Undefined for `value`. */
  type?: ParameterKind | undefined;
  /** Undefined for `--` and its name. */
  directives?: readonly string[] | undefined;
  /** The texts an `enum` takes. */
  values?: readonly string[] | undefined;
  /** Undefined for its first directive and its name, as `--country <country>`. */
  example?: string | undefined;
  /** Where it is written, `$source`. */
  source?: SourceLocation | undefined;
};

export type OptionOptions = ParameterOptions & {
  /** Its value when the line doesn't give it. Undefined for false for a switch, and undefined otherwise. */
  default?: string | boolean | undefined;
};

const TYPES: Readonly<Record<ParameterKind, ParameterType>> = {
  value: ParameterType.VALUE,
  switch: ParameterType.SWITCH,
  enum: ParameterType.ENUM,
};

/**
 * What a command line gives a command (APP-005): an argument, which it must
 * give, or an option, which it may. Its definition is the parameter of the
 * CLI definition that `@tessere/cli` reads the line with (CLI-012).
 */
abstract class Parameter {
  // The parameter of the CLI definition, its defaults filled in; with its
  // default for an option.
  protected readonly cli: CliOption;
  private readonly source: SourceLocation | undefined;

  /**
   * @param fallback The default of an option, already checked. Undefined for
   *   an argument.
   * @throws Error for an `enum` without `values`, or `values` on another type.
   */
  constructor(name: string, options: ParameterOptions, what: 'argument' | 'option', fallback?: { value: unknown }) {
    const kind = options.type ?? 'value';
    const values = options.values ?? [];
    if (kind === 'enum' && values.length === 0) {
      throw new Error(`The ${what} '${name}' is an enum, and needs values`);
    }
    if (kind !== 'enum' && options.values !== undefined) {
      throw new Error(`The ${what} '${name}' is a ${kind}, which takes no values: only an enum does`);
    }
    const directives = [...(options.directives ?? [`--${name}`])];
    const first = directives[0] ?? `--${name}`;
    this.cli = {
      name,
      description: options.description ?? '',
      type: TYPES[kind],
      directives,
      example: options.example ?? (kind === 'switch' ? first : `${first} <${name}>`),
      ...(kind === 'enum' ? { values: [...values] } : {}),
      ...(fallback === undefined ? {} : { default: fallback.value }),
    } as CliOption;
    this.source = options.source;
  }

  getName(): string {
    return this.cli.name;
  }

  getDirectives(): readonly string[] {
    return this.cli.directives;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }
}

/**
 * What a command line must give a command (APP-005): the script type
 * `App/Argument`. A line without it gets the command's help.
 */
export class Argument extends Parameter {
  constructor(name: string, options: ParameterOptions = {}) {
    super(name, options, 'argument');
  }

  /** The argument of the CLI definition. */
  get definition(): CliArgument {
    return this.cli;
  }
}

// The default of an option, checked against its type.
function defaultOf(name: string, options: OptionOptions): { value: unknown } {
  const kind = options.type ?? 'value';
  const value = options.default ?? (kind === 'switch' ? false : undefined);
  if (kind === 'switch' && typeof value !== 'boolean') {
    throw new Error(`The option '${name}' is a switch, whose default is true or false`);
  }
  if (kind !== 'switch' && value !== undefined && typeof value !== 'string') {
    throw new Error(`The option '${name}' is a ${kind}, whose default is text`);
  }
  if (kind === 'enum' && typeof value === 'string' && !(options.values ?? []).includes(value)) {
    throw new Error(`The default of the option '${name}' is not one of its values`);
  }
  return { value };
}

/**
 * What a command line may give (APP-005), with its value when it doesn't:
 * the script type `App/Option`, a command's or the app's.
 */
export class Option extends Parameter {
  /**
   * @throws Error for a default that is not the type's: text for a `value`
   *   or an `enum`, one of its values for an `enum`, and a boolean for a
   *   switch.
   */
  constructor(name: string, options: OptionOptions = {}) {
    super(name, options, 'option', defaultOf(name, options));
  }

  /** The option of the CLI definition. */
  get definition(): CliOption {
    return this.cli;
  }
}
