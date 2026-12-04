# @tessere/listener-http specification

This document specifies the HTTP listener in detail. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016):

| Script type                        | Export               | Kind           | Constructed as                                                                                                          |
| ---------------------------------- | -------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `HttpListener`                     | `HttpListener`       | `listener`     | `(id, description, Config, Session, @Logger, $events, $context)`, then `setResponders(Responders)`, `setRoutes(Routes)` |
| `HttpListener/Route`               | `Route`              | `route`        | `(id, method, path, Handlers)`                                                                                          |
| `HttpListener/Handler`             | `Handler`            | `handler`      | `(id, Workflow, Agent, store, Responders, Validators)`, with at most one of `Workflow` and `Agent`, and `Responders`    |
| `HttpListener/Validator`           | `Validator`          | `validator`    | `(id, Body, Query, Headers, Path, condition, Responder, $formats)`, with at least one of the first five                 |
| `HttpListener/Validator/Responder` | `ValidatorResponder` | `responder`    | `(id, statusCode, headers, body)`                                                                                       |
| `HttpListener/Handler/Workflow`    | `WorkflowCall`       | `call`         | `(id, params, Stream)`, with the id of the workflow it calls (DSL-107)                                                  |
| `HttpListener/Handler/Agent`       | `AgentCall`          | `call`         | `(id, params, Stream)`, with the id of the agent it calls (DSL-107)                                                     |
| `HttpListener/Stream`              | `ProgressOptions`    | `stream`       | `(events, nested, nestedText, Events)`                                                                                  |
| `HttpListener/Event`               | `ProgressEventForm`  | `stream-event` | `(id, on, condition, data)`                                                                                             |
| `HttpListener/Responder`           | `HttpResponder`      | `responder`    | `(id, condition, statusCode, headers, body)`                                                                            |
| `HttpResponder`                    | `HttpResponder`      | `responder`    | `(id, condition, statusCode, headers, body)`                                                                            |

Inside an `HttpListener`, `Handler`, `Validator` and `Responder` mean its own types, and `Workflow` and `Agent` inside a `Handler` mean the call of a workflow or an agent, not the definition itself. Inside a `Validator`, `Responder` means the validator's own, which has no `condition`. `HttpResponder` is a top-level type too, so that other HTTP-based listeners can use it. The listener's `Handlers` hold reusable handlers, which nothing runs unless a route refers to them, its `Validators` reusable validators, which nothing checks unless a handler refers to them, and its `Responders` hold responders that replace its built-in responses or are reusable; all three collections require ids (DSL-109). A handler's `Responders`, and a stream's `Events` with `per: on`, declare `x-tessere.firstMatch` (CORE-018), so that `tessere validate` warns about a responder, or an `Event` block, that one above it without a condition always takes first (DSL-127). The listener's own `Responders` don't, since they are chosen by their ids. `Session`, `store`, `params`, `condition`, `headers`, `body` and an `Event`'s `condition` and `data` are run-time values, so each arrives as one `IResolver` (CORE-037). `ProgressOptions` and `ProgressEventForm` are Core's (CORE-043), which this package exports for its manifest, as the MCP listener does.

Its type declares `workers: all` ([the draft proposal for workers](../../../docs/proposals/workers.md)): in a service that runs on several workers, it runs in each, since the cluster module hands each connection to one of them, and the listener keeps nothing between requests.

## 2. Contracts

Core defines no interfaces for routes, handlers or responders (CORE-019), and the runtime does not run them: the listener does, with the `execute` and the `WorkflowResolver` of its `ListenerContext`. Its own types are classes of this package: `Route`, `Handler`, `Validator` and `WorkflowCall`. The responders it runs meet the interface in [src/Http.ts](src/Http.ts):

- **`IHttpResponder`**: `getId()`, `matches(context)`, and `respond(context, statusCode)`, which produces an `HttpResponse`: a status code, headers and a body, with the status given when the responder sets none. `HttpResponder` implements it.

## 3. Behavior

### Starting and stopping

- **LHTTP-001** (MUST) `start(context)` MUST resolve once the listener accepts requests on its `host` and `port`. If it cannot listen, it MUST reject with an error that names the listener and the address, and MUST NOT end the process. Starting a listener that is already started MUST be rejected.
- **LHTTP-009** (MUST) `stop()` MUST stop accepting requests and let requests in flight finish (LSN-002). After `drainTimeout` milliseconds (default 10000, NFR-014), it MUST close the connections still open, log a warning, and resolve.

### Routes

- **LHTTP-002** (MUST) A route's `path` MUST start with `/`. A path parameter MUST be written in braces, as in `/orders/{orderId}`, with a name of letters, digits and `_` that does not start with a digit. A parameter MAY share a segment with text, as in `/files/{name}.{ext}`, but two parameters MUST NOT be adjacent, and a name MUST NOT appear twice. All other characters, including `:`, MUST match literally, and `*` MUST NOT be used. An invalid path MUST be an error when the route is constructed.
- **LHTTP-003** (MUST) Two routes of a listener with the same method and path MUST make `start` reject.

### Handling a request

- **LHTTP-004** (MUST) A request MUST be described to expressions as `request`, an object with:

  | Key       | Contents                                                                                                   |
  | --------- | ---------------------------------------------------------------------------------------------------------- |
  | `method`  | The method, in upper case.                                                                                 |
  | `path`    | The path as requested, without the query string.                                                           |
  | `params`  | The path parameters, by name, decoded. Empty for a request that matches no route.                          |
  | `query`   | The query parameters, by name: a string, or a list of strings if repeated.                                 |
  | `headers` | The headers, by lower-case name: a string, or a list of strings if repeated.                               |
  | `body`    | The parsed body: a JSON value for `application/json`, a string for `text/plain`, or `null` without a body. |

- **LHTTP-011** (MUST) The listener MUST handle each request in an execution of its own, which it starts with the `execute` of its `ListenerContext`, with the request as `request` (LSN-007, EXC-003): one that matches a route, one that matches none, and one the HTTP server rejects before a route handles it. Its `Session` block is the session mapping (EXC-004), which the runtime evaluates in the execution with `config` and `request` in the context. If the runtime reports that the mapping failed, or gave `id`, the listener MUST emit `session.unmapped`, with the error, in that execution, before anything else, and with the route only for a request that matches one. The listener MUST NOT take anything from a request for its session other than what the mapping gives, such as a correlation id of its own choosing.
- **LHTTP-005** (MUST) In its execution, the listener MUST answer a request that matches a route with the route's handlers (LHTTP-012). Every expression it evaluates, whether of a handler, a workflow call or a responder, MUST be given the execution's values: `config`, `request`, `session`, `workflow`, the result of the workflow a handler called, undefined until one has, `agent`, the result of the agent a handler called, likewise, and `vars` (EXC-002). Since a handler that calls answers the request (LHTTP-012), these are the result of the handler's own call, which the handlers after it never see.
- **LHTTP-012** (MUST) A handler MUST have at least one responder, and MAY call one workflow or one agent. The listener MUST run a route's handlers in order. For each, it MUST do the following; a handler without a call, which only responds, as for a page, a health check or a redirect, or which refuses some requests before the handler that calls, such as those without a header the route needs, MUST skip steps 1 to 3:
  1. Map the parameters of its workflow call (LSN-008). If the mapping fails, it MUST reply with its 500: the mistake is the script's (LSN-009).
  2. Start the call's workflow with those parameters, through the `WorkflowResolver`, and wait for its result. If the workflow rejects its parameters with a `WorkflowParamsError`, which is the script's mistake too (LSN-009), or fails otherwise, it MUST reply with its 500, without trying the handler's responders.
  3. Set the result on the execution as `workflow`, or for a handler that calls an agent with `Agent(@id)`, as `agent`. An agent is started like a workflow, through the `WorkflowResolver` (AGT-040); a failed agent is answered as a failed workflow, with the reason `agent`.
  4. Evaluate the handler's `store`, if it has one, and set `vars` to the values it held, with each value the store gives that is not undefined added or replaced. A store that fails, or does not give an object, MUST make it reply with its 500.
  5. Try the handler's responders in order, and reply with the first whose `condition` holds (LHTTP-008).

  If none of the responders of a handler with a call matches, it MUST reply with its 500, and MUST NOT go on with the next handler: the result of a call is for the responders of its own handler, so the handlers of a route never chain workflows, and a request that needs several runs one workflow that calls the others (WF-005). A handler after one with a call never runs, which `tessere validate` reports, since the route's `Handlers` declare `stopsAt: [Workflow, Agent]` (DSL-136). If none of the responders of a handler without a call matches, it MUST go on with the next handler, with what its `store` kept in `vars`, and when no handler is left, reply with its 500.

- **LHTTP-013** (MUST) A route MAY refer to a listener-level handler with an alias, `Handler(@my-handler)` (DSL-106): it runs that handler, as if it were written there. A handler's responders MAY likewise include a listener-level responder, as `Responder(@my-responder)`. A listener-level handler that no route refers to never runs.

- **LHTTP-006** (MUST) When a request is not answered by a handler's responder, the listener MUST reply with one of these responses, its built-in responses. Unless a listener-level responder replaces it (LHTTP-015), its body MUST be `{ "message": <the status's reason phrase> }`, and MUST NOT contain details of the failure, which are logged instead (RSP-002):

  | Status | When                                                                                                                                                        | Logged as |
  | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
  | 404    | No route matches the path (LSN-004).                                                                                                                        | info      |
  | 405    | A route matches the path, with another method (LHTTP-014).                                                                                                  | info      |
  | 400    | The body cannot be parsed, such as invalid JSON. Other 4xx errors of the HTTP server keep their own status, such as 415 for an unsupported content type.    | info      |
  | 500    | A handler cannot map the request to its workflow's parameters, or the workflow rejects them with a `WorkflowParamsError`, mistakes in the script (LSN-009). | error     |
  | 500    | A workflow or a store fails, a responder fails, no responder of the handler that called answers, or no handler answers the request.                         | error     |

  Beyond a body it cannot parse, the listener doesn't judge a request: one that isn't valid is answered with 400 by a check of the request, a handler's validators ([Validators](#validators)) or a handler's responder that answers with 400. A workflow's `Params` don't check a request: they are the contract between the script and the workflow.

- **LHTTP-007** _Withdrawn._ Previously required a route's validators to be called before its workflow. A handler's validators do that work now, before its call ([Validators](#validators)).
- **LHTTP-014** (MUST) A request that matches no route, but whose path matches a route of another method, MUST be answered with 405, with an `Allow` header that lists the methods the path allows, and `HEAD` when it allows `GET`.
- **LHTTP-015** (MUST) A listener-level responder whose id is the reason phrase of a built-in response in kebab case MUST replace that response, with the execution's values in its context, when it has no `condition` or its condition holds: `bad-request` (400), `not-found` (404), `method-not-allowed` (405), `payload-too-large` (413), `unsupported-media-type` (415) and `internal-server-error` (500). Without a `statusCode` of its own, it MUST answer with the status of the response it replaces, and a 405 MUST keep its `Allow` header. A responder that replaces a response and fails MUST make the listener reply with its plain 500. The listener never sends 401, 403 or 406 itself, so a responder with such an id is only reused where a handler refers to it.
- **LHTTP-008** (MUST) An `HttpResponder` MUST match when it has no `condition`, or when its `condition` produces a truthy value. Its response MUST have its `statusCode`, else that of the response it replaces (LHTTP-015), else 200, the headers its `headers` produce, and the body its `body` produces. `headers` MUST produce an object whose values are strings, numbers or booleans, sent as strings; anything else MUST make the responder fail. A body that is an object, a list, a number, a boolean or `null` MUST be sent as JSON, a string as text, and no body as an empty response.

### Streaming

A client that asks for server-sent events can follow the run of a call that streams (RSP-004). The design, and the alternatives considered, are in [the proposal](../../../docs/proposals/streaming.md).

- **LHTTP-016** (MUST) A handler's call with a `Stream` block MUST stream when the request's `Accept` header asks for `text/event-stream`, and only then: other requests MUST be answered as without the block. The listener MUST run the call's workflow or agent with a progress channel (`PROGRESS`, CORE-043), set with the `withValue` of its `$context`.
- **LHTTP-017** (MUST) The response MUST start when the call's workflow or agent reports that it started, with status 200 and `Content-Type: text/event-stream`, so that a request answered before then, such as one a validator refuses, or whose parameters cannot be mapped or are not valid, is answered as without streaming. It MUST then send, as server-sent events whose data is JSON: `start`; an agent's `text` (`{ delta }`), `partial` (`{ value }`) and `retry`; the events the block names in `events`, by their own names, as `{ type, component, workflow, step, message, data }` with only the public fields of their data (CORE-039); the events an `Event` block takes, under the block's id, as its `data` gives them; with `nestedText`, `nested-text`, `nested-partial` and `nested-retry`, with the `agent` and its `run`. Last, it MUST send the response the request would have had as `result`, for one a handler's responder gave, or `error` otherwise, each as `{ status, body }`, without its headers, and end the response.
- **LHTTP-018** (MUST) Only the call's own events, those of its workflow or agent, its steps, and the models and connectors they use, MUST be sent, unless the block sets `nested`, which adds those of everything it runs. A nested agent's text MUST be sent only with `nestedText`. An event that an `Event` block takes MUST be sent in the form of the first block whose `condition` holds, with `event` in its context with all of its data, and not also under its own name; when none holds, as `events` says, or not at all. A block's expression that fails MUST send nothing for that event, and MUST be reported as `stream.event.failed`. What is sent MUST keep the order in which it happened.
- **LHTTP-019** (MUST) The listener MUST send a comment line when nothing has been sent for `keepAlive` milliseconds (default 15000), so that proxies keep the stream open. When the client goes away before the stream ends, it MUST abort the channel's signal, which cancels an agent's run (AGT-015), and MUST emit `request.cancelled` instead of the request's outcome. `request.completed` and `request.failed` MUST carry `streamed: true` for a request answered with a stream.

### Validators

A handler can check a request before it calls anything, with validators, as [the proposal](../../../docs/proposals/http-validators.md) describes. LHTTP-007 stays withdrawn: until the proposal is accepted, and its requirements get their ids, this describes what is implemented.

- **When.** A handler's `Validators` are checked in the order written, before the steps of LHTTP-012. The first one the request doesn't pass answers it: the handler's call, its store and its responders don't run, nor do the handlers after it, and a call that streams has not started its stream (LHTTP-017). A handler with validators has responders too (LHTTP-012), so a check that several routes share is a validator of the listener, which the handler of each route that calls refers to: a handler's `Validator(@id)` checks the listener's validator with that id (DSL-106), and a listener-level validator that no handler refers to is never checked.
- **Parts.** `Body`, `Query`, `Headers` and `Path` are schema blocks (DSL-115), for `request.body`, `request.query`, `request.headers` and `request.params`. Each is checked with the engine of `@tessere/schema` (SCH-032), with the distribution's formats (SCH-021), and all of a validator's parts are checked, so that every problem is reported (SCH-030). A part whose schema is an object, and isn't the body, has each parameter it declares checked as a value of its own, so that a problem names it as the client wrote it. A parameter the schema doesn't declare is refused, unless the schema is open; a header it doesn't declare is always accepted.
- **Conversion.** A query parameter, a path parameter or a header is text. Where its schema asks for a number, an integer or a boolean, a text is converted if it is written exactly as JSON writes that value, the rule of FW-003, and stays text otherwise, which the check refuses. A property declared as a list takes one value as a list of one, and a map converts its values. A body is never converted (SCH-031).
- **What follows reads.** A request that passes a validator goes on as `request` with the converted values and the defaults of the schemas, in place of what it declares. The `Session` mapping has run already, on the request as it came in (LHTTP-011).
- **Condition.** A `condition` holds when it gives a truthy value. With parts, it is evaluated only when they pass, with the request as they leave it. One that can't be evaluated is the script's error: the request is answered with 500, as `request.failed` with the reason `validator`.
- **The responder.** A validator's `Responder` is required, has no `condition`, and answers with 400 unless it sets a `statusCode`. Its context holds the execution's values and `errors`: one `CheckError` ([src/Http.ts](src/Http.ts)) for each value the parts found wrong, in the order path, query, headers, body, as the OpenAPI listener gives its responders, and undefined when it is the condition that doesn't hold. A responder that fails is answered with 500, as a handler's is (LHTTP-006).
- **Events.** A request a validator refuses ends as `request.rejected` with the reason `validation`, the `validator` and the `responder` if they have ids, the `handler`, and each problem's `in`, `name`, `path`, `code` and `message`.
- **`atLeastOne`.** The manifest says that a validator gives at least one of its parts and its `condition` with a keyword the proposal adds beside `exactlyOne` and `atMostOne`, which `@tessere/manifest` and `@tessere/dsl` check.

The `OpenApiListener`'s handlers take no validators: its manifest's `Handler` declares none.

### Listeners built on the HTTP listener

A listener of another component can run an `HttpListener`, as the [OpenAPI listener](../listener-openapi/SPEC.md) does, and change it in code, through what the [OpenAPI listener's proposal](../../../docs/proposals/openapi-listener.md) adds; a script's `HttpListener` has none of it, and the manifest doesn't change. Until the proposal is accepted, this describes what is implemented:

- **A route's check.** A `Route` can be given an `IRouteCheck` ([src/Http.ts](src/Http.ts)), which runs after `request.received` and before the route's handlers. It gives the request to go on with, which becomes `request`; or refuses it with a status and its errors, which is answered with the response for that status, with the errors as `errors` in the execution's values, and reported as `request.rejected` with the reason `validation`; or says that nothing implements the route, which is answered with 501 and reported as `request.unmatched`. Its `checkResponse`, if it has one, is given each response of a handler's responder, or of a listener-level responder that replaces one of the listener's own, before it is sent, but not a response sent as a stream: a response it refuses is answered with 500, which isn't checked, and the request ends with an outcome of its own, `response.invalid`, with the responder, the status the response had, and its problems. A route can also give what every event that names it says of it, in place of `route`.
- **Options**, the constructor's last argument: the listener's name in its log messages and errors; more responses it gives itself, by the ids that replace them, such as `not-implemented` for 501; the errors of a refused request in the body of the response it gives itself, as `{ message, errors }`; `errors` in every execution's values, undefined unless a route's check refused the request, so that the expressions of a listener whose manifest puts it in scope can always read it; bodies of every media type, JSON for those that say they are JSON, so that a route's check answers those it doesn't take; and the message of the 400 it gives a body it can't read, such as JSON that isn't valid, in place of `Bad Request`, which it then always gives itself, without a `bad-request` responder replacing it.
- **`HttpResponder.getStatusCode()`** gives the status a responder sets, so that a listener can read, when the service starts, the statuses its routes can give.

### Handling one request for a test

- **LHTTP-020** (MUST) The listener MUST implement `IInjectable` (CORE-048): `inject` MUST handle one request through the same routes, hooks, parsers and limits as a request it receives, without listening on a port and without keeping a server, and MUST give the response's status, headers and body, parsed when it is JSON. Its manifest MUST declare the request and the reply as `inject` (CORE-016), so that a test's request is checked against it (TEST-007).

### Logging

- **LHTTP-010** (MUST) The listener MUST log only through the injected `ILogger` (CORE-005), to the system stream, and MUST NOT let its HTTP server log on its own. Every log event MUST name the listener, and the route where there is one.

## 4. Debugging

The listener reports its debug points (CORE-011, DBG-011) through its handle, `$debug`, as [section 5 of the core SPEC](../../core/SPEC.md#5-debugging) describes. Each request a route takes runs in a frame of its own, `Route(id)`, at the route, the first of its execution, whose thread is named after the request, as `GET /greet/Ada`. A workflow or an agent that a handler calls runs in the same execution, so its frames are held by the route's. A request that matches no route has no frame.

| Point     | At                                                                                                                                                                                                    | Exposes                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `event`   | The route, once a route takes the request, and its check, if it has one ([Listeners built on the HTTP listener](#listeners-built-on-the-http-listener)), accepts it                                   | `request`, as the handlers read it                                                                    |
| `call`    | The handler's `Workflow` or `Agent`, once its parameters are mapped, before it is called                                                                                                              | What the call's expressions read, as `request`, and its `params`                                      |
| `reply`   | The responder that answers, or the route for a response of the listener's own, before it is sent                                                                                                      | What the responder's expressions read, such as `request`, `workflow` and `errors`, and the `response` |
| `failure` | Where a failure of the script is first reported: a handler's `store`; a call's mapping or `override`, or its parameters that what it calls rejects (LSN-009); a validator's condition; or a responder | What the definition's expressions read, the `params` that were rejected, and the `error`              |

- **Breakpoints** go on routes, the calls of handlers and responders (`BREAKPOINT_KINDS`), whose types take `$source`. A breakpoint on a route pauses at its event, and at the reply of a response of the listener's own; one on a responder, at the reply it gives.
- **Listeners built on this one,** such as the OpenAPI listener, report the same points, at their own definitions, once they give it their handle. A request that a route's check refuses, or that nothing implements, has no event point: the reply exposes it as it came, with the check's `errors`.
- **While a request is paused,** the listener goes on answering the others, and its client goes on waiting for the reply, with the timeouts of its own, which the debugger doesn't stop. A client that gives up sees its connection close, and the request goes on until it is answered, as it would after a slow workflow.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

- **A request** is handled in a server span, from when it arrived, Fastify's `onRequest`, until its response has ended, a stream's included. It is named for its route, `POST /orders/{orderId}`, as the script writes the path, or for its method alone when it matches none. It continues the trace of the request's `traceparent` and `tracestate` headers, if they give one. Its attributes are `http.request.method`, `http.route`, `url.path` (without the query string), `url.scheme`, `server.port`, `tessere.session.id`, `tessere.route.id`, `tessere.operation.id` for a listener built on this one that gives it, `http.response.status_code`, and `tessere.handler.id` for the handler that answered, if it has an id. A response of 500 and above fails the span, with the status as `error.type`; one of 400 to 499 doesn't, since the fault is the client's. A stream whose client went away has `tessere.outcome`, `cancelled`. Everything the execution does runs in the span, its events included, so its workflows' spans are its children. The client's address and the request's headers and body are never on it.
- **`http.server.request.duration`**, a histogram of the duration of each request, with `http.request.method`, `http.route`, `http.response.status_code`, `url.scheme`, `tessere.component.id`, and `error.type` for a 5xx.
- **`http.server.active_requests`**, an up-down counter of the requests in progress, with `http.request.method` and `url.scheme`.

## Status

`HttpListener`, `Route`, `Handler`, `WorkflowCall`, `HttpResponder` and `EventStream` implement LHTTP-001 to LHTTP-019, apart from the withdrawn LHTTP-007, on [Fastify](https://fastify.dev). `Validator` and `ValidatorResponder` implement the validators of [the section above](#validators), a draft, with `checkPart` ([src/Parts.ts](src/Parts.ts)) for the shape of a part; they are tested with stand-in workflows over real HTTP, and end to end in `packages/qa`. They are tested with stand-in workflows and executions over real HTTP, and the runtime runs them end to end for [examples/hello](../../../examples/hello/index.tess), and with a stream for the chat page of [examples/hello-agent](../../../examples/hello-agent/index.tess). Not yet done:

`HttpListener.inject` (LHTTP-020) builds the same Fastify server as `start`, without listening and without keeping it, and sends the request with Fastify's `inject`.

- Conditions of reused responders at the place they are reused ([OQ-25](../../../SPEC.md#oq-25-conditions-of-reused-responders)).
- Distinct responses for workflow outcomes ([OQ-12](../../../SPEC.md#oq-12-workflow-outcomes-and-errors)) and replying before a workflow finishes (RSP-003).

The extensions for listeners built on this one, in [the section above](#listeners-built-on-the-http-listener), are implemented and tested, and the OpenAPI listener uses them.

In debug mode, the listener reports the points of [section 4](#4-debugging), which `HttpListener.test.ts` checks with Core's `RecordingDebugger`: a request's frame, named after its route and on a thread named after the request, its event, call and reply, the reply at the route or at the responder that replaces the listener's own, failures at the definition where they are written, no frame for a request no route takes, a request paused while others are answered, and nothing built for points while the service isn't debugged. The OpenAPI listener gives it its handle, and its routes' places, and its tests check the event after a route's check, and a request the check refuses.
