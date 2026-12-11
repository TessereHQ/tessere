# @tessere/connector-openapi specification

This document specifies the OpenAPI connector. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the proposal](../../../docs/proposals/openapi-connector.md), a draft. Its requirements get ids, under the prefix `COAPI-`, when it is accepted; until then, this document describes what is implemented.

## 1. Operations

The type `OpenApiConnector` is declared in [manifest.yaml](manifest.yaml) (CORE-016), constructed as `(id, description, Config, $events)`, then `checkDocument()`. Its request, its errors and its events are described in the [Reference](../../../docs/reference.md#openapiconnector). It calls through an `HttpConnector` of `@tessere/connector-http`, whose part of its `Config`, response and events its manifest copies; [src/Manifest.test.ts](src/Manifest.test.ts) compares them.

## 2. Debugging

The connector reports no debug points of its own (DBG-011): its calls are reported by the code that makes them, a workflow's `ConnectorStep` (WF-040) and an agent's tools, as [section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging) gives connectors, so that it has them without code of its own. Each call runs in a frame named after the connector as scripts write it, such as `OpenApiConnector(orders)`, which its `getType()` gives, with a point before the operation, `call`, exposing the `request`, and one after it, `response`, exposing the `response`, or the `error` of a call that failed. A script's `OpenApiConnector`, of kind `connector`, takes no breakpoint: one on the step that calls it pauses before the step, and step into goes to the call. The connector masks nothing in what the points expose, since its manifest marks nothing `sensitive` (WF-024); the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002).

While an execution is paused at one of these points, the connector is not in the middle of an operation for it, since the points come before and after one: the other executions call the API as usual. The `HttpConnector` it calls through has no frame of its own: its call is the OpenAPI connector's.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

Its calls are made by the HTTP connector it calls through, which it gives its own handle ([connector-http SPEC](../connector-http/SPEC.md#telemetry)). Each attempt's span is named for the operation's method and path as the document writes it, `GET /stock/{item}`, which is also its `url.template`, and has `tessere.operation.id`, the operation's operationId, for one that has one.

## Status

Implemented, and tested against a server of the tests' own, and end to end in `packages/qa` against an `OpenApiListener` of the same document: operations named by `operationId` or by method and path, parameters written by their style and checked as a server reads them, bodies of JSON, text and forms, and the errors and events of a request that isn't sent. Not yet done, as section 12 of the proposal lists: checking responses, a document from a URL or in several files, the document's `security` and `servers`, bodies other than JSON, text and forms, and checking an operation's name before its step runs.
