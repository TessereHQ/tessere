# @tessere/listener-http

Receives HTTP requests and routes them to workflows.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/runtime` or a distribution that includes it, by writing its types in a Tessere script.

## Installation

```bash
npm install @tessere/listener-http
```

Requires Node.js 24 or later.

## Usage

An `HttpListener` listens on a port and holds a list of routes. Each route matches a method and a path, starts a workflow, and turns the workflow's result into a response:

```hcl
HttpListener(customer-api) {
  description = "The customer API"

  Config {
    port = 8080
  }

  Routes [
    Route(get-customer) {
      method = "GET"
      path = "/customers/{customerId}"

      Handler {
        workflow = @get-customer
        params = {
          customerId = {{ request.params.customerId }}
        }
      }

      Responders [
        HttpResponder(found) {
          condition = {{ result.found }}
          body = {{ result.customer }}
        }

        HttpResponder(not-found) {
          statusCode = 404
          body = {
            message = "No such customer"
          }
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

### Routes

A route has a `method` (`GET`, `POST`, `PUT`, `PATCH` or `DELETE`) and a `path`. Put path parameters in braces, as in `/customers/{customerId}` or `/files/{name}.{ext}`; everything else in the path is matched as written.

The `Handler` picks the workflow to start and builds its parameters. Its expressions can read `config` and `request`, which describes the incoming request:

| `request.` | What it holds                                                                  |
| ---------- | ------------------------------------------------------------------------------ |
| `method`   | The method, such as `"POST"`.                                                  |
| `path`     | The path that was requested, such as `"/customers/42"`.                        |
| `params`   | The path parameters, such as `request.params.customerId`.                      |
| `query`    | The query string, such as `request.query.page` for `?page=2`.                  |
| `headers`  | The headers, with lower-case names, such as `request.headers["content-type"]`. |
| `body`     | The body: parsed JSON, plain text, or `null` when there is none.               |

A route can also list `Validators`, which check a request before its workflow starts. They are not finished yet, and currently accept every request.

### Responders

After the workflow finishes, the route tries its `Responders` from top to bottom, and the first one whose `condition` holds sends the response. A responder without a `condition` always matches, so put it last as a fallback. Expressions in a responder can read `config`, `request` and `result`, the workflow's result.

| Attribute    | Default | Meaning                                                           |
| ------------ | ------- | ----------------------------------------------------------------- |
| `condition`  | none    | When this responder replies.                                      |
| `statusCode` | `200`   | The status code.                                                  |
| `headers`    | none    | Response headers, such as `{ x-request-source = "tessere" }`.     |
| `body`       | none    | The body. Objects and lists are sent as JSON, text as plain text. |

A responder can live in a file of its own and be imported into several routes, as in `import "./server-error.responder.tess"`.

### When something goes wrong

The listener answers on its own in these cases, with a body such as `{ "message": "Not Found" }`. The details go to the log, never to the caller:

| Status | When                                                                                                                                                              |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 404    | No route matches the request.                                                                                                                                     |
| 400    | The body isn't valid JSON, a validator rejects the request, or the handler can't build the workflow's parameters from it, for example because a field is missing. |
| 500    | The workflow fails, a responder fails, or no responder matches.                                                                                                   |

## License

[GPL-3.0-only](LICENSE)
