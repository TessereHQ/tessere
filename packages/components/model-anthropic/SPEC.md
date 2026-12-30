# @tessere/model-anthropic specification

This document specifies `AnthropicModel`, which calls Claude models through the Anthropic API. It is part of the Tessere specification: read [section 3.7 of the top-level SPEC.md](../../../SPEC.md#37-models-and-agents) and the requirements every model type meets, in the [agent SPEC, section 3](../agent/SPEC.md#3-models), first.

## 1. Manifest

| Script type      | Export           | Kind    | Constructed as                                            |
| ---------------- | ---------------- | ------- | --------------------------------------------------------- |
| `AnthropicModel` | `AnthropicModel` | `model` | `(id, description, Config, $events, $telemetry, $source)` |

Its `Config` holds `apiKey`, `model`, `effort`, `maxTokens` (16000), `timeout` (120000 milliseconds), `retryCount` (2), `baseUrl` and `structuredOutput` (true), as [manifest.yaml](manifest.yaml) declares.

## 2. Behavior

- **MDL-010** (MUST) `AnthropicModel` MUST call the Messages API through `@anthropic-ai/sdk`, streaming the reply, so that a large `maxTokens` does not time out. It MUST send the instructions as the system prompt, marked for caching, with automatic caching for the conversation after it.
- **MDL-011** (MUST) It MUST send tools with their input schema, with `strict` where the schema qualifies (MDL-004), and `tool_choice` `auto`, with `disable_parallel_tool_use` when the agent turns parallel tools off. It MUST ask for the shape of the final answer with `output_config.format`, unless `structuredOutput` is off or the schema has an open object, such as a map, which structured output does not take (MDL-004), and for `effort` with `output_config.effort`.
- **MDL-012** (MUST) It MUST read the stop reasons `refusal` as a refusal, `max_tokens` and `model_context_window_exceeded` as a reply cut off, and any other, except `schema_enforcement_failed`, as an answer, or as tool calls when the reply has them. A reply that stopped with `schema_enforcement_failed` is no answer, whatever text or tool calls had arrived: it MUST fail the call (MDL-005). Its usage MUST count the tokens read from and written to the cache as input, and those read from it as `cached`.
- **MDL-013** (MUST) It MUST pass the stream's `text` events on to `onText` (MDL-007). The public fields of `call.completed` (CORE-039) MUST be `model`, `stop`, `tokens` and `duration`.
- **MDL-014** (MUST) Its `timeout` MUST be the longest silence of a try, not its whole length, so that a long reply that keeps coming is not cut off: the SDK's client times the request until the reply begins, and from then on a try MUST fail once no byte of the reply has come for `timeout` milliseconds, counting the keep-alives that the SDK doesn't pass on, since a model that thinks long may send nothing else meanwhile. A try that stalls before any of its text was passed on to `onText` MUST be tried again while the requests of the call, the SDK's own retries included, stay within `retryCount` retries; one that stalls after that MUST fail the call (MDL-005), since that text cannot be taken back.

## 3. Debugging

The model reports no debug points of its own (DBG-011): `model` has no Core interface (CORE-019), and its calls are reported by the code that makes them, as [the agent SPEC, section 7](../agent/SPEC.md#7-debugging) describes: an agent's, at its `turn` point before each call, exposing the `request`, and its `reply` point after it, in the agent's run, and a `PromptStep`'s, in a frame at the step named after the model as the step reaches it, through a reference, such as `AnthropicModel(@claude)`, from its `getType()`, with a `call` point before each call and a `reply` point after it. A script's `AnthropicModel`, of kind `model`, takes no breakpoint. What the points expose is the request and the reply in the form every model shares, without the provider's own form of a reply; the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002), and a value that a prompt puts in a message's text is shown as the model sees it.

While an execution is paused at one of these points, the model is not called for it, since the points come before and after a call, so that its `timeout` and the provider's clock count only the call. The other executions call the provider as usual.

## Telemetry

The type takes its telemetry handle as `$telemetry`, which it gives to `AbstractModel`, and names its provider `anthropic` in `gen_ai.provider.name`, so that each call is in a client span named after the model as the script reaches it, through a reference, such as `AnthropicModel(@claude)` for a step's `model = @claude`, with the GenAI metrics, as [the agent SPEC](../agent/SPEC.md#telemetry) describes (OBS-011). It takes where it is written as `$source`, which it gives to `AbstractModel` too, for the span's `code.file.path` and `code.line.number`. The Anthropic SDK traces its own calls through OpenTelemetry's global tracer provider, which the engine registers, and writes trace headers into them; the client is given `openTelemetry: false`, so that a call has one span, the model's, as it has with every provider (AGT-041).

With the kind `prompts` (OBS-014), which is experimental, as OpenTelemetry's conventions for generative AI are (OBS-008), `AbstractModel` captures on each call's span, in the conventions' shapes (v1.41.0), what the call sent and got back: `gen_ai.system_instructions`, the instructions, if there are any; `gen_ai.input.messages`, the messages sent, the tool calls in them with their arguments, and the tools' results, parsed as JSON where they are JSON; and `gen_ai.output.messages`, the reply, with its `finish_reason`. The reply is the one Anthropic's stream was assembled into, which the model holds once the stream ends: nothing reads the stream for telemetry, so a call that fails during its stream captures no reply, only what it sent, and its failed span captures it under `failed`. A provider's own form of a reply, Claude's thinking blocks, is left out. What a schema marks `sensitive` is masked by the agent or the prompt step that makes the call, which give `AbstractModel` how to show its messages (OBS-015), and the engine masks the script's secrets; text that no schema describes, such as a prompt the script writes, is shown as it is.

## Status

Implemented and tested against a local stand-in for the Messages API. The API's server-side refusal fallbacks are a beta feature of the SDK's beta endpoint, which this type does not use yet. Google Vertex AI and Microsoft Foundry, which have clients of their own, are not supported yet; Claude on Amazon Bedrock is, through [`BedrockModel`](../model-bedrock/SPEC.md).
