# @tessere/listener-postgres specification

This document specifies the PostgreSQL listener in detail. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The PostgreSQL listener will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: how events are received and matched to routes (LSN-003), how the parameter and result mappings are applied (LSN-008, RSP-001), and graceful shutdown (LSN-002). The listener is meant to start workflows on Postgres's notifications (`LISTEN` and `NOTIFY`), and could take its connection from a `PostgresConnector` (CPG-001), rather than a connection string of its own, as [the Postgres connector's proposal](../../../docs/proposals/postgres.md#15-open-questions) asks.

## 3. Debugging

To be specified: how the component implements the debug points of the Core interfaces it implements (CORE-011, DBG-011).

## Status

`src/` contains placeholder classes for the types in the manifest: `PostgresListener`, `PostgresRoute`.
