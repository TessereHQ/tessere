import type { ModelMessage, ModelReply, ModelRequest } from './Model';

// A message as a debug point shows it: without a provider's own form of a
// reply, which only that provider reads.
function shownMessage(message: ModelMessage): unknown {
  if (message.role !== 'assistant') {
    return message;
  }
  const { role, text, calls } = message;
  return { role, text, calls: calls.map(({ id, name, input }) => ({ id, name, input })) };
}

/**
 * What a debug point shows of a call of a model, before it is made (DBG-011):
 * the instructions, the messages so far and the tools offered, as the model
 * is sent them. A value that a schema marks `sensitive` is masked in
 * structured values only, so the text of a message, such as a prompt that
 * holds one, shows it as the model sees it.
 */
export function requestValue(request: ModelRequest): Record<string, unknown> {
  return {
    instructions: request.instructions,
    messages: request.messages.map(shownMessage),
    tools: request.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  };
}

/** What a debug point shows of a model's reply: its text, the tools it asks for, why it stopped and its tokens. */
export function replyValue(reply: ModelReply): Record<string, unknown> {
  const { text, calls } = reply.message;
  return {
    text,
    calls: calls.map(({ id, name, input }) => ({ id, name, input })),
    stop: reply.stop,
    usage: reply.usage,
  };
}
