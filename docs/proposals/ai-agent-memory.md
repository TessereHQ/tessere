# Proposal: memory for agents

Status: draft, 2026-11-29.

This proposal answers [OQ-27, conversations and memory](../../SPEC.md#oq-27-conversations-and-memory): whether agents should remember, what they should remember, and where. It recommends that an agent can keep a conversation, in a system the project already reaches through a connector, under a key the script gives. What an agent learns across conversations stays with the workflows that are its tools, as it can today. It builds on [the ai-agents proposal](ai-agents.md), whose review of 2026-11-27 found the problems that section 2 describes.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted. The scripts that use only what exists today were validated on the Standard Distribution. The one with the new `Conversation` block, in section 5, can't be until the block exists; the rest of it was validated without the block.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [What memory means](#3-what-memory-means)
4. [Is it worth it](#4-is-it-worth-it)
5. [A complete example](#5-a-complete-example)
6. [The Conversation block](#6-the-conversation-block)
7. [One run with a conversation](#7-one-run-with-a-conversation)
8. [The key](#8-the-key)
9. [Where conversations are kept](#9-where-conversations-are-kept)
10. [Memory across conversations](#10-memory-across-conversations)
11. [Safety, privacy and testing](#11-safety-privacy-and-testing)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

"Memory" names three things, and the proposal treats each on its own:

| Kind                        | What it is                                                                                | Today                                                            | Proposed                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A run's context             | What the model has seen in one run: the prompt, its tool calls and their results          | The agent keeps it for the run (AGT-004)                         | No change                                                                      |
| A conversation              | The earlier exchanges of one thread, such as a chat, across runs                          | Only as `messages`, which the caller keeps and sends             | Kept by the service, in a store, under a key the script gives                  |
| Memory across conversations | What the agent learned about a customer or a case, for every later conversation of theirs | Workflows as tools, which read and write the project's databases | No change. A pattern for the documentation, and a built-in kind later, if ever |

The proposal adds:

- **A `Conversation` block** in `Agent`: where the conversation is kept, under which key, how many messages the model is given and for how long it is kept. The agent loads the conversation before it asks the model, and saves the question and its answer when the run has answered.
- **Stores are connectors.** A connector whose system can keep conversations, such as `FilesystemConnector`, and later `PostgresConnector`, `MongodbConnector` and `RedisConnector`, implements a small contract of Core beside `IConnector`: `IConversationStore`. This is how the MCP connector implements `IToolProvider`. The agent uses any of them without depending on its package.
- **A key that says whose conversation it is**: a list of parts, such as the customer and the conversation's id, each of which must have a value. A run never falls back on a shared conversation, or on someone else's.
- **No built-in memory across conversations.** Workflows already keep and recall what an agent learns, with the bound parameters that keep a model to one customer. Section 10 shows how, and says what a built-in kind would need.

## 2. Where things stand

An agent is stateless. Each run starts from its instructions, its `messages` and its prompt (AGT-003), and ends with its answer. What the model saw during the run, its tool calls and their results, is gone when the run ends.

A conversation over several runs is the caller's. The caller keeps the earlier exchanges, and sends them with each new question as `messages`, a list of `{ role, text }`. The chat page of [examples/hello-agent](../../examples/hello-agent/index.tess) does this: it keeps the questions and answers in a list in the page. The review of 2026-11-27 found two problems with that ([section 17 of the ai-agents proposal](ai-agents.md#17-review-2026-11-27)):

- **The caller's account is trusted.** An `assistant` message among `messages` is not checked to be the model's, so a client can put words in the assistant's mouth ([section 12](ai-agents.md#12-safety-cost-and-testing)).
- **Only text survives.** The tool calls and results of earlier runs are not in `messages`.

Two more follow from it:

- **Only a client that keeps state can have a conversation.** A listener whose events come from a system, such as a schedule, a filesystem listener or the messages of a support ticket on a queue, has no client to keep the history. Nor does an MCP client that calls a project's agent as a tool.
- **The history travels with every request.** It grows with each exchange, and the client sends all of it each time.

A script can already keep a conversation itself. A workflow loads it with a `ConnectorStep`, runs the agent with an `AgentStep`, and saves the question and the answer with another `ConnectorStep`. The agent is hello-agent's, which reads `messages = {{ params.history }}`:

```text
PostgresConnector(chats)
  // Config as for any PostgresConnector.

  Queries
    // The last 40 messages of the conversation, oldest first.
    Query(history)
      sql = "SELECT role, text FROM (SELECT role, text, seq FROM messages WHERE customer_id = :customer AND conversation_id = :conversation ORDER BY seq DESC LIMIT 40) recent ORDER BY seq"

    // The question and its answer, after them.
    Query(add-exchange)
      sql = "INSERT INTO messages (customer_id, conversation_id, role, text) VALUES (:customer, :conversation, 'user', :question), (:customer, :conversation, 'assistant', :answer)"

Workflow(chat-turn)
  description = "Answers one message of a customer's conversation"

  Params
    customer: string
    conversation: uuid
    question: string

  Result
    answer: string

    resolver = {{ state.reply }}

  Steps
    ConnectorStep(history)
      connector = @chats
      options
        query = @history
        params
          customer = {{ params.customer }}
          conversation = {{ params.conversation }}

    AgentStep(reply)
      agent = @shipping-assistant
      params
        question = {{ params.question }}
        history = {{ state.history.rows }}

    ConnectorStep(save)
      connector = @chats
      options
        query = @add-exchange
        params
          customer = {{ params.customer }}
          conversation = {{ params.conversation }}
          question = {{ params.question }}
          answer = {{ state.reply.answer }}
```

It works, and the conversation is the service's: a client sends its question and the conversation's id, and can't change what the assistant said. But each script that does it writes the same plumbing, and leaves the same things out:

| Concern                                  | By hand                                                                                                                                              | Kept by the service (section 7)                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Two requests in one conversation at once | Both answer from the same history, and both are saved. Their rows can interleave, so that the second question comes between the first and its answer | The second save finds that the conversation has moved on, and fails |
| Its size                                 | `LIMIT 40` in the query. Past 40 messages, the beginning of the conversation, which the provider caches, changes with every exchange                 | Trimmed in halves, so that the beginning changes once in many runs  |
| How long it is kept                      | A job of the script's own deletes old rows                                                                                                           | `ttl`                                                               |
| The format                               | A table of the script's own, and its own mapping of rows to `messages`, for every agent that has a conversation                                      | The store's, which the agent reads and writes                       |

The proposal keeps what this workflow does, and takes from the script what every script would otherwise write again.

## 3. What memory means

Agent frameworks draw the same line. The history of one thread is kept by a store, under the thread's id. What is kept across threads, where a framework offers it, lives apart from it:

- **[OpenAI Agents SDK](https://openai.github.io/openai-agents-python/sessions/).** A session keeps the items of a conversation across runs, by the session's id. The store is SQLite by default, or another, such as Redis. A run reads the session before it starts, and adds its own items to it.
- **[LangGraph](https://docs.langchain.com/oss/python/langgraph/persistence).** A checkpointer keeps the state of a thread, by its id. A separate store keeps values that every thread can read, in namespaces, often a user's id ([memory](https://docs.langchain.com/oss/python/concepts/memory)).
- **[Anthropic's memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool).** The model asks to read and write files under `/memories`, and the application carries out each command on storage it chooses, checking every path. It is memory across conversations, written by the model. [Context editing](https://www.anthropic.com/news/context-management), on the provider's side, clears old tool results from a long conversation.
- **[Amazon Bedrock AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/memory-types.html).** Short-term memory holds the events of a session. Long-term memory is extracted from them in the background, by strategies such as summaries, facts and a user's preferences.

The first three let the application choose the store; AgentCore is a store of its own. In Tessere terms:

- **A run's context** exists: the conversation an agent keeps during its run.
- **A conversation** is what this proposal adds (sections 5 to 9).
- **Memory across conversations** is something a Tessere agent's tools can already do, because its tools are the project's workflows (section 10).
- **Memory shared between agents**, which the ai-agents proposal left to come "with conversation memory" ([section 6](ai-agents.md#6-orchestration)), is not added. A conversation belongs to one agent (section 8). Agents share data through parameters, results and the project's databases, as they do now.

## 4. Is it worth it

For a conversation kept by the service, yes:

- **It closes what the review found.** An agent with a conversation gets the earlier exchanges from the store, where its own runs saved them, and not from the caller.
- **Conversations no longer need a client that keeps state.** Schedules, files, queues and MCP clients can have them too.
- **It takes from scripts what the hand-made workflow leaves out**: two requests at once, the window, how long a conversation is kept, and a key that can't fall back on a shared conversation.
- **Requests stay small.** A client sends its question and the conversation's id.
- **It costs little.** A contract in Core: types, an interface, an error and a function, as for `IToolProvider`. A block in the agent component. And a store in each connector that can keep conversations, starting with one. The model contract (`IModel`), the listeners and the runtime don't change. Under VER-008, the change to Core is a new minor version of every package.

For memory across conversations, not now:

- **What it holds is the project's data**: facts about customers and cases, and their preferences. Those belong in the organization's own tables, under its own rules. Workflows already read and write them, and tools already let a model choose when to (section 10).
- **What a built-in kind would add is a design of its own.** Recall by meaning needs embeddings, which `IModel` doesn't offer, and a store that searches by vector, which no connector is. Extraction in the background needs a model call after the run, which a workflow can already make with a `PromptStep` (section 10).

## 5. A complete example

The shipping assistant of [examples/hello-agent](../../examples/hello-agent/index.tess), with its conversation kept by the service rather than by the chat page. Only the `Conversation` block is new:

```text
Project
  title = "Shipping assistant"

  Config
    port = %env(PORT, "8080")%
    anthropic_api_key = %secret(ANTHROPIC_API_KEY)%

  AnthropicModel(claude)
    Config
      apiKey = {{ config.anthropic_api_key }}
      model = "claude-opus-5-5"

  // Where conversations are kept: files under ./data. Any connector that
  // keeps conversations will do, such as a PostgresConnector.
  FilesystemConnector(chats)
    Config
      root = "./data"
      createRoot = true

  HttpListener(api)
    Config
      port = {{ config.port }}

    // Who the customer is: a header that a gateway in front of the service
    // sets once it has authenticated the caller.
    Session
      customerId = {{ request.headers["x-customer-id"] }}

    Routes
      Route(ask)
        method = "POST"
        path = "/conversations/{conversation}/messages"

        Handlers
          Handler
            Agent(@shipping-assistant)
              params
                customerId = {{ session.customerId }}
                conversation = {{ request.params.conversation }}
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

    Params
      customerId: string
      conversation: uuid
      question: string

    // The conversation so far, kept by the service: loaded before the
    // model is asked, and the question and its answer saved once it has
    // answered.
    Conversation
      store = @chats
      key = {{ [params.customerId, params.conversation] }}
      maxMessages = 50
      // 30 days.
      ttl = 2_592_000_000

    Result
      answer: string

    Tools
      Workflow(@shipping-cost)

  // Workflow(shipping-cost) as in examples/hello-agent.
```

What happens on the second question of a conversation:

1. A gateway in front of the service has authenticated the customer, and set `x-customer-id: c-42`. The listener's `Session` reads it. The route maps it, the conversation's id from the path and the question into the agent's parameters. A request without the header is refused by a validator of the handler, with 400, before the agent starts: parameters the agent rejects would be the script's mistake (LSN-009).
2. The agent evaluates its key, `["c-42", "9b2e…"]`, and loads the conversation that `shipping-assistant` keeps under it in `chats`. The conversation holds two messages: the first question, "What does it cost to send a 2 kg parcel to Germany?", and its answer, `{"answer":"It costs €9.50."}`. The agent emits `conversation.loaded`.
3. **Turn 1.** Claude gets the instructions, those two messages and the new question, "And to France?". It knows from the conversation that the parcel weighs 2 kg, and calls `shipping-cost` with `{ "weight": 2, "country": "FR" }`, which gives `{ "cost": 11, "currency": "EUR" }`.
4. **Turn 2.** Claude answers `{ "answer": "To France it costs €11.00." }`, which matches the `Result`.
5. The agent saves the question and the answer after the two messages it loaded, and emits `conversation.saved`. The conversation now holds four messages.
6. The responder answers with `{ "answer": "To France it costs €11.00." }`, as before.

The client sends only its question. It makes the conversation's id itself, a new UUID for each new conversation. The key holds the customer as well as that id. So a client that sends another customer's conversation id gets a new conversation of its own, not the other customer's.

## 6. The Conversation block

| Entry         | Default | Meaning                                                                                                                                                                                                                      |
| ------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`       |         | A reference to a connector that keeps conversations, such as `@chats`. One that can't, or that is `readOnly`, is refused when the service starts                                                                             |
| `key`         |         | Whose conversation it is: a list of parts, each a string or a number, such as `{{ [params.customerId, params.conversation] }}`, or a single part. Evaluated for each run, with `params` in scope, as `prompt` is (section 8) |
| `maxMessages` | `50`    | The most earlier messages the model is given, the newest. A question and its answer are two (section 7)                                                                                                                      |
| `ttl`         |         | Milliseconds after which a conversation that nobody has added to is forgotten. Without it, the conversation is kept until the store's own rules remove it                                                                    |

An agent gives at most one of `messages` and `Conversation` (`x-tessere.atMostOne`). With a conversation, the earlier exchanges are the store's, not the caller's.

`Conversation` is a block, as `Params` and `Result` are, so that its entries stay together. In the agent's manifest, as a sketch:

```yaml
Conversation:
  type: object
  properties:
    store: { x-tessere: { reference: connector } }
    key: { x-tessere: { expression: runtime, scope: [params] } }
    maxMessages: { type: integer, minimum: 2, default: 50, x-tessere: { expression: instantiation } }
    ttl:
      type: integer
      minimum: 1
      description: Milliseconds after which a conversation that nobody has added to is forgotten.
      x-tessere: { expression: instantiation }
  required: [store, key]
  additionalProperties: false
```

## 7. One run with a conversation

When an agent with a `Conversation` runs:

1. It checks its parameters, as it does now (AGT-002).
2. It evaluates its key. A part that is undefined, null, empty, or neither a string nor a finite number ends the run with `AGENT_CONVERSATION_KEY`, before the store is asked (section 8).
3. It loads the conversation, which the agent's id and the key name in the store. A conversation the store doesn't have, or that has expired, is empty. If the store can't be reached, or what it holds isn't a list of `{ role, text }`, the run ends with `AGENT_CONVERSATION_UNAVAILABLE`. A model without the conversation would answer, but as if the customer had said nothing before, just as a model without its tools would answer wrongly (`AGENT_TOOLS_UNAVAILABLE`).
4. It runs as it does now, with the conversation's messages where `messages` would be, before the prompt.
5. When the model has answered, and the answer matches the `Result`, it saves two messages after those it loaded. The first is the prompt, as the model was given it. The second is the answer, as the model wrote it: the text, or the JSON of the `Result`. Then it returns its result.

A run that doesn't answer saves nothing, whether it failed, ran out of time, turns or budget, or was cancelled. So the conversation holds only exchanges that ended in an answer, and a client that tries again finds the conversation as it was.

**The save completes.** Once the model has answered, the run's `timeout`, and a client that went away, no longer stop the run. They stop the model and the tools, not the save, which the store's own timeout bounds (CONN-002). An answer that a client saw streamed (AGT-015) is then in the conversation too. A save that fails ends the run with `AGENT_CONVERSATION_UNAVAILABLE`, and the caller gets no answer, though the model gave one. Otherwise the next run would answer a follow-up to an answer that the conversation doesn't hold (section 15).

### What is kept: the dialogue

| Kept                                                                                   | Not kept                                                       |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| The prompt, as the model was given it: the text of `prompt`, or the parameters as JSON | The tool calls, and their results                              |
| The answer, as the model wrote it                                                      | A turn that repaired an answer that didn't match (AGT-005)     |
| When each was said                                                                     | The provider's own form of a reply, such as thinking (MDL-002) |

Only the dialogue is kept, because:

- **It is what the caller and the model said to each other**, and what `messages` holds today. The next run sees what the chat page sends now.
- **Tool results go stale.** An order's status, a price or a stock level read in an earlier run would reach the model as if it were current. Without them, a model that needs a value again calls the tool again, and gets today's.
- **It doesn't need the script, the model or the provider to stay the same.** A tool that was renamed or removed, another model and another provider can all read a conversation of text. Neither the providers' rules on what must follow a tool call, nor their own forms of a reply, ever meet a conversation that a later version of the script continues.
- **It is smaller**, both in what each run sends and in the personal data that is kept.

The price is that a follow-up that needs a detail of an earlier tool result calls the tool again, unless the answer gave the detail. Keeping the whole transcript is an alternative (section 13), and could become an option (section 15).

### The window

A conversation is trimmed when it is saved. When a save would take it past `maxMessages`, the oldest exchanges, each a question with its answer, are dropped in the same write, until at most half of `maxMessages` remain, or the new exchange alone. So the model is never given more than `maxMessages` earlier messages, and a conversation that has been trimmed gives it about half of them at the least.

Trimming by half, rather than one exchange at a time, is for the providers' caches. A provider caches the beginning of what a run sends: the instructions, the tools and the conversation ([ai-agents, section 7](ai-agents.md#7-the-model-contract)). A conversation that lost its oldest exchange on every run would start differently every time. Trimmed by half, with the default of 50, it starts differently once in 14 runs. That helps where runs follow each other within the provider's cache lifetime.

`maxMessages` is a number of messages, not of tokens: a long answer counts as one. A conversation that outgrows the model's context window still ends as `MODEL_TRUNCATED` ([ai-agents, section 15](ai-agents.md#15-open-questions)). Within a run, the conversation is still only added to (MDL-002): trimming happens between runs, when a conversation is saved, and no run sees its beginning change.

### Two runs at once

A save names the version of the conversation that the run loaded (section 9). If another run has saved to the conversation in the meantime, the second save doesn't overwrite or interleave with the first. It fails, and its run ends with `AGENT_CONVERSATION_CONFLICT`. A client that tries again gets an answer that knows about the first exchange. A listener that handles the events of one conversation one at a time, as a consumer of one queue partition would, never meets a conflict.

The HTTP listener answers a conflict as it answers any agent that failed, with a 500 (LHTTP-006). A script can replace that response (LHTTP-015), but can't yet tell a conflict from another failure ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)).

### Errors and events

Three codes join those of `AgentError` (AGT-006):

| Code                             | When                                                                                    |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| `AGENT_CONVERSATION_KEY`         | A part of the key has no value, or is neither a string nor a number                     |
| `AGENT_CONVERSATION_UNAVAILABLE` | The store couldn't load or save the conversation, or what it holds isn't a conversation |
| `AGENT_CONVERSATION_CONFLICT`    | Another run saved to the conversation after this one loaded it                          |

Two events join the agent's:

| Event                 | Level | Data                                                                   |
| --------------------- | ----- | ---------------------------------------------------------------------- |
| `conversation.loaded` | debug | `messages`, how many were loaded; `duration`                           |
| `conversation.saved`  | debug | `messages`, how many the conversation holds now; `dropped`; `duration` |

All their fields are public (CORE-039). Neither event holds the key, since a key usually names a customer, nor what was said. So `message.generated`, at `trace`, stays the only event that holds what the model was asked or said (AGT-008).

### Steps and tools

- **An `AgentStep`'s agent saves when it answers, not when its workflow ends.** A workflow that fails after the step leaves the exchange in the conversation.
- **An agent with a conversation that is another agent's tool keeps its own conversation**, under its own key (section 8), apart from its caller's.
- **A durable workflow** that resumes re-runs an interrupted step (DUR-004), and an `AgentStep` re-run that way would add its exchange again. Durable workflows don't exist yet. The question belongs with durable agents ([OQ-32](../../SPEC.md#oq-32-durable-agents)).

## 8. The key

A conversation's key says whose conversation it is. Three rules keep a conversation to the people it belongs to.

**It holds who the conversation belongs to.** A conversation's id alone, as a client makes it, is secret only as long as nobody else learns it, from a log, a URL or a shared screen. A key that also holds the customer gives a client that learns another's conversation id a conversation of its own. The customer comes from what the listener knows of the caller, such as a session attribute that a gateway sets once it has authenticated them. The key is evaluated with the agent's `params` in scope, since the session isn't in an agent's scope (EXC-004). The listener maps who the caller is into a parameter, as it does for a tool's bound parameters.

**Every part must have a value.** A key is a list of parts, each a non-empty string or a finite number, kept as its decimal text. A run whose key has a part without a value ends with `AGENT_CONVERSATION_KEY` before the store is asked. This is the rule a tool's bound parameters follow: a call of a tool whose bound parameter has no value fails, rather than run without it (AGT-011).

A key written as one string would hide a missing part. A string template gives the text of each of its expressions (DSL-091), and `undefined` becomes the text `"undefined"` (`packages/runtime/src/Builder.ts`). So for a caller without a `customerId`, `"{{ params.customerId }}/{{ params.conversation }}"` names the conversation `undefined/9b2e…`: a key that no longer says whose conversation it is. A list also keeps its parts apart in the store (section 9). Every conversation of one customer can then be found by the first part, such as to forget them, and a `/` within a part can't be mistaken for the boundary between two.

**It belongs to the agent.** A conversation is kept under the agent's id and the key, so two agents with the same key keep two conversations. An agent's conversation holds the answers that its own instructions led to, in the shape of its own `Result`. Another agent that continued it would read answers it never gave. Renaming an agent starts its conversations afresh.

Two consequences for scripts:

- **Agents that are tools.** The key reads the agent's parameters, and a tool's parameters are the model's to choose unless the script binds them (AGT-011). An agent with a conversation that is another agent's tool, or an MCP listener's tool, needs the parameters that its key reads bound, as `customerId` is bound in a tool's `params`. Otherwise the calling model, or the MCP client, chooses whose conversation to continue. `tessere validate` can't tell yet which parameters a key reads (section 15).
- **An agent without a `prompt`** gives the model its parameters as JSON (AGT-003), the key's parts among them, and the conversation keeps that text. An agent with a conversation is best given a `prompt`.

## 9. Where conversations are kept

### Stores are connectors

The conversation is kept in a system the project reaches through a connector, like the other systems its workflows read and write. A connector already holds what that needs: the system's address and credentials, from `Config`, as secrets (CONN-004); its connections and timeouts (CONN-002); closing when the service stops (CONN-005); and events. The data stays in the organization's own systems. Its own rules, backups and tools apply there, and a workflow's `ConnectorStep` can reach it, such as to forget a customer.

The agent doesn't go through `do(request)`, though. A `ConnectorStep` gives a connector a request in that connector's own shape, such as a query for Postgres or an operation for the filesystem, and gets its response (CONN-001). An agent can't write such requests for every connector. And keeping a conversation needs more than one call: a load, and a save that fails if the conversation has moved on since.

So a connector that can keep conversations implements a contract of Core beside `IConnector`, as the MCP connector implements `IToolProvider` beside it ([the draft proposal](mcp-connector.md)). A sketch:

```ts
/** Whose conversation it is: the agent's id, and the parts of the key its script gives. */
export type ConversationId = {
  readonly agent: string;
  readonly key: readonly string[];
};

/** A conversation, as a store keeps it. */
export type StoredConversation = {
  /** Its messages, oldest first, as they were saved: JSON values, which the store doesn't read. */
  readonly messages: readonly unknown[];
  /** How many messages were ever saved to it: 0 for one the store doesn't have. */
  readonly version: number;
};

/** What a save does besides adding messages. */
export type ConversationSave = {
  /** The version the conversation was loaded at. */
  readonly version: number;
  /** How many of the oldest messages to drop, in the same write. */
  readonly drop: number;
  /** Milliseconds after which the conversation is forgotten, unless it is saved to again. */
  readonly ttl?: number | undefined;
};

/**
 * A component that keeps the conversations of agents, such as a connector to
 * a database, so that an agent can continue a conversation across runs.
 */
export interface IConversationStore {
  /** Whether it can save conversations: false for a connector that is read-only. */
  canSaveConversations(): boolean;
  /** The conversation, or an empty one at version 0. One that has expired is empty. */
  loadConversation(id: ConversationId, signal?: AbortSignal): Promise<StoredConversation>;
  /**
   * Adds messages after those of `save.version`, and gives the new version.
   *
   * @throws ConversationConflictError if the conversation is not at `save.version`.
   */
  saveConversation(
    id: ConversationId,
    messages: readonly unknown[],
    save: ConversationSave,
    signal?: AbortSignal,
  ): Promise<number>;
}

/** Whether a value, such as a connector, is a conversation store. */
export declare function isConversationStore(value: unknown): value is IConversationStore;
```

- **Messages are opaque to Core.** A message's shape belongs to the agent component, as the model contract does (CORE-019, [ai-agents, section 7](ai-agents.md#7-the-model-contract)), and Core keeps JSON values without reading them. The agent writes `{ role, text, at }`, where `at` is when the message was said, in ISO 8601, and reads `role` and `text`. A later version can add fields, which earlier ones ignore.
- **A version, not a lock.** The version counts every message ever saved to a conversation, so it only grows, even when messages are dropped. A save names the version it loaded. A store that finds another version fails with `ConversationConflictError`, a `DomainError` (CORE-004) with the code `CONVERSATION_CONFLICT`. Nothing is held between the load and the save, which can be minutes apart, so no lock can outlive an instance that crashed.
- **One write.** A save adds the messages, drops the oldest and sets when the conversation expires in one write, which happens entirely or not at all.
- **Not tried again.** A save is not idempotent, so a store doesn't retry it (CONN-003). A save that may or may not have happened, such as one whose connection was lost, fails, and so does its run.
- **Nothing said, and no key, in events.** A store's own events follow the agent's rule (section 7).
- **Refused when the service starts.** The agent refuses a `store` that isn't a conversation store, or that can't save, as `Connector(@id)` refuses a connector that provides no tools.

### How each connector keeps them

Each connector's SPEC says where and how it keeps conversations. A first sketch:

| Connector             | Where                                                                                                                                                                                                                              | A save                                                                                                                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FilesystemConnector` | A directory under its root, with a directory for the agent and one for each part of the key, encoded as names its sandbox accepts. In it is one JSON file for each exchange, named after the version it brings the conversation to | Creates the file in the connector's `create` mode, which fails if the file is there. Two runs that loaded the same version can't both write the next, even from two processes. Drops by deleting the oldest files |
| `PostgresConnector`   | A table the operator creates, as tables always exist for this connector, named in a setting of the connector                                                                                                                       | One `UPDATE` whose `WHERE` holds the version, or an `INSERT` for a new conversation, with the window as a `jsonb` list                                                                                            |
| `MongodbConnector`    | A collection, with one document for each conversation, and a TTL index on its `expiresAt`                                                                                                                                          | One `updateOne` whose filter holds the version, with `$push`, `$each` and `$slice`                                                                                                                                |
| `RedisConnector`      | Keys under its `keyPrefix`, which expire as Redis keys do                                                                                                                                                                          | From the connector's own design (section 14)                                                                                                                                                                      |

For Postgres, the table:

```sql
CREATE TABLE tessere_conversations (
  agent      text        NOT NULL,
  key        text[]      NOT NULL,
  version    bigint      NOT NULL,
  messages   jsonb       NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (agent, key)
);
```

Postgres and the filesystem have no expiry of their own. A conversation that has expired is read as empty, and replaced by the next save. Removing what nobody saves to again is a job for the operator, such as `DELETE FROM tessere_conversations WHERE expires_at < now()`. A connector that is `readOnly` can't save conversations, and says so (`canSaveConversations`).

## 10. Memory across conversations

What an agent should remember from one conversation for the next, such as a customer's preferred language or a promise made, is the project's data, and workflows already keep it. There are three ways, all of which exist today.

**The model chooses, through tools.** Two workflows, one that recalls notes and one that remembers a note, are the agent's tools, bound to the customer:

```text
Agent(support-assistant)
  description = "Helps a customer of the parcel service"
  model = @claude
  instructions = (mus){{
    You help customers of a parcel service. Call recall-notes before you
    answer, for what earlier conversations taught you about the customer.
    When the customer tells you something worth remembering for next time,
    such as the language they prefer, call remember-note.
  }}
  prompt = {{ params.question }}

  Params
    customerId: string
    question: string

  Result
    answer: string

  // Both tools are bound to the customer the request is for: the model
  // neither sees nor chooses customerId, so it can only read and write
  // that customer's notes.
  Tools
    Workflow(@recall-notes)
      params
        customerId = {{ params.customerId }}

    Workflow(@remember-note)
      params
        customerId = {{ params.customerId }}

Workflow(recall-notes)
  description = "Lists what earlier conversations taught about the customer, newest first"

  Params
    customerId: string

  Result
    notes: [string]

    resolver = {{ ({ notes: state.notes.rows.map((row) => row.note) }) }}

  Steps
    ConnectorStep(notes)
      connector = @notes-db
      options
        sql = "SELECT note FROM customer_notes WHERE customer_id = :customer ORDER BY created_at DESC LIMIT 20"
        params
          customer = {{ params.customerId }}

Workflow(remember-note)
  description = "Remembers one fact about the customer for later conversations, such as a preference"

  Params
    customerId: string
    note: string
      maxLength = 200
      description = "The fact, in one short sentence"

  Result
    saved: boolean

    resolver = {{ ({ saved: true }) }}

  Steps
    ConnectorStep(save)
      connector = @notes-db
      options
        sql = "INSERT INTO customer_notes (customer_id, note) VALUES (:customer, :note)"
        params
          customer = {{ params.customerId }}
          note = {{ params.note }}
```

**The script loads it.** A workflow reads the customer's profile with a `ConnectorStep`, and gives it to the agent as a parameter, which the agent's `prompt` includes. The model always has it, and the script decides what it holds.

**The script extracts it.** After the agent has answered, a `PromptStep` asks a model whether the exchange holds something worth keeping, in the shape of its `Result`, and a `ConnectorStep` saves it when it does. The steps of a workflow that runs the agent:

```text
Steps
  AgentStep(reply)
    agent = @support-assistant
    params
      customerId = {{ params.customerId }}
      question = {{ params.question }}

  PromptStep(extract)
    model = @claude
    instructions = "You read one exchange between a customer and an assistant, and say whether it holds a lasting fact about the customer, such as a preference. Most exchanges don't."
    prompt = "Customer: {{ params.question }}\nAssistant: {{ state.reply.answer }}"

    Result
      note?: string
        maxLength = 200

  ConnectorStep(save)
    condition = {{ state.extract.note !== undefined }}
    connector = @notes-db
    options
      sql = "INSERT INTO customer_notes (customer_id, note) VALUES (:customer, :note)"
      params
        customer = {{ params.customerId }}
        note = {{ state.extract.note }}
```

What these leave out:

- **The tools of a connector can't be bound.** `Connector(@id)` offers a connector's tools with `include` and `prefix`, but without `params`. So the script can't keep the tools of an MCP server that stores memories to one customer, as it can a workflow's. Until it can, memory across conversations belongs in workflows, or in a server that knows the caller by its own means.
- **Recall by meaning**, which finds memories by what they are about rather than by a key, needs embeddings and a store that searches by vector (section 4).
- **Claude's memory tool** is one of the provider's own tools, for Claude models. Offering it would make an agent less neutral, which is [OQ-31](../../SPEC.md#oq-31-providers-own-features). Its commands work on files under one directory, inside which the application must keep every path. That fits the filesystem connector's sandboxed root. Offering file commands as tools of that connector, which any model could use, is already one of [the filesystem proposal's open questions](filesystem.md#14-open-questions).

What a model remembers can carry what someone else wrote. A note made from a ticket's text, or from a web page's, is read by every later conversation of that customer as if it were the agent's own. Bound to one customer, it can mislead only that customer's conversations. A script that keeps only what a `Result` allows, as the extraction above does, bounds the shape of what is kept too.

## 11. Safety, privacy and testing

- **What the review found is closed.** An agent with a conversation gets the earlier exchanges it gave itself, from the store. A caller can no longer give it answers it never wrote. A workflow that writes to the store's table or files can still write anything there, as script authors are trusted (NFR-003).
- **Whose conversation it is** is up to the key (section 8). A key that holds only a client's conversation id is only as safe as that id is secret.
- **What persists.** A user's text and the model's answers outlive the run. A prompt injection in a user's message, or carried into an answer from a tool's result, is read again by every later run of the conversation, where a stateless agent would have forgotten it. The window and `ttl` bound how long that lasts, and the key bounds how far it reaches: one conversation.
- **Personal data.** A conversation is personal data, kept for as long as `ttl` says, or the store's own rules. It holds the prompts as the model got them. So a value that a schema marks `sensitive` (SCH-009), and that the `prompt` includes, is in the conversation. A customer is forgotten in the store. All the conversations of a customer can be found by the first part of their keys, and a workflow can delete them with the connector's own operations, such as a `ConnectorStep` with SQL. A step that does it whatever the store is, is an open question (section 15).
- **Events and logs** hold neither the key nor what was said (section 7).
- **What leaves the service** doesn't change. The provider receives the conversation, as it receives `messages` today.

Testing follows NFR-016 to NFR-019:

- **The agent** is tested with a store of the test's own, in memory, which implements `IConversationStore`. The tests cover loading, saving, trimming, expiry, conflicts, failures of either call, the checks of the key, a save that a timeout doesn't cut short, and that a run that fails saves nothing.
- **Each store** is tested against what the connector's tests already use in place of its system: real directories for the filesystem, PGlite served over Postgres's protocol, and the MongoDB connector's stand-in. Saves that race are among the tests.
- **`tessere test`** replaces every connector of a script with a mock ([the testing proposal](testing.md#5-mocking-a-connector)). The mock of a connector that keeps conversations keeps them in memory. A test can give the conversation a run starts from, and expect what the run saved. A store without a mock refuses every call, so an agent with a conversation fails with `AGENT_CONVERSATION_UNAVAILABLE`, as any call of a connector without a mock fails.
- **End to end**, a script in `packages/qa` holds two runs of one conversation, and a conflict, against a stand-in for a provider.

## 12. Changes to existing packages

| Package                         | Change                                                                                                                                                          | Touches                                                                                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/core`                 | `IConversationStore`, `ConversationId`, `StoredConversation`, `ConversationSave`, `ConversationConflictError` and `isConversationStore`, beside `IToolProvider` | `packages/system/core/src/Connector.ts`, [core SPEC, section 3](../../packages/system/core/SPEC.md#3-listener-session-and-connector-contracts) |
| `@tessere/agent`                | The `Conversation` block, and `atMostOne: [messages, Conversation]`; loading before the first turn and saving after the answer; three codes and two events      | `manifest.yaml`, `src/Agent.ts`, a new `src/Conversation.ts`, `src/Errors.ts`                                                                  |
| `@tessere/connector-filesystem` | `IConversationStore`                                                                                                                                            | `src/FilesystemConnector.ts`, a new `src/Conversations.ts`                                                                                     |
| `@tessere/test`                 | Mocks of connectors that keep conversations                                                                                                                     | `manifest.yaml`, `src/`                                                                                                                        |
| Later                           | `PostgresConnector`, `MongodbConnector` and `RedisConnector` as stores                                                                                          | Their packages                                                                                                                                 |

The rules the design touches, and how it fits them:

| Rule                  | How the design fits it                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CONN-001              | A connector performs one operation per `do(request)`. A store's calls are beside `do()`, as a tool provider's are                                                                                                                    |
| CORE-019              | A kind has a Core interface only if it applies to every component of the kind. `IConversationStore` isn't a kind's interface: like `IToolProvider`, it is something some connectors can do. CORE-019 doesn't say so yet (section 16) |
| WF-002                | A workflow's parameters are its only input. The conversation is read during the run, as a step reads a database. The caller still gives only parameters                                                                              |
| EXC-004               | The session isn't in an agent's scope, so the key reads parameters, which the listener maps from the session                                                                                                                         |
| MDL-002, ai-agents §7 | A run's conversation is only added to. Trimming happens between runs, when a conversation is saved                                                                                                                                   |
| AGT-003               | An agent has `messages` or a `Conversation`, not both                                                                                                                                                                                |
| AGT-006, AGT-008      | Three new codes. `message.generated` stays the only event with what was said                                                                                                                                                         |
| AGT-011               | A part of a key without a value fails the run, as a bound parameter without one fails a tool call                                                                                                                                    |
| CONN-003              | Saves are not retried                                                                                                                                                                                                                |
| CORE-029              | `maxMessages` doesn't need to be even, which a manifest couldn't say, since `multipleOf` isn't in the profile: the agent drops whole exchanges                                                                                       |
| VER-008               | The change to Core is a new minor version of every package                                                                                                                                                                           |

## 13. Alternatives considered

- **Leave conversations to the caller, and document the workflow of section 2.** Nothing changes. But the review's findings stay as they are, conversations stay with clients that keep state, and every script that wants one writes what section 2's table lists.
- **Workflows the agent names to load and save the conversation**, such as `load = Workflow(@load-chat)` and `save = Workflow(@save-chat)`. Core doesn't change, and any system a workflow reaches will do. But every project writes both workflows and a table. The agent's format becomes a contract of scripts, and the version check, the window and the expiry are the script's again: what section 2 found the hand-made workflow leaves out.
- **A kind of its own, with a type for each system**, such as `RedisMemory` and `PostgresMemory`, as models have one for each provider (MDL-001), with the contract in the agent component. Core doesn't change. But each type repeats a connector's configuration, connections and events, and a project whose data is in Postgres configures Postgres twice. A component that talks to another system is a connector.
- **The provider keeps the conversation**, as OpenAI's Conversations API and `previous_response_id` can. Tessere keeps conversations itself, and asks OpenAI to store nothing ([ai-agents, section 7](ai-agents.md#7-the-model-contract)), so that an agent works the same with every provider (AGT-042). Not every provider would keep one anyway.
- **A store the distribution wires**, as it wires the logger, so that a script gives only the key. Where conversations go would then be the operator's choice. But the Standard Distribution would need a store that suits every script, and the question is the same as where durable workflows keep their snapshots, which is open ([OQ-3](../../SPEC.md#oq-3-built-in-durable-storage)). If OQ-3 settles on a store, a connector to it can keep conversations too.
- **The agent keeps conversations in its process.** There is nothing to set up, but conversations are lost on a restart, and not shared between the instances of a service. Tests have the mocks of section 11 instead.
- **Keeping the whole transcript**, with the tool calls and their results. Follow-ups could use what the tools gave without calling them again. But the results go stale. A conversation would hold calls of tools that a later version of the script doesn't have, in the forms of the provider that made them. And it is larger, in tokens and in personal data.
- **The caller's call gives the key**, such as an entry of a handler's `Agent(@id)`, where `session` is in scope. The key would be bound to the caller where the caller is known. But every listener's call, `AgentStep` and `Agent(@id)` tool would need the entry, and a way to give it to the agent other than its parameters (WF-002).
- **A key written as one string.** It is easier to write. But a part without a value becomes the text `undefined`, and the store can't tell the parts apart (section 8).

## 14. Phases

| Phase            | Delivers                                                                                                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Conversations | The contract in Core; the `Conversation` block; `FilesystemConnector` as a store; mocks in `tessere test`; the User Guide and the Reference; the design in `examples/extended/index.tess`, then `examples/hello-agent` with its conversation kept by the service |
| 2. Databases     | `PostgresConnector` and `MongodbConnector` as stores; a step that reads or forgets conversations, whatever their store, with a delete in the contract (section 15)                                                                                               |
| 3. Redis         | `RedisConnector`, from a design of its own, with conversations among its uses                                                                                                                                                                                    |
| Later            | The transcript as an option; summarizing old exchanges rather than dropping them; durable agents (OQ-32); memory tools that stores offer; manifests that say what a type provides                                                                                |

## 15. Open questions

Each has a recommendation.

- **The block's name.** `Conversation` says what it keeps. `Memory` is the word agent frameworks use, both for this and for what is kept across conversations. Recommendation: `Conversation`, so that memory across conversations (section 10) can have a name of its own if it ever comes.
- **The dialogue or the transcript.** Recommendation: the dialogue (section 7), with the transcript as an option only once a use needs it.
- **A save that fails.** The run fails, though the model answered (section 7). The alternative is to answer, emit a warning, and leave the exchange out of the conversation. Recommendation: fail. An answer that the conversation doesn't hold makes the next run answer without it, while a caller can try again.
- **A default `ttl`.** Without one, conversations are kept until the store's own rules remove them. Recommendation: no default, and the User Guide asks for one. How long an organization keeps personal data is its own rule, which belongs with those a distribution sets ([OQ-20](../../SPEC.md#oq-20-app-log-fields-and-guardrails)).
- **Checking `store` when a script is validated.** `tessere validate` can check that `store` refers to a connector, but not that the connector keeps conversations. That is found when the service starts, as it is for `Connector(@id)` and tools. Recommendation: a field in which a type's manifest says what it provides, such as `provides: [tools, conversations]`, which `tessere validate` reads for both.
- **Reading, listing and forgetting conversations.** A chat page that is reloaded wants its conversation back. A customer who asks to be forgotten wants all of theirs gone. Today a workflow can do both with the store connector's own operations, but then each connector's layout becomes a contract of scripts. Recommendation: a step of the agent component, in phase 2, that reads a conversation, lists a customer's, or forgets them by the first parts of their keys, through the contract, whatever the store.
- **Agents with a conversation as tools.** Their key reads parameters that the calling model, or an MCP client, chooses unless the script binds them (section 8). Recommendation: `tessere validate` reports such a tool whose key's parameters aren't bound, once the DSL can tell which parameters an expression reads.
- **Handoffs** ([OQ-33](../../SPEC.md#oq-33-handoffs)). A conversation kept by the service is what a handoff would hand over. Recommendation: nothing yet. A conversation stays one agent's (section 8), and OQ-33 stays open.
- **Summarizing.** Dropping old exchanges loses what they said. Summarizing them keeps the gist, at the cost of a model call and a summary the model writes. Recommendation: later, as a call the save makes when it trims, so that a run's conversation is still only added to.

## 16. Accepting the proposal

Accepting it would change the specification in these ways:

- [OQ-27](../../SPEC.md#oq-27-conversations-and-memory) is resolved. An agent's conversation is kept by the service, in a store that a connector provides, under a key the script gives. Memory across conversations stays with tools and workflows.
- The [agent SPEC](../../packages/components/agent/SPEC.md) gets requirements for the `Conversation` block, the key, loading and saving, the window, failures and events, with ids given then, since ids are never reused. AGT-003, AGT-006 and AGT-008 change, and its manifest table lists the block.
- The [core SPEC](../../packages/system/core/SPEC.md) lists `IConversationStore` beside `IToolProvider`. CORE-019 says that Core may define a contract that some components of a kind implement beside the kind's own, so that other components can use them without depending on their packages.
- The SPEC of each connector that keeps conversations says where and how, starting with `connector-filesystem`.
- [The testing proposal](testing.md) gets the mocks of stores.
- The documentation gets a section on conversations in the [User Guide](../user-guide.md#agents), with the patterns of section 10. The [Reference](../reference.md#agent) gets the block, and [section 6.4 of the logger SPEC](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components) the events.
- The glossary gets Conversation and Conversation store.
- The design moves into [examples/extended/index.tess](../../examples/extended/index.tess) first, and then into [examples/hello-agent](../../examples/hello-agent/index.tess), whose chat page sends a conversation's id rather than its history.
- The pointers to this draft in [the ai-agents proposal](ai-agents.md), in sections 6, 12 and 15, say what was accepted.
