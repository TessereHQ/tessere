# @tessere/connector-http specification

This document specifies the HTTP connector in detail. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The HTTP connector will be specified here as it is designed.

## 1. Operations

To be specified: the requests the connector can make, its request and response types (CORE-007), and its configuration. The type it provides to scripts, `HttpConnector`, is declared in its draft [manifest.yaml](manifest.yaml) (CORE-016).

## 2. Debugging

To be specified: how the connector implements the debug points of the Core connector interface, before and after each call (CORE-011, DBG-011).

## Status

`HttpConnector` makes HTTP calls with `fetch`, retrying idempotent methods as its `retryCount` and `retryDelay` say, and emits the events of the [logger SPEC, section 6.4](../logger/SPEC.md#64-events-of-the-standard-components). The rest of this document is still to be specified.
