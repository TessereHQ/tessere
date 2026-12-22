---
description: >-
  Read it before you write or change an agent, its tools or a prompt step, or when a run fails with an AGENT_ or MODEL_
  code: what the model is told, what it must not decide, what runs twice, limits, conversations, and how to mock a model.
---

# Agents and prompts

A `PromptStep` asks a model one question. An `Agent` lets it choose which tools to run, and in what order, until it can answer. When you know the steps beforehand, write a workflow with a `PromptStep` where it needs a model, rather than an agent. The agent here helps the customers of a plant clinic:

```tess
Agent(plant-doctor)
  model = @claude
  instructions = "You help customers of a plant clinic. Look a plant up before you advise, and don't guess what it needs. Offer a visit when care alone won't save it, and ask which day suits."
  // What was said before this message: a run remembers nothing.
  messages = {{ params.history }}
  prompt = {{ params.message }}
  maxTurns = 6
  timeout = 60_000
  tokenBudget = 60_000

  Params
    customer: string
    message: string
    history: [@turn] = []

  Result
    answer: string
      // The model sees this text, and no maxLength.
      description = "What the customer reads, in at most five sentences"
    plant: string
      nullable = true
      description = "The plant by the name that find-care gives, or null if it isn't known"

  Tools
    Workflow(@find-care)
    Workflow(@book-visit)
      description = "Books a visit to the clinic. Call it only for a day that the customer chose."
      params
        // Not in the tool that the model sees, so not its choice.
        customer = {{ params.customer }}
    Connector(@herbarium)
      include = ["find-disease"]
      prefix = "herbarium_"
```

## What the model is told

Of a tool, the model sees the id, the `description`, and the `Params` with their descriptions. Say there when to call it, and what a value looks like. It doesn't know the date, and neither does a workflow: let a tool give the days to choose from.

- **Arguments that don't fit `Params`, or break a `Rule`:** the model is told each problem, or the rule's message, and nothing runs.
- **A step that fails, a result that doesn't fit `Result`, or an undefined value for a parameter that the script binds:** only `The tool failed`. The reason is in the log, in `tool.failed`.
- **An error of a connector's tool:** what the other server says, word for word: its structured content as JSON if it gives any, and then not its text.

So let a workflow give what can be expected to go wrong as a result, with what the model needs to go on, rather than let a step fail.

## What the model must not decide

Instructions are a request, and what a customer writes, or what a tool gives back, can ask for something else. Give an agent only tools that whoever writes to it may use, in any order and with any argument.

- **Bind what the script knows,** such as who the customer is, in the tool's `params`.
- **Check each rule in the tool's workflow,** here that the day is open, and say what is possible instead:

```tess
HaltStep(closed)
  condition = {{ !state.open.data.includes(params.day) }}
  resolver
    booked = false
    open_days = {{ state.open.data }}
```

- **What needs a person's yes is no tool.** That the customer agreed is only the model's word. Let the `Result` propose it, and let another call, without a model, do it once they confirm.

## What runs twice

The model may ask for the same tool twice, in one turn or after `The tool failed`, though the first call may have done its work. And a run that ends on a limit or a bad answer doesn't undo what its tools did: when the caller tries again, they run again. So make a change safe to repeat, and write it under a key made of its parameters, such as the customer and the day.

The tools of one turn run at once, so two that read a stock and then take from it both see the old number. `parallelTools = false` runs them one after another, but only within a run: leave such a check to the system that holds the number.

## Agents and connectors as tools

- `Agent(@id)` in `Tools` offers another agent, which sees its parameters and nothing of the conversation.
- `Connector(@id)` offers the tools that the connector's server lists. **Name them in `include`,** or the model may also call what that server adds later. Their arguments can't be bound: for that, offer a workflow with a `ConnectorStep` instead.
- When the server can't give its list, or lacks a tool of `include`, every run fails with `AGENT_TOOLS_UNAVAILABLE`, whether or not it needs that tool. Two tools of one name fail it with `AGENT_TOOL_CONFLICT`, which a `prefix` prevents.

## The answer

- **The model isn't told of `minimum`, `maxLength`, `pattern`, `minItems`, a default and the like,** but its answer is checked against them. A wrong answer gets one more turn, and a second one fails the run with `WORKFLOW_INVALID_RESULT`, or a prompt step without a code. So write each limit in the `description` too, also in the `Params` of a tool, of which it isn't told either unless one of them is optional.
- Prefer `nullable = true` to an optional property, so that the model has to say that it doesn't know.
- A `map(...)` in a `Result`, or an object with `additionalProperties = true`, leaves the model free to choose the keys. But Anthropic and Bedrock take only closed objects as structured output, so there such a `Result` goes in the instructions, as with `structuredOutput = false`: the model gets the whole schema, but nothing holds it to that. Where the answer must keep its shape, use a list of objects with a name and a value instead, below a property, since not every provider takes a list as the whole `Result`.
- With `structuredOutput = false` on the model, it gets the whole schema of the `Result` in its instructions, limits too, but nothing holds it to that.

## Limits

- `tokenBudget` is checked before each call of the model, so the last one can go over it. Every turn counts the whole conversation again.
- **After `timeout`, a tool's workflow goes on to its end,** and changes what it changes, though the caller has its error. Only the models, agents and prompt steps in it stop.
- The `timeout` of a model is for one try. Make it shorter than the agent's, or there is no time for another.
- A `PromptStep` has no limit but its model's `timeout`, which is the longest silence, not the whole call: a reply that keeps coming isn't cut off. Where the whole call needs a limit, ask an `Agent` without `Tools`.

## A conversation

`messages` is a list of objects with a `role`, `user` or `assistant`, and a `text`. The message of now isn't in it: that is the `prompt`. `content` instead of `text` fails the run, which `validate` doesn't see. Start with one of the `user`, also after you cut off an old part, or some providers refuse it. It holds only what was said, so what a tool found earlier is gone unless the answer told it. A client that keeps the conversation can also write what the model is to have said. Keep it in a system of your own where that matters.

## When a run fails

```tess
PromptStep(topic)
  model = @claude
  instructions = "You sort the messages that a plant clinic gets."
  prompt = "What is this message about? {{ params.message }}"
  Result
    about: "plant" | "bill" | "other"
```

When this step fails, or an `AgentStep`, so does its workflow, and nothing can catch that. Over HTTP each failure is a 500 without a reason. The log has the `code`, and with `logLevel = "trace"` on the agent also what the model said, in `message.generated`:

- `MODEL_CALL_FAILED`: a wrong key, a wrong model name or a request that the provider refuses. **Nothing checks these before the first call,** not even the start of the service.
- `MODEL_TRUNCATED`: raise the model's `maxTokens`, which covers its thinking as well, or lower its `effort`.
- `MODEL_REFUSED`: the provider declined to answer. No other model is tried.
- `AGENT_TURN_LIMIT`, `AGENT_TIMEOUT`, `AGENT_BUDGET`: see which tools it kept calling before you raise the limit.

## Values on a trace

```tess
Agent(plant-doctor)
  // ...
  // On the span of each run, as tessere.telemetry.<name>. A run that failed has no result.
  Telemetry
    plant = {{ result?.plant }}
```

- `Telemetry` goes on an `Agent`, an `AgentStep` and a `PromptStep`, as on a workflow and its steps, and gives the span `tessere.telemetry.<name>`. It is evaluated only while telemetry is on and the span records, once the run or the step is done, also when it failed, but not for parameters that the agent refused, nor for a step whose `condition` is false.
- An agent's `Telemetry` reads `config`, `params` and `result`, its answer, which a run that failed doesn't have: write `result?.plant`. A step's reads `config`, `params` and `state`, with its own value under its id. Never `vars`.
- **The model may repeat what it read.** While the agent's `Params`, its `Result`, or a workflow or an agent among its `Tools` marks anything `sensitive`, a part of the answer that the `Result` doesn't describe, a text answer included, is recorded as `‹sensitive›`, here and wherever a step or a route reads what the agent gave. Describe in the `Result` what you name. `tessere validate` doesn't know what the tools give, so it warns of fewer than are masked.

## In tests

```tess
Model(@claude)
  // One reply for each time that the model is asked, in this order.
  Reply
    calls
      - tool = "find-care"
        input
          plant = "Monstera"
      - tool = "book-visit"
        input
          plant = "monstera"
          day = "2027-03-01"
  Reply
    // What the model is told of both calls, as JSON.
    condition = {{
      const [care, visit] = request.messages.at(-1).results
      return JSON.parse(care.output).found && JSON.parse(visit.output).booked
    }}
    answer
      answer = "See you on Monday."
      plant = "monstera"
```

- **Give the reply after a tool call a `condition`.** The tools run for real, but the mocked model goes on whatever it is told, so a test without one passes with a tool that failed or whose name is misspelt. In `request.tools`, check that the model isn't offered what you bound.
- All that ask one model share its replies: in `answer-message`, the prompt step takes the first, and the agent the rest. To test the workflow alone, mock the agent too.
- The mock of a connector whose tools are offered lists them in `tools`. Give it to the whole file, since each run needs it, also when no reply asks for one.
- Test a failure with `stop = "max_tokens"`, and a budget with `usage`, since a reply counts no tokens by itself.
- A mock doesn't show that a real model picks these tools, nor that the provider takes the key, the model's name and the schema. Say so when you couldn't try it.
