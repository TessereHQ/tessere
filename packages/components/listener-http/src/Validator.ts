import type { ExpressionContext, IResolver, Schema, SchemaFormats, SourceLocation } from '@tessere/core';
import { validateSchema } from '@tessere/schema';
import type { CheckError, HttpRequest, IHttpResponder } from './Http';
import { HttpResponder } from './HttpResponder';
import type { HttpResponderOptions } from './HttpResponder';
import { checkPart } from './Parts';
import type { Place } from './Parts';

/** A part of a validator, as its block gives it: the schema that part of the request must match (DSL-115). */
export type ValidatorPart = { readonly schema: Schema };

/** What a validator says of a request. */
export type ValidatorResult =
  /**
   * The request goes on, as `request`: the request the validator checked,
   * with the values of its parts converted to the types their schemas give,
   * and their defaults.
   */
  | { readonly passed: true; readonly request: HttpRequest }
  /**
   * The validator's responder answers. `errors` is what its parts found
   * wrong, and undefined when it is its condition that doesn't hold.
   */
  | { readonly passed: false; readonly errors: readonly CheckError[] | undefined };

// A part a validator checks: where an error says it is, the key of the
// request that holds it, and its schema.
type Part = { readonly place: Place; readonly key: 'params' | 'query' | 'headers' | 'body'; readonly schema: Schema };

/**
 * What a validator's responder may take: a responder's options without a
 * condition. Its `statusCode` is undefined for 400, and its `body` produces
 * the body from the execution's values and `errors`.
 */
export type ValidatorResponderOptions = Omit<HttpResponderOptions, 'condition'>;

/**
 * The response of a validator to a request that doesn't pass it: the script
 * type `HttpListener/Validator/Responder`. It has no condition, since the
 * validator decides whether it answers.
 */
export class ValidatorResponder extends HttpResponder {
  constructor(options: ValidatorResponderOptions = {}) {
    super({
      id: options.id,
      statusCode: options.statusCode,
      headers: options.headers,
      body: options.body,
      source: options.source,
    });
  }
}

/** What a validator may take besides its responder. It needs a part or a condition. */
export type ValidatorOptions = {
  /** Undefined for a validator written in a handler, which nothing refers to. */
  id?: string | undefined;
  /** The schema of `request.body`. Undefined not to check it, as for the other parts. */
  body?: ValidatorPart | undefined;
  /** The schema of `request.query`. */
  query?: ValidatorPart | undefined;
  /** The schema of `request.headers`, by their lower-case names. Headers it doesn't declare are accepted. */
  headers?: ValidatorPart | undefined;
  /** The schema of `request.params`, the path parameters. */
  path?: ValidatorPart | undefined;
  /**
   * Produces whether the request passes, from the execution's values, with
   * the request as its parts leave it.
   */
  condition?: IResolver | undefined;
  /** The formats of the distribution, besides the built-in ones. */
  formats?: SchemaFormats | undefined;
  /**
   * Where the validator is written, `$source`, at which a failure of its
   * condition is a debug point (DBG-011). Undefined for one written in code.
   */
  source?: SourceLocation | undefined;
};

/**
 * Checks a request before a handler calls anything: the script type
 * `HttpListener/Validator`. It states the shape of parts of the request, a
 * condition the request must meet, or both, and holds the responder that
 * answers a request that doesn't pass.
 */
export class Validator {
  private readonly parts: readonly Part[];

  private readonly id: string | undefined;
  private readonly condition: IResolver | undefined;
  private readonly formats: SchemaFormats | undefined;
  private readonly source: SourceLocation | undefined;

  /**
   * @param responder Answers a request that doesn't pass.
   * @throws Error if it has neither a part nor a condition, has no
   *   responder, or a part's schema is not valid.
   */
  constructor(
    private readonly responder: IHttpResponder,
    options: ValidatorOptions = {},
  ) {
    const { id, body, query, headers, path, condition, formats, source } = options;
    this.id = id;
    this.source = source;
    this.condition = condition;
    this.formats = formats;
    const owner = id === undefined ? 'a validator' : `validator '${id}'`;
    const named = `${owner.charAt(0).toUpperCase()}${owner.slice(1)}`;
    // In the order a request is read, which is the order of its errors.
    const given: [string, Part['place'], Part['key'], ValidatorPart | undefined][] = [
      ['Path', 'path', 'params', path],
      ['Query', 'query', 'query', query],
      ['Headers', 'header', 'headers', headers],
      ['Body', 'body', 'body', body],
    ];
    const parts: Part[] = [];
    for (const [block, place, key, part] of given) {
      if (part === undefined) {
        continue;
      }
      const problems = validateSchema(part.schema, formats);
      if (problems.length > 0) {
        throw new Error(`The ${block} schema of ${owner} is not valid: ${problems.join('; ')}`);
      }
      parts.push({ place, key, schema: part.schema });
    }
    if (parts.length === 0 && condition === undefined) {
      throw new Error(`${named} needs at least one of: Body, Query, Headers, Path, condition`);
    }
    // A script always gives one, which the manifest requires.
    if ((responder as IHttpResponder | undefined) === undefined) {
      throw new Error(`${named} needs a responder`);
    }
    this.parts = parts;
  }

  getId(): string | undefined {
    return this.id;
  }

  /** Where the validator is written. Undefined for one written in code. */
  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /** The responder that answers a request that doesn't pass, with 400 unless it sets a status. */
  getResponder(): IHttpResponder {
    return this.responder;
  }

  /**
   * Checks the request: every part, reporting all their problems, and then,
   * only if the parts pass, the condition, which reads the request as the
   * parts leave it.
   *
   * @param context The execution's values.
   * @param evaluating Called with the condition and what it reads, just
   *   before it is evaluated, so that the validator's span can capture what
   *   it read (OBS-014). Not called when the parts don't pass, nor for a
   *   validator without a condition.
   * @throws Whatever the condition throws: a condition that can't be
   *   evaluated is a mistake in the script, not in the request.
   */
  async check(
    context: ExpressionContext,
    evaluating?: (condition: IResolver, scope: ExpressionContext) => void,
  ): Promise<ValidatorResult> {
    let request = context.request as HttpRequest;
    const errors: CheckError[] = [];
    for (const { place, key, schema } of this.parts) {
      const check = checkPart(place, schema, request[key], this.formats);
      if (check.ok) {
        request = { ...request, [key]: check.value };
      } else {
        errors.push(...check.errors);
      }
    }
    if (errors.length > 0) {
      return { passed: false, errors };
    }
    if (this.condition !== undefined) {
      const scope = { ...context, request };
      evaluating?.(this.condition, scope);
      if (!(await this.condition.resolve(scope))) {
        return { passed: false, errors: undefined };
      }
    }
    return { passed: true, request };
  }
}
