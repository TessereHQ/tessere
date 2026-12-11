# @tessere/service specification

This document specifies the service component in detail. It is part of the Tessere specification: read [section 4.8 of the top-level SPEC.md](../../../SPEC.md#48-the-runtime-engine) first, which describes how a service is started from a script. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The service component will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: how a service instantiates its components through the service locator and starts and stops its listeners ([OQ-17](../../../SPEC.md#oq-17-the-runtime-engine)), and how a `Handler` starts a workflow with its mapped parameters (LSN-008).

## 3. Debugging

The service reports no debug points (DBG-011): a script's `Service`, of kind `service`, is the root that holds its other definitions, and takes no part in an execution itself, so it takes no breakpoint ([section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging)). It starts and stops the listeners, whose events are where executions, and their frames, begin. The service's config is shown beside every point instead, as **Config** ([the config SPEC](../config/SPEC.md#3-debugging)).

## Status

`Service` holds the components of a script and its global config, and implements `IService` (CORE-038); the runtime runs it. Its collections, `Models`, `Connectors`, `Listeners`, `Workflows`, `Agents` and `Schemas`, are inline (DSL-126): a script writes their blocks directly in `Service`, in any order, and the service model gathers them under those names, by their kind. It holds its `Logger`, a component child of kind `logger` provided by `@tessere/logger`, which configures the app log, with its own sinks, when it is built (LOG-028). It holds its models, of kind `model`, in `Models`, and its agents, of kind `agent`, in `Agents`; `getWorkflow(id)` finds a workflow or an agent (CORE-038, AGT-001). `Handler` starts a workflow, `workflow = @id`, or an agent, `agent = @id`, exactly one of the two, and maps an event to its parameters through one resolver for its `params`.
