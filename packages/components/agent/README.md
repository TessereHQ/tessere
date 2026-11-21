# @tessere/agent

Agents for Tessere: workflows whose steps a model chooses at run time. An agent gets instructions, a prompt and tools, which are workflows of the project and other agents. It calls the tools the model asks for, and returns the model's answer, checked against its `Result`. To a listener, an agent is a workflow: a handler calls it with `Agent(@id)`, and its result is `agent`.

The package also provides `PromptStep`, which asks a model once inside a workflow, and `AgentStep`, which runs an agent as a step. The models themselves come from their own packages, such as [@tessere/model-anthropic](../model-anthropic), [@tessere/model-openai](../model-openai) and [@tessere/model-bedrock](../model-bedrock).

## An agent

```hcl
Agents [
  Agent(shipping-assistant) {
    description = "Answers questions about shipping costs"
    model = @claude
    instructions = "You answer questions about the cost of shipping parcels. Use the shipping-cost tool for every price."
    prompt = {{ params.question }}

    Params {
      Properties [
        Property(question) {
          type = "string"
          required = true
        }
      ]
    }

    Result {
      Properties [
        Property(answer) {
          type = "string"
          required = true
        }
      ]
    }

    Tools [
      Workflow(@shipping-cost)
      Agent(@packaging-advisor)
    ]
  }
]
```

| Entry           | Default        | Meaning                                                                                                  |
| --------------- | -------------- | -------------------------------------------------------------------------------------------------------- |
| `description`   |                | For people, and for the model when the agent is another agent's tool                                     |
| `model`         |                | A reference to a model, such as `@claude`                                                                |
| `instructions`  |                | The system prompt. Evaluated once, when the service starts. Long text can be written as `(mus){{ ... }}` |
| `prompt`        | params as JSON | The message the model answers, for each run, with `params` in scope                                      |
| `messages`      |                | Earlier turns of a conversation, a list of `{ role, text }`, with `params` in scope                      |
| `Params`        |                | The schema of the agent's parameters, with its `Rules`, as a workflow's                                  |
| `Result`        |                | The schema of its answer, asked of the model as JSON Schema. Without it, the answer is text              |
| `Tools`         |                | `Workflow(@id)` and `Agent(@id)`, each with an optional `description` and `params`                       |
| `maxTurns`      | `10`           | The most turns one run may take                                                                          |
| `timeout`       | `120_000`      | Milliseconds one run may take, with its tools                                                            |
| `tokenBudget`   |                | The most tokens one run may spend, with the agents it calls                                              |
| `parallelTools` | `true`         | Whether the model may call several tools in one turn                                                     |
| `logLevel`      |                | The app log's level while the agent runs                                                                 |

A tool's `params` are values the script fixes, which the model can neither choose nor see, such as the customer a request is for:

```hcl
Tools [
  Workflow(@find-orders) {
    description = "Lists the customer's orders. Call it when the customer asks about an order."
    params = {
      customerId = {{ params.customerId }}
    }
  }
]
```

A tool that rejects its arguments tells the model what is wrong, so that it can correct them. A run fails, and the listener answers with its error response, when the model declines, when a reply is cut off, or after `maxTurns`, `timeout` or `tokenBudget`.

## PromptStep and AgentStep

```hcl
Steps [
  PromptStep(triage) {
    model = @gpt
    prompt = "Which team should handle this ticket? {{ params.text }}"

    Result {
      Properties [
        Property(team) {
          enum = ["shipping", "returns"]
          required = true
        }
      ]
    }
  }

  AgentStep(reply) {
    agent = @shipping-assistant
    params = {
      question = {{ params.text }}
    }
  }
]
```

`PromptStep` stores the model's answer under its id: the text, or the value its `Result` describes, which the model is asked for as structured output. `AgentStep` stores the agent's result. Like any step that stores a value, `AgentStep` can give a `Result` too, which its value is checked against.

## Events

| Event               | Level | When                                                                   |
| ------------------- | ----- | ---------------------------------------------------------------------- |
| `agent.started`     | debug | A run started, with its `params`                                       |
| `agent.completed`   | debug | A run ended, with its `result`, `turns` and `duration`                 |
| `agent.failed`      | error | A run failed, with its `error`                                         |
| `agent.cancelled`   | info  | A run was cancelled, since nobody follows it any more                  |
| `turn.completed`    | debug | The model replied, with `turn`, why it stopped and the tools it called |
| `tool.started`      | debug | The agent runs a tool                                                  |
| `tool.completed`    | debug | A tool returned                                                        |
| `tool.failed`       | warn  | A tool failed or rejected its arguments. The model is told             |
| `message.generated` | trace | What the model said. The only event that holds it                      |

A client can follow a run as it happens, where a listener's `Stream` or `Progress` block lets it: the agent reports its start, its answer as the model writes it, and its retries, and the client sees the events above that the script names, with their public fields: `turns`, `duration`, `error.code`, `turn`, `stop`, `tools` and `tool`.

## For developers

A model type implements `IModel`, usually by extending `AbstractModel`, which reports each call as `call.completed` or `call.failed`. See [SPEC.md](SPEC.md).
