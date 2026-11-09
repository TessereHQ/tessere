# @tessere/sink-console specification

This document specifies the console log sink in detail. It is part of the Tessere specification: read the [logger SPEC](../logger/SPEC.md) first, which describes log records and what every sink must do. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The console sink will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: the `json` and `pretty` formats, and writing to standard output or standard error. Standard output is the container convention for a running service; commands whose standard output carries results write their logs to standard error (CLI-008). Writing to the console does not fail in a way worth retrying, so the console sink does not retry (LOG-011).

## 3. Debugging

To be specified: how the component implements the debug points of the Core interfaces it implements (CORE-011, DBG-011).

## Status

`src/` contains placeholder classes for the types in the manifest: `ConsoleSink`.
