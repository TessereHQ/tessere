# Proposal: AI agents in Tessere

Status: accepted and implemented, 2026-11-18. The specification now holds its requirements: [SPEC.md, section 3.8](../../SPEC.md#38-models-and-agents), and the SPECs of `@tessere/agent`, the model packages and `@tessere/listener-mcp`. Where the implementation differs from this text, the specification is authoritative.

This proposal describes how Tessere could run AI agents: services in which a large language model (LLM), reached through the Anthropic or OpenAI SDK, decides what to do. It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted.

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

## 1. Summary

Listeners bring events in, connectors call out, and workflows decide what happens in between ([request flow](../../SPEC.md#23-request-flow)). **An agent is a workflow whose steps a model chooses at run time, and whose tools are the project's other workflows, or other agents.** Agents therefore need no third way of interacting with the outside world. They need a model to think with, and the workflows the project already has.

To the framework, an agent is a workflow: it implements `IWorkflow`, is started by its id with parameters, and returns a result (CORE-009, CORE-010). The Processor, the execution context and the listener–workflow boundary stay as they are. To the script author, an agent is its own thing: it is declared in an `Agents` collection, called with `Agent(@id)`, and its result is read as `agent`.

The proposal adds four packages:

| Package                    | Provides                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `@tessere/agent`           | `Agent`, its tool calls, `AgentStep` and `PromptStep`; the model contract `IModel` and `AbstractModel` |
| `@tessere/model-anthropic` | `AnthropicModel`: Claude models, through `@anthropic-ai/sdk`                                           |
| `@tessere/model-openai`    | `OpenAIModel`: OpenAI models, through `openai`                                                         |
| `@tessere/listener-mcp`    | `McpListener`: workflows and agents as tools for agents elsewhere, over the Model Context Protocol     |

It changes existing packages in small ways (section 11): a workflow can describe its parameters and result, Core gets the kinds `model` and `agent` and the execution value `agent`, and the manifest format gets three options. It is delivered in phases, starting with the models and `PromptStep`, then agents, then the MCP listener (section 14).

## 2. How agents fit

| Concept                        | In Tessere                                                                              | Why it fits                                                                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| LLM model                      | `AnthropicModel`, `OpenAIModel`, of a new kind `model`, in `Models [ ]`                 | It holds a key, a model id, limits, retries and events, as a connector does (CONN-001 to CONN-006), but offers the turn-based contract an agent needs |
| Agent                          | `Agent`, of a new kind `agent`, which implements `IWorkflow`, in `Agents [ ]`           | Parameters in, result out: a listener starts it through the same `workflowResolver` as a workflow                                                     |
| Calling an agent               | `Agent(@id) { params = ... }` in a listener's handler; `AgentStep` in a workflow        | Its parameters are checked against the agent's `Params`, as a `Workflow(@id)` call's are against the workflow's (DSL-063)                             |
| An agent's result              | `agent`, beside `config`, `session`, `workflow` and `vars` (EXC-002)                    | Named after what produced it, as `workflow` is                                                                                                        |
| Tool                           | A workflow or an agent, listed in an agent's `Tools` as `Workflow(@id)` or `Agent(@id)` | There is no tool type: a workflow's id, description, `Params` schema and result already are a tool's name, description, input schema and output       |
| One model call                 | `PromptStep`, a step type                                                               | Classify, extract or summarize inside a deterministic workflow; the output goes into `state`, as a connector's response does                          |
| Structured answer              | The agent's `Result` schema                                                             | Sent to the provider as structured output, and checked as any workflow's result is (WF-008)                                                           |
| Agents elsewhere using Tessere | `McpListener`, a listener                                                               | An MCP tool call is an event that starts a workflow or an agent, which is what a listener does (LSN-001 to LSN-010)                                   |

A workflow is already a well-described tool. Its parameters are a JSON Schema that the workflow checks before it runs (WF-002), so a model that calls a tool with bad arguments gets a precise list of problems back, and the tool never runs with them. Its steps call other systems through connectors, with the logging, events and later debugging every workflow has. An agent can only do what the workflows it lists can do.

## 3. A complete example

A shipping assistant: an HTTP route hands a customer's question to an agent, which uses one workflow as its tool and answers in a fixed shape. It needs only an Anthropic API key, since its tool calls no other system. It is written against the manifests this proposal adds, so it shows how a script would look; it cannot run yet.

```hcl
/*
The smallest agent: an HTTP route hands a customer's question to an agent,
which uses one workflow as its tool and answers in a fixed shape.

Run it with:
  ANTHROPIC_API_KEY=... tessere run --script examples/hello-agent/index.tess

Then ask it something:
  curl -X POST localhost:8080/ask -H 'content-type: application/json' \
    -d '{"question":"What does it cost to send a 2 kg parcel to Germany?"}'
*/
Project {
  title = "Shipping assistant"

  Config {
    port = %env(PORT, "8080")%
    anthropic_api_key = %secret(ANTHROPIC_API_KEY)%
  }

  // The model the agent thinks with.
  Models [
    AnthropicModel(claude) {
      Config {
        apiKey = {{ config.anthropic_api_key }}
        model = "claude-opus-5-5"
      }
    }
  ]

  Listeners [
    HttpListener(api) {
      Config {
        port = {{ config.port }}
      }

      Routes [
        Route(ask) {
          method = "POST"
          path = "/ask"

          Handlers [
            Handler {
              // Calls the agent. Its result is kept as agent, for the
              // responders below.
              Agent(@shipping-assistant) {
                params = {
                  question = {{ request.body?.question }}
                }
              }

              Responders [
                Responder(answer) {
                  body = {
                    answer = {{ agent.answer }}
                  }
                }
              ]
            }
          ]
        }
      ]
    }
  ]

  Agents [
    Agent(shipping-assistant) {
      description = "Answers questions about shipping costs"
      model = @claude
      instructions = "You answer questions about the cost of shipping parcels. Use the shipping-cost tool for every price, and never guess one."
      prompt = {{ params.question }}

      Params {
        schema = {
          type = "object"
          properties = {
            question = { type = "string" }
          }
          required = ["question"]
        }
      }

      // The shape of the answer: asked of the model as structured output,
      // and checked like any workflow's result.
      Result {
        schema = {
          type = "object"
          properties = {
            answer = { type = "string" }
          }
          required = ["answer"]
        }
      }

      // The agent's tools are workflows of this project, or other agents.
      // The model sees shipping-cost as a tool: the workflow's id is the
      // tool's name, its description the tool's, and its Params schema the
      // tool's input.
      Tools [
        Workflow(@shipping-cost)
      ]

      maxTurns = 4
    }
  ]

  Workflows [
    Workflow(shipping-cost) {
      description = "Calculates the cost of shipping a parcel, in euros"

      Params {
        schema = {
          type = "object"
          properties = {
            weight = {
              type = "number"
              exclusiveMinimum = 0
              description = "The parcel's weight in kilograms"
            }
            country = {
              enum = ["NL", "DE", "FR"]
              description = "The destination, as an ISO country code"
            }
          }
          required = ["weight", "country"]
        }
      }

      Result {
        schema = {
          type = "object"
          properties = {
            cost = { type = "number" }
            currency = { const = "EUR" }
          }
          required = ["cost", "currency"]
        }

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
      }
    }
  ]
}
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

The app log at `debug`, abbreviated to the event names. Every record has the same session id (EXC-001), and names the agent or workflow that wrote it:

```
request.received
agent.started        shipping-assistant
call.completed       claude, with its tokens
turn.completed       turn 1, stopped for tool calls
workflow.started     shipping-cost
workflow.completed   shipping-cost
tool.completed       shipping-cost
call.completed       claude, with its tokens
turn.completed       turn 2, ended
agent.completed      shipping-assistant
request.completed    200, agent shipping-assistant
```

## 4. One run of an agent

When an agent is started, by a listener, by an `AgentStep` or by another agent:

1. It checks its parameters against its `Params` (WF-002), reusing the checking of the standard `Workflow`, and emits `agent.started`.
2. It builds its tool list, once for the agent, from the calls in its `Tools`. A tool's name is the id of the workflow or agent, which fits both providers' rules for tool names (letters, digits, `_` and `-`, at most 64 characters). Its description is the call's own `description`, else the one the workflow or agent has. Its input schema is the `Params` schema, without the parameters the script binds (section 5).
3. It runs its loop, for at most `maxTurns` turns. Each turn calls the model with the instructions, the conversation so far, the tools and the `Result` schema:
   - When the model calls tools, the agent runs each tool's workflow or agent in the same execution (EXC-002), each in its own scope (EXC-005), with the bound parameters merged over the model's arguments. Calls of one turn run concurrently. A tool that rejects its parameters with a `WorkflowParamsError` gives the model the list of problems; a tool that fails otherwise gives it an error without internal details (RSP-002). The results of a turn go back to the model together, in one message.
   - When the model answers, the agent checks the answer against `Result` (WF-008). An answer that doesn't match gets one more turn, with the problems; if that one doesn't match either, the run fails with `WorkflowResultError`.
4. A run that cannot finish ends with an `AgentError`, a `DomainError` (CORE-004) with one of these codes:

   | Code                | When                                                                  |
   | ------------------- | --------------------------------------------------------------------- |
   | `AGENT_TURN_LIMIT`  | `maxTurns` turns have run without an answer                           |
   | `AGENT_TIMEOUT`     | The run took longer than `timeout`                                    |
   | `AGENT_BUDGET`      | The run, with the agents it called, used up its `tokenBudget`         |
   | `MODEL_REFUSED`     | The model declined to answer                                          |
   | `MODEL_TRUNCATED`   | The model's reply was cut off at its `maxTokens`                      |
   | `MODEL_CALL_FAILED` | The provider couldn't be reached, or rejected the call, after retries |

   A listener answers a failed agent as it answers a failed workflow, such as with the HTTP listener's 500 (LHTTP-006).

5. It returns its result, and emits `agent.completed`, or `agent.failed` when it fails.

A timeout cannot cancel a tool's workflow that is already running, since workflows cannot be cancelled yet (WF-007). The agent stops waiting for it and fails; the workflow finishes on its own.

## 5. The new blocks

Each table lists a block's entries with the defaults this proposal suggests. Durations are in milliseconds (NFR-014).

### AnthropicModel and OpenAIModel

A model is written in `Models [ ]` and has an id, which agents and prompt steps refer to. Its `Config` holds its settings, and each provider's type declares its own. The settings that every provider has carry the same names:

| Setting            | Default   | Meaning                                                                                                                                                                                                                         |
| ------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`           |           | The provider's key, from the project's `Config` (`%secret(...)%`, CONN-004)                                                                                                                                                     |
| `model`            |           | The model's id at the provider. The manifest lists current ids as `examples`, for completion                                                                                                                                    |
| `maxTokens`        | `16_000`  | The most tokens one reply may have                                                                                                                                                                                              |
| `timeout`          | `120_000` | Milliseconds one call may take                                                                                                                                                                                                  |
| `retryCount`       | `2`       | How many times a call that fails for a passing reason, such as a rate limit, is tried again                                                                                                                                     |
| `baseUrl`          |           | Another address for the provider's API, such as a gateway                                                                                                                                                                       |
| `structuredOutput` | `true`    | Whether the final answer is asked of the provider as structured output. Off where it isn't available, such as for some models in organizations with customer-managed encryption keys; Tessere then checks the answer on its own |

Settings of one provider only:

- `AnthropicModel`: `effort`, from `low` to `max`, how much the model thinks before it answers.
- `OpenAIModel`: `organization`, and its own `effort` with OpenAI's levels.

```hcl
Models [
  AnthropicModel(claude) {
    Config {
      apiKey = {{ config.anthropic_api_key }}
      model = "claude-opus-5-5"
      effort = "medium"
    }
  }

  OpenAIModel(gpt) {
    Config {
      apiKey = {{ config.openai_api_key }}
      model = {{ config.openai_model }}
    }
  }
]
```

Swapping `model = @claude` for `model = @gpt` in an agent changes the provider and nothing else.

Every model type declares the same events, so that the app log reads token usage the same way for every provider:

| Event            | Level | Data                                                               |
| ---------------- | ----- | ------------------------------------------------------------------ |
| `call.completed` | debug | `model`; `tokens`, with `input`, `output` and `cached`; `duration` |
| `call.failed`    | warn  | `model`, `error`, `duration`                                       |

`AbstractModel` in `@tessere/agent` emits them, so that a model type implements only the call to its provider, as a step type extends `AbstractStep`.

### Agent

| Entry           | Default        | Meaning                                                                                                                                                                                                                                      |
| --------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`   |                | For people, and for the model when the agent is another agent's tool                                                                                                                                                                         |
| `model`         |                | A reference to a model, such as `@claude`                                                                                                                                                                                                    |
| `instructions`  |                | What the agent is and does: the model's system prompt. Evaluated once, when the service starts, so that it is the same on every run and the provider can cache it. Long text can be written as Mustache, `(mus){{ ... }}`, which spans lines |
| `prompt`        | params as JSON | The message the model answers, for each run. `params` is in scope                                                                                                                                                                            |
| `messages`      |                | Earlier turns of a conversation, such as `{{ params.history }}`, before `prompt`                                                                                                                                                             |
| `Params`        |                | As a workflow's (WF-002)                                                                                                                                                                                                                     |
| `Result`        |                | As a workflow's (WF-008), without a resolver: the model's answer is the result. Without it, the answer is text                                                                                                                               |
| `Tools`         |                | The workflows and agents the agent may call, as `Workflow(@id)` and `Agent(@id)`. Optional: an agent without tools is a specialist with its own model and instructions                                                                       |
| `maxTurns`      | `10`           | The most turns one run may take                                                                                                                                                                                                              |
| `timeout`       | `120_000`      | Milliseconds one run may take, including its tools                                                                                                                                                                                           |
| `tokenBudget`   |                | The most tokens one run may spend, including the agents it calls (section 6)                                                                                                                                                                 |
| `parallelTools` | `true`         | Whether the model may call several tools in one turn                                                                                                                                                                                         |
| `logLevel`      |                | As a workflow's (LOG-014)                                                                                                                                                                                                                    |

Its events:

| Event               | Level | When                                                                                        |
| ------------------- | ----- | ------------------------------------------------------------------------------------------- |
| `agent.started`     | debug | A run started, with its `params`                                                            |
| `agent.completed`   | debug | A run ended, with its `result`, `turns` and `duration`                                      |
| `agent.failed`      | error | A run failed, with its `error` and `duration`                                               |
| `turn.completed`    | debug | A turn ended, with `turn`, why it stopped, the tools it called and its `duration`           |
| `tool.completed`    | debug | A tool returned, with `tool`, `turn` and `duration`                                         |
| `tool.failed`       | warn  | A tool failed or rejected its arguments, with `tool`, `turn` and `error`. The model is told |
| `message.generated` | trace | The model's text and tool calls. The only event that holds what the model was asked or said |

To the framework an agent is still a workflow, so its records name it as the workflow they belong to, `log.workflow.id` (EXC-005).

### The agent's tools: Workflow and Agent

The entries of an agent's `Tools` are calls of a workflow or an agent, written `Workflow(@id)` and `Agent(@id)`. Inside `Tools`, `Workflow` and `Agent` mean these calls (DSL-070), as `Workflow` inside an HTTP listener's handler means the call of a workflow, not a workflow. Their ids must be references (DSL-107), so a tool is always a definition from `Workflows` or `Agents`, never one written in place.

| Entry         | Meaning                                                                                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description` | Replaces the workflow's or agent's own description, for the model. Best written to say _when_ to call the tool                                                                                                                                        |
| `params`      | Parameters the script fixes. The model can neither choose nor see them: they are removed from the tool's input schema and merged over its arguments. Their keys must be parameters of the workflow or agent, but need not be all of the required ones |

Bound parameters are how a script keeps a model to the caller's own data. Here the model can look up orders, but only those of the customer the request is for:

```hcl
Tools [
  Workflow(@find-orders) {
    description = "Lists the customer's orders, newest first. Call it when the customer asks about an order."
    params = {
      customerId = {{ params.customerId }}
    }
  }
]
```

### Calling an agent

A listener's handler calls an agent as it calls a workflow, with `Agent(@id)` in place of `Workflow(@id)`. A handler has exactly one of the two. Its `params` are checked against the agent's `Params`, and its result is kept on the execution as `agent`, for the handler's responders and the handlers after it. `workflow` remains the result of the last workflow a handler ran.

A workflow calls an agent with an `AgentStep`, which stores the agent's result under the step's id, as `WorkflowStep` does a workflow's:

```hcl
AgentStep(reply) {
  agent = @shipping-assistant
  params = {
    question = {{ params.text }}
  }
}
```

### PromptStep

One model call in a deterministic workflow, for classifying, extracting, summarizing or translating. Its output is stored under the step's id: the text, or the value that matches its `Output` schema.

| Entry          | Meaning                                                      |
| -------------- | ------------------------------------------------------------ |
| `model`        | A reference to a model                                       |
| `instructions` | The system prompt, optional                                  |
| `prompt`       | The message, for each run. `params` and `state` are in scope |
| `Output`       | The `schema` of the value the model gives. Without it, text  |
| `logLevel`     | As every step's (WF-041)                                     |

```hcl
PromptStep(triage) {
  model = @gpt
  prompt = "Which team should handle this support ticket? {{ params.text }}"

  Output {
    schema = {
      type = "object"
      properties = {
        team = { enum = ["orders", "returns", "spam"] }
      }
      required = ["team"]
    }
  }
}
```

The prompt is a template like any other in a workflow's steps, so it must give the same text on every run (DSL-102). The model's answer is recorded in the state, as a connector's response is.

## 6. Orchestration

Agents can work together in two ways, and both come from what the proposal already has.

### The model orchestrates: agents as tools

An agent's `Tools` can list other agents, as `Agent(@id)`, beside workflows. The orchestrating agent decides which specialist to call, and with what input: the specialist's `Params`, without bound parameters. Each specialist runs its own loop with its own model, instructions, tools and limits, and only its result goes back. That keeps each agent's context small, and lets a cheaper model do routine work. An agent used as a tool takes `params` too, such as `Agent(@order-agent) { params = { customerId = {{ params.customerId }} } }`.

This extends the shipping assistant of section 3 with a packing specialist on a cheaper model. Only the changed and new blocks are shown:

```hcl
Models [
  AnthropicModel(claude) {
    Config {
      apiKey = {{ config.anthropic_api_key }}
      model = "claude-opus-5-5"
    }
  }

  // A faster, cheaper model, for the specialist.
  AnthropicModel(claude-fast) {
    Config {
      apiKey = {{ config.anthropic_api_key }}
      model = "claude-haiku-5-5"
    }
  }
]

Agents [
  Agent(shipping-assistant) {
    description = "Answers questions about shipping parcels"
    model = @claude
    instructions = "You answer questions about shipping parcels. Use shipping-cost for every price, and never guess one. Ask packaging-advisor how to pack an item."
    prompt = {{ params.question }}

    // Params and Result as in section 3.

    Tools [
      // A workflow: the script's own logic gives the price.
      Workflow(@shipping-cost)

      // An agent: it works out its answer with its own model and
      // instructions, and only that answer comes back.
      Agent(@packaging-advisor)
    ]
  }

  Agent(packaging-advisor) {
    description = "Advises how to pack an item so that it arrives undamaged. Call it when the customer asks how to pack something."
    model = @claude-fast
    instructions = "You advise on packing items for shipping: the box, the filling and the label. Answer in three short points."
    prompt = "How should I pack this: {{ params.item }}"

    Params {
      schema = {
        type = "object"
        properties = {
          item = {
            type = "string"
            description = "What is being sent, such as a glass vase"
          }
        }
        required = ["item"]
      }
    }

    Result {
      schema = {
        type = "object"
        properties = {
          advice = { type = "string" }
        }
        required = ["advice"]
      }
    }
  }
]
```

Asked "What does it cost to send a 2 kg glass vase to Germany, and how should I pack it?":

1. **Turn 1.** Claude calls both tools in one turn: `shipping-cost` with `{ "weight": 2, "country": "DE" }`, and `packaging-advisor` with `{ "item": "glass vase" }`.
2. The shipping assistant runs both at once. The workflow gives `{ "cost": 9.5, "currency": "EUR" }`. The advisor runs its own loop on `claude-fast`, one turn since it has no tools, and gives `{ "advice": "..." }`. Only that result reaches the shipping assistant: the advisor's own turns stay out of the assistant's conversation.
3. **Turn 2.** Claude combines both into one answer.

The log shows the nesting, in one session, each record naming the agent or workflow that wrote it: `tool.completed` for `shipping-cost`, then `agent.started`, `call.completed` on `claude-fast` and `agent.completed` for `packaging-advisor`, and `tool.completed` for `packaging-advisor`.

### The script orchestrates: workflows around agents

A deterministic workflow can sequence and route agents with steps. `AgentStep` calls an agent and keeps its result in `state`, so that one agent's draft can be the next one's input. `PromptStep` classifies, and `HaltStep` ends the workflow early. Branching on a value, and running steps for each item or in parallel, come with the workflow component's planned steps (WF-010, WF-011).

```hcl
Workflow(handle-ticket) {
  description = "Answers a support ticket, unless it is spam"

  Params {
    schema = {
      type = "object"
      properties = {
        text = { type = "string" }
      }
      required = ["text"]
    }
  }

  Steps [
    PromptStep(triage) {
      model = @claude-fast
      prompt = "Which team should handle this support ticket? {{ params.text }}"

      Output {
        schema = {
          type = "object"
          properties = {
            team = { enum = ["orders", "returns", "spam"] }
          }
          required = ["team"]
        }
      }
    }

    HaltStep(spam) {
      condition = {{ state.triage.team === "spam" }}
      handler = {{ null }}
    }

    AgentStep(reply) {
      agent = @shipping-assistant
      params = {
        question = {{ params.text }}
      }
    }
  ]
}
```

The predictable parts stay deterministic, testable and cheap. An agent is used only where the path cannot be written down.

### Rules that hold the tree together

- **No cycles.** Agents cannot call each other in a loop. Building a definition that depends on itself already fails when the service starts; the DSL should report it when the script is validated.
- **One budget.** An agent's `tokenBudget` covers the agents it calls. A nested agent runs within what is left of its caller's budget, which `@tessere/agent` keeps under a `ScopeKey` for the code the agent runs (EXC-006). Fan-out cannot multiply the cost unchecked.
- **Timeouts nest.** A specialist's run is its caller's tool call, so the caller's `timeout` bounds it.
- **A failed specialist is a failed tool call.** Its caller is told, and can recover; the whole run doesn't fail.
- **Nothing is shared but parameters and results,** as for workflows (WF-002). Agents share no conversation.
- **One trace.** The whole tree runs in one session (EXC-001), and each agent and workflow in its own scope (EXC-005), so each record names who wrote it. Nested OpenTelemetry spans follow with OBS-003.

### Not in the first version

- **Handoffs**, in which one agent hands the conversation itself to another, as in the OpenAI Agents SDK. In a request–response service, calling a specialist and routing in a workflow cover the same needs.
- **Evaluator loops**, which generate, critique and revise until an answer is good enough. In a workflow they need a loop step; within one agent, a reviewer agent as a tool comes close.
- **Shared memory** between agents, which comes with conversation memory (section 15).
- **Agents in other services**, which the MCP listener exposes, and which a later MCP connector could call.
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
  instructions: string;
  /** The conversation so far. Only ever added to. */
  messages: readonly ModelMessage[];
  tools: readonly ToolDefinition[];
  /** The shape of the final answer, if it has one. */
  output?: JsonSchema;
  signal?: AbortSignal;
};

export type ModelReply = {
  /** Text and tool calls, with the provider's own form of them, sent back unchanged on the next turn. */
  message: ModelMessage;
  stop: 'end' | 'tool_calls' | 'max_tokens' | 'refusal';
  usage: { input: number; output: number; cached: number };
};
```

The contract lives in `@tessere/agent`, the component that accepts the kind `model`, as `IHttpResponder` lives in `@tessere/listener-http` (CORE-019). It stays out of Core: the formats of LLM APIs change often, and every change to a Core interface is a new major version of every package (CORE-003).

Each model type follows these rules, which the providers' current APIs call for:

- **The conversation is only added to.** Each reply keeps the provider's own form of it, such as Claude's thinking blocks and OpenAI's reasoning items, which go back unchanged on the next turn. Earlier turns are never edited, which keeps prompt caching working, and with it Claude's check that a conversation's earlier thinking has not changed.
- **The beginning stays the same.** Tools and instructions are fixed for an agent, in the order the script lists them, so that providers cache them: with a cache breakpoint on the system prompt and automatic caching for the rest on Anthropic, and by OpenAI's automatic caching.
- **No forced tool calls.** Current Claude models reject a `tool_choice` that forces a tool. The loop never forces one; the final answer comes as structured output.
- **Schemas are converted, Tessere checks.** A model type converts a script's JSON Schema to what its provider accepts, and uses the provider's strict mode only where the schema already qualifies: OpenAI's needs every property required and no other properties allowed. Tessere's own check, of a tool's parameters and of the result, is the guarantee either way.
- **A last turn without tools,** where a provider cannot give structured output and tools in the same request.

How the contract maps to each provider:

| Concept                | Anthropic Messages API                                         | OpenAI Responses API                                                     |
| ---------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Instructions           | `system`                                                       | `instructions`                                                           |
| Tools                  | `tools`, each with `input_schema`, optionally `strict`         | `tools`, each `{ type: 'function', parameters }`, optionally `strict`    |
| Final answer's shape   | `output_config.format`, a JSON schema                          | `text.format`, a JSON schema                                             |
| A tool call            | A `tool_use` block, with `id` and `input`                      | A `function_call` item, with `call_id` and `arguments`, a JSON string    |
| A tool's result        | A `tool_result` block, `is_error` for a failure                | A `function_call_output` item                                            |
| Stop                   | `stop_reason`: `end_turn`, `tool_use`, `max_tokens`, `refusal` | A response with function calls, `status: incomplete`, or refusal content |
| Refusal                | The API's server-side fallbacks (beta), on unless turned off   | Refusal content                                                          |
| Usage                  | `usage`, with cache reads                                      | `usage`, with cached tokens                                              |
| One tool call per turn | `disable_parallel_tool_use`                                    | `parallel_tool_calls: false`                                             |

The OpenAI model type sends the whole conversation each turn rather than `previous_response_id`, so that the conversation stays with Tessere, as it does for Anthropic. Each model type uses its provider's official SDK, `@anthropic-ai/sdk` or `openai`, in a package of its own, so that a distribution includes only the providers it wants.

## 8. Why Tessere runs the agent loop itself

The SDKs offer their own agent loops: Anthropic's tool runner, the OpenAI Agents SDK, and, as separate products, the Claude Agent SDK and Claude Managed Agents. Tessere uses the SDKs for each call, for authentication, retries, streaming and types, but runs the loop itself:

- **One loop for every provider.** An agent's limits, checks, events and errors are the same whichever model it uses.
- **Tools are workflows.** They must run in the request's execution, to be logged, scoped and checked as every workflow is.
- **Every turn is a point Tessere can act at:** an event now, and later a debug point (CORE-011) and the point a durable agent saves its state at (DUR-002).
- **Orchestration needs it.** The shared budget, nested timeouts and failed specialists as failed tool calls are rules of the loop.

The loop itself is small. The Claude Agent SDK and Managed Agents fit a different kind of agent, one that works in a sandbox with a shell, files and code. A connector could start such an agent later, as a tool.

## 9. The MCP listener

`McpListener` lets agents elsewhere, such as Claude, ChatGPT or an organization's own, use a project's workflows and agents as tools, over the [Model Context Protocol](https://modelcontextprotocol.io). It is an ordinary listener (LSN-001): an MCP tool call is an event, which starts a workflow or an agent.

```hcl
McpListener(order-tools) {
  Config {
    port = 8090
  }

  Session {
    customerId = {{ request.headers["x-customer-id"] }}
  }

  Tools [
    Workflow(@find-orders) {
      params = {
        customerId = {{ session.customerId }}
      }
    }

    Agent(@shipping-assistant)
  ]
}
```

- It speaks MCP's Streamable HTTP transport. The MCP specification of 2026-07-28 makes it stateless, so each request is one execution (LSN-007), as for the HTTP listener.
- `tools/list` gives each tool's name, description, `inputSchema`, from `Params` without bound parameters, and `outputSchema`, from `Result` when it describes an object.
- `tools/call` runs the workflow or agent through the `workflowResolver`. Parameters it rejects give a result marked `isError`, with the problems, so that the calling agent can correct them; a failure gives one without details (RSP-002); a result is sent as `structuredContent`, and as JSON text for clients that read only text.
- Its events follow the HTTP listener's, such as `tool.completed`, `tool.rejected` and `tool.failed`.
- Later: authorization with OAuth 2.1, as the MCP specification describes, and the stdio transport, which needs the logs kept off standard output (CLI-008). Version 2 of MCP's TypeScript SDK was in beta when this was written; the choice of version is made when the listener is built.

## 10. Adding a provider

Supporting another provider does not change the DSL. The DSL knows no block types (DSL-020): each comes from the manifest of a component package. A Mistral provider, for example, would be a package `@tessere/model-mistral` with a type `MistralModel` of kind `model`, whose manifest declares the settings Mistral needs. Listing the package in a distribution's `services.yaml` (CORE-022) makes `MistralModel(...) { Config { ... } }` available, checked and completed like any other type. Agents, prompt steps and the DSL stay as they are.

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
              examples: [claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5]
              x-tessere: { expression: instantiation }
            effort: { enum: [low, medium, high, xhigh, max] }
            maxTokens: { type: integer, minimum: 1, default: 16000 }
            timeout:
              type: integer
              minimum: 1
              default: 120000
              description: Milliseconds a call may take before it fails.
            retryCount: { type: integer, minimum: 0, default: 2 }
            baseUrl: { type: string, format: uri }
            structuredOutput: { type: boolean, default: true }
          required: [apiKey, model]
          additionalProperties: false
      required: [Config]
      additionalProperties: false
    events:
      call.completed:
        level: debug
        message: The model answered
      call.failed:
        level: warn
        message: The call to the model failed
    construct:
      args: [$id, description, Config, $events]
```

The names of the settings every provider has, and of the events, are a convention that the documentation for model types sets, as the convention that sinks have an `enabled` attribute is.

## 11. Changes to existing packages

| Layer           | Change                                                                                                                                                                                                                                                                                                                                                                            | Touches                                                                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core            | A workflow describes itself: `IWorkflow.getSignature()` gives its id, description, and the JSON Schemas of its parameters and result. The `JsonSchema` type moves to Core                                                                                                                                                                                                         | `packages/core/src/Workflow.ts`, CORE-009, [core SPEC, section 2](../../packages/core/SPEC.md#2-workflow-contract)                                                                        |
| Core            | The kinds `model`, without a Core interface, its contract being `@tessere/agent`'s, and `agent`, whose Core interface is `IWorkflow`. `IProject.getWorkflow(id)` finds agents too                                                                                                                                                                                                 | CORE-019, CORE-038                                                                                                                                                                        |
| Core            | `agent` joins the values every execution has: `EXECUTION_VALUES` becomes `config`, `session`, `workflow`, `agent` and `vars`                                                                                                                                                                                                                                                      | `packages/core/src/ExecutionContext.ts`, EXC-002, CORE-042, the table of DSL-092                                                                                                          |
| Manifest format | `keysOf` gains `partial: true`: the keys must be properties of the schema, but need not include the required ones. A new special value, `$target`, is the instance that a block written `Type(@id)` refers to. A new schema option, `x-tessere.exactlyOne`, lists entries of which a block gives exactly one: a narrow rule the DSL can explain, where CORE-029 rules out `oneOf` | CORE-018, CORE-020, CORE-029, CORE-031, DSL-063, DSL-107                                                                                                                                  |
| DSL             | Partial `keysOf`; `exactlyOne`, with a diagnostic for a block that gives none or several; reference cycles reported when a script is validated                                                                                                                                                                                                                                    | `packages/components/dsl/src/Validator.ts`, [DSL SPEC, section 11](../../packages/components/dsl/SPEC.md#11-diagnostics)                                                                  |
| Framework       | The service locator passes `$target`; a new execution starts with `agent` undefined                                                                                                                                                                                                                                                                                               | `packages/framework/src/ServiceLocator.ts`, `Builder.ts`, `ExecutionContextStore.ts`                                                                                                      |
| project         | The collections `Models`, of kind `model`, and `Agents`, of kind `agent`. `getWorkflow` looks in both `Workflows` and `Agents`. Its `Handler` takes `agent = @id` as well as `workflow = @id`, exactly one of them                                                                                                                                                                | `packages/components/project/manifest.yaml`, `src/index.ts`                                                                                                                               |
| workflow        | `getSignature()`; `WorkflowStep` in the manifest, so that scripts can run sub-workflows (WF-005)                                                                                                                                                                                                                                                                                  | `packages/components/workflow/manifest.yaml`, `src/index.ts`                                                                                                                              |
| listener-http   | A handler's nested `Agent` call, and `exactlyOne: [Workflow, Agent]`; `agent` in the handlers' scope; the listener sets `agent` after an agent's call, and `workflow` after a workflow's; `request.completed`, `request.rejected` and `request.failed` name the agent, and `request.failed` gains the reason `agent`                                                              | `manifest.yaml`, `src/Handler.ts`, `src/HttpListener.ts`, LHTTP-005, LHTTP-012, [logger SPEC, section 6.4](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components) |
| Distributions   | A logger layout that reads a handler's result adds `agent` to the logger's `scope`                                                                                                                                                                                                                                                                                                | `services.yaml`, [logger SPEC, section 8](../../packages/components/logger/SPEC.md#8-layouts)                                                                                             |

The Processor, the expression engines and the DSL's type resolution do not change. The change to Core is a new minor version of every package (VER-008).

## 12. Safety, cost and testing

- **Least privilege.** An agent can only call the workflows and agents its script lists. It cannot make other calls or run code. Bound parameters fix what the model must not choose, such as whose data it reads. Until approvals exist (section 15), the tools of an agent should be read-only or safe to repeat, and the user guide should say so.
- **Prompt injection.** What a tool returns, and what a user sends, can try to steer the model. The limits above bound what it can reach, the `Result` check bounds what it can answer, and the responders decide what the caller gets. A model's output is data: it is never evaluated as an expression (NFR-003).
- **Secrets.** API keys come from the project's `Config`, as placeholders (DSL-004, CONN-004), and never appear in events (LOG-025).
- **Personal data.** Prompts and answers appear only in `message.generated`, at `trace`. The rules an organization sets for log fields apply to them (OQ-20).
- **Determinism.** The templates of prompt steps follow DSL-102. A model's answer is recorded in the state, as a connector's response is, so that a durable workflow does not ask again (DUR-004, DUR-005).
- **Cost.** Each model call reports its tokens in `call.completed`, with the session and workflow it belongs to (OBS-002). `maxTurns`, `timeout`, `maxTokens` and `tokenBudget` bound what one run can spend.
- **Testing.** Model types are tested against a local stand-in for the provider's API, through the SDKs' `baseURL`; the agent loop with a scripted model that implements `IModel`. Every new package meets the 80% coverage of NFR-016. `tessere test` replaces a model by its id, as it will connectors (CLI-004, NFR-008, [OQ-11](../../SPEC.md#oq-11-testing-scripts)).

## 13. Alternatives considered

- **One `Model` type with a `provider` attribute,** such as `Model(claude) { provider = "Anthropic" Config { ... } }`. It reads as one concept, but each provider needs its own settings, and manifests cannot make `Config`'s schema depend on an attribute: CORE-029 rules out conditional schemas. It would need a new manifest option that takes the type of `Config` from the attribute, and support for it in the DSL, to do what a type name already does.
- **Calling agents with `Workflow(@id)`, and reading their result as `workflow`.** No new manifest option and no new execution value, but it blurs the line that the separate `Agents` collection draws for readers.
- **A `Tool(@id)` type for tools.** One spelling for workflows and agents, but it suggests that tools are something defined apart from workflows, and it needs references that accept several kinds.
- **A model as a connector, called by `ConnectorStep`.** Enough for one call, but a loop of calls and tools cannot be written in a workflow's steps, and a connector performs one operation per call (CONN-001).
- **An agent as a step type only.** A listener could not start it, it could not be a tool, and it would have no parameters or result of its own.
- **An agent as a listener.** Agents do not receive events from outside: they are started by them.
- **The SDKs' agent loops.** See section 8.
- **The model contract in Core.** See section 7.
- **Agents in `Workflows`, and models in `Connectors`.** Fewer changes to `Project`, but readers could not tell agents from workflows, nor models from connectors, and `tessere validate` could not check that `model = @x` refers to a model.

## 14. Phases

| Phase                      | Delivers                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Foundations             | The changes of section 11                                                                                                                                                                                                                                                                                                                                                 |
| 2. Models and prompt steps | `@tessere/agent` with `IModel`, `AbstractModel` and `PromptStep`; `@tessere/model-anthropic` and `@tessere/model-openai`, both at once, to prove that the contract is neutral                                                                                                                                                                                             |
| 3. Agents                  | `Agent` with its tools, limits and `tokenBudget`; `AgentStep`; the handler's `Agent` call and the `agent` value                                                                                                                                                                                                                                                           |
| 4. MCP listener            | `@tessere/listener-mcp`                                                                                                                                                                                                                                                                                                                                                   |
| Later                      | MCP servers as tools, through an MCP connector; replying early or streaming (RSP-003); conversation memory; approvals and durable agents (DUR-002, DUR-007); debug points (CORE-011); OpenTelemetry spans (OBS-003); the providers' own tools, such as web search; prompts in files; model types for Amazon Bedrock, Google Vertex AI, Microsoft Foundry and Azure OpenAI |

Orchestration by scripts grows with the workflow component's planned steps for branching, for each item and in parallel (WF-010, WF-011). Where these phases go in the [roadmap](../../SPEC.md#8-roadmap) is decided when the proposal is accepted.

## 15. Open questions

Each would become an open question of the specification, from OQ-27 on.

- **Conversations and memory.** An agent is stateless: earlier turns come in as `messages`, from the caller. Where would memory live, such as in a store reached through a connector, and under what key?
- **Approving actions.** How does a tool that changes something, such as a refund, wait for a person's approval: by failing the call until one is given, or by a durable wait for a signal (DUR-007)?
- **Prompts in files.** Long instructions are easier to review in a file of their own. Should the DSL offer a value read from a file?
- **Long runs over HTTP.** A run can take longer than a client waits. Should a listener reply early and let the client ask for the result (RSP-003), or stream the run's progress?
- **The providers' own features,** such as web search, code execution and Anthropic's MCP connector: offered in a model's `Config`, at the cost of neutrality, or not at all?
- **The Standard Distribution.** Should it include the model types and agents (DIST-003), which bring the providers' SDKs, or should a distribution of its own?
- **Durable agents.** Should an agent save its conversation after each turn and resume after a crash (DUR-002, DUR-003)?
- **Handoffs.** Is there a need for one agent to hand a conversation itself to another (section 6)?
- **Evaluator loops.** Should workflows get a step that repeats until a condition holds?

## 16. Accepting the proposal

If the proposal is accepted:

- Its requirements are added to the specification, under new prefixes: `AGT-` for agents, `MDL-` for models and `LMCP-` for the MCP listener. They get their ids then, since ids are never reused.
- The requirements of section 11 are changed: CORE-009, CORE-018, CORE-019, CORE-020, CORE-029, CORE-031, CORE-038, CORE-042, EXC-002, DSL-063, DSL-092, DSL-107, LHTTP-005 and LHTTP-012.
- The naming table in [packages/components/SPEC.md](../../packages/components/SPEC.md#naming) gets a row for models: `model-<type>`, such as `model-anthropic`.
- The glossary gets Agent, Model, Tool, Turn and Prompt step.
- Each new package gets its `SPEC.md`, and the documentation gets a section of the [User Guide](../user-guide.md), the new blocks in the [Reference](../reference.md), the new kinds in [Internals](../internals.md), and the new events in [section 6.4 of the logger SPEC](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components).
- The design moves into [examples/extended/index.tess](../../examples/extended/index.tess) first, and the example of section 3 becomes `examples/hello-agent`.
