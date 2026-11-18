# @tessere/listener-http specification

This document specifies the HTTP listener in detail. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016):

| Script type                     | Export          | Kind        | Constructed as                                                                                                |
| ------------------------------- | --------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| `HttpListener`                  | `HttpListener`  | `listener`  | `(id, description, Config, Session, @Logger, $events)`, then `setResponders(Responders)`, `setRoutes(Routes)` |
| `HttpListener/Route`            | `Route`         | `route`     | `(id, method, path, Handlers)`                                                                                |
| `HttpListener/Handler`          | `Handler`       | `handler`   | `(id, Workflow, Agent, store, Responders)`, with exactly one of `Workflow` and `Agent`                        |
| `HttpListener/Handler/Workflow` | `WorkflowCall`  | `call`      | `(id, params)`, with the id of the workflow it calls (DSL-107)                                                |
| `HttpListener/Handler/Agent`    | `AgentCall`     | `call`      | `(id, params)`, with the id of the agent it calls (DSL-107)                                                   |
| `HttpListener/Responder`        | `HttpResponder` | `responder` | `(id, condition, statusCode, headers, body)`                                                                  |
| `HttpResponder`                 | `HttpResponder` | `responder` | `(id, condition, statusCode, headers, body)`                                                                  |

Inside an `HttpListener`, `Handler` and `Responder` mean its own types, and `Workflow` and `Agent` inside a `Handler` mean the call of a workflow or an agent, not the definition itself. `HttpResponder` is a top-level type too, so that other HTTP-based listeners can use it. The listener's `Handlers` hold reusable handlers, which nothing runs unless a route refers to them, and its `Responders` hold responders that replace its built-in responses or are reusable; both collections require ids (DSL-109). `Session`, `store`, `params`, `condition`, `headers` and `body` are run-time values, so each arrives as one `IResolver` (CORE-037).

## 2. Contracts

Core defines no interfaces for routes, handlers or responders (CORE-019), and the framework does not run them: the listener does, with the `execute` and the `WorkflowResolver` of its `ListenerContext`. Its own types are classes of this package: `Route`, `Handler` and `WorkflowCall`. The responders it runs meet the interface in [src/Http.ts](src/Http.ts):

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

- **LHTTP-011** (MUST) The listener MUST handle each request in an execution of its own, which it starts with the `execute` of its `ListenerContext`, with the request as `request` (LSN-007, EXC-003): one that matches a route, one that matches none, and one the HTTP server rejects before a route handles it. Its `Session` block is the session mapping (EXC-004), which the framework evaluates in the execution with `config` and `request` in the context. If the framework reports that the mapping failed, or gave `id`, the listener MUST emit `session.unmapped`, with the error, in that execution, before anything else, and with the route only for a request that matches one. The listener MUST NOT take anything from a request for its session other than what the mapping gives, such as a correlation id of its own choosing.
- **LHTTP-005** (MUST) In its execution, the listener MUST answer a request that matches a route with the route's handlers (LHTTP-012). Every expression it evaluates, whether of a handler, a workflow call or a responder, MUST be given the execution's values: `config`, `request`, `session`, `workflow`, the result of the last workflow it ran, undefined before the first, `agent`, the result of the last agent it ran, and `vars` (EXC-002).
- **LHTTP-012** (MUST) The listener MUST run a route's handlers in order. For each, it MUST:
  1. Map the parameters of its workflow call (LSN-008). If the mapping fails, it MUST reply with its 400.
  2. Start the call's workflow with those parameters, through the `WorkflowResolver`, and wait for its result. If the workflow rejects its parameters with a `WorkflowParamsError`, it MUST reply with its 400 (LSN-009), and if the workflow fails otherwise, with its 500, without trying the handler's responders.
  3. Set the result on the execution as `workflow`, or for a handler that calls an agent with `Agent(@id)`, as `agent`, replacing the last one. An agent is started like a workflow, through the `WorkflowResolver` (AGT-040); a failed agent is answered as a failed workflow, with the reason `agent`.
  4. Evaluate the handler's `store`, if it has one, and set `vars` to the values it held, with each value the store gives that is not undefined added or replaced. A store that fails, or does not give an object, MUST make it reply with its 500.
  5. Try the handler's responders in order, and reply with the first whose `condition` holds (LHTTP-008).

  If none of the handler's responders matches, it MUST go on with the next handler, and when no handler is left, reply with its 500.

- **LHTTP-013** (MUST) A route MAY refer to a listener-level handler with an alias, `Handler(@my-handler)` (DSL-106): it runs that handler, as if it were written there. A handler's responders MAY likewise include a listener-level responder, as `Responder(@my-responder)`. A listener-level handler that no route refers to never runs.

- **LHTTP-006** (MUST) When a request is not answered by a handler's responder, the listener MUST reply with one of these responses, its built-in responses. Unless a listener-level responder replaces it (LHTTP-015), its body MUST be `{ "message": <the status's reason phrase> }`, and MUST NOT contain details of the failure, which are logged instead (RSP-002):

  | Status | When                                                                                                                                                     | Logged as |
  | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
  | 404    | No route matches the path (LSN-004).                                                                                                                     | info      |
  | 405    | A route matches the path, with another method (LHTTP-014).                                                                                               | info      |
  | 400    | A handler cannot map the request to its workflow's parameters, or the workflow rejects them with a `WorkflowParamsError` (LSN-009).                      | info      |
  | 400    | The body cannot be parsed, such as invalid JSON. Other 4xx errors of the HTTP server keep their own status, such as 415 for an unsupported content type. | info      |
  | 500    | A workflow or a store fails, a responder fails, or no handler answers the request.                                                                       | error     |

- **LHTTP-007** _Withdrawn._ Previously required a route's validators to be called before its workflow. A route's handlers do that work now, each with a workflow that can reject the request (LHTTP-012).
- **LHTTP-014** (MUST) A request that matches no route, but whose path matches a route of another method, MUST be answered with 405, with an `Allow` header that lists the methods the path allows, and `HEAD` when it allows `GET`.
- **LHTTP-015** (MUST) A listener-level responder whose id is the reason phrase of a built-in response in kebab case MUST replace that response, with the execution's values in its context, when it has no `condition` or its condition holds: `bad-request` (400), `not-found` (404), `method-not-allowed` (405), `payload-too-large` (413), `unsupported-media-type` (415) and `internal-server-error` (500). Without a `statusCode` of its own, it MUST answer with the status of the response it replaces, and a 405 MUST keep its `Allow` header. A responder that replaces a response and fails MUST make the listener reply with its plain 500. The listener never sends 401, 403 or 406 itself, so a responder with such an id is only reused where a handler refers to it.
- **LHTTP-008** (MUST) An `HttpResponder` MUST match when it has no `condition`, or when its `condition` produces a truthy value. Its response MUST have its `statusCode`, else that of the response it replaces (LHTTP-015), else 200, the headers its `headers` produce, and the body its `body` produces. `headers` MUST produce an object whose values are strings, numbers or booleans, sent as strings; anything else MUST make the responder fail. A body that is an object, a list, a number, a boolean or `null` MUST be sent as JSON, a string as text, and no body as an empty response.

### Logging

- **LHTTP-010** (MUST) The listener MUST log only through the injected `ILogger` (CORE-005), to the system stream, and MUST NOT let its HTTP server log on its own. Every log event MUST name the listener, and the route where there is one.

## 4. Debugging

To be specified: how the component implements the debug points of the listener interface (CORE-011, DBG-011).

## Status

`HttpListener`, `Route`, `Handler`, `WorkflowCall` and `HttpResponder` implement LHTTP-001 to LHTTP-015, apart from the withdrawn LHTTP-007, on [Fastify](https://fastify.dev). They are tested with stand-in workflows and executions over real HTTP, and the runtime runs them end to end for [examples/hello](../../../examples/hello/index.tess). Not yet done:

- Conditions of reused responders at the place they are reused ([OQ-25](../../../SPEC.md#oq-25-conditions-of-reused-responders)).
- Tracing (OBS-003) and metrics (OBS-004). The listener emits the events of the [logger SPEC, section 6.4](../logger/SPEC.md#64-events-of-the-standard-components).
- Debug points (CORE-011).
- Distinct responses for workflow outcomes ([OQ-12](../../../SPEC.md#oq-12-workflow-outcomes-and-errors)) and replying before a workflow finishes (RSP-003).
