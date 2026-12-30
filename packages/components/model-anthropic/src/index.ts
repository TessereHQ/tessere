import Anthropic from '@anthropic-ai/sdk';
import type { ClientOptions } from '@anthropic-ai/sdk';
import type { Config, IEventEmitter, ITelemetry, SourceLocation } from '@tessere/core';
import { AbstractModel, isOpen, outputInstruction, toStrict, toStructuredOutput } from '@tessere/agent';
import type { AssistantMessage, ModelEvent, ModelMessage, ModelReply, ModelRequest, ModelStop } from '@tessere/agent';

/** The provider name a reply's own form carries, so that only this model type replays it. */
export const PROVIDER = 'anthropic';

/** What `effort` can be: how much the model thinks before it answers. */
export type AnthropicEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** An `AnthropicModel`'s `Config` (MDL-010). */
export type AnthropicModelConfig = Config & {
  apiKey: string;
  /** The model's id, such as `claude-opus-5-5`. */
  model: string;
  /** Undefined for the model's own default. */
  effort?: AnthropicEffort;
  /** The most tokens one reply may have. 16000 if not given. */
  maxTokens?: number;
  /**
   * The longest silence, in milliseconds, before the reply begins and within
   * it, after which a try fails. 120000 if not given.
   */
  timeout?: number;
  /** How many times a call that fails for a passing reason is tried again. 2 if not given. */
  retryCount?: number;
  /** Another address for the API, such as a gateway. Undefined for Anthropic's. */
  baseUrl?: string;
  /** Whether the final answer is asked for as structured output. True if not given. */
  structuredOutput?: boolean;
};

// The conversation as the Messages API takes it. A reply this model type made
// goes back in its own form, with its thinking blocks, unchanged; one another
// model made goes back from its neutral parts. The results of a turn's tools
// go back together, in one user message.
function messagesOf(messages: readonly ModelMessage[]): Anthropic.MessageParam[] {
  return messages.map((message): Anthropic.MessageParam => {
    switch (message.role) {
      case 'user':
        return { role: 'user', content: message.text };
      case 'assistant': {
        if (message.native?.provider === PROVIDER) {
          return { role: 'assistant', content: message.native.value as Anthropic.ContentBlockParam[] };
        }
        const content: Anthropic.ContentBlockParam[] = [];
        if (message.text !== '') {
          content.push({ type: 'text', text: message.text });
        }
        for (const { id, name, input } of message.calls) {
          content.push({ type: 'tool_use', id, name, input });
        }
        return { role: 'assistant', content };
      }
      case 'tool':
        return {
          role: 'user',
          content: message.results.map(({ id, output, isError }) => ({
            type: 'tool_result',
            tool_use_id: id,
            content: output,
            is_error: isError,
          })),
        };
    }
  });
}

function stopOf(message: Anthropic.Message, calls: number): ModelStop {
  switch (message.stop_reason) {
    case 'refusal':
      return 'refusal';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max_tokens';
    // The API says to discard such a reply and to run none of its tool calls,
    // so it is no answer: the call fails (MDL-005).
    case 'schema_enforcement_failed':
      throw new Error("The reply didn't match the schema it was asked for");
    case 'end_turn':
    case 'pause_turn':
    case 'stop_sequence':
    case 'tool_use':
    case null:
      return calls > 0 ? 'tool_calls' : 'end';
  }
}

/** The requests of one call, and what hears each piece of its reply. */
type Listener = { requests: number; heard: () => void };

// A `fetch` that counts the requests of a call, and tells the call when its
// reply begins and of each piece of it that comes (MDL-014). A response that
// is an error isn't timed, since the SDK may wait before it tries again.
function listening(call: Listener): NonNullable<ClientOptions['fetch']> {
  return async (input, init) => {
    call.requests++;
    const response = await fetch(input, init);
    if (!response.ok || response.body === null) {
      return response;
    }
    call.heard();
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, stream) {
          call.heard();
          stream.enqueue(chunk);
        },
      }),
    );
    const timed = new Response(body, response);
    Object.defineProperty(timed, 'url', { value: response.url });
    return timed;
  };
}

/**
 * Claude models, through the Anthropic API: the script type `AnthropicModel`,
 * of kind `model` (MDL-010). Each call streams its reply, so that a large
 * `maxTokens` does not time out, and marks the system prompt for caching.
 */
export class AnthropicModel extends AbstractModel {
  private readonly client: Anthropic;

  /**
   * @param telemetry The type's `$telemetry`, which records each call in a
   *   span named after the model, such as `AnthropicModel(@claude)` (OBS-003,
   *   OBS-011). Undefined to record nothing.
   * @param source Where the model is written, which its span names
   *   (`$source`).
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly config: AnthropicModelConfig,
    events: IEventEmitter<ModelEvent>,
    telemetry?: ITelemetry,
    source?: SourceLocation,
  ) {
    super(id, description, events, telemetry, source);
    // The SDK traces its own calls through OpenTelemetry's global tracer
    // provider, which the engine registers. The model's own span is the
    // call's, as it is for every provider (AGT-041), so the SDK's is off.
    this.client = new Anthropic({
      apiKey: config.apiKey,
      timeout: config.timeout ?? 120_000,
      maxRetries: config.retryCount ?? 2,
      ...(config.baseUrl === undefined ? {} : { baseURL: config.baseUrl }),
      openTelemetry: false,
    });
  }

  /** Its type as scripts write it (CORE-001), which names its spans and the debug frame of a prompt step's calls. */
  getType(): string {
    return 'AnthropicModel';
  }

  getModel(): string {
    return this.config.model;
  }

  getProvider(): string {
    return 'anthropic';
  }

  getConfig(): AnthropicModelConfig {
    return this.config;
  }

  protected async call(request: ModelRequest): Promise<ModelReply> {
    const { output, tools } = request;
    // Structured output takes only closed objects, so an answer with a map, or
    // another open object, is asked for in the instructions (MDL-004).
    const structured = output !== undefined && this.config.structuredOutput !== false && !isOpen(output);
    const instructions =
      output !== undefined && !structured
        ? `${request.instructions}\n\n${outputInstruction(output)}`.trim()
        : request.instructions;

    const outputConfig: Anthropic.OutputConfig = {
      ...(this.config.effort === undefined ? {} : { effort: this.config.effort }),
      ...(structured ? { format: { type: 'json_schema', schema: toStructuredOutput(output) } } : {}),
    };
    const params: Anthropic.MessageStreamParams = {
      model: this.config.model,
      max_tokens: this.config.maxTokens ?? 16_000,
      messages: messagesOf(request.messages),
      // The system prompt and the tools are the same on every turn, so they
      // are cached; automatic caching covers the conversation after them.
      cache_control: { type: 'ephemeral' },
      ...(instructions === ''
        ? {}
        : { system: [{ type: 'text', text: instructions, cache_control: { type: 'ephemeral' } }] }),
      ...(Object.keys(outputConfig).length === 0 ? {} : { output_config: outputConfig }),
    };
    if (tools.length > 0) {
      params.tools = tools.map(({ name, description, inputSchema }) => {
        const strict = toStrict(inputSchema);
        return {
          name,
          description,
          input_schema: (strict ?? inputSchema) as Anthropic.Tool.InputSchema,
          ...(strict === undefined ? {} : { strict: true }),
        };
      });
      // Current models reject forcing a tool, so the model chooses (MDL-003).
      params.tool_choice = { type: 'auto', disable_parallel_tool_use: request.parallelTools === false };
    }

    return this.replyOf(await this.streamed(params, request));
  }

  // The SDK's `timeout` holds only until the reply begins, so the reply is
  // timed here too: a try fails once nothing of it has come for `timeout`
  // milliseconds, as a reply that never began does (MDL-014). What counts is
  // every byte, the pings that the SDK drops among them, since a model that
  // thinks long may send nothing else meanwhile. A try that stalls before any
  // of its text was passed on is tried again, while the requests of the call,
  // the SDK's own retries among them, stay within `retryCount`; one whose text
  // the caller has seen in part is not, since that text cannot be taken back.
  private async streamed(params: Anthropic.MessageStreamParams, request: ModelRequest): Promise<Anthropic.Message> {
    const timeout = this.config.timeout ?? 120_000;
    const retries = this.config.retryCount ?? 2;
    const { onText, signal } = request;
    const call: Listener = { requests: 0, heard: () => undefined };
    const client = this.client.withOptions({ fetch: listening(call) });
    for (;;) {
      const controller = new AbortController();
      const end = () => {
        controller.abort(signal?.reason);
      };
      if (signal?.aborted === true) {
        end();
      }
      signal?.addEventListener('abort', end, { once: true });
      const stalled = new Error(`The reply stalled: nothing of it came for ${timeout} ms`);
      const shown = { text: false };
      let timer: NodeJS.Timeout | undefined;
      call.heard = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          controller.abort(stalled);
        }, timeout);
      };
      const stream = client.messages.stream(params, {
        signal: controller.signal,
        maxRetries: retries - call.requests,
      });
      if (onText !== undefined) {
        stream.on('text', (delta) => {
          shown.text ||= delta !== '';
          onText(delta);
        });
      }
      try {
        return await stream.finalMessage();
      } catch (error) {
        if (controller.signal.reason !== stalled) {
          throw error;
        }
        if (shown.text || call.requests > retries) {
          throw stalled;
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', end);
      }
    }
  }

  private replyOf(message: Anthropic.Message): ModelReply {
    const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
    const calls = message.content.flatMap((block) =>
      block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: block.input }] : [],
    );
    const reply: AssistantMessage = {
      role: 'assistant',
      text,
      calls,
      native: { provider: PROVIDER, value: message.content },
    };
    const { usage } = message;
    const cached = usage.cache_read_input_tokens ?? 0;
    return {
      message: reply,
      stop: stopOf(message, calls.length),
      usage: {
        input: usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0),
        output: usage.output_tokens,
        cached,
      },
    };
  }
}
