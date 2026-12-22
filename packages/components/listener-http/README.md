# @tessere/listener-http

Receives HTTP requests and routes them to workflows.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-http
```

Requires Node.js 24 or later.

## Usage

An `HttpListener` listens on a port and holds a list of routes. Each route matches a method and a path, and runs its handlers in order: a handler starts a workflow, and the first of its responders whose condition holds turns the workflow's result into the response. A handler that starts no workflow, such as a check of a header, answers only the requests it refuses, and lets the next handler run for the others:

```text
HttpListener(customer-api)
  description = "The customer API"

  Config
    port = 8080

  // Reusable handlers, which run where a route refers to them.
  Handlers
    Handler(check-token)
      // Keep what later handlers need, in vars.
      store
        token = {{ request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}
      Responders
        Responder
          condition = {{ !vars.token }}
          statusCode = 401

  Routes
    Route(get-customer)
      method = "GET"
      path = "/customers/{customerId}"

      Handlers
        Handler(@check-token)
        Handler
          // get-customer checks the token, with a workflow it calls.
          Workflow(@get-customer)
            params
              customerId = {{ request.params.customerId }}
              token = {{ vars.token }}

          Responders
            Responder(unauthorized)
              condition = {{ !workflow.authorized }}
              statusCode = 401

            Responder(found)
              condition = {{ workflow.found }}
              body = {{ workflow.customer }}

            Responder(not-found)
              statusCode = 404
              body
                message = "No such customer"
```

### Config

| Attribute      | Default   | Meaning                                                                           |
| -------------- | --------- | --------------------------------------------------------------------------------- |
| `port`         | required  | The port to listen on.                                                            |
| `host`         | `0.0.0.0` | The address to listen on.                                                         |
| `drainTimeout` | `10000`   | When the service stops, how many milliseconds requests in progress get to finish. |
| `keepAlive`    | `15000`   | Milliseconds without an event after which a stream sends a comment.               |

### Routes

A route has a `method` (`GET`, `POST`, `PUT`, `PATCH` or `DELETE`) and a `path`. Put path parameters in braces, as in `/customers/{customerId}` or `/files/{name}.{ext}`; everything else in the path is matched as written.

A route's `Handlers` run in order. A handler calls at most one workflow, with `Workflow(@id)`, with its `params` below it, whose parameters are checked against the workflow's `Params` when the script is validated, and has at least one responder. Its expressions can read `config`, `request`, which describes the incoming request, `session`, `workflow`, the result of the workflow the handler called, and `vars`, what it and earlier handlers stored with `store`:

| `request.` | What it holds                                                                  |
| ---------- | ------------------------------------------------------------------------------ |
| `method`   | The method, such as `"POST"`.                                                  |
| `path`     | The path that was requested, such as `"/customers/42"`.                        |
| `params`   | The path parameters, such as `request.params.customerId`.                      |
| `query`    | The query string, such as `request.query.page` for `?page=2`.                  |
| `headers`  | The headers, with lower-case names, such as `request.headers["content-type"]`. |
| `body`     | The body: parsed JSON, plain text, or `null` when there is none.               |

A handler written in the listener's `Handlers`, with an id, runs only where a route refers to it, as `Handler(@check-token)`; written without the `@`, `Handler(check-token)` is a new handler, which `tessere validate` warns about. If a handler can't map its parameters, or its workflow rejects them, or fails, the request is answered with 500, without trying that handler's responders. Parameters that don't fit the workflow are a mistake in the script, not in the request: check the request with [validators](#validators), which answer the client with 400.

### Responders

After a handler's workflow finishes, its `Responders` are tried from top to bottom, and the first one whose `condition` holds sends the response. A responder without a `condition` always matches, so put it last as a fallback. If none matches, the next handler runs, so that a handler, with or without a workflow, can answer only the requests it refuses, and after the last one, the request is answered with 500. The workflow's result is only for the handler that called it: the next handler sees `workflow` as undefined, and reads what the handlers before it kept in `vars`, with their `store`.

| Attribute    | Default | Meaning                                                            |
| ------------ | ------- | ------------------------------------------------------------------ |
| `condition`  | none    | When this responder replies.                                       |
| `statusCode` | `200`   | The status code.                                                   |
| `headers`    | none    | Response headers, such as `x-request-source = "tessere"` below it. |
| `body`       | none    | The body. Objects and lists are sent as JSON, text as plain text.  |

The listener answers some requests itself: 404 when no route matches, 405 when a route matches the path with another method, 400 for a body it can't read, and 500 when something fails. Each response has only `{ "message": "Not Found" }` and the like as its body. To answer with your own, give the listener a responder with the response's id: `bad-request`, `not-found`, `method-not-allowed`, `payload-too-large`, `unsupported-media-type` or `internal-server-error`. Without a `statusCode` of its own, it keeps the status:

```text
HttpListener(customer-api)
  Responders
    Responder(not-found)
      body
        message = "No such page"
        path = {{ request.path }}
  // ...
```

The listener's other responders can be reused in a handler, as `Responder(@my-responder)`.

A responder can live in a file of its own and be imported into several routes, as in `import "./server-error.responder.tess"`.

### Validators

> A draft: validators work as described here, and their design may still change.

A validator checks a request before a handler calls its workflow. It says what your API accepts from a client, apart from what a workflow needs from any caller, which the workflow's `Params` say. A handler checks its `Validators` in order, before anything else, and the first one the request doesn't pass answers with its `Responder`:

```text
Handler
  Validators
    Validator
      Query
        page: integer = 1
      Body
        from: date
        until: date
      Responder
        statusCode = 422
        body
          message = "The booking is not valid"
          errors = {{ errors }}

    Validator
      condition = {{ request.body.until > request.body.from }}
      Responder
        statusCode = 422
        body
          message = "until must be after from"

  Workflow(@book)
    // ...
```

| Entry                              | Meaning                                                                                                     |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Body`, `Query`, `Headers`, `Path` | The shape of that part of the request, as a schema, written as a workflow's `Params` are.                   |
| `condition`                        | Holds for a request that passes. Checked only when the parts pass.                                          |
| `Responder`                        | Required. Answers a request that doesn't pass, with 400 unless it sets a `statusCode`. It has no condition. |

A validator gives at least one part or a `condition`.

- **Parts.** `Path` checks `request.params`, and `Headers` are declared by their lower-case names. A part refuses what its schema doesn't declare, unless the schema says `additionalProperties = true`; only `Headers` accepts the rest, since every client sends headers of its own. All of a validator's parts are checked, and every problem is reported.
- **Text is converted.** Query parameters, path parameters and headers arrive as text. A text written as JSON writes a number or a boolean, such as `"2"` or `"true"`, becomes one where the schema asks for it, and the rest of the route reads the converted values, with the schemas' defaults: `request.query.page` is the number 2 for `?page=2`, and 1 without it.
- **`errors`.** The validator's responder reads `errors`: one entry for each value that is wrong, with `in` (`body`, `query`, `header` or `path`), the `name` of a parameter or a header, the `path` and `pointer` inside the value, and its `problems`, each a `code` and a `message` that never shows the value. It is undefined when it is the `condition` that doesn't hold.
- **A condition that can't be evaluated,** such as one that reads a field of a body that isn't there, is a mistake in the script: the request is answered with 500.

Write a validator once in the listener's `Validators`, with an id, and refer to it in a handler as `Validator(@my-validator)`, so that several routes check requests the same way.

### Sessions

Each request is handled in an execution of its own, whose session ties its log records together by `session.id`. That includes a request that matches no route. Tessere gives a session nothing else. To add values of your own, such as the id the request came in with, give the listener a `Session` block. Its expressions can read `config` and `request`, and are evaluated once for each request, before anything else:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
  traced = ["requestId"]
  // ...
```

Every record of the request holds these values in its `session`, beside the `id`, as in `session.requestId`. A value that is undefined, such as a header the request doesn't have, is left out, and `id` can't be one of yours: `tessere validate` refuses it. If the block fails, the request is still handled, with only the session's `id`, and the listener reports `session.unmapped`. Workflows can't read the session: pass what a workflow needs through the handler's `params`.

While telemetry is on, each request's span has the session's `id`, as `tessere.session.id`. So does every other span of the request's run, with each value of the `Session`, as `tessere.session.<name>`, so that a trace can be found by it: `requestId` above is on them as `tessere.session.requestId`. Keep credentials, and personal data you don't want in traces, out of the `Session`. Written as a map, as `traced` with `client = {{ request.headers["x-client"] }}` below it, it puts values of your own on the span instead, as `tessere.traced.<name>`, and a `Route` takes such a map for its own span. While the operator captures `requests`, a request answered with a 4xx, or one that failed, also carries its query, the headers the operator names, and the bodies of the request and the response. While the operator captures `conditions`, the span of a responder or a validator with a `condition` carries what it read, as `tessere.condition.reads`, with `vars`, credentials and what a workflow's `Result` marks `sensitive` masked.

### When something goes wrong

The listener answers on its own in these cases, with a body such as `{ "message": "Not Found" }`, unless one of its responders replaces the response (see [Responders](#responders)). The details go to the log, never to the caller:

| Status | When                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 404    | No route matches the request.                                                                                                        |
| 405    | A route matches the path, with another method. The `Allow` header lists the methods it takes.                                        |
| 400    | The body isn't valid JSON.                                                                                                           |
| 500    | A handler can't build its workflow's parameters, or the workflow rejects them, for example a missing field: a mistake in the script. |
| 500    | A workflow or a `store` fails, a responder fails, a validator's condition can't be evaluated, or no handler answers.                 |

### Streaming

A handler's `Workflow(@id)` or `Agent(@id)` call with a `Stream` block answers a client that asks for server-sent events (`Accept: text/event-stream`) with a stream: `start`, an agent's answer as the model writes it (`text`, or `partial` for an agent with a `Result`), the events of the run the block names, and last the response the responders give, as `result`. Other clients get the response as usual.

```text
Agent(@shipping-assistant)
  params
    question = {{ request.body?.question }}

  Stream
    events = ["tool.started", "tool.completed"]
```

Nothing of the run is sent unless the block names it, and an event is sent only with the fields of its data that its component marks as safe to show. `nested = true` adds the events of the workflows and agents the call runs, `nestedText = true` their agents' text, and `Event` blocks send an event in the script's own form. A handler can also call nothing, and only respond, as for a page or a health check. See [examples/hello-agent](../../../examples/hello-agent/index.tess) for a chat page, and the [SPEC](SPEC.md#streaming).

## License

[Apache-2.0](LICENSE)
