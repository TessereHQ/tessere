---
description: >-
  Read it before you serve an API that an OpenAPI document describes: what comes from the document and what the script
  still writes, what is checked of requests and responses, the statuses a route may give, what isn't served, what a
  change of the document breaks, and how to test a route.
---

# APIs from an OpenAPI document

`tessere export components --type OpenApiListener` lists what the listener takes, and `--type OpenApiListener.Route`, `.Handler` and `.Responder` its parts. A route implements one operation of the document, by its `operationId`, and takes its method and path from it. Its handlers and responders are written as in an HTTP listener, which this one runs. This is a bakery's, whose `orders.yaml` is beside the script:

```tess
OpenApiListener(api)
  Config
    port = {{ config.port }}
    // Read when the service starts, and by a test of the listener.
    spec = %yaml("orders.yaml")%
    // The document's servers aren't read.
    basePath = "/v1"
// ...
  Routes
    // The operation whose operationId is createOrder: POST /v1/orders.
    Route(createOrder)
      Handlers
        Handler(@check-key)
        Handler
          Workflow(@place-order)
            params
              // Each request's own id, a UUID, which each record of its log has.
              id = {{ session.id }}
              customer = {{ request.body.customer }}
              // Each with its quantity: the document's default is filled in.
              lines = {{ request.body.lines }}
          Responders
// ...
            Responder(placed)
              statusCode = 201
              headers
                location = "/v1/orders/{{ workflow.order.id }}"
              body = {{ workflow.order }}
```

## What the document does, and what the script writes

- **The document checks each request before any handler runs,** so a handler has no validators. A handler checks what the document can't say, with a responder, as `check-key` below checks the key: the document's `security` isn't applied. Nor is the `accept` header checked, and no path serves the document.
- **The script may do less than the document, never more.** An operation without a route is answered with 501, unless its method is `HEAD`, `OPTIONS` or `TRACE`, which aren't served: a request for it gets a 404 or a 405, or for `HEAD` the answer of the path's `GET` route. Each status that a route's responders give must be one that its operation documents: itself, a range such as `4XX`, or `default`. A responder without `statusCode` gives 200, which an operation that documents only 201 refuses. A handler that several routes run counts in each: every operation whose route runs `check-key` documents 401.

## What stops the start

`validate` doesn't read the document. The service does when it starts, and so does each test that calls the listener, but not a test of a workflow alone. Each of these stops it, with the problem named: a route for an operation that the document doesn't have, two routes for one, or one for a `HEAD`, `OPTIONS` or `TRACE` operation; a status that the route's operation doesn't document; Swagger 2.0, an `operationId` that two operations have, and a `$ref` to another file, which `redocly bundle` folds in.

The start only warns of an operation without a route, `operation.unimplemented`, of a documented response, other than `default`, that no responder gives, `response.unanswered`, and as `operation.unsupported` of a `HEAD`, `OPTIONS` or `TRACE` operation, and of one whose body is a form or a file, which is answered with 415. Bodies are JSON or `text/plain`.

## The request

- **Parameters come converted, with their defaults,** by the document's names: `request.params.orderId` is an integer if the document says so, and `request.params["order-id"]` keeps its hyphen. Headers that the document declares are converted too, by their names in lower case. `request` also has `cookies`, and `operation`.
- **The body gets the defaults of its schema:** a line without a quantity reaches the workflow with 1. Not below a `oneOf`, `anyOf`, `not` or `if`, whose defaults aren't filled in.
- **What the document doesn't declare gets through:** query parameters and headers as text, and the properties of a body whose schema doesn't say `additionalProperties: false`. So `params = {{ request.body }}` gives a 500 when a client adds a property that the workflow's `Params` don't have. Pass each value, as above.
- A value of the listener's `Session`, such as a correlation id from a header, is in each log record of the request, and, while telemetry is on, on every span of it, each as `tessere.session.<name>`. Keep credentials, and personal data you don't want in traces, out of the `Session`. Written as a map, `traced` puts values of your own on the span, as `tessere.traced.<name>`, such as `client = {{ request.headers["x-client"] }}`, and a `Route` takes one for its own span. Neither reads `vars`, `authorization`, `cookie` or a header like them, which `validate` refuses.
- **Only the document checks parameters,** so a text that goes into the address of another call needs a `pattern` or a `format` there: `%2F` reaches the script as `/`.

## A request that the document refuses

It is answered with 400, or 415 for its `content-type`, before any handler runs, `check-key` too: a client without a key first learns what is wrong with its request. The log has `request.rejected`, with each problem. The body is `{ "message": "Bad Request", "errors": [...] }`: each of the `errors` has `in`, such as `body`, `name` for a parameter, `path`, `pointer`, and `problems`, each with a `code` and a `message`. A responder in the listener's `Responders` replaces the listener's answer for the status of its id, and reads `errors`: `bad-request` the 400, `unsupported-media-type` the 415, and `--type OpenApiListener` lists the others:

```tess
Handlers
  Handler(check-key)
    Responders
      Responder
        condition = {{ request.headers["x-api-key"] !== config.api_key }}
        // Each operation whose route runs it documents 401.
        statusCode = 401
// ...
Responders
  // A request that the document refuses, in the form that it gives a 400.
  Responder(bad-request)
    headers
      content-type = "application/problem+json"
    body
      title = "The request doesn't match the API's document"
      errors = {{ (errors ?? []).map((error) => ({ pointer: error.pointer, detail: error.problems.map((problem) => problem.message).join("; ") })) }}
```

- **A replacement is checked against what the operation documents for its status or its range, such as `4XX`,** here each operation's 400, but never against `default`. One that doesn't match turns each refused request into a 500, and the start doesn't warn of it. Where an operation documents only `default`, or nothing, for its status, it is sent as written.
- Without a `bad-request` responder, the listener's own 400 is sent unchecked, and the start warns of each operation that documents a body for 400 or `4XX`.
- JSON that can't be read always gets the listener's own `{ "message": "Malformed request body" }`.
- A path that can't be decoded, such as `/orders/%zz`, gets `{ "message": "Bad Request" }`, or the `bad-request` responder's answer, unchecked, with `errors` undefined, and `request.query` and `request.params` empty even when the URL has a query string.

## Responses

`checkResponses` is on unless you set it to `false`. Each response of a route's responder is then checked against what its operation documents for its status, its range or `default`: the headers that it requires, such as `location` here, the media type, which is the responder's `content-type`, or else JSON for an object and `text/plain` for a text, and the body. One that doesn't match isn't sent: the client gets a 500, and the log has `response.invalid`, an error, with each problem.

- **A workflow's `Result` isn't the document.** A product named Rye, with a capital, fits the `Result` of `find-order`, and not the document's pattern, as the test below shows. Test each responder with what its workflow can give.
- The listener's own answers, such as 404, 415 and 501, aren't checked, and neither is a `not-found` responder that replaces one, which has no route. A responder that replaces an answer for an operation, such as `bad-request`, is checked, as above. With `checkResponses = false`, a response that doesn't match is sent as it is.

## When the document changes

An operation renamed or removed, or a status no longer documented, stops the start. A property that becomes required, or a tighter limit, gives clients a 400, and the script needn't change. A response that changes gives a 500 for each response that no longer matches, which only a test of that responder shows first. A new operation is answered with 501 until a route implements it.

## In tests

```tess
Test(a-response-that-the-document-refuses)
  Mocks
    Workflow(@find-order)
      Call
        result
          id = "0b9f3c1e-5d2a-4f6b-9c8e-7a1d2e3f4a5b"
          customer = "ada@example.com"
          lines
            - product = "Rye"
              quantity = 2
          total = 9
  Listener(@api)
    event
      method = "GET"
      path = "/v1/orders/{{ fixtures.order_id }}"
      headers
        x-api-key = "test-key"
  Expect
    reply
      statusCode = 500
```

- The event goes through the document's check, and the reply through the response's, as a request's would: the `path` has the `basePath`, an object as `body` is sent as JSON, and a text as `text/plain`.
- Test each route, each responder, and each limit of the document that a client meets. Only a test of the listener reads the document: a test of a workflow passes beside a route that stops the start.
- The log of a failed test has `request.rejected` or `response.invalid`, which name what didn't match.
