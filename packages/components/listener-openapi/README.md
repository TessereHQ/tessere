# @tessere/listener-openapi

Serves the operations an OpenAPI document describes, checking every request against the document before the script's handlers see it, and every response before it is sent.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/openapi-listener.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-openapi
```

Requires Node.js 24 or later.

## Usage

An `OpenApiListener` reads an OpenAPI 3.0 or 3.1 document, a file of the project, and its routes implement the document's operations, each by its `operationId`. A route's method and path are the document's, so they aren't written again. Everything else is written as in an [`HttpListener`](../listener-http/README.md), which the OpenAPI listener runs: `Session` and `Telemetry`, `Handlers`, `Responders`, a route's handlers and their responders, aliases, `store` and streaming.

```text
OpenApiListener(api)
  Config
    port = 8080
    spec = %yaml("openapi.yaml")%

  Routes
    // The operation whose operationId is sayHello.
    Route(sayHello)
      Handlers
        Handler
          Workflow(@greet)
            params
              name = {{ request.body.name }}
          Responders
            Responder
              body
                message = {{ workflow.message }}
```

An operationId that can't be written as an id, such as `orders.get`, is given as `operation`, with an id of the route's own: `Route(get-order)` with `operation = "orders.get"` below it.

See [examples/hello-openapi](../../../examples/hello-openapi/index.tess) for the smallest service, and the `OpenApiListener` of [examples/extended](../../../examples/extended/index.tess) for every feature.

### Config

| Attribute        | Default   | Meaning                                                                                 |
| ---------------- | --------- | --------------------------------------------------------------------------------------- |
| `port`           | required  | The port to listen on.                                                                  |
| `spec`           | required  | The document, as data: `%yaml(...)%` or `%json(...)%` of a file, in one file.           |
| `basePath`       | none      | A prefix for the document's paths, such as `/v1`. The document's `servers` aren't read. |
| `checkResponses` | `true`    | Whether each response is checked against the document before it is sent.                |
| `host`           | `0.0.0.0` | The address to listen on.                                                               |
| `drainTimeout`   | `10000`   | When the service stops, how many milliseconds requests in progress get to finish.       |
| `keepAlive`      | `15000`   | Milliseconds without an event after which a stream sends a comment.                     |

### When the service starts

The listener reads the document, and checks the script against it:

- It must be valid OpenAPI 3.0 or 3.1, in one file. A `$ref` to another file is refused: bundle the document first, such as with `redocly bundle`.
- Each route must implement an operation the document has, one route each.
- Each status a route's responders give must be one its operation documents, exactly, by a range such as `4XX`, or by `default`. The script may do less than the document, never more.

Each of these stops the service from starting, with an error that lists every problem. What the script leaves out is a warning: an operation without a route, `operation.unimplemented`, which is answered with 501, and a documented response that no responder gives, `response.unanswered`.

### Requests

Before a route's handlers run, the request is checked against its operation: its `Content-Type`, its parameters in the path, the query, the headers and the cookies, decoded as their `style` and `explode` say, and its body. A request that passes reaches the handlers with its parameters of the types the document gives them, with their defaults, so `request.query.page` is `2`, not `"2"`. `request` also has `cookies`, and `operation`, the operationId.

A request that doesn't pass is answered with 400, or 415 for a media type the operation doesn't take, and its handlers don't run. A body that can't be read at all, such as JSON that isn't valid, is answered with 400 and `{ "message": "Malformed request body" }`, always by the listener itself: a `bad-request` responder doesn't replace it. Without a `bad-request` responder of its own, the body is `{ "message": "Bad Request", "errors": [...] }`. `errors` has one entry for each value that is wrong, with every problem it has:

```json
{
  "in": "body",
  "path": "items[0].quantity",
  "pointer": "/items/0/quantity",
  "problems": [{ "code": "minimum", "message": "items[0].quantity must be at least 1", "limit": 1 }]
}
```

`in` is `path`, `query`, `header`, `cookie` or `body`, and `name` the parameter, for one. A message never shows the value. A `oneOf` is explained by the alternative the client meant, which its `discriminator` names, not by the problems of every alternative. A listener-level `bad-request` responder reads `errors`, to turn it into the organization's own format:

```text
Responder(bad-request)
  headers
    content-type = "application/problem+json"
  body
    title = "The request is not valid"
    errors = {{ (errors ?? []).map(e => ({ pointer: e.pointer, detail: e.problems.map(p => p.message).join('; ') })) }}
```

Parameters that a handler can't map, or that a workflow rejects, are a mistake in the script, not in the request: they are answered with 500, as a workflow that fails is, and the app log's `request.failed` says what is wrong with them. Check the request in the document, not in a workflow's `Params`.

### Responses

With `checkResponses`, each response a responder gives is checked against the operation's documented response for its status: its headers, its media type and its body. One that doesn't match isn't sent: the request is answered with 500, as a fault of the script, and the app log says why, as `response.invalid`: "The response doesn't match the document", with the responder, the status it gave and the problems. A response sent as a stream of events isn't checked, nor the listener's own responses. In production, where the check should never fail, turn it off, such as with `checkResponses = {{ config.env != 'PROD' }}`: then nothing of it is compiled or run.

### What isn't served yet

Operations whose method is `HEAD`, `OPTIONS` or `TRACE`, and request bodies other than JSON (`application/json` and `*/*+json`) and `text/plain`, which are answered with 415. The listener doesn't enforce the document's `security`, which handlers do, as in an `HttpListener`.

## License

[Apache-2.0](LICENSE)
