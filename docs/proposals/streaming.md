# Proposal: streaming runs to clients

Status: accepted and implemented, 2026-11-18. The specification now holds its requirements: RSP-004, CORE-043, FW-012, EXC-006, DSL-052, DSL-112 to DSL-114, WF-044, AGT-008, AGT-015, MDL-007, MDL-013, MDL-023, LHTTP-016 to LHTTP-019 and LMCP-007, and [OQ-35](../../SPEC.md#oq-35-the-volume-of-a-stream) for the volume of a stream. Where the implementation differs from this text, the specification is authoritative. It differs in these details:

- The shared part of a channel, `ProgressChannel`, with `ProgressOptions` and `ProgressEventForm`, is in Core, so that the HTTP and MCP listeners need not depend on each other.
- The HTTP listener's `Config` has `keepAlive`, the milliseconds without an event after which a stream sends a comment (15000).
- The MCP listener reports a failing `Event` block as `progress.event.failed`, and the DSL reports a file that cannot be read as `DSL_FILE_NOT_FOUND`.

The draft was revised twice with the answers to its open questions:

- Workflows and nested agents report progress, and the MCP listener sends progress notifications, each only where the script turns it on.
- A handler may answer without a call.
- A script may override how an event is sent.
- A script may send nested agents' text, with the risks stated.
- Streams have no limit on events for now, which stays an open question.

This proposal describes how a client could follow a run while it happens, instead of waiting for its end: the text of an agent's answer as the model writes it, and the events of the agents and workflows it runs, where the script allows it. It answers the streaming half of [OQ-30, long runs over HTTP](../../SPEC.md#oq-30-long-runs-over-http), and, on the way, [OQ-29, prompts in files](../../SPEC.md#oq-29-prompts-in-files). It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. It builds on the [AI agents proposal](ai-agents.md), which is implemented. Nothing here is a requirement yet. Section 15 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [What a client receives](#2-what-a-client-receives)
3. [A complete example: a chat page](#3-a-complete-example-a-chat-page)
4. [Choosing what a client sees](#4-choosing-what-a-client-sees)
5. [How it works](#5-how-it-works)
6. [Structured answers](#6-structured-answers)
7. [Failures, disconnects and limits](#7-failures-disconnects-and-limits)
8. [Progress over MCP](#8-progress-over-mcp)
9. [Handlers without a call](#9-handlers-without-a-call)
10. [Files in Config](#10-files-in-config)
11. [Changes to existing packages](#11-changes-to-existing-packages)
12. [Alternatives considered](#12-alternatives-considered)
13. [Phases](#13-phases)
14. [Open questions](#14-open-questions)
15. [Accepting the proposal](#15-accepting-the-proposal)

## 1. Summary

An agent's run takes seconds, sometimes a minute: each turn waits for the model, and each tool call for a workflow. A workflow that calls slow systems can take as long. Today a listener answers when the run has finished, so a chat page shows nothing until then. Both providers can send a reply as it is written, and `AnthropicModel` already receives it that way, but only to wait for the end of it (MDL-010).

**A handler's call can stream: `Agent(@id) { Stream { } }`, and the same for `Workflow(@id)`. When the client asks for server-sent events (`Accept: text/event-stream`), the listener answers at once. It sends the text of an agent's answer as the model writes it, the events of the run that the script names, and then, as the last event, the response the handler's responders give.** A client that does not ask gets the JSON response it gets today, so one route serves both.

What a client sees beyond the answer is the script's decision, and nothing by default:

- **Events.** Tessere's components already emit events, such as `tool.started` of an agent and `step.completed` of a workflow, which the logger receives today. A script names the events a client may see, in the call's `Stream` block. No event is sent unless it is named.
- **Nested runs.** By default a client sees only the events of the workflow or agent it called. `nested = true` adds those of the workflows and agents that one calls, at any depth.
- **Data.** An event's data is sent only for the fields its component's manifest marks as safe to show (`public`). Parameters, results, step outputs and error messages are not marked, so they are not sent. The script chooses the events; the component author vouches for the fields.
- **Overrides.** Where those defaults do not suit a client, a script can send an event under a name of its own, with data it builds from the event, in an `Event` block of the `Stream`. What it sends is then the script's decision, written where a reviewer sees it.
- **Nested agents' text.** Only the called agent's text is sent, unless the script turns on `nestedText`. Section 4 says when that is safe.

The MCP listener can report the same events to MCP clients as progress notifications, chosen the same way in a tool's `Progress` block (section 8). A handler may also answer without calling a workflow or an agent, for a page, a health check or a redirect (section 9). And `%file(path)%`, a new placeholder, reads a file beside the script into the project's `Config`, for a chat page or an agent's long instructions (section 10).

Streaming changes no other part of a request's handling. The handlers, the responders and the checks of a result work as they do now. The streamed text and events are previews and progress. The answer is still the result, checked against its `Result` schema and turned into a response by a responder.

## 2. What a client receives

A client asks for a stream with the `Accept` header. The listener answers with status 200 and `Content-Type: text/event-stream`, and sends one [server-sent event](https://html.spec.whatwg.org/multipage/server-sent-events.html) for each thing that happens. Each event's data is JSON:

| Event                                             | Data                                                                               | When                                                                                                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `start`                                           | `{}`                                                                               | The workflow or agent accepted its parameters and started                                                                                        |
| `text`                                            | `{ "delta": "..." }`                                                               | The model wrote more text, for an agent without a `Result`                                                                                       |
| `partial`                                         | `{ "value": { ... } }`                                                             | The answer so far, for an agent with a `Result`: the JSON the model has written, parsed as far as it goes (section 6)                            |
| `retry`                                           | `{}`                                                                               | The answer did not match the agent's `Result`, and the model gets one more turn (AGT-005). Text and values shown so far are no longer the answer |
| An event the script names, such as `tool.started` | `{ "type", "component", "workflow", "step", "message", "data" }`                   | A component emitted it during the run (section 4)                                                                                                |
| The id of an `Event` block, such as `status`      | What the block's `data` gives                                                      | A component emitted an event the block takes (section 4)                                                                                         |
| `nested-text`, `nested-partial`, `nested-retry`   | `{ "agent", "run", "delta" }`, `{ "agent", "run", "value" }`, `{ "agent", "run" }` | A nested agent wrote text, with `nestedText` only (section 4)                                                                                    |
| `result`                                          | `{ "status": 200, "body": ... }`                                                   | The response the handler's responders give, which ends the stream                                                                                |
| `error`                                           | `{ "status": 500, "body": { "message": "..." } }`                                  | The response the listener gives when the run or a responder fails, which ends the stream                                                         |

Component events keep their own names, which always have a dot, so they never clash with the stream's own events or with the ids of `Event` blocks, which have none. `result` and `error` have the same shape: the status and body the response would have had without streaming. Headers a responder gives are not sent, since the response has started. The listener also sends a comment line (`: keep-alive`) every 15 seconds that nothing else is sent, so that proxies keep the connection open.

The run of section 3, as a client receives it:

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache

event: start
data: {}

event: tool.started
data: {"type":"Agent","component":"shipping-assistant","workflow":"shipping-assistant","message":"A tool was called","data":{"tool":"shipping-cost","turn":1}}

event: tool.completed
data: {"type":"Agent","component":"shipping-assistant","workflow":"shipping-assistant","message":"A tool returned","data":{"tool":"shipping-cost","turn":1,"duration":2.4}}

event: partial
data: {"value":{"answer":"It costs"}}

event: partial
data: {"value":{"answer":"It costs €9.50 to send a 2 kg parcel to Germany."}}

event: result
data: {"status":200,"body":{"answer":"It costs €9.50 to send a 2 kg parcel to Germany."}}
```

A browser's `EventSource` only sends `GET` requests, without a body. A question with its conversation does not fit in a URL, so clients use `fetch` and read the body as it arrives, as the page in section 3 does. Small libraries read server-sent events from a `fetch` response, but the format is simple enough to read by hand.

## 3. A complete example: a chat page

`examples/hello-agent` gets a chat page. The script serves it, and its route answers questions with a stream. The parts that change:

```tess
Project {
  title = "Shipping assistant"

  Config {
    port = %env(PORT, "8080")%
    openai_api_key = %env(OPENAI_API_KEY)%
    // The chat page, read from the file beside the script when the
    // service starts (section 10).
    chat_page = %file("chat.html")%
  }

  Models [ ... ]

  Listeners [
    HttpListener(api) {
      Config {
        port = {{ config.port }}
      }

      Routes [
        // The chat page: open http://localhost:8080/ in a browser. The
        // handler calls nothing, and only responds (section 9).
        Route(chat) {
          method = "GET"
          path = "/"

          Handlers [
            Handler {
              Responders [
                Responder(page) {
                  headers = { "content-type" = "text/html; charset=utf-8" }
                  body = {{ config.chat_page }}
                }
              ]
            }
          ]
        }

        Route(ask) {
          method = "POST"
          path = "/ask"

          Handlers [
            Handler {
              Agent(@shipping-assistant) {
                params = {
                  question = {{ request.body?.question }}
                  // The conversation so far, which the page keeps.
                  history = {{ request.body?.history ?? [] }}
                }

                // Streams to a client that asks for server-sent events.
                // Others get the JSON response, as before.
                Stream {
                  // Besides the answer, the client sees when the agent
                  // uses a tool. Nothing else of the run is sent.
                  events = ["tool.started", "tool.completed"]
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
      model = @openai
      instructions = "You answer questions about the cost of shipping parcels. Use the shipping-cost tool for every price, and never guess one."
      // The earlier turns, before the question (AGT-003).
      messages = {{ params.history }}
      prompt = {{ params.question }}

      Params {
        schema = {
          type = "object"
          properties = {
            question = { type = "string" }
            history = {
              type = "array"
              items = {
                type = "object"
                properties = {
                  role = { enum = ["user", "assistant"] }
                  text = { type = "string" }
                }
                required = ["role", "text"]
              }
            }
          }
          required = ["question"]
        }
      }

      Result { ... }   // { answer: string }, as now
      Tools [ Workflow(@shipping-cost) ]
      maxTurns = 4
    }
  ]

  Workflows [
    Workflow(shipping-cost) { ... }   // as now
  ]
}
```

The agent stays stateless (OQ-27): the page keeps the conversation, and sends it with each question. `chat.html` is one file of HTML, CSS and JavaScript, without a build step or a library. The part that reads the stream:

```js
async function ask(question) {
  const response = await fetch('/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ question, history }),
  });
  const bubble = addMessage('assistant', '');
  // A response that is not a stream, such as a 400 for an empty question.
  if (!response.headers.get('content-type')?.startsWith('text/event-stream')) {
    bubble.textContent = (await response.json()).message;
    return;
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      const data = /^data: (.*)$/m.exec(frame)?.[1];
      if (event !== undefined && data !== undefined) {
        show(bubble, event, JSON.parse(data));
      }
    }
  }
}

function show(bubble, event, data) {
  switch (event) {
    case 'tool.started':
      setStatus(`Using ${data.data.tool}…`);
      break;
    case 'tool.completed':
      setStatus('');
      break;
    case 'partial':
      bubble.textContent = data.value.answer ?? '';
      break;
    case 'retry':
      bubble.textContent = '';
      break;
    case 'result':
      bubble.textContent = data.body.answer;
      history.push({ role: 'user', text: question }, { role: 'assistant', text: data.body.answer });
      break;
    case 'error':
      bubble.textContent = data.body.message;
      break;
  }
}
```

`curl -N -H 'accept: text/event-stream' ...` shows the events in a terminal, and the `index.http` beside the script gets a request that asks for them.

## 4. Choosing what a client sees

A call streams when it has a `Stream` block. Its attributes say what a client sees besides the answer:

| Attribute    | Value                                                                                                                    | Default |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ | ------- |
| `events`     | The names of the events to send, such as `"tool.started"`. A `*` stands for one word of a name: `"tool.*"`, `"*.failed"` | None    |
| `nested`     | Whether the events of the workflows and agents that the called one runs, at any depth, are sent too                      | `false` |
| `nestedText` | Whether the text of the agents that the called one runs, at any depth, is sent too (see below)                           | `false` |
| `Events`     | `Event` blocks, which send events in the script's own format (see below)                                                 | None    |

An empty `Stream { }` sends only what the call itself produces: `start`, an agent's text, and the end. A workflow's run, which has no text, can stream its steps:

```tess
Handler {
  Workflow(@handle-ticket) {
    params = {{ request.body }}

    Stream {
      events = ["step.started", "step.completed", "tool.*"]
      // The steps of handle-ticket, and the tools of the agents its
      // AgentSteps run.
      nested = true
    }
  }

  Responders [ ... ]
}
```

- **Which events exist.** Every event that a component declares in its manifest (CORE-039), and that it emits while the call runs: those of the workflow or agent, its steps, the models and connectors those use, and with `nested`, the same for everything it calls. The [Reference](../reference.md#events) lists them, as it does for logging. A name in `events` that no type of the distribution declares is an error (`DSL_UNKNOWN_EVENT`), so that a typo does not silently send nothing.
- **What an event holds.** Its name; the `type` and `component` id of what emitted it; the `workflow` and `step` it ran in, from the execution's scope (EXC-005), where an agent's scope is its id; its `message`, as its manifest declares it; and its `data`, with only the fields marked `public`.
- **Public fields.** A component's manifest marks a field of an event's data as safe to show to clients with `x-tessere: { public: true }`. The framework sends only those fields. The others stay in the logs, where they are now. The fields this proposal marks:

  | Events                                           | Public fields                                    | Not sent                       |
  | ------------------------------------------------ | ------------------------------------------------ | ------------------------------ |
  | `workflow.started`, `agent.started`              | none                                             | `params`                       |
  | `workflow.completed`, `agent.completed`          | `duration`, and an agent's `turns`               | `result`                       |
  | `workflow.failed`, `agent.failed`, `step.failed` | `duration`, the `step` that failed, `error.code` | `error.message`                |
  | `step.started`, `step.completed`                 | the step's `type`, `duration`, `halted`          | `output`                       |
  | `turn.completed`                                 | `turn`, `stop`, `tools`, `duration`              |                                |
  | `tool.started`, `tool.completed`, `tool.failed`  | `tool`, `turn`, `duration`                       | `error`                        |
  | `call.completed` of a model                      | `model`, `stop`, `tokens`, `duration`            |                                |
  | `call.failed` of a model, `message.generated`    | none                                             | the error; what the model said |

  A field that is not marked is not sent, so a component that marks nothing exposes nothing but its events' names and messages. Every component SPEC states which of its fields are public, and the Reference shows them.

- **Why the script chooses, and not the component.** A component cannot know who a route's clients are. A chat page for customers should show that a tool is in use, and maybe not which one; an internal console may show every step. The same events serve both, chosen per call.

`tool.started` is new: today an agent reports a tool only when it has returned (AGT-008).

### Overriding an event

The default form of an event suits a client that knows Tessere's events. A client with a format of its own, or a script that wants to send a field that is not public, overrides it with an `Event` block:

```tess
Stream {
  events = ["tool.completed"]

  Events [
    // Sent as "status", instead of as tool.started.
    Event(status) {
      on = "tool.started"
      // Only for this tool. Without a condition, for every one.
      condition = {{ event.data.tool === "shipping-cost" }}
      data = {
        text = "Looking up the price…"
        tool = {{ event.data.tool }}
      }
    }
  ]
}
```

- **The id is the name the client sees.** It has no dot, so it cannot clash with a component's event, and it MUST NOT be one of the stream's own events (`start`, `text`, `partial`, `retry`, `result`, `error`, and those of nested text). The DSL reports either as an error.
- **`on`** names the event, or with a `*`, the events, that the block takes, as `events` does, with `nested` deciding which runs they may come from. An event that a block takes is sent as that block, and not also under its own name. Without a `condition`, or when the condition holds, the first block that takes it sends it; when the condition does not hold, the next block that takes it is tried, and with none left, the event is sent as `events` says, or not at all.
- **`data`** gives what the client receives, instead of the default form. Its expressions read `event`: the name, type, component, workflow, step and message of section 2, and its data with **all its fields**, not only the public ones, together with `config`, `request` and `session`. Without `data`, the default form is sent under the block's id. A field that is not public, such as a step's `output`, is sent only when the script writes it into `data`, where it is the script's decision, as it is when a responder sends a workflow's result.
- **When it fails.** An expression that fails sends nothing for that event, and the listener reports it as `stream.event.failed` (warn), with the block's id and the error. The run and the stream go on.
- **Order.** The emitter delivers events synchronously, but expressions may take time. The channel takes a copy of the event when it receives it, and evaluates the blocks after, so that later changes to the data cannot change what is sent. Events reach the client in the order they were emitted.

### Nested agents' text

With `nestedText = true`, the text that the models of nested agents write is sent too, as `nested-text`, or as `nested-partial` for an agent with a `Result`, with the agent's id and `run`, a number that tells apart runs of the same agent at the same time, such as two tool calls of one agent in one turn. A repair turn of a nested agent sends `nested-retry`. The called agent's own text is sent as `text` and `partial`, as before, so a client that ignores the nested events still shows only the answer.

It is off by default, and it is not offered over MCP, because it can show a client more than the script means to:

- **What a nested agent sees.** A nested agent sees what its tools return and the instructions it was given. A client may not be entitled to see those, and the agent's text can quote them. Take a `customer-lookup` agent that reads other customers' records to answer for one. Its answer to the calling agent is meant for that agent, not for the customer. The calling agent's answer is checked against its `Result` and shaped by its instructions for the client. A nested agent's text is a working step, and is checked by nothing on its way to the client.
- **Text from elsewhere.** What a tool returns can hold text written by others, such as a support ticket or a web page, which can steer a model to write something it should not (prompt injection). A client would see that text as it is written.
- **No event holds it.** What a model writes is never an event's public data: `message.generated` has no public fields. `nestedText` and an override that sends `message.generated` are the only ways it reaches a client, and both are written in the script, per call.

Turn it on where the client is entitled to see everything the nested agents see, such as an internal console or a developer's view of a run. The Reference states these risks where it describes `nestedText`.

## 5. How it works

```text
client ──POST /ask, Accept: text/event-stream──▶ HttpListener
                                                   │ maps the call's params (400 as now)
                                                   │ sets PROGRESS for the run: a channel
                                                   ▼
                                                 Agent ── checks Params (400 as now)
                                                   │ ──▶ start ─────────────────▶ listener writes 200 + headers
                                                   │ turn: model.generate({ ..., onText })
                                                   │        onText(delta) ──▶ text or partial
                                                   │ emits tool.started ──▶ framework's emitter
                                                   │                          ├─▶ logger, as now
                                                   │                          └─▶ channel, if it accepts it,
                                                   │                              with the public fields
                                                   │ answer checked against Result (retry)
                                                   ▼
                                                 result ──▶ responders ──▶ listener writes result, ends
```

- **The channel.** Core gets a key, `PROGRESS`, under which a listener gives the code of a call a channel for what a client sees (EXC-006): `IProgress`, with `start()`, `text(delta, from)`, `partial(value, from)`, `retry(from)`, `accepts(name, scope)` and `event(...)`, and an `AbortSignal` that tells the run nobody is listening any more. `from` says which agent and run the text comes from, so that the channel can tell the called agent's from a nested one's. The listener sets it around its call of the `workflowResolver`, with the `withValue` of its `$context`, as the agent sets its token budget (AGT-012). The framework's resolver and `IWorkflow` do not change.
- **Events reach the channel through the emitter.** The framework's emitter already delivers each event synchronously, in the async context of the code that emitted it (FW-012), so that the logger can read the session. It also offers each event to the channel it finds in that context, if any. The channel, which is the listener's, decides whether it wants the event: by its name, against `events`, and by its scope, against `nested`. An event is the call's own when its scope is the called workflow or agent, including its steps, and the models and connectors they use. The emitter then gives the channel the event with only its public fields, which it knows from the manifest, as it knows each event's level. An event no channel wants costs a lookup, and its data is not built (LOG-025).
- **The response starts with the run.** The workflow or agent calls `start()` when it has accepted its parameters, and the listener writes the status and the headers then. Until then nothing is sent, so parameters that cannot be mapped, or that the call rejects, are answered with the 400 a client gets today.
- **The agent's text.** An agent that finds a channel gives its model a callback for the text of each turn, and passes it on as `text` or `partial` (section 6), and sends `retry` before a repair turn. The workflows and agents it runs as tools get the same channel, so that their events can be sent with `nested`. Every agent gives the channel its text, and the channel sends a nested agent's only with `nestedText`.
- **The models.** `ModelRequest` gets `onText?: (delta: string) => void`, which a model type calls with the text of the reply as it arrives. `AnthropicModel` already streams; it listens to the stream's `text` events. `OpenAIModel` changes from `responses.create` to `responses.stream`, and listens to `response.output_text.delta`, then reads the whole reply with `finalResponse()`. It streams whether or not a callback is given, so that a long reply does not run into an HTTP timeout, as MDL-010 says of Anthropic. Thinking and reasoning are not sent: they are not the answer, and providers send only summaries of them, if anything.
- **The listener.** It writes to the raw response. When the run ends, it goes on as it does now: it sets `agent` or `workflow`, runs the `store` and the responders, and sends the response they give as `result`. Handlers after this one run as they do now, and only the last response is sent. A second streaming call in the same request sends its events to the stream that is already open.

The listener owns the stream: what the client receives, its format and its end. The framework only offers events to the channel that a listener set, and stays out of the protocol.

## 6. Structured answers

An agent with a `Result` asks its model for JSON (MDL-004), so the text it writes is JSON, such as `{"answer":"It costs`. Sending that as text would make every client parse incomplete JSON. Instead, the agent parses what has arrived of each turn, closing the strings, lists and objects that are still open, and sends the value as `partial`. Each `partial` is the whole answer so far, not a change to the last one, so a client replaces what it shows. A new turn starts a new value.

- A `partial` value is a preview. It is not checked against the `Result`, and it may lack required properties, or hold a string that is not yet complete. Only the value of `result` is the answer.
- Parsing stops at what is certain: a number is sent when it is complete, and a key without its value is not sent.
- The agent sends a `partial` at most every 50 milliseconds, with the latest value, and always the last one of a turn, so that a fast model does not send hundreds of events per second.
- The parser is a small function of `@tessere/agent`, with tests of its own (NFR-015), so that the agent does not depend on a provider's SDK for it.

An agent without a `Result` answers in text, which is sent as `text`, as it comes. It can write text in a turn that ends with tool calls, such as "Let me look that up." That text is sent too: it is what a person would see in a chat. With `tool.started` among the events, a client sees where the turn ended.

## 7. Failures, disconnects and limits

- **The run fails.** After the response has started, a failure the listener would have answered with a 500 is sent as `error`, with the body of that response: its built-in `{ "message": "Internal Server Error" }`, or the body of the responder that replaces it (LHTTP-015). It holds no details of the failure, which are logged (RSP-002). The same goes for a responder that fails, and for no responder that matches. Failure events the script names, such as `tool.failed`, carry only their public fields, unless an `Event` block of the script sends more.
- **The client goes away.** When the connection closes before the run has finished, the listener aborts the channel's signal. An agent stops: it aborts the model call in flight, through the signal it already passes to the SDK, and fails with a new `AgentError` code, `AGENT_CANCELLED`, which it reports as `agent.cancelled` (info), not as `agent.failed`. A workflow, which cannot be cancelled yet (WF-007), runs to its end, as do an agent's tools that are still running; what they send is dropped. The listener emits `request.cancelled` (info) instead of `request.completed`.
- **Limits.** `maxTurns`, `timeout` and `tokenBudget` apply as before (AGT-006). An agent's timeout is the whole run's, streamed or not. Proxies and load balancers often close a response that sends nothing for a while; the keep-alive comment of section 2 covers that, but not one that limits a response's whole length.
- **No limit on events.** A stream sends every event the script chooses, however many there are, apart from the rate of `partial` (section 6). A workflow that repeats a step for each item of a long list, once WF-011 exists, can send thousands. A limit is left for later, and recorded as an open question (section 14), so that it is decided with what such workflows need.
- **Retries.** A repair turn (AGT-005) sends `retry`, so a client can clear the answer it was showing. The run's own retries of a provider's errors (`retryCount`) happen inside one model call, and send nothing: a call that is retried has not sent text yet, since the SDKs only retry a request before its response has started.
- **Logs.** Streaming changes nothing the logger receives: every event still goes to the subscribers of the service definition, with all its data, at its level. `message.generated` (trace) stays the only event that holds what the model said (AGT-008), and it has no public fields. `request.completed` gets `streamed: true` for a request that was answered with a stream.

## 8. Progress over MCP

MCP lets a client ask for progress on a tool call: it gives a progress token in the request's `_meta`, and the server may send `notifications/progress` with that token, a number that grows with each one, and a message. The MCP listener can send the events of a tool's run this way, chosen as for HTTP, in the tool's `Progress` block:

```tess
McpListener(shipping) {
  Config { port = {{ config.port }} }

  Tools [
    Agent(@shipping-assistant) {
      // Sent to clients that ask for progress. Nothing, without this block.
      Progress {
        events = ["tool.started", "tool.completed"]
        nested = false
      }
    }
  ]
}
```

- The listener sets a channel for the run, as the HTTP listener does, and sends each event it accepts as one notification. Its `progress` counts the events sent; its `message` is the event's message, then its name and public data as JSON, such as `A tool was called (tool.started) {"tool":"shipping-cost","turn":1}`. There is no `total`, since a run's length is not known.
- Notifications are sent only when the client gave a progress token. Without one, the run sends nothing, and the response is the result, as now.
- `Event` blocks override events as they do for HTTP. A block's `data` gives the notification's message: a string as it is, anything else as JSON.
- An agent's text is not sent, nor a nested agent's: `Progress` has no `nestedText`. MCP has no way to stream a tool's result, and a progress message is not a place for an answer.
- The SDK's request context sends a notification related to the call (`ctx.mcpReq.notify`), and turns the response into an event stream when one is sent before the result. The listener needs no transport of its own for it.
- The `Progress` block is on the tool, not the listener, so that each tool chooses for itself, as each handler's call does.

## 9. Handlers without a call

A handler must call a workflow or an agent today (LHTTP-012). Some routes have nothing to run:

- a page or a file, such as the chat page of section 3;
- a health check, `GET /health`, answered with 200 while the service runs;
- a redirect from an old path, or a `410 Gone` for a retired endpoint;
- an answer to a CORS preflight, an `OPTIONS` request.

A handler may therefore have no call: `Workflow` and `Agent` become "at most one" instead of "exactly one". Such a handler runs its `store`, if it has one, and tries its responders, with `request`, `session` and `vars` in their context, and `workflow` and `agent` as earlier handlers left them. If none of its responders matches, the listener goes on with the next handler, as now.

The manifest format gets `x-tessere.atMostOne`, beside `exactlyOne`. A block that gives more than one of its attributes is reported with `DSL_EXCLUSIVE`, as now.

## 10. Files in Config

A chat page, like long instructions for an agent, is easier to write and review in a file of its own than in a string in the script. `%file(path)%` is a placeholder (DSL-052) that reads a text file when the service starts:

```tess
Config {
  chat_page = %file("chat.html")%
  assistant_instructions = %file("prompts/shipping-assistant.md")%
}
```

- The path is a string, relative to the directory of the script that holds the placeholder. It MUST NOT be absolute or leave that directory, so that a script cannot read files elsewhere on the machine, such as keys.
- The file is read as UTF-8 text when the service starts, as the environment variables are. A file that cannot be read fails the start, naming the path. `tessere validate` reports a file that does not exist, since files belong to the project, unlike its environment.
- Like the other placeholders, it is allowed only in the project's `Config`. Other blocks read the value as `{{ config.chat_page }}`. An agent's `instructions`, which are evaluated once when the service starts (AGT-003), read `{{ config.assistant_instructions }}`.
- The value is a string: the file is not parsed or run. A distribution that packages a script, such as a runtime image, must take the files the script reads along with it. That is for the runtime image to specify when it exists.

## 11. Changes to existing packages

| Package                    | Change                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/core`            | `IProgress` and the key `PROGRESS` (EXC-006)                                                                                                                                                                                                                                                                              |
| `@tessere/manifest`        | `public` on the fields of an event's data (CORE-039); `atMostOne` beside `exactlyOne`                                                                                                                                                                                                                                     |
| `@tessere/framework`       | The emitter offers each event to the channel in its context, with only its public fields (FW-012); reads `%file(path)%` when the service starts                                                                                                                                                                           |
| `@tessere/dsl`             | `%file(path)%` in the grammar (DSL-052); `atMostOne`; `DSL_UNKNOWN_EVENT` for a name in `events` or `on` that no type declares; the ids of `Event` blocks                                                                                                                                                                 |
| `@tessere/workflow`        | Calls `start()` when its parameters are accepted; marks its events' public fields                                                                                                                                                                                                                                         |
| `@tessere/agent`           | `ModelRequest.onText`; calls `start()`, `text`, `partial` and `retry` when it has a channel, with the agent and run they come from; `tool.started`; stops on the channel's signal (`AGENT_CANCELLED`, `agent.cancelled`); the parser of incomplete JSON; marks its events' public fields                                  |
| `@tessere/model-anthropic` | Calls `onText` from the stream's `text` events; marks `call.completed`'s public fields                                                                                                                                                                                                                                    |
| `@tessere/model-openai`    | `responses.stream` instead of `responses.create`, and calls `onText` from `response.output_text.delta`; marks `call.completed`'s public fields                                                                                                                                                                            |
| `@tessere/listener-http`   | `Stream` on the `Handler/Workflow` and `Handler/Agent` calls, with `events`, `nested`, `nestedText` and `Event` blocks; a handler without a call; the listener takes `$context`; the event-stream response, its keep-alive and its end; `request.cancelled`, `stream.event.failed`, and `streamed` in `request.completed` |
| `@tessere/listener-mcp`    | `Progress` on its tools, with `events`, `nested` and `Event` blocks, sent as progress notifications; `stream.event.failed`                                                                                                                                                                                                |
| `@tessere/runtime`         | `validate` checks that the files of `%file(...)%` exist                                                                                                                                                                                                                                                                   |
| `examples/hello-agent`     | `chat.html`, the `chat` route, `history` and `Stream`, a streaming request in `index.http`                                                                                                                                                                                                                                |

The logger does not change: it receives every event with all its data, as now. Connectors mark the public fields of their events when they are written or next changed; until then, their events can be named but send no data.

## 12. Alternatives considered

- **Sending every event of a run, or every event at a level.** A script author would expose more than they meant to, and levels say how much a log needs, not who may see an event. Naming events per call keeps the default at nothing.
- **Fields a manifest marks as private, instead of public.** A component author who forgot to mark a field would expose it. Marking what is safe means a mistake hides a field instead.
- **Only overrides, without public fields.** A script would need an `Event` block for every event it sends, to choose its fields. Public fields give a safe default form, and an override is written only where the default does not suit.
- **Overrides that see only public fields.** Safer, but a script could not send what a client is entitled to and a manifest does not mark, such as a step's output for an internal console. An override is written in the script, so a reviewer sees each field it sends.
- **Never sending nested agents' text.** Simpler and safer, but an internal console or a developer's view of a run is better with it. Off by default, with its risks stated, it serves those without changing what other clients see.
- **A stream subscriber in the service definition, beside the logger.** A subscriber is shared by every request, and cannot know which client an event belongs to. A channel per call, in the execution context, does.
- **Streaming whenever a client asks, without `Stream`.** A script author would not see in the script that a route can answer in a second way, in which the responders' headers are not sent. With `Stream`, it is a decision of the script, and a reviewer sees it.
- **`Stream` on the route or the handler.** A route can have several handlers, of which only some call workflows or agents. The call is where the run is, so that is where the decision is made.
- **WebSockets.** They carry messages both ways, which a request and its answer do not need. They need a protocol and a server of their own, and do not pass every proxy that plain HTTP passes. Server-sent events are plain HTTP, and the format providers and MCP's Streamable HTTP transport already use.
- **Lines of JSON (NDJSON).** Just as simple, but without event names, keep-alive comments or a content type browsers' tools recognize.
- **Sending the providers' own stream events.** Clients would depend on the provider of the model, which a project should be able to change without its clients noticing (MDL-001).
- **Replying early and letting the client ask for the result (RSP-003).** That suits runs longer than a client stays connected, and needs the result kept somewhere until it is collected, which is the durable workflows' design (DUR-002). It stays open in OQ-30. Streaming is for runs a client waits for, such as a chat.
- **Serving files from the listener, such as a `Files` block for a directory.** It is the better way to serve a website, with caching and content types. It is a larger feature, while `%file(...)%` also answers OQ-29. Both can exist.

## 13. Phases

| Phase                   | Delivers                                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Runs report progress | `PROGRESS` in Core; `public` fields and the emitter's offer to the channel; `start()` in workflows and agents; `onText` in both model types; the agent's text, `tool.started`, the parser of incomplete JSON, `AGENT_CANCELLED` |
| 2. HTTP streaming       | `Stream` on handler calls, with `events`, `nested`, `nestedText` and `Event` blocks; the event-stream response; disconnects; handlers without a call                                                                            |
| 3. Files and the page   | `%file(path)%`; the chat page in `examples/hello-agent`                                                                                                                                                                         |
| 4. MCP progress         | `Progress` on the MCP listener's tools, with `Event` blocks                                                                                                                                                                     |

Each phase is tested as the agents were: the emitter and the agent with a channel that records what it receives, the model types against their stand-ins sending streams, the listeners over real HTTP with a client that reads the stream and one that disconnects, and `examples/hello-agent` end to end in the runtime.

## 14. Open questions

The first draft's questions are answered above: workflows and nested agents report progress (section 4), the MCP listener sends progress notifications (section 8), a handler may answer without a call (section 9), a script may override how an event is sent, and may send nested agents' text (section 4). One stays open, and would become an open question of the specification, after OQ-34:

- **Volume.** A workflow that repeats a step for each item of a long list, once WF-011 exists, can emit thousands of events, and a stream sends all that the script chooses (section 7). Should a stream limit how many it sends, or how often, as it does for `partial`, and should the limit be the script's to set? This is decided when such workflows exist, with what they need.

## 15. Accepting the proposal

If the proposal is accepted:

- New requirements are added to the agent SPEC (the agent's channel, its text and `tool.started`, after AGT-014), its model requirements (`onText`, after MDL-006), the SPECs of the model types (after MDL-012 and MDL-022), the listener-http SPEC (`Stream` and the event-stream response, after LHTTP-015), and the listener-mcp SPEC (`Progress`, after LMCP-006). They get their ids then, since ids are never reused.
- EXC-006 lists `PROGRESS` among the keys Core defines. FW-012 says that the emitter offers events to a run's channel, with their public fields. CORE-039 and the manifest SPEC get `public` and `atMostOne`. DSL-052 adds `%file(path)%`, and the DSL SPEC adds `DSL_UNKNOWN_EVENT`. LHTTP-012 says that a handler may have no call, and that a streaming call's response starts with `start`. AGT-006 gets `AGENT_CANCELLED`, and AGT-008 `tool.started` and `agent.cancelled`.
- Every component SPEC that declares events says which of their fields are public.
- OQ-30 is answered for runs a client waits for, and keeps the question of replying early. OQ-29 is answered by `%file(path)%`. The question of section 14, the volume of a stream, is added, so that a limit is not forgotten.
- The documentation gets a section on streaming in the [User Guide](../user-guide.md); `Stream`, `Progress`, `Event` blocks, the public fields of each event, the risks of `nestedText`, handlers without a call and `%file(...)%` in the [Reference](../reference.md); and the new events in [section 6.4 of the logger SPEC](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components).
- The design moves into [examples/extended/index.tess](../../examples/extended/index.tess) first, and `examples/hello-agent` gets its chat page.
