---
description: >-
  Read it before you write a step that calls a tool of an MCP server: finding its tools and their arguments, a failure
  that comes back as a result, text or structured content, the token, time limits, why a call isn't tried again, what
  isn't supported, and what a mock doesn't show.
---

# Calling the tools of an MCP server

`tessere export components --type McpConnector` lists its settings, what a step's `options` take, and what the step stores. Here, a sailing club asks a harbour's server for the tides:

```tess
McpConnector(harbour)
  Config
    url = {{ config.harbour_url }}
    // For each call, the first one's connection included.
    timeout = 10_000
    // Sent with each request, so every call is the club's.
    headers
      authorization = "Bearer {{ config.harbour_token }}"
```

```tess
ConnectorStep(tides)
  connector = @harbour
  options
    tool = "get-tides"
    arguments
      day = {{ params.day }}

// The tool said that it failed, and the step didn't.
HaltStep(no_tides)
  condition = {{ state.tides.isError }}
  resolver
    outcome = "no-tides"
    reason = {{ state.tides.text }}

DataStep(high)
  resolver = {{
    const { tides } = state.tides.structuredContent
    return tides.find((tide) => tide.depth >= params.draught + config.margin) ?? null
  }}
```

## Find the tools first

**Nothing here knows the server's tools:** `validate` and the tests pass with a tool that isn't there, and the server may ignore an argument that it doesn't know without a word. So list them, with their input schemas, before you write the step:

```bash
npx @modelcontextprotocol/inspector --cli https://harbour.example.com/mcp \
  --transport http --method tools/list --header "authorization: Bearer $HARBOUR_TOKEN"
```

If you can't, say that the names are a guess. A tool with an `outputSchema` gives `structuredContent` of that shape, and one without it usually only text.

## What the step stores

- **Check `isError` first.** It is `true` for whatever the tool calls a failure: nothing found, arguments that it refuses, or a server that broke. Only `text` tells them apart, and `structuredContent` is mostly missing then. The log has it at the level `debug` alone, so add a `LogStep` if somebody must know.
- **Read `structuredContent` if the tool has it.** It is the value itself.
- `text` is all that the tool gave as text, with a newline between the items. It may be words for people, or JSON: `JSON.parse(state.tides.text)` fails the step when it is something else.
- `content` has the items as they came, for what isn't text, such as `{ type, data, mimeType }` for an image, with `data` in base64.
- An argument that is `undefined` is left out. `null` is sent, and the tool refuses it unless its schema allows it.

## What fails the step

The step fails, and the workflow with it, when the server can't be reached, doesn't answer in time, answers with an error status, such as a 401 for the token, or answers that it has no such tool, which many servers say in a result with `isError` instead. The error only says `Failed to call the MCP tool 'get-tides'`. What went wrong is in the log, in `call.failed`: its `status` is the HTTP status, if the server answered with one, and its `error` starts with it, such as `HTTP 401 Unauthorized`, followed by what the server said.

- **Don't count on `retryCount` for a step.** The connector tries only those tools again that the server marks as read-only or idempotent, and knows the marks only once an agent of this service has listed the tools through it. In a service without such an agent, no call is tried again.
- **A call that ran out of time may have done its work all the same.** Before a tool that changes something is called again, look whether it did.
- **All calls share one connection, but each fails alone.** A call that runs out of time, or gets an error status, doesn't fail those that run at the same time, also in other workflows. When the connection itself breaks, the calls after it open another, and those already running finish on the old one.

## The server

- The connection is made by the first call, so the service starts also when the server is down, and a wrong address or token only shows then. A session that the server has forgotten is opened again, and the call that it refused for it made once more.
- **`headers` are fixed when the service starts,** and a step can't add one. So a token of the user's own can't be passed on, and there is no OAuth: the server must take a token that lasts.
- Only Streamable HTTP is supported: not a server that runs as a local command, over stdio, nor one with the older SSE transport. Only tools are, without resources and prompts, and a tool that asks its user something back gets a refusal.
- For an agent of this service that uses the server's tools, the connector keeps their list for `toolsTtl`, 5 minutes unless you set it. An agent sees a changed tool only after that.

## In tests

```tess
Connector(@harbour)
  Call(tides)
    request
      tool = "get-tides"
      arguments
        day = "2027-06-12"
    // As the server gave it to a real call.
    response
      structuredContent
        tides
          - time = "04:10"
            depth = 1.9
          - time = "16:35"
            depth = 2.4
```

- What the `response` leaves out is `""` for `text`, `false` for `isError` and `[]` for `content`, and `text` isn't made from `content`.
- Mock the tool's own failure too, with `isError = true` and its `text`, and no answer as an `error`:

```tess
Call
  error
    message = "Failed to call the MCP tool 'get-tides'"
```
