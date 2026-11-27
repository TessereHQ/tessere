import type { ExpressionContext, IResolver, IWorkflow, ProgressOptions } from '@tessere/core';
import { toJsonSchema, withoutProperties } from '@tessere/schema';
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
   */
  constructor(
    private readonly id: string,
    private readonly target: IWorkflow,
    private readonly description: string | undefined,
    private readonly params: IResolver | undefined,
    private readonly progress?: ProgressOptions,
  ) {}

  getId(): string {
    return this.id;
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
   * object, as MCP requires.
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
      ...(result?.type === 'object' ? { outputSchema: toJsonSchema(result, formats) } : {}),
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
