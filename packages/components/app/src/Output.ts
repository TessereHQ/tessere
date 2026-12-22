import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';

/** What an `Output` block gives. Each resolver is evaluated for each run. */
export type OutputOptions = {
  /** Undefined for an output that nothing refers to. */
  id?: string | undefined;
  /** Undefined to always be written. */
  condition?: IResolver | undefined;
  /** Produces what to write to standard output. */
  stdout?: IResolver | undefined;
  /** Produces what to write to standard error. */
  stderr?: IResolver | undefined;
  /** Undefined for 0, or 1 for an output `failed`. */
  exitCode?: number | undefined;
  /** Where it is written, `$source`, at which it is a debug point. */
  source?: SourceLocation | undefined;
};

/** What an output gives for one run: what to write, and the exit code. */
export type Written = {
  /** Undefined or null to write nothing. */
  readonly stdout: unknown;
  readonly stderr: unknown;
  readonly exitCode: number;
};

/** The id of the output written when a command fails (APP-012). */
export const FAILED = 'failed';

/**
 * What a command writes, and the exit code it gives (APP-010): the script
 * type `App/Output`. A command's outputs are tried in order, and the first
 * whose condition holds is written.
 */
export class Output {
  private readonly id: string | undefined;
  private readonly condition: IResolver | undefined;
  private readonly stdout: IResolver | undefined;
  private readonly stderr: IResolver | undefined;
  private readonly exitCode: number | undefined;
  private readonly source: SourceLocation | undefined;

  /** @throws Error for an exit code that isn't an integer from 0 to 125. */
  constructor(options: OutputOptions = {}) {
    const { exitCode } = options;
    if (exitCode !== undefined && !(Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 125)) {
      throw new Error(`The exit code of an output is an integer from 0 to 125, not ${String(exitCode)}`);
    }
    this.id = options.id;
    this.condition = options.condition;
    this.stdout = options.stdout;
    this.stderr = options.stderr;
    this.exitCode = exitCode;
    this.source = options.source;
  }

  getId(): string | undefined {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /**
   * Its condition, whose reads its span captures under `conditions`
   * (OBS-014). Undefined for one without, which is always written.
   */
  getCondition(): IResolver | undefined {
    return this.condition;
  }

  /** Whether it has a condition, whose result its span gives as `tessere.condition` (OBS-011). */
  hasCondition(): boolean {
    return this.condition !== undefined;
  }

  /** Whether the output is written for the run whose values `context` holds. */
  async matches(context: ExpressionContext): Promise<boolean> {
    return this.condition === undefined ? true : Boolean(await this.condition.resolve(context));
  }

  /**
   * What the output writes for the run whose values `context` holds, and its
   * exit code.
   *
   * @param failed Whether the command failed, whose exit code is 1 unless
   *   the output gives one.
   */
  async write(context: ExpressionContext, failed = false): Promise<Written> {
    const stdout = this.stdout === undefined ? undefined : await this.stdout.resolve(context);
    const stderr = this.stderr === undefined ? undefined : await this.stderr.resolve(context);
    return { stdout, stderr, exitCode: this.exitCode ?? (failed ? 1 : 0) };
  }
}
