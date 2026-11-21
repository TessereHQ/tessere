# Proposal: the MCP connector

Status: draft, 2026-11-22. Phases 1 to 4 are implemented; the specification's requirements wait for the proposal to be accepted (section 10).

This proposal adds an MCP client to Tessere. A new component, `@tessere/connector-mcp`, calls the tools of a remote server over the [Model Context Protocol](https://modelcontextprotocol.io), for workflows, through a `ConnectorStep`, and for agents, as tools the model chooses from. It is the counterpart of `@tessere/listener-mcp`, which offers a project's workflows and agents to agents elsewhere. The [ai-agents proposal](ai-agents.md#6-agents-that-call-agents) left it for later: "Agents in other services, which the MCP listener exposes, and which a later MCP connector could call."

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 10 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Calling a tool from a workflow](#2-calling-a-tool-from-a-workflow)
3. [Remote tools for agents](#3-remote-tools-for-agents)
4. [The connector](#4-the-connector)
5. [How it works](#5-how-it-works)
6. [Changes to existing packages](#6-changes-to-existing-packages)
7. [Alternatives considered](#7-alternatives-considered)
8. [Phases](#8-phases)
9. [Open questions](#9-open-questions)
10. [Accepting the proposal](#10-accepting-the-proposal)

## 1. Summary

Tessere is a generic runtime: it can't know which systems its users' services must reach. More and more of those systems offer an MCP server, often before they offer anything else built for agents. Today a script can only reach one with an `HttpConnector`, writing MCP's JSON-RPC by hand, and an agent can't reach one at all: its tools must be the project's own workflows and agents (AGT-010).

The proposal adds:

- **`McpConnector`**: a connector to one remote MCP server, over Streamable HTTP, the transport the MCP listener serves.
- **Tools for workflows**: a `ConnectorStep` calls one of the server's tools, with `{ tool, arguments }`, and stores what it gives.
- **Tools for agents**: `Connector(@id)` in an agent's `Tools` offers the model the server's tools, all of them or those its `include` names, with an optional `prefix` before their names.
- **A tool-provider contract in Core**, so that agents use the tools of any connector that provides them, without depending on MCP.
- **Closing connectors**: the framework closes the connectors that hold something, such as a session, when the service stops (CONN-005, which nothing implemented).

## 2. Calling a tool from a workflow

A connector is declared once, with the server's endpoint and, for a server that needs one, a token from the environment:

```hcl
Connectors [
  McpConnector(shipping) {
    description = "The shipping tools of examples/hello-mcp"

    Config {
      url = {{ config.shipping_url }}
      headers = { Authorization = "Bearer %env(SHIPPING_TOKEN)%" }
      timeout = 10000
    }
  }
]
```

A `ConnectorStep` calls one tool. Its `options` name the tool and give its arguments:

```hcl
ConnectorStep(cost) {
  connector = @shipping
  options = {
    tool = "shipping-cost"
    arguments = {
      weight = {{ params.weight }}
      country = {{ params.country }}
    }
  }
}
```

The step stores what the tool gave: its `content`, as MCP gives it, a list of text, images and resources; its `structuredContent`, if it has any; `text`, the text of its content joined by newlines; and `isError`.

A tool that reports a failure, with `isError`, is an answer, not an error of the call, as an HTTP response with status 500 is for an `HttpConnector`. The step doesn't fail, and the workflow decides what it means, with a `condition` on the steps after it. A call that gets no answer, an error of the protocol, such as a tool the server doesn't have, and a request without a tool fail the step.

## 3. Remote tools for agents

An agent offers a connector's tools to its model with `Connector(@id)`, beside its workflows and agents:

```hcl
Agent(triage) {
  Tools [
    Workflow(@lookup-customer)
    Connector(@github) {
      include = ["get_issue", "search_issues"]
      prefix = "gh_"
    }
  ]
}
```

- **Listed for each run.** The agent lists the connector's tools when a run starts, and offers the model each one under its own name, with its own description and input schema. The connector keeps a listing for a time (`toolsTtl`), so a run doesn't cost a round trip each time.
- **`include`** names the tools to offer. Without it, the model gets every tool the server lists, which changes when the server changes; naming them keeps the agent's contract fixed, and is what the documentation recommends.
- **`prefix`** is put before each name the model sees, so that tools of different servers, or a server's tool and a workflow, keep apart. The agent calls the tool by its own name.
- **Failures go to the model**, as for workflows (AGT-013): what a tool says of a failure it reports, which MCP means for the model; for any other failure, an error without details (RSP-002). The run goes on.
- **A run without its tools doesn't start.** A listing that fails, a tool in `include` that the server doesn't list, a name that providers don't allow (`^[a-zA-Z0-9_-]{1,64}$`), or two tools with the same name end the run with an `AgentError`: `AGENT_TOOLS_UNAVAILABLE` or `AGENT_TOOL_CONFLICT`. A model without the tools it was meant to have would answer, but wrongly.
- **Remote calls stop with the run.** They are given the run's signal, so a run that times out or is cancelled (AGT-006, AGT-015) stops them, which workflows can't do yet (WF-007).
- A connector that provides no tools, such as an `HttpConnector`, is refused when the service starts.

## 4. The connector

| Setting      | Default  | Meaning                                                                               |
| ------------ | -------- | ------------------------------------------------------------------------------------- |
| `url`        |          | The server's Streamable HTTP endpoint, http or https                                  |
| `headers`    |          | Headers sent with every request, such as `Authorization`, each an expression at start |
| `timeout`    | `30000`  | Milliseconds one attempt may take before it fails                                     |
| `retryCount` | `0`      | How many times a call that gets no answer is tried again                              |
| `retryDelay` | `0`      | Milliseconds to wait before each retry                                                |
| `toolsTtl`   | `300000` | Milliseconds a listing of the server's tools is kept                                  |

- **One connection, opened on first use.** The connector opens a connection when it is first used, not when the service starts, so a server that is down doesn't stop the service from starting. It keeps the connection, and opens another after one fails. A server that keeps sessions and has forgotten the connector's is answered with a new session, once, without counting it as a retry.
- **Retries** are off by default (CONN-003). With `retryCount`, a call that gets no answer, such as one that times out or can't connect, is tried again: a listing of the tools always, a tool only when the server says it is read-only or idempotent (`readOnlyHint`, `idempotentHint`), from the last listing. These are the server's own claims, which nothing checks. An error the server answers with, and a tool that reports a failure, are never tried again.
- **Events**: `tools.listed` (debug), `call.completed` (debug, with `isError`), `call.retried` (info) and `call.failed` (warn). None holds a call's arguments or result, and the url is given without its query string, which can hold secrets, as for the HTTP connector.
- **Closing**: when the service stops, the connector ends its session, for a server that keeps one, and closes its connection.

## 5. How it works

```
Agent ──Connector(@id)──> ConnectorTools ──IToolProvider──> McpConnector ──Streamable HTTP──> MCP server
Workflow ──ConnectorStep──────────────────────IConnector.do──┘
```

- **Core** gets a tool-provider contract beside `IConnector`: `IToolProvider`, with `listTools(signal)`, which gives `ProvidedTool`s (name, description, input and output schemas in JSON Schema, and the server's read-only and idempotent claims), and `callTool(name, args, signal)`, which gives a `ProvidedToolResult` (the output as text for a model, whether the tool reports a failure, and its structured content). `isToolProvider` tells whether a connector is one. The contract holds no MCP types, so another connector could provide tools too.
- **`IConnector`** gets an optional `close()`. The framework's `Processor` calls it on each connector that has one, once the listeners have stopped, and logs a connector that fails to close, as it does for listeners.
- **`@tessere/connector-mcp`** implements both with the official TypeScript SDK, `@modelcontextprotocol/client`, version 2, the line of the server SDK the MCP listener uses. The SDK negotiates the protocol revision; tests run against the listener's server.
- **`@tessere/agent`** gets the call type `Agent/Connector`, exported as `ConnectorTools`, whose `$target` is the connector. It refuses a connector that isn't a tool provider when the service starts. An agent's tools are `ToolCall`s and `ConnectorTools`; for each run, the agent expands the second into one tool per remote tool.

## 6. Changes to existing packages

| Package                  | Change                                                                                                                          | Files                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `@tessere/core`          | `IToolProvider`, `ProvidedTool`, `ProvidedToolResult`, `isToolProvider`; `IConnector.close?()`                                  | `packages/core/src/Connector.ts`                                          |
| `@tessere/framework`     | `Processor.stop()` closes the connectors after the listeners                                                                    | `packages/framework/src/Processor.ts`                                     |
| `@tessere/agent`         | `Connector(@id)` in `Tools`, with `include` and `prefix`; `ConnectorTools`; `AGENT_TOOLS_UNAVAILABLE` and `AGENT_TOOL_CONFLICT` | `manifest.yaml`, `src/ConnectorTools.ts`, `src/Agent.ts`, `src/Errors.ts` |
| `@tessere/connector-mcp` | New                                                                                                                             | `packages/components/connector-mcp`                                       |
| `@tessere/runtime`       | The Standard Distribution includes the MCP connector                                                                            | `services.yaml`, `package.json`                                           |
| Examples                 | `hello-mcp-client`: a workflow and an agent that use the tools of `hello-mcp`                                                   | `examples/hello-mcp-client`                                               |

## 7. Alternatives considered

- **A wrapper workflow for each remote tool.** It works today, with an `HttpConnector` that writes MCP's JSON-RPC, and needs no change to agents. But each tool needs a workflow that repeats the server's schemas, which go out of date when the server changes, and each call pays for the connection's set-up, since an `HttpConnector` keeps no session.
- **The providers' own MCP connectors**, such as Anthropic's, where the provider calls the server (OQ-31). Less work, but the calls happen outside Tessere's loop: no events, limits or errors of Tessere's own (AGT-041), no way to bind or check them, and agents tied to one provider (AGT-042).
- **Agents that depend on `connector-mcp` directly.** Simpler, but it ties the agent component to one protocol. The contract in Core costs two types and a function, and lets any connector provide tools.
- **Listing the tools when the service starts.** It would let the agent refuse a missing tool before any run, but a server that is down would stop the service from starting, and a server's tools can change while the service runs. Listing for each run, with the connector's cache, costs one round trip every `toolsTtl`.
- **Failing a step for a tool's `isError`.** Simpler for scripts that only want the happy path, but it would lose what the tool said, which is meant to be read, and treat an answer as a fault. The HTTP connector doesn't fail a step for a 500 either.

## 8. Phases

| Phase                       | Contents                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1. Core and framework       | The tool-provider contract; `close()`, which the `Processor` calls                                              |
| 2. The connector            | `McpConnector` over Streamable HTTP, for `ConnectorStep`s and as a tool provider                                |
| 3. Remote tools for agents  | `Connector(@id)` in an agent's `Tools`                                                                          |
| 4. Distribution and example | The Standard Distribution includes the connector; `examples/hello-mcp-client`; the Reference and the User Guide |
| Later                       | Section 9                                                                                                       |

## 9. Open questions

- **The stdio transport.** Many MCP servers are local programs, started as a child process. Running them means starting programs a script names, with what that means for the image and for security, and keeping the service's logs off the channel. Left for when there is a need.
- **Binding parameters of remote tools** (AGT-011). A workflow's tool binds values the model neither chooses nor sees, such as a customer's id, checked against the workflow's `Params`. A remote tool's schema is only known at run time, so its bound keys can't be checked when the script is validated. Should `Connector(@id)` take bound parameters per tool, checked when the tools are listed?
- **Checking the connector when the script is validated.** `tessere validate` doesn't know that an `HttpConnector` provides no tools; the service refuses it when it starts. A manifest could say that a type provides tools, for the DSL to check.
- **Authorization with OAuth 2.1.** A token in a header covers servers that take an API key. Servers that need an OAuth flow need the SDK's auth providers, and somewhere to keep tokens.
- **Resources and prompts**, the other things MCP servers offer. Only tools are used here.
- **Trusting a server.** A server's tool descriptions and results reach the model, which may follow what they say: a way to inject prompts. And its tools may change things, with no approval yet (OQ-28). `include` limits what the model gets; the documentation warns about servers one doesn't control. Should the connector be able to pin the descriptions it accepts?
- **Re-exposing remote tools.** Should an `McpListener` offer a connector's tools, as a gateway?

## 10. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `CMCP-`, is added to the [connector-mcp SPEC](../../packages/components/connector-mcp/SPEC.md): the transport, the request and response of a `ConnectorStep`, `isError` as an answer, the tool provider, the cache, retries and their limits, sessions, closing and the events. They get their ids then, since ids are never reused.
- AGT-010 says that an agent's tools are also the tools of a connector that provides them, as `Connector(@id)`, with `include` and `prefix`. New requirements say how they are listed for each run, that a run without them ends with `AGENT_TOOLS_UNAVAILABLE` or `AGENT_TOOL_CONFLICT`, that remote calls stop with the run, and what the model is given of a remote failure. AGT-006 and AGT-013 follow, and the agent SPEC lists the new codes.
- CONN-005 says that the framework closes the connectors when the service stops, and Core's SPEC describes `IConnector.close()` and the tool-provider contract.
- CONN-007 or AGT-043 says that the Standard Distribution includes the MCP connector.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the MCP connector's.
- The open questions of section 9 become open questions of the specification.
