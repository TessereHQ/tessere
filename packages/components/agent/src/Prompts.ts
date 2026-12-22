import type { ModelMessage, ModelReply, ModelStop, ShownMessages, ToolCallPart, ToolResultPart } from './Model';

// What a model's span captures under `prompts` (OBS-014), in the shapes of
// OpenTelemetry's semantic conventions for generative AI, v1.41.0, which
// `@opentelemetry/semantic-conventions` 1.45 points to: the JSON schemas
// of `gen_ai.system_instructions`, `gen_ai.input.messages` and
// `gen_ai.output.messages`, docs/gen-ai/gen-ai-*.json there. They are in
// development, and so is the kind (OBS-008).

/** A part of a message: text, a tool's call, or a tool's result. */
type Part =
  | { readonly type: 'text'; readonly content: string }
  | { readonly type: 'tool_call'; readonly id: string; readonly name: string; readonly arguments: unknown }
  | { readonly type: 'tool_call_response'; readonly id: string; readonly response: unknown };

/** A message, as the conventions give one. */
type ChatMessage = { readonly role: 'user' | 'assistant' | 'tool'; readonly parts: readonly Part[] };

// Why a reply ended, as the conventions name it.
const FINISH_REASONS: Readonly<Record<ModelStop, string>> = {
  end: 'stop',
  tool_calls: 'tool_call',
  max_tokens: 'length',
  refusal: 'content_filter',
};

/**
 * A tool's output as a value: its JSON parsed, as the conventions ask of an
 * instrumentation that holds a serialized result, else its text.
 */
export function outputValue(output: string): unknown {
  try {
    return JSON.parse(output) as unknown;
  } catch {
    return output;
  }
}

// The parts of an assistant's message: its text, if it has any, then its
// calls. A provider's own form of the reply, such as its reasoning, is left
// out, as the debug points leave it out.
function assistantParts(
  message: Extract<ModelMessage, { role: 'assistant' }>,
  shown: ShownMessages | undefined,
): Part[] {
  const text = shown?.text?.(message) ?? message.text;
  return [
    ...(text === '' ? [] : [{ type: 'text' as const, content: text }]),
    ...message.calls.map((call): Part => ({
      type: 'tool_call',
      id: call.id,
      name: call.name,
      arguments: shown?.arguments?.(call) ?? call.input,
    })),
  ];
}

/**
 * The system instructions of a call, as `gen_ai.system_instructions` gives
 * them: one text part. Undefined for none.
 */
export function systemInstructions(instructions: string): readonly Part[] | undefined {
  return instructions === '' ? undefined : [{ type: 'text', content: instructions }];
}

/**
 * The messages a call sends, in order, as `gen_ai.input.messages` gives
 * them: a user's text, an assistant's text and tool calls, and the results
 * of a turn's tools, each with the id of the call it answers, shown as
 * `shown` says.
 */
export function inputMessages(
  messages: readonly ModelMessage[],
  shown: ShownMessages | undefined,
): readonly ChatMessage[] {
  // The calls the results answer, by their ids, from the messages before.
  const calls = new Map<string, ToolCallPart>();
  return messages.map((message): ChatMessage => {
    switch (message.role) {
      case 'user':
        return { role: 'user', parts: [{ type: 'text', content: shown?.text?.(message) ?? message.text }] };
      case 'assistant':
        for (const call of message.calls) {
          calls.set(call.id, call);
        }
        return { role: 'assistant', parts: assistantParts(message, shown) };
      case 'tool':
        return {
          role: 'tool',
          parts: message.results.map((result: ToolResultPart): Part => ({
            type: 'tool_call_response',
            id: result.id,
            response: shown?.result?.(result, calls.get(result.id)) ?? outputValue(result.output),
          })),
        };
    }
  });
}

/**
 * A call's reply, as `gen_ai.output.messages` gives it: one assistant
 * message, with its text and tool calls, shown as `shown` says, and why it
 * ended, as the conventions name it: `stop`, `tool_call`, `length` or
 * `content_filter`.
 */
export function outputMessages(
  reply: ModelReply,
  shown: ShownMessages | undefined,
): readonly (ChatMessage & { readonly finish_reason: string })[] {
  return [
    { role: 'assistant', parts: assistantParts(reply.message, shown), finish_reason: FINISH_REASONS[reply.stop] },
  ];
}
