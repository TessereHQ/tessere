# @tessere/connector-mcp

Calls the tools of a remote MCP server, over the [Model Context Protocol](https://modelcontextprotocol.io), for workflows and for agents.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/runtime` or a distribution that includes it, by writing its types in a Tessere script.

## Installation

```bash
npm install @tessere/connector-mcp
```

Requires Node.js 24 or later.

## Usage

Declare an `McpConnector` once, in the project's `Connectors`, with the server's Streamable HTTP endpoint:

```hcl
Config {
  github_token = %env(GITHUB_TOKEN)%
}

Connectors [
  McpConnector(github) {
    description = "GitHub's MCP server"

    Config {
      url = "https://api.githubcopilot.com/mcp/"
      headers = {
        Authorization = "Bearer {{ config.github_token }}"
      }
    }
  }
]
```

### From a workflow

A `ConnectorStep` calls one tool. Its `options` name the tool and give its arguments:

```hcl
ConnectorStep(issue) {
  connector = @github
  options = {
    tool = "get_issue"
    arguments = {
      owner = "TessereHQ"
      repo = "tessere"
      issue_number = {{ params.number }}
    }
  }
}
```

The step stores what the tool gave, so the steps after it read it as `state.issue`:

| Field               | What it holds                                                        |
| ------------------- | -------------------------------------------------------------------- |
| `content`           | The tool's content, as MCP gives it: a list of text, images and more |
| `structuredContent` | Its structured content, if it has any                                |
| `text`              | The text items of `content`, joined by newlines                      |
| `isError`           | Whether the tool reports that it failed                              |

A tool that reports a failure is an answer, like an HTTP response with status 500: the step doesn't fail, and the workflow decides what it means, for example with a `condition`. A call that gets no answer, or that the server rejects, such as a call of a tool it doesn't have, fails the step.

### From an agent

`Connector(@id)` in an agent's `Tools` offers the model the server's tools, beside its workflows and agents:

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

The agent lists the server's tools when a run starts, and the model sees each one with its own description and input schema. `include` names the tools to offer; without it, the model gets all of them, which change when the server changes. `prefix` is put before each name the model sees, so that tools of different servers keep apart.

A server's tool descriptions and results reach the model, which may follow what they say. Use servers you trust, and name the tools the model may use with `include`.

### Config

| Attribute    | Default  | Meaning                                                                   |
| ------------ | -------- | ------------------------------------------------------------------------- |
| `url`        | required | The server's Streamable HTTP endpoint, http or https                      |
| `headers`    | none     | Headers sent with every request, such as `Authorization`                  |
| `timeout`    | `30000`  | How many milliseconds one attempt may take before it fails                |
| `retryCount` | `0`      | How many times a call that gets no answer is tried again                  |
| `retryDelay` | `0`      | How many milliseconds to wait before each retry, such as `500`            |
| `toolsTtl`   | `300000` | How many milliseconds a listing of the server's tools is kept, for agents |

Each value can be an expression evaluated when the service starts.

The connector connects when it is first used, so a server that is down doesn't stop the service from starting, and keeps the connection while the service runs. A call that gets no answer, such as one that times out, is tried again up to `retryCount` times only if it is safe to repeat: a listing of the tools, or a tool the server says is read-only or idempotent. When the service stops, the connector ends its session with the server.

### Events

None holds a call's arguments or result, and the `url` is without its query string, which can hold secrets.

| Event            | Level | When                                    | Data                                     |
| ---------------- | ----- | --------------------------------------- | ---------------------------------------- |
| `tools.listed`   | debug | The server's tools were listed          | `url`, `count`, `duration`               |
| `call.completed` | debug | A tool was called                       | `tool`, `isError`, `duration`            |
| `call.retried`   | info  | A call got no answer and is tried again | `operation`, `tool`, `attempt`, `error`  |
| `call.failed`    | warn  | A call failed for good, or timed out    | `operation`, `tool`, `error`, `duration` |

Only the Streamable HTTP transport is supported, and authorization only with headers, such as a bearer token: not yet with OAuth.

The [Reference](../../../docs/reference.md#mcpconnector) has every detail.

## License

[GPL-3.0-only](LICENSE)
