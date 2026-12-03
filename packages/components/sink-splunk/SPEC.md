# @tessere/sink-splunk specification

This document specifies the Splunk log sink in detail. It is part of the Tessere specification: read the [logger SPEC](../logger/SPEC.md) first, which describes log records and what every sink must do. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The Splunk sink will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: delivering records to a Splunk HTTP Event Collector. As a sink that delivers over a network, it keeps the records of a failed batch and sends them again, within the limit of LOG-011, dropping beyond it as LOG-036 says; it sends batches of its own, no larger than its collector accepts (LOG-038); and it gives the logger its `stats` (LOG-037), so that the logger reports what it drops.

## 3. Debugging

To be specified: how the component implements the debug points of the Core interfaces it implements (CORE-011, DBG-011).

## Status

`src/` contains placeholder classes for the types in the manifest: `SplunkSink`.
