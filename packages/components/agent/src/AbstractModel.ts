import type { IEventEmitter } from '@tessere/core';
import { AgentError } from './Errors';
import type { IModel, ModelReply, ModelRequest } from './Model';

/** The events every model type emits, one for each call (MDL-005). */
export type ModelEvent = 'call.completed' | 'call.failed';

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A model of kind `model`, such as `AnthropicModel`. It reports each call as
 * an event, with the tokens it used, the same way for every provider, so that
 * a model type implements only the call to its provider.
 */
export abstract class AbstractModel implements IModel {
  /**
   * @param events The type's emitter. Its manifest declares `call.completed`
   *   and `call.failed`.
   */
  constructor(
    protected readonly id: string,
    protected readonly description: string | undefined,
    private readonly events: IEventEmitter<ModelEvent>,
  ) {}

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  /** The provider's id of the model, such as `claude-opus-5-5`. */
  abstract getModel(): string;

  async generate(request: ModelRequest): Promise<ModelReply> {
    const start = performance.now();
    let reply: ModelReply;
    try {
      reply = await this.call(request);
    } catch (error) {
      this.events.emit('call.failed', { model: this.getModel(), error: messageOf(error), duration: since(start) });
      if (error instanceof AgentError) {
        throw error;
      }
      throw new AgentError('MODEL_CALL_FAILED', `The model '${this.id}' could not be called: ${messageOf(error)}`, {
        cause: error,
      });
    }
    const { stop, usage } = reply;
    this.events.emit('call.completed', { model: this.getModel(), stop, tokens: { ...usage }, duration: since(start) });
    return reply;
  }

  /** One call to the provider. Errors are reported, and wrapped, by `generate`. */
  protected abstract call(request: ModelRequest): Promise<ModelReply>;
}
