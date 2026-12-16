# @tessere/connector-mcp specification

This document specifies the MCP connector, which calls the tools of a remote server over the [Model Context Protocol](https://modelcontextprotocol.io), for workflows and agents. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the proposal](../../../docs/proposals/mcp-connector.md), a draft. Its requirements get ids, under the prefix `CMCP-`, when it is accepted; until then, this document describes what is implemented.

## 1. Manifest

| Script type    | Export         | Kind        | Constructed as                       |
| -------------- | -------------- | ----------- | ------------------------------------ |
| `McpConnector` | `McpConnector` | `connector` | `(id, description, Config, $events)` |

Its `Config` holds `url`, which is required, `headers`, `timeout` (30000 milliseconds), `retryCount` (0), `retryDelay` (0 milliseconds) and `toolsTtl` (300000 milliseconds), each an expression evaluated at instantiation. Agents use its tools with `Connector(@id)`, a type of [`@tessere/agent`](../agent/manifest.yaml).

## 2. Behavior

- **Transport.** The connector speaks MCP's Streamable HTTP transport, through `@modelcontextprotocol/client`, which negotiates the protocol revision. It connects on first use and keeps the connection, which all calls share. A call that fails ends only itself: its timeout, its caller's signal, an HTTP error status, an error the server answers with, or an answer that isn't valid, whether its body isn't JSON-RPC or its result isn't what MCP says, leave the connection to the others. Only a broken connection is dropped: one that failed to open, that the SDK finds closed, whose request failed on the network, or whose session the server answers 404 for. The calls after it open another, and those still running on the dropped one finish on it, which closes after the last. The connection opens within `timeout`, whatever the signal of the call that opened it, and a call that gives up while it opens leaves it to open for the others. A server that keeps sessions and answers 404 for the connector's session is connected to again, once, without it counting as a retry.
- **`do(request)`**, for a `ConnectorStep`, takes `{ tool, arguments }` and calls the tool. It gives `{ content, structuredContent, isError, text }`, `text` being the text items of `content` joined by newlines. A result with `isError` is given, not thrown. A request without a tool, or whose arguments are not an object, fails without calling the server.
- **The tool provider** (Core's `IToolProvider`): `listTools(signal)` gives the server's tools, with their schemas and what the server says of them (`readOnlyHint` and `idempotentHint`), and keeps the listing for `toolsTtl` milliseconds; `callTool(name, args, signal)` gives the result as text for a model, its structured content as JSON if it has any, and `isError`.
- **Failures.** A call that fails for good throws `McpConnectorRequestError`, with the operation, the tool, the reason and the number of attempts: an error the server answers with, such as an unknown tool, an HTTP error status, or no answer within `timeout` milliseconds per attempt. A caller's signal stops a call, without retries.
- **Retries** (CONN-003), off by default: a call that gets no answer, or an HTTP error status, is tried again up to `retryCount` times, after `retryDelay` milliseconds, if it is a listing, or the call of a tool that the last listing says is read-only or idempotent.
- **Closing** (CONN-005): `close()` ends a session the server keeps, with a `DELETE`, and closes the connection, and the dropped connections that calls still use, without waiting for those calls. A connection still opening is given up rather than waited for. A call that was running when the connector was closed isn't tried again, so that it opens no connection that nothing closes. A connector that is used again connects again.
- **Events**: `tools.listed` (debug), `call.completed` (debug), `call.retried` (info) and `call.failed` (warn), as the manifest declares them. When the server answers with an HTTP error status, `call.retried` and `call.failed` give it as `status`, and their `error` starts with it, such as `HTTP 401 Unauthorized`, followed by the SDK's message, with the body, if the server sent one. None holds a call's arguments or result, and the url is without its query string.

## 3. Debugging

The connector reports no debug points of its own (DBG-011): its calls are reported by the code that makes them, a workflow's `ConnectorStep` (WF-040) and an agent's tools, as [section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging) gives connectors, so that it has them without code of its own. Each call runs in a frame named after the connector as scripts write it, such as `McpConnector(orders)`, which its `getType()` gives, with a point before the operation, `call`, exposing the `request`, and one after it, `response`, exposing the `response`, or the `error` of a call that failed. A script's `McpConnector`, of kind `connector`, takes no breakpoint: one on the step that calls it pauses before the step, and step into goes to the call. The connector masks nothing in what the points expose, since its manifest marks nothing `sensitive` (WF-024); the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002).

While an execution is paused at one of these points, the connector is not in the middle of an operation for it, since the points come before and after one: its session with the server stays open, and the other executions call through it as usual.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

- **Each attempt** of a listing or a call is in a client span of its own, named as MCP's conventions name it, `tools/call lookup` or `tools/list`, with `mcp.method.name`, `gen_ai.tool.name`, `server.address` and `server.port`. The connector keeps one transport, whose headers are fixed, so the span's trace context goes in the `_meta` of each request instead (SEP-414), and only when there is one. A tool that reports a failure fails the span, as `tool_error`, and so does an attempt that fails. Neither the arguments nor the result are on it.
- **`mcp.client.operation.duration`**, a histogram of the duration of each attempt, with `mcp.method.name`, `gen_ai.tool.name`, `server.address`, `server.port`, `error.type` and `tessere.component.id`.

MCP's conventions are still in development, so these names may change (OBS-008).

## Status

Implemented as above, and tested against an MCP server over real HTTP, statelessly and with sessions, and end to end in the runtime with [examples/hello-mcp-client](../../../examples/hello-mcp-client/index.tess), which calls the tools of [examples/hello-mcp](../../../examples/hello-mcp/index.tess) from a workflow and from an agent. Not yet done: the stdio transport, authorization with OAuth 2.1, and resources and prompts; see the [proposal's open questions](../../../docs/proposals/mcp-connector.md#9-open-questions). Its manifest declares the request a `ConnectorStep` gives it in `options`: `tool`, which is required, and `arguments`, each value an expression or a literal, which `tessere validate` checks (CONN-008).

Its manifest declares its `response`, which a test's mock of it is checked against (TEST-009).
