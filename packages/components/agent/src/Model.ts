import type { JsonSchema } from '@tessere/schema';

/** A tool the model asks to call, with the arguments it chose. */
export type ToolCallPart = {
  /** The provider's id for the call, which its result answers. */
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
};

/** The result of one tool call, which goes back to the model. */
export type ToolResultPart = {
  /** The id of the call it answers. */
  readonly id: string;
  /** The result as text, such as JSON, or what went wrong. */
  readonly output: string;
  readonly isError: boolean;
};

/**
 * A model's own form of a reply, kept so that it goes back unchanged on the
 * next turn, such as Claude's thinking blocks or OpenAI's reasoning items. It
 * names the provider that made it, so that another provider's model uses the
 * neutral parts instead.
 */
export type NativeReply = { readonly provider: string; readonly value: unknown };

/**
 * One message of a conversation with a model. The conversation is only ever
 * added to, so that providers can cache its beginning.
 */
export type ModelMessage =
  | { readonly role: 'user'; readonly text: string }
  | {
      readonly role: 'assistant';
      readonly text: string;
      readonly calls: readonly ToolCallPart[];
      readonly native?: NativeReply | undefined;
    }
  /** The results of all the tool calls of one turn, together. */
  | { readonly role: 'tool'; readonly results: readonly ToolResultPart[] };

/** A model's reply: always an assistant message. */
export type AssistantMessage = Extract<ModelMessage, { role: 'assistant' }>;

/** A tool, as a model sees it. */
export type ToolDefinition = {
  /** Letters, digits, `_` and `-`, at most 64 characters, as providers allow. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
};

/** One turn of a conversation, as an agent or a prompt step asks for it. */
export type ModelRequest = {
  /** The system prompt: the same on every turn, so that it can be cached. */
  readonly instructions: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ToolDefinition[];
  /** The shape of the final answer, which the model gives as JSON. Undefined for text. */
  readonly output?: JsonSchema | undefined;
  /** Whether the model may call several tools in one turn. True if not given. */
  readonly parallelTools?: boolean | undefined;
  /** Ends the call when the agent's run is out of time, or cancelled. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Called with the text of the reply as it arrives, for a client that
   * follows the run. Thinking and reasoning are not text.
   */
  readonly onText?: ((delta: string) => void) | undefined;
};

/**
 * Why a reply ended: the model answered, asked for tools, was cut off at its
 * maximum number of tokens, or declined.
 */
export type ModelStop = 'end' | 'tool_calls' | 'max_tokens' | 'refusal';

/** The tokens one call used: what it read, of which `cached` from the provider's cache, and what it wrote. */
export type ModelUsage = { readonly input: number; readonly output: number; readonly cached: number };

/** What one turn gave. */
export type ModelReply = {
  readonly message: AssistantMessage;
  readonly stop: ModelStop;
  readonly usage: ModelUsage;
};

/**
 * What agents and prompt steps need of a model: one turn of a conversation.
 * Every type of kind `model`, such as `AnthropicModel`, implements it. Core
 * defines no interface for the kind, since it belongs to the component that
 * uses it (CORE-019).
 */
export interface IModel {
  getId(): string;
  /**
   * Its type as scripts write it, such as `AnthropicModel` (CORE-001), which
   * names the debug frame of a prompt step's calls of it, as
   * `AnthropicModel(@claude)`, and an `AbstractModel`'s spans. Undefined for
   * `Model`.
   */
  getType?(): string;
  /** @throws AgentError with the code `MODEL_CALL_FAILED` if the provider cannot be reached, or rejects the call. */
  generate(request: ModelRequest): Promise<ModelReply>;
}
