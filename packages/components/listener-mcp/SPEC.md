# @tessere/listener-mcp specification

This document specifies the MCP listener, which lets agents elsewhere use a project's workflows and agents as tools, over the [Model Context Protocol](https://modelcontextprotocol.io). It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener meets.

## 1. Manifest

| Script type            | Export              | Kind           | Constructed as                                                                           |
| ---------------------- | ------------------- | -------------- | ---------------------------------------------------------------------------------------- |
| `McpListener`          | `McpListener`       | `listener`     | `(id, description, Config, Session, @Logger, $events, $context)`, then `setTools(Tools)` |
| `McpListener/Workflow` | `McpTool`           | `call`         | `(id, $target, description, params, Progress)`, with the id of the workflow it calls     |
| `McpListener/Agent`    | `McpTool`           | `call`         | `(id, $target, description, params, Progress)`, with the id of the agent it calls        |
| `McpListener/Progress` | `ProgressOptions`   | `stream`       | `(events, nested, Events)`; it has no `nestedText`                                       |
| `McpListener/Event`    | `ProgressEventForm` | `stream-event` | `(id, on, condition, data)`                                                              |

Its `Config` holds `port`, `host` (`0.0.0.0`), `path` (`/mcp`), `drainTimeout` (10000 milliseconds), and `allowedHosts` and `allowedOrigins` (LMCP-010), each a list, or one text with commas between them, as an environment variable holds it. Its `Session` reads `request`; its tools' `params` read `request` and `session`. A `Progress` block's `Events` declare `x-tessere.firstMatch` with `per: on` (CORE-018), so that `tessere validate` warns about an `Event` block whose events the blocks above it, without a condition, always take first (DSL-127).

Its type declares `workers: all` ([the draft proposal for workers](../../../docs/proposals/workers.md)): in a service that runs on several workers, it runs in each, since it serves MCP statelessly (LMCP-001), so that any worker can answer any request.

## 2. Behavior

- **LMCP-001** (MUST) The listener MUST serve MCP's Streamable HTTP transport at its `path`, through `@modelcontextprotocol/server`, statelessly, and MUST handle each HTTP request in an execution of its own (LSN-007), with the request's `method`, `path` and `headers` as `request`. A request to another path MUST be answered with 404.
- **LMCP-002** (MUST) `tools/list` MUST list each tool with its name, the id of its workflow or agent; its description, the call's or else the target's; its input schema, the target's `Params` schema without the parameters the script binds; and its output schema, the target's `Result` schema when it describes an object; each exported as JSON Schema (SCH-040). A call whose arguments the target rejects MUST give the client the problems, or the errors of the rules that don't hold (WF-045).
- **LMCP-003** (MUST) The tools MUST be the calls in `Tools`, `Workflow(@id)` and `Agent(@id)`, whose `params` the script binds as an agent's tools do (AGT-011). Every key the script writes MUST be bound for every request, also when its value is undefined for that request, such as one read from a header the request does not have: `tools/list` MUST leave it out of the input schema, and `tools/call` MUST reject the call then, without running its target, as `tool.rejected` with the reason `mapping`.
- **LMCP-004** (MUST) `tools/call` MUST run the tool's workflow or agent through the `workflowResolver`, with the client's arguments and the bound parameters over them, and MUST give its result as JSON text, and as structured content when it is an object. Arguments the target rejects MUST give a result marked `isError` with the problems; a target that fails otherwise MUST give one without internal details (RSP-002). A tool the listener does not have MUST be a protocol error.
- **LMCP-005** (MUST) `stop()` MUST stop accepting requests and let those in flight finish, for at most `drainTimeout` milliseconds, then close the connections still open and log a warning (LSN-002).
- **LMCP-006** (MUST) The listener MUST emit `session.unmapped` (warn), `request.rejected` (warn, with `reason`: `host` or `origin`, LMCP-009), `tool.completed` (info), `tool.rejected` (info, with `reason`: `unknown`, `mapping` or `parameters`), `tool.failed` (error) and `progress.event.failed` (warn, LMCP-007).
- **LMCP-007** (MUST) A tool with a `Progress` block MUST tell a client that gives a progress token in a call's `_meta` of the run's events, as `notifications/progress` related to the call, before the result (RSP-004): the events the block names in `events`, and those its `Event` blocks take, chosen as for HTTP (LHTTP-018), through a progress channel (CORE-043). Each notification's `progress` MUST count the events sent, and its `message` MUST be the event's message, its name and its public data as JSON, or what an `Event` block's `data` gives: a string as it is, anything else as JSON. An agent's text MUST NOT be sent, nor a nested agent's, since MCP has no way to stream a tool's result. A call without a progress token, or a tool without the block, MUST send no notification. A block's expression that fails MUST send nothing for that event, and MUST be reported as `progress.event.failed`.
- **LMCP-008** (MUST) The listener MUST implement `IInjectable` (CORE-048): `inject` MUST run one tool's call in an execution of its own, as a `tools/call` request does, with the request's headers for the session mapping, and MUST give the result as the calling agent would get it, `McpReply`, a type of the listener's own, so that its declarations don't need the SDK's. Its manifest MUST declare the call and the reply as `inject` (CORE-016).
- **LMCP-009** (MUST) The listener MUST refuse a request that a web page could send it through DNS rebinding, as MCP's Streamable HTTP transport asks: one whose `Origin` header names an origin that it doesn't allow, or isn't an origin, such as `null`, and one whose `Host` header names a host that it doesn't allow, or that has none (LMCP-010). A request without an `Origin` header, which only browsers send, MUST pass that check. It MUST answer a request it refuses with 403 and a JSON-RPC error without an `id`, without handling it as an MCP request, in an execution of its own (LSN-007), and MUST report it as `request.rejected`, with the `reason`, `host` or `origin`, and the request's `host` and `origin`. A request to another path MUST still be answered with 404 (LMCP-001). `inject` MUST check neither, since it has no HTTP request.
- **LMCP-010** (MUST) Each entry of `allowedHosts` and `allowedOrigins` MUST be a host name or an IP address, and MUST be compared with the header's host without its port, and for an origin without its scheme, as a URL gives them: in lower case, an internationalized name in punycode, and an IPv6 address in brackets, which an entry MAY leave out. An entry of `allowedOrigins` of the form `<scheme>://*`, such as `moz-extension://*`, MUST allow every origin of that scheme, for a browser that gives each extension an id of its own, and MUST NOT be `http://*` or `https://*`. Any other entry, such as one with a scheme or a port, and a setting without entries, MUST fail the build, naming it. Without `allowedOrigins`, the listener MUST allow `localhost`, `127.0.0.1` and `[::1]`. Without `allowedHosts`, a listener that listens on a loopback address, in `127.0.0.0/8` or `::1`, such as with the `host` `127.0.0.1` or `localhost`, MUST allow those three, and one that listens on another address, such as `0.0.0.0`, MUST allow every host: it can't know the names that DNS or a gateway gives it, and a web page's request still carries an `Origin` header, which browsers send with every `POST`, the only method the listener serves.

## 3. Debugging

To be specified (CORE-011, DBG-011).

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

- **An MCP request**, `tools/call` or `tools/list`, is handled in a server span, named as MCP's conventions name it, `tools/call find-orders` or `tools/list`, with `mcp.method.name`, `gen_ai.tool.name` and `tessere.session.id`. It continues the trace its client sent in the request's `_meta`, as `traceparent` and `tracestate` (SEP-414), or else in the headers of the HTTP request. A tool whose workflow or agent fails fails the span, with `tessere.outcome`, `failed`; arguments the listener or the workflow refuses don't, with `tessere.outcome`, `rejected`, since the fault is the client's. A tool it is given to handle (`inject`) is called in such a span too. Neither the arguments nor the result are on it.
- **`mcp.server.operation.duration`**, a histogram of the duration of each request, with `mcp.method.name`, `gen_ai.tool.name`, and `error.type` for one that failed.

A request that the listener refuses (LMCP-009), or one to another path, is not handled as an MCP request, and has neither.

MCP's conventions are still in development, so these names may change (OBS-008).

## Status

Implemented and tested over real HTTP, and end to end in the runtime, with a script of the runtime's tests like [examples/hello-mcp](../../../examples/hello-mcp/index.tess), with JSON-RPC requests of the 2025-06-18 revision, which the SDK's stateless fallback serves; the 2026-07-28 revision is served by the same handlers. Not yet done: authorization with OAuth 2.1, and the stdio transport, which needs the logs kept off standard output (CLI-008).

The checks of the `Host` and `Origin` headers are implemented (LMCP-009, LMCP-010), and tested over real HTTP on a loopback address, and the hosts allowed on other addresses with a table of them, since the tests listen on no other.

`McpListener.inject` is implemented (LMCP-008).
