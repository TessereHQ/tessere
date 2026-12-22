---
description: >-
  Read it before you offer workflows as tools to agents elsewhere, over MCP: what a client sees of a tool, who is
  calling, what the agent gets for a result, a refusal and a failure, which hosts and web pages are let in, how to add
  the server to a client, and how to test a tool.
---

# Tools for agents, over MCP

`tessere export components --type McpListener` lists what the listener takes, and `--type McpListener.Workflow` what a tool does. This one is an observatory's, which lends nights at its telescope:

```tess
McpListener(telescope)
  Config
    port = {{ config.port }}
    host = {{ config.host }}
  Tools
    Workflow(@find-free-nights)
    Workflow(@book-night)
      // Clients neither see nor choose what is set here.
      params
        key = {{ request.headers["x-member-key"] ?? "" }}
// ...
Workflow(find-free-nights)
  // What the agent reads of the tool.
  description = "Lists the nights that the telescope is free, 31 at most. Only reads, and needs no member key."
  Params
    from: date
      description = "The evening of the first night, such as 2027-03-14"
    to: date
      description = "The evening of the last night, on or after from"
    Rules
      // The agent gets this message.
      Rule(order)
        condition = {{ params.from <= params.to }}
        error
          message = "from must not be after to"
  Result
    nights:
      - date: date
        moon: integer
          description = "How much of the moon is lit, in percent"
// ...
Workflow(book-night)
  description = "Books a night at the telescope for the member whose key the client sends, who has to pay for it. Let them confirm the date first. Booking the same night again changes nothing."
```

It is served at `/mcp`, over Streamable HTTP. This adds it to Claude Code:

```bash
claude mcp add --transport http telescope http://localhost:8080/mcp --header "x-member-key: $MEMBER_KEY"
```

## What a client sees

- **The name is the id of the workflow,** so choose it for the agent. A listener offers each workflow once.
- **The description is the tool's own, or else the workflow's.** Without either it is empty, and nothing warns of it. Say when to use the tool, and what it needs.
- **The input is the `Params`,** with the `description` of each property. `Rules` aren't in it, so say there what they ask, as `to` does.
- **The output has a schema only if the `Result` is an object.** Give a list as a property of one, as `nights`. An object with `nullable = true` has none: the client gets the object or `null`, unchecked.
- **Nothing marks a tool as one that only reads, or that changes something.** Only the description can say it, and it binds nobody: a client may call `book-night` without asking its user. So what must hold, such as how many nights a member may have, is for the workflow to check.
- Every client sees all the tools. Those for a few need a listener of their own, on another port.

## Who is calling

**The listener lets in everybody who reaches it.** It has no OAuth, and never answers 401. Put a gateway before it that checks who calls, and sets a header that clients can't set themselves, or let the workflow check a key that the client sends:

```tess
Params
  key: string
    // Left out of the log.
    sensitive = true
  date: date
    description = "One of the nights that find-free-nights gave"
// ...
Steps
  WorkflowStep(member)
    workflow = @find-member
    params
      key = {{ params.key }}
  HaltStep(unknown)
    condition = {{ state.member === null }}
    resolver
      outcome = "no-such-member"
      message = "Nothing is booked. The client must send the member's key in the header x-member-key."
  HaltStep(too_many)
    condition = {{ state.member.nights.length >= config.most_nights && !state.member.nights.includes(params.date) }}
    resolver
      outcome = "too-many"
      message = "Nothing is booked. The member has {{ state.member.nights.join(' and ') }} already."
```

- **Set who it is in the `params` of the tool.** Then the parameter isn't in the input that the agent sees, and a value that it sends all the same is replaced. As an argument, it would be the model's to choose.
- Names of headers are in lower case. `request` has only `headers`, `method` and `path`, not the arguments.
- Without the `?? ""`, a call without the header is refused before the workflow runs. That is safe too, but the agent only reads `The arguments could not be mapped`.
- **An expression in `params` that fails hides every tool,** since it runs for the list of tools too: write `request.headers.authorization?.replace("Bearer ", "")`, with the `?.`.
- Never put a key in `Session`: each log record has what is there. While telemetry is on, every span of the request's run holds the session's values, each as `tessere.session.<name>`: keep credentials, and personal data you don't want in traces, out of it. Written as a map, `traced` puts values of your own on the span, as `tessere.traced.<name>`, such as `client = {{ request.headers["x-client"] }}`, and a tool takes one for the span of its calls. Neither reads `authorization`, `cookie` or a header like them, which `validate` refuses.

## What the agent gets

| The workflow                        | The agent gets                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| Gives an object                     | `structuredContent`, and the same as JSON in a text                                             |
| Gives anything else                 | Only the JSON: a text in quotes, or `null`                                                      |
| Refuses the arguments               | `isError`, with what is wrong with each, or the `message` of the rule, so that it can try again |
| Fails, in a step or in its `Result` | `isError`, and only `The tool failed`. The reason is in the log, in `tool.failed`               |

- **So `Params` and `Rules` are the place to check arguments,** unlike behind an HTTP API, where what they refuse is an internal error.
- **Let the workflow give an `outcome` for what the agent or its user can act on,** with a `message` that says what to do. The message of an `AssertStep` never reaches them.
- An optional argument that comes as `null` is refused, unless it has `nullable = true`.
- **A call goes on after its client has given up,** which many do after 60 seconds, and the agent may then call again. So let a tool that changes something do it once, however often it is called: here, the request to the booking system is a `PUT`. The listener itself has no time limit.
- A `Progress` block in a tool sends a client that asks for it the events of the run that you name, such as `step.completed`. The result comes in one piece.

## Reaching it

- **`host` is `0.0.0.0` by default: every machine on the network may call the tools.** This script takes `127.0.0.1` from its root `Config` instead. In a container it must be `0.0.0.0`.
- **On `127.0.0.1`, a request for another host than `localhost` or `127.0.0.1` gets a 403,** `Invalid Host`, also one that a proxy on the same machine passes on with the name that it was called by. The log has the name, in `request.rejected`. Give it without a port: `allowedHosts = "localhost,mcp.example.com"`. The list replaces the default. On `0.0.0.0`, every host is let in unless you give one.
- **A web page gets a 403 too, unless it is from `localhost`,** or from a host that `allowedOrigins` names, which replaces that default as well. Even then a browser needs CORS headers, which the listener doesn't send: a gateway must add them.
- The listener speaks no TLS, and `/mcp/` is a 404. It keeps no sessions, so any instance can answer any request.
- It offers tools, and no resources or prompts.

## In tests

```tess
Listener(@telescope)
  event
    tool = "book-night"
    arguments
      date = "2027-03-14"
    // Read as x-member-key: names are in lower case, as over HTTP.
    headers
      X-Member-Key = "key-of-ada"
Expect
  reply
    structuredContent
      outcome = "booked"
      number = "T-81"
```

- A refusal and a failure are replies too, with `isError = true` and the reason as JSON in `reply.content[0].text`. A reply that went well has no `isError`, so don't expect `false`.
- Test that a key among the `arguments` counts for nothing, and the call without a key.
- **No test shows what a client sees,** or which hosts are let in. Start the service, and read its list of tools as an agent would:

```bash
curl -s http://localhost:8080/mcp -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc": "2.0", "id": 1, "method": "tools/list"}'
```
