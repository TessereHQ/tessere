# Components specification

This document holds the rules that apply to every component. It is part of the Tessere specification: read [section 3 of the top-level SPEC.md](../../SPEC.md#3-components) first, which explains what a component is and holds the requirements every component must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

Each folder here is a separately published package named `@tessere/<folder>`. A component that provides types for the service wiring MUST publish a component manifest, `manifest.yaml` at the package root (CORE-016, see the [manifest SPEC](manifest/SPEC.md)). The DSL, CLI, console, manifest and expression engine components provide no types, so they have none. Each component MUST have its own `SPEC.md` (NFR-011) with its details, including how it implements the requirements of the Core interfaces such as debugging (DBG-011), and its status. See [workflow/SPEC.md](workflow/SPEC.md) for an example.

## Naming

Components that implement a kind of integration are named `<kind>-<type>`. The kind comes first, so related components sort together.

| Kind       | Pattern             | Examples                                       |
| ---------- | ------------------- | ---------------------------------------------- |
| Connector  | `connector-<type>`  | `connector-http`, `connector-kafka`            |
| Listener   | `listener-<type>`   | `listener-http`, `listener-kafka`              |
| Workflow   | `workflow-<type>`   | `workflow-temporal`                            |
| Validator  | `validator-<type>`  | `validator-jsonschema`                         |
| Sink       | `sink-<type>`       | `sink-console`, `sink-otel`                    |
| Expression | `expression-<type>` | `expression-javascript`, `expression-mustache` |

Other components use a single descriptive name. The standard workflow implementation is `workflow`; the DSL and the CLI are `dsl` and `cli`; the root of a script is provided by `project`, and its global configuration by `config`; the logger, which delivers log records to sinks, is `logger`; and the package that reads component manifests is `manifest`. The interfaces and types shared by components and the framework live in [`@tessere/core`](../core), outside this folder.
