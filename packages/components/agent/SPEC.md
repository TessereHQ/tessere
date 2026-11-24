# @tessere/agent specification

This document specifies the agent component: agents, the steps that use models, and the contract every model type implements. It is part of the Tessere specification: read [section 3.8 of the top-level SPEC.md](../../../SPEC.md#38-models-and-agents) first. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document). The design and the reasons for it are in [the proposal](../../../docs/proposals/ai-agents.md).

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016):

| Script type       | Export           | Kind    | Constructed as                                                                                                                                                              |
| ----------------- | ---------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Agent`           | `Agent`          | `agent` | `(id, description, model, instructions, prompt, messages, Params, Result, Tools, maxTurns, timeout, tokenBudget, parallelTools, $context, $events, logLevel)`               |
| `Agent/Workflow`  | `ToolCall`       | `call`  | `(id, $target, description, params)`, with the id of the workflow it calls (DSL-107)                                                                                        |
| `Agent/Agent`     | `ToolCall`       | `call`  | `(id, $target, description, params)`, with the id of the agent it calls                                                                                                     |
| `Agent/Connector` | `ConnectorTools` | `call`  | `(id, $target, include, prefix)`, with the id of a connector that provides tools ([the draft proposal](../../../docs/proposals/mcp-connector.md#3-remote-tools-for-agents)) |
| `AgentStep`       | `AgentStep`      | `step`  | `(id, description, agent, params, Result, condition, logLevel)`                                                                                                             |
| `PromptStep`      | `PromptStep`     | `step`  | `(id, description, model, instructions, prompt, Result, condition, logLevel, $formats)`                                                                                     |

Inside an agent's `Tools`, `Workflow` and `Agent` mean the call of a workflow or an agent, not the definition, as `Workflow` does inside an HTTP listener's handler (DSL-070). `prompt`, `messages` and the tools' `params` are run-time values with the agent's `params` in scope; a step's `prompt` and `params` have the workflow's `params` and `state` in scope.

## 2. Contracts

Core defines no interface for the kind `model` (CORE-019): its contract is this component's, since agents and prompt steps are what use it.

- **`IModel`**: `getId()` and `generate(request)`, one turn of a conversation, provider-neutral. A request holds the instructions, the conversation so far, the tools, the shape of the final answer and an `AbortSignal`; a reply holds an assistant message, with its text, its tool calls and the provider's own form of it, why it stopped (`end`, `tool_calls`, `max_tokens` or `refusal`) and the tokens it used.
- **`AbstractModel`**: the base of model types, which reports each call as an event and wraps provider errors.
- **`parsePartial`**: the value of JSON a model is still writing, so far as it is certain (AGT-015).
- **`AgentError`**: a `DomainError` (CORE-004) with one of the codes `AGENT_TURN_LIMIT`, `AGENT_TIMEOUT`, `AGENT_BUDGET`, `AGENT_CANCELLED`, `AGENT_TOOLS_UNAVAILABLE`, `AGENT_TOOL_CONFLICT`, `MODEL_REFUSED`, `MODEL_TRUNCATED` and `MODEL_CALL_FAILED`. The two about tools come with the tools of connectors, of [the draft proposal](../../../docs/proposals/mcp-connector.md).

## 3. Models

These requirements apply to every model type, such as `AnthropicModel`, `OpenAIModel` and `BedrockModel`.

- **MDL-001** (MUST) A model type MUST be of kind `model`, MUST implement `IModel`, and MUST be one of a project's models, written directly in `Project`, which gathers them in its inline collection `Models` (DSL-126), so that agents and prompt steps refer to it by its id. Supporting another provider MUST NOT need a change to the DSL, to this component or to Project: it is a package with a type of its own, in a distribution's service definition (CORE-022).
- **MDL-002** (MUST) A model type MUST send a conversation as it was given, without changing earlier turns, and MUST send back a reply it made in the provider's own form, unchanged, such as Claude's thinking blocks and OpenAI's reasoning items. A reply another model type made MUST be sent from its neutral parts.
- **MDL-003** (MUST) A model type MUST NOT force the model to call a tool, since current models reject it; the final answer comes as structured output. The results of the tool calls of one turn MUST be sent back together.
- **MDL-004** (MUST) A model type MUST convert the JSON Schema exported from a script's schemas (SCH-040) to what its provider accepts, and MUST use the provider's strict mode only where that does not change what the schema accepts. Where structured output is turned off (`structuredOutput = false`), it MUST ask for JSON of the schema in its instructions. Tessere's own checks (WF-002, WF-008) remain the guarantee either way.
- **MDL-005** (MUST) A model type MUST declare and emit `call.completed`, at `debug`, with the model, why the reply stopped, its tokens (`input`, `output`, and of the input, `cached`) and its duration, and `call.failed`, at `warn`, with the error. Their names and data MUST be the same for every model type. A call that fails MUST raise an `AgentError` with the code `MODEL_CALL_FAILED`.
- **MDL-007** (MUST) A model type MUST call a request's `onText`, when it has one, with the text of the reply as it arrives, in order, so that a client can follow the run (AGT-015). The pieces MUST make up the reply's text. Thinking and reasoning MUST NOT be passed on, since they are not the answer.
- **MDL-006** (SHOULD) The settings every provider has SHOULD have the same names in every model type's `Config`: `apiKey`, `model`, `maxTokens`, `timeout` (milliseconds), `retryCount`, `baseUrl` and `structuredOutput`.

## 4. Agents

- **AGT-001** (MUST) An agent MUST be of kind `agent`, MUST implement `IWorkflow`, and MUST be one of a project's agents, written directly in `Project`, which gathers them in its inline collection `Agents` (DSL-126). To the framework it is a workflow: a listener starts it through the `workflowResolver` (CORE-009), and `IProject.getWorkflow` finds it (CORE-038).
- **AGT-002** (MUST) An agent MUST check its parameters against its `Params` (WF-002), and its rules (WF-045), before it starts, and MUST reject invalid ones with a `WorkflowParamsError`. Its `getSignature()` MUST give its `Params` and `Result` schemas, and the formats of the distribution (SCH-021). Values its schemas mark `sensitive` MUST be left out of `agent.started` and `agent.completed` (SCH-009).
- **AGT-003** (MUST) An agent's `instructions` MUST be evaluated once, when the service starts, so that they are the same on every run. Its `prompt` MUST be evaluated for each run, with `params` in scope; without one, the prompt is the parameters as JSON. Its `messages`, if it has them, MUST give earlier turns, `{ role, text }` with a role `user` or `assistant`, which come before the prompt.
- **AGT-004** (MUST) An agent MUST call its model in turns, until the model answers or a limit is reached (AGT-006). When the model calls tools, the agent MUST run each tool's workflow or agent in the same execution (EXC-002), each in its own scope (EXC-005), at once unless `parallelTools` is false, and MUST send all their results back in one message.
- **AGT-005** (MUST) When the model answers, an agent MUST check the answer against its `Result` (WF-008): the JSON it holds, or without a `Result`, the text. An answer that does not match MUST get one more turn, with what is wrong with it; if that answer does not match either, the run MUST fail with a `WorkflowResultError`.
- **AGT-006** (MUST) A run MUST end with an `AgentError` after `maxTurns` turns without an answer (`AGENT_TURN_LIMIT`, default 10), after `timeout` milliseconds (`AGENT_TIMEOUT`, default 120000), when it has used up its `tokenBudget` (`AGENT_BUDGET`), when the model declines (`MODEL_REFUSED`), when a reply is cut off at its maximum number of tokens (`MODEL_TRUNCATED`), and when nobody follows the run any more, as when a streaming client went away (`AGENT_CANCELLED`, AGT-015), which aborts the model call in flight. A tool's workflow that is still running when the run times out finishes on its own, since workflows cannot be cancelled yet (WF-007).
- **AGT-007** (MUST) An agent MUST run in the scope of its execution with its id (EXC-005), and with the app log's level its `logLevel` sets (LOG-014).
- **AGT-008** (MUST) An agent MUST emit `agent.started` (debug), `agent.completed` (debug), `agent.failed` (error), `agent.cancelled` (info) instead of `agent.failed` for a run cancelled by AGT-015, `turn.completed` (debug), `tool.started` (debug) when it runs a tool, `tool.completed` (debug), `tool.failed` (warn), and `message.generated` (trace), which is the only event that holds what the model said or was asked. Their public fields (CORE-039), which a client may see (RSP-004), MUST be: of `agent.completed`, `turns` and `duration`; of `agent.failed`, `error.code` and `duration`; of `agent.cancelled`, `duration`; of `turn.completed`, `turn`, `stop`, `tools` and `duration`; of the `tool.*` events, `tool`, `turn` and `duration`. `agent.started` and `message.generated` MUST have none, since they hold the parameters and what the model said.
- **AGT-015** (MUST) An agent that finds a progress channel (`PROGRESS`, CORE-043) MUST report to it: `started` once it has accepted its parameters; for an agent without a `Result`, the text of each turn as the model writes it (`text`); for one with a `Result`, the answer so far, parsed from the JSON written so far, closing what is open and leaving out what is not certain yet (`partial`), at most every 50 milliseconds and always the last of a turn; and `retry` before a repair turn (AGT-005). The workflows and agents it runs as tools MUST run with the same channel, which decides what of theirs a client sees. When the channel's signal is aborted, the run MUST end with `AGENT_CANCELLED`. Without a channel, it MUST run as before.

## 5. Tools

- **AGT-010** (MUST) An agent's tools MUST be the calls in its `Tools`: `Workflow(@id)` for a workflow, `Agent(@id)` for another agent. Their ids MUST be references (DSL-107), so that a tool is always a definition of the project, which the call receives as `$target`. A tool's name MUST be the id, its description the call's `description` or else the target's, and its input schema the target's `Params` schema, exported as JSON Schema (SCH-040); parameters that are not an object are given as the input's `value`.
- **AGT-011** (MUST) A tool's `params` MUST be parameters the script binds: they MUST be left out of the input schema the model sees, before it is exported, and MUST replace what the model gives for them. Their keys MUST be parameters of the target, but need not be all of its required ones (`keysOf` with `partial`, DSL-063).
- **AGT-012** (MUST) An agent's `tokenBudget` MUST cover the tokens of the agents it calls: a nested agent runs within what is left of the budget around it, which an agent keeps under a `ScopeKey` for the code it runs (EXC-006). Every model call MUST spend from every budget around it.
- **AGT-013** (MUST) A tool whose arguments the target rejects with a `WorkflowParamsError` MUST give the model the problems, so that it can correct them. A tool that fails otherwise, or that the model names but the agent does not have, MUST give the model an error without internal details (RSP-002), and the run MUST go on.
- **AGT-014** (MUST) Definitions MUST NOT refer to each other in a cycle, such as two agents that are each other's tools (DSL-111).

## 6. Steps

- **AGT-020** (MUST) `AgentStep` MUST run its agent with the parameters its `params` give, and MUST store the agent's result under the step's id.
- **AGT-030** (MUST) `PromptStep` MUST ask its model once, with its `instructions` and the message its `prompt` gives, and MUST store the answer under the step's id: the text, or with a `Result` schema, the value the answer holds, checked against it, with one more turn for an answer that does not match. The model MUST be asked for the answer's shape as JSON Schema exported from the `Result` (SCH-040). A refusal or a reply cut off MUST fail the step with an `AgentError`.

## 7. Debugging

To be specified: the debug points of an agent's turns and tool calls (CORE-011, DBG-011).

## Status

Everything above is implemented, streaming included ([the proposal](../../../docs/proposals/streaming.md)), and tested with a scripted model and real workflows, and end to end in the runtime, against a stand-in for the OpenAI API, with a script of the runtime's tests like [examples/hello-agent](../../../examples/hello-agent/index.tess). The tools of connectors, `Connector(@id)`, which [the draft proposal](../../../docs/proposals/mcp-connector.md) adds beside AGT-010, are implemented too, and tested with a stand-in tool provider, and end to end with a script like [examples/hello-mcp-client](../../../examples/hello-mcp-client/index.tess): the agent lists them for each run, offers those in `include` with the `prefix` before their names, ends a run without them with `AGENT_TOOLS_UNAVAILABLE` or `AGENT_TOOL_CONFLICT`, gives the model what a tool says of a failure it reports, and stops their calls when the run stops. Not yet done: debug points; conversation memory, approvals of side-effecting tools, handoffs and durable agents, which are open questions ([OQ-27, OQ-28 and OQ-31 to OQ-34](../../../SPEC.md#oq-27-conversations-and-memory)).
