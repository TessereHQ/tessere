# @tessere/project specification

This document specifies the project component in detail. It is part of the Tessere specification: read [section 5.1 of the top-level SPEC.md](../../../SPEC.md#51-the-runtime-package) first, which describes how a service is started from a script. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The project component will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: how a project instantiates its components through the service locator and starts and stops its listeners ([OQ-17](../../../SPEC.md#oq-17-the-runtime-engine)), and how a `Handler` starts a workflow with its mapped parameters (LSN-008).

## 3. Debugging

To be specified: how the component implements the debug points of the Core interfaces it implements (CORE-011, DBG-011).

## Status

`Project` holds the components of a script and its global config, and implements `IProject` (CORE-038); the framework runs it. It holds its `Logger`, a component child of kind `logger` provided by `@tessere/logger`, which configures the app log, with its own sinks, when it is built (LOG-028). `Handler` maps an event to a workflow's parameters through one resolver for its `params`, and meets the handler contract of `@tessere/listener-http`.
