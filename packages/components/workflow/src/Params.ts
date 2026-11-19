import type { Config, IResolver, ParamsProblem, Schema, SchemaFormats, WorkflowRequest } from '@tessere/core';
import { WorkflowParamsError } from '@tessere/core';
import { checkValue, findPath, isGiven, parsePath, validateSchema } from '@tessere/schema';

/**
 * A rule of a `Params` block (WF-045): a condition that parameters of the
 * right shape must also meet, and the error to report when it doesn't hold,
 * whose attributes are the script's own.
 */
export type ParamsRule = {
  readonly id: string;
  /**
   * Paths of parameters, such as `account.number`, that must all be given,
   * present and not null, for the rule to run. Undefined to always run.
   */
  readonly when?: readonly string[] | undefined;
  /** The path of the parameter the rule is about, reported with its error. */
  readonly path?: string | undefined;
  /** Produces whether the rule holds, from `config` and `params`. */
  readonly condition: IResolver;
  readonly error: Readonly<Record<string, unknown>>;
};

/** A `Params` block (WF-002, WF-045): what the parameters must match, and the rules they must meet. */
export type WorkflowParams = {
  readonly schema: Schema;
  readonly rules?: readonly ParamsRule[] | undefined;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Checks a schema given to a workflow, an agent or a step, such as one a
 * library user writes in code (FW-009).
 *
 * @param what What the schema is, for the error, such as
 *   `The Params schema of workflow 'greet'`.
 * @throws Error naming every problem of the schema.
 */
export function assertSchema(schema: Schema, what: string, formats: SchemaFormats | undefined): void {
  const problems = validateSchema(schema, formats);
  if (problems.length > 0) {
    throw new Error(`${what} is not valid: ${problems.join('; ')}`);
  }
}

/**
 * Checks the parameters of a workflow or an agent (WF-002, WF-045): against
 * the schema of its `Params`, with the schema's defaults applied, and then,
 * if they match it, against its rules.
 */
export class ParamsChecker {
  // The keys of the paths each rule's `when` names, by rule.
  private readonly when = new Map<ParamsRule, string[][]>();

  /**
   * @param owner What the parameters are of, such as `workflow 'greet'`.
   * @param params Undefined for one that takes no parameters.
   * @throws Error if the schema is not valid, or a rule's `when` or `path`
   *   doesn't name a parameter.
   */
  constructor(
    private readonly id: string,
    private readonly owner: string,
    private readonly params: WorkflowParams | undefined,
    private readonly formats: SchemaFormats | undefined,
  ) {
    if (params === undefined) {
      return;
    }
    assertSchema(params.schema, `The Params schema of ${owner}`, formats);
    const keysOf = (rule: ParamsRule, path: string): string[] => {
      const keys = parsePath(path);
      if (keys === undefined || !findPath(params.schema, keys).ok) {
        throw new Error(`The rule '${rule.id}' of ${owner} names '${path}', which is not a parameter`);
      }
      return keys;
    };
    for (const rule of params.rules ?? []) {
      this.when.set(
        rule,
        (rule.when ?? []).map((path) => keysOf(rule, path)),
      );
      if (rule.path !== undefined) {
        keysOf(rule, rule.path);
      }
    }
  }

  /** The schema of the parameters. Undefined for none. */
  getSchema(): Schema | undefined {
    return this.params?.schema;
  }

  /**
   * The parameters to run with: as given, with the defaults of `Params`
   * applied. One that takes no parameters takes none, or an empty object,
   * and runs with an empty object.
   *
   * @throws WorkflowParamsError naming the problems the schema finds, or the
   *   errors of the rules that don't hold.
   * @throws Error if a rule's condition can't be evaluated, which is a
   *   mistake in the script.
   */
  async check(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowRequest> {
    if (this.params === undefined) {
      if (request === undefined || request === null || (isRecord(request) && Object.keys(request).length === 0)) {
        return {};
      }
      throw new WorkflowParamsError(this.id, [
        { path: '', code: 'unknown', message: `The ${this.owner.split(' ')[0] ?? 'workflow'} takes no parameters` },
      ]);
    }
    const checked = checkValue(this.params.schema, request, { formats: this.formats, what: 'The parameters' });
    if (!checked.ok) {
      throw new WorkflowParamsError(this.id, checked.problems);
    }
    const params = checked.value as WorkflowRequest;
    const errors: ParamsProblem[] = [];
    for (const rule of this.params.rules ?? []) {
      // A rule runs only when the parameters its `when` names are given.
      if (!(this.when.get(rule) ?? []).every((keys) => isGiven(params, keys))) {
        continue;
      }
      let holds: unknown;
      try {
        holds = await rule.condition.resolve({ config, params });
      } catch (error) {
        throw new Error(`The rule '${rule.id}' of ${this.owner} cannot be evaluated: ${messageOf(error)}`, {
          cause: error,
        });
      }
      if (!holds) {
        errors.push({
          rule: rule.id,
          ...(rule.path === undefined ? {} : { path: rule.path }),
          error: structuredClone(rule.error),
        });
      }
    }
    if (errors.length > 0) {
      throw new WorkflowParamsError(this.id, errors);
    }
    return params;
  }
}
