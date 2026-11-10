# @tessere/config specification

This document specifies the configuration component in detail. It is part of the Tessere specification: read [section 4.5 of the top-level SPEC.md](../../../SPEC.md#45-configuration-and-secrets) first, which holds the requirements on configuration and secrets. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The configuration component will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: how placeholders are resolved when the service starts (DSL-052), how instantiation expressions see the configuration, and how secrets are kept out of logs (FW-007, NFR-002).

## 3. Debugging

To be specified: how the component implements the debug points of the Core interfaces it implements (CORE-011, DBG-011).

## Status

`Config` holds the project's global config, as the framework evaluated it, top to bottom (DSL-099).
