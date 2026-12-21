import { BedrockRuntimeClient, ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import type {
  BedrockRuntimeClientConfig,
  ContentBlock,
  ConverseStreamCommandInput,
  ConverseStreamOutput,
  Message,
  OutputConfig,
  StopReason,
  SystemContentBlock,
  Tool,
  TokenUsage,
} from '@aws-sdk/client-bedrock-runtime';
import type { Config, IEventEmitter, ITelemetry, SourceLocation } from '@tessere/core';
import { AbstractModel, isOpen, outputInstruction, parseJson, toStrict, toStructuredOutput } from '@tessere/agent';
import type { AssistantMessage, ModelEvent, ModelMessage, ModelReply, ModelRequest, ModelStop } from '@tessere/agent';

/** The provider name a reply's own form carries, so that only this model type replays it. */
export const PROVIDER = 'bedrock';

/** What `effort` can be: how much the model thinks before it answers. */
export type BedrockEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** A `BedrockModel`'s `Config` (MDL-030). */
export type BedrockModelConfig = Config & {
  /** The AWS region, such as `us-east-1`. */
  region: string;
  /** The model's id, an inference profile's id, or an ARN, such as `anthropic.claude-opus-5-5`. */
  model: string;
  /** A Bedrock API key. Without it, AWS credentials sign the calls. */
  apiKey?: string;
  /**
   * With `secretAccessKey`, the credentials that sign the calls, before the
   * environment's `AWS_BEARER_TOKEN_BEDROCK`. Without them, the default AWS
   * credentials. Half a pair is refused.
   */
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  /** Undefined for the model's own default, or for a model without it. */
  effort?: BedrockEffort;
  /** The most tokens one reply may have. 16000 if not given. */
  maxTokens?: number;
  /** Milliseconds one call may wait for the API. 120000 if not given. */
  timeout?: number;
  /** How many times a call that fails for a passing reason is tried again. 2 if not given. */
  retryCount?: number;
  /** Another address for the API, such as a VPC endpoint. Undefined for the region's own. */
  baseUrl?: string;
  /** Whether the final answer is asked for as structured output. True if not given. */
  structuredOutput?: boolean;
  /** Whether the instructions and the conversation are marked for caching. True if not given. */
  promptCaching?: boolean;
};

const CACHE_POINT = { cachePoint: { type: 'default' } } as const;

// The conversation as the Converse API takes it. A reply this model type made
// goes back as the content blocks it gave, with their reasoning, unchanged;
// one another model made goes back from its neutral parts. The results of a
// turn's tools go back together, in one user message.
function messagesOf(messages: readonly ModelMessage[]): Message[] {
  return messages.map((message): Message => {
    switch (message.role) {
      case 'user':
        return { role: 'user', content: [{ text: message.text }] };
      case 'assistant': {
        if (message.native?.provider === PROVIDER) {
          return { role: 'assistant', content: message.native.value as ContentBlock[] };
        }
        const content: ContentBlock[] = message.text === '' ? [] : [{ text: message.text }];
        for (const { id, name, input } of message.calls) {
          content.push({
            toolUse: { toolUseId: id, name, input: input as ContentBlock.ToolUseMember['toolUse']['input'] },
          });
        }
        return { role: 'assistant', content };
      }
      case 'tool':
        return {
          role: 'user',
          // Only some models take a result's status, so it is sent only for errors.
          content: message.results.map(({ id, output, isError }) => ({
            toolResult: { toolUseId: id, content: [{ text: output }], ...(isError ? { status: 'error' } : {}) },
          })),
        };
    }
  });
}

// The conversation with a cache point after its last message, so that the
// next turn reads what came before from the cache.
function withCachePoint(messages: Message[]): Message[] {
  const last = messages.at(-1);
  if (last === undefined) {
    return messages;
  }
  return [...messages.slice(0, -1), { ...last, content: [...(last.content ?? []), CACHE_POINT] }];
}

function stopOf(reason: StopReason | undefined, calls: number): ModelStop {
  switch (reason) {
    case 'content_filtered':
    case 'guardrail_intervened':
      return 'refusal';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max_tokens';
    // A malformed answer or tool call is checked like any other (AGT-005, AGT-013).
    case 'end_turn':
    case 'stop_sequence':
    case 'tool_use':
    case 'malformed_model_output':
    case 'malformed_tool_use':
    case undefined:
      break;
  }
  // As for a reason newer than this SDK.
  return calls > 0 ? 'tool_calls' : 'end';
}

// One content block of a reply, as its stream builds it.
type Part =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; input: string }
  | { kind: 'reasoning'; text: string; signature?: string }
  | { kind: 'redacted'; data: Uint8Array };

function blockOf(part: Part): ContentBlock {
  switch (part.kind) {
    case 'text':
      return { text: part.text };
    case 'tool':
      return {
        toolUse: { toolUseId: part.id, name: part.name, input: (parseJson(part.input) ?? {}) as Record<string, never> },
      };
    case 'reasoning':
      return {
        reasoningContent: {
          reasoningText: { text: part.text, ...(part.signature === undefined ? {} : { signature: part.signature }) },
        },
      };
    case 'redacted':
      return { reasoningContent: { redactedContent: part.data } };
  }
}

/**
 * Models on Amazon Bedrock, such as Claude, Amazon Nova or Llama, through the
 * Converse API: the script type `BedrockModel`, of kind `model` (MDL-030).
 * Each call streams its reply, so that a large `maxTokens` does not time out.
 */
export class BedrockModel extends AbstractModel {
  private readonly client: BedrockRuntimeClient;

  /**
   * @param telemetry The type's `$telemetry`, which records each call in a
   *   span named after the model, such as `BedrockModel(@claude)` (OBS-003,
   *   OBS-011). Undefined to record nothing.
   * @param source Where the model is written, which its span names
   *   (`$source`).
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly config: BedrockModelConfig,
    events: IEventEmitter<ModelEvent>,
    telemetry?: ITelemetry,
    source?: SourceLocation,
  ) {
    super(id, description, events, telemetry, source);
    const { apiKey, accessKeyId, secretAccessKey, sessionToken } = config;
    if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
      throw new Error(`The model '${id}' needs both accessKeyId and secretAccessKey, or neither`);
    }
    let auth: Partial<BedrockRuntimeClientConfig> = {};
    if (apiKey !== undefined) {
      auth = { token: { token: apiKey }, authSchemePreference: ['httpBearerAuth'] };
    } else if (accessKeyId !== undefined && secretAccessKey !== undefined) {
      // SigV4 goes first, since the SDK otherwise prefers the bearer token
      // that AWS_BEARER_TOKEN_BEDROCK gives. The SDK matches the part of a
      // scheme's id after '#', so 'sigv4' rather than 'aws.auth#sigv4'.
      auth = {
        credentials: { accessKeyId, secretAccessKey, ...(sessionToken === undefined ? {} : { sessionToken }) },
        authSchemePreference: ['sigv4'],
      };
    }
    this.client = new BedrockRuntimeClient({
      region: config.region,
      maxAttempts: (config.retryCount ?? 2) + 1,
      requestHandler: { requestTimeout: config.timeout ?? 120_000 },
      ...(config.baseUrl === undefined ? {} : { endpoint: config.baseUrl }),
      ...auth,
    });
  }

  /** Its type as scripts write it (CORE-001), which names its spans and the debug frame of a prompt step's calls. */
  getType(): string {
    return 'BedrockModel';
  }

  getModel(): string {
    return this.config.model;
  }

  getProvider(): string {
    return 'aws.bedrock';
  }

  getConfig(): BedrockModelConfig {
    return this.config;
  }

  protected async call(request: ModelRequest): Promise<ModelReply> {
    const { output, tools } = request;
    // Structured output takes only closed objects, so an answer with a map, or
    // another open object, is asked for in the instructions (MDL-004).
    const structured = output !== undefined && this.config.structuredOutput !== false && !isOpen(output);
    const caching = this.config.promptCaching !== false;
    const instructions =
      output !== undefined && !structured
        ? `${request.instructions}\n\n${outputInstruction(output)}`.trim()
        : request.instructions;

    const outputConfig: OutputConfig = {
      ...(this.config.effort === undefined ? {} : { effort: this.config.effort }),
      ...(structured
        ? {
            textFormat: {
              type: 'json_schema',
              structure: { jsonSchema: { name: 'answer', schema: JSON.stringify(toStructuredOutput(output)) } },
            },
          }
        : {}),
    };
    const messages = messagesOf(request.messages);
    // The tools and the system prompt are the same on every turn, so the cache
    // point after the system prompt covers both; the one after the last
    // message covers the conversation.
    const system: SystemContentBlock[] = instructions === '' ? [] : [{ text: instructions }];
    if (caching && system.length > 0) {
      system.push(CACHE_POINT);
    }
    const input: ConverseStreamCommandInput = {
      modelId: this.config.model,
      messages: caching ? withCachePoint(messages) : messages,
      inferenceConfig: { maxTokens: this.config.maxTokens ?? 16_000 },
      ...(system.length === 0 ? {} : { system }),
      ...(Object.keys(outputConfig).length === 0 ? {} : { outputConfig }),
    };
    if (tools.length > 0) {
      // Without a tool choice, the model chooses (MDL-003). The Converse API
      // has no setting for parallel tool calls, which the agent runs one by
      // one when `parallelTools` is false.
      input.toolConfig = {
        tools: tools.map(({ name, description, inputSchema }): Tool => {
          const strict = toStrict(inputSchema);
          return {
            toolSpec: {
              name,
              description,
              inputSchema: { json: (strict ?? inputSchema) as Record<string, never> },
              ...(strict === undefined ? {} : { strict: true }),
            },
          };
        }),
      };
    }

    const response = await this.client.send(
      new ConverseStreamCommand(input),
      request.signal === undefined ? {} : { abortSignal: request.signal },
    );
    return this.read(response.stream ?? [], request.onText);
  }

  // The reply a stream gives, its text passed on to `onText` as it arrives.
  private async read(
    stream: AsyncIterable<ConverseStreamOutput> | Iterable<ConverseStreamOutput>,
    onText: ((delta: string) => void) | undefined,
  ): Promise<ModelReply> {
    const parts = new Map<number, Part>();
    let reason: StopReason | undefined;
    let usage: TokenUsage | undefined;
    for await (const event of stream) {
      if (event.contentBlockStart?.start?.toolUse !== undefined) {
        const { toolUseId = '', name = '' } = event.contentBlockStart.start.toolUse;
        parts.set(event.contentBlockStart.contentBlockIndex ?? 0, { kind: 'tool', id: toolUseId, name, input: '' });
      } else if (event.contentBlockDelta?.delta !== undefined) {
        const index = event.contentBlockDelta.contentBlockIndex ?? 0;
        const { delta } = event.contentBlockDelta;
        const part = parts.get(index);
        if (delta.text !== undefined) {
          parts.set(index, { kind: 'text', text: (part?.kind === 'text' ? part.text : '') + delta.text });
          onText?.(delta.text);
        } else if (delta.toolUse !== undefined && part?.kind === 'tool') {
          part.input += delta.toolUse.input ?? '';
        } else if (delta.reasoningContent?.redactedContent !== undefined) {
          parts.set(index, { kind: 'redacted', data: delta.reasoningContent.redactedContent });
        } else if (delta.reasoningContent !== undefined) {
          const reasoning = part?.kind === 'reasoning' ? part : { kind: 'reasoning' as const, text: '' };
          reasoning.text += delta.reasoningContent.text ?? '';
          if (delta.reasoningContent.signature !== undefined) {
            reasoning.signature = delta.reasoningContent.signature;
          }
          parts.set(index, reasoning);
        }
      } else if (event.messageStop !== undefined) {
        reason = event.messageStop.stopReason;
      } else if (event.metadata !== undefined) {
        usage = event.metadata.usage;
      }
    }

    const ordered = [...parts.entries()].sort(([a], [b]) => a - b).map(([, part]) => part);
    const content = ordered.map(blockOf);
    const text = ordered.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('');
    const calls = content.flatMap(({ toolUse }) =>
      toolUse === undefined ? [] : [{ id: toolUse.toolUseId ?? '', name: toolUse.name ?? '', input: toolUse.input }],
    );
    const reply: AssistantMessage = { role: 'assistant', text, calls, native: { provider: PROVIDER, value: content } };
    const cached = usage?.cacheReadInputTokens ?? 0;
    return {
      message: reply,
      stop: stopOf(reason, calls.length),
      usage: {
        input: (usage?.inputTokens ?? 0) + cached + (usage?.cacheWriteInputTokens ?? 0),
        output: usage?.outputTokens ?? 0,
        cached,
      },
    };
  }
}
