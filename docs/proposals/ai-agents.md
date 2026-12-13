# Proposal: AI agents in Tessere

Status: accepted and implemented, 2026-11-18. The specification now holds its requirements: [SPEC.md, section 3.7](../../SPEC.md#37-models-and-agents), and the SPECs of `@tessere/agent`, the model packages and `@tessere/listener-mcp`. Where the implementation differs from this text, the specification is authoritative. It was reviewed on 2026-11-27 against the implementation and the specification as they stand, which changed the text in these ways:

- **Section 17 is new.** It lists what the review found: three defects in the implementation, which have been fixed since, and what the design leaves open.
- **The text follows what was built.** Where building it changed the first text, the section says what is there now: a prompt step's `Result`, which was called `Output`, and a handler that calls at most one of a workflow and an agent, where it had to call exactly one (section 5); the events `tool.started` and `agent.cancelled`, and three more error codes (sections 4 and 5); `parallelTools` and `onText` in the model contract, and two rules of it that were not built, refusal fallbacks and a last turn without tools (section 7); `BedrockModel`, a third model type (section 10); and `atMostOne`, a fourth manifest option (section 11).
- **The examples are in the syntax scripts have had since 2026-11-23**, without braces ([the proposal](indented-syntax.md)), with schemas written as shapes ([the proposal](schemas.md)). Each was validated on the Standard Distribution.
- **Sections 12 and 15 hold what the review asks for**: what the design does not protect against, and the decisions still to take, each with a recommendation.
- **Sections 14 and 16 say what was delivered**, and what accepting the proposal changed in the specification.
- **Streaming and the tools of connectors came later**, in proposals of their own ([streaming](streaming.md), [the MCP connector](mcp-connector.md)). This text names them where they touch the design, and leaves their detail there.
- **Section 18 is a proposal of its own, added on 2026-12-13 and not implemented**: a model type for OpenRouter. The status above is not its status, and the specification holds none of it.

This proposal describes how Tessere runs AI agents: services in which a large language model (LLM), reached through a provider's SDK, decides what to do. It was written, before the code, for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. It is kept as the design and the reasons for it, which the specification refers to. Section 16 says what accepting it changed in the specification.

## Contents

1. [Summary](#1-summary)
2. [How agents fit](#2-how-agents-fit)
3. [A complete example](#3-a-complete-example)
4. [One run of an agent](#4-one-run-of-an-agent)
5. [The new blocks](#5-the-new-blocks)
6. [Orchestration](#6-orchestration)
7. [The model contract](#7-the-model-contract)
8. [Why Tessere runs the agent loop itself](#8-why-tessere-runs-the-agent-loop-itself)
9. [The MCP listener](#9-the-mcp-listener)
10. [Adding a provider](#10-adding-a-provider)
11. [Changes to existing packages](#11-changes-to-existing-packages)
12. [Safety, cost and testing](#12-safety-cost-and-testing)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)
17. [Review, 2026-11-27](#17-review-2026-11-27)
18. [OpenRouter, proposed 2026-12-13](#18-openrouter-proposed-2026-12-13)

## 1. Summary

Listeners bring events in, connectors call out, and workflows decide what happens in between ([request flow](../../SPEC.md#23-request-flow)). **An agent is a workflow whose steps a model chooses at run time, and whose tools are the service's other workflows, or other agents.** Agents therefore need no third way of interacting with the outside world. They need a model to think with, and the workflows the service already has.

To the runtime, an agent is a workflow: it implements `IWorkflow`, is started by its id with parameters, and returns a result (CORE-009, CORE-010). The Processor, the execution context and the listener–workflow boundary stay as they are. To the script author, an agent is its own thing: it is declared as an `Agent` block in `Service`, called with `Agent(@id)`, and its result is read as `agent`.

The proposal adds four packages, and a fifth followed:

| Package                    | Provides                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `@tessere/agent`           | `Agent`, its tool calls, `AgentStep` and `PromptStep`; the model contract `IModel` and `AbstractModel` |
| `@tessere/model-anthropic` | `AnthropicModel`: Claude models, through `@anthropic-ai/sdk`                                           |
| `@tessere/model-openai`    | `OpenAIModel`: OpenAI models, through `openai`                                                         |
| `@tessere/listener-mcp`    | `McpListener`: workflows and agents as tools for agents elsewhere, over the Model Context Protocol     |
| `@tessere/model-bedrock`   | `BedrockModel`: models on Amazon Bedrock, through its Converse API. Added after the other four         |

It changes existing packages in small ways (section 11): a workflow can describe its parameters and result, Core gets the kinds `model` and `agent` and the execution value `agent`, and the manifest format gets four options. It was delivered in phases, starting with the models and `PromptStep`, then agents, then the MCP listener (section 14).

## 2. How agents fit

| Concept                        | In Tessere                                                                              | Why it fits                                                                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| LLM model                      | `AnthropicModel`, `OpenAIModel`, of a new kind `model`, directly in `Service`           | It holds a key, a model id, limits, retries and events, as a connector does (CONN-001 to CONN-006), but offers the turn-based contract an agent needs |
| Agent                          | `Agent`, of a new kind `agent`, which implements `IWorkflow`, directly in `Service`     | Parameters in, result out: a listener starts it through the same `workflowResolver` as a workflow                                                     |
| Calling an agent               | `Agent(@id)`, with its `params`, in a listener's handler; `AgentStep` in a workflow     | Its parameters are checked against the agent's `Params`, as a `Workflow(@id)` call's are against the workflow's (DSL-063)                             |
| An agent's result              | `agent`, beside `config`, `session`, `workflow` and `vars` (EXC-002)                    | Named after what produced it, as `workflow` is                                                                                                        |
| Tool                           | A workflow or an agent, listed in an agent's `Tools` as `Workflow(@id)` or `Agent(@id)` | There is no tool type: a workflow's id, description, `Params` schema and result already are a tool's name, description, input schema and output       |
| Tools elsewhere                | `Connector(@id)` in an agent's `Tools`, for a connector that provides tools             | Added later, with the MCP connector ([the draft proposal](mcp-connector.md)): the tools of a remote server, beside the service's own                  |
| One model call                 | `PromptStep`, a step type                                                               | Classify, extract or summarize inside a deterministic workflow; the output goes into `state`, as a connector's response does                          |
| Structured answer              | The agent's `Result` schema                                                             | Sent to the provider as structured output, and checked as any workflow's result is (WF-008)                                                           |
| Agents elsewhere using Tessere | `McpListener`, a listener                                                               | An MCP tool call is an event that starts a workflow or an agent, which is what a listener does (LSN-001 to LSN-010)                                   |

A workflow is already a well-described tool. Its parameters are a JSON Schema that the workflow checks before it runs (WF-002), so a model that calls a tool with bad arguments gets a precise list of problems back, and the tool never runs with them. Its steps call other systems through connectors, with the logging, events and later debugging every workflow has. An agent can only do what the workflows it lists can do.

## 3. A complete example

A shipping assistant: an HTTP route hands a customer's question to an agent, which uses one workflow as its tool and answers in a fixed shape. It needs only an Anthropic API key, since its tool calls no other system. It became [examples/hello-agent](../../examples/hello-agent/index.tess), which adds a chat page, the conversation so far and a streamed answer.

```text
/*
The smallest agent: an HTTP route hands a customer's question to an agent,
which uses one workflow as its tool and answers in a fixed shape.

Run it with:
  ANTHROPIC_API_KEY=... tessere run --script index.tess

Then ask it something:
  curl -X POST localhost:8080/ask -H 'content-type: application/json' \
    -d '{"question":"What does it cost to send a 2 kg parcel to Germany?"}'
*/
Service
  name = "Shipping assistant"

  Config
    port = %env(PORT, "8080")%
    anthropic_api_key = %secret(ANTHROPIC_API_KEY)%

  // The model the agent thinks with.
  AnthropicModel(claude)
    Config
      apiKey = {{ config.anthropic_api_key }}
      model = "claude-opus-5-5"

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(ask)
        method = "POST"
        path = "/ask"

        Handlers
          Handler
            // Calls the agent. Its result is kept as agent, for the
            // responders below.
            Agent(@shipping-assistant)
              params
                question = {{ request.body?.question }}

            Responders
              Responder(answer)
                body
                  answer = {{ agent.answer }}

  Agent(shipping-assistant)
    description = "Answers questions about shipping costs"
    model = @claude
    instructions = "You answer questions about the cost of shipping parcels. Use the shipping-cost tool for every price, and never guess one."
    prompt = {{ params.question }}
    maxTurns = 4

    Params
      question: string

    // The shape of the answer: asked of the model as structured output,
    // and checked like any workflow's result.
    Result
      answer: string

    // The agent's tools are workflows of this service, or other agents.
    // The model sees shipping-cost as a tool: the workflow's id is the
    // tool's name, its description the tool's, and its Params schema the
    // tool's input.
    Tools
      Workflow(@shipping-cost)

  Workflow(shipping-cost)
    description = "Calculates the cost of shipping a parcel, in euros"

    Params
      weight: number
        exclusiveMinimum = 0
        description = "The parcel's weight in kilograms"
      country: "NL" | "DE" | "FR"
        description = "The destination, as an ISO country code"

    Result
      cost: number
      currency: "EUR"

      // A workflow without steps goes straight to its resolver.
      resolver = {{
        const rates = {
          NL: { base: 4.5, perKg: 1 },
          DE: { base: 5.5, perKg: 2 },
          FR: { base: 6, perKg: 2.5 }
        }
        const rate = rates[params.country]
        return { cost: rate.base + rate.perKg * params.weight, currency: "EUR" }
      }}
```

The service answers with `200` and a body such as:

```json
{ "answer": "Shipping a 2 kg parcel to Germany costs €9.50." }
```

The wording differs between runs. The price does not: it comes from the workflow.

What happens:

1. The HTTP listener handles the request in an execution of its own (LSN-007). The route's handler calls `shipping-assistant` with `{ question }`, which the agent checks against its `Params` (WF-002).
2. **Turn 1.** The agent sends Claude its instructions, the question, the tool `shipping-cost` with the description and input schema of the workflow, and the `Result` schema as the shape of the final answer. Claude asks for `shipping-cost` with `{ "weight": 2, "country": "DE" }`.
3. The agent runs the workflow `shipping-cost` with those parameters, in the same execution. Its `Params` check passes, and its resolver gives `{ "cost": 9.5, "currency": "EUR" }`, which goes back to Claude as the tool's result. Had Claude sent `"country": "Germany"`, the check would have failed, and its problems would have gone back instead, so that Claude can correct the call.
4. **Turn 2.** Claude answers `{ "answer": "..." }`, which matches `Result`, so it is the agent's result. The listener keeps it on the execution as `agent`.
5. The handler's responder answers `200` with `{{ agent.answer }}`.

The app log at `debug`, abbreviated to the event names, as a run of this flow wrote it against a stand-in for the provider. Every record has the same session id (EXC-001), and names the agent or workflow that wrote it; a model's call is written in the scope of the agent that made it:

```
request.received
agent.started        shipping-assistant
call.completed       shipping-assistant, with the model and its tokens
turn.completed       turn 1, stopped for tool calls
tool.started         shipping-cost
workflow.started     shipping-cost
workflow.completed   shipping-cost
tool.completed       shipping-cost
call.completed       shipping-assistant, with the model and its tokens
turn.completed       turn 2, ended
agent.completed      shipping-assistant
request.completed    200, agent shipping-assistant
```

## 4. One run of an agent

When an agent is started, by a listener, by an `AgentStep` or by another agent:

1. It checks its parameters against its `Params` (WF-002), and their rules (WF-045), reusing the checking of the standard `Workflow`, and emits `agent.started`.
2. It builds its tool list, for each run, from the calls in its `Tools`. A tool's name is the id of the workflow or agent, which fits the providers' rules for tool names (letters, digits, `_` and `-`, at most 64 characters). Its description is the call's own `description`, else the one the workflow or agent has. Its input schema is the `Params` schema, exported as JSON Schema (SCH-040), without the parameters the script binds (section 5). The tools of a connector are listed here too, for each run ([the draft proposal](mcp-connector.md)).
3. It runs its loop, for at most `maxTurns` turns. Each turn calls the model with the instructions, the conversation so far, the tools and the `Result` schema:
   - When the model calls tools, the agent runs each tool's workflow or agent in the same execution (EXC-002), each in its own scope (EXC-005), with the bound parameters over the model's arguments. Calls of one turn run concurrently, unless `parallelTools` is off. A tool that rejects its parameters with a `WorkflowParamsError` gives the model the list of problems; a tool that fails otherwise, or that the model names but the agent does not have, gives it an error without internal details (RSP-002). The results of a turn go back to the model together, in one message.
   - When the model answers, the agent checks the answer against `Result` (WF-008). An answer that doesn't match gets one more turn, with the problems; if that one doesn't match either, the run fails with `WorkflowResultError`.
4. A run that cannot finish ends with an `AgentError`, a `DomainError` (CORE-004) with one of these codes:

   | Code                      | When                                                                                             |
   | ------------------------- | ------------------------------------------------------------------------------------------------ |
   | `AGENT_TURN_LIMIT`        | `maxTurns` turns have run without an answer                                                      |
   | `AGENT_TIMEOUT`           | The run took longer than `timeout`                                                               |
   | `AGENT_BUDGET`            | The run, with the agents it called and the prompt steps of its tools, used up its `tokenBudget`  |
   | `AGENT_CANCELLED`         | Nobody follows the run any more: a streaming client went away, or the run that called it ended   |
   | `AGENT_TOOLS_UNAVAILABLE` | A connector's tools could not be listed. With the tools of connectors                            |
   | `AGENT_TOOL_CONFLICT`     | Two tools have the same name. With the tools of connectors                                       |
   | `MODEL_REFUSED`           | The model declined to answer                                                                     |
   | `MODEL_TRUNCATED`         | The model's reply was cut off at its `maxTokens`, or the conversation outgrew its context window |
   | `MODEL_CALL_FAILED`       | The provider couldn't be reached, or rejected the call, after retries                            |

   A listener answers a failed agent as it answers a failed workflow, such as with the HTTP listener's 500 (LHTTP-006).

5. It returns its result, and emits `agent.completed`, or `agent.failed` when it fails, or `agent.cancelled` when it was cancelled.

When a run ends at its `timeout`, or is cancelled, what it started ends with it where it can: the model's call in flight, the calls of a connector's tools, the agents it called, and the calls of the prompt steps in its tools' workflows. The other steps of a tool's workflow that is already running cannot be cancelled yet (WF-007): the agent stops waiting for the workflow and fails, and the workflow finishes on its own.

A run that a client follows also reports its progress, such as the answer as the model writes it (AGT-015). That is the subject of [the streaming proposal](streaming.md).

## 5. The new blocks

Each table lists a block's entries with their defaults. Durations are in milliseconds (NFR-014).

### AnthropicModel, OpenAIModel and BedrockModel

A model is written directly in `Service` and has an id, which agents and prompt steps refer to. Its `Config` holds its settings, and each provider's type declares its own. The settings that every provider has carry the same names (MDL-006):

| Setting            | Default   | Meaning                                                                                                                                                                                                                                                            |
| ------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apiKey`           |           | The provider's key, from the service's `Config` (`%secret(...)%`, CONN-004)                                                                                                                                                                                        |
| `model`            |           | The model's id at the provider. The manifest lists current ids as `examples`, for completion                                                                                                                                                                       |
| `maxTokens`        | `16_000`  | The most tokens one reply may have                                                                                                                                                                                                                                 |
| `timeout`          | `120_000` | Milliseconds one call may take                                                                                                                                                                                                                                     |
| `retryCount`       | `2`       | How many times a call that fails for a passing reason, such as a rate limit, is tried again                                                                                                                                                                        |
| `baseUrl`          |           | Another address for the provider's API, such as a gateway                                                                                                                                                                                                          |
| `structuredOutput` | `true`    | Whether the final answer is asked of the provider as structured output. Off where it isn't available, such as for some models in organizations with customer-managed encryption keys; the model is then asked for JSON of the schema in its instructions (MDL-004) |

Settings of one provider only:

- `AnthropicModel`: `effort`, from `low` to `max`, how much the model thinks before it answers.
- `OpenAIModel`: `organization`, and its own `effort` with OpenAI's levels.
- `BedrockModel`: `region`; `accessKeyId`, `secretAccessKey` and `sessionToken`, in place of `apiKey`; its own `effort`; and `promptCaching`.

```text
AnthropicModel(claude)
  Config
    apiKey = {{ config.anthropic_api_key }}
    model = "claude-opus-5-5"
    effort = "medium"

OpenAIModel(gpt)
  Config
    apiKey = {{ config.openai_api_key }}
    model = {{ config.openai_model }}
```

Swapping `model = @claude` for `model = @gpt` in an agent changes the provider and nothing else.

Every model type declares the same events, so that the app log reads token usage the same way for every provider (MDL-005):

| Event            | Level | Data                                                                                                           |
| ---------------- | ----- | -------------------------------------------------------------------------------------------------------------- |
| `call.completed` | debug | `model`; `stop`, why the reply ended; `tokens`, with `input`, `output` and, of the input, `cached`; `duration` |
| `call.failed`    | warn  | `model`, `error`, `duration`                                                                                   |

`AbstractModel` in `@tessere/agent` emits them, so that a model type implements only the call to its provider, as a step type extends `AbstractStep`.

### Agent

| Entry           | Default        | Meaning                                                                                                                                                                                                                                                                            |
| --------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`   |                | For people, and for the model when the agent is another agent's tool                                                                                                                                                                                                               |
| `model`         |                | A reference to a model, such as `@claude`                                                                                                                                                                                                                                          |
| `instructions`  |                | What the agent is and does: the model's system prompt. Evaluated once, when the service starts, so that it is the same on every run and the provider can cache it. Long text can be written as Mustache, `(mus){{ ... }}`, which spans lines, or read from a file, `%file("...")%` |
| `prompt`        | params as JSON | The message the model answers, for each run. `params` is in scope                                                                                                                                                                                                                  |
| `messages`      |                | Earlier turns of a conversation, a list of `{ role, text }` with the role `user` or `assistant`, such as `{{ params.history }}`, before `prompt`. They are what the caller says was said (section 12)                                                                              |
| `Params`        |                | As a workflow's (WF-002), with its rules (WF-045)                                                                                                                                                                                                                                  |
| `Result`        |                | As a workflow's (WF-008), without a resolver: the model's answer is the result. Without it, the answer is text                                                                                                                                                                     |
| `Tools`         |                | The workflows and agents the agent may call, as `Workflow(@id)` and `Agent(@id)`, and a connector's tools, as `Connector(@id)`. Optional: an agent without tools is a specialist with its own model and instructions                                                               |
| `maxTurns`      | `10`           | The most turns one run may take                                                                                                                                                                                                                                                    |
| `timeout`       | `120_000`      | Milliseconds one run may take, including its tools                                                                                                                                                                                                                                 |
| `tokenBudget`   |                | The most tokens one run may spend, including the agents it calls and the prompt steps of its tools (section 6)                                                                                                                                                                     |
| `parallelTools` | `true`         | Whether the model may call several tools in one turn                                                                                                                                                                                                                               |
| `logLevel`      |                | As a workflow's (LOG-014)                                                                                                                                                                                                                                                          |

Its events:

| Event               | Level | When                                                                                                         |
| ------------------- | ----- | ------------------------------------------------------------------------------------------------------------ |
| `agent.started`     | debug | A run started, with its `params`                                                                             |
| `agent.completed`   | debug | A run ended, with its `result`, `turns` and `duration`                                                       |
| `agent.failed`      | error | A run failed, with its `error` and `duration`                                                                |
| `agent.cancelled`   | info  | A run was cancelled, in place of `agent.failed`: nobody follows it any more, or the run that called it ended |
| `turn.completed`    | debug | A turn ended, with `turn`, why it stopped, the tools it called and its `duration`                            |
| `tool.started`      | debug | The agent runs a tool, with `tool` and `turn`                                                                |
| `tool.completed`    | debug | A tool returned, with `tool`, `turn` and `duration`                                                          |
| `tool.failed`       | warn  | A tool failed or rejected its arguments, with `tool`, `turn` and `error`. The model is told                  |
| `message.generated` | trace | The model's text and tool calls. The only event that holds what the model was asked or said                  |

What a schema marks `sensitive` is left out of `agent.started` and `agent.completed` (SCH-009). To the runtime an agent is still a workflow, so its records name it as the workflow they belong to, `log.workflow.id` (EXC-005).

### The agent's tools: Workflow and Agent

The entries of an agent's `Tools` are calls of a workflow or an agent, written `Workflow(@id)` and `Agent(@id)`. Inside `Tools`, `Workflow` and `Agent` mean these calls (DSL-070), as `Workflow` inside an HTTP listener's handler means the call of a workflow, not a workflow. Their ids must be references (DSL-107), so a tool is always a definition of the service, never one written in place.

| Entry         | Meaning                                                                                                                                                                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description` | Replaces the workflow's or agent's own description, for the model. Best written to say _when_ to call the tool                                                                                                                                                    |
| `params`      | Parameters the script fixes. The model can neither choose nor see them: they are removed from the tool's input schema and replace what the model gives for them. Their keys must be parameters of the workflow or agent, but need not be all of the required ones |

Bound parameters are how a script keeps a model to the caller's own data. Here the model can look up orders, but only those of the customer the request is for:

```text
Tools
  Workflow(@find-orders)
    description = "Lists the customer's orders, newest first. Call it when the customer asks about an order."
    params
      customerId = {{ params.customerId }}
```

A key the script writes is bound in every run, also in one in which its value is undefined, such as a `customerId` the agent was not given. The model still doesn't see the parameter, what it gives for it all the same is not used, and a call of the tool fails without running the workflow (AGT-011). It does not run without the value either: a workflow whose `customerId` is optional could then list every customer's orders. A script that wants a value in such a run writes the default in the expression, such as `{{ params.region ?? "EU" }}`.

`Connector(@id)` offers the tools of a connector that provides them, such as an `McpConnector`, with `include` and `prefix`. It came with [the draft proposal for the MCP connector](mcp-connector.md#3-remote-tools-for-agents).

### Calling an agent

A listener's handler calls an agent as it calls a workflow, with `Agent(@id)` in place of `Workflow(@id)`. A handler has at most one of the two, and one without either only responds, such as with a page. Its `params` are checked against the agent's `Params`, and its result is kept on the execution as `agent`, for the handler's responders and the handlers after it. `workflow` remains the result of the last workflow a handler ran.

A workflow calls an agent with an `AgentStep`, which stores the agent's result under the step's id, as `WorkflowStep` does a workflow's:

```text
AgentStep(reply)
  agent = @shipping-assistant
  params
    question = {{ params.text }}
```

An agent that rejects the step's parameters fails the step with `WORKFLOW_STEP_INVALID_PARAMS`, as a `WorkflowStep` does: the script gave them, so the request is not at fault ([the draft proposal](workflow-steps.md)).

### PromptStep

One model call in a deterministic workflow, for classifying, extracting, summarizing or translating. Its output is stored under the step's id: the text, or the value that matches its `Result` schema.

| Entry          | Meaning                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`        | A reference to a model                                                                                                                                   |
| `instructions` | The system prompt, optional                                                                                                                              |
| `prompt`       | The message, for each run. `params` and `state` are in scope                                                                                             |
| `Result`       | The schema of the value the model gives, as every step that stores a value has one. Without it, text. The first text of this proposal called it `Output` |
| `condition`    | As every step's: the step runs only when it holds                                                                                                        |
| `logLevel`     | As every step's (WF-041)                                                                                                                                 |

```text
PromptStep(triage)
  model = @gpt
  prompt = "Which team should handle this support ticket? {{ params.text }}"

  Result
    team: "orders" | "returns" | "spam"
```

The prompt is a template like any other in a workflow's steps, so it must give the same text on every run (DSL-102). The model's answer is recorded in the state, as a connector's response is. An answer that doesn't match the `Result` gets one more turn, as an agent's does. In a workflow that an agent runs as a tool, the step spends from the agent's `tokenBudget`, and stops when the agent's run ends (section 6).

## 6. Orchestration

Agents can work together in two ways, and both come from what the proposal already has.

### The model orchestrates: agents as tools

An agent's `Tools` can list other agents, as `Agent(@id)`, beside workflows. The orchestrating agent decides which specialist to call, and with what input: the specialist's `Params`, without bound parameters. Each specialist runs its own loop with its own model, instructions, tools and limits, and only its result goes back. That keeps each agent's context small, and lets a cheaper model do routine work. An agent used as a tool takes `params` too, which bind its parameters as a workflow's are bound.

This extends the shipping assistant of section 3 with a packing specialist on a cheaper model. Only the changed and new blocks are shown:

```text
AnthropicModel(claude)
  Config
    apiKey = {{ config.anthropic_api_key }}
    model = "claude-opus-5-5"

// A faster, cheaper model, for the specialist.
AnthropicModel(claude-fast)
  Config
    apiKey = {{ config.anthropic_api_key }}
    model = "claude-haiku-5-5"

Agent(shipping-assistant)
  description = "Answers questions about shipping parcels"
  model = @claude
  instructions = "You answer questions about shipping parcels. Use shipping-cost for every price, and never guess one. Ask packaging-advisor how to pack an item."
  prompt = {{ params.question }}

  // Params and Result as in section 3.

  Tools
    // A workflow: the script's own logic gives the price.
    Workflow(@shipping-cost)

    // An agent: it works out its answer with its own model and
    // instructions, and only that answer comes back.
    Agent(@packaging-advisor)

Agent(packaging-advisor)
  description = "Advises how to pack an item so that it arrives undamaged. Call it when the customer asks how to pack something."
  model = @claude-fast
  instructions = "You advise on packing items for shipping: the box, the filling and the label. Answer in three short points."
  prompt = "How should I pack this: {{ params.item }}"

  Params
    item: string
      description = "What is being sent, such as a glass vase"

  Result
    advice: string
```

Asked "What does it cost to send a 2 kg glass vase to Germany, and how should I pack it?":

1. **Turn 1.** Claude calls both tools in one turn: `shipping-cost` with `{ "weight": 2, "country": "DE" }`, and `packaging-advisor` with `{ "item": "glass vase" }`.
2. The shipping assistant runs both at once. The workflow gives `{ "cost": 9.5, "currency": "EUR" }`. The advisor runs its own loop on `claude-fast`, one turn since it has no tools, and gives `{ "advice": "..." }`. Only that result reaches the shipping assistant: the advisor's own turns stay out of the assistant's conversation.
3. **Turn 2.** Claude combines both into one answer.

The log shows the nesting, in one session, each record naming the agent or workflow that wrote it: `tool.completed` for `shipping-cost`, then `agent.started`, `call.completed` on `claude-fast` and `agent.completed` for `packaging-advisor`, and `tool.completed` for `packaging-advisor`.

### The script orchestrates: workflows around agents

A deterministic workflow can sequence and route agents with steps. `AgentStep` calls an agent and keeps its result in `state`, so that one agent's draft can be the next one's input. `PromptStep` classifies, and `HaltStep` ends the workflow early. A `condition` on a step runs it only when it holds, and a `BundleStep` runs steps one after another or all at once ([the draft proposal](workflow-steps.md)). Branching into alternatives, and running steps for each item, are still to come (WF-010, WF-011).

```text
Workflow(handle-ticket)
  description = "Answers a support ticket, unless it is spam"

  Params
    text: string

  // The agent's answer, or null for spam, which the HaltStep gives.
  Result
    nullable = true
    answer: string

  Steps
    PromptStep(triage)
      model = @claude-fast
      prompt = "Which team should handle this support ticket? {{ params.text }}"

      Result
        team: "orders" | "returns" | "spam"

    HaltStep(spam)
      condition = {{ state.triage.team === "spam" }}
      resolver = {{ null }}

    AgentStep(reply)
      agent = @shipping-assistant
      params
        question = {{ params.text }}
```

The predictable parts stay deterministic, testable and cheap. An agent is used only where the path cannot be written down.

### Rules that hold the tree together

- **No cycles.** Agents cannot call each other in a loop, directly or through a workflow. `tessere validate` reports it (DSL-111).
- **One budget.** An agent's `tokenBudget` covers every model call of its run: its own, those of the agents it calls, and those of the prompt steps in its tools' workflows. A nested agent runs within what is left of its caller's budget, which `@tessere/agent` keeps under a `ScopeKey` for the code the agent runs (EXC-006). A call spends the tokens it read, those from the provider's cache included, and the tokens it wrote: a count, which is not what the call cost. What a call spends is known only when it has answered, so the budget is checked before each call, and a run can go over it by the calls in flight when it runs out: one for a run that calls its tools one by one, several when a turn runs specialists at once (AGT-012).
- **Timeouts nest.** A specialist's run is its caller's tool call, so the caller's `timeout` bounds it. When the caller's run ends, the specialist's ends too, as `AGENT_CANCELLED`, and so does the call of a prompt step in a tool's workflow: the run keeps its signal under a `ScopeKey` too, for the code it runs (AGT-006). The other steps of a tool's workflow finish on their own (WF-007).
- **A failed specialist is a failed tool call.** Its caller is told, and can recover; the whole run doesn't fail.
- **Nothing is shared but parameters and results,** as for workflows (WF-002). Agents share no conversation.
- **One trace.** The whole tree runs in one session (EXC-001), and each agent and workflow in its own scope (EXC-005), so each record names who wrote it. Nested OpenTelemetry spans follow with OBS-003.

### Not in the first version

- **Handoffs**, in which one agent hands the conversation itself to another, as in the OpenAI Agents SDK. In a request–response service, calling a specialist and routing in a workflow cover the same needs.
- **Evaluator loops**, which generate, critique and revise until an answer is good enough. In a workflow they need a loop step; within one agent, a reviewer agent as a tool comes close.
- **Shared memory** between agents, which comes with conversation memory (section 15). [The draft proposal for memory](ai-agent-memory.md) keeps a conversation to one agent.
- **Agents in other services.** The MCP listener offers a service's agents to them, and the MCP connector, added since, calls theirs ([the draft proposal](mcp-connector.md)).
- **Long pipelines with human approval**, which need durable workflows (DUR-007).

## 7. The model contract

Agents and prompt steps use a model through one contract, whatever its provider:

```ts
/** What agents and prompt steps need of a model: one turn of a conversation. */
export interface IModel {
  getId(): string;
  generate(request: ModelRequest): Promise<ModelReply>;
}

export type ModelRequest = {
  /** The system prompt: the same on every turn, so that it can be cached. */
  instructions: string;
  /** The conversation so far. Only ever added to. */
  messages: readonly ModelMessage[];
  tools: readonly ToolDefinition[];
  /** The shape of the final answer, which the model gives as JSON. Undefined for text. */
  output?: JsonSchema;
  /** Whether the model may call several tools in one turn. True if not given. */
  parallelTools?: boolean;
  /** Ends the call when the run is out of time, or cancelled. */
  signal?: AbortSignal;
  /** Called with the text of the reply as it arrives, for a client that follows the run. */
  onText?: (delta: string) => void;
};

export type ModelReply = {
  /** Text and tool calls, with the provider's own form of them, sent back unchanged on the next turn. */
  message: AssistantMessage;
  stop: 'end' | 'tool_calls' | 'max_tokens' | 'refusal';
  /** The tokens the call read, of which `cached` from the provider's cache, and those it wrote. */
  usage: { input: number; output: number; cached: number };
};
```

A message is a user's text; an assistant's text and tool calls, with the provider's own form of the reply, named for the provider that made it; or the results of all the tool calls of one turn. A user's message is text only: images and documents are not in the contract (section 15).

The contract lives in `@tessere/agent`, the component that accepts the kind `model`, as `IHttpResponder` lives in `@tessere/listener-http` (CORE-019). It stays out of Core: the formats of LLM APIs change often, and every change to a Core interface is a new major version of every package (CORE-003).

Each model type follows these rules, which the providers' current APIs call for:

- **The conversation is only added to.** Each reply keeps the provider's own form of it, such as Claude's thinking blocks and OpenAI's reasoning items, which go back unchanged on the next turn. Earlier turns are never edited, which keeps prompt caching working, and with it Claude's check that a conversation's earlier thinking has not changed. A reply that another provider's model made is sent from its neutral parts, the text and the tool calls (MDL-002).
- **The beginning stays the same.** The instructions are fixed for an agent, and so are its tools, in the order the script lists them, so that providers cache them: with a cache breakpoint on the system prompt and automatic caching for the rest on Anthropic, and by OpenAI's automatic caching. A bound parameter is left out of a tool's schema by its key, whatever its value, so the schema does not differ between runs either. The tools of a connector are the exception: they are listed for each run.
- **No forced tool calls.** Current Claude models reject a `tool_choice` that forces a tool. The loop never forces one; the final answer comes as structured output.
- **Schemas are converted, Tessere checks.** A model type converts the JSON Schema exported from a script's schema (SCH-040) to what its provider accepts, and uses the provider's strict mode only where the schema already qualifies: OpenAI's needs every property required and no other properties allowed. Tessere's own check, of a tool's parameters and of the result, is the guarantee either way.
- **Replies are streamed.** Each model type streams its call, so that a large `maxTokens` does not run into an HTTP timeout, and passes the text on to `onText` as it arrives, without the thinking (MDL-007).

The first text had one more rule, a last turn without tools for a provider that cannot take tools and the shape of the answer in one request. None of the three providers needed it, so it was not built.

How the contract maps to each provider:

| Concept                | Anthropic Messages API                                                                               | OpenAI Responses API                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Instructions           | `system`                                                                                             | `instructions`                                                           |
| Tools                  | `tools`, each with `input_schema`, optionally `strict`                                               | `tools`, each `{ type: 'function', parameters }`, optionally `strict`    |
| Final answer's shape   | `output_config.format`, a JSON schema                                                                | `text.format`, a JSON schema                                             |
| A tool call            | A `tool_use` block, with `id` and `input`                                                            | A `function_call` item, with `call_id` and `arguments`, a JSON string    |
| A tool's result        | A `tool_result` block, `is_error` for a failure                                                      | A `function_call_output` item                                            |
| Stop                   | `stop_reason`: `refusal`; `max_tokens` and `model_context_window_exceeded`, both a reply cut off     | A response with function calls, `status: incomplete`, or refusal content |
| Refusal                | Ends the run, as `MODEL_REFUSED`. The API's server-side fallbacks, a beta, are not used (section 15) | Refusal content, which ends the run in the same way                      |
| Usage                  | `usage`, with the tokens read from and written to the cache counted as input                         | `usage`, with cached tokens                                              |
| One tool call per turn | `disable_parallel_tool_use`                                                                          | `parallel_tool_calls: false`                                             |

The OpenAI model type sends the whole conversation each turn rather than `previous_response_id`, and asks OpenAI to store nothing, so that the conversation stays with Tessere, as it does for Anthropic: the reasoning comes back encrypted, to be sent again. `BedrockModel` maps the same contract to Bedrock's Converse API ([its SPEC](../../packages/components/model-bedrock/SPEC.md)). Each model type uses its provider's official SDK in a package of its own, so that a distribution includes only the providers it wants.

## 8. Why Tessere runs the agent loop itself

The SDKs offer their own agent loops: Anthropic's tool runner, the OpenAI Agents SDK, and, as separate products, the Claude Agent SDK and Claude Managed Agents. Tessere uses the SDKs for each call, for authentication, retries, streaming and types, but runs the loop itself (AGT-041):

- **One loop for every provider.** An agent's limits, checks, events and errors are the same whichever model it uses.
- **Tools are workflows.** They must run in the request's execution, to be logged, scoped and checked as every workflow is.
- **Every turn is a point Tessere can act at:** an event now, and later a debug point (CORE-011) and the point a durable agent saves its state at (DUR-002).
- **Orchestration needs it.** The shared budget, nested timeouts and failed specialists as failed tool calls are rules of the loop.

The loop itself is small. The Claude Agent SDK and Managed Agents fit a different kind of agent, one that works in a sandbox with a shell, files and code. A connector could start such an agent later, as a tool.

## 9. The MCP listener

`McpListener` lets agents elsewhere, such as Claude, ChatGPT or an organization's own, use a service's workflows and agents as tools, over the [Model Context Protocol](https://modelcontextprotocol.io). It is an ordinary listener (LSN-001): an MCP tool call is an event, which starts a workflow or an agent.

```text
McpListener(order-tools)
  Config
    port = 8090

  Session
    customerId = {{ request.headers["x-customer-id"] }}

  Tools
    Workflow(@find-orders)
      params
        customerId = {{ session.customerId }}

    Agent(@shipping-assistant)
```

- It speaks MCP's Streamable HTTP transport, statelessly, through `@modelcontextprotocol/server`, so each request is one execution (LSN-007), as for the HTTP listener. It is tested with requests of the 2025-06-18 revision of the MCP specification, and serves the 2026-07-28 revision with the same handlers.
- Its `Config` holds `port`, `host`, `path`, which is `/mcp` unless given, and `drainTimeout`.
- `tools/list` gives each tool's name, description, `inputSchema`, from `Params` without bound parameters, and `outputSchema`, from `Result` when it describes an object.
- `tools/call` runs the workflow or agent through the `workflowResolver`. Parameters it rejects give a result marked `isError`, with the problems, so that the calling agent can correct them; a failure gives one without details (RSP-002); a result is sent as `structuredContent`, and as JSON text for clients that read only text.
- A tool's `params` bind as an agent's tools' do, from `request` and `session`. A request without the header above has no `customerId`: the parameter stays out of the tool's schema, and a call of the tool is rejected, rather than run for the customer the client names, or for none (LMCP-003).
- Its events follow the HTTP listener's: `tool.completed`, `tool.rejected`, with why, and `tool.failed`, and `session.unmapped` for a session mapping that fails.
- A tool's `Progress` block tells a client that asks for progress of the run's events ([the streaming proposal](streaming.md)).
- It refuses a request that a web page could send it through DNS rebinding, by its `Host` and `Origin` headers (LMCP-009).
- Not built yet: authorization with OAuth 2.1, as the MCP specification describes; and the stdio transport, which needs the logs kept off standard output (CLI-008). Until the listener authorizes its callers, a header such as the one above is only as good as what stands in front of the listener: it identifies a customer where a gateway sets it, and not where a client can.

## 10. Adding a provider

Supporting another provider does not change the DSL. The DSL knows no block types (DSL-020): each comes from the manifest of a component package. A Mistral provider, for example, would be a package `@tessere/model-mistral` with a type `MistralModel` of kind `model`, whose manifest declares the settings Mistral needs. Listing the package in a distribution's `services.yaml` (CORE-022) makes `MistralModel(...)` with its `Config` available, checked and completed like any other type. Agents, prompt steps and the DSL stay as they are (MDL-001, AGT-042). `BedrockModel` was added this way, after the first two. Section 18 proposes the next, `OpenRouterModel`.

The type name says which provider a model is, as `ConsoleSink` and `SplunkSink` say which sink a `Logger`'s sink is. A model type's manifest, in short:

```yaml
# Manifest of @tessere/model-anthropic (excerpt)
types:
  AnthropicModel:
    kind: model
    export: AnthropicModel
    description: Claude models, through the Anthropic API.
    id: required
    schema:
      type: object
      properties:
        description: { type: string }
        Config:
          type: object
          properties:
            apiKey: { type: string, x-tessere: { expression: instantiation } }
            model:
              type: string
              examples: [claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5, claude-fable-5-2]
              x-tessere: { expression: instantiation }
            effort: { enum: [low, medium, high, xhigh, max] }
            maxTokens: { type: integer, minimum: 1, default: 16000, x-tessere: { expression: instantiation } }
            timeout:
              type: integer
              minimum: 1
              default: 120000
              description: Milliseconds one call may take before it fails.
              x-tessere: { expression: instantiation }
            retryCount: { type: integer, minimum: 0, default: 2, x-tessere: { expression: instantiation } }
            baseUrl: { type: string, format: uri, x-tessere: { expression: instantiation } }
            structuredOutput: { type: boolean, default: true }
          required: [apiKey, model]
          additionalProperties: false
      required: [Config]
      additionalProperties: false
    events:
      call.completed:
        level: debug
        message: The model replied
      call.failed:
        level: warn
        message: The call to the model failed
    construct:
      args: [$id, description, Config, $events]
```

The names of the settings every provider has, and of the events, are a convention that the agent SPEC sets for model types (MDL-005, MDL-006), as the convention that sinks have an `enabled` attribute is.

## 11. Changes to existing packages

| Layer           | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Touches                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core            | A workflow describes itself: `IWorkflow.getSignature()` gives its id, description, the schemas of its parameters and result, and the formats of the distribution they may name. The schemas are Tessere's own (`Schema`, in Core), which `@tessere/schema` exports as JSON Schema for a model ([the schemas proposal](schemas.md))                                                                                                                                  | `packages/system/core/src/Workflow.ts`, CORE-009, [core SPEC, section 2](../../packages/system/core/SPEC.md#2-workflow-contract)                                                          |
| Core            | The kinds `model`, without a Core interface, its contract being `@tessere/agent`'s, and `agent`, whose Core interface is `IWorkflow`. `IService.getWorkflow(id)` finds agents too                                                                                                                                                                                                                                                                                   | CORE-019, CORE-038                                                                                                                                                                        |
| Core            | `agent` joins the values every execution has: `EXECUTION_VALUES` becomes `config`, `session`, `workflow`, `agent` and `vars`                                                                                                                                                                                                                                                                                                                                        | `packages/system/core/src/ExecutionContext.ts`, EXC-002, CORE-042, the table of DSL-092                                                                                                   |
| Manifest format | `keysOf` gains `partial: true`: the keys must be properties of the schema, but need not include the required ones. A new special value, `$target`, is the instance that a block written `Type(@id)` refers to. Two new schema options list entries of which a block gives exactly one, `x-tessere.exactlyOne`, or at most one, `x-tessere.atMostOne`: narrow rules the DSL can explain, where CORE-029 rules out `oneOf`. The first text had only the first of them | CORE-018, CORE-020, CORE-029, CORE-031, DSL-063, DSL-107                                                                                                                                  |
| DSL             | Partial `keysOf`; `exactlyOne` and `atMostOne`, with a diagnostic for a block that breaks them; reference cycles reported when a script is validated (DSL-111)                                                                                                                                                                                                                                                                                                      | `packages/system/dsl/src/Validator.ts`, [DSL SPEC, section 11](../../packages/system/dsl/SPEC.md#11-diagnostics)                                                                          |
| Runtime         | The service locator passes `$target`; a new execution starts with `agent` undefined                                                                                                                                                                                                                                                                                                                                                                                 | `packages/runtime/src/ServiceLocator.ts`, `Builder.ts`, `ExecutionContextStore.ts`                                                                                                        |
| service         | The inline collections `Models`, of kind `model`, and `Agents`, of kind `agent`, whose blocks are written directly in `Service` (DSL-126). `getWorkflow` looks in both `Workflows` and `Agents`. Its `Handler` takes `agent = @id` as well as `workflow = @id`, exactly one of them                                                                                                                                                                                 | `packages/components/service/manifest.yaml`, `src/index.ts`                                                                                                                               |
| workflow        | `getSignature()`; `WorkflowStep` in the manifest, so that scripts can run sub-workflows (WF-005)                                                                                                                                                                                                                                                                                                                                                                    | `packages/components/workflow/manifest.yaml`, `src/index.ts`                                                                                                                              |
| listener-http   | A handler's nested `Agent` call, and `atMostOne: [Workflow, Agent]`, since a handler without either only responds; `agent` in the handlers' scope; the listener sets `agent` after an agent's call, and `workflow` after a workflow's; `request.completed`, `request.rejected` and `request.failed` name the agent, and `request.failed` gains the reason `agent`                                                                                                   | `manifest.yaml`, `src/Handler.ts`, `src/HttpListener.ts`, LHTTP-005, LHTTP-012, [logger SPEC, section 6.4](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components) |
| Distributions   | A logger layout that reads a handler's result adds `agent` to the logger's `scope`                                                                                                                                                                                                                                                                                                                                                                                  | `services.yaml`, [logger SPEC, section 8](../../packages/components/logger/SPEC.md#8-layouts)                                                                                             |

The Processor, the expression engines and the DSL's type resolution do not change. The change to Core is a new minor version of every package (VER-008).

## 12. Safety, cost and testing

- **Least privilege.** An agent can only call the workflows and agents its script lists. It cannot make other calls or run code. Bound parameters fix what the model must not choose, such as whose data it reads, and they stay fixed in a run in which they have no value: the tool then fails, rather than run with the model's choice, or without one (AGT-011). Until approvals exist (section 15), the tools of an agent should be read-only or safe to repeat, and the user guide says so. Nothing in a script says which tools those are, so nothing enforces it (section 15).
- **Prompt injection.** What a tool returns, and what a user sends, can try to steer the model. The limits above bound what it can reach, the `Result` check bounds the shape of what it can answer, and the responders decide what the caller gets. A model's output is data: it is never evaluated as an expression (NFR-003). These limits do not hold between an agent's own tools. An agent that has a tool that returns what someone else wrote, such as a ticket or a web page, and a tool that acts outward with arguments the model chooses, such as sending a message, can be steered by the first into misusing the second, and bound parameters do not prevent that. Give an agent that reads untrusted text no tool that acts outward: let a workflow carry what the agent found, checked against its `Result`, to the step that acts.
- **The caller's account of a conversation.** An agent's `messages` are what its caller says was said before. An `assistant` turn among them is not checked to be the model's. A client that keeps the history itself, as the chat page of `examples/hello-agent` does, can therefore put words in the assistant's mouth. That is harmless where the conversation is the client's own and the tools are bound to the caller, and it is not where instructions rely on what the assistant said earlier. Conversations kept by the service (section 15), as [the draft proposal for memory](ai-agent-memory.md) describes them, would close it.
- **Secrets.** API keys come from the service's `Config`, as placeholders (DSL-004, CONN-004), and never appear in events (LOG-025).
- **Personal data.** In the log, prompts and answers appear only in `message.generated`, at `trace`. The rules an organization sets for log fields apply to them (OQ-20). What leaves the service is another matter: a provider receives the instructions, the prompt, the earlier turns and every tool's result in full. A value a schema marks `sensitive` stays out of events (SCH-009), not out of what the model reads (section 15).
- **Determinism.** The templates of prompt steps follow DSL-102. A model's answer is recorded in the state, as a connector's response is, so that a durable workflow does not ask again (DUR-004, DUR-005).
- **Cost.** Each model call reports its tokens in `call.completed`, with the session and workflow it belongs to (OBS-002). `maxTurns`, `timeout`, `maxTokens` and `tokenBudget` bound what one run can spend. What one run spent in all is not reported, `call.completed` is written at `debug`, and nothing bounds what many runs spend together, such as those of one caller (section 15).
- **Testing.** Model types are tested against a local stand-in for the provider's API, through the SDKs' `baseURL`; the agent loop with a scripted model that implements `IModel`; and agents end to end in `packages/qa`, against a stand-in too (NFR-017, NFR-019). Every new package meets the 80% coverage of NFR-016. `tessere test` replaces a model by its id with a `Model(@id)` mock, whose replies the test gives ([Testing](../testing.md#testing-an-agent)). Such a test shows that an agent's tools, their parameters and its `Result` work together. It cannot show that a real model would choose those tools, or answer well (section 15).

## 13. Alternatives considered

- **One `Model` type with a `provider` attribute,** such as `Model(claude)` with `provider = "Anthropic"` and a `Config`. It reads as one concept, but each provider needs its own settings, and manifests cannot make `Config`'s schema depend on an attribute: CORE-029 rules out conditional schemas. It would need a new manifest option that takes the type of `Config` from the attribute, and support for it in the DSL, to do what a type name already does.
- **Calling agents with `Workflow(@id)`, and reading their result as `workflow`.** No new manifest option and no new execution value, but it blurs the line that the separate `Agent` type, of its own kind, draws for readers.
- **A `Tool(@id)` type for tools.** One spelling for workflows and agents, but it suggests that tools are something defined apart from workflows, and it needs references that accept several kinds.
- **A model as a connector, called by `ConnectorStep`.** Enough for one call, but a loop of calls and tools cannot be written in a workflow's steps, and a connector performs one operation per call (CONN-001).
- **An agent as a step type only.** A listener could not start it, it could not be a tool, and it would have no parameters or result of its own.
- **An agent as a listener.** Agents do not receive events from outside: they are started by them.
- **The SDKs' agent loops.** See section 8.
- **The model contract in Core.** See section 7.
- **Agents of kind `workflow`, and models of kind `connector`.** Fewer changes to `Service`, but readers could not tell agents from workflows, nor models from connectors, and `tessere validate` could not check that `model = @x` refers to a model.
- **The model type spends the budget,** in `AbstractModel`, which every call already passes through. Considered in the review (section 17). It is one place, but a model type would then need the execution context, which changes how every model type is constructed, and a model that is not an `AbstractModel`, such as the stand-in of a test, would not count. The agent and the prompt step, the two callers of a model, spend instead (AGT-012).
- **A bound parameter without a value is not given, and the tool runs.** Considered in the review. It lets a script pass on an optional parameter as it is, but a workflow whose parameter is optional then runs without the limit the script meant, such as for every customer. The tool fails instead, and a script that wants a value writes the default in the expression (section 5).

## 14. Phases

Phases 1 to 4 were delivered together, on 2026-11-18. They are phase P5 of the [roadmap](../../SPEC.md#8-roadmap), with streaming.

| Phase                      | Delivered                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Foundations             | The changes of section 11                                                                                                                                                                                                                                                                                                                                                |
| 2. Models and prompt steps | `@tessere/agent` with `IModel`, `AbstractModel` and `PromptStep`; `@tessere/model-anthropic` and `@tessere/model-openai`, both at once, to prove that the contract is neutral                                                                                                                                                                                            |
| 3. Agents                  | `Agent` with its tools, limits and `tokenBudget`; `AgentStep`; the handler's `Agent` call and the `agent` value                                                                                                                                                                                                                                                          |
| 4. MCP listener            | `@tessere/listener-mcp`                                                                                                                                                                                                                                                                                                                                                  |
| Since                      | Streaming a run to a client (RSP-004, [the proposal](streaming.md)); MCP servers as tools, through the MCP connector ([the draft proposal](mcp-connector.md)); prompts in files, as `%file("...")%`; a model type for Amazon Bedrock; `tessere test` with models replaced by mocks ([the test SPEC](../../packages/components/test/SPEC.md), [the proposal](testing.md)) |
| Later                      | Replying early (RSP-003); conversation memory; approvals and durable agents (DUR-002, DUR-007); debug points (CORE-011); OpenTelemetry spans (OBS-003); the providers' own tools, such as web search; model types for Google Vertex AI, Microsoft Foundry and Azure OpenAI; a model type for OpenRouter, which section 18 proposes; and what section 15 leaves to decide |

Orchestration by scripts grows with the workflow component's steps: conditions and bundles are there, branching and running steps for each item are still to come (WF-010, WF-011).

## 15. Open questions

The questions the first text asked are in the specification now, with one exception:

| Question                    | In the specification                                                                                                                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversations and memory    | [OQ-27](../../SPEC.md#oq-27-conversations-and-memory), open. An agent is stateless: earlier turns come in as `messages`, from the caller. A draft answer is in [its own proposal](ai-agent-memory.md) |
| Approving actions           | OQ-28, open                                                                                                                                                                                           |
| Prompts in files            | OQ-29, resolved: `%file("path")%` reads a text file beside the script when the service starts                                                                                                         |
| Long runs over HTTP         | OQ-30, partly resolved: a run a client waits for is streamed. Replying early is still open                                                                                                            |
| The providers' own features | OQ-31, open. It now also asks about refusal fallbacks, and about other platforms                                                                                                                      |
| The Standard Distribution   | Not a question any more: it includes the agent component, the three model types and the MCP listener (AGT-043)                                                                                        |
| Durable agents              | OQ-32, open                                                                                                                                                                                           |
| Handoffs                    | OQ-33, open                                                                                                                                                                                           |
| Evaluator loops             | OQ-34, open                                                                                                                                                                                           |

The review (section 17) adds these. None is in the specification yet. Each has a recommendation.

- **What the model may read of a tool's result.** A tool's result goes to the provider in full, whatever its `Result` marks `sensitive`. Recommendation: leave out of a tool's result what the target's `Result` marks `sensitive`, as events do, unless the tool's call says the model may read it. A script then chooses to send such a value, rather than sending it without knowing.
- **Tools that change something.** Nothing tells a tool that reads from one that writes, so the loop treats them alike: it runs a turn's calls at once, and a model that is told a tool failed may call it again, after a failure that came too late to undo. Recommendation: an entry on the tool's call, or on the workflow, that says the tool changes something. Such tools run one at a time; an MCP listener passes the mark on to its clients, as MCP's tool annotations; and it is where approvals (OQ-28) attach.
- **Failures a tool means its caller to see.** Every failure of a tool but rejected arguments reaches the model as "The tool failed" (RSP-002). A workflow's own outcomes, such as an order that does not exist, look the same as a crash, so the model tries again or guesses. Recommendation: a way for a workflow to fail with a code and a message that are meant for its caller, which an agent gives its model, and an MCP listener its client. Every other failure stays without details.
- **The size of a conversation.** A tool's result has no limit, the conversation only grows, and a conversation that outgrows the model's context window is reported as `MODEL_TRUNCATED`, a reply cut off at its maximum number of tokens. Recommendation: a limit on a tool's result, beyond which the model is told that it was cut; and an error code of its own for the context window. Summarizing earlier turns is at odds with the rule that a conversation is only added to (section 7), so it is a decision of its own.
- **What a run cost, and limits across runs.** Tokens are reported for each call, at `debug`. Recommendation: the totals of a run, with the agents it called, on `agent.completed` and `agent.failed`, as public fields; and metrics for each model and agent, which OBS-004 does not name yet. Limits for a caller, or over time, belong to listeners, which know the caller.
- **Whether a budget counts or costs.** A `tokenBudget` counts tokens, and a token read from a provider's cache counts as any other, though it costs a fraction. Recommendation: leave it a count, which is the same for every provider, and say so where it is documented, as is done now. A budget in money needs prices, which Tessere does not have.
- **A provider that fails, or declines.** A call is retried `retryCount` times, and then the run fails; a refusal ends the run. Recommendation: a model type that tries other models in order, which needs no change to the DSL or to agents, since a reply that another model made is already sent from its neutral parts (MDL-002). Anthropic's server-side fallbacks for refusals belong to OQ-31. OpenRouter can try other models itself, from a list in the request, but only models it serves, with the one key, so it doesn't replace such a type (section 18).
- **Input other than text.** A user's message in the model contract is text, so an agent or a prompt step cannot be given an image or a document, such as an invoice the filesystem listener received. Recommendation: decide the shape of a message's parts before more model types are written, since every one of them has to follow a change to the contract. That goes for `OpenRouterModel` too (section 18).
- **Evaluating with a real model.** The tests of a script replace its models, so they cannot show that a change to instructions, or another model, still gives good answers. Recommendation: a way to run chosen tests against the script's real models, apart from the tests that run on every change, with checks on the result rather than on the turns.

## 16. Accepting the proposal

Accepting the proposal changed the specification in these ways:

- Its requirements were added under new prefixes: `AGT-` for agents, `MDL-` for models and `LMCP-` for the MCP listener.
- The requirements of section 11 were changed: CORE-009, CORE-018, CORE-019, CORE-020, CORE-029, CORE-031, CORE-038, CORE-042, EXC-002, DSL-063, DSL-092, DSL-107, LHTTP-005 and LHTTP-012.
- The naming table in [packages/components/SPEC.md](../../packages/components/SPEC.md#naming) got a row for models: `model-<type>`, such as `model-anthropic`.
- The glossary got Agent, Model, Tool and Turn. It does not have Prompt step yet.
- Each new package got its `SPEC.md`, and the documentation got a section of the [User Guide](../user-guide.md), the new blocks in the [Reference](../reference.md), the new kinds in [Internals](../internals.md), and the new events in [section 6.4 of the logger SPEC](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components).
- The design moved into [examples/extended/index.tess](../../examples/extended/index.tess) first, and the example of section 3 became [examples/hello-agent](../../examples/hello-agent/index.tess). [examples/hello-mcp](../../examples/hello-mcp/index.tess) shows the MCP listener.
- The open questions of section 15 became OQ-27 to OQ-34.

The review of 2026-11-27 changed AGT-006, AGT-008, AGT-011, AGT-012, AGT-030 and LMCP-003 (section 17).

## 17. Review, 2026-11-27

The proposal was reviewed against the SPECs and the code of the packages it adds, and of what it changes in others. What could be run was run: the tool call of a workflow, built in code as section 5's example is, and one request through a script of the review's own, against a stand-in for the provider, for the log of section 3. The rest was read. Each finding says which. The claims about Anthropic's API were checked against its documentation as it stood: `output_config.format`, the levels of `effort`, the model ids, and that current Claude models reject a forced `tool_choice`. The revisions of the MCP specification, and OpenAI's levels of `effort`, were not checked.

The review itself changed no code. The three defects were fixed after it, each with tests in its package, and all three with a script end to end in `packages/qa`.

### Defects, fixed since

Each of these went against what this proposal says, so each was a fault of the implementation, not a decision to take. Each is described as the review found it, with how it was fixed.

1. **A bound parameter without a value was the model's to choose.** Ran. A tool's call left out of its bound parameters every one whose expression gave `undefined`, such as `customerId = {{ params.customerId }}` for an agent that was not given a `customerId`. The parameter then stayed in the tool's input schema, and what the model gave for it was used. A tool built as section 5's `find-orders`, bound from parameters without a `customerId`, listed `customerId` as a required argument, and ran with the `"someone-else"` it was given. The MCP listener's tools did the same for a client, which was read: with the listener of section 9, a request without the `x-customer-id` header found `customerId` among the tool's arguments, since a session mapping leaves out an attribute without a value. The binding that keeps a caller to its own data failed exactly when the caller was not known.

   Fixed: every key the script writes is bound, in every run. It is left out of the schema whatever its value, what the model or the client gives for it is never used, and a call of a tool with a bound parameter that has no value fails without running its target. A model is told that the tool failed (AGT-013); an MCP client's call is rejected, as `tool.rejected` with the reason `mapping`. The target does not run without the value either (section 13). AGT-011 and LMCP-003 say so.

2. **A specialist went on after its caller's run had ended.** Read. Section 6 says that a caller's `timeout` bounds the agents it calls. The caller only stopped waiting. Each agent made a timer of its own, and a tool's run was given no signal, so a specialist went on calling its model, for an answer nobody would read, until its own `timeout` or `maxTurns`. A `PromptStep` in a tool's workflow went on in the same way.

   Fixed: an agent keeps the signal of its run under a `ScopeKey` for the code it runs, as it keeps its budget. The run of an agent it called ends when that signal does, with `AGENT_CANCELLED`, reported as `agent.cancelled`, and the call of a prompt step is aborted, which fails the step with the same code. The other steps of a workflow still cannot be cancelled (WF-007). AGT-006, AGT-008 and AGT-030 say so.

3. **The budget missed the prompt steps of a tool's workflow.** Read. AGT-012 said that every model call spends from every budget around it, but only an agent spent. A `PromptStep` asked its model without looking at a budget, so a tool whose workflow classifies or summarizes with a prompt step spent outside the `tokenBudget` of the agent that called it.

   Fixed: a prompt step finds the budget around it through the execution context, spends from it, and fails with `AGENT_BUDGET`, without asking its model, when nothing is left. AGT-012 now also says what the review found unsaid: which tokens a call spends, and that a budget is checked before each call, so that a run can go over it by the calls in flight (section 6).

### What the design leaves open

These are not faults of the implementation: the first text did not decide them, or did not see them. Each is read, not run. Section 12 says what each means for a script today, and section 15 holds the decisions, each with a recommendation.

- **An agent's `messages` are trusted as the conversation.** A caller can give turns the assistant never wrote.
- **Everything a tool returns goes to the provider,** values marked `sensitive` included. The first text spoke of personal data in the log only.
- **Prompt injection between an agent's own tools.** The limits of section 12 bound what an agent can reach, not how one tool's result steers the use of another.
- **No tool is known to change something.** The advice to give agents tools that are safe to repeat cannot be checked, and the loop runs a turn's tools at once whatever they do.
- **A tool's failure tells the model nothing,** unless its arguments were rejected.
- **A conversation has no bound but the model's context window,** and reaching it is reported as a reply cut off.
- **Cost is reported for each call, at `debug`,** and is not bounded across runs.
- **A provider's failure, or refusal, ends the run.** The first text's table said that Anthropic's refusal fallbacks would be on; they are not used.
- **A model reads text only.**
- **No test runs a real model.**

### Smaller findings

- **The two timeouts have the same default.** An agent's run may take 120 seconds, and so may one call of its model, which is tried again twice. Under the defaults, the run's timeout ends a slow call before the model's own timeout, or its retries, can act. A run's default could be a multiple of a call's.
- **`maxTokens` is 16,000 for a reply that includes the model's thinking,** on models that always think, and a reply cut off ends the run. Replies are streamed, so a larger default would not run into an HTTP timeout.
- **An answer of the wrong shape on the last turn** is reported as `AGENT_TURN_LIMIT`, "did not answer within N turns", rather than as a result that does not match: the turn that would repair it is not there.
- **`maxTurns` bounds turns, not tool calls.** One turn can ask for any number of tools, which run at once, each of which may be an agent.
- **The glossary lacks Prompt step,** which section 16 said it would get.
- **The example of section 9 identifies a customer by a header,** on a listener that does not authorize its callers yet. The text now says what that is worth.

## 18. OpenRouter, proposed 2026-12-13

Not implemented. `OpenRouterModel` doesn't exist yet, so `tessere validate` can't check the script here as it stands. It was validated with `OpenAIModel` in its place, without the settings only OpenRouter has. What this section says of OpenRouter comes from its documentation, as it stood on 2026-12-13, and hasn't been tried against its API.

[OpenRouter](https://openrouter.ai/docs/quickstart.md) is a gateway to the models of many providers, with one API, one key and one bill. A model's id names who made it, such as `openai/gpt-5.2`, and OpenRouter chooses which **provider**, a company that runs the model, answers each request. A service can then change to a model of another maker by changing `model`, and try models for which Tessere has no type.

The proposal is a package, `@tessere/model-openrouter`, with a type `OpenRouterModel` of kind `model`, added as section 10 describes. Agents, prompt steps and the DSL don't change (MDL-001, AGT-042).

```text
Service
  name = "Support assistant"

  Config
    port = %env(PORT, "8080")%
    openrouter_api_key = %secret(OPENROUTER_API_KEY)%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(ask)
        method = "POST"
        path = "/ask"

        Handlers
          Handler
            Agent(@assistant)
              params
                question = {{ request.body?.question }}

            Responders
              Responder(answer)
                body
                  answer = {{ agent.answer }}

  OpenRouterModel(gateway)
    Config
      apiKey = {{ config.openrouter_api_key }}
      model = "openai/gpt-5.2"
      // Only providers that keep nothing, and these two first.
      zeroDataRetention = true
      providerOrder = ["azure", "openai"]

  Agent(assistant)
    model = @gateway
    instructions = "You answer customers' questions, in a few sentences."
    prompt = {{ params.question }}

    Params
      question: string

    Result
      answer: string
```

### Why a type of its own

OpenRouter accepts requests in OpenAI's form, so `OpenAIModel` with `baseUrl = "https://openrouter.ai/api/v1"` may nearly work. It was not tried. It falls short in three ways:

- **It has nowhere to say where the conversation may go.** Which providers may answer, and what they may do with the data, are settings of each request, which `OpenAIModel` doesn't send.
- **It would report the wrong provider.** Spans and metrics would name `openai`, and a reply would be kept as OpenAI's own form, to be replayed to a model at OpenAI itself.
- **It is OpenAI's.** What it does when OpenAI's API changes would be decided for OpenAI, not for a gateway that follows it.

The package stands on its own (COMP-001 to COMP-004): it doesn't depend on `@tessere/model-openai`, nor share a library with it, though some of their code will look alike.

### The API and the SDK

`OpenRouterModel` calls OpenRouter's [Responses API](https://openrouter.ai/docs/api_reference/responses/overview.md), streamed (MDL-007). The API keeps no conversation: it refuses `store: true` and `previous_response_id`, and takes the whole conversation on every turn, which is what Tessere sends anyway (section 7). [Reasoning items are sent back](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens.md) as they came, as MDL-002 asks. The table of section 7 applies as it does to OpenAI's Responses API.

It calls it through `openai`, the SDK that [OpenRouter documents for this](https://www.openrouter.ai/docs/guides/community/openai-sdk.md), which is under Apache-2.0 (NFR-021) and which `@tessere/model-openai` already installs. OpenRouter has an SDK of its own, `@openrouter/sdk`. AGT-041 asks for a provider's official SDK, so accepting this section amends it to allow the SDK a provider documents for its API.

### Settings

The settings every provider has keep their names and defaults (MDL-006): `apiKey`, `model`, `maxTokens`, `timeout`, `retryCount`, `baseUrl` and `structuredOutput`. So does `effort`. These are OpenRouter's, sent in the request's [`provider` object](https://openrouter.ai/docs/guides/routing/provider-selection.md):

| Setting             | Default | Meaning                                                                                         | Sent as           |
| ------------------- | ------- | ----------------------------------------------------------------------------------------------- | ----------------- |
| `dataCollection`    | `deny`  | Whether providers that may collect data, such as to train models, may answer: `allow` or `deny` | `data_collection` |
| `zeroDataRetention` | `false` | Whether only endpoints with zero data retention may answer. Sent only when true                 | `zdr`             |
| `providers`         |         | The only providers that may answer                                                              | `only`            |
| `ignoreProviders`   |         | Providers that may not                                                                          | `ignore`          |
| `providerOrder`     |         | Providers to try first, in this order                                                           | `order`           |
| `providerFallbacks` | `true`  | Whether another provider of the same model is tried when one fails                              | `allow_fallbacks` |

- **`dataCollection` is `deny` by default,** though OpenRouter's own default is `allow`. A script says so when its data may be collected, rather than sending it without knowing. The price is that a model with no provider that qualifies can't be called until the script allows it, and the Reference says so.
- **`zeroDataRetention` only tightens.** [A request can ask for it, but can't turn off](https://openrouter.ai/docs/guides/features/zdr.md) what the account requires, so `false` sends nothing. The account's settings may still let in endpoints that keep data for safety checks.
- **The lists take a list, or one text with commas between its items,** as an environment variable usually holds them, as `brokers` does for Kafka.
- **The class applies the defaults too,** not only the manifest, whose defaults don't reach a service in TypeScript that constructs the type itself. Without that, such a service would lose `deny` without knowing.

These settings are a provider's own features in `Config`, which OQ-31 asks about. They are offered on purpose, since where a conversation goes is a decision for whoever writes the script. They don't make an agent less neutral: only the model's block holds them. OQ-31 stays open for the rest, OpenRouter's plugins and server-side tools included.

### What the type must do

- **Ask for what a request needs.** By default OpenRouter may choose a provider that ignores a parameter it doesn't know. With tools, or the shape of an answer, the type sends `require_parameters: true`, as [OpenRouter advises](https://openrouter.ai/docs/guides/features/structured-outputs.md). How strictly a schema is followed still differs between providers, so Tessere's own checks stay the guarantee (MDL-004).
- **Take nothing of OpenAI's from the environment.** The SDK reads `OPENAI_BASE_URL`, `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID` where it isn't told otherwise, which would send OpenRouter's key to another address, or OpenAI's ids to OpenRouter. The type always gives it an address, and `null` for the other two. The SDK also reads `OPENAI_CUSTOM_HEADERS`, whose headers can replace even `Authorization`. The type must keep them out of its requests, with a test for each of the four.
- **Fail when a reply fails part way.** [An error can come after the status 200](https://openrouter.ai/docs/api_reference/errors-and-debugging.md), as `response.failed`. The SDK gives that back as a response whose `status` is `failed`, not as an error, so the type must check it and fail the call, with `call.failed` and `MODEL_CALL_FAILED` (MDL-005).
- **Name itself `openrouter`,** in `gen_ai.provider.name` and on the replies it keeps. A reply it made is then never sent in its own form to another type's model, nor the reverse (MDL-002).
- **Not say who is calling.** OpenRouter takes headers that name an application, `HTTP-Referer` and `X-OpenRouter-Title`. The type sends neither, since nobody asked it to tell a third party about the service.

### What leaves the service

Section 12 says that a provider receives the whole conversation. Here two parties do: OpenRouter, and the provider it chooses, which may be another one on the next turn. [OpenRouter says](https://openrouter.ai/docs/guides/privacy/data-collection.md) that it doesn't keep prompts and answers unless the account opts in, and that it always keeps metadata, such as token counts. A service whose data may go only to named companies sets `providers`.

### To check while implementing

OpenRouter's documentation doesn't settle the first four of these, and the last is for OpenTelemetry's:

- Whether `include: ['reasoning.encrypted_content']` is accepted, and whether it is needed for reasoning to come back in a form that can be sent again.
- Which levels of `effort` the API takes. Its [Responses page](https://openrouter.ai/docs/api_reference/responses/reasoning.md) lists four, and its [page on reasoning](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens.md) seven, of which each model takes some.
- Whether a conversation's reasoning is accepted when the next turn goes to another provider. If not, an agent with tools needs one provider for a whole run.
- Whether `require_parameters`, with everything else the type sends, leaves out providers that would have answered well.
- Whether OpenTelemetry's conventions for generative AI have a name of their own for OpenRouter in `gen_ai.provider.name`.

### Testing

As for every model type: unit tests, with the real SDK, against a stand-in for the API that the test starts (NFR-017). They cover the `provider` object with and without each setting, the default of `dataCollection` through the manifest and through the class, the environment's variables, a failure in mid-stream, and a conversation that another type's model began.

### Left open

- **Other models when one fails.** OpenRouter takes a list, [`models`](https://openrouter.ai/docs/guides/routing/model-fallbacks.md), and tries them in order. Recommendation: not in the first version. Section 15 recommends a model type that tries other models whatever their provider, which would do this and more. If that isn't built, `models` is a setting to add.
- **Cost.** OpenRouter gives what a call cost, in credits, with its usage. `call.completed` is the same for every model type (MDL-005), so it has no place for it. Recommendation: leave it with section 15's question of what a run cost.

### Accepting this section

- AGT-041 allows the SDK that a provider documents for its API, beside its official one. AGT-043 names the OpenRouter model type among those of the Standard Distribution, which includes it.
- The package gets its `SPEC.md`, with requirements under `MDL-`, whose ids are given then.
- The lists of packages, model types and events gain it: `SPEC.md`, [the components SPEC](../../packages/components/SPEC.md#naming), [the agent SPEC](../../packages/components/agent/SPEC.md#3-models), [the logger SPEC](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components), `CONTRIBUTING.md` and the root `README.md`.
- The [Reference](../reference.md) and the [User Guide](../user-guide.md#llm-models) describe the type, its settings and where the data goes.
