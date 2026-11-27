# @tessere/connector-http specification

This document specifies the HTTP connector in detail. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The HTTP connector will be specified here as it is designed.

## 1. Operations

To be specified: the requests the connector can make, its request and response types (CORE-007), and its configuration. The type it provides to scripts, `HttpConnector`, is declared in its draft [manifest.yaml](manifest.yaml) (CORE-016).

## 2. Debugging

To be specified: how the connector implements the debug points of the Core connector interface, before and after each call (CORE-011, DBG-011).

## Status

`HttpConnector` makes HTTP calls with `fetch`, within its `timeout`, in milliseconds (NFR-014), retrying calls that fail for idempotent methods as its `retryCount` and `retryDelay`, also in milliseconds, say, and emits the events of the [logger SPEC, section 6.4](../logger/SPEC.md#64-events-of-the-standard-components). It sends a request's body as JSON for a JSON content type, `application/json` or a `+json` type, and for a body that is not text when the request gives no content type, which it then sets to `application/json`; as a form for `application/x-www-form-urlencoded`; and otherwise as it is, which must be text. A request that can't be built, such as a body that doesn't fit its content type, fails without being tried again. It parses a response body whose content type is JSON. Every setting of its `Config` may be an expression evaluated at instantiation. The rest of this document is still to be specified. Its manifest declares the request a `ConnectorStep` gives it in `options`: `method` and `path`, both required, `query`, `headers` and `body`, each value an expression or a literal, which `tessere validate` checks, as [the draft proposal for the Postgres connector](../../../docs/proposals/postgres.md) proposes.

Its manifest declares its `response`, which a test's mock of it is checked against ([the draft proposal for testing scripts](../../../docs/proposals/testing.md)).

A connector of another component can call through an `HttpConnector`, as the OpenAPI connector does ([connector-openapi SPEC](../connector-openapi/SPEC.md)). `do` takes, beside the request, what such a connector adds to a call, in code only, so its manifest and its scripts don't change: keys and values for the URL's query, in order, of which a key may repeat; the path its events report in place of the request's, such as one with the names of its parameters; and more data for those events, such as the operation. The `url` of an event never holds a query string, also when a request writes one in its `path`.
