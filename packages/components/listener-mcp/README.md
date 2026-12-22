# @tessere/listener-mcp

Lets agents elsewhere, such as Claude, ChatGPT or an organization's own, use a service's workflows and agents as tools, over the [Model Context Protocol](https://modelcontextprotocol.io).

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```text
McpListener(shipping-tools)
  Config
    port = 8090

  Session
    clientId = {{ request.headers['x-client-id'] }}
  traced = ["clientId"]

  Tools
    Workflow(@shipping-cost)
    Agent(@packaging-advisor)
      description = "Advises how to pack an item so that it arrives undamaged."
```

A tool's name, description and input are those of the workflow or agent it calls: its id, its description and its `Params` schema. A tool's `description` replaces the one clients see, and its `params` fix values clients neither choose nor see, from `request` and `session`. A value that is undefined for a request, such as one read from a header the request doesn't have, stays fixed: the client doesn't see the parameter, and a call of the tool is rejected.

| Setting          | Default                           | Meaning                                                                                        |
| ---------------- | --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `port`           |                                   | The port to listen on                                                                          |
| `host`           | `0.0.0.0`                         | The address to listen on                                                                       |
| `path`           | `/mcp`                            | The path MCP requests are sent to                                                              |
| `drainTimeout`   | `10_000`                          | Milliseconds to let requests in flight finish when the service stops                           |
| `allowedHosts`   | See below                         | The host names clients reach the listener by: a list, or one text with commas between them     |
| `allowedOrigins` | `localhost`, `127.0.0.1`, `[::1]` | The host names of the web pages that may call it: a list, or one text with commas between them |

Each MCP request is handled in an execution of its own, with `request` holding its `method`, `path` and `headers`. Every record of the request holds the `Session` values; while telemetry is on, every span of its run holds the session's `id` and its values, as `tessere.session.<name>`. Keep credentials, and personal data you don't want in traces, out of the `Session`. Written as a map, as `traced` with `client = {{ request.headers["x-client"] }}` below it, it puts values of your own on the span instead, as `tessere.traced.<name>`, and a tool takes such a map for the spans of its calls. While the operator captures `requests`, a call that failed, or whose arguments were refused, also carries the query and the headers the operator names. While the operator captures `prompts`, which is experimental, it carries the tool's arguments, as `gen_ai.tool.call.arguments`, and the result of a call that completed, as `gen_ai.tool.call.result`, with what the workflow's `Params` and `Result` mark `sensitive` masked. Arguments a workflow rejects are given back to the client with what is wrong with them; a workflow that fails is given back without details.

| Event                   | Level | When                                                                       |
| ----------------------- | ----- | -------------------------------------------------------------------------- |
| `session.unmapped`      | warn  | The session mapping failed                                                 |
| `request.rejected`      | warn  | A request was refused for its `Host` or `Origin` header                    |
| `tool.completed`        | info  | A tool was called                                                          |
| `tool.rejected`         | info  | The tool is unknown, or its arguments could not be mapped or are not valid |
| `tool.failed`           | error | The workflow or agent failed                                               |
| `progress.event.failed` | warn  | An expression of a `Progress` `Event` block failed                         |

A tool's `Progress` block tells a client that asks for progress on a call, with a progress token, of the run's events, as progress notifications before the result. It names them as a listener-http `Stream` does, with `events`, `nested` and `Event` blocks; an agent's text is not sent.

```text
Agent(@packaging-advisor)
  Progress
    events = ["tool.started", "tool.completed"]
```

A web page in a browser on the listener's machine, or its network, could reach it under a name of its own, through DNS rebinding, and call its tools. So the listener refuses, with a 403, a request from a web page whose host `allowedOrigins` doesn't name, and one for a host that `allowedHosts` doesn't name. Without `allowedHosts`, a listener on a loopback address, such as `host = "127.0.0.1"`, allows `localhost`, `127.0.0.1` and `[::1]`, and one on another address, such as `0.0.0.0`, every host, since DNS or a gateway gives it names it can't know. Name a host without its scheme or port, as `mcp.example.com`; `moz-extension://*` allows every extension of Firefox. A client that is not a web page, such as Claude Code, sends no `Origin` header, and isn't refused for it.

These checks keep web pages out, not other clients. The listener does not authorize clients yet: put it behind a gateway that does, or bind it to a private address.

## License

[Apache-2.0](LICENSE)
