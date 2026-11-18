import type { ExpressionContext, IResolver, IWorkflow, JsonSchema, ProgressOptions } from '@tessere/core';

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
   * The parameters the script binds.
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
    return Object.fromEntries(Object.entries(bound).filter(([, value]) => value !== undefined));
  }

  // Whether the parameters of what the tool calls are not an object, such as
  // one string, which a tool's input, always an object, gives as its value.
  private isWrapped(): boolean {
    const { params } = this.target.getSignature();
    return params !== undefined && params.type !== 'object' && !isRecord(params.properties);
  }

  /**
   * The tool as clients see it: its input without the parameters the script
   * binds, and its output when the result is an object, as MCP requires.
   */
  definition(bound: Readonly<Record<string, unknown>>): McpToolDefinition {
    const { description, params, result } = this.target.getSignature();
    let inputSchema: JsonSchema = params ?? { type: 'object', properties: {} };
    if (this.isWrapped()) {
      inputSchema = { type: 'object', properties: { value: params }, required: ['value'] };
    } else if (isRecord(inputSchema.properties)) {
      const keys = Object.keys(bound);
      const properties = Object.fromEntries(
        Object.entries(inputSchema.properties).filter(([key]) => !keys.includes(key)),
      );
      const required = Array.isArray(inputSchema.required)
        ? inputSchema.required.filter((key) => typeof key === 'string' && !keys.includes(key))
        : undefined;
      inputSchema = { ...inputSchema, properties, ...(required === undefined ? {} : { required }) };
    }
    return {
      name: this.id,
      description: this.description ?? description ?? '',
      inputSchema,
      ...(result?.type === 'object' ? { outputSchema: result } : {}),
    };
  }

  /** The parameters to run with: the client's arguments, with those the script binds over them. */
  paramsFor(args: Readonly<Record<string, unknown>>, bound: Readonly<Record<string, unknown>>): unknown {
    return this.isWrapped() ? args.value : { ...args, ...bound };
  }
}
