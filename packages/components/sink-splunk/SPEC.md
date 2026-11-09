# @tessere/sink-splunk specification

This document specifies the Splunk log sink in detail. It is part of the Tessere specification: read the [logger SPEC](../logger/SPEC.md) first, which describes log records and what every sink must do. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The Splunk sink will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: delivering records to a Splunk HTTP Event Collector. A sink that delivers over a network should keep the records of a failed batch and send them again within a limit (LOG-011).

## 3. Debugging

To be specified: how the component implements the debug points of the Core interfaces it implements (CORE-011, DBG-011).

## Status

`src/` contains placeholder classes for the types in the manifest: `SplunkSink`.
