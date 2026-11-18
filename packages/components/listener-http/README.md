# @tessere/listener-http

Receives HTTP requests and routes them to workflows.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/runtime` or a distribution that includes it, by writing its types in a Tessere script.

## Installation

```bash
npm install @tessere/listener-http
```

Requires Node.js 24 or later.

## Usage

An `HttpListener` listens on a port and holds a list of routes. Each route matches a method and a path, and runs its handlers in order: each handler starts a workflow, and the first of its responders whose condition holds turns the workflow's result into the response. When none of them does, the next handler runs:

```hcl
HttpListener(customer-api) {
  description = "The customer API"

  Config {
    port = 8080
  }

  // Reusable handlers, which run where a route refers to them.
  Handlers [
    Handler(check-token) {
      Workflow(@check-token) {
        params = {
          token = {{ request.headers.authorization }}
        }
      }
      // Keep what later handlers need, in vars.
      store = {
        customerId = {{ workflow.customerId }}
      }
      Responders [
        Responder {
          condition = {{ !workflow.valid }}
          statusCode = 401
        }
      ]
    }
  ]

  Routes [
    Route(get-customer) {
      method = "GET"
      path = "/customers/{customerId}"

      Handlers [
        Handler(@check-token)
        Handler {
          Workflow(@get-customer) {
            params = {
              customerId = {{ request.params.customerId }}
            }
          }

          Responders [
            Responder(found) {
              condition = {{ workflow.found }}
              body = {{ workflow.customer }}
            }

            Responder(not-found) {
              statusCode = 404
              body = {
                message = "No such customer"
              }
            }
          ]
        }
      ]
    }
  ]
}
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

A route's `Handlers` run in order. A handler calls one workflow with `Workflow(@id) { params = ... }`, whose parameters are checked against the workflow's `Params` when the script is validated. Its expressions can read `config`, `request`, which describes the incoming request, `session`, `workflow`, the result of the last workflow a handler ran, and `vars`, what earlier handlers stored with `store`:

| `request.` | What it holds                                                                  |
| ---------- | ------------------------------------------------------------------------------ |
| `method`   | The method, such as `"POST"`.                                                  |
| `path`     | The path that was requested, such as `"/customers/42"`.                        |
| `params`   | The path parameters, such as `request.params.customerId`.                      |
| `query`    | The query string, such as `request.query.page` for `?page=2`.                  |
| `headers`  | The headers, with lower-case names, such as `request.headers["content-type"]`. |
| `body`     | The body: parsed JSON, plain text, or `null` when there is none.               |

A handler written in the listener's `Handlers`, with an id, runs only where a route refers to it, as `Handler(@check-token)`. If a workflow rejects its parameters, the request is answered with 400, and if it fails, with 500, without trying that handler's responders.

### Responders

After a handler's workflow finishes, its `Responders` are tried from top to bottom, and the first one whose `condition` holds sends the response. A responder without a `condition` always matches, so put it last as a fallback. If none matches, the next handler runs, and after the last one, the request is answered with 500.

| Attribute    | Default | Meaning                                                           |
| ------------ | ------- | ----------------------------------------------------------------- |
| `condition`  | none    | When this responder replies.                                      |
| `statusCode` | `200`   | The status code.                                                  |
| `headers`    | none    | Response headers, such as `{ x-request-source = "tessere" }`.     |
| `body`       | none    | The body. Objects and lists are sent as JSON, text as plain text. |

The listener answers some requests itself: 404 when no route matches, 405 when a route matches the path with another method, 400 for a body it can't read or parameters a workflow rejects, and 500 when something fails. Each response has only `{ "message": "Not Found" }` and the like as its body. To answer with your own, give the listener a responder with the response's id: `bad-request`, `not-found`, `method-not-allowed`, `payload-too-large`, `unsupported-media-type` or `internal-server-error`. Without a `statusCode` of its own, it keeps the status:

```hcl
HttpListener(customer-api) {
  Responders [
    Responder(not-found) {
      body = {
        message = "No such page"
        path = {{ request.path }}
      }
    }
  ]
  // ...
}
```

The listener's other responders can be reused in a handler, as `Responder(@my-responder)`.

A responder can live in a file of its own and be imported into several routes, as in `import "./server-error.responder.tess"`.

### Sessions

Each request is handled in an execution of its own, whose session ties its log records together by `session.id`. That includes a request that matches no route. Tessere gives a session nothing else. To add values of your own, such as the id the request came in with, give the listener a `Session` block. Its expressions can read `config` and `request`, and are evaluated once for each request, before anything else:

```hcl
HttpListener(api) {
  Session {
    requestId = {{ request.headers["x-request-id"] }}
  }
  // ...
}
```

Every record of the request holds these values in its `session`, beside the `id`, as in `session.requestId`. A value that is undefined, such as a header the request doesn't have, is left out, and `id` can't be one of yours. If the block fails, the request is still handled, with only the session's `id`, and the listener reports `session.unmapped`. Workflows can't read the session: pass what a workflow needs through the handler's `params`.

### When something goes wrong

The listener answers on its own in these cases, with a body such as `{ "message": "Not Found" }`, unless one of its responders replaces the response (see [Responders](#responders)). The details go to the log, never to the caller:

| Status | When                                                                                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 404    | No route matches the request.                                                                                                             |
| 405    | A route matches the path, with another method. The `Allow` header lists the methods it takes.                                             |
| 400    | The body isn't valid JSON, or a handler can't build its workflow's parameters, or the workflow rejects them, for example a missing field. |
| 500    | A workflow or a `store` fails, a responder fails, or no handler answers.                                                                  |

### Streaming

A handler's `Workflow(@id)` or `Agent(@id)` call with a `Stream` block answers a client that asks for server-sent events (`Accept: text/event-stream`) with a stream: `start`, an agent's answer as the model writes it (`text`, or `partial` for an agent with a `Result`), the events of the run the block names, and last the response the responders give, as `result`. Other clients get the response as usual.

```hcl
Agent(@shipping-assistant) {
  params = {
    question = {{ request.body?.question }}
  }

  Stream {
    events = ["tool.started", "tool.completed"]
  }
}
```

Nothing of the run is sent unless the block names it, and an event is sent only with the fields of its data that its component marks as safe to show. `nested = true` adds the events of the workflows and agents the call runs, `nestedText = true` their agents' text, and `Event` blocks send an event in the script's own form. A handler can also call nothing, and only respond, as for a page or a health check. See [examples/hello-agent](../../../examples/hello-agent/index.tess) for a chat page, and the [SPEC](SPEC.md#streaming).

## License

[GPL-3.0-only](LICENSE)
