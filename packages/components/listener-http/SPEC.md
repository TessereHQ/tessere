# @tessere/listener-http specification

This document specifies the HTTP listener in detail. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016):

| Script type          | Export          | Kind        | Constructed as                                                 |
| -------------------- | --------------- | ----------- | -------------------------------------------------------------- |
| `HttpListener`       | `HttpListener`  | `listener`  | `(id, description, Config, @Logger)`, then `setRoutes(Routes)` |
| `HttpListener/Route` | `Route`         | `route`     | `(id, method, path, Validators, Handler, Responders)`          |
| `HttpResponder`      | `HttpResponder` | `responder` | `(id, condition, statusCode, headers, body)`                   |

`HttpResponder` is a top-level type, so that other HTTP-based listeners can use it. `condition`, `headers` and `body` are run-time values, so each arrives as one `IResolver` (CORE-037).

## 2. Contracts

Core defines no interfaces for routes, handlers, validators or responders (CORE-019). The listener declares the ones it needs in [src/Http.ts](src/Http.ts):

- **`IHandler`**: `getWorkflowId()`, and `getParams(context)`, which maps a request to the workflow's parameters. `Handler` from `@tessere/project` implements it.
- **`IValidator`**: `validate(body)`, which resolves to whether the request may go on.
- **`IHttpResponder`**: `matches(context)` and `respond(context)`, which produces an `HttpResponse`: a status code, headers and a body. `HttpResponder` implements it.

## 3. Behavior

### Starting and stopping

- **LHTTP-001** (MUST) `start(workflowResolver, config)` MUST resolve once the listener accepts requests on its `host` and `port`. If it cannot listen, it MUST reject with an error that names the listener and the address, and MUST NOT end the process. Starting a listener that is already started MUST be rejected.
- **LHTTP-009** (MUST) `stop()` MUST stop accepting requests and let requests in flight finish (LSN-002). After `drainTimeout` milliseconds (default 10000, NFR-014), it MUST close the connections still open, log a warning, and resolve.

### Routes

- **LHTTP-002** (MUST) A route's `path` MUST start with `/`. A path parameter MUST be written in braces, as in `/orders/{orderId}`, with a name of letters, digits and `_` that does not start with a digit. A parameter MAY share a segment with text, as in `/files/{name}.{ext}`, but two parameters MUST NOT be adjacent, and a name MUST NOT appear twice. All other characters, including `:`, MUST match literally, and `*` MUST NOT be used. An invalid path MUST be an error when the route is constructed.
- **LHTTP-003** (MUST) Two routes of a listener with the same method and path MUST make `start` reject.

### Handling a request

- **LHTTP-004** (MUST) A request that matches a route MUST be described to expressions as `request`, an object with:

  | Key       | Contents                                                                                                   |
  | --------- | ---------------------------------------------------------------------------------------------------------- |
  | `method`  | The method, in upper case.                                                                                 |
  | `path`    | The path as requested, without the query string.                                                           |
  | `params`  | The path parameters, by name, decoded.                                                                     |
  | `query`   | The query parameters, by name: a string, or a list of strings if repeated.                                 |
  | `headers` | The headers, by lower-case name: a string, or a list of strings if repeated.                               |
  | `body`    | The parsed body: a JSON value for `application/json`, a string for `text/plain`, or `null` without a body. |

- **LHTTP-005** (MUST) The listener MUST handle a request in this order, and stop at the first step that replies:
  1. Call each validator in order with `request.body` (LHTTP-007).
  2. Map the request to workflow parameters through the route's handler, with `config` and `request` in the context (LSN-008).
  3. Start the handler's workflow with those parameters, through the `WorkflowResolver`, and wait for its result.
  4. Try the route's responders in order, with `config`, `request` and `result` in the context, and reply with the first that matches.

  The context MUST hold those names and no others (DSL-103).

- **LHTTP-006** (MUST) When a request cannot be answered by a responder, the listener MUST reply with one of these responses. Its body MUST be `{ "message": <the status's reason phrase> }`, and MUST NOT contain details of the failure, which are logged instead (RSP-002):

  | Status | When                                                                                                                                                     | Logged as |
  | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
  | 404    | No route matches the method and path (LSN-004).                                                                                                          | info      |
  | 400    | A validator rejects the request, the handler cannot map it to parameters, or the workflow rejects the parameters with a `WorkflowParamsError` (LSN-009). | info      |
  | 400    | The body cannot be parsed, such as invalid JSON. Other 4xx errors of the HTTP server keep their own status, such as 415 for an unsupported content type. | info      |
  | 500    | The workflow fails, or a responder fails.                                                                                                                | error     |
  | 500    | No responder matches the result.                                                                                                                         | warning   |

- **LHTTP-007** (MUST) A validator that resolves to `false` MUST make the listener reply `400` without starting the workflow.
- **LHTTP-008** (MUST) An `HttpResponder` MUST match when it has no `condition`, or when its `condition` produces a truthy value. Its response MUST have its `statusCode` (default 200), the headers its `headers` produce, and the body its `body` produces. `headers` MUST produce an object whose values are strings, numbers or booleans, sent as strings; anything else MUST make the responder fail. A body that is an object, a list, a number, a boolean or `null` MUST be sent as JSON, a string as text, and no body as an empty response.

### Logging

- **LHTTP-010** (MUST) The listener MUST log only through the injected `ILogger` (CORE-005), to the system stream, and MUST NOT let its HTTP server log on its own. Every log event MUST name the listener, and the route where there is one.

## 4. Debugging

To be specified: how the component implements the debug points of the listener interface (CORE-011, DBG-011).

## Status

`HttpListener`, `Route` and `HttpResponder` implement LHTTP-001 to LHTTP-010 on [Fastify](https://fastify.dev). They are tested with stand-in handlers, validators and workflows over real HTTP, and the runtime runs them end to end for [examples/hello](../../../examples/hello/index.tess). Not yet done:

- Validators are called, but `JsonSchemaValidator` accepts every request.
- Correlation ids (LSN-007), tracing (OBS-003) and metrics (OBS-004). Each request that matches a route runs in a session of its own, whose id is in its log context and in its records as `session.id`, and the listener emits the events of the [logger SPEC, section 6.4](../logger/SPEC.md#64-events-of-the-standard-components).
- Debug points (CORE-011).
- Distinct responses for workflow outcomes ([OQ-12](../../../SPEC.md#oq-12-workflow-outcomes-and-errors)) and replying before a workflow finishes (RSP-003).
