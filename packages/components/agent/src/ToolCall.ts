import type { ExpressionContext, IResolver, IWorkflow } from '@tessere/core';
import { toJsonSchema, withoutProperties } from '@tessere/schema';
import type { ToolDefinition } from './Model';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One of an agent's tools: the call of a workflow or of another agent, the
 * script types `Agent/Workflow` and `Agent/Agent`, written `Workflow(@id)`
 * and `Agent(@id)` in its `Tools` (AGT-010). It is not the workflow itself.
 */
export class ToolCall {
  /**
   * @param id The id of the workflow or agent, which is the tool's name.
   * @param target The workflow or agent it calls, which the block's id
   *   refers to (`$target`).
   * @param description Replaces the workflow's own description, for the
   *   model. Undefined to keep it.
   * @param params Produces the parameters the script binds, which the model
   *   neither chooses nor sees. Undefined for none.
   */
  constructor(
    private readonly id: string,
    private readonly target: IWorkflow,
    private readonly description: string | undefined,
    private readonly params: IResolver | undefined,
  ) {}

  getId(): string {
    return this.id;
  }

  getTarget(): IWorkflow {
    return this.target;
  }

  /**
   * The parameters the script binds, from the values in scope, such as the
   * agent's `params`. Every key the script writes is bound, also one whose
   * value is `undefined`, such as one read from a parameter the agent was
   * not given: the model neither sees nor gives it (AGT-011).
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

  /**
   * Whether the parameters of what the tool calls are not an object, such as
   * one string. A tool's input is always an object, so the model gives them
   * as its `value`.
   */
  isWrapped(): boolean {
    const { params } = this.target.getSignature();
    return params !== undefined && params.type !== 'object';
  }

  /**
   * The tool as the model sees it, without the parameters the script binds,
   * its input in JSON Schema (SCH-040).
   */
  definition(bound: Readonly<Record<string, unknown>>): ToolDefinition {
    const signature = this.target.getSignature();
    const params = signature.params ?? { type: 'object', properties: [] };
    const input = this.isWrapped()
      ? {
          type: 'object',
          properties: { value: toJsonSchema(params, signature.formats) },
          required: ['value'],
          additionalProperties: false,
        }
      : toJsonSchema(withoutProperties(params, Object.keys(bound)), signature.formats);
    return {
      name: this.id,
      description: this.description ?? signature.description ?? '',
      inputSchema: input,
    };
  }

  /**
   * The parameters to run with: the model's arguments, with those the script
   * binds over them.
   *
   * @throws Error if a parameter the script binds has no value. The tool
   *   cannot be called then: the model's value for it must not be used, and
   *   running without it could give more than the script meant, such as
   *   every customer's orders.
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
