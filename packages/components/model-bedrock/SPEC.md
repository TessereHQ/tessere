# @tessere/model-bedrock specification

This document specifies `BedrockModel`, which calls models on Amazon Bedrock through the Converse API. It is part of the Tessere specification: read [section 3.7 of the top-level SPEC.md](../../../SPEC.md#37-models-and-agents) and the requirements every model type meets, in the [agent SPEC, section 3](../agent/SPEC.md#3-models), first.

## 1. Manifest

| Script type    | Export         | Kind    | Constructed as                                            |
| -------------- | -------------- | ------- | --------------------------------------------------------- |
| `BedrockModel` | `BedrockModel` | `model` | `(id, description, Config, $events, $telemetry, $source)` |

Its `Config` holds `region`, `model`, `apiKey`, `accessKeyId`, `secretAccessKey`, `sessionToken`, `effort`, `maxTokens` (16000), `timeout` (120000 milliseconds), `retryCount` (2), `baseUrl`, `structuredOutput` (true) and `promptCaching` (true), as [manifest.yaml](manifest.yaml) declares.

## 2. Behavior

- **MDL-030** (MUST) `BedrockModel` MUST call the Converse API through `@aws-sdk/client-bedrock-runtime`, streaming the reply (`ConverseStream`), so that a large `maxTokens` does not time out. It MUST authenticate with `apiKey` as a bearer token when it has one, else with `accessKeyId` and `secretAccessKey` when they are given, before a bearer token in the environment (`AWS_BEARER_TOKEN_BEDROCK`), else with the SDK's default credentials. Half a key pair MUST be refused when the model is made, with a message that names both properties.
- **MDL-031** (MUST) It MUST send the instructions as the system prompt and tools as tool specifications, with `strict` where the schema qualifies (MDL-004), and without a tool choice. Unless `promptCaching` is off, it MUST put a cache point after the system prompt and after the last message. It MUST ask for the shape of the final answer with `outputConfig.textFormat`, unless `structuredOutput` is off or the schema has an open object, such as a map, which structured output does not take (MDL-004), and for `effort` with `outputConfig.effort`.
- **MDL-032** (MUST) It MUST read the stop reasons `content_filtered` and `guardrail_intervened` as a refusal, `max_tokens` and `model_context_window_exceeded` as a reply cut off, and any other as an answer, or as tool calls when the reply has them. Its usage MUST count the tokens read from and written to the cache as input, and those read from it as `cached`.
- **MDL-033** (MUST) It MUST keep a reply's content blocks, its reasoning and signatures included, to send them back unchanged (MDL-002), and MUST pass the text deltas of the stream on to `onText` (MDL-007), not the reasoning. The public fields of `call.completed` (CORE-039) MUST be `model`, `stop`, `tokens` and `duration`.

The Converse API has no setting for parallel tool calls: with `parallelTools` off, a model may still ask for several tools in one turn, which the agent then runs one by one (AGT-004). A tool result's status is sent only for an error, since not every model takes it.

## 3. Debugging

The model reports no debug points of its own (DBG-011): `model` has no Core interface (CORE-019), and its calls are reported by the code that makes them, as [the agent SPEC, section 7](../agent/SPEC.md#7-debugging) describes: an agent's, at its `turn` point before each call, exposing the `request`, and its `reply` point after it, in the agent's run, and a `PromptStep`'s, in a frame at the step named after the model as the step reaches it, through a reference, such as `BedrockModel(@claude)`, from its `getType()`, with a `call` point before each call and a `reply` point after it. A script's `BedrockModel`, of kind `model`, takes no breakpoint. What the points expose is the request and the reply in the form every model shares, without the provider's own form of a reply; the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002), and a value that a prompt puts in a message's text is shown as the model sees it.

While an execution is paused at one of these points, the model is not called for it, since the points come before and after a call, so that its `timeout` and the provider's clock count only the call. The other executions call the provider as usual.

## Telemetry

The type takes its telemetry handle as `$telemetry`, which it gives to `AbstractModel`, and names its provider `aws.bedrock` in `gen_ai.provider.name`, so that each call is in a client span named after the model as the script reaches it, through a reference, such as `BedrockModel(@claude)` for a step's `model = @claude`, with the GenAI metrics, as [the agent SPEC](../agent/SPEC.md#telemetry) describes (OBS-011). It takes where it is written as `$source`, which it gives to `AbstractModel` too, for the span's `code.file.path` and `code.line.number`.

With the kind `prompts` (OBS-014), which is experimental, as OpenTelemetry's conventions for generative AI are (OBS-008), `AbstractModel` captures on each call's span, in the conventions' shapes (v1.41.0), what the call sent and got back: `gen_ai.system_instructions`, the instructions, if there are any; `gen_ai.input.messages`, the messages sent, the tool calls in them with their arguments, and the tools' results, parsed as JSON where they are JSON; and `gen_ai.output.messages`, the reply, with its `finish_reason`. The reply is the one Bedrock's stream was assembled into, which the model holds once the stream ends: nothing reads the stream for telemetry, so a call that fails during its stream captures no reply, only what it sent, and its failed span captures it under `failed`. A provider's own form of a reply, its reasoning content, is left out. What a schema marks `sensitive` is masked by the agent or the prompt step that makes the call, which give `AbstractModel` how to show its messages (OBS-015), and the engine masks the script's secrets; text that no schema describes, such as a prompt the script writes, is shown as it is.

## Status

Implemented and tested against a local stand-in for the Converse API, over HTTP/2 as the SDK calls it. Bedrock's guardrails, prompt management and service tiers are not supported yet.
