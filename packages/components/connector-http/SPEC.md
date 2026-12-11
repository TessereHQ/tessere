# @tessere/connector-http specification

This document specifies the HTTP connector in detail. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The HTTP connector will be specified here as it is designed.

## 1. Operations

To be specified: the requests the connector can make, its request and response types (CORE-007), and its configuration. The type it provides to scripts, `HttpConnector`, is declared in its draft [manifest.yaml](manifest.yaml) (CORE-016).

## 2. Debugging

The connector reports no debug points of its own (DBG-011): its calls are reported by the code that makes them, a workflow's `ConnectorStep` (WF-040) and an agent's tools, as [section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging) gives connectors, so that it has them without code of its own. Each call runs in a frame named after the connector as scripts write it, such as `HttpConnector(orders)`, which its `getType()` gives, with a point before the operation, `call`, exposing the `request`, and one after it, `response`, exposing the `response`, or the `error` of a call that failed. A script's `HttpConnector`, of kind `connector`, takes no breakpoint: one on the step that calls it pauses before the step, and step into goes to the call. The connector masks nothing in what the points expose, since its manifest marks nothing `sensitive` (WF-024); the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002).

While an execution is paused at one of these points, the connector is not in the middle of an operation for it, since the points come before and after one: the other executions call through it as usual.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

- **Each attempt** of a call is in a client span of its own, as OpenTelemetry's HTTP conventions ask, named for its method, `GET`, or for the method and the path's template when a connector built on this one gives it, `GET /stock/{item}`. Its attributes are `http.request.method`, `server.address`, `server.port`, `url.full` (as the events give the URL, without the query string), `url.template`, `http.request.resend_count` for a retry, `http.response.status_code`, and those a connector built on this one gives (`HttpCallOptions.spanAttributes`). The trace context of the span, `traceparent` and `tracestate`, goes in the attempt's headers. A status of 400 and above fails the span, with the status as `error.type`, and so does an attempt that gets no response, with the error's.
- **`http.client.request.duration`**, a histogram of the duration of each attempt, with `http.request.method`, `server.address`, `server.port`, `http.response.status_code`, `error.type` and `tessere.component.id`.

## Status

`HttpConnector` makes HTTP calls with `fetch`, within its `timeout`, in milliseconds (NFR-014), retrying calls that fail for idempotent methods as its `retryCount` and `retryDelay`, also in milliseconds, say, and emits the events of the [logger SPEC, section 6.4](../logger/SPEC.md#64-events-of-the-standard-components). It sends a request's body as JSON for a JSON content type, `application/json` or a `+json` type, and for a body that is not text when the request gives no content type, which it then sets to `application/json`; as a form for `application/x-www-form-urlencoded`; and otherwise as it is, which must be text. A request that can't be built, such as a body that doesn't fit its content type, fails without being tried again. It parses a response body whose content type is JSON. Every setting of its `Config` may be an expression evaluated at instantiation. The rest of this document is still to be specified. Its manifest declares the request a `ConnectorStep` gives it in `options`: `method` and `path`, both required, `query`, `headers` and `body`, each value an expression or a literal, which `tessere validate` checks (CONN-008).

Its manifest declares its `response`, which a test's mock of it is checked against (TEST-009).

A connector of another component can call through an `HttpConnector`, as the OpenAPI connector does ([connector-openapi SPEC](../connector-openapi/SPEC.md)). `do` takes, beside the request, what such a connector adds to a call, in code only, so its manifest and its scripts don't change: keys and values for the URL's query, in order, of which a key may repeat; the path its events report in place of the request's, such as one with the names of its parameters; more data for those events, such as the operation; and whether the call is safe to repeat, in place of what its method says, such as a GraphQL query, which is sent with `POST`, as the GraphQL connector says ([connector-graphql SPEC](../connector-graphql/SPEC.md)). The `url` of an event never holds a query string, also when a request writes one in its `path`.
