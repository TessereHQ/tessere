import OpenAI from 'openai';
import type { ClientOptions } from 'openai';
import type { ResponseCreateAndStreamParams } from 'openai/lib/responses/ResponseStream';
import type { Config, IEventEmitter, ITelemetry, SourceLocation } from '@tessere/core';
import { AbstractModel, outputInstruction, parseJson, toStrict, toStructuredOutput } from '@tessere/agent';
import type { AssistantMessage, ModelEvent, ModelMessage, ModelReply, ModelRequest, ModelStop } from '@tessere/agent';

/** The provider name a reply's own form carries, so that only this model type replays it. */
export const PROVIDER = 'openai';

/** What `effort` can be: how much the model reasons before it answers. */
export type OpenAIEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** An `OpenAIModel`'s `Config` (MDL-020). */
export type OpenAIModelConfig = Config & {
  apiKey: string;
  /** The model's id at OpenAI. */
  model: string;
  /** The organization the calls are billed to. Undefined for the key's own. */
  organization?: string;
  /** Undefined for the model's own default. */
  effort?: OpenAIEffort;
  /** The most tokens one reply may have. 16000 if not given. */
  maxTokens?: number;
  /**
   * The longest silence, in milliseconds, before the reply begins and within
   * it, after which a try fails. 120000 if not given.
   */
  timeout?: number;
  /** How many times a call that fails for a passing reason is tried again. 2 if not given. */
  retryCount?: number;
  /** Another address for the API, such as a gateway. Undefined for OpenAI's. */
  baseUrl?: string;
  /** Whether the final answer is asked for as structured output. True if not given. */
  structuredOutput?: boolean;
};

type InputItem = OpenAI.Responses.ResponseInputItem;

// The whole conversation as the Responses API takes it: Tessere keeps the
// conversation, so it is sent on every turn rather than referred to by the
// last response's id. A reply this model type made goes back as the items it
// gave, with their reasoning; one another model made goes back from its
// neutral parts.
// The output of a response as the API wrote it, to send back as it is
// (MDL-002). The SDK's streaming helper adds parsed forms of its own, such as
// a function call's `parsed_arguments` and a text's `parsed`, which the API
// rejects as input, so they are left out.
function wireOutput(output: readonly OpenAI.Responses.ResponseOutputItem[]): unknown[] {
  return output.map((item) => {
    const { parsed_arguments: _arguments, ...rest } = item as typeof item & { parsed_arguments?: unknown };
    if (rest.type !== 'message') {
      return rest;
    }
    return {
      ...rest,
      content: rest.content.map((part) => {
        const { parsed: _parsed, ...wire } = part as typeof part & { parsed?: unknown };
        return wire;
      }),
    };
  });
}

function inputOf(messages: readonly ModelMessage[]): InputItem[] {
  return messages.flatMap((message): InputItem[] => {
    switch (message.role) {
      case 'user':
        return [{ role: 'user', content: message.text }];
      case 'assistant': {
        if (message.native?.provider === PROVIDER) {
          return message.native.value as InputItem[];
        }
        const items: InputItem[] = message.text === '' ? [] : [{ role: 'assistant', content: message.text }];
        for (const { id, name, input } of message.calls) {
          items.push({ type: 'function_call', call_id: id, name, arguments: JSON.stringify(input) });
        }
        return items;
      }
      case 'tool':
        return message.results.map(({ id, output }) => ({ type: 'function_call_output', call_id: id, output }));
    }
  });
}

/** The requests of one call, and what hears each piece of its reply. */
type Listener = { requests: number; heard: () => void };

// A `fetch` that counts the requests of a call, and tells the call when its
// reply begins and of each piece of it that comes (MDL-024). A response that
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
 * OpenAI models, through the Responses API: the script type `OpenAIModel`,
 * of kind `model` (MDL-020).
 */
export class OpenAIModel extends AbstractModel {
  private readonly client: OpenAI;

  /**
   * @param telemetry The type's `$telemetry`, which records each call in a
   *   span named after the model, such as `OpenAIModel(@claude)` (OBS-003,
   *   OBS-011). Undefined to record nothing.
   * @param source Where the model is written, which its span names
   *   (`$source`).
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly config: OpenAIModelConfig,
    events: IEventEmitter<ModelEvent>,
    telemetry?: ITelemetry,
    source?: SourceLocation,
  ) {
    super(id, description, events, telemetry, source);
    this.client = new OpenAI({
      apiKey: config.apiKey,
      timeout: config.timeout ?? 120_000,
      maxRetries: config.retryCount ?? 2,
      ...(config.organization === undefined ? {} : { organization: config.organization }),
      ...(config.baseUrl === undefined ? {} : { baseURL: config.baseUrl }),
    });
  }

  /** Its type as scripts write it (CORE-001), which names its spans and the debug frame of a prompt step's calls. */
  getType(): string {
    return 'OpenAIModel';
  }

  getModel(): string {
    return this.config.model;
  }

  getProvider(): string {
    return 'openai';
  }

  getConfig(): OpenAIModelConfig {
    return this.config;
  }

  protected async call(request: ModelRequest): Promise<ModelReply> {
    const { output, tools } = request;
    const structured = output !== undefined && this.config.structuredOutput !== false;
    const instructions =
      output !== undefined && !structured
        ? `${request.instructions}\n\n${outputInstruction(output)}`.trim()
        : request.instructions;

    const params: ResponseCreateAndStreamParams = {
      model: this.config.model,
      input: inputOf(request.messages),
      max_output_tokens: this.config.maxTokens ?? 16_000,
      // Nothing is kept at OpenAI: the reasoning comes back encrypted, to be
      // sent again with the conversation.
      store: false,
      include: ['reasoning.encrypted_content'],
      ...(instructions === '' ? {} : { instructions }),
      ...(this.config.effort === undefined ? {} : { reasoning: { effort: this.config.effort } }),
    };
    if (structured) {
      const strict = toStrict(output);
      params.text = {
        format: { type: 'json_schema', name: 'answer', schema: strict ?? toStructuredOutput(output), strict: !!strict },
      };
    }
    if (tools.length > 0) {
      params.tools = tools.map(({ name, description, inputSchema }) => {
        // Strict mode needs every property required, which a workflow's
        // optional parameters are not; Tessere checks the arguments anyway.
        const strict = toStrict(inputSchema);
        return { type: 'function', name, description, parameters: strict ?? { ...inputSchema }, strict: !!strict };
      });
      params.parallel_tool_calls = request.parallelTools !== false;
    }

    return this.replyOf(await this.streamed(params, request));
  }

  // Streamed, so that a long reply does not run into an HTTP timeout, and so
  // that its text can be passed on as it arrives. The SDK's `timeout` holds
  // only until the reply begins, so the reply is timed here too: a try fails
  // once nothing of it has come for `timeout` milliseconds, as a reply that
  // never began does (MDL-024). What counts is every byte, comments and
  // events the SDK doesn't pass on among them, since a model that reasons long
  // may send nothing else meanwhile. A try that stalls before any of its text
  // was passed on is tried again, while the requests of the call, the SDK's
  // own retries among them, stay within `retryCount`; one whose text the
  // caller has seen in part is not, since that text cannot be taken back.
  private async streamed(
    params: ResponseCreateAndStreamParams,
    request: ModelRequest,
  ): Promise<OpenAI.Responses.Response> {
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
      const stream = client.responses.stream(params, {
        signal: controller.signal,
        maxRetries: retries - call.requests,
      });
      if (onText !== undefined) {
        stream.on('response.output_text.delta', (event) => {
          shown.text ||= event.delta !== '';
          onText(event.delta);
        });
      }
      try {
        return await stream.finalResponse();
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

  private replyOf(response: OpenAI.Responses.Response): ModelReply {
    // The SDK gives a response that failed, or was cancelled, as it gives one
    // that completed, with whatever output had arrived: it is no answer, so
    // the call fails (MDL-005).
    if (response.status === 'failed' || response.status === 'cancelled') {
      throw new Error(response.error?.message ?? `The response ended as ${response.status}`);
    }
    const incomplete =
      response.status === 'incomplete' ? (response.incomplete_details?.reason ?? 'unknown') : undefined;
    // Only a reply cut off by its length or by the content filter is a
    // reply; one stopped for another reason is not an answer either.
    if (incomplete !== undefined && incomplete !== 'max_output_tokens' && incomplete !== 'content_filter') {
      throw new Error(`The response is incomplete: ${incomplete}`);
    }
    let text = '';
    let refused = false;
    const calls: AssistantMessage['calls'][number][] = [];
    for (const item of response.output) {
      if (item.type === 'message') {
        for (const part of item.content) {
          if (part.type === 'output_text') {
            text += part.text;
          } else {
            refused = true;
          }
        }
      } else if (item.type === 'function_call') {
        calls.push({ id: item.call_id, name: item.name, input: parseJson(item.arguments) ?? {} });
      }
    }
    let stop: ModelStop = calls.length > 0 ? 'tool_calls' : 'end';
    if (incomplete === 'content_filter' || (refused && calls.length === 0 && text === '')) {
      stop = 'refusal';
    } else if (incomplete === 'max_output_tokens') {
      stop = 'max_tokens';
    }
    const usage = response.usage;
    return {
      message: { role: 'assistant', text, calls, native: { provider: PROVIDER, value: wireOutput(response.output) } },
      stop,
      usage: {
        input: usage?.input_tokens ?? 0,
        output: usage?.output_tokens ?? 0,
        cached: usage?.input_tokens_details.cached_tokens ?? 0,
      },
    };
  }
}
