# @tessere/core specification

This document specifies `@tessere/core` in detail. It is part of the Tessere specification: read [section 2 of the top-level SPEC.md](../../SPEC.md#2-core) first, which explains Core's role and the rules that apply to it. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a skeleton. The interfaces will be specified here as they are designed.

## 1. Component contract

Every component exposes an id, a description, a type and its configuration (CORE-001), as `IConnector` and `IListener` already do through `getId()`, `getDescription()`, `getType()` and `getConfig()`. Configuration is a `Config`, currently `Record<string, unknown>`. How a component type publishes its configuration schema (CORE-006) is to be specified.

## 2. Workflow contract

The workflow contract defines the concepts every workflow implementation works with:

- **`IWorkflow`**: a workflow with an id, a description, its parameter and result declarations, and its steps.
- **`IStep`**: one unit of work, with an id, a description and a type.
- **`IState`**: the tree of values an execution builds up: the parameters, and each step's output under that step's id. A step inside a nested structure reads the enclosing state through a `RootStateResolver`.
- **`WorkflowResolver`**: the function the framework gives a listener at start-up. Given a workflow id and parameters, it runs the workflow and returns its result (CORE-009).

Core defines what these are, not how they run. Execution semantics, step types, error handling and durability are specified by the workflow component ([packages/components/workflow/SPEC.md](../components/workflow/SPEC.md)).

## 3. Listener and connector contracts

- **`IListener`** is started with a `WorkflowResolver` and stopped with `stop()`. Between the two, it receives events and starts workflows, as described in the [request flow](../../SPEC.md#23-request-flow).
- **`IConnector`** performs one operation against another system per `do(request)` call and returns a response.

Requirements:

- **CORE-007** (SHOULD) Request and response types for connectors SHOULD be specific to each connector type rather than `unknown`, while still being usable through the generic `IConnector` contract.

## 4. Errors and logging

- **CORE-004** (MUST) Errors raised by components for expected failure cases MUST extend `DomainError`, carry a stable machine-readable code, and be distinguishable from programming errors so that workflows can handle them (WF-030).
- **CORE-005** (MUST) Components MUST log through `ILogger`, never directly to the console. Expensive log events SHOULD be passed as a `LogFactory` so they are built only when the level is enabled.

## 5. Debugging

To be specified. Each interface above will state its debug points and what it exposes at each, as set out in CORE-011; for v1 these may be shaped around VS Code debugging. Whether Core also provides abstract base classes that implement them (CORE-014) is open ([OQ-13](../../SPEC.md#oq-13-shared-abstractions-and-base-classes-in-core)).

## 6. Shared abstractions

To be specified. Which shared abstractions or base classes Core provides (CORE-013), starting with telemetry, is open ([OQ-13](../../SPEC.md#oq-13-shared-abstractions-and-base-classes-in-core)).

## Status

The interfaces in `src/` are drafts: `IConnector`, `IListener`, `IWorkflow`, `IStep`, `IState`, `IResolver`, `IResponder`, `ILogger`, `LogLevel`, `DomainError`, `Snapshot`, `RootStateResolver` and `WorkflowResolver`. Gaps and inconsistencies against the specification:

- A workflow's input is an untyped `WorkflowRequest`, and `WorkflowResolver` and `IWorkflow.getState` return the execution's `IState`. There is no declaration of workflow parameters or a workflow result (CORE-009, CORE-010).
- `Snapshot` and `IState.hydrate` are durability concepts, which CORE-012 places in the workflow component rather than Core.
- `ResponderType.HTTP` is a protocol-specific enum in Core (CORE-012). `IResponder` also uses properties (`id`, `description`, `type`) while the other contracts use getters (CORE-001).
- `IListener.getDescription()` returns `string | undefined`, while `IConnector` and `IStep` return `string`.
- `ConnectorRequest` and `ConnectorResponse` are `unknown` (CORE-007).
- `IResolver.resolve(context, util)` takes untyped arguments; its role will depend on the expression language ([OQ-2](../../SPEC.md#oq-2-expression-language)).
- There is no interface yet for routes, configuration schemas (CORE-006), step types as components (WF-012), debug points (CORE-011) or shared abstractions and base classes (CORE-013, CORE-014).
