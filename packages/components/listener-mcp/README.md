# @tessere/listener-mcp

Lets agents elsewhere, such as Claude, ChatGPT or an organization's own, use a project's workflows and agents as tools, over the [Model Context Protocol](https://modelcontextprotocol.io).

```text
McpListener(shipping-tools)
  Config
    port = 8090

  Session
    clientId = {{ request.headers['x-client-id'] }}

  Tools
    Workflow(@shipping-cost)
    Agent(@packaging-advisor)
      description = "Advises how to pack an item so that it arrives undamaged."
```

A tool's name, description and input are those of the workflow or agent it calls: its id, its description and its `Params` schema. A tool's `description` replaces the one clients see, and its `params` fix values clients neither choose nor see, from `request` and `session`. A value that is undefined for a request, such as one read from a header the request doesn't have, stays fixed: the client doesn't see the parameter, and a call of the tool is rejected.

| Setting        | Default   | Meaning                                                              |
| -------------- | --------- | -------------------------------------------------------------------- |
| `port`         |           | The port to listen on                                                |
| `host`         | `0.0.0.0` | The address to listen on                                             |
| `path`         | `/mcp`    | The path MCP requests are sent to                                    |
| `drainTimeout` | `10_000`  | Milliseconds to let requests in flight finish when the service stops |

Each MCP request is handled in an execution of its own, with `request` holding its `method`, `path` and `headers`. Arguments a workflow rejects are given back to the client with what is wrong with them; a workflow that fails is given back without details.

| Event                   | Level | When                                                                       |
| ----------------------- | ----- | -------------------------------------------------------------------------- |
| `session.unmapped`      | warn  | The session mapping failed                                                 |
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

The listener does not authorize clients yet: put it behind a gateway that does, or bind it to a private address.
