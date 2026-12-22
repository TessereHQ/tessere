import type { ExpressionContext, IResolver, IWorkflow, ProgressOptions, SourceLocation } from '@tessere/core';
import { SENSITIVE_MASK } from '@tessere/core';
import { redact, toJsonSchema, withoutProperties } from '@tessere/schema';
import type { JsonSchema } from '@tessere/schema';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A tool, as the MCP listener lists it. */
export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
};

/**
 * One of the listener's tools: the call of a workflow or an agent, the script
 * types `McpListener/Workflow` and `McpListener/Agent`, written
 * `Workflow(@id)` and `Agent(@id)` in its `Tools` (LMCP-003). It is not the
 * workflow itself.
 */
export class McpTool {
  /**
   * @param id The id of the workflow or agent, which is the tool's name.
   * @param target What it calls, which the block's id refers to (`$target`),
   *   for its description and schemas.
   * @param description Replaces the target's description. Undefined to keep it.
   * @param params Produces the parameters the script binds, from `config`,
   *   `request` and `session`. Undefined for none.
   * @param progress What a client that asks for progress is told of the
   *   run. Undefined for nothing.
   * @param source Where the tool is written, which the debug points of its
   *   calls are at (`$source`).
   * @param traced Its `Telemetry`: values, by name, that the span of each of
   *   its calls records as `tessere.telemetry.<name>`, once the call is answered, from
   *   `config`, `request` and `session` (OBS-013). Undefined for none.
   */
  constructor(
    private readonly id: string,
    private readonly target: IWorkflow,
    private readonly description: string | undefined,
    private readonly params: IResolver | undefined,
    private readonly progress?: ProgressOptions,
    private readonly source?: SourceLocation,
    private readonly traced?: Readonly<Record<string, IResolver>>,
  ) {}

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /** The tool's `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.traced;
  }

  /**
   * The type in the name of its debug frames (DBG-011): its type as the
   * script writes it, `Workflow` or `Agent`, as what it calls names itself,
   * which the frame's name gives with its id as a reference,
   * `Workflow(@find-orders)`.
   */
  getDebugType(): string {
    const named = (this.target as Partial<{ getType(): string }>).getType;
    return typeof named === 'function' ? named.call(this.target) : 'Workflow';
  }

  /**
   * A client's arguments, and the parameters they give, as the tool's debug
   * points show them: masked where the target's `Params` mark them
   * `sensitive` (WF-024).
   */
  shownCall(args: Readonly<Record<string, unknown>>, params?: { readonly value: unknown }): Record<string, unknown> {
    const schema = this.target.getSignature().params;
    const shown = this.isWrapped()
      ? { ...args, value: redact(schema, args.value, { mask: SENSITIVE_MASK }) }
      : redact(schema, args, { mask: SENSITIVE_MASK });
    return params === undefined
      ? { arguments: shown }
      : { arguments: shown, params: redact(schema, params.value, { mask: SENSITIVE_MASK }) };
  }

  /** The target's result, as the tool's debug point shows it: masked where its `Result` marks it `sensitive`. */
  shownResult(result: unknown): unknown {
    return redact(this.target.getSignature().result, result, { mask: SENSITIVE_MASK });
  }

  /**
   * A client's arguments, as the span of its call captures them under
   * `prompts`, as `gen_ai.tool.call.arguments` (OBS-014, OBS-015): as the
   * client gave them, without the parameters the script binds, masked where
   * the target's `Params` mark them `sensitive`, and a part of another shape
   * than they expect masked whole, since the client chose it.
   */
  capturedArguments(args: Readonly<Record<string, unknown>>): unknown {
    const schema = this.target.getSignature().params;
    const options = { mask: SENSITIVE_MASK, strict: true };
    return this.isWrapped() && Object.hasOwn(args, 'value')
      ? { ...args, value: redact(schema, args.value, options) }
      : redact(schema, args, options);
  }

  /**
   * The target's result, as the span of its call captures it under
   * `prompts`, as `gen_ai.tool.call.result`: masked where its `Result`
   * marks it `sensitive`, and a part of another shape masked whole.
   */
  capturedResult(result: unknown): unknown {
    return redact(this.target.getSignature().result, result, { mask: SENSITIVE_MASK, strict: true });
  }

  /** What a client that asks for progress is told. Undefined for nothing. */
  getProgress(): ProgressOptions | undefined {
    return this.progress;
  }

  /**
   * The parameters the script binds. Every key the script writes is bound,
   * also one whose value is `undefined`, such as one read from a header the
   * request does not have: a client neither sees nor gives it (LMCP-003).
   *
   * @throws Error if they are not an object.
   */
  async getBound(context: ExpressionContext): Promise<Readonly<Record<string, unknown>>> {
    if (this.params === undefined) {
      return {};
    }
    const bound = await this.params.resolve(context);
    if (!isRecord(bound)) {
      throw new Error(`The params of the tool '${this.id}' must give an object`);
    }
    return bound;
  }

  // Whether the parameters of what the tool calls are not an object, such as
  // one string, which a tool's input, always an object, gives as its value.
  private isWrapped(): boolean {
    const { params } = this.target.getSignature();
    return params !== undefined && params.type !== 'object';
  }

  /**
   * The tool as clients see it, in JSON Schema (SCH-040): its input without
   * the parameters the script binds, and its output when the result is an
   * object, as MCP requires. A nullable object has none: MCP's SDK wraps an
   * output schema that isn't only an object in `result`, which the answers
   * don't have, so that its clients would refuse every one of them.
   */
  definition(bound: Readonly<Record<string, unknown>>): McpToolDefinition {
    const { description, params, result, formats } = this.target.getSignature();
    const inputSchema: JsonSchema =
      params !== undefined && this.isWrapped()
        ? {
            type: 'object',
            properties: { value: toJsonSchema(params, formats) },
            required: ['value'],
            additionalProperties: false,
          }
        : toJsonSchema(withoutProperties(params ?? { type: 'object', properties: [] }, Object.keys(bound)), formats);
    return {
      name: this.id,
      description: this.description ?? description ?? '',
      inputSchema,
      ...(result?.type === 'object' && result.nullable !== true ? { outputSchema: toJsonSchema(result, formats) } : {}),
    };
  }

  /**
   * The parameters to run with: the client's arguments, with those the script
   * binds over them.
   *
   * @throws Error if a parameter the script binds has no value. The tool
   *   cannot be called then: the client's value for it must not be used, and
   *   running without it could give more than the script meant.
   */
  paramsFor(args: Readonly<Record<string, unknown>>, bound: Readonly<Record<string, unknown>>): unknown {
    const unbound = Object.keys(bound).filter((name) => bound[name] === undefined);
    if (unbound.length > 0) {
      const names = unbound.map((name) => `'${name}'`).join(', ');
      throw new Error(`The params of the tool '${this.id}' give no value for ${names}`);
    }
    return this.isWrapped() ? args.value : { ...args, ...bound };
  }
}
