# @tessere/listener-openapi specification

This document specifies the OpenAPI listener in detail. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener must meet, and the [HTTP listener's specification](../listener-http/SPEC.md), whose behavior this listener has. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the proposal](../../../docs/proposals/openapi-listener.md), a draft. Its requirements get ids, under the prefix `LOAPI-`, when it is accepted; until then, this document describes what is implemented.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016):

| Script type                        | Export              | Kind           | Constructed as                                                                                                                                                                                                                                                  |
| ---------------------------------- | ------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OpenApiListener`                  | `OpenApiListener`   | `listener`     | `(id, Config, @Logger, $events, $context, { description, session: Session, traced: Telemetry, telemetry: $telemetry, debug: $debug, source: $source })`, then `setHandlers(Handlers)`, `setResponders(Responders)`, `setRoutes(Routes)` and `checkOperations()` |
| `OpenApiListener/Route`            | `OpenApiRoute`      | `route`        | `(id, operation, Handlers, $source, Telemetry)`                                                                                                                                                                                                                 |
| `OpenApiListener/Handler`          | `Handler`           | `handler`      | As `HttpListener/Handler`                                                                                                                                                                                                                                       |
| `OpenApiListener/Handler/Workflow` | `WorkflowCall`      | `call`         | As `HttpListener/Handler/Workflow`                                                                                                                                                                                                                              |
| `OpenApiListener/Handler/Agent`    | `AgentCall`         | `call`         | As `HttpListener/Handler/Agent`                                                                                                                                                                                                                                 |
| `OpenApiListener/Stream`           | `ProgressOptions`   | `stream`       | As `HttpListener/Stream`                                                                                                                                                                                                                                        |
| `OpenApiListener/Event`            | `ProgressEventForm` | `stream-event` | As `HttpListener/Event`                                                                                                                                                                                                                                         |
| `OpenApiListener/Responder`        | `HttpResponder`     | `responder`    | As `HttpListener/Responder`                                                                                                                                                                                                                                     |

The types nested in the listener, other than `Route`, and its `Session`, the `span` that gives it `Telemetry` (CORE-056), `Handlers` and the HTTP listener's part of its `Config`, are copies of the HTTP listener's, whose classes this package exports, since a manifest can't refer to another's types (CORE-029, CORE-031). [src/Manifest.test.ts](src/Manifest.test.ts) compares them, and the events, with the HTTP listener's manifest. The listener's `Responders` have `errors` in scope beside the HTTP listener's names. `Config.spec` is data, never an expression. Its constructor's last argument is the HTTP listener's options, as `OpenApiListenerOptions`, which it gives the HTTP listener it runs, with its `$source`. It gives that listener its `Handlers` and `Responders` too, the very instances that routes and handlers reach through an alias (DSL-106), so that the spans of those it reaches that way are named with their `@` ([Telemetry](#telemetry)).

Its type declares `workers: all`, as the HTTP listener's does ([the draft proposal for workers](../../../docs/proposals/workers.md)).

## 2. Behavior

The listener runs an `HttpListener` of `@tessere/listener-http`, which it builds when `checkOperations` has checked the script against the document, with a route for each operation it serves and the HTTP listener's options for listeners built on it: its name in log messages, `not-implemented` (501) among the responses it gives itself, the errors of a refused request in their bodies, and bodies of every media type. Everything the [HTTP listener's specification](../listener-http/SPEC.md) says of handling a request holds, from LHTTP-001 to LHTTP-019, with the differences below.

### The document

The document is read, its schemas compiled and a request's parameters and body checked by [`@tessere/openapi`](../openapi/README.md), which the OpenAPI connector uses too, for the requests it sends ([connector-openapi SPEC](../connector-openapi/SPEC.md)).

- `Config.spec` must be an object, an OpenAPI 3.0.x or 3.1.x document, valid against the specification's schema, as [`@seriousme/openapi-schema-validator`](https://github.com/seriousme/openapi-schema-validator) checks it, and in one file: a `$ref` that doesn't start with `#` is refused, saying where it is. Swagger 2.0 is refused. An operationId that more than one operation has is refused, naming them: it would name either.
- The schemas of 3.0 are read as JSON Schema 2020-12, which those of 3.1 are: `nullable` as a type that allows `null`, and `exclusiveMinimum` and `exclusiveMaximum` as numbers. In a request, `readOnly` properties aren't required, and in a response, `writeOnly` ones, though a schema lists them in `required`.
- Requests and responses are checked with [Ajv](https://ajv.js.org), with the formats of `ajv-formats` and `int32`. Other formats, such as `int64` and `password`, aren't checked. A schema that Ajv can't compile stops the start.

### Routes and operations

- A route implements the operation whose operationId is its `operation`, or else its id. A route for an operation the document doesn't have, two routes for one operation, and a route for an operation whose method isn't `GET`, `POST`, `PUT`, `PATCH` or `DELETE` stop the start.
- An operation without a route, or without an operationId, is reported as `operation.unimplemented`, and answered with 501. An operation of another method is reported as `operation.unsupported`, and not served; so is one whose request body has media types that aren't JSON or `text/plain`, which are answered with 415.
- An operation's path is served under `Config.basePath`. A path parameter whose name the HTTP listener's router can't read, such as `{order-id}`, is renamed for the router, and given back its name in `request.params`.

### Statuses

When the service starts, the statuses each route can give, those of its handlers' responders, aliases included, 200 for a responder without one, are compared with its operation's `responses`: statuses, ranges such as `4XX`, and `default`.

- A status the operation doesn't document stops the start. The listener's own responses, and the listener-level responders that replace them, don't count.
- A documented response, other than `default`, that no responder gives is reported as `response.unanswered`. A status the listener gives itself counts as given, 400 and 500 for every operation and 415 for one with a body, unless the document gives that response a body and no listener-level responder replaces the listener's own: then it is reported with `builtIn` and the id of that responder.

### Requests

Before a route's handlers, in the request's execution, and after its session is mapped:

1. A request with a body must have a `Content-Type` that a media type of the operation's body matches, itself, a range of it such as `application/*`, or `*/*`, and that the listener reads, JSON or `text/plain`; else it is answered with 415.
2. A body the operation requires must be there.
3. Each parameter, of the path item and of the operation, the operation's replacing the path item's of the same name and place, is read from the request: a path parameter, a header by its lower-case name, a cookie from the `Cookie` header, and a query parameter, by its name, or for an object with `deepObject` or an exploded `form`, from several keys. Headers named `Accept`, `Content-Type` and `Authorization` are ignored, as OpenAPI says. It is decoded as its `style` and `explode` say, a parameter with `content` as JSON for a JSON media type, and its texts converted to the types of its schema. A required one that is missing is a problem; a missing one with a default gets it.
4. The parameters and the body are checked against their schemas, which apply their defaults.

A body that can't be read, such as JSON that isn't valid, is refused before the check, with a 400 whose body is `{ "message": "Malformed request body" }`, which the listener always gives itself: unlike the HTTP listener's (LHTTP-015), a `bad-request` responder doesn't replace it. `errors` is in the values of every execution, undefined unless the check refused the request. A request with any problem is answered with 400, or 415 for its `Content-Type`, with `errors` in the execution's values, and reported as `request.rejected` with the reason `validation` and each problem with its `in`, `name`, `path`, `code` and `message`. Otherwise `request` is the HTTP listener's (LHTTP-004), with the parameters it declares converted, by the document's names, `cookies`, and `operation`.

### Errors

`errors` is a list with one entry for each value that is wrong, in the order path, query, headers, cookies, body: its `in`, its `name` for a parameter, its `path` inside the value as SCH-030 writes paths, its `pointer` (RFC 6901, the parameter's name first), and its `problems`, each with a `code`, a `message` that names the place and never shows the value, and details. The codes are the schema language's where they mean the same, `required` and `unknown` at the property's own place, the keywords of JSON Schema otherwise, and `contentType`. A `oneOf` or an `anyOf` that matches no alternative has the problems of the alternative its `discriminator` names, through its mapping or by a schema's name, or else of the one whose problems are deepest in the value, then fewest; with no such one, one problem of the value, `oneOf` or `anyOf`. The explanation walks the schema along the value and asks Ajv about each part, so that it knows which alternative a problem belongs to.

### Responses

With `Config.checkResponses`, which is true unless it is set, the response of a handler's responder is checked against the operation's documented response for its status, its range such as `4XX`, or `default`, before it is sent. That of a listener-level responder that replaces the listener's own is checked only where the operation documents its status or its range, never against `default`, so that the listener's own answers, which no document is written for, aren't turned into 500s. The check covers the status, the headers the documented response lists, and the body, its media type, the responder's `content-type` or the one LHTTP-008 gives, and its schema. A response that doesn't match is answered with 500, unchecked, and the request ends as `response.invalid`, an outcome of its own, with the responder, the status the response had and its problems. A response sent as a stream isn't checked. Without `checkResponses`, no validator of a response is compiled.

### Events

The HTTP listener's events, with `operation` beside `route`; `response.invalid` (error), the outcome of a request whose response doesn't match the document; and `operations.checked` (info), `operation.unimplemented` (warn), `operation.unsupported` (warn) and `response.unanswered` (warn), emitted by `checkOperations` once the script passes its checks.

## 3. Debugging

The listener's requests are handled by the HTTP listener it runs, which it gives its handle, `$debug`, so they have the HTTP listener's frames and points ([listener-http SPEC](../listener-http/SPEC.md#4-debugging)), at the definitions of the script: each request a route takes is a frame, `Route(id)`, at the `Route` that implements its operation, and the calls, responders and failures are those of its handlers and responders, whose types take `$source` as the HTTP listener's do.

- **The event** comes once the document's check accepts the request, so `request` is as the handlers read it: its parameters by the document's names, converted, with its defaults, and its `operation`.
- **A request the check refuses** has no event point. It is answered with the response for its status, whose reply point is at the responder that replaces the listener's own, or at the route, and exposes the request as it came, with the check's `errors`.
- **An operation that no route implements** is answered with 501 in a frame of its own, `Route(operationId)`, at no place of the script, unless a responder replaces the response, whose reply is at that responder. Breakpoints can't go on it.
- **A response that `checkResponses` refuses** is replaced with the 500 before the reply point, which exposes the 500; the `response.invalid` event, in the debug console (DBG-017), gives the status it had and its problems.
- **While a request is paused,** the listener goes on as the HTTP listener does.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

The listener's requests are handled by the HTTP listener it runs, which it gives its own handle, its `$source` and its type, so they have the HTTP listener's spans and metrics ([listener-http SPEC](../listener-http/SPEC.md#telemetry)), which mirror the script (OBS-011), with the differences below:

```text
OpenApiListener(orders-api)        server   http.request.method, http.route, tessere.route.id, tessere.operation.id
└─ Route(createOrder)
   ├─ Handler(@check-token)                 the listener's own, through an alias
   │  └─ Responder                          tessere.condition = false
   └─ Handler
      ├─ Workflow(@create-order) > …
      └─ Responder(created)
```

- **A request's span** is named for this listener, `OpenApiListener(id)`, with `tessere.block.type`, `OpenApiListener`, and the `code.*` of where it is written. Beside `tessere.route.id`, it gives `tessere.operation.id`, the operation's operationId, and the values of its `Telemetry`, which it gives the HTTP listener, as `tessere.telemetry.<name>` (OBS-013).
- **A `Route`'s `Telemetry`** puts its values on the route's span, as the HTTP listener's does, with `request` as the document's check converted it, such as a path parameter as a number. Its type's `span` names `request.headers` and `request.query` in `headers` and `query`, as the HTTP listener's does, so that a value that reads a header or a query parameter of OBS-012 is refused and recorded as `REDACTED`, and `request.cookies`, the cookies the check parsed, in `credentials`, so that a value that reads a cookie, or all of them, is too: the HTTP listener's mask, which the route's span uses, covers `request.cookies` for it.
- **A `Route`** of the script has a span, `Route(id)`, as the HTTP listener's does. The route that the listener makes itself for an operation without one is no block of the script, so a request for that operation has none: its 501, and the `not-implemented` responder that replaces it, are in the request's span.
- **Its handlers take no validators,** so their spans hold none. A request that the document's check refuses has no handler's span: the responder that replaces the listener's answer, such as `bad-request`, is the child of the route's. So is one that replaces the 500 for a response that the document refuses, which fails the route's span and the request's.
- **What it refuses and captures** are the HTTP listener's ([listener-http SPEC](../listener-http/SPEC.md#what-it-refuses-and-captures)): a request that the document's check refuses, answered with a 4xx, refuses its span and its route's, and `requests` captures what the HTTP listener captures, the request's query and body as they came in, before the check converted them, and `conditions` what a responder's or a validator's condition read, as the HTTP listener masks it, a cookie of the request as `REDACTED`. A request for an operation without a `Route`, answered with 501, isn't refused, and fails nothing.
- **A route's handler that is one of the listener's own `Handlers`,** reached through an alias, is named with its `@`, `Handler(@check-token)`, as the HTTP listener names its own.

## Status

`OpenApiListener`, `OpenApiRoute` and the check of each operation implement section 2, on the HTTP listener, for OpenAPI 3.0 and 3.1 in one file. They are tested with stand-in workflows and executions over real HTTP, and the runtime's tests run a script and a document like those of [examples/hello-openapi](../../../examples/hello-openapi/index.tess) end to end. Not yet done, as section 15 of the proposal lists: documents in several files, other media types of bodies, `security`, `Accept`, serving the document, and checking routes against the document when the script is validated.

`OpenApiListener` implements `IInjectable` through its HTTP listener: a request it is given is checked against the document, as one on a socket is, and so is its response with `checkResponses` (CORE-048).

Debugging works as section 3 describes, tested with Core's `RecordingDebugger`: a request a route takes, one the check refuses, and an operation that no route implements.
