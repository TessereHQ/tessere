---
description: >-
  Read it before you write or change an HTTP API, a webhook or a page: routes and their parameters, checking a request,
  the statuses a client gets, also when a workflow fails, an API key that several routes ask for, and how to test a
  route.
---

# HTTP services

`tessere export components --type HttpListener` lists what the listener takes, and `--type HttpListener.Handler`, `.Route`, `.Validator` and `.Responder` its parts. This route lends a tool to a shop's customer:

```tess
Route(lend)
  method = "POST"
  path = "/tools/{toolId}/loans"
  Handlers
    // The listener's handler, which answers only what it refuses.
    Handler(@check-key)
    Handler(lend)
      Validators
        Validator
          // Text in the URL, and an integer from here on.
          Path
            toolId: integer
          Body
            days: integer
              minimum = 1
            deliver: boolean = false
            address?: string
          Responder
            body
              message = "The loan is not valid"
              errors = {{ errors }}
        Validator
          condition = {{ !request.body.deliver || request.body.address !== undefined }}
          Responder
            statusCode = 422
      Workflow(@lend-tool)
        params
          shop = {{ vars.shop }}
          toolId = {{ request.params.toolId }}
          days = {{ request.body.days }}
          address = {{ request.body.address }}
      Responders
        Responder(unknown)
          condition = {{ workflow.outcome === "unknown-tool" }}
          statusCode = 404
          body
            message = "No such tool"
        // ...
        Responder(lent)
          statusCode = 201
          body = {{ workflow.loan }}
```

## What runs when

The handlers of the route run from top to bottom, until one answers. Each one:

1. checks its `Validators` in order. The first that the request doesn't pass answers it;
2. runs its workflow, whose result becomes `workflow`. Without one, such as for a page, it only responds;
3. keeps what its `store` gives in `vars`;
4. answers with the first of its `Responders` whose `condition` holds, so the last one of the route has none. If none holds, the next handler runs, with `vars` but without this one's `workflow`.

If no handler answers, the client gets a 500. A handler calls one workflow: for several, call one that runs the others.

## Routes

- **A path parameter is `{toolId}`.** `path = "/tools/:id"` validates, and matches only that text. Names have letters, digits and `_`: `{tool-id}` validates too, and stops the service from starting, as do two routes with the same method and path.
- Put a `/`, `.` or `-` between two parameters. `{a}_{b}` is read as one.
- A path matches exactly, without a query string: `/tools/` isn't `/tools`.
- The listener sends no CORS headers, and answers `OPTIONS` with a 405. If a page from another origin needs the API, say so: a gateway must add them.

## The request

`request` has `params`, `query`, `headers` and `body`. Nothing checks the names that you read of them.

- **What is in the URL and the headers is text,** so `request.query.page + 1` is `"21"`, until a validator declares it as a number. A query parameter that is given twice is a list.
- **Names of headers are in lower case:** `request.headers["x-api-key"]`, and in a validator's `Headers` too, where a name with capitals never matches.
- `body` is parsed JSON, the text of `text/plain`, or `null` when there is none, so `request.body.name` fails with a 500 if no validator has checked the body.

## Validators

**Check in a validator all that a client can get wrong.** What the `Params` of the workflow refuse is the script's mistake, and gives a 500.

- `Path`, `Query` and `Headers` convert text to the number, integer or boolean that they declare, and fill in defaults, for all that runs after them. A `Body` gets its defaults, but `"2"` isn't an integer there.
- `Path`, `Query` and `Body` refuse what they don't declare, so a `Path` declares each parameter of the route. `additionalProperties = true` lets the rest through.
- A text that goes into the address of another call needs a `pattern`, such as `[A-Za-z0-9_-]+`, which the whole text must match, in a validator of its own if it should answer 404 rather than 400: `..` and `a?b` reach `request.params` too. A number that you compute with needs a `maximum`: `1e308` is an integer.
- One validator may have several parts, and reports what is wrong in all. Each of the `errors` has `in`, such as `query`, a `pointer`, such as `/days`, and `problems` with a `message`. `errors` is `undefined` when only the `condition` doesn't hold.
- Its `Responder` answers 400, with an empty body, unless you give it others.

## The call and the responders

- `params` stands alone on its line for a workflow whose `Params` are all optional. Without it, the call gives a 500.
- **`statusCode` can't be an expression:** write a responder for each status. It is 200 by default.
- **A `condition` in quotes always holds,** since it is text: write `{{ workflow.found }}` without them.
- A text as `body` is sent as plain text, and anything else as JSON. For a page, give the header `content-type = "text/html; charset=utf-8"`, and `body = %file("page.html")%`.
- A header that is `undefined` or `null` gives a 500: write `?? ""`.

## What several routes share

```tess
// Run only where a route names them, as Handler(@check-key).
Handlers
  Handler(check-key)
    store
      shop = {{ request.headers["x-shop"] ?? "counter" }}
    Responders
      Responder
        condition = {{ request.headers["x-api-key"] !== config.api_key }}
        statusCode = 401
        body
          message = "Send a valid x-api-key"
```

This stands beside `Routes`, and a route names it above the handler that answers. The listener's `Validators` and `Responders` are shared in the same way, as `Validator(@id)` and `Responder(@id)`.

## What the listener answers itself

- **Before any handler or validator runs:** a 404 for a path that no route has, a 405 for another method, a 400 for JSON that can't be read or a path that can't be decoded, such as `/a/%zz`, a 415 for a form or another type of body, and a 413 for one above 1 MiB. So a client without your key gets these too, and not the 401 of the route.
- **A 500 for whatever fails:** a step, an expression here, or another system that doesn't answer. The route's responders and later handlers don't run then, and the reason is only in the log.

Each has a body such as `{ "message": "Bad Request" }`. A responder in the listener's `Responders` replaces one by its id: `not-found`, `method-not-allowed`, `bad-request`, `unsupported-media-type`, `payload-too-large` or `internal-server-error`. It may have another `statusCode`, and a `condition` that reads `request`, such as its `headers` or `path`: if that doesn't hold, the listener's own answer stands.

```tess
Responder(internal-server-error)
  body
    message = "Something went wrong. Give us this reference"
    reference = {{ session.id }}
```

Each log record of the request has that id. This responder answers every failure, mistakes in the script too, and doesn't know which it was. For a 502 when the system behind one route is down, give it that `statusCode` and `condition = {{ request.path.startsWith("/orders/") }}`.

The request's span has the id too, while telemetry is on. A value of the listener's `Session`, such as a correlation id from a header, is in each log record, and on every span of the request's run, each as `tessere.session.<name>`. Keep credentials, and personal data you don't want in traces, out of the `Session`. Written as a map, `traced` puts values of your own on the span, as `tessere.traced.<name>`, such as `client = {{ request.headers["x-client"] }}`, and a `Route` takes one for its own span, such as `order = {{ Number(request.params.id) }}`. Neither reads `vars`, `authorization`, `cookie` or a header like them, which `validate` refuses. A route's value that reads what the called workflow's `Result` marks `sensitive`, such as `workflow.card`, is recorded as `‹sensitive›`.

## In tests

```tess
Test(price)
  Listener(@api)
    event
      method = "GET"
      path = "/tools/2/price"
      // Text, as in a URL: days = 3 is refused.
      query
        days = "3"
  Expect
    reply
      statusCode = 200
      body
        price = 37.5
```

- Everything runs as for a real request: the route, its handlers and validators, and the workflow unless it is mocked. So test each responder, and each validator with a request that it refuses. Only `..` in the `path` is resolved first: try that with `curl --path-as-is`.
- `headers` are text too, with names in any case. An object as `body` is sent as JSON, `{{ ({}) }}` for an empty one. For JSON that can't be read, give a text, and the header `content-type = "application/json"`.
- The `reply` has `statusCode`, `headers` with names in lower case, and `body`, parsed when it is JSON, and `null` when it is empty.
