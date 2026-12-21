import type {
  BlockSpan,
  IEventEmitter,
  IHistogram,
  ISpan,
  ITelemetry,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import { blockSpan, errorType, NOOP_SPAN, NOOP_TELEMETRY } from '@tessere/core';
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

// The bounds of the buckets OpenTelemetry's conventions for generative AI
// advise: for the duration of a call, in milliseconds here, and for the
// tokens it used.
const DURATION_BUCKETS = [10, 20, 40, 80, 160, 320, 640, 1280, 2560, 5120, 10_240, 20_480, 40_960, 81_920];
const TOKEN_BUCKETS = [
  1, 4, 16, 64, 256, 1024, 4096, 16_384, 65_536, 262_144, 1_048_576, 4_194_304, 16_777_216, 67_108_864,
];

/**
 * A model of kind `model`, such as `AnthropicModel`. It reports each call as
 * an event, with the tokens it used, the same way for every provider, so that
 * a model type implements only the call to its provider.
 */
export abstract class AbstractModel implements IModel {
  private readonly durations: IHistogram;
  private readonly tokens: IHistogram;
  // The name and attributes of its calls' span, built the first time it is
  // called while telemetry is on (OBS-006, OBS-011).
  private named: BlockSpan | undefined;

  /**
   * @param events The type's emitter. Its manifest declares `call.completed`
   *   and `call.failed`.
   * @param telemetry The type's `$telemetry`: a client span for each call,
   *   named after the model as scripts reach it, such as
   *   `AnthropicModel(@claude)`, and the duration of calls and the tokens
   *   they used, as OpenTelemetry's conventions for generative AI name them,
   *   which are still in development (OBS-003, OBS-004, OBS-011). Neither
   *   holds what was said. Undefined to record nothing.
   * @param source Where the model is written, which its span names
   *   (`$source`). Undefined for a model written in code.
   */
  constructor(
    protected readonly id: string,
    protected readonly description: string | undefined,
    private readonly events: IEventEmitter<ModelEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    private readonly source?: SourceLocation,
  ) {
    this.durations = telemetry.histogram('gen_ai.client.operation.duration', {
      description: 'GenAI operation duration',
      duration: true,
      buckets: DURATION_BUCKETS,
    });
    this.tokens = telemetry.histogram('gen_ai.client.token.usage', {
      description: 'Number of input and output tokens used',
      unit: '{token}',
      buckets: TOKEN_BUCKETS,
    });
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  /**
   * Its type as scripts write it, such as `AnthropicModel` (CORE-001), which
   * names its spans and the debug frame of a prompt step's calls of it.
   * `Model` unless the model type gives its own.
   */
  getType(): string {
    return 'Model';
  }

  /** The provider's id of the model, such as `claude-opus-5-5`. */
  abstract getModel(): string;

  /**
   * The provider, as OpenTelemetry's conventions name it in
   * `gen_ai.provider.name`, such as `anthropic`. Undefined if it has no name
   * there.
   */
  getProvider(): string | undefined {
    return undefined;
  }

  // Each call is in a client span, named after the model as scripts reach
  // it, through a reference, such as `AnthropicModel(@claude)`, the child of
  // the agent's run or the prompt step that calls it (OBS-011), with what it
  // was asked of and what it used, but nothing of what was said: neither the
  // prompt nor the answer (OBS-007).
  async generate(request: ModelRequest): Promise<ModelReply> {
    const start = performance.now();
    const model = this.getModel();
    // While telemetry is off, nothing is built for it (OBS-006).
    const on = this.telemetry.enabled;
    const attributes: TelemetryAttributes = on
      ? {
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': this.getProvider(),
          'gen_ai.request.model': model,
        }
      : {};
    let span: ISpan = NOOP_SPAN;
    if (on) {
      this.named ??= blockSpan(this.getType(), this.id, { reference: true, source: this.source });
      span = this.telemetry.startSpan(this.named.name, {
        kind: 'client',
        attributes: { ...this.named.attributes, ...attributes },
      });
    }
    let reply: ModelReply;
    try {
      reply = await span.run(() => this.call(request));
    } catch (error) {
      this.events.emit('call.failed', { model, error: messageOf(error), duration: since(start) });
      span.fail(error);
      span.end();
      if (on) {
        this.durations.record(since(start), { ...attributes, 'error.type': errorType(error) });
      }
      if (error instanceof AgentError) {
        throw error;
      }
      throw new AgentError('MODEL_CALL_FAILED', `The model '${this.id}' could not be called: ${messageOf(error)}`, {
        cause: error,
      });
    }
    const { stop, usage } = reply;
    const duration = since(start);
    this.events.emit('call.completed', { model, stop, tokens: { ...usage }, duration });
    if (on) {
      span.setAttributes({
        'gen_ai.response.finish_reasons': [stop],
        'gen_ai.usage.input_tokens': usage.input,
        'gen_ai.usage.output_tokens': usage.output,
        'gen_ai.usage.cache_read.input_tokens': usage.cached,
      });
      this.durations.record(duration, attributes);
      this.tokens.record(usage.input, { ...attributes, 'gen_ai.token.type': 'input' });
      this.tokens.record(usage.output, { ...attributes, 'gen_ai.token.type': 'output' });
    }
    span.end();
    return reply;
  }

  /** One call to the provider. Errors are reported, and wrapped, by `generate`. */
  protected abstract call(request: ModelRequest): Promise<ModelReply>;
}
