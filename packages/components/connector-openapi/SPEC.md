# @tessere/connector-openapi specification

This document specifies the OpenAPI connector. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the proposal](../../../docs/proposals/openapi-connector.md), a draft. Its requirements get ids, under the prefix `COAPI-`, when it is accepted; until then, this document describes what is implemented.

## 1. Operations

The type `OpenApiConnector` is declared in [manifest.yaml](manifest.yaml) (CORE-016), constructed as `(id, description, Config, $events)`, then `checkDocument()`. Its request, its errors and its events are described in the [Reference](../../../docs/reference.md#openapiconnector). It calls through an `HttpConnector` of `@tessere/connector-http`, whose part of its `Config`, response and events its manifest copies; [src/Manifest.test.ts](src/Manifest.test.ts) compares them.

## 2. Debugging

To be specified: how the component implements the debug points of the connector interface (CORE-011, DBG-011).

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

Its calls are made by the HTTP connector it calls through, which it gives its own handle ([connector-http SPEC](../connector-http/SPEC.md#telemetry)). Each attempt's span is named for the operation's method and path as the document writes it, `GET /stock/{item}`, which is also its `url.template`, and has `tessere.operation.id`, the operation's operationId, for one that has one.

## Status

Implemented, and tested against a server of the tests' own, and end to end in `packages/qa` against an `OpenApiListener` of the same document: operations named by `operationId` or by method and path, parameters written by their style and checked as a server reads them, bodies of JSON, text and forms, and the errors and events of a request that isn't sent. Not yet done, as section 12 of the proposal lists: checking responses, a document from a URL or in several files, the document's `security` and `servers`, bodies other than JSON, text and forms, and checking an operation's name before its step runs.
