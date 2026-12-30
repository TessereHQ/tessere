# Tessere Specification Document

## About this document

This document holds Tessere's product requirements and technical specification. It is a living document: it starts incomplete and is refined through review.

- **Status:** Draft, 2026-11-03.
- **Structure:** section 1 gives the overview. Sections 2 to 5 each describe one layer of Tessere (System, Components, Runtime, Distributions), and each builds on the ones before it. Section 6 describes the VS Code extension, a pillar of its own, and section 7 the DSL and the agent skill that teaches it to coding agents. The appendices give a combined view of topics that touch several layers.
- **Specification documents:** this file is the top-level specification. It describes each layer only as far as needed to understand how the layers fit together. Each layer, each system package and each component has its own `SPEC.md` next to its code with the details:
  - [packages/system/core/SPEC.md](packages/system/core/SPEC.md): Core
  - [packages/system/dsl/SPEC.md](packages/system/dsl/SPEC.md): the DSL and the structure of scripts
  - [packages/system/manifest/SPEC.md](packages/system/manifest/SPEC.md): component manifests and the service wiring's format
  - [packages/system/cli/SPEC.md](packages/system/cli/SPEC.md): the CLI
  - [packages/components/SPEC.md](packages/components/SPEC.md): rules for all components
  - [packages/components/workflow/SPEC.md](packages/components/workflow/SPEC.md): the workflow component
  - [packages/components/connector-http/SPEC.md](packages/components/connector-http/SPEC.md): the HTTP connector
  - [packages/components/logger/SPEC.md](packages/components/logger/SPEC.md): logging, the logger component and log sinks
  - [packages/runtime/SPEC.md](packages/runtime/SPEC.md): the runtime and its runtime engine
  - [packages/distro/SPEC.md](packages/distro/SPEC.md): the base of every distribution: the `tessere` command of every distribution, with its `distro` commands, which set a distribution up and keep its service definition in step with its package
  - [packages/tessere/SPEC.md](packages/tessere/SPEC.md): the Standard Distribution, and its image
  - [packages/vscode/SPEC.md](packages/vscode/SPEC.md): the VS Code extension

  Every other system package and component also has a `SPEC.md` in its package folder, most of them skeletons for now. More will be added as layers and components are specified. When a detail is specified in a layer's `SPEC.md`, this file links to it rather than repeating it, so the two cannot drift apart.

- **SPEC.md and README.md:** `SPEC.md` files are written for the people and agents who build Tessere: precise, low-level, requirement-based. `README.md` files are written for end-users who use Tessere: focused on usage, in a more conversational and applicable style.
- **Requirement IDs:** each requirement has an ID made of a topic prefix and a number, such as `WF-001`. IDs are unique across all `SPEC.md` files, and each requirement lives in exactly one of them: in the document, and the section, of the layer it constrains. The prefix names the topic, not the location. IDs are never reused; a dropped requirement is marked _Withdrawn_ rather than deleted.
- **Keywords:** **MUST**, **SHOULD** and **MAY** are used as defined in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). A MUST is required for the requirement's phase to be complete; a SHOULD is expected unless there is a documented reason not to; a MAY is optional.
- **Requirement status:** every requirement is _Planned_ unless a _Status_ section says otherwise. Status is recorded in the layer's or component's `SPEC.md`; until a layer has one, its section in this file has a Status subsection.
- **Open questions:** unresolved decisions are listed in [Open questions](#9-open-questions) as `OQ-n`. Requirements that depend on one name it. Once a question is decided, its outcome becomes requirements and the question is marked _Resolved_.
- **Changing this document:** propose changes as a pull request against `SPEC.md`. Changes to MUST requirements need review from both the product side (BA/EA) and engineering.

## 1. Overview

### 1.1 Problem and vision

Most enterprise software is delivered through a series of handoffs. Business Analysts (BAs), Enterprise Architects (EAs) and Subject Matter Experts (SMEs) describe what is needed in the form of designs, documents and conversations, and software engineers translate that into code. Each handoff loses information. The result is friction, delays, defects and systems that drift from the intent of the people who have the best understanding of the business.

Tessere is a runtime for microservices that puts BAs, EAs and SMEs in the driver's seat. They describe service functionality in the **Tessere DSL**: what kind of events a service listens for, which workflow each events triggers, which systems to connect to and how data moves between them. A script can also describe a command-line app, whose commands run the same workflows and agents with what a command line gives them, and write their results to the terminal.

Software engineers remain essential, but their role changes. Instead of translating designs into application code, they build and maintain the **components** the DSL is composed from (connectors to databases, queues and APIs, listeners for incoming traffic) and assemble those components into **distributions**. They also support the domain experts, as they would on any team.

Tessere is a programming environment, even when its authors are not necessarily programmers. It must therefore offer a level of abstraction that they target audience expects: validation before deploy, clear errors, testing, debugging with breakpoints, and observability in production.

### 1.2 Personas and responsibilities

| Persona                     | Primary activities                                                                                                         | Works with                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Business Analyst (BA)       | Writes and maintains workflows in the DSL; defines inputs, outputs and business rules; tests and debugs scripts.           | DSL, CLI, VS Code extension     |
| Enterprise Architect (EA)   | Defines which systems a service integrates with and how; reviews scripts for architectural fit; chooses the distribution.  | DSL, distributions              |
| Subject Matter Expert (SME) | Describes and validates domain behavior; reads and reviews scripts; may author simpler workflows.                          | DSL, VS Code extension          |
| Software Engineer           | Builds components that implement `core` interfaces; supports DSL authors; may build services on the runtime directly.      | `core`, components, runtime     |
| Distribution Maintainer     | Selects components and writes the distribution's service definition; builds, versions and publishes its package and image. | `distro`, npm, Docker           |
| Platform / Operations       | Builds and runs service images; manages configuration, secrets, scaling and monitoring.                                    | Docker, orchestrator, telemetry |

One person may hold several of these roles. A small team may have a single engineer who is both component author and distribution maintainer.

### 1.3 Goals and non-goals

#### Goals

- **G1.** Let BAs, EAs and SMEs define, change, test and debug integration-centric microservices, and command-line apps that do the same work, without writing general-purpose code.
- **G2.** Make the DSL readable enough that a script can be reviewed by the domain experts who own the behavior, and precise enough that it executes without interpretation.
- **G3.** Offer a component model where engineers extend what the DSL can do by implementing interfaces from `@tessere/core`.
- **G4.** Package each service as a standard Docker image that runs anywhere containers run.
- **G5.** Support durable workflows that survive crashes and restarts, through a built-in backend or an existing durable execution platform such as Temporal.
- **G6.** Give DSL authors a debugging experience in VS Code comparable to stepping through code.
- **G7.** Ship a Standard Distribution that covers common enterprise integration needs out of the box.
- **G8.** Let software engineers use the runtime and components as a library in their own Node.js projects.

#### Non-goals

- **NG1. A plugin system.** The runtime does not load third-party code at run time. Extension happens by building an organization-specific distribution (see [5.4 Building a distribution](#54-building-a-distribution)).
- **NG2. A general-purpose programming language.** The DSL describes workflows and data mappings. Logic that does not fit belongs in a component.
- **NG3. A visual designer in the first releases.** A graphical editor may come later; the DSL is the source of truth either way.
- **NG4. Replacing durable execution platforms.** Tessere's built-in durable backend targets common needs; it has the ability to integrate with platforms such as Temporal rather than competing with them.
- **NG5. Front-end applications.** Tessere builds back-end services, and command-line apps that do back-end work: each command runs a workflow or an agent once, and writes its result, without an interface of its own beyond the command line.

### 1.4 Architecture at a glance

Tessere is built in four layers, each depending only on the layers below it, plus the VS Code extension, a pillar of its own. The System is what Tessere is: every distribution has it. Components are how Tessere is extended: each distribution chooses its own.

| Layer                 | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Section                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **System**            | The packages Tessere is built from, which every distribution has and no service definition names: `@tessere/core`, the interfaces and types that define how Tessere works (workflows, steps, listeners, connectors, errors, logging and debugging); the DSL, with the manifest reader and the schema language; and the CLI, with its console.                                                                                                                                      | [2. System](#2-system)                       |
| **Components**        | Implementations of the Core interfaces that extend Tessere, each published as its own package, which a distribution chooses in its service definition: the workflow engine, listeners, connectors, models, log sinks and expression engines.                                                                                                                                                                                                                                       | [3. Components](#3-components)               |
| **Runtime**           | What every distribution is built on, and Tessere from TypeScript and Node.js: the service locator and its service wiring, the service lifecycle, tool integration and the runtime engine. Anything a distribution can do with a script, a developer can do with the runtime, wired up in TypeScript instead of the DSL.                                                                                                                                                            | [4. Runtime](#4-runtime)                     |
| **Distributions**     | What users install and run: the runtime wired with a chosen set of components, with the `tessere` command and the tooling of `@tessere/distro`, which every distribution is built on. The Standard Distribution wires the standard components, and is published as the `@tessere/tessere` npm package, which provides the `tessere` command when installed globally as an NPM package, and as a Docker image built from that package. Custom distributions are built the same way. | [5. Distributions](#5-distributions)         |
| **VS Code extension** | The editor extension DSL authors use to write, validate and debug scripts. It is a client of a running service and of a distribution's exported service wiring, not part of the service.                                                                                                                                                                                                                                                                                           | [6. VS Code extension](#6-vs-code-extension) |

The **DSL** ([section 7](#7-dsl)) is the script that authors write. It is implemented by a system package, `@tessere/dsl`, and is typically used in context of a distribution ([2.5](#25-the-dsl-manifest-and-schema)).

Dependencies flow one way:

```
system/*  <──  components/*  <──  runtime  <──  distro  <──  distributions: tessere (the Standard Distribution) and custom ones
```

The system packages depend only on each other (SYS-001), and `core` on no other package of Tessere's, and on one of a third party, `temporal-polyfill`, for its dates until Node.js 26 is the minimum (CORE-053). Components may depend on the system packages, on other components only as [3.1](#each-component-stands-on-its-own) allows (COMP-001 to COMP-003), and never on the runtime. The runtime depends on the system packages and on the test component: its runtime engine is built from the DSL and the test component. `@tessere/distro` depends on the runtime, and on the CLI and its console, which its `tessere` command is built on. `@tessere/framework` depends on the runtime, and on the logger and the console sink, which it chooses for a service wired up in TypeScript; nothing depends on it. None of them decides which components a service uses: that is declared in a service definition, which each distribution provides, as does a developer who uses the runtime as a library ([4.2](#42-service-locator-and-service-wiring)). A distribution, such as the Standard Distribution, depends on `@tessere/distro` and on the components it wires in, and on nothing else, so that a component it leaves out is not installed with it. The VS Code extension sits outside this chain: it connects to a service running in debug mode and reads a distribution's exported service wiring (DIST-005). Which packages it builds on is specified in its own `SPEC.md`.

There are three ways to use Tessere:

| Way                                      | For                                | What it needs                                                                                                                                                                                                                  |
| ---------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The Standard Distribution's Docker image | DSL authors, Platform / Operations | Docker only. Run `tessere` commands with `docker run`, or build a service image `FROM` it ([5.2](#52-docker-image)). A custom distribution's image works the same way.                                                         |
| `@tessere/tessere` installed with npm    | DSL authors with Node.js installed | `npm install -g @tessere/tessere`, then `tessere run --script <script>` ([5.1](#51-the-standard-distribution)). A custom distribution's package works the same way, and so does the CLI Distribution's, for command-line apps. |
| `@tessere/framework` as a library        | Software engineers                 | `@tessere/framework` and the components they need as dependencies of their own project, with everything wired up in TypeScript instead of the DSL, on the runtime (FW-009, FW-013).                                            |

The repository is a TypeScript monorepo of separately published npm packages under the `@tessere` scope (see [CONTRIBUTING.md](CONTRIBUTING.md)). The list below is a starting point, not final. Each component that provides types to scripts has a `manifest.yaml`:

| Package                            | Path                                          | Layer             |
| ---------------------------------- | --------------------------------------------- | ----------------- |
| `@tessere/core`                    | `packages/system/core`                        | System            |
| `@tessere/dsl`                     | `packages/system/dsl`                         | System            |
| `@tessere/manifest`                | `packages/system/manifest`                    | System            |
| `@tessere/schema`                  | `packages/system/schema`                      | System            |
| `@tessere/cli`                     | `packages/system/cli`                         | System            |
| `@tessere/console`                 | `packages/system/console`                     | System            |
| `@tessere/service`                 | `packages/components/service`                 | Components        |
| `@tessere/app`                     | `packages/components/app`                     | Components        |
| `@tessere/logger`                  | `packages/components/logger`                  | Components        |
| `@tessere/sink-console`            | `packages/components/sink-console`            | Components        |
| `@tessere/sink-otel`               | `packages/components/sink-otel`               | Components        |
| `@tessere/telemetry-otel`          | `packages/components/telemetry-otel`          | Components        |
| `@tessere/debugger-dap`            | `packages/components/debugger-dap`            | Components        |
| `@tessere/config`                  | `packages/components/config`                  | Components        |
| `@tessere/listener-http`           | `packages/components/listener-http`           | Components        |
| `@tessere/openapi`                 | `packages/components/openapi`                 | Components        |
| `@tessere/listener-openapi`        | `packages/components/listener-openapi`        | Components        |
| `@tessere/graphql`                 | `packages/components/graphql`                 | Components        |
| `@tessere/listener-graphql`        | `packages/components/listener-graphql`        | Components        |
| `@tessere/grpc`                    | `packages/components/grpc`                    | Components        |
| `@tessere/listener-grpc`           | `packages/components/listener-grpc`           | Components        |
| `@tessere/soap`                    | `packages/components/soap`                    | Components        |
| `@tessere/listener-soap`           | `packages/components/listener-soap`           | Components        |
| `@tessere/kafka`                   | `packages/components/kafka`                   | Components        |
| `@tessere/listener-kafka`          | `packages/components/listener-kafka`          | Components        |
| `@tessere/amqp`                    | `packages/components/amqp`                    | Components        |
| `@tessere/listener-amqp`           | `packages/components/listener-amqp`           | Components        |
| `@tessere/listener-mcp`            | `packages/components/listener-mcp`            | Components        |
| `@tessere/listener-schedule`       | `packages/components/listener-schedule`       | Components        |
| `@tessere/listener-filesystem`     | `packages/components/listener-filesystem`     | Components        |
| `@tessere/connector-http`          | `packages/components/connector-http`          | Components        |
| `@tessere/connector-openapi`       | `packages/components/connector-openapi`       | Components        |
| `@tessere/connector-mcp`           | `packages/components/connector-mcp`           | Components        |
| `@tessere/connector-filesystem`    | `packages/components/connector-filesystem`    | Components        |
| `@tessere/connector-graphql`       | `packages/components/connector-graphql`       | Components        |
| `@tessere/connector-grpc`          | `packages/components/connector-grpc`          | Components        |
| `@tessere/connector-soap`          | `packages/components/connector-soap`          | Components        |
| `@tessere/connector-kafka`         | `packages/components/connector-kafka`         | Components        |
| `@tessere/connector-amqp`          | `packages/components/connector-amqp`          | Components        |
| `@tessere/connector-postgres`      | `packages/components/connector-postgres`      | Components        |
| `@tessere/connector-mysql`         | `packages/components/connector-mysql`         | Components        |
| `@tessere/connector-mongodb`       | `packages/components/connector-mongodb`       | Components        |
| `@tessere/connector-neo4j`         | `packages/components/connector-neo4j`         | Components        |
| `@tessere/connector-redis`         | `packages/components/connector-redis`         | Components        |
| `@tessere/workflow`                | `packages/components/workflow`                | Components        |
| `@tessere/agent`                   | `packages/components/agent`                   | Components        |
| `@tessere/model-anthropic`         | `packages/components/model-anthropic`         | Components        |
| `@tessere/model-bedrock`           | `packages/components/model-bedrock`           | Components        |
| `@tessere/model-openai`            | `packages/components/model-openai`            | Components        |
| `@tessere/expression-coffeescript` | `packages/components/expression-coffeescript` | Components        |
| `@tessere/expression-javascript`   | `packages/components/expression-javascript`   | Components        |
| `@tessere/expression-mustache`     | `packages/components/expression-mustache`     | Components        |
| `@tessere/test`                    | `packages/components/test`                    | Components        |
| `@tessere/runtime`                 | `packages/runtime`                            | Runtime           |
| `@tessere/framework`               | `packages/framework`                          | Runtime           |
| `@tessere/distro`                  | `packages/distro`                             | Distributions     |
| `@tessere/tessere`                 | `packages/tessere`                            | Distributions     |
| `@tessere/tessere-cli`             | `packages/tessere-cli`                        | Distributions     |
| `@tessere/qa` (private)            | `packages/qa`                                 | Tests (NFR-019)   |
| `tessere.tessere` (a `.vsix`)      | `packages/vscode`                             | VS Code extension |

In short, a request flows like this: a **listener** receives an event, maps it to the **parameters** of a **workflow** and executes the workflow. The workflow runs its steps, calling external systems through **connectors**, and returns a **result**. The listener maps the result to a response. [2.3 Request flow](#23-request-flow) describes this in terms of the Core interfaces. An **agent** is a workflow whose steps a **model** chooses at run time, with the service's workflows and other agents as its tools ([3.7](#37-models-and-agents)).

### 1.5 Capabilities that span layers

Capabilities such as durability, debugging and observability are not layers of their own. Each layer takes the part that fits its role:

- **Core** defines the contracts. Where many components need the same capability, Core MAY also provide a shared abstraction or base classes for it, such as an abstraction over OpenTelemetry, so that components do not depend on third-party packages directly ([2.1](#21-core)).
- **Components** implement those contracts and contain the technology-specific behavior.
- **The runtime** integrates the specific tools, such as a debug session or a telemetry exporter.
- **The VS Code extension** is the user interface for the capabilities that DSL authors use directly, such as debugging.

How this applies to each capability:

- **Durability** belongs entirely to the workflow component. Core knows nothing about it. Different workflow implementations can offer different durable mechanisms, such as the standard `Workflow` with its built-in backend, or a `TemporalWorkflow` that runs on Temporal ([3.2 Workflow](#32-workflow)).
- **Debugging**: Core's interfaces define what each kind of component must do in debug mode, such as a listener triggering the debugger on an incoming event ([2.4](#24-debugging)). Each component implements this for its own technology ([3.1](#31-what-a-component-is)), possibly helped by base classes in Core. The runtime collects it into a debug session ([4.6](#46-debug-sessions)), and the VS Code extension is the debugger the author uses ([6](#6-vs-code-extension)). For v1, VS Code is the only supported debugger.
- **Observability**: Tessere supports OpenTelemetry. Components that it applies to have OpenTelemetry built in ([3.1](#31-what-a-component-is)), possibly through a Core abstraction ([OQ-13](#oq-13-shared-abstractions-and-base-classes-in-core)); the runtime turns it on or off and configures it ([4.7](#47-observability)). For an end user, it is a switch. [Appendix B](#appendix-b-opentelemetry) gives the combined view.
- **Logging**: Tessere logs two streams. The **system log** holds what happens to Tessere as an engine, for the engineers who run it in production and those who build components; components write it through `ILogger`. The **app log** holds what happens to the application a script describes, such as a request, the state of a step or a functional error, for authors and end users. Components do not write it: they emit **events**, which their manifests declare with a level (CORE-039), and the logger writes the events a script asks for as app records. Core defines the log record, its context, the sink interface and the event contracts (CORE-005, CORE-034, CORE-040). The runtime delivers events to their subscribers (FW-012). The logger component, `@tessere/logger`, attaches the context of the execution that wrote each record and delivers records out of band to **log sinks**: components such as `sink-console`. OpenTelemetry is one more sink (`sink-otel`). The distribution configures the system log. A script may configure its app log; until it does, both are written to one log, so that there is nothing to set up. Tessere builds the same record for every entry, and a layout, set by the distribution and for the app log also by the script, shapes it into what an organization's logging standard asks for. Details are in the [logger SPEC](packages/components/logger/SPEC.md).
- **Security** requirements that apply to every layer are in [Appendix C](#appendix-c-security).

### 1.6 Licensing

The base of Tessere, every package of this repository, is open source under the Apache License 2.0 (`Apache-2.0`). Whether some parts are commercial, and which, is not decided yet ([OQ-6](#oq-6-licensing-model)); the `TemporalWorkflow` component is one candidate.

- **NFR-001** (MUST) The licensing model MUST be decided and documented before 1.0: which parts are open source and under which license, which parts are commercial, and what this means for organizations building their own components and distributions.
- **NFR-020** (MUST) Every package of the repository MUST be under Apache-2.0: its `package.json` gives `"license": "Apache-2.0"`, and it holds copies of the root `LICENSE` and `NOTICE`, the same as them, which it publishes with it.
- **NFR-021** (MUST) What a published package installs, its dependencies and theirs, MUST be under licenses that let it be used, changed and distributed on the terms of Apache-2.0, in proprietary software too: permissive licenses, such as MIT, ISC, the BSD licenses, Apache-2.0, BlueOak-1.0.0 and 0BSD, and CC-BY-4.0 for data. A strong copyleft license, such as the GPL or the AGPL, MUST NOT be among them, nor a license that isn't open source, such as the SSPL, the Business Source License or one that forbids commercial use. A weak copyleft license, such as the LGPL, MPL-2.0 or EPL-2.0, needs a decision, recorded in the `SPEC.md` of the package that depends on it.
- **NFR-022** (MUST) Code or content of another project that a package copies into its own files, as it is or changed, MUST keep that project's copyright notice and carry its license's text beside the copy: in the source file, and in whatever the package serves or writes from it. The package's `SPEC.md` names where the copy comes from and its license. GraphiQL's page, which the GraphQL listener serves, is one.
- **NFR-023** (MUST) A distributed artifact that holds third-party packages MUST carry their license and notice files: the VS Code extension's `.vsix`, which bundles them into its own files, in one file of their notices (EXT-017), and a distribution's image, which installs them, where it installs them ([packages/tessere/SPEC.md](packages/tessere/SPEC.md#4-docker-image)).

### 1.7 Versioning

All Tessere pillars are versioned together by major version: every system package, Core included, every component, the runtime, `@tessere/distro`, the Standard Distribution's package and its image, and the VS Code extension. Version 1 of the runtime works with version 1 of the components and version 1 of Core. A user can therefore point every Tessere dependency at the latest release within a major version and know that they work together.

Versions follow [semantic versioning](https://semver.org): a major version may break compatibility, and minor and patch versions **MUST NOT**. Within a major version, packages still release minor and patch versions independently.

- **VER-001** (MUST) All Tessere packages and images MUST share the same major version. A new major version MUST be released for all pillars at the same time.
- **VER-002** (MUST) All Tessere packages and images within a major version MUST be compatible with one another. The latest release of each within a major version MUST always work together. A package MAY require a minimum minor version of another Tessere package, for example to use a feature added in it, and MUST declare that minimum in its dependency range.
- **VER-003** (MUST) A breaking change in any pillar MUST be released as a new major version of all pillars (VER-001). Minor and patch releases MUST be backward compatible within their major version.
- **VER-004** (MUST) Dependencies between Tessere packages MUST be declared as ranges within the same major version, such as `^1.4.0`, never across major versions.
- **VER-005** (MUST) At start-up, the runtime MUST check that every Tessere package and registered component it loads targets its major version, and MUST refuse to start otherwise, naming the mismatched packages.
- **VER-006** (MUST) Components that are not part of Tessere, such as an organization's own or commercial components, MUST declare the Tessere major version they target through their dependency on `@tessere/core`, so that VER-005 applies to them too.
- **VER-007** (SHOULD) The VS Code extension SHOULD warn when it connects to a service, or validates against a distribution's service wiring, from a different major version.
- **VER-008** (MUST) Before 1.0, the minor version takes the role of the major version, as in semantic versioning: all packages share the same `0.<minor>` version, and VER-001 to VER-007 apply to it.

Distributions and scripts build on these rules: a distribution reports its version (DIST-004), and scripts declare the versions they target (DSL-007, [OQ-9](#oq-9-script-and-distribution-versioning)). Whether minor versions should also move together is open ([OQ-15](#oq-15-versioning-minor-versions)).

### 1.8 Code conventions

These rules apply to the code of every Tessere package, so that a developer can tell a contract from a data shape or a class by its name, read every amount of time the same way, find the tests for each module beside it, and run all of them anywhere, on nothing but what they hold.

- **NFR-012** (MUST) A TypeScript `interface` MUST declare a contract: it MUST declare at least one method, and its name MUST start with an `I`, such as `IListener`, `IWorkflow` or `IServiceLocator`. A shape that only describes data, such as `Manifest`, `LogRecord` or `HttpRequest`, MUST be declared as a `type`, without the prefix. A class that implements a contract MUST NOT carry the prefix either, such as `HttpListener` or `ServiceLocator`. ESLint enforces the rules for interfaces.
- **NFR-013** (MUST) A comment on an exported declaration, or on a public member of one, MUST be a doc comment (`/** ... */`): it documents the package's API, and appears in its published types and in editor tooltips. Every other comment MUST be a line comment (`//`): on a declaration that is not exported, on a private or protected member, and inside a function body. A comment on an internal declaration describes it in prose, without doc tags such as `@param`.
- **NFR-014** (MUST) Every duration Tessere exposes MUST be in milliseconds: a setting in a script or a manifest, such as a timeout, a delay or an interval; a property or parameter of a Core or component type; the data of an event or a log record; an option of a command; and a value an expression builtin takes or gives. A point in time given as a number MUST be milliseconds since the Unix epoch, as `Date.now()` gives. The name of a duration MUST NOT carry the unit (`timeout`, not `timeoutMs`), since milliseconds are the only unit. Where an external system or protocol uses another unit, such as seconds in an HTTP `Retry-After` header, the component MUST convert at its boundary rather than expose that unit. A package MAY deviate only for a specific need that milliseconds cannot meet; its `SPEC.md` MUST then give the reason, and the name MUST carry the unit, such as `ttlSeconds`. How components apply this is in [packages/components/SPEC.md](packages/components/SPEC.md#units-of-time).
- **NFR-015** (SHOULD) Each module, a source file in a package's `src/`, SHOULD have its own unit tests, in a test file beside it with the same name, such as `Values.test.ts` for `Values.ts`. They test the module through what it exports, including exports used only within its package. Tests of the modules that use it do not replace them: they show that the parts work together, not which part fails. A module MAY go without its own tests when there is a reason, such as: it only declares types; it is a thin wrapper around Node.js core functionality or a third-party library, adding no logic of its own; it cannot be run in isolation, such as a command's entry point, which end-to-end tests cover instead; or its own tests would be brittle, fixing details that are better left free and checked through the module that uses it. How components apply this is in [packages/components/SPEC.md](packages/components/SPEC.md#unit-tests).
- **NFR-016** (MUST) The tests of each package MUST cover at least 80% of its source code, in statements, branches, functions and lines alike, as `npm run test:cov` measures them. CI and the pre-commit hook enforce this. A package below the minimum MAY be exempt for a time: its exemption in `scripts/test.mjs` gives a floor for each metric it does not meet, which its coverage MUST NOT drop under, and is raised as tests are added and removed once the package meets the minimum. A module that needs no tests of its own (NFR-015) still counts, so the tests of the modules that use it should cover it.
- **NFR-017** (MUST) Unit tests MUST NOT connect to a real external system, such as a database, a message broker, a server a connector calls or a provider's API. Each such system MUST be replaced by a stand-in that runs in the test, so that the tests need nothing but the repository and run the same wherever `npm test` runs, in CI and the pre-commit hook included. A unit test MUST NOT be skipped because a system is not available, for example by running only when an environment variable names a server: a test that is skipped checks nothing, and its summary still looks like a pass. What only the real system can show, such as how a database runs a query, belongs in end-to-end tests against that system (NFR-024). How components apply this is in [packages/components/SPEC.md](packages/components/SPEC.md#unit-tests).
- **NFR-018** (MUST) Tests MUST be self-contained. Every script, document and data file a test uses MUST be its own: written in the test file, or kept in its package for its tests, such as in a `test/` directory. A test, unit or end-to-end, MUST NOT read, import, copy or run anything in [examples](examples), [docs](docs) or the `skill/` folder of a package, even to save writing a script that one of them already holds. Those are documentation, and change for their readers: a test that relied on one would test something else whenever it changed, or fail for a reason that has nothing to do with the code. A test that needs a script like an example's writes a script of its own, with only what it checks. That the scripts of the examples, the docs and the packages' `skill/` folders stay valid is checked instead by `npm run lint`, whose `examples` step validates each against its distribution, in CI and the pre-commit hook. The command `tessere export skills` is the one exception: its tests MAY read the skill's base, `skill/base.markdown` of `@tessere/distro`, since the base is part of the command. How components apply this is in [packages/components/SPEC.md](packages/components/SPEC.md#unit-tests).
- **NFR-019** (MUST) Tests that run scripts across components, end to end, MUST live in [packages/qa](packages/qa), a private package that is never published, and run on its distribution, which wires the components they use; those that run against real systems, in its `systems` folder (NFR-024). A distribution's own tests MUST cover only what the distribution adds: its name and version, its bin, and its wiring, such as which environment variable reaches which service. They MUST NOT test what its components do, which their packages test, and end to end, `packages/qa`. A distribution holds what it is built from, and nothing a component's change would break; the Standard Distribution can then move to a repository of its own without taking the components' tests with it. The runtime's tests run scripts too, on a distribution of their own, to test the runtime engine.
- **NFR-024** (MUST) Tests against real external systems, such as databases and brokers, MUST be end-to-end tests in [packages/qa/systems](packages/qa/systems), apart from the unit tests: `npm run test:systems` runs them, and `npm test`, the pre-commit hook and the measure of coverage (NFR-016) do not. They show what a stand-in can't (NFR-017): how a component and the real system work together. The run MUST start the systems itself, empty, and delete them with what they hold when it ends, however it ends, so that it needs nothing but Docker, and no test relies on what an earlier run left. A test MUST NOT be skipped because its system is not available: the run fails when a system does not start. CI MUST run them before each release, on the pull request that versions the packages, and on a pull request that changes these tests.

## 2. System

The System is the set of packages Tessere is built from. Every distribution has them, through the runtime and `@tessere/distro`, which are built on them; no service definition names them, and no script refers to them by type name. They live in `packages/system/`:

- `@tessere/core` defines how Tessere works: the interfaces and types every other package builds on ([2.1](#21-core) to [2.4](#24-debugging)).
- `@tessere/dsl`, `@tessere/manifest` and `@tessere/schema` read scripts, and the manifests and schemas scripts are checked against ([2.5](#25-the-dsl-manifest-and-schema)).
- `@tessere/cli` and `@tessere/console` run commands and write their output ([2.6](#26-the-cli-and-console)).

A package belongs to the System when Tessere can't work without it, and no distribution chooses it. A package that extends Tessere, which a distribution may leave out or replace, is a component ([section 3](#3-components)), even one that nearly every distribution wires in, such as the workflow or the logger. Like a component, each system package has its own `SPEC.md`, with its details and its status.

- **SYS-001** (MUST) A system package MUST depend only on other system packages, and never on a component, the runtime, `@tessere/framework`, `@tessere/distro` or a distribution, so that what Tessere is built from can't change with what extends it. `@tessere/core` depends on none (CORE-002). Components and the layers above them MAY depend on system packages. ESLint enforces the rule for the packages in `packages/system/`.

### 2.1 Core

`@tessere/core` defines how Tessere works. Every other layer builds on it: components implement its interfaces, and the runtime composes components through them. Because Core is the foundation, it must be small, stable and free of protocol- and product-specific concepts.

Core is mostly interfaces and types. It MAY also hold shared functionality that many components need, as abstractions or base classes, so that each component does not solve the same problem on its own or depend on a third-party package directly. What only some components have in common stays their own ([3.1](#each-component-stands-on-its-own), COMP-001). Telemetry is a candidate ([OQ-13](#oq-13-shared-abstractions-and-base-classes-in-core)). Debugging is settled: Core defines its contract, and no base classes (CORE-049, CORE-014). Logging and events are settled too: Core defines their contracts (CORE-034, CORE-040), the logger component implements logging, and the runtime delivers events ([1.5](#15-capabilities-that-span-layers)).

- **CORE-002** (MUST) `@tessere/core` MUST contain only interfaces, types, and shared abstractions and base classes (CORE-013), and MUST NOT depend on any other `@tessere` package.
- **CORE-003** (MUST) Because every pillar builds on Core, a breaking change to a Core interface MUST be released as a new major version of all pillars ([1.7](#17-versioning), VER-003).
- **CORE-012** (MUST) Core's contracts MUST NOT include types specific to a protocol (such as HTTP) or a durability mechanism. Those belong in components. Where Core provides a shared abstraction over a technology, components MUST use the abstraction rather than the technology directly.
- **CORE-013** (SHOULD) Where many components need the same capability, such as telemetry, Core SHOULD provide a shared abstraction or base classes for it.
- **CORE-008** _Withdrawn._ Previously required Core to define a durable backend contract. Core knows nothing about durability (CORE-012); see [3.2 Workflow](#32-workflow).

### 2.2 What Core defines

| Area                | Covers                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| Component contract  | What every component exposes: id, description, type and configuration.                                  |
| Workflow contract   | Workflows, steps and state, and how a workflow declares its parameters and result.                      |
| Listener contract   | How a listener is started and stopped, and how it starts workflows.                                     |
| Connector contract  | How a workflow calls a connector.                                                                       |
| Service model       | The parsed form of a script, from which the runtime starts a service (CORE-015).                        |
| Errors and logging  | The base error type, the logger interface every component uses, log records and the log sink interface. |
| Debugging           | What each kind of component must do in debug mode ([2.4](#24-debugging)).                               |
| Shared abstractions | Functionality many components need, such as telemetry (CORE-013).                                       |

The interfaces themselves are specified in [packages/system/core/SPEC.md](packages/system/core/SPEC.md). Two requirements apply across all of them, because the runtime depends on them:

- **CORE-001** (MUST) Every component instance MUST expose an id, a description, a type and its configuration. All component interfaces MUST follow the same convention.
- **CORE-006** (MUST) Each component type MUST publish a machine-readable configuration schema, in its package's component manifest (CORE-016), so that configuration can be validated and the service wiring exposed to tools (FW-004).
- **CORE-015** (MUST) Core MUST define the service model: the parsed form of a script, made up of the components the script configures and the parameters for each, the workflows, and the listeners with their routes and mappings. The DSL produces it, and the runtime engine starts the (micro)service from it ([4.8](#48-the-runtime-engine)). Defining it in Core lets the DSL and the runtime engine share it without depending on each other ([OQ-17](#oq-17-the-runtime-engine)).

### 2.3 Request flow

Every request in Tessere follows the same pattern, whatever components are involved. This section describes it in terms of the Core interfaces; [section 3](#3-components) describes how specific components behave within it.

```
 incoming event
        │
        ▼
 ┌──────────────────────────────────────────┐
 │ IListener                                │
 │   1. match the event to a route          │
 │   2. map the event to workflow parameters│
 └────────────────────┬─────────────────────┘
                      │  WorkflowResolver(workflow id, parameters)
                      ▼
 ┌──────────────────────────────────────────┐
 │ IWorkflow                                │
 │   IStep 1 ──► IStep 2 ──► … ──► IStep n  │──► IConnector ──► external system
 └────────────────────┬─────────────────────┘
                      │  workflow result
                      ▼
 ┌──────────────────────────────────────────┐
 │ IListener                                │
 │   3. map the result to a response        │
 └────────────────────┬─────────────────────┘
                      ▼
 reply to the caller
```

The listener and the workflow meet at a contract that the workflow defines:

- **Workflow parameters** are the values the workflow expects to be given, each with a name and a type. They are the workflow's only input.
- **The workflow result** is what the workflow returns. It tells any listener what to expect back.

The listener does all protocol-specific work on both sides of that contract:

1. It receives an event and handles it in an execution that the runtime starts for it ([4.4](#execution-context)), whose session id is the execution id, with what the listener's session mapping takes from the event. It matches the event to a route.
2. Using a parameter mapping of the route, it extracts the values the workflow needs from the event and turns them into workflow parameters. The raw event is never passed to the workflow.
3. It calls the `WorkflowResolver`, which the runtime gives it at start-up, with the workflow id and the parameters. The workflow runs its steps; each step reads from and writes to the execution's state, and connector steps call external systems through connectors. When the workflow finishes, it returns its result, which the listener keeps on the execution as `workflow`.
4. Using a result mapping of the route, the listener turns the workflow result into a protocol response and replies to the caller.

How a listener organises these steps is its own: the runtime knows nothing of routes, handlers or responders. The HTTP listener, for example, runs a route's handlers in order: those that call no workflow answer only the requests they refuse, and the one that calls a workflow does steps 2 to 4 and replies, so that one event runs at most one workflow ([listener-http SPEC](packages/components/listener-http/SPEC.md#handling-a-request)).

This keeps listeners and workflows decoupled:

- The same workflow can be started by different listeners, such as HTTP, Kafka or a schedule, each with its own mappings, and by a command of a command-line app, which maps a command line to its parameters and writes its result to the terminal, as a listener does an event (CORE-052).
- A workflow can be tested, debugged and reviewed by supplying parameters and checking its result, without simulating a protocol.
- Changing an API's shape changes only the route's mappings, not the workflow.

Requirements for this boundary:

- **CORE-009** (MUST) Core MUST define how a workflow is executed: given a workflow id and parameters, it returns the result. How a workflow declares its parameters and result is the workflow component's (WF-002, WF-008).
- **CORE-010** (MUST) Only the workflow id, the parameters, the result and execution metadata (the execution the event is handled in, EXC-001, which the workflow runs in) MUST cross the boundary between a listener and a workflow. Core MUST NOT define protocol-specific types in this boundary.

### 2.4 Debugging

Debugging requirements come from Core. Each Core interface for a kind of component that takes part in an execution states what that component must do in **debug mode**: at which **debug points** it triggers the debugger, and what it exposes there. At a debug point, the debugger may pause the execution, for example because of a breakpoint or because the author is stepping. How a component meets these requirements depends on its technology, so the implementation is specified in the component's own `SPEC.md` (DBG-011).

Debugging is specified for kinds, not for the components that exist today. The debug points of each kind (CORE-019) are defined once, by its Core interface or by the component that accepts it, and every component reports those of the kinds it provides. A kind, a step type or a component added later specifies its debug points, or why it has none, when it is added (DBG-011), so that the debug session and the debugger need no change for it.

Debugging capabilities and the VS Code extension are separate things. Core and the components define and implement the capabilities; the runtime collects them into a debug session ([4.6](#46-debug-sessions)); the extension is the user interface that connects to that session ([6](#6-vs-code-extension)).

For v1, VS Code is the only debugger Tessere supports, so these requirements MAY be shaped around VS Code debugging and the Debug Adapter Protocol it uses. A tool-agnostic design is a candidate for v2, informed by what v1 teaches.

- **CORE-011** (MUST) Each Core interface for a kind of component that takes part in an execution MUST define that component's debug points and what it exposes at each, as [section 5 of the core SPEC](packages/system/core/SPEC.md#5-debugging) does for every kind. Every debug point MUST be at a definition of the script, such as a route, a step or a connector's call, and MUST carry its source location, unless only stepping, pausing or a failure reaches it, as a workflow's end. A breakpoint goes on a definition of a kind with points (`BREAKPOINT_KINDS`), and pauses at the points there that the core SPEC says a breakpoint pauses at. At minimum:
  - **Listener:** an incoming event is a debug point, before the workflow starts, exposing the event and the mapped parameters. Replying SHOULD also be a debug point, exposing the result and the response.
  - **Workflow:** the start of each step is a debug point, exposing the parameters and state. The workflow MUST report when an execution starts and finishes and when a step fails, MUST support continue, step over, step into and step out, and MUST evaluate expressions against the state of a paused execution.
  - **Connector:** each call has a debug point before the operation, exposing the request, and one after, exposing the response or error.

  New kinds of component define their own debug points in their Core interface. A kind without a Core interface (CORE-019), such as `route` or `step`, has the debug points that the component accepting it defines in its `SPEC.md`.

- **CORE-014** (MAY) Core MAY provide an abstract base class for each kind of component that already implements its debugging requirements, so that implementations inherit them. It provides none: the code that calls connectors and models, and the workflow's step runner, report most points, what remains depends on each component's definitions, which Core can't see, and the debugger handle (CORE-049) makes a component's points a few lines ([OQ-13](#oq-13-shared-abstractions-and-base-classes-in-core), resolved for debugging).

The debug points of every kind, the contract components report them through (CORE-049), and the rules for the kinds, step types and components added later, are in [section 5 of the core SPEC](packages/system/core/SPEC.md#5-debugging), from [the debugging proposal](docs/proposals/debugging.md).

### 2.5 The DSL, manifest and schema

Three system packages read scripts, and the manifests and schemas that scripts are checked against. They are tools rather than parts of a service:

- **`@tessere/dsl`** parses a script, validates it against the distribution's service wiring and the components' configuration schemas, and turns it into a service model (CORE-015) from which the runtime engine starts the service ([4.8](#48-the-runtime-engine)). The language itself is described in [section 7](#7-dsl).
- **`@tessere/manifest`** reads component manifests and checks values against the types they declare. It owns the manifest format: its types, its meta-schema (CORE-030), resolving `$ref`s, and checking an instance's values (FW-003). The DSL and the runtime both use it, so a type's schema means the same in both, and neither depends on the other. Its details are in [packages/system/manifest/SPEC.md](packages/system/manifest/SPEC.md).
- **`@tessere/schema`** is the schema language of scripts: it checks values against the schemas a script writes, such as in its `Params`, `Result` and `Output` blocks, and exports them as JSON Schema. The DSL checks a script's schemas with it, and the components that take values a schema describes, such as the workflow, agents and the HTTP listener, check those values with it, so that a schema means the same everywhere. Its details are in [packages/system/schema/SPEC.md](packages/system/schema/SPEC.md).

None of them is a type that scripts use, so a distribution doesn't list them in its service definition. The runtime engine uses the DSL, so every distribution has it ([section 5](#5-distributions)). A developer who uses the runtime as a library defines services in code and doesn't use the DSL (FW-009). Which Core interfaces the DSL implements is open ([OQ-16](#oq-16-the-dsl-and-cli-as-system-packages)).

- **DSL-017** (MUST) The DSL MUST be implemented as a system package, `@tessere/dsl`, that produces service models (CORE-015). It MUST NOT depend on the runtime, nor on any component (SYS-001). The runtime engine uses it ([4.8](#48-the-runtime-engine)); a service built in TypeScript doesn't need it (FW-009).

### 2.6 The CLI and console

- **`@tessere/cli`** is a general-purpose CLI. It parses command lines and runs commands, but does not define any: it is given a **CLI definition** that lists the commands and provides the code for each. It knows nothing about Tessere and can be used outside it. `@tessere/distro` holds the CLI definition for the `tessere` command, which every distribution provides ([5.3](#53-the-tessere-command)), and `@tessere/app` makes one of each app's script, so that an app's command line works as the `tessere` command's (APP-002). Its details are in [packages/system/cli/SPEC.md](packages/system/cli/SPEC.md).
- **`@tessere/console`** writes the output of commands to the terminal: text with color tags, and a quiet mode. It is general-purpose too. Its details are in [packages/system/console/SPEC.md](packages/system/console/SPEC.md).

The `tessere` command of `@tessere/distro` is built on them, so every distribution has them ([section 5](#5-distributions)). Neither implements a Core interface.

- **CLI-010** (MUST) The CLI MUST be implemented as a general-purpose system package, `@tessere/cli`, that runs the commands of a CLI definition it is given. It MUST NOT define any commands itself, and SHOULD NOT depend on any other Tessere package except `@tessere/console`, which it uses for its output and which is general-purpose too, so that it can be used outside Tessere.

### 2.7 Status

SYS-001 is implemented: the packages in `packages/system/` import only each other, and `npm run lint` refuses any other `@tessere` import there with an ESLint rule. Each system package records its own status in its `SPEC.md`, such as [core](packages/system/core/SPEC.md#status), [dsl](packages/system/dsl/SPEC.md#status) and [cli](packages/system/cli/SPEC.md#status).

## 3. Components

### 3.1 What a component is

A component is a package that implements one or more Core interfaces, and extends Tessere: a distribution chooses it, in its service definition, or a developer wires it in code ([4.2](#42-service-locator-and-service-wiring)). Most components are what services are made of, such as workflows, listeners and connectors: a script refers to them by type name, and the runtime makes the registered components available. Others are shared services a distribution wires in, such as the logger (LOG-013), log sinks and expression engines. What every distribution has, and none chooses, such as the DSL and the CLI, is not a component but a system package ([section 2](#2-system)).

Components that implement a kind of integration are named `<kind>-<type>`, such as `connector-http` or `listener-kafka`. Rules for all components, including naming, are in [packages/components/SPEC.md](packages/components/SPEC.md); each component's details are in its own `SPEC.md`.

Requirements for every component:

- **NFR-011** (MUST) Each component MUST have a `SPEC.md` in its package folder, holding its detailed specification, including how it implements the requirements of the Core interfaces, and its status.
- **NFR-009** (MUST) Each component MUST document its configuration and behavior in a form that `tessere export components` (CLI-003) and editor tooling can show. The project MUST also have author-facing documentation written for the BA, EA and SME personas.
- **DBG-011** (MUST) Each component MUST implement the debugging requirements of the Core interfaces it implements (CORE-011), and its `SPEC.md` MUST describe how: the debug points it reports and what each exposes, or why it has none. A component's debugging MUST be specified with the rest of its design, in its proposal when it has one and in its `SPEC.md`, before the component is implemented ([packages/components/SPEC.md](packages/components/SPEC.md#debugging)).
- **OBS-003** (SHOULD) Components SHOULD have OpenTelemetry tracing built in where it applies: a span per workflow execution and per step, and spans for connector calls. Listeners SHOULD extract, and connectors inject, trace context where the protocol supports it ([Appendix B](#appendix-b-opentelemetry)).
- **OBS-004** (SHOULD) Components SHOULD record OpenTelemetry metrics where they apply: execution counts, durations and outcomes per workflow, and calls, latency and errors per connector.
- **OBS-006** (MUST) When telemetry is turned off (OBS-005), instrumentation in components MUST add no significant overhead. While a component's telemetry handle is not `enabled`, the component MUST NOT start spans or record measurements, and MUST NOT build anything for them, such as their names and attributes: what remains is a read of `enabled` where it would record. It is a rule rather than a number, since a service's speed depends on what its script does, which no benchmark of Tessere's can bound, and each component's tests check it ([packages/components/SPEC.md](packages/components/SPEC.md#telemetry)).
- **OBS-011** (MUST) **Spans mirror the script.** A component's spans MUST follow the blocks of the script that act while an event is handled. A block acts when it is tried, checks, calls, answers or runs.
  - Each block that acts MUST have a span. Its parent MUST be the span of the block that holds it, or, for a block the script reaches through a reference, of the block that reaches it; a connector's `Query` is the child of its connector's span. Blocks that don't act MUST NOT have one: the root block, which is the resource; blocks that only hold others, such as `Routes` or `Steps`; and blocks that are only read, or only filter what a run reports, such as `Session`, a command's arguments and options, `Stream`, `Event` and `Progress`.
  - A call block, a block whose id is a reference (DSL-107), and the definition it runs or calls MUST be one span, named and typed as the definition, with its `@`: a handler's `Workflow(@order)` is the span of the run of `Workflow(order)`, and an agent's `Connector(@github)` the span of the call of `McpConnector(github)`, `McpConnector(@github)`.
  - A span MUST be named for its block as the script writes it, as core's `debugName` gives it: `Route(order)`; `Handler` for a block without an id; `HttpConnector(@shop)` for a block the script reaches through a reference. A name MUST NOT hold a value of an event, or the index of an item.
  - A span MUST carry `tessere.block.type`, `tessere.block.id` for a block with an id, and, for a block written in a script, `code.file.path` and `code.line.number`, where the block is defined.
  - A block whose condition decides whether it runs, and is evaluated, MUST have a span, with the condition's result as `tessere.condition`. A span whose condition is false MUST end at once and MUST NOT fail. A block that is never tried, such as a responder after the one that answered, or a switch's case that doesn't run, MUST NOT have one.
  - The span of an incoming event MUST be the outermost span of the service's work, the child of the trace the event carries, if it carries one. The span of a call to another system MUST be the innermost of the call, the one whose trace context goes on to that system. Both MUST keep the kind, and the attributes, that their protocol's conventions give them, including those the conventions' span name is made of. Every other span MUST be `internal`.
  - A component MUST build a span's name only while telemetry is on (OBS-006), and SHOULD build it once for each block.
  - A component MUST NOT offer a setting that leaves some of these spans out: sampling whole traces is the way to record less.
  - How errors, a route's outcome, a listener's own events, aliases and replacements show in these spans is the same for every component: [packages/components/SPEC.md](packages/components/SPEC.md#telemetry) says how.
- **OBS-012** (MUST) **What a span holds.** By default, a span MUST hold only what describes the work, as the OpenTelemetry proposal's OBS-007 says, and the session's id and values (OBS-017). Beside them, a span MUST hold the values its block's `Telemetry` names (OBS-013), and, while the operator captures them, the values of the kinds the operator names (OBS-014). A span's status message MAY be an error's message that holds values the component doesn't control, such as another system's error text, with the script's secrets masked (OBS-015); a component's own messages MUST NOT hold a value of the event. Whatever the settings, a span MUST NOT hold: a value of `vars`, which no kind captures and no expression of `Telemetry` can read; a client's network address; the values of the headers `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `forwarded`, `x-forwarded-for`, `x-real-ip`, `x-api-key`, `api-key`, `x-auth-token`, `x-goog-api-key` and `ocp-apim-subscription-key`; the values of the query parameters `AWSAccessKeyId`, `Signature`, `sig`, `X-Goog-Signature`, `X-Amz-Signature`, `X-Amz-Credential`, `X-Amz-Security-Token`, `access_token`, `id_token`, `refresh_token`, `api_key`, `apikey`, `key`, `token`, `client_secret`, `code` and `password`, which are recorded as `REDACTED`, their keys kept; or a URL's user and password, which are recorded as `REDACTED:REDACTED`. Names of headers and query parameters MUST be matched in any case. A copy of one of these values that the script puts elsewhere, such as in a result or a response's body, or that it copies into its `Session` (OBS-017), isn't caught. A metric MUST NOT hold a value of an event (OBS-009 of the OpenTelemetry proposal), and an attribute's name MUST NOT hold one: the names of attributes come from the script and from the operator's settings.
- **OBS-013** (MUST) **Values the script names.** Workflows, steps, agents, listeners, what is a route to a listener and an app's commands MUST take `Telemetry`, a block that Tessere gives their types (CORE-056), whose entries are expressions, and MUST put each value it gives on the block's span, as `tessere.telemetry.<name>`, whenever telemetry is on and the span is recording, but MUST NOT evaluate it otherwise (OBS-006). Its values are evaluated once the block's work is done, also when it failed, but not for a block whose condition is false, nor for a run whose parameters are refused. A value whose expression reads a value that a schema marks `sensitive` (WF-024), or may, MUST be recorded as `‹sensitive›`, whole. An expression that fails MUST add nothing, MUST NOT fail the block, and MUST be reported as a `warn` event of the component once for each block and name, and counted. `tessere validate` MUST refuse an expression of `Telemetry` that reads `vars`, a header or a query parameter of OBS-012, a value that a component says holds credentials, such as a parsed cookie, or, where its scope holds headers, a query or such values, whose reads its engine can't tell, which a listener records as `REDACTED`, and MUST warn of one that reads a `sensitive` value.
- **OBS-014** (MUST) **What the operator captures.** A distribution MUST let the operator name, for the whole service, the kinds of values its spans capture, and when: by default, on spans that failed or that their protocol refused, as each listener's SPEC names its refusals; or on every span. Nothing is captured unless the operator names a kind, and a kind that the distribution doesn't implement MUST fail the start. A component MUST capture only the values it already holds, MUST NOT read or copy a stream to capture it, and MUST build nothing for a capture that isn't on, or that the span doesn't qualify for.
- **OBS-015** (MUST) **Masked at the source.** In a value that a span holds by `Telemetry` or by capture, a component MUST mask what a schema marks `sensitive` as `‹sensitive›`. The engine MUST mask the value of each of the script's secrets as `‹secret›` wherever it appears in a string it records on a span: in every attribute, set when the span starts or after, in its status message, and in the causes of its error, as DBG-014 masks them for the debugger; and, in a value that a span holds by `Telemetry`, or as a value of the session (OBS-017), or by capture, also in the names of its entries, and as a number whose text is a secret. What it doesn't catch MUST be said where it applies, in the user guide too: a value derived from a secret, such as a header of Basic authentication, a token signed with a secret, or one fetched at run time; a secret that another system's error text holds escaped, such as inside JSON; a number that holds a secret's digits among others, since only a number whose whole text is a secret is masked; the secrets of a service written in TypeScript, which has no script for the engine to take them from; and, under `requests` and `results`, what a listener answers, such as a response's body, and what an app's command writes, `tessere.result`'s `stdout`, which no schema describes, so that a part of a workflow's result that its `Result` marks `sensitive` and that the script puts in them is recorded with only the script's secrets masked.
- **OBS-016** (MUST) **Bounded.** A value that a span holds by `Telemetry`, or as a value of the session (OBS-017), or by capture MUST be cut to a size: a structured value by its structure, so that what remains is valid JSON that marks what was cut; a string at a character, with `…`; a number or a boolean is recorded as it is. A binary value MUST be recorded by its type and size. What a span captures MUST stay within a budget of attributes, which leaves room within the engine's attribute count limit, and of size, which keeps a batch of spans within what a Collector takes; what doesn't fit MUST be counted on the span.
- **OBS-017** (MUST) **The session on every span and record.** While telemetry is on, the engine MUST give every span that starts in an execution (EXC-001) the session's id, as `tessere.session.id`, and its values, each as `tessere.session.<name>`, written as a `Telemetry` value is, with the script's secrets masked (OBS-015) and cut (OBS-016), and MUST build them only for a span that records (OBS-006). A span MUST carry the session of the execution it starts in. A span MUST take at most 16 of the session's values, and 4 KiB of their text, the first in the order the session gives them, and no more than the engine's limit on a span's attributes leaves room for, beside what its component sets after it starts, the id first, and MUST give the number left out as `tessere.session_dropped`; the engine MUST count them among the span's attributes, so that what it captures stays within its budget (OBS-016). The OTLP sink MUST give each record that has a session the same attributes, as the engine writes them for its spans, within the same cap of values and text, with `tessere.session_dropped`, and MUST NOT let a layout's field replace or forge them (SOTEL-001, SOTEL-008); the engine MUST mask the script's secrets in those attributes, as it does on a span (TOTEL-019). A provider MAY ignore the session; components then give `tessere.session.id` alone, where LSN-011 and OBS-003 say. A value that the script copies into its `Session` from a credential, or from another value of OBS-012, isn't masked or refused: it is the script's own choice, and the console's records and every exported record hold it too. This MUST be said where `Session` is described, in the user guide and in each manifest that declares a `Session` too, with the advice to keep credentials out of the session.

#### Each component stands on its own

A component is designed, specified, released and replaced on its own. Components may resemble each other without being tied: the HTTP and gRPC listeners both have handlers because the design of each chose them, and the gRPC listener could have had middleware instead. So a kind such as `handler` has no Core interface (CORE-019), and code that looks the same in two components is not by itself a fault to fix. The price is accepted: a fix that two components need is made in both. In return, a change to one never has to suit the other, or release it, and a distribution can leave either out.

- **COMP-001** (MUST) Components MUST NOT share code only because their code, or the concepts they give scripts, are alike. Components for different protocols or products, such as the MySQL and PostgreSQL connectors, MUST NOT share a library.
- **COMP-002** (MAY) Components for the same protocol or product, typically its listener and its connector, MAY share code, but only when both build on the same third-party dependency. The code SHOULD be in a library named after the protocol or product, such as `@tessere/kafka`.
- **COMP-003** (MUST) Otherwise, a component MUST NOT depend on another unless it can't be what it is without it: because it implements or uses a contract of the other's, as a model implements `IModel` of `@tessere/agent`, or because it is the other with something added, as the OpenAPI listener is an HTTP listener whose routes a document describes. Its `SPEC.md` or its proposal SHOULD say why.
- **COMP-004** (MUST) Behavior that every component of a kind must have MUST be a requirement of the kind, such as LSN-002 for listeners and CONN-002 for connectors, and a contract or an abstraction they all need belongs in Core (CORE-013). Where no such requirement applies, each component's `SPEC.md` decides what it does, and a difference between two components is not a defect.

| Components                                                   | What they share                                           | Why                                                                         |
| ------------------------------------------------------------ | --------------------------------------------------------- | --------------------------------------------------------------------------- |
| The Kafka listener and connector                             | `@tessere/kafka`                                          | One protocol, and the same client                                           |
| The HTTP listener and connector                              | Nothing                                                   | One protocol, but one serves with Fastify, and the other calls with `fetch` |
| The MySQL and PostgreSQL connectors                          | Nothing                                                   | Two products, each with its own driver, SQL and errors                      |
| A MySQL listener, if there were one, and the MySQL connector | A library, `@tessere/mysql`, if both used the same driver | One product, and the same driver                                            |
| The HTTP, gRPC, SOAP and GraphQL listeners                   | Nothing                                                   | Their handlers are each one's own design, whatever they have in common      |
| The OpenAPI listener and the HTTP listener                   | The OpenAPI listener builds an HTTP listener              | It is one, with its routes from a document                                  |

### 3.2 Workflow

The workflow component is the heart of Tessere. It runs workflows: it executes their steps, manages their state, handles errors and, where enabled, makes them durable.

#### Implementations

`@tessere/workflow` provides `Workflow`, the standard implementation. Other implementations MAY exist, such as a `TemporalWorkflow` that executes workflows on Temporal (a proposed `workflow-temporal` package). Every implementation implements the same Core workflow contract, so listeners and the runtime do not depend on which one runs a workflow. The requirements in this section apply to every workflow implementation unless they name `Workflow`.

Execution semantics, the step types, state, error handling and the mechanics of durability are specified in [packages/components/workflow/SPEC.md](packages/components/workflow/SPEC.md). This section covers only what other layers rely on.

#### Workflows and steps

A workflow is made of steps. Each step has a type, such as calling a connector or branching on a condition, and step types are components in their own right, so a distribution can add its own.

- **WF-001** (MUST) A workflow MUST have an id, a description and an ordered list of steps.
- **WF-002** (MUST) A workflow MUST declare its parameters in its `Params` block, as a schema in the schema language of scripts ([schema SPEC](packages/system/schema/SPEC.md), DSL-115): usually an object whose properties are the parameters, each with its type, whether it is required, and an optional default, but any value a schema describes, such as one string. A workflow without `Params` takes no parameters. The parameters MUST be the workflow's only input, and MUST be available to its expressions as `params`. The engine MUST check the parameters against the schema before the first step runs, applying its defaults, and then against the rules of `Params`, if any (WF-045), and MUST reject invalid parameters with an error that holds each problem (SCH-030), or the error of each rule that does not hold.
- **WF-008** (MUST) A workflow MUST declare its result in its `Result` block: the shape of what it returns, as a schema in the schema language of scripts (SCH-001), and how it is built (WF-042). The DSL MUST reject a workflow without a `Result`, or whose `Result` gives no schema, so that every workflow says what its callers get; one whose result is not checked says so with the type `any`. When the workflow finishes, the engine MUST build the result from the state, check it against the schema, and return it to the caller. A result that does not match is a fault of the script, not of the caller, and MUST fail the workflow ([OQ-24](#oq-24-checking-results-in-production)).
- **WF-009** (MUST) A workflow MUST be independent of the protocol that starts it. It MUST NOT receive or refer to protocol-specific concepts such as HTTP requests, headers or status codes, so that any listener able to supply its parameters can start it.
- **WF-012** (MUST) Each step type MUST be implemented as a component, registered through the service locator, so that a distribution MAY add its own step types.
- **WF-040** (MUST) Workflow implementations MUST implement the debugging requirements of the Core workflow interface (CORE-011), including stepping into nested steps and sub-workflows.

#### Durability

Durability is a property of the workflow implementation. Core defines no durability concepts, so a new durable mechanism is added by providing a new workflow component.

- **DUR-001** (MUST) Workflows MUST NOT be durable by default. Durability MUST be enabled per workflow in the script.
- **DUR-009** (MUST) The standard `Workflow` MUST support durability with a built-in backend ([OQ-3](#oq-3-built-in-durable-storage)).
- **DUR-010** (MUST) Durability MUST be implemented entirely within workflow components. Other durable mechanisms MUST be added as workflow components provided through a distribution.
- **DUR-011** (SHOULD) Tessere SHOULD provide a `TemporalWorkflow` component that executes workflows on Temporal ([OQ-4](#oq-4-temporal-integration-model)). Implementations for other durable execution platforms, including commercial ones, MAY follow the same pattern.
- **DUR-012** (MUST) Moving a durable workflow from one workflow implementation to another MUST NOT require changes to its parameters, result or steps ([OQ-14](#oq-14-selecting-a-workflow-implementation)).

### 3.3 Connectors

A connector performs operations against another system on a workflow's behalf. A Connector step (WF-010) calls it.

- **CONN-001** (MUST) A connector MUST perform one operation per `do(request)` call and return a response or raise an error.
- **CONN-008** (MUST) Every connector type MUST declare its request, the shape of what a Connector step gives it in `options` (WF-010), as `request` in its manifest (CORE-016): an object schema whose properties say, with their `x-tessere` options, where an expression, a template or a placeholder may be written, and what a reference may refer to (CORE-018). `tessere validate` MUST check each step's `options` against it (DSL-132), and the runtime MUST refuse a connector type that declares none when it loads a distribution, naming its package. The connector MUST still check the request it is given, which is known only when the step runs. A declared request meets CORE-007 for scripts, as `IConnector`'s type arguments do for code.
- **CONN-009** (MUST) A connector MUST give the step the response it gets to a call, whatever outcome the response reports, such as an HTTP status of 404 or 500, a gRPC status of `NOT_FOUND`, or an MCP tool's result that reports a failure, so that the workflow, not the connector, decides what the outcome means, for example with a step's `condition`. It MUST fail the step only when the call gets no response: the system can't be reached, the connection drops, or the call takes longer than its timeout (CONN-002), after any retries (CONN-003); or when it can't make the request, or can't read the response. A system that refuses an operation with an error rather than respond to it, such as a database that refuses a statement, or a broker a message, fails the step too. A connector's SPEC MUST say what its response holds, and which outcomes, if any, it takes as no response, as a gRPC connector does `UNAVAILABLE`.
- **CONN-002** (MUST) A connector MUST support a configurable timeout per operation.
- **CONN-003** (SHOULD) A connector SHOULD support configurable retries with backoff for errors it classifies as transient. Retries MUST be off by default for operations that are not idempotent.
- **CONN-004** (MUST) Connector configuration MUST support references to environment variables and secrets instead of literal values for credentials ([Appendix C](#appendix-c-security)).
- **CONN-005** (MUST) A connector MUST release its resources (connections, pools) when the service shuts down. When a service fails to start, the runtime MUST close the connectors it had already built before it reports the failure, so that what they hold, such as a pool that connected to check its statements, doesn't keep the process from ending.
- **CONN-006** (SHOULD) A connector SHOULD report whether it is healthy, for use in readiness checks (RT-006).
- **CONN-007** (MUST) The Standard Distribution MUST include an HTTP connector (`connector-http`), an OpenAPI connector (`connector-openapi`) and a PostgreSQL connector (`connector-postgres`). It SHOULD later include further connectors from the list in [1.4](#14-architecture-at-a-glance).

The OpenAPI connector, `OpenApiConnector`, which calls the operations of an OpenAPI document, each named in a step by its operationId or by its method and path, and checks every request against the document before it is sent, is specified in the [connector-openapi SPEC](packages/components/connector-openapi/SPEC.md). Its design is in [its proposal](docs/proposals/openapi-connector.md). It shares the reading of documents with the OpenAPI listener, in `@tessere/openapi`.

A draft of the filesystem connector, `FilesystemConnector`, which reads and writes files inside a root directory that no path can leave, is in [the proposal](docs/proposals/filesystem.md) and the [connector-filesystem SPEC](packages/components/connector-filesystem/SPEC.md).

The PostgreSQL connector, `PostgresConnector`, whose SQL is fixed when a script is written and whose values are sent apart from it, is specified in the [connector-postgres SPEC](packages/components/connector-postgres/SPEC.md). Its design, and that of declared requests (CONN-008), is in [its proposal](docs/proposals/postgres.md).

A draft of the MySQL connector, `MysqlConnector`, which works as the PostgreSQL connector does, against MySQL, is in [its proposal](docs/proposals/mysql.md).

A draft of the MongoDB connector, `MongodbConnector`, whose documents of each operation are fixed when a script is written, and whose values MongoDB can only read as values, is in [its proposal](docs/proposals/mongodb.md).

A draft of the Redis connector, `RedisConnector`, which runs one Redis command for each step, whose command and the shape of whose keys are fixed when a script is written, and whose values are only ever values, is in [its proposal](docs/proposals/redis.md), and the [connector-redis SPEC](packages/components/connector-redis/SPEC.md) says what is implemented.

A draft of the Neo4j connector, `Neo4jConnector`, which runs Cypher against a Neo4j graph, whose queries are fixed when a script is written, whose values are sent apart from them, and whose labels and relationship types never come from data, is in [its proposal](docs/proposals/neo4j.md), and the [connector-neo4j SPEC](packages/components/connector-neo4j/SPEC.md) says what is implemented.

A draft of the Kafka connector, `KafkaConnector`, whose steps send messages to topics, each written in a step's `options` with its topic, and which writes each message once, in order, is in [the Kafka proposal](docs/proposals/kafka.md), with the Kafka listener, and the [connector-kafka SPEC](packages/components/connector-kafka/SPEC.md) says what is implemented.

A draft of the AMQP connector, `AmqpConnector`, whose steps send messages to the addresses of brokers that speak AMQP 1.0, such as RabbitMQ and ActiveMQ, each written in a step's `options` with its address, and which completes a step once the broker has accepted each message, is in [the AMQP proposal](docs/proposals/amqp.md), with the AMQP listener, and the [connector-amqp SPEC](packages/components/connector-amqp/SPEC.md) says what is implemented.

A draft of the gRPC connector, `GrpcConnector`, which calls the unary methods of one service of a gRPC server, as its `.proto` files declare them, each call written in a step's `options` with its method and its request message, which is checked against the method's request type before anything is sent, which gives a step the server's answer whatever its status (CONN-009), and which tries a call again only when it ended `UNAVAILABLE`, and only of a method that the `.proto` marks safe to repeat, is in [the gRPC proposal](docs/proposals/grpc.md), with the gRPC listener, and the [connector-grpc SPEC](packages/components/connector-grpc/SPEC.md) says what is implemented.

A draft of the GraphQL connector, `GraphqlConnector`, which sends queries and mutations to a GraphQL API over HTTP, as GraphQL over HTTP says, each written in a step's `options` as one of the connector's queries or a document of the step's own, with its variables, which checks its queries against the API's schema when the service starts, and each call's variables before anything is sent, which gives a step the API's response whatever its status and errors (CONN-009), and which tries a call again only of a query, never of a mutation, is in [the GraphQL proposal](docs/proposals/graphql.md), with the GraphQL listener, and the [connector-graphql SPEC](packages/components/connector-graphql/SPEC.md) says what is implemented.

A draft of the SOAP connector, `SoapConnector`, which calls the operations of one endpoint of a SOAP service, in SOAP 1.1 or 1.2, as its WSDL declares them, each call written in a step's `options` with its operation and its request message, by the local names of its elements, which is checked against the operation's input before anything is sent, with WS-Security's username token and timestamp, WS-Addressing and HTTP's Basic authentication, which gives a step the server's answer whatever it is, a fault among them (CONN-009), and which tries a call again only when it got no answer, and, when it may have been sent, only of an operation listed as safe to repeat, is in [the SOAP proposal](docs/proposals/soap.md), with the SOAP listener, and the [connector-soap SPEC](packages/components/connector-soap/SPEC.md) says what is implemented.

### 3.4 Listeners

A listener receives events from outside, starts workflows and replies, following the flow in [2.3](#23-request-flow). It knows everything about its protocol; the workflow knows nothing about it.

#### Lifecycle

- **LSN-001** (MUST) A listener MUST start receiving events when `start(context)` is called and MUST stop accepting new events when `stop()` is called. The runtime gives it a `ListenerContext`: its `workflowResolver`, `config`, the service's global config, which the listener MUST pass as `config` to every expression it evaluates (DSL-103), and `execute`, which starts the execution of an event (EXC-003).
- **LSN-002** (MUST) On `stop()`, a listener MUST let in-flight executions finish, up to a configurable drain timeout.
- **LSN-007** (MUST) A listener MUST handle each incoming event in an execution of its own, which it starts with the runtime's `execute` (EXC-003), including an event it rejects, such as one that matches no route. The runtime gives the session its id, the execution id of OBS-002. A listener MUST NOT give a session any other value of its own, such as a correlation id read from the event: it MUST let a script give a session mapping (EXC-004), through which the script carries an incoming correlation or trace id, if it wants one.
- **LSN-011** (MUST) A listener that records a span for each event (OBS-003) MUST give it the session's id, as `tessere.session.id`, and MUST let a script write `Telemetry` (CORE-056) beside its session mapping (EXC-004), whose values go on that span as `tessere.telemetry.<name>`, from expressions that read the event and `session` (OBS-013). Every span of the run carries the session's values by OBS-017, which the engine gives it; a component MUST NOT put a session's values on a span itself, nor any on a metric (OBS-009 in [the OpenTelemetry proposal](docs/proposals/opentelemetry.md#16-accepting-the-proposal)). An app's command (CORE-052) MUST do the same for the span of its run. A session's values may be personal data, and every span of the run carries them while telemetry is on, so a script keeps out of its session what mustn't leave the process in a trace (OBS-017); every log record that the OTLP sink exports carries them too (SOTEL-001).

#### Routes and mappings

A route ties a kind of event to a workflow and defines the two mappings around it: from the event to the workflow's parameters, and from the workflow's result to a response.

- **LSN-003** (MUST) A listener MUST match each incoming event to at most one route, and start the route's workflows, through its `WorkflowResolver`, with the workflow parameters mapped from the event (LSN-008). Which workflows a route starts, and in which order, the listener type defines, such as the HTTP listener's handlers (LHTTP-012).
- **LSN-004** (MUST) An event that matches no route MUST be rejected in a way appropriate to the protocol (for HTTP, a 404 response) and logged.
- **LSN-008** (MUST) Each workflow a route starts MUST have a parameter mapping that produces the workflow's parameters (WF-002) from the event, and from what the execution holds, such as the result of a workflow the route started before. A listener MUST NOT pass the raw event or any protocol-specific object to the workflow.
- **LSN-009** (MUST) A listener's parameter mappings are part of the script. If a mapping fails, or the workflow rejects the parameters it produces (WF-002), for example because a required value is missing or has the wrong type, the mistake is the script's, and its author has to change it. The listener MUST handle the event as it handles a workflow that fails (for HTTP, a 500 response; for a schedule, a run that failed), and MUST report it as an error that says what is wrong, since a workflow that rejects its parameters has not started and reports nothing. A listener that runs a failed workflow again, as the Kafka and AMQP listeners do, MAY instead handle the event as one it can't take, without running it again, since the same event would give the same parameters. It MUST NOT answer a client as if the client's event were at fault, such as with an HTTP 400: only a check of the event itself, such as an HTTP handler's validators or an OpenAPI document, rejects an event as not valid. A listener whose clients write the parameters themselves, against a schema it publishes from the workflow's `Params`, as the MCP listener's tools do (LMCP-002), MUST instead give the client the problems, since the mistake is the client's.
- **LSN-010** (MUST) All protocol-specific behavior, such as HTTP status codes and headers, MUST live in the listener and its route mappings, not in the workflow.

#### Responses

- **RSP-001** (MUST) Each route MUST define result mappings that turn a workflow result (WF-008) into a protocol response, including, for HTTP, the status code, headers and body.
- **RSP-002** (MUST) A listener MUST have a default response for workflow errors that does not leak internal details such as stack traces or connector credentials, which a script MAY replace with a response of its own (LHTTP-015). Routes SHOULD be able to map distinct workflow outcomes to distinct responses ([OQ-12](#oq-12-workflow-outcomes-and-errors)).
- **RSP-003** (SHOULD) A workflow SHOULD be able to produce its result before it finishes and continue processing, so that the listener can reply early (for HTTP, for example `202 Accepted`). This is the common pattern for durable workflows.
- **RSP-004** (SHOULD) A listener SHOULD let a client follow a run while it happens, where its protocol allows it: the start, an agent's text as its model writes it, and the events of the run that the script names, before the response. What a client sees beyond the answer MUST be the script's decision, per call, and nothing by default. An event MUST be sent only with the fields of its data that its manifest marks as safe to show (`x-tessere.public`, CORE-039), unless the script writes a form of its own. The HTTP listener does so with server-sent events ([listener-http SPEC](packages/components/listener-http/SPEC.md#streaming)), and the MCP listener with progress notifications ([listener-mcp SPEC](packages/components/listener-mcp/SPEC.md)). The design is in [the proposal](docs/proposals/streaming.md).

#### HTTP listener

- **LSN-005** (MUST) The HTTP listener (`listener-http`) MUST support routing on method and path with path parameters, and MUST make the path parameters, query, headers and body available to the route's parameter mapping.

For example, a route for `GET /orders/{orderId}` maps the path parameter `orderId` to the `orderId` parameter of a `get-order` workflow. The workflow returns a result containing the order, and the route maps that result to a `200 OK` response with the order as a JSON body. How a workflow reports outcomes such as "order not found", so that the route can map them to a `404`, is open ([OQ-12](#oq-12-workflow-outcomes-and-errors)).

A draft of validators for the HTTP listener, which check a request in a handler before it calls its workflow, each with the response it gives to a request that doesn't pass, is in [the proposal](docs/proposals/http-validators.md) and the [listener-http SPEC](packages/components/listener-http/SPEC.md#validators).

#### Other listeners

- **LSN-006** (SHOULD) The Standard Distribution SHOULD later include further listeners from the list in [1.4](#14-architecture-at-a-glance), and a schedule listener that starts workflows on a timer.

A draft of the schedule listener, `ScheduleListener`, which starts workflows and agents on a timetable of cron expressions, is in [the proposal](docs/proposals/schedule-listener.md) and the [listener-schedule SPEC](packages/components/listener-schedule/SPEC.md).

A draft of the OpenAPI listener, `OpenApiListener`, which serves the operations of an OpenAPI document, each implemented by a route by its operationId, and checks every request against the document before the route's handlers, and every response before it is sent, is in [the proposal](docs/proposals/openapi-listener.md) and the [listener-openapi SPEC](packages/components/listener-openapi/SPEC.md).

A draft of the filesystem listener, `FilesystemListener`, which starts workflows and agents when files are created, changed or deleted in a directory, is in [the proposal](docs/proposals/filesystem.md) and the [listener-filesystem SPEC](packages/components/listener-filesystem/SPEC.md).

A draft of the Kafka listener, `KafkaListener`, is in [the Kafka proposal](docs/proposals/kafka.md), with the Kafka connector and `@tessere/kafka`, which both build on. The listener is a member of a consumer group, whose routes run a workflow or agent for each message of their topics. It commits a message only once its handling has ended, and retries one that fails until it completes, unless its route skips it or moves it to a dead-letter topic. The [listener-kafka SPEC](packages/components/listener-kafka/SPEC.md) says what is implemented, and the [kafka SPEC](packages/components/kafka/SPEC.md) what the two share.

A draft of the AMQP listener, `AmqpListener`, is in [the AMQP proposal](docs/proposals/amqp.md), with the AMQP connector and `@tessere/amqp`, which both build on. The listener is a consumer of queues on brokers that speak AMQP 1.0, such as RabbitMQ and ActiveMQ, whose routes run a workflow or agent for each message of their addresses. It settles a message only once its handling has ended, and retries one that fails until it completes, unless its route hands it back to the broker, rejects it for the broker to dead-letter, or skips it. The [listener-amqp SPEC](packages/components/listener-amqp/SPEC.md) says what is implemented, and the [amqp SPEC](packages/components/amqp/SPEC.md) what the two share.

A draft of the gRPC listener, `GrpcListener`, is in [the gRPC proposal](docs/proposals/grpc.md), with the gRPC connector and `@tessere/grpc`, which both build on. The listener serves the unary methods of the services that `.proto` files declare, one route for each method, whose handlers run for each call as an HTTP route's do, each with its workflow or agent and its responders, which answer with a status, and with `OK` a response message that must fit the method's response type. It serves gRPC's health service, and server reflection when asked, over TLS, with mutual TLS, when it is given a certificate. The [listener-grpc SPEC](packages/components/listener-grpc/SPEC.md) says what is implemented, and the [grpc SPEC](packages/components/grpc/SPEC.md) what the two share.

A draft of the GraphQL listener, `GraphqlListener`, is in [the GraphQL proposal](docs/proposals/graphql.md), with the GraphQL connector and `@tessere/graphql`, which both build on. The listener serves a GraphQL schema over HTTP, as GraphQL over HTTP says, and checks each request's document and variables against it before anything runs. It resolves the schema's fields as GraphQL's servers do, with a resolver for each field it resolves, named by the field: in `Queries`, those of the query type, in `Mutations`, those of the mutation type, and in `Resolvers`, by type, those of the schema's other object types. A resolver runs for each value of its field that a request reads: its handlers, such as a check of a request's token, then the workflow or agent it calls, if any, then its errors, the first of which whose condition holds answers the field, and else its value, the result of its call unless it gives another, checked against the field's type. A field without a resolver reads the property of its name of its parent's value. In development, it serves GraphiQL, in which to read the schema and try requests in a browser. The [listener-graphql SPEC](packages/components/listener-graphql/SPEC.md) says what is implemented, and the [graphql SPEC](packages/components/graphql/SPEC.md) what the two share.

A draft of the SOAP listener, `SoapListener`, is in [the SOAP proposal](docs/proposals/soap.md), with the SOAP connector and `@tessere/soap`, which both build on. The listener serves the operations of a WSDL's service, in SOAP 1.1 and 1.2, document/literal and rpc/literal, one route for each operation, whose handlers run for each call as an HTTP route's do, each with its workflow or agent and its responders, which answer with a response message that must fit the operation's output, or with a fault, one the WSDL declares, with its typed detail, or one of SOAP's own. It checks each call's envelope, header blocks and message against the WSDL before anything runs, reads its WS-Security username token and timestamp and its WS-Addressing headers, publishes its WSDL when asked, and serves HTTPS, with mutual TLS, when it is given a certificate. The [listener-soap SPEC](packages/components/listener-soap/SPEC.md) says what is implemented, and the [soap SPEC](packages/components/soap/SPEC.md) what the two share.

### 3.5 Standard components

The component packages listed in [1.4](#14-architecture-at-a-glance) are the starting list. Also proposed are `workflow-temporal` (DUR-011), `listener-schedule` (LSN-006), now a draft in [the proposal](docs/proposals/schedule-listener.md), `listener-filesystem` and `connector-filesystem`, drafts in [the filesystem proposal](docs/proposals/filesystem.md), the listeners `listener-postgres`, on Postgres's notifications (`LISTEN` and `NOTIFY`), and `listener-mongodb`, on a collection's change streams, and the log sinks `sink-file` and `sink-splunk`, to a Splunk HTTP Event Collector; `sink-otel` (LOG-018) is a draft in [the OpenTelemetry proposal](docs/proposals/opentelemetry.md). Which components go into the Standard Distribution and which are commercial is open ([OQ-6](#oq-6-licensing-model)); the minimum for the Standard Distribution is set by DIST-003.

### 3.6 Status

Each component records its status in its own `SPEC.md` (NFR-011), such as [workflow](packages/components/workflow/SPEC.md#status), [listener-http](packages/components/listener-http/SPEC.md#status) and [logger](packages/components/logger/SPEC.md#status). Every component in [1.4](#14-architecture-at-a-glance) is scaffolded with placeholder classes for the types in its draft manifest.

### 3.7 Models and agents

An **agent** is a workflow whose steps a model chooses at run time, rather than the script's author. It gets instructions, a prompt and tools, which are the service's workflows and other agents; it runs the tools the model asks for, and returns the model's answer, checked against its result. Models are the LLMs agents think with, one component type per provider. The design, and the alternatives considered, are in [the proposal](docs/proposals/ai-agents.md).

To the runtime an agent is a workflow, so listeners, the `Processor` and the listener–workflow boundary (CORE-009, CORE-010) are unchanged. To the author it is its own thing:

| Concept          | In a script                                                                                | Specified in                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Model            | A type of kind `model`, such as `AnthropicModel` or `OpenAIModel`, directly in `Service`   | [agent SPEC, section 3](packages/components/agent/SPEC.md#3-models), and each model package                              |
| Agent            | `Agent`, of kind `agent`, directly in `Service`                                            | [agent SPEC, section 4](packages/components/agent/SPEC.md#4-agents)                                                      |
| Tool             | `Workflow(@id)` or `Agent(@id)` in an agent's `Tools`                                      | [agent SPEC, section 5](packages/components/agent/SPEC.md#5-tools)                                                       |
| Calling an agent | `Agent(@id)` in a listener's handler, `AgentStep` in a workflow; its result is `agent`     | [listener-http SPEC](packages/components/listener-http/SPEC.md), [agent SPEC](packages/components/agent/SPEC.md#6-steps) |
| One model call   | `PromptStep` in a workflow                                                                 | [agent SPEC, section 6](packages/components/agent/SPEC.md#6-steps)                                                       |
| Agents elsewhere | `McpListener`, which offers workflows and agents as MCP tools                              | [listener-mcp SPEC](packages/components/listener-mcp/SPEC.md)                                                            |
| Tools elsewhere  | `McpConnector`, whose tools workflows call and agents offer with `Connector(@id)`; a draft | [connector-mcp SPEC](packages/components/connector-mcp/SPEC.md), [the proposal](docs/proposals/mcp-connector.md)         |

A draft of memory for agents, in which an agent's conversation is kept by the service, in a store that a connector provides, and what an agent learns across conversations stays with the workflows that are its tools, is in [the proposal](docs/proposals/ai-agent-memory.md).

- **AGT-040** (MUST) An agent MUST be started like a workflow: by its id, with parameters, returning a result (CORE-009). A listener MUST NOT need to know whether it starts a workflow or an agent, beyond the call it writes and the value it keeps the result as.
- **AGT-041** (MUST) Tessere MUST run an agent's loop itself, calling a provider's official SDK for each turn, so that an agent's limits, checks, events and errors are the same whichever model it uses, and its tools run in the request's execution.
- **AGT-042** (MUST) Supporting another LLM provider MUST NOT need a change to the DSL, the runtime or Core: it is a component package with a type of kind `model` (MDL-001).
- **AGT-043** (SHOULD) The Standard Distribution SHOULD include the agent component, the Anthropic and OpenAI model types and the MCP listener.

## 4. Runtime

### 4.1 Responsibilities

The runtime, `@tessere/runtime`, is what every distribution is built on, and Tessere for TypeScript and Node.js developers. Anything a distribution does with a DSL script, a developer can do with the runtime in TypeScript. It provides the service locator and its service wiring, manages the service lifecycle, and integrates tools such as the debugger and telemetry exporters. The runtime is where technology-specific tools meet the technology-agnostic contracts of Core. It also holds the runtime engine, which runs a script with the DSL ([4.8](#48-the-runtime-engine)), so that every distribution runs scripts the same way. The `tessere` command, which `@tessere/distro` builds on the runtime engine and the CLI, gives every distribution the same commands ([5.3](#53-the-tessere-command)).

The runtime does not decide which components a service uses. Which components can be instantiated is declared in the service wiring, provided by whoever uses the runtime: the Standard Distribution ([section 5](#5-distributions)), a custom distribution, or a developer's own project. Its details are in [packages/runtime/SPEC.md](packages/runtime/SPEC.md).

- **FW-009** (MUST) The runtime MUST be usable as a library: a developer MUST be able to add `@tessere/runtime` and the components they need to their own Node.js project and do anything a distribution can do, wired up in TypeScript: register components, instantiate and configure listeners, connectors and workflows, and start and stop the service, without a script, the `tessere` command or a distribution.

`@tessere/framework` holds what such a developer needs beside the runtime: a service that gives components created with `new` what a distribution gives the components of a script, the execution context, the logger and an emitter for each, and runs them as `tessere run` does (FW-013 to FW-015, in [its SPEC](packages/framework/SPEC.md)). It makes the choices that a distribution makes, such as where the log goes, so that the runtime still makes none.

### 4.2 Service locator and service wiring

The **service wiring** says which components (services, in dependency injection terms) can be instantiated, how, and which other components are injected into each. It has two halves. Each component package publishes a **component manifest** with its types, their schemas and how to construct them (CORE-016). A distribution's **service definition**, a YAML file, lists the component packages it includes and the shared services, such as the logger, injected into them (CORE-022). The manifest format is specified in [packages/system/manifest/SPEC.md](packages/system/manifest/SPEC.md), and the service definition in [packages/system/core/SPEC.md](packages/system/core/SPEC.md#8-service-definition). A distribution's service definition is provided by whoever builds the distribution, and DSL authors never see it (DIST-007). Keywords in a script refer to the components it declares (DSL-002).

- **FW-001** (MUST) The runtime MUST provide a service locator from which components are instantiated by name, with the components they depend on injected.
- **FW-011** (MUST) The service locator MUST be configurable from a service definition (CORE-022) and the manifests of the component packages it lists (CORE-016). For library use, it SHOULD also be configurable in TypeScript (FW-009).
- **FW-002** (MUST) Which components a distribution offers, and how they are injected into one another, MUST be changed by changing its service definition, without changing the runtime's source code (DIST-006).
- **FW-004** (MUST) The runtime MUST expose the service wiring to tools: each component in it, with its description and configuration schema (CORE-006), so that scripts can be validated against it (DSL-013) and editor tooling can use it (DIST-005).

### 4.3 Instantiating components

Components are instantiated through the service locator, by the name they have in the service wiring, with the parameters they are configured with. When a distribution runs a script, the runtime engine does this for every component the script configures ([4.8](#48-the-runtime-engine)); a developer using the runtime as a library does it in TypeScript (FW-009).

- **FW-003** (MUST) When a component is instantiated through the service locator, the runtime MUST validate its parameters against the component's configuration schema (CORE-006), and MUST fail with a clear error, naming the component, if the name is not in the service wiring or the parameters are invalid. Before it validates them, it MUST convert a string where the schema expects a number, an integer or a boolean, if the string is written exactly as JSON writes that value, such as `"8080"` or `"true"` read from an environment variable (DSL-052). It MUST NOT convert anything else, so that `" 8080"`, `"0x1F"` or `"yes"` fail validation.
- **FW-012** (MUST) The runtime MUST deliver the events components emit ([logger SPEC, section 6](packages/components/logger/SPEC.md#6-events)). When it instantiates a component whose manifest names `$events` (CORE-020), it MUST give that instance an emitter that knows the instance's type and id and accepts only the events its type declares (CORE-039), and throws for any other. The emitter MUST give each event the message its type declares, or, for an event whose message is a run-time value, the message the component gives when it emits it, and MUST throw for a message given or left out otherwise (LOG-024). It MUST deliver each event to every subscriber the service wiring names (CORE-041), synchronously and in the async context of the code that emitted it, so that a subscriber can read the execution context (EXC-002, LOG-006). A subscriber that throws MUST NOT affect the component or the other subscribers (LOG-024). Data given as a factory MUST be built only when a subscriber reads it, and at most once (LOG-025). It MUST also offer each event to the progress channel of the code that emitted it, if that code has one (`PROGRESS`, EXC-006), when the channel accepts the event by its name and scope, with a copy of its data and the part of it that the manifest marks public (RSP-004). An event no channel accepts MUST NOT have its data built for it, and a channel that throws MUST NOT affect the component.
- **FW-018** (MUST) The runtime MUST be able to build a service model with **substitutes**, nodes built in place of nodes of the model, so that every reference to a node gets its substitute's instance, and in a **build session**, which builds each node only when it is first asked for, so that a build reaches only what is used. A test builds so, with its mocks in place of the script's definitions, only what its call uses (TEST-005, TEST-006).
- **FW-019** (MUST) When the runtime instantiates a component whose manifest names `$debug` (CORE-020), it MUST give that instance a debugger handle (CORE-049): while the service runs in debug mode (DBG-008), the one that the distribution's debugger (CORE-050) gives the instance, by its type, its id and its package; otherwise, and in a distribution without a debugger, the no-op handle, whose `enabled` is false, so that a component that isn't debugged builds nothing for its points.
- **FW-010** (SHOULD) The runtime SHOULD offer a typed TypeScript API for wiring up and configuring components, so that mistakes in code are found at compile time where possible.
- **FW-008** _Withdrawn._ Previously required the runtime to reload the script on change. Scripts belong to the `tessere` command; see CLI-009.

### 4.4 Service lifecycle

- **FW-005** (MUST) The runtime MUST manage the service lifecycle: initialize components, start listeners, and on `SIGTERM` or `SIGINT` stop listeners (LSN-002), finish or checkpoint in-flight executions, and release resources (CONN-005) before exiting.

#### Execution context

Everything that handles one incoming event runs in an **execution context**: the listener's handling of the event, the workflows it runs, and the components they call, directly or asynchronously. The execution represents the event, so it belongs to the runtime rather than to any component: the runtime keeps the executions and is the only one to start them. A listener marks where an execution begins, with the starter the runtime gives it, but never holds the store. Components read the execution through Core's `IExecutionContext`, so that what belongs to the event, such as the ids in a log record (LOG-006), is never passed from one component to another.

An execution holds the **values** expressions read by name: `config`, the service's global config; `session`, the event's session; `workflow`, the result of the workflow the listener ran for the event; `agent`, the result of the agent it ran; `vars`, the values the script stored for the rest of the execution; and the values its listener gives for the event, such as `request`. Which of them an expression may read is declared where the expression is written (DSL-092): workflow and step expressions read none of the event's (EXC-004).

- **EXC-001** (MUST) Every incoming event that a listener handles MUST be handled in an execution. Its session MUST have an `id` that the runtime makes, unique to it: the execution id of OBS-002. Beside the id, the session holds its attributes, which only its listener's session mapping gives (EXC-004). Tessere MUST NOT define any attribute, such as a correlation id.
- **EXC-002** (MUST) The runtime MUST keep the executions of a service in one store, with Node.js `AsyncLocalStorage`, and MUST give it to every component and shared service that names `$context` among its arguments (CORE-020, CORE-024), as `IExecutionContext`. Through it, code reads its session (`session`), the execution's values (`values`), where in the execution it runs (`scope`), and the values set for it under a key (`get`, EXC-006). It MUST NOT be able to start an execution, or set a value of one, through it. Every execution MUST have `config`, `session`, `workflow`, `agent` and `vars`, and outside an execution `values` MUST give `config`. A value set during an execution MUST apply to everything that runs in it afterwards, while values read earlier MUST NOT change.
- **EXC-003** (MUST) Only the runtime MUST start executions. The `Processor` MUST give each listener it starts a starter, `execute` in its `ListenerContext` (LSN-001), which runs a function in a new execution, with a new session id, `config`, the event's values the listener gives, no `workflow` or `agent`, and empty `vars`. The event's values MUST NOT be named as the values every execution has. The function MUST receive the execution, through which the listener that started it, and only that listener, sets values such as `workflow`; `config` and `session` MUST be set only by the runtime. An execution started inside another MUST start outside any workflow, without the other's values, and without the values kept under keys (EXC-006), but for those of the keys that are carried. A workflow that a listener runs outside an execution MUST run in an execution of its own, so that its records still name a session (OBS-002).
- **EXC-004** (MUST) A listener type MUST let a script give a session mapping: a block `Session`, whose attributes are evaluated as one run-time expression, with `config` and the event's values in scope, such as `request`. The runtime MUST evaluate it once for each event, inside the event's execution, and give the session what it gives beside its id. An attribute whose value is undefined MUST be left out, and an attribute named `id` MUST be left out and reported, since the id is the runtime's. A script's `Session` block that gives `id` MUST also be refused when the script is validated, for which the listener type's schema of `Session` lists `id` in `x-tessere.reservedKeys` (CORE-018, DSL-139). The runtime's check stays for a session mapping that no validation saw, such as one a TypeScript program gives (FW-009). A mapping that fails, or does not give an object, MUST NOT fail the event: the session then has only its id. The listener MUST report a mapping that failed, or gave `id`, as an event in that execution, before anything else. The session MUST NOT be in scope for workflow or step expressions, since data reaches a workflow only through its parameters (WF-002, LSN-008).
- **EXC-005** (MUST) The workflow component MUST add its workflow's id to the scope of the code the workflow runs, and each step's id while the step runs, and, while a for-each step runs its step for an item (WF-050), the item's position in the list, its `index`. A workflow that a step runs MUST replace the workflow id, and MUST name no step and no index until one of its own steps runs. A scope MUST apply only to the code run in it, and MUST NOT change the execution's values.
- **EXC-006** (MUST) A component MUST be able to keep a value for the code it runs, under a key (`ScopeKey`), which applies to everything that code calls, directly or asynchronously, unless the code sets another value under the same key. A key MAY be carried, so that its value also reaches the executions that code starts (EXC-003), as the debug session's current frame is, so that what a test's call runs is shown in the test's frame (DBG-013). Core MUST define the keys that components share, such as the app log's level (`APP_LOG_LEVEL`, LOG-014) and a run's progress channel (`PROGRESS`, RSP-004), so that the component that sets a value and the one that reads it need not depend on each other.

### 4.5 Configuration and secrets

- **FW-006** (MUST) The runtime MUST read runtime configuration from environment variables and MAY also read it from files.
- **FW-007** (SHOULD) The runtime SHOULD integrate with secrets providers through a component interface, with environment variables and mounted files as the built-in providers ([OQ-10](#oq-10-secrets)).

### 4.6 Debug sessions

In debug mode, the runtime collects the debug points that components trigger (CORE-011, DBG-011) into a debug session, and exposes that session to the VS Code extension ([section 6](#6-vs-code-extension)). The session is a component that a distribution names as its `debugger` (CORE-050): [`@tessere/debugger-dap`](packages/components/debugger-dap/SPEC.md), which the Standard Distribution wires, speaks the Debug Adapter Protocol over TCP. The runtime gives each component its handle (FW-019), finds in the service model the definitions that breakpoints go on, and starts the session once the service is built, before its listeners ([runtime SPEC](packages/runtime/SPEC.md)), as [the debugging proposal](docs/proposals/debugging.md) designs them.

- **DBG-012** (MUST) In debug mode, the runtime MUST provide a debug session that receives the debug points of all components in the service, pauses and resumes executions on the debugger's instructions, and speaks the Debug Adapter Protocol to the VS Code extension. The session MUST be a component, which a distribution wires as its `debugger` (CORE-050), and MUST speak the protocol over TCP, so that any editor with a client of the protocol can connect to it.
- **DBG-007** (MUST) Authors MUST be able to debug a script run locally (CLI-005), and SHOULD be able to attach to a service running in a container.
- **DBG-008** (MUST) Debug mode MUST be off by default, and MUST be turned on only by `tessere debug` and `tessere test --debug` (CLI-005, TEST-014): no variable, setting or script turns it on, so that an image whose command is `run` can't be debugged without being run differently. The debug session MUST listen on the loopback interface unless the command names another address ([Appendix C](#appendix-c-security)).
- **DBG-009** (SHOULD) Authors SHOULD be able to replay an execution from a snapshot, such as a failed durable execution, in the debugger.
- **DBG-013** (MUST) **Threads and stepping.** The session MUST show each execution as a thread, named after the event that started it, such as `GET /greet/Ada`, with the frames it is in as its call stack, innermost first, each at the place of the last point it reached. A frame that runs alongside its siblings, such as a step of a concurrent bundle, MUST run on a thread of its own. Each thread MUST pause and go on by itself, while the others go on. Step over MUST pause at the next point of the same frame, or, once that ends, of the frame that holds it; step into at the next point of any frame; and step out at the next point of a frame that holds the current one (DBG-003).
- **DBG-014** (MUST) **Masking.** The session MUST show the value of each secret (NFR-002) as `‹secret›`, wherever it appears in what it sends, and a component MUST show a value that a schema marks `sensitive` (WF-024) as `‹sensitive›` in what its points expose.
- **DBG-015** (MUST) **One process.** A service in debug mode MUST run in one process, whatever the number of workers it is given.
- **DBG-016** (SHOULD) **Time while paused.** A timeout that Tessere enforces itself, such as an agent's run's, SHOULD NOT count the time a thread spends paused. The clocks of other systems go on, such as a client's that waits for an answer, and the user guide says so.
- **DBG-017** (SHOULD) **The app log.** The session SHOULD write the records that the app log writes to the debug console, from the level the debugger asks for, each with the place of the frame its execution was at, as well as to the sinks ([OQ-22](#oq-22-logs-in-debug-sessions)).
- **DBG-018** (SHOULD) **A token.** While `TESSERE_DEBUG_TOKEN` is set, the session SHOULD answer a debugger nothing but `initialize`, `launch`, `attach` and `disconnect` until its `launch` or `attach` gives the token, and it SHOULD warn when it listens on an address that isn't a loopback one without a token.

### 4.7 Observability

Logging is provided by the logger component, which a distribution wires in as a shared service, not by the runtime ([logger SPEC](packages/components/logger/SPEC.md)). The runtime creates shared services and shuts them down with the service, so the logger can flush its sinks (LOG-012). It also delivers the events components emit to their subscribers (FW-012), of which the logger is one: that is how the app log is written (LOG-026).

- **OBS-001** _Withdrawn._ Previously required the runtime to provide an `ILogger` implementation that writes structured logs. The logger component does this (LOG-001 to LOG-033).
- **OBS-002** (MUST) Every log entry produced during an execution MUST include the workflow id, the execution id (the id of its session, EXC-001) and, where applicable, the step id and the attributes its listener's session mapping gives (EXC-004), such as a correlation id that a script defines.
- **OBS-005** (MUST) OpenTelemetry MUST be turned on or off with a single setting, and SHOULD be off by default. When on, it MUST be configurable through the standard OpenTelemetry environment variables (`OTEL_*`), such as the exporter endpoint ([Appendix B](#appendix-b-opentelemetry)).

The OpenTelemetry integration of [the draft proposal](docs/proposals/opentelemetry.md) is implemented, and the requirements it proposes wait for its acceptance. Core defines a contract that components record spans and metrics through. A component, [`@tessere/telemetry-otel`](packages/components/telemetry-otel/SPEC.md), implements it on the OpenTelemetry SDK, and a sink, [`@tessere/sink-otel`](packages/components/sink-otel/SPEC.md), exports log records over OTLP. The runtime gives each component a handle of its own, as `$telemetry`, starts the engine when a service starts, and flushes it last. `TESSERE_TELEMETRY` turns it on.

### 4.8 The runtime engine

The end user provides only a DSL script, and a distribution runs it. The logic that does this is the **runtime engine**, `Runtime` in `@tessere/runtime`, which every distribution's `tessere` command runs. When a distribution starts a service, for example with `tessere run`, the runtime engine:

1. Loads the distribution's service definition into the service locator (FW-011).
2. Has the DSL parse and validate the script (DSL-012), producing the service model (CORE-015).
3. Instantiates, through the service locator, each component the service model refers to, by its name in the service wiring and with the parameters the script gives it (FW-003). For example, a script that configures an `HttpListener` on host `localhost` and port `1234` makes the runtime engine instantiate the `HttpListener` entry of the service wiring with that host and port.
4. Starts the listeners.

The steps are split between the layers ([OQ-17](#oq-17-the-runtime-engine), resolved). The runtime loads the distribution into the service locator (`ServiceLocator`), which instantiates and validates each component from its manifest alone, builds the instances a service model describes through it (`Builder`), and runs the root instance, an `IService` (`Processor`, CORE-038), or an `IApp`, which it runs once for a command line. The DSL produces the service model. `@tessere/service` provides `Service`, which only holds the components. `Runtime` calls these in order, and every distribution's commands call it, so a custom distribution gets the same behavior.

A script whose root is an app (CORE-052) runs once for each command line, through `Runtime.invoke(script, invocation)` in place of `start`: it validates and builds the script as `start` does, starts debugging if asked to, gives the app the `ListenerContext` that a listener gets, runs the line, and closes the app's connectors once it is done (CONN-005), resolving with the exit code, or with the diagnostics of a script that doesn't validate. A line that runs no command, `--help`, `--version` or an empty line (CLI-016), doesn't need the app's whole `Config`: when it can't be evaluated, the line is answered by the app without what only its commands use. `start` refuses a script whose root is an app, and `invoke` one whose root is a service, each saying which runs it.

- **RT-015** (MUST) The runtime engine MUST validate the whole service model against the service wiring before it starts anything: every component the script refers to MUST exist in the service wiring, its parameters MUST match the component's configuration schema, and references between definitions MUST resolve. A script that fails validation MUST NOT start.

### 4.9 Status

`@tessere/runtime` provides `ServiceLocator`, the service locator: it is configured from a service definition with its packages' manifests, shared services and expression engines, or in code (FW-011), and instantiates types by name, validating their parameters against their schemas (FW-001, FW-003); `Builder`, which turns a service model into the values each component is instantiated from; and `Processor`, which starts and stops a service's listeners (FW-005). It delivers the events components emit to the subscribers the service definition names, and offers them to a run's progress channel (FW-012). `Builder` reads the files of `%file(...)%`, `%json(...)%` and `%yaml(...)%` when the service starts (DSL-052), parsing data as the DSL does when it validates. A block whose id is a reference, `Type(@id)`, receives the instance it refers to as `$target` (CORE-020). `ExecutionContextStore` keeps the executions of a service (EXC-001 to EXC-006): the service locator creates it, gives it to components and shared services as `$context`, and exposes it as `context`, and the `Processor` gives each listener a starter of executions in it, `execute`, and a resolver that runs the service's workflows by id. `Builder` builds substitutes and build sessions (FW-018), as `tessere test` does; `listenerContext` gives what a listener is started with from any source of the config and the workflows. The `Processor` does not track the executions in flight yet, which FW-005 needs to finish or checkpoint them. The `Processor` closes the service's connectors when the service stops, and `Builder` those it built when a build fails (CONN-005). In debug mode, the service locator gives each instance its handle, `$debug`, from the debugger a definition names under `debugger` (FW-019, CORE-050), and the runtime starts it once the service is built, in one process (DBG-015), as section 4.6 describes. Both phases of [the debugging proposal](docs/proposals/debugging.md#15-phases) are implemented: workflows, their steps, bundles, sub-workflows and connector calls, agents, their tools and the model calls of prompt steps, every listener, and tests and their mocks report their points to [`@tessere/debugger-dap`](packages/components/debugger-dap/SPEC.md), which meets DBG-012 to DBG-018, and the `SPEC.md` of every other component that is built says why it reports none (DBG-011), as the `specs` step of `npm run lint` checks. The session shows the app log in the debug console (DBG-017), and an agent's run leaves the time it spends paused out of its timeout (DBG-016). Telemetry works as [the draft proposal for OpenTelemetry](docs/proposals/opentelemetry.md) describes: the service locator gives each instance its handle, `$telemetry`, from the provider a definition names under `telemetry`, and the runtime starts the provider once a script is validated, and flushes it last. The typed TypeScript API (FW-010) does not exist either: library users create the instances with `new`, with what `Tessere` of `@tessere/framework` holds, or build a service model by hand.

The runtime also holds the runtime engine, `Runtime` ([4.8](#48-the-runtime-engine)), which runs scripts on a `Distribution`: its name, version and service definition, which `readDistribution` reads from the distribution's package (DIST-004), with the name the definition gives it to show, if any (DIST-011). The `tessere` command of `@tessere/distro` runs it with the distribution that each distribution's bin gives it ([5.3](#53-the-tessere-command)). Their details and status are in [packages/runtime/SPEC.md](packages/runtime/SPEC.md) and [packages/distro/SPEC.md](packages/distro/SPEC.md).

## 5. Distributions

Users install and run a distribution: the runtime, wired with a chosen set of components, with the `tessere` command of `@tessere/distro`. The Standard Distribution, `@tessere/tessere`, is the one the Tessere project publishes, with the standard components, and the one most users install and run. It contains no behavior of its own; everything it does comes from `@tessere/distro`, the runtime and the components it wires together, and it is built exactly as a custom distribution is, so it is also the example of how to build one.

The CLI Distribution, `@tessere/tessere-cli`, is the one it publishes for command-line apps (DIST-013), built the same way.

Organizations that need other components, or fewer, build their own distribution in the same way ([5.4](#54-building-a-distribution)).

### 5.1 The Standard Distribution

`@tessere/tessere` is an npm package like the runtime, Core and the components. Installed with npm, for example globally, it provides the `tessere` command:

```sh
npm install -g @tessere/tessere
tessere run --script ./service/index.tess
```

The package holds the Standard Distribution's service definition, depends on `@tessere/distro` and on the components it wires, and has a bin that runs the `tessere` command of `@tessere/distro` with this distribution. Every other part of the command comes from `@tessere/distro` and the runtime.

- **RT-010** (MUST) The Tessere project MUST publish the Standard Distribution as the npm package `@tessere/tessere`: its service definition, which wires the standard components (DIST-003), on `@tessere/distro` (DIST-001).
- **RT-011** (MUST) Installing `@tessere/tessere` MUST provide the `tessere` command ([5.3](#53-the-tessere-command)), whether it is installed globally or as a dependency of a project.
- **RT-012** (SHOULD) `@tessere/tessere` SHOULD contain only wiring: its service definition, its dependencies and a bin that runs the `tessere` command of `@tessere/distro` (RT-014). It SHOULD use only the public exports of the packages it depends on, as a distribution outside this repository would, so that a custom distribution gets the same behavior by wiring the same packages, and the Standard Distribution shows how to build one.
- **NFR-007** (MUST) The packages MUST run on the Node.js version in `.nvmrc` (Node 24 or later).

The CLI Distribution is built in the same way, for scripts that describe command-line apps (CORE-052), whose root is `App` of `@tessere/app`. Its command, `tessere-cli`, runs an app once for each command line, and can be installed beside the Standard Distribution's `tessere` (DIST-014):

```sh
npm install -g @tessere/tessere-cli
tessere-cli run --script ./app/index.tess -- quote --country NL
```

- **DIST-013** (MUST) The Tessere project MUST publish a distribution of command-line apps, the CLI Distribution, as the npm package `@tessere/tessere-cli` and as the image `ghcr.io/tesserehq/tessere-cli`, as it does the Standard Distribution (RT-010, RT-001): its root MUST be `App` (APP-001), its components those of the Standard Distribution that an app uses, without listeners, and its system log MUST go to stderr, so that stdout holds only what the app writes (CLI-008). [packages/tessere-cli/SPEC.md](packages/tessere-cli/SPEC.md) specifies it.

### 5.2 Docker image

The Tessere project also publishes the Standard Distribution as a Docker image, `ghcr.io/tesserehq/tessere`, on GitHub's container registry. It gives users who do not want to install Node.js the same `tessere` command, and it is what service images are built from. The image is built from the distribution's npm package, as npm installs it, with a Dockerfile that has nothing particular to the Standard Distribution, so a custom distribution builds its image with the same file, and can publish its package, its image, or both:

```
┌────────────────────────────────────────────────────────┐
│ Service image         FROM ghcr.io/tesserehq/tessere   │  built by Platform / BA team
│   + Tessere script(s)                                  │
├────────────────────────────────────────────────────────┤
│ Distribution image    ghcr.io/tesserehq/tessere        │  published by the Tessere project
│   Node.js + @tessere/tessere                           │  (or a custom distribution's image)
│   entrypoint: tessere                                  │
└────────────────────────────────────────────────────────┘
```

- **RT-001** (MUST) The Tessere project MUST publish a Docker image of the Standard Distribution, containing the Node.js runtime and `@tessere/tessere`, installed from its npm package, with the `tessere` command as its entrypoint. It MUST be published to GitHub's container registry, as `ghcr.io/tesserehq/tessere`, from each change to the `main` branch whose checks pass, tagged `latest` and `sha-<commit>`, and SHOULD be published for each released version, tagged with it.
- **RT-013** (MUST) The image MUST be usable in place of an installed `tessere` command: every command ([5.3](#53-the-tessere-command)) MUST work through `docker run`, with scripts mounted from the host at its working folder, `/work`, for example `docker run --rm -v "$PWD:/work" ghcr.io/tesserehq/tessere validate --script service/index.tess`.
- **RT-002** (MUST) A user MUST be able to build a service image with a Dockerfile that only selects the Standard Distribution's image, or a custom distribution's image, and copies the script in, for example:

  ```dockerfile
  FROM ghcr.io/tesserehq/tessere:1.0
  COPY ./service /app/script
  ```

- **RT-003** (MUST) The image's default command MUST validate the script at the image's script location, `/app/script/index.tess`, and start the service, failing fast with a clear error if validation fails.
- **RT-017** (SHOULD) The Tessere project SHOULD provide a script that runs the image as the `tessere` command, for users who have Docker but not Node.js: downloaded into a folder on the `PATH`, or into a project's folder, it MUST pull the image before its first run, run each command in the folder it is run from, with the folders a command's files are in mounted at the same paths as on the host, so that a path means the same in the container as on the host, as the user where the files a command writes would otherwise not be theirs, and pass its arguments, exit code and signals through, keeping stdout apart from stderr (CLI-008). It MUST give the command the environment it is run in, as an installed `tessere` gets it, but for the variables that set up the host's own system, such as `PATH`, which the container has its own of. The image it runs SHOULD be configurable, so that a custom distribution's image runs the same way.

### 5.3 The `tessere` command

The `tessere` command is provided by every distribution, through its npm package or its image: the Standard Distribution's, and a custom distribution's. `@tessere/distro` holds its CLI definition: the commands below and the code that runs each one, built on the runtime engine and the DSL. The general-purpose CLI (CLI-010) parses the command line and runs them. A distribution's bin runs the command with the distribution: its name, its version and its service definition. Because the command runs inside a distribution, it knows that distribution's components. A distribution's command is named after its package's bin (DIST-014): `tessere` for the Standard Distribution, and for a custom distribution that keeps the name, so that scripts, documentation and Dockerfiles work on any of them, and `tessere-cli` for the CLI Distribution, so that it can be installed beside the Standard Distribution. Two distributions whose commands have the same name can't both be installed globally on one machine, but each can be installed in a project of its own, or used through its image. This section calls the command `tessere` whatever its name.

- **RT-014** (MUST) `@tessere/distro` MUST hold the CLI definition for the `tessere` command: the commands in this section and their code. It MUST start the CLI with that definition, for the distribution it is given, and every distribution's `tessere` command MUST be that definition.

- **CLI-001** (MUST) `tessere validate <script>` MUST run full validation (DSL-012) and exit non-zero on errors, so that it can run in CI. It, `tessere run` and `tessere bundle` MUST take the script's project root (DSL-123), which defaults to the script's directory.
- **CLI-002** (MUST) `tessere run <script>` MUST start the service locally. For a script that describes an app (CORE-052), it MUST run the app once, with the command line that follows `--`, on the process's stdout and stderr, and exit with the app's exit code; `--watch` and `--workers` MUST be refused for an app, which runs once, in one process, and a command line MUST be refused for a service, and for the other commands.
- **CLI-003** (MUST) `tessere export components` MUST list the components a script can use in the distribution, with their descriptions and configuration schemas.
- **CLI-004** (SHOULD) `tessere test <path>` SHOULD run tests written for scripts: the test files of a directory, or one test file, each checked against the script that holds the file it tests (DSL-086), with connectors replaceable by mocks or recorded responses. The [test SPEC](packages/components/test/SPEC.md) specifies it with mocks (TEST-014); recorded responses are [OQ-51](#oq-51-recording-mocks). With `--debug`, it runs them in debug mode, for a debugger (TEST-014, DBG-008).
- **NFR-008** (MUST) Scripts MUST be testable without the real external systems, by replacing connectors with mocks (CLI-004), as the [test SPEC](packages/components/test/SPEC.md) specifies: a test replaces every connector and model of the script, mocked or not, and the workflows and agents it mocks (TEST-005).
- **CLI-005** (SHOULD) `tessere debug <script>` SHOULD start the service in debug mode (DBG-008), in one process (DBG-015), with the distribution's debug session (DBG-012), and SHOULD refuse to start in a distribution without one. It SHOULD take the project root, as `tessere run` does; `--debug-host` and `--debug-port`, where the session listens, `127.0.0.1` and 4711 by default; and `--no-wait`. Without `--no-wait`, it SHOULD wait for a debugger to set its breakpoints before it starts the listeners, so that no event goes past one. It SHOULD stop on `SIGINT` or `SIGTERM`, and when the debugger ends the service. For an app, it SHOULD run the app once in debug mode, with the command line that follows `--`, as `tessere run` does.
- **CLI-006** (SHOULD) `tessere init` SHOULD create a new project with an example script and a Dockerfile based on the distribution's image.
- **CLI-007** (SHOULD) `tessere format <script>` SHOULD apply the canonical formatting (DSL-016).
- **CLI-008** (MUST) CLI output MUST keep stdout for command results and write logs and progress to stderr.
- **CLI-009** (SHOULD) `tessere run` SHOULD be able to restart the service when its script changes, during local development, only when asked to, with `--watch` ([OQ-8](#oq-8-hot-reload)).
- **CLI-011** (SHOULD) `tessere bundle <script> <target>` SHOULD validate a script and, if it has no errors, write it to the target as one file that stands alone, with its imports and the files it reads included (DSL-125), so that a service can be deployed as one file. A target that is a directory MUST get a file named after the script. It MUST NOT write over one of the script's own files. A script MUST NOT need to be bundled to run (CLI-002).
- **CLI-014** (SHOULD) `tessere export skills --target <dir>` SHOULD write the distribution's skill for coding agents (SKILL-001) to the folder, or update the one that is there. It MUST name the distribution and its version in what it writes, and MUST change nothing that it didn't write itself (SKILL-005). It MUST NOT read a `.env` file or load a component's code, since the skill describes the distribution alone, as `tessere export components` does ([the distro SPEC](packages/distro/SPEC.md#5-the-skill)).

### 5.4 Building a distribution

A distribution is a pre-packaged runtime: the runtime wired with a chosen set of components. `@tessere/distro` brings the `tessere` command, and with the runtime, the runtime engine and the DSL; the distribution chooses the components scripts can use, which may include its own, such as a connector to a system only its organization has. A component it leaves out is not installed with it, so it can't be used, and doesn't add to what is deployed. The Standard Distribution is one, which includes the standard components. Tessere has no plugins: to extend Tessere, or to narrow it, you build components, wire them into your own distribution and publish it.

- **DIST-001** (MUST) A distribution MUST be an npm package that holds its service definition (DIST-007), depends on `@tessere/distro` and on the component packages it wires, and has a bin that runs the `tessere` command of `@tessere/distro` with the distribution (RT-014). It MUST be possible to publish it as an npm package, as a Docker image built from that package the same way as the Standard Distribution's image (RT-001), or as both.
- **DIST-006** (SHOULD) A custom distribution SHOULD be built on `@tessere/distro` alone, as the Standard Distribution is, reusing its CLI definition (RT-014) and the runtime engine, and choosing its components in its own service definition (FW-002). Building on another distribution's wiring, such as adding to or removing from the Standard Distribution's, is open ([OQ-5](#oq-5-distribution-build-tooling)).
- **DIST-002** (MUST) The project MUST document, and provide a template for, building a custom distribution: adding components, building the package and image, and publishing them ([OQ-5](#oq-5-distribution-build-tooling)).
- **DIST-003** (MUST) The Standard Distribution (`@tessere/tessere`) MUST contain at least the standard workflow component with its built-in durable backend, `listener-http` and `connector-http`.
- **DIST-004** (MUST) A distribution MUST carry a name and version, those of its npm package, that it reports at start-up, in the system log, in its export (DIST-005) and through `tessere --version`, and that scripts declare compatibility with (DSL-007). Its package's name identifies it, even when its service definition gives it another name to show (DIST-011).
- **DIST-011** (MUST) A distribution's service definition MAY give it a name for people to read, its `name`, such as `Tessere Standard Distribution`. The `tessere` command MUST show that name in place of the package's: in its help, with `--version` and in `tessere export components`. The system log, telemetry and the export MUST still name the package (DIST-004). A `name` that isn't text MUST be an error when the definition is loaded.
- **DIST-014** (MUST) A distribution's command MUST be named after its package's bin, in its help and its usage lines: the bin's name when the package has one bin named other than `tessere`, such as the CLI Distribution's `tessere-cli`, or the package's name without its scope when its bin is given as a path alone, and `tessere` otherwise.
- **DIST-007** (MUST) A distribution MUST include its service definition (FW-011), provided by the distribution maintainer. DSL authors MUST NOT need to see or change it.

A distribution's maintainer sets it up, and chooses its components, with the `distro` commands of the `tessere` command, which every distribution has from `@tessere/distro`, and which a maintainer first runs with the Standard Distribution's command, `npx @tessere/tessere distro init`, and afterwards with the distribution's own: `init` writes the bare minimum, with the command that the package's bin names, or `tessere` (DIST-014), and `update` brings the service definition in step with the components installed as its dependencies, while the rest of the definition stays the maintainer's (DIST-008 to DIST-010, [packages/distro/SPEC.md](packages/distro/SPEC.md)).

A distribution of command-line apps names `App` as its root (CORE-023), and depends on `@tessere/app` in place of `@tessere/service`; `tessere distro update` sets its root to `App` when it depends on the one and not the other.

- **DIST-005** (SHOULD) A distribution SHOULD be able to export its service wiring (FW-004) as a file, so editor tooling (DBG-010) can validate scripts without running the distribution. The export is for tools; DSL authors do not read it.
- **NFR-010** (SHOULD) Within a major version, a script that validates against a distribution version SHOULD validate and behave the same on later minor versions of that distribution.

### 5.5 Operations

- **RT-004** (MUST) Images MUST run as a non-root user and MUST NOT require privileged mode.
- **RT-005** (MUST) Images MUST run on any OCI-compatible container runtime and orchestrator. Images SHOULD be published for `linux/amd64` and `linux/arm64`.
- **RT-009** (MUST) Images MUST be built on the latest release, at that time, of a major version of Node.js that the packages run on (NFR-007), so that they have the fixes of Node.js and of its base image, and MUST NOT hold the base image's package managers for Node.js, npm, corepack and yarn, which only installing the distribution needs.
- **RT-026** (MUST) The images the Tessere project publishes MUST be scanned for known vulnerabilities: as a proposed change to the repository would build them, and regularly as published, those of the latest release and of the latest build of `main`, since new ones become known later. One of high or critical severity that has a fix MUST be fixed, or accepted with its reason on record. A published image doesn't change, so its fix comes with a new one.
- **RT-006** (MUST) The runtime MUST expose liveness and readiness endpoints. Readiness MUST reflect whether listeners have started and required connectors are healthy (CONN-006).
- **RT-007** (MUST) The runtime MUST shut down gracefully on `SIGTERM` (FW-005) within a configurable grace period.
- **RT-008** (MUST) There MUST be no plugin mechanism: the runtime MUST NOT load components that were not built into its distribution (NG1).

A draft of running a service on several workers, which are processes on one machine that share its CPUs and its listeners' ports, is in [the proposal](docs/proposals/workers.md). `TESSERE_WORKERS` sets how many workers there are, and a listener type declares whether it can run in more than one of them. `tessere run` implements it, as [the distro SPEC](packages/distro/SPEC.md#4-the-tessere-command) describes.

### 5.6 Status

`@tessere/tessere` provides the `tessere` command with `validate`, `run`, `debug`, `bundle`, `test` and `export` with `components` and `skills` (CLI-001, CLI-002, CLI-005, CLI-011, CLI-004, CLI-003, CLI-014), using the Standard Distribution's service definition in [packages/tessere/services.yaml](packages/tessere/services.yaml). It holds only its wiring: its bin runs the `tessere` command of `@tessere/distro`, which names the distribution and its version with `--version`, as Tessere Standard Distribution, the name its service definition gives it, and in the system log when a service starts, as `@tessere/tessere` (DIST-004, DIST-011, RT-012, RT-014). A custom distribution is built the same way (DIST-001, DIST-006), as [docs/distro.md](docs/distro.md) describes. [examples/hello](examples/hello/index.tess) runs end to end, and so does [examples/hello-agent](examples/hello-agent/index.tess), whose agent calls a workflow as its tool, and [examples/hello-mcp](examples/hello-mcp/index.tess), which offers workflows as MCP tools, and [examples/hello-mcp-client](examples/hello-mcp-client/index.tess), whose workflow and agent use them through the MCP connector of [the draft proposal](docs/proposals/mcp-connector.md), and [examples/hello-schedule](examples/hello-schedule/index.tess), whose workflows run on a timetable through the schedule listener of [another draft proposal](docs/proposals/schedule-listener.md); the Standard Distribution includes the agent component, the Anthropic and OpenAI model types and the MCP listener (AGT-043). `tessere test` runs a script's test files, `*.test.tess`, with mocks in place of its connectors, models, workflows and agents, through `@tessere/test`, as the [test SPEC](packages/components/test/SPEC.md) specifies; [examples/extended](examples/extended/index.test.tess) has a test file at every level. The Standard Distribution's image is built from the npm package with `npm run image`, checked in CI with `npm run test:image` (RT-001 to RT-004, RT-009, RT-013), and published from each change to `main` as `ghcr.io/tesserehq/tessere:main` and `:sha-<commit>`, for `linux/amd64` and `linux/arm64` (RT-005). CI releases the npm packages, through a Version Packages pull request, and tags the image of each release of the Standard Distribution with its version, its line and `:latest` (CONTRIBUTING.md, "Releasing"); no release is published yet. [packages/tessere/docker/tessere](packages/tessere/docker/tessere) runs it as the `tessere` command (RT-017). The Standard Distribution wires the OpenTelemetry engine, which `TESSERE_TELEMETRY` turns on, and offers `OpenTelemetrySink` to scripts, as [the draft proposal for OpenTelemetry](docs/proposals/opentelemetry.md) describes; its Docker script passes on `TESSERE_TELEMETRY` and every `OTEL_*` variable, with the rest of the environment. It wires the debug session of `@tessere/debugger-dap`, which `tessere debug` and `tessere test --debug` start (CLI-005, TEST-014, DBG-012), and its Docker script publishes the session's port to the host's loopback when the container has a network of its own. `tessere distro` sets a distribution up and keeps its service definition in step with its dependencies (DIST-008 to DIST-010), which the `distributions` step of `npm run lint` checks for the Standard Distribution; with it and the Standard Distribution as the example, DIST-002 is met in part. The CLI Distribution, `@tessere/tessere-cli`, provides the `tessere-cli` command, whose `run` and `debug` run an app once, with the command line after `--` (CLI-002, CLI-005, DIST-013, DIST-014); [examples/hello-app](examples/hello-app/index.tess) runs on it, and its image is published as the Standard Distribution's is. The other commands do not exist yet; see [packages/tessere/SPEC.md](packages/tessere/SPEC.md#status), [packages/tessere-cli/SPEC.md](packages/tessere-cli/SPEC.md#status) and [packages/distro/SPEC.md](packages/distro/SPEC.md#status).

## 6. VS Code extension

### 6.1 Purpose

The VS Code extension is where DSL authors write, validate and debug scripts. It is the user interface for capabilities that live elsewhere: debugging is defined by Core, implemented by components and collected by the runtime's debug session; validation uses a distribution's exported service wiring (DIST-005). The extension implements none of those, it connects to them.

The extension's details and status are in [packages/vscode/SPEC.md](packages/vscode/SPEC.md).

### 6.2 Debugging

The extension's debugger is specified in [section 1 of its SPEC](packages/vscode/SPEC.md#1-debugging): it launches a script with `tessere debug`, or attaches to a session that runs already, and VS Code speaks the Debug Adapter Protocol to the session itself.

- **DBG-001** (MUST) Tessere MUST provide a VS Code extension that debugs scripts by connecting to a service's debug session (DBG-012), whether the service runs locally or in a container (DBG-007).
- **DBG-002** (MUST) Authors MUST be able to set breakpoints in the script source on any definition that has a debug point, such as a route, a step or a connector call. Execution MUST pause at a debug point with a breakpoint.
- **DBG-003** (MUST) When paused, the author MUST be able to step over (run the current step), step into (enter a branch, loop or sub-workflow), step out, and continue.
- **DBG-004** (MUST) When paused, the author MUST be able to inspect what the debug point exposes, such as the workflow parameters, the state tree and each previous step's output, or a connector's request and response.
- **DBG-005** (SHOULD) When paused, the author SHOULD be able to evaluate expressions against the current state.
- **DBG-006** (SHOULD) Authors SHOULD be able to set conditional breakpoints and to break on step errors.

### 6.3 Editing

- **DBG-010** (MUST) The VS Code extension MUST show validation errors (DSL-012) as editor diagnostics, using the target distribution's exported service wiring (DIST-005). It SHOULD provide completion and hover documentation for component types, configuration and state references, preferably through a language server.
- **EXT-001** (SHOULD) The extension SHOULD provide syntax highlighting and formatting (DSL-016) for scripts.

A draft of errors as you type, completion and hover, in which the extension checks scripts with the DSL it bundles against the export of each project's distribution, `tessere export components --json` (DIST-005), is in [the proposal](docs/proposals/language-server.md). Its first phase, errors as you type, is implemented, and so is hover documentation.

- **EXT-002** (SHOULD) The extension SHOULD offer commands and launch configurations for the common CLI tasks: validate, run, test and debug (CLI-001, CLI-002, CLI-004, CLI-005). For debugging, **Tessere: Debug Script** SHOULD debug the script open in the editor, and **Tessere: Debug Tests** the test file open, or a folder's tests, each without a `launch.json` ([vscode SPEC, section 1](packages/vscode/SPEC.md#1-debugging)).

## 7. DSL

> This section is a starting point. The structural syntax of scripts is drafted in [packages/system/dsl/SPEC.md](packages/system/dsl/SPEC.md), based on [examples/extended/index.tess](examples/extended/index.tess). Expressions are written in the language of a registered engine, JavaScript by default ([OQ-2](#oq-2-expression-language)).

### 7.1 Purpose

The DSL is how BAs, EAs and SMEs describe a service. A script says which events the service listens for, which workflow each one starts, what each workflow's parameters and result are, what steps it runs and how data moves between them.

The DSL is implemented by the DSL, `@tessere/dsl` ([2.5](#25-the-dsl-manifest-and-schema)). It validates a script against the distribution's service wiring and turns it into a service model, from which the runtime engine starts the service ([4.8](#48-the-runtime-engine)). The DSL is part of the distributions only; a developer using the runtime as a library wires the service up in TypeScript instead (FW-009).

### 7.2 Working assumptions

- **A1.** A script is plain text in one or more files.
- **A2.** A script declares the distribution it targets.
- **A3.** A script defines component instances (such as connectors) and their configuration; workflows with their parameters, result and steps; and listeners with their routes and mappings.
- **A4.** Each block in a script names a component type from the manifests of the distribution's components, and is validated against that manifest. The DSL itself knows no component types (DSL-020).
- **A5.** Mappings and steps use an expression language to read the state and compute values ([OQ-2](#oq-2-expression-language)).
- **A6.** A script has a structural part, blocks that configure and group components, and a logic part, expressions between `{{ }}`. The structural syntax, whose structure is its indentation, is specified in the DSL's `SPEC.md` ([OQ-1](#oq-1-dsl-syntax)); expressions are written in the language of a registered engine, JavaScript by default ([OQ-2](#oq-2-expression-language)).

### 7.3 Content

- **DSL-001** (MUST) A script MUST be able to define listeners and their routes, including each route's parameter and result mappings; workflows with their parameters, result and steps; and component instances and their configuration.
- **DSL-002** (MUST) A script MUST refer to components by the names declared in the distribution's service definition (FW-011), never by package or file.
- **DSL-003** (MUST) The DSL MUST include an expression language for reading the state and computing values ([OQ-2](#oq-2-expression-language)). Expressions MUST NOT be able to run arbitrary code, access the file system or network, or reach outside the execution's state (NFR-003).
- **DSL-004** (MUST) Configuration values MUST be able to reference environment variables and secrets rather than containing them.
- **DSL-005** (MUST) A script MUST be able to span multiple files, with a defined way for one file to use definitions from another.
- **DSL-006** (MUST) A script MUST declare each workflow's parameters (WF-002) and result (WF-008) with types, so that route mappings and sub-workflow calls can be checked against them.
- **DSL-007** (MUST) A script MUST declare which distribution, and which range of distribution versions, it targets ([OQ-9](#oq-9-script-and-distribution-versioning)).

### 7.4 Authoring qualities

- **DSL-010** (MUST) A script MUST be plain text, so it can be stored, diffed and reviewed in git.
- **DSL-011** (MUST) A script MUST be declarative and readable by the BA, EA and SME personas. A reader MUST be able to tell what a workflow does without knowing TypeScript.
- **DSL-012** (MUST) The DSL MUST be fully validatable before deploy: syntax, references between definitions, component types, component configuration against the components' configuration schemas (CORE-006), route mappings and sub-workflow calls against the workflows' parameters and results, and expression syntax.
- **DSL-013** (MUST) The validation schema MUST be derived from the distribution's service wiring and the configuration schemas of its components (FW-004), so that a distribution's own components are validated in the same way as standard ones.
- **DSL-014** (MUST) The loader MUST keep the source location (file, line, column) of every definition, for error messages (WF-031) and the debugger (DBG-002).
- **DSL-015** (SHOULD) Validation errors SHOULD be written for the DSL author: they name the file and location, say what is wrong in domain terms and, where possible, suggest a fix.
- **DSL-016** (SHOULD) The DSL SHOULD have a canonical formatting, applied by a formatter, so scripts written by different people look the same.

### 7.5 Status

The structural syntax has a first draft in [packages/system/dsl/SPEC.md](packages/system/dsl/SPEC.md#status), and `@tessere/dsl` is scaffolded. Expressions are JavaScript by default ([OQ-2](#oq-2-expression-language)), checked and compiled by an expression engine.

### 7.6 Agents that write scripts

A coding agent that is asked to build a service has never seen the language, so it guesses. `tessere validate` accepts some of its wrong guesses, such as a read of a step that doesn't exist, so the agent can't tell that they are wrong. It has to be taught, in a way that stays true as the language and the components change.

- **SKILL-001** (MUST) Every distribution MUST export an agent skill, in the [Agent Skills](https://agentskills.io) format, that teaches a coding agent to write, check and test its scripts, with the blocks, engines and helpers that the distribution has, and no others (CLI-014).
- **SKILL-002** (MAY) A component package MAY ship a chapter of the skill, which says what its manifest can't: how its blocks behave, the mistakes that nothing reports, and how to test them ([CORE-016](packages/system/manifest/SPEC.md#1-component-manifests)). An organization's own components and distributions MAY have chapters in the same way.
- **SKILL-003** (MUST) The code that the chapters and the base of this repository show MUST be checked on the same commit: each excerpt is of a script that validates and whose tests pass, which `npm run lint` checks.
- **SKILL-004** (MUST) A chapter MUST stand alone: it names only its own blocks and those that every distribution starts with, since a distribution may have no other.
- **SKILL-005** (MUST) The skill MUST carry the distribution and the version it was exported from, and exporting it again MUST replace only what an export of the same distribution wrote.

The skill is implemented, in [packages/distro/SPEC.md](packages/distro/SPEC.md#5-the-skill), for the base and for the chapters of the service, the app, the workflow, the HTTP, gRPC, GraphQL, SOAP, Kafka and AMQP listeners and connectors, the PostgreSQL, MySQL, MongoDB, Neo4j and Redis connectors, the agent, the Anthropic, OpenAI and Bedrock models, the MCP listener and connector, the schedule listener, the filesystem and OpenAPI listeners and connectors, the test package and the JavaScript, Mustache and CoffeeScript expression engines, and those of the Standard Distribution and the CLI Distribution. A block whose package has no chapter is in the skill's index, with the command that describes it.

## 8. Roadmap

Proposed phases. Each phase is complete when its listed requirements' MUSTs are met. The order is open to discussion.

| Phase                            | Scope                                                                                                                                                                                                                                                                                    | Requirements                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0. Foundations**              | Core contracts and the service model; in-memory workflow engine; HTTP listener and connector; service locator and service definition; first DSL and runtime engine; `@tessere/tessere` with `tessere validate` and `run`                                                                 | VER, CORE (except CORE-011, CORE-014, CORE-049 and CORE-050), WF (except WF-040), CONN (except the OpenAPI and PostgreSQL connectors of CONN-007), LSN, RSP, DSL (after OQ-1), FW-001 to FW-006, FW-009 to FW-011, CLI-001 to CLI-003, CLI-008, CLI-010, RT-010 to RT-012, RT-014, RT-015, NFR-007 |
| **P1. Images and distributions** | Standard Distribution image, distribution template                                                                                                                                                                                                                                       | RT (except RT-010 to RT-012, RT-014 and RT-015), DIST, OBS-002, LOG (except LOG-018, LOG-041 and LOG-042)                                                                                                                                                                                          |
| **P2. Authoring and debugging**  | Debugging, in two phases: workflows over HTTP, with the debug session, `tessere debug` and the extension's launch and attach; then every component, `tessere test --debug`, the app log in the debug console and the extension's commands. Diagnostics; testing scripts; the agent skill | CORE-011, CORE-014, CORE-049, CORE-050, WF-040, DBG, EXT, CLI-004 to CLI-007, CLI-009, TEST, FW-018, FW-019, DSL-015, DSL-016, CLI-014, SKILL                                                                                                                                                      |
| **P3. Durable workflows**        | Durability in the standard `Workflow`                                                                                                                                                                                                                                                    | DUR-001 to DUR-010, DUR-012, LOG-042                                                                                                                                                                                                                                                               |
| **P4. Ecosystem**                | SQL and Kafka components, the OpenAPI connector, schedule listener, `TemporalWorkflow`, OpenTelemetry                                                                                                                                                                                    | CONN-007 (the OpenAPI and PostgreSQL connectors, and the SHOULD part), COAPI, CPG, LSN-006, DUR-011, OBS-003 to OBS-006, LOG-018, LOG-041                                                                                                                                                          |
| **P5. Agents**                   | Models, prompt steps, agents with workflows and agents as tools, the MCP listener, streaming runs to clients                                                                                                                                                                             | AGT, MDL, LMCP, RSP-004                                                                                                                                                                                                                                                                            |

## 9. Open questions

### OQ-1. DSL syntax

_Resolved._ Scripts are written in a custom textual language of blocks, attributes and schemas, whose structure is its indentation, two spaces for each level, with `-` for the items of a list and expressions between `{{ }}` (DSL-032). It is validated entirely from component manifests (DSL-020), so the cost of the parser and language server does not grow with the number of components, and it can tell an author where a line belongs, which a YAML parser cannot, since it knows no manifest. Schemas have a notation of their own, `name: type` (DSL-116). The syntax is specified in [packages/system/dsl/SPEC.md](packages/system/dsl/SPEC.md), and the design, with the alternatives considered, among them YAML itself, braces and closing keywords, is in [the proposal for scripts without braces](docs/proposals/indented-syntax.md).

The options considered at first were:

- **YAML (or JSON) with a JSON Schema**, with expressions embedded as strings. Familiar to many BAs and EAs, with existing parsers, editors and schema-based validation and completion in VS Code. Drawbacks: indentation errors, awkward multi-line expressions, and the line numbers needed for the debugger come from the YAML parser rather than a dedicated grammar.
- **A custom textual language** with its own grammar. Can be the most readable for non-engineers and give the best errors. Drawbacks: a parser, formatter and language server must be built from scratch, and authors learn a new syntax.
- **An internal DSL in TypeScript.** Strong tooling for free. Drawbacks: authors effectively write code, against G1 and DSL-011, and validation without running code is harder.

The decision should weigh DSL-010 to DSL-016 and the cost of DBG-010.

A first draft used braces for blocks and brackets for collections, before the syntax by indentation replaced it.

### OQ-2. Expression language

_Resolved._ An expression is written in the language of an **expression engine**. A distribution registers its engines under short indicators and names a default (CORE-035). An expression selects an engine with `(indicator){{ ... }}`, and `{{ ... }}` uses the default (DSL-098). The Standard Distribution registers three: `js`, the default, `mus` and `pour`.

- **`js`** (`@tessere/expression-javascript`): JavaScript, parsed with Babel. Scripts are written during development by the people who run the service, in the same position as a developer writing code, so authors are trusted. The engine is therefore a guard rail rather than an isolation boundary, which is how it meets DSL-003 and NFR-003: only an allowed subset of the language is accepted, an expression can only use names that are in scope, and the properties that lead to the `Function` constructor or to an object's prototype are refused, statically and at run time. Validating data from outside remains the job of the route's validators and of the author.
- **`mus`** (`@tessere/expression-mustache`): Mustache templates, for producing documents such as HTML and XML.
- **`pour`** (`@tessere/expression-coffeescript`): CoffeeScript, compiled to JavaScript that the `js` engine checks and evaluates, so it meets DSL-003 and NFR-003 in the same way.
- **Determinism (DUR-005):** the helpers offered to expressions leave out what differs between runs, such as `Math.random`, `new Date()` and lodash's `random`. Tessere's own helpers, `util.std`, never differ (CORE-053). A helper that a distribution mounts and that differs between runs, such as the Standard Distribution's `util.uuid()`, is marked as varying (CORE-051), and is refused where an expression must give the same value on every run, as in a workflow's steps and result, which a durable workflow replays (DSL-102). Elsewhere, such as in a listener's `Session`, it is allowed.
- **Ids that contain `-`:** JavaScript reads `-` as subtraction, so expressions use `state["resource-data"]` for them.
- **Names in scope:** `config` everywhere, and whatever else the manifests declare (`x-tessere.scope`, CORE-018, DSL-092), such as `process` in the service's `Config`, which holds what the distribution gives about the process that runs the service (CORE-045, DSL-130).

### OQ-3. Built-in durable storage

What does the standard `Workflow`'s built-in durable backend store snapshots in? Options include PostgreSQL, SQLite or files for single-instance use, or a pluggable store with one or more of these. Related: how multiple replicas of a service coordinate which instance resumes which execution.

### OQ-4. Temporal integration model

How does a `TemporalWorkflow` component map Tessere workflows onto Temporal? One candidate is a single generic Temporal workflow that interprets a Tessere workflow definition, with connector steps run as Temporal activities. Questions include how this meets Temporal's determinism rules, how script versions map to Temporal workflow versioning (DUR-008), and how signals and timers map to WF-011 and DUR-007.

### OQ-5. Distribution build tooling

_Resolved in part._ A distribution is an npm package that depends on `@tessere/distro` and on the components it wires, holds its service definition, and has a bin that runs the `tessere` command of `@tessere/distro`; its image is built from that package (DIST-001, DIST-006, RT-014, [5.2](#52-docker-image)). The Standard Distribution is built this way and serves as the example. A maintainer starts one with `tessere distro init`, and chooses its components as its dependencies, which `tessere distro update` brings its service definition in step with (DIST-008 to DIST-010). A distribution's command is named after its bin (DIST-014), `tessere` unless its maintainer names another before `init`, and two distributions whose commands have the same name can't both be installed globally on one machine: each is installed in a project of its own, or used through its image ([5.3](#53-the-tessere-command)).

Still open: whether a distribution can build on another's wiring, for example by extending the Standard Distribution's service definition, without depending on every package the other wires; whether the Standard Distribution moves to a repository of its own, made as `tessere distro init` makes one; and how the exported service wiring is generated and published (DIST-005).

### OQ-6. Licensing model

_Resolved in part._ The base of Tessere, every package of this repository, is open source under Apache-2.0: the permissive option in the table below ([1.6](#16-licensing)).

Still open: whether some parts are commercial, which, under which licenses, and how they fit with the base (NFR-001). The ideas below were the starting point for that discussion, not recommendations, and any choice needs legal review.

**Facts that shape the choice:**

- GPL obligations apply when software is _distributed_. An organization that builds a distribution and runs it only on its own infrastructure is generally not distributing it, so GPL-3.0 asks little of most enterprise users. An organization that ships images to customers is distributing them.
- Components run in the same process as the GPL-licensed runtime. A proprietary component distributed together with a GPL-3.0 runtime is therefore likely to raise license conflicts, unless the license grants an exception.
- To sell commercial licenses for code that is also released under the GPL, the Tessere project must hold the rights to all of it. External contributions then need a Contributor License Agreement (CLA) or copyright assignment.

**Licensing options for the open-source base:**

| Option                                         | How it works                                                                                                                                           | Trade-offs                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| GPL-3.0 with dual licensing                    | The base is GPL-3.0. Organizations that want to distribute proprietary distributions or components buy a commercial license for the base.              | A proven model. Needs a CLA. Offers little leverage over internal-only use.                                        |
| AGPL-3.0 with dual licensing                   | As above, but the AGPL also applies when users interact with the software over a network.                                                              | Matches a product that runs as network services. Many enterprises restrict AGPL software, which can slow adoption. |
| GPL-3.0 with a component exception             | The base is GPL-3.0, plus an explicit exception that lets components and distributions use any license (similar to the GCC Runtime Library Exception). | Removes the conflict for third-party and commercial components. Weakens copyleft for the base.                     |
| Permissive base (Apache-2.0 or MIT)            | The base is permissive; commercial value comes only from commercial components and services.                                                           | Easiest adoption, and matches Temporal (MIT) and much of the ecosystem. No copyleft protection for the base.       |
| Source-available licenses for commercial parts | Commercial components use a license such as the Business Source License, which converts to open source after a period.                                 | Code stays visible. Not open source while the restriction lasts.                                                   |

**Possible commercial offerings,** which can be combined:

- **Commercial components:** for example `TemporalWorkflow`, connectors to enterprise systems, or advanced durability features. They are distributed through a private npm registry and a commercial distribution image.
- **A commercial distribution:** the Standard Distribution plus commercial components, with long-term support releases.
- **Commercial tooling:** for example advanced debugging, replay or execution history in VS Code, or team features.
- **Services:** support contracts, training, building custom distributions, or a hosted or managed runtime.

**Questions to answer:**

- Which components and tools are commercial?
- How are commercial components licensed, distributed and enforced?
- What do the license terms mean for an organization's own components, distributions and scripts?
- Is a CLA in place before outside contributions are accepted?

### OQ-7. Services per image

Does one image run exactly one service (one script), or can it run several? Can one script define multiple listeners, such as HTTP and Kafka, in the same process?

### OQ-8. Hot reload

Should the runtime reload a changed script without restarting, and if so only in development (CLI-009) or also in production? What happens to in-flight executions?

_Resolved:_ the runtime doesn't reload a script in place. In development, `tessere run --watch` restarts the whole service when its script changes, so its connectors, listeners and ports are built again, and executions in flight end as they do on a normal stop (CLI-009). Watching is opt-in and never the default, so production has no reload mechanism of its own: a deployment that mustn't reload doesn't pass `--watch`.

### OQ-9. Script and distribution versioning

How does a script declare the distribution and versions it targets (DSL-007), and what happens when they do not match: refuse to start, or warn?

### OQ-10. Secrets

Which secrets providers are supported beyond environment variables and mounted files (for example Vault or cloud secret managers), and are they components in the distribution?

### OQ-11. Testing scripts

How do DSL authors write tests: in the DSL itself, in a separate test format, or as recorded request and response pairs? How are connectors mocked, and how are test results reported to non-engineers?

_Resolved:_ tests are written in the DSL, in `*.test.tess` files checked as part of the script, and run a step, a workflow, an agent or a listener's handling of one event, with mocks that replace the script's connectors, models, workflows and agents by their ids, so that no test reaches a real system. A failure says, in the author's terms, which expectation failed, where in the test file, and what the run did, in the app log's events. They are specified in the [test SPEC](packages/components/test/SPEC.md), and designed in [the proposal](docs/proposals/testing.md). Recorded responses, and results as data for other tools, are [OQ-51](#oq-51-recording-mocks) and [OQ-57](#oq-57-test-results-as-data).

### OQ-12. Workflow outcomes and errors

A workflow is protocol-agnostic (WF-009), but a listener often has to respond differently depending on what happened. For example, an HTTP route needs to tell "order found" (`200`) from "order not found" (`404`) and "order rejected" (`409`). How does a workflow express these outcomes in a way a route can map (RSP-002)? Options:

- **An outcome field in the result**: the result always carries a named outcome, such as `found` or `not-found`, declared by the workflow, and routes map each outcome to a response.
- **Declared error kinds**: the workflow declares the business errors it can end with, separately from its result, and routes map each kind to a response. Unexpected failures use the default error response.
- **Multiple named results**: the workflow declares several result shapes, one per outcome, and returns exactly one of them.

Related: whether outcomes are also how sub-workflows report to their callers (WF-005), and how durable workflows that reply early (RSP-003) report their final outcome.

_Partly resolved for HTTP:_ an HTTP handler's responders have conditions on the result, read as `workflow`, so a result with an outcome field, such as `status`, already selects a response (LHTTP-012). A connector gives a step the response to a call whatever outcome it reports (CONN-009), so such a field can come from a call's outcome, such as an HTTP status of 404 or a gRPC status of `NOT_FOUND`. A workflow that fails, or rejects its parameters, still gets the listener's default response, which a script can replace (LHTTP-015), but not one per kind of failure. So a request that an OpenAPI connector refuses (COAPI-009) is a 500 to the client, also when the mistake is the client's.

### OQ-13. Shared abstractions and base classes in Core

Core MAY hold shared abstractions and base classes (CORE-013, CORE-014). Which capabilities belong there, and in which form?

**Telemetry.** Components have OpenTelemetry built in (OBS-003, OBS-004). How do they reach it? Options:

- **An abstraction in Core:** Core defines its own small tracing and metrics interfaces, as it does for logging with `ILogger`, and the runtime provides an OpenTelemetry-backed implementation. Components never depend on OpenTelemetry packages.
- **Base classes in Core:** Core provides base classes that components extend, with the instrumentation built in, such as a span around every connector call.
- **The OpenTelemetry API directly:** components depend on `@opentelemetry/api`, which is vendor-neutral and does nothing until the runtime configures it.

The first two follow CORE-013 and keep components independent of OpenTelemetry. The second also removes repeated instrumentation code, at the cost of tying components to Core's class hierarchy.

A draft answer, the first option, is in [the OpenTelemetry proposal](docs/proposals/opentelemetry.md). It also keeps the current span in OpenTelemetry's own context rather than in the execution context, and gives a log record its trace and span ids through the execution context.

**Debugging.** _Resolved._ Core provides no base classes for debugging, but a contract, the debugger handle (CORE-014, CORE-049): the workflow's step runner and the code that calls connectors and models report most points, and the rest depend on each component's definitions, which a base class couldn't see ([the debugging proposal, section 7](docs/proposals/debugging.md#7-no-base-classes)).

**Execution context.** The runtime keeps executions with `AsyncLocalStorage` (EXC-002), and a component can keep a value of its own for the code it runs, under a key (EXC-006), as the workflow does for the app log's level. Should telemetry and debugging keep their context there too, such as the current span or a paused execution, or in a store of their own? Related: where a record's trace and span ids come from, and under which names a layout reads them, which the logger leaves until tracing is designed ([logger SPEC, section 8](packages/components/logger/SPEC.md#8-layouts)). _Resolved for debugging:_ a debugger keeps the frames of an execution in the execution context, under a key of its own (EXC-006, [core SPEC, section 5](packages/system/core/SPEC.md#5-debugging)). For telemetry it stays open.

**Other capabilities.** The same pattern may suit other functionality many components need. Candidates include configuration validation against a component's schema (CORE-006), retries with backoff (CONN-003), health reporting (CONN-006), and resolving secret references (CONN-004). Which of these belong in Core?

### OQ-14. Selecting a workflow implementation

How is the workflow implementation for a workflow chosen, for example `Workflow` or `TemporalWorkflow`: per distribution, per workflow in the script, or by runtime configuration? Can one service use several implementations at once? The answer determines what "no changes" means in DUR-012.

### OQ-15. Versioning minor versions

VER-001 puts all packages on the same major version, while minor and patch versions move independently. Should minor versions also move together, so that every Tessere package and image always has the same version number?

- **Major only (current rule):** packages release when they change, and a package declares the minimum minor versions it needs (VER-002). Fewer empty releases, but users see different version numbers across packages.
- **Fully in step:** every release bumps every package to the same version, even if unchanged. Users need to know only one number, such as "Tessere 1.4", at the cost of releases that change nothing in most packages.

The choice also decides how the release tooling is configured, such as Changesets' `fixed` or `linked` package groups.

### OQ-16. The DSL and CLI as system packages

The DSL and the CLI are system packages (DSL-017, CLI-010), and system packages never depend on the runtime (SYS-001). Questions this raises:

- **How does the CLI drive the runtime?** _Resolved._ The CLI is a general-purpose system package that does not drive the runtime. `@tessere/distro` holds the CLI definition, including the code of each command, and that code uses the runtime engine and the DSL directly (CLI-010, RT-014). Every distribution runs it.
- **Which Core interfaces does the DSL implement?** It produces service models (CORE-015) and validates scripts against the service wiring (DSL-013), so Core also needs an interface for reading the service wiring.
- **Does the runtime still depend on any component?** _Resolved._ It depends on one component, `@tessere/test`, which its runtime engine is built from with the DSL, and on the system packages `@tessere/dsl`, `@tessere/manifest` and `@tessere/schema`, which it reads scripts, manifests and values with. `@tessere/distro` adds `@tessere/cli` with `@tessere/console`, which its `tessere` command is built on. It provides no component types: a library user, or a distribution, wires every type it uses, `Workflow` included (FW-009).
- **How do services defined in code debug?** Debug points carry the source location of their definition in the script (CORE-011). For a service defined in TypeScript, the location could be the TypeScript source, debugged with the standard Node.js debugger, or library users may not get Tessere debugging at all. Until it is answered, a service defined in code isn't debugged: its components get the no-op debugger handle.

### OQ-17. The runtime engine

_Resolved:_ the runtime provides the loading, building and running of a service, which needs no knowledge of the root type beyond `IService` (CORE-038), and its runtime engine, `Runtime`, calls them for the `tessere` command of every distribution ([4.8](#48-the-runtime-engine)).

The runtime engine loads the service definition into the service locator, has the DSL parse the script, and instantiates and starts the components the service model refers to ([4.8](#48-the-runtime-engine)). Where does it live?

- **A Service component** that takes a project (the script's files and settings) and runs the steps. As a component, custom distributions reuse it as-is. This is the current proposal: a script's root block is `Service` (DSL-072, CORE-023), provided by a `@tessere/service` component.
- **The `tessere` command** (RT-014), with `tessere run`, `debug` and `test` each carrying out the steps.

Related: whether a project is also what `tessere init` creates (CLI-006), how the runtime engine finds the files of a multi-file script (DSL-005), and whether one project can define several services ([OQ-7](#oq-7-services-per-image)).

### OQ-18. Reusing definitions

_Resolved, for definitions in a collection:_ an alias, `Handler(@check)` or `Responder(@bad-request)` in a collection, stands for the definition of the same type with that id in a collection of an enclosing block, which is then one instance shared by both places (DSL-106, DSL-108). Still open: definitions outside collections, and how the debugger shows a definition that appears in several places.

A file can be imported into a collection more than once, and each import inserts its own copy (DSL-085). This lets routes share a definition such as an error responder, as the example script does with `import "./server-error.responder.tess"`. References (`@id`), on the other hand, point only at the root block's definitions (DSL-062). Should nested definitions, such as responders, validators or steps, also be reusable as one shared instance, referred to rather than copied? For example, a reference in a collection (`Responders [ @server-error ]`) to a definition in a shared collection of the service. Related: whether a component can be shared safely between routes at all, and how the debugger shows a definition that appears in several places.

### OQ-19. App logging in scripts

_Resolved:_ components emit events, declared in their manifests with a level that only the component's developer sets, and the logger writes them as app records ([logger SPEC, sections 6 and 7](packages/components/logger/SPEC.md#6-events)).

- **One log by default.** Until a script configures its app log, app records go with the system log: the same sinks and the same level (LOG-027).
- **App sinks.** A `Logger` block in `Service`, with a `Sinks` collection of its own (LOG-028).
- **Step logging.** The workflow component emits events when a step starts, ends and fails, and a `logLevel` attribute on a workflow or a step sets the minimum level while it runs (LOG-014). `logging = true` is dropped: setting the level is enough.
- **Logging on purpose.** A log step, `LogStep`, whose level and message are the author's (LOG-015).
- **The system log.** A script cannot change it (LOG-020).
- **Access logs.** They are events, so they belong to the app log (LOG-021).
- **Changing an event's level.** Not possible, for a script or a distribution (LOG-022).
- **Turning single events on or off by name.** Not provided. Levels, `logLevel` and the log step cover what is known to be needed.

Still open:

- **`logLevel` on other blocks.** Whether a route or a connector accepts it too, as workflows and steps do, so that an author can log more for one route or one connector.
- **The events of each component.** The logger SPEC proposes an initial list (section 6.4), to be adjusted as components are built, and the gray area between the two streams is settled per event there.

### OQ-20. App log fields and guardrails

The fields of app records are chosen by the author, within rules an organization sets (LOG-016). Open:

- **Fields.** _Resolved, as a draft:_ a layout for each stream says what a sink writes for each record, from the log record Tessere builds and the session, request, workflow and config it belongs to. The distribution sets the system log's, and a default for the app log, which a script's `Logger` block can replace ([logger SPEC, section 8](packages/components/logger/SPEC.md#8-layouts)). Without a layout, a sink writes the record as Tessere builds it, which has the names a layout reads. Each event declares the data it makes available (CORE-039).
- **Building on the distribution's layout.** Whether a script's layout can add fields to the distribution's, such as a customer id, rather than replace it as a whole (LOG-031).
- **Guardrails.** Where an organization's rules live, such as fields that are required, fields that are never logged, and personal data that is masked or hashed. Options: in the distribution, which an organization builds for itself (DIST-006) and authors cannot change; in the script; or in each sink. Proposed: the distribution sets the rules; the DSL checks a script's log fields against them when the script is validated, with positions (DSL-024); and the logger applies them, at run time, to what a layout gives.
- **Secrets and personal data.** How the logger recognizes, at run time, values that must not be logged (NFR-002): values marked as secret in the service model (CORE-026) and the state (WF-024), or workflow parameters marked as sensitive.
- **Audit logs.** Whether audit records, which must not be lost, are a third stream, or belong in a connector step whose failure fails the workflow.

### OQ-21. Log delivery limits and failures

_Resolved:_ delivery is out of band, and retrying is up to each sink (LOG-008 to LOG-011), within the limits of [the logger SPEC, section 4](packages/components/logger/SPEC.md#4-delivery):

- **The limit.** A sink holds at most 2048 records unless the operator changes it, counting every record it has not delivered: waiting to be sent again, waiting for its batch, or being sent (LOG-011).
- **What is dropped.** The newest record of the lowest level, among those the sink holds and the one it is given: debug records go before an error, and of two records of the same level, the later, which keeps the start of an outage (LOG-036).
- **Reporting.** The logger, never the sink, reports a sink that fails, records it drops and a sink that delivers again, as system records to the system log's other sinks, or on standard error when none is left, at most once a minute for each sink (LOG-039, LOG-040). Sinks tell it what they hold and drop (LOG-037). A metric of dropped records is to follow (LOG-041).
- **Shutdown.** The logger's flush stops at a deadline: 5 seconds, or sooner when the runtime says so, within the service's grace period (LOG-012, RT-007).
- **Batching.** A sink that delivers over a network sends batches of its own, by size and by time, one request at a time, and waits longer after each failure (LOG-038).
- **Durable executions.** A step run again on resume writes its records again, marked as another attempt; what is restored from a snapshot writes nothing (LOG-042).

### OQ-22. Logs in debug sessions

_Resolved._ In debug mode, the debug session writes the records that the app log writes to the debug console, from the level the debugger asks for, each with the place of the frame its execution was at, as well as to the configured sinks, which get them as before (DBG-017). It is one more subscriber to events (CORE-041), so no component changes for it. The records of tests are TEST-013's.

### OQ-24. Checking results in production

A workflow's result is checked against its `Result` schema every time it finishes (WF-008). A result that does not match is a mistake in the script, which development and tests should find; in production the check should never fail, so it only costs time. Should a distribution or an operator be able to turn it off, for example with an environment variable, and should parameters stay checked regardless, since they come from outside? Related: whether `tessere test` reports results that do not match even where the check is off (CLI-004).

### OQ-25. Conditions of reused responders

A listener-level responder can be reused in a handler as an alias, `Responder(@bad-request)`, which stands for the definition with its own condition (DSL-106). Often the place that reuses a responder wants a condition of its own, as in "answer with `bad-request` when the workflow says the request is invalid". Should an alias of a responder be able to give a condition, and only a condition, at the place it is written, without becoming a copy of the definition? Related: whether other aliases could override anything at all, and how a debugger shows such a responder.

### OQ-26. Helpers from the distribution

_Resolved:_ what expressions find on `util` is the distribution's. Its service definition mounts helpers on an expression engine, under `util` on the engine's shared service, as exports of packages or of files of its own, and marks those whose value differs between runs, which a workflow's steps can't use (CORE-051, DSL-102). Helpers are mounted on each engine, since engines call them in different ways: JavaScript's expressions call them with arguments, and Mustache's templates as lambdas (EXJS-012, EXMU-004). CoffeeScript runs on the JavaScript engine it is given, and shares its helpers (EXCS-001). The libraries that helpers come from are the distribution's dependencies: the Standard Distribution mounts helpers of its own on its JavaScript engine (RT-020), built on lodash and jsonpath-plus. Helpers remain beside the execution context (EXC-002), not on it. The design is in [the proposal](docs/proposals/util.md). Since then, Tessere reserves `util.std` for helpers of its own, which every engine of every distribution has, such as `util.std.url.encode` (CORE-053).

### OQ-23. Ids of nested definitions

_Partly resolved:_ responder and handler types take an optional id, which a listener's collections of reusable definitions require (DSL-109), and aliases refer to by it (DSL-106). Every responder type declares its id as required, but nothing refers to a responder by its id: references reach only the root block's definitions (DSL-062), and a route picks its responder by order and condition. The id is one more name for the author to invent, and it is why the example script writes `my-http-responder` in two routes. Should responders, and other nested definitions that nothing refers to, such as validators, have an optional id or none at all? Steps keep theirs, because `state.<id>` depends on it. Sinks have none, since nothing refers to them. What an id still offers is a name for the definition in logs, the debugger and diagnostics, which would otherwise have to identify it by its position. Related: how ids are checked for uniqueness (DSL-061), and whether nested definitions can be shared ([OQ-18](#oq-18-reusing-definitions)).

### OQ-27. Conversations and memory

An agent is stateless: earlier turns come in as its `messages`, from the caller. Should agents keep conversations themselves, and where: in a store reached through a connector, such as Redis or PostgreSQL, under a key the script gives?

A draft answer is in [the proposal](docs/proposals/ai-agent-memory.md). A `Conversation` block keeps an agent's conversation in a connector that implements a contract of Core for it, under a key whose every part must have a value. Memory across conversations stays with tools and workflows.

### OQ-28. Approving actions

How does a tool that changes something, such as a refund, wait for a person's approval: by failing the call until one is given, or by a durable wait for a signal (DUR-007)? Until this is decided, an agent's tools should be read-only or safe to repeat.

### OQ-29. Prompts in files

Long instructions are easier to write and review in a file of their own. Should the DSL offer a value read from a file, such as a Markdown file beside the script?

_Resolved:_ `%file("path")%` is a placeholder that reads a text file beside the script when the service starts, and `%json("path")%` and `%yaml("path")%` read the data a file holds (DSL-052). They can be written wherever a literal value can, such as an agent's `instructions`, not only in the service's `Config`. The path is relative to the script, and cannot leave the script's directory.

### OQ-30. Long runs over HTTP

An agent's run can take longer than a client waits. Should a listener reply early and let the client ask for the result (RSP-003), or stream the run's progress?

_Partly resolved:_ a run a client waits for, such as a chat, is streamed, where the script asks for it (RSP-004, [the proposal](docs/proposals/streaming.md)). Still open: replying early, for runs longer than a client stays connected, which needs the result kept until it is collected (DUR-002).

### OQ-31. Providers' own features

Providers offer tools of their own, such as web search, code execution and Anthropic's MCP connector, and features such as refusal fallbacks and other platforms (Amazon Bedrock, Google Vertex AI, Microsoft Foundry, Azure OpenAI). Should model types offer them in their `Config`, at the cost of agents being less neutral, or not at all?

### OQ-32. Durable agents

Should an agent save its conversation after each turn, and resume after a crash or a restart (DUR-002, DUR-003)?

### OQ-33. Handoffs

Agents work together by calling each other as tools, and workflows route between them. Is there a need for one agent to hand a conversation itself to another, as some agent frameworks do?

### OQ-34. Evaluator loops

Some tasks are best done by generating, critiquing and revising until the result is good enough. Should workflows get a step that repeats until a condition holds, or is a reviewer agent as a tool enough?

### OQ-35. The volume of a stream

A stream sends every event of a run that the script names, however many there are, apart from the rate of an agent's partial answers (RSP-004). A workflow that repeats a step for each item of a long list, once WF-011 exists, can emit thousands of events. Should a stream limit how many it sends, or how often, and should the limit be the script's to set? To be decided when such workflows exist, with what they need.

### OQ-36. Enums from data

A schema's `enum` lists its values in the script. Some lists live elsewhere and change while the service runs, such as the countries an organization ships to, or a customer's product codes. Should an enum be able to take its values from data, such as the result of a workflow, and if so, when are they read: once when the service starts, for each call, or cached for a time? Any answer has to deal with what a list in the script avoids:

- `tessere validate` can't check the defaults, examples and literal parameters that use the list (DSL-012).
- The contract that MCP clients and models see changes while the service runs (LMCP-002, AGT-010). Listeners whose protocols compile their schemas, such as GraphQL and gRPC, can't follow it at all.
- Reading the list can fail, so checking parameters could fail for a reason other than the parameters.
- A durable workflow replays its checks, so a list that changed can fail a check that passed before (DUR-005).
- A list that depends on another value, such as the regions of a country, needs schemas that depend on other values.

Until this is decided, a value that must match live data is checked in a step, which can end the workflow with an outcome of its own ([OQ-12](#oq-12-workflow-outcomes-and-errors)). Related: [the schema proposal](docs/proposals/schemas.md).

### OQ-37. Queries as tools for agents

A database connector could be a tool provider (`IToolProvider`), as the MCP connector is, so that an agent could run its queries: `Connector(@shop-db) { include = ["order-by-id"] }`. A query would need a description and a schema of its parameters for the model ([OQ-38](#oq-38-the-parameters-of-a-query)), and a query that writes would need approval ([OQ-28](#oq-28-approving-actions)). The OpenAPI connector could be one too: the operations of its document have names, descriptions and schemas of their input already.

### OQ-38. The parameters of a query

Should a `Query` declare its parameters, `Params { id = integer }`, so that `tessere validate` checks a step's `params` against them, as `keysOf` checks a workflow's (DSL-063), and so that a query has a schema as an agent's tool ([OQ-37](#oq-37-queries-as-tools-for-agents))? Until then, a step's `params` are checked when it runs, against the names its SQL uses (CPG-003).

### OQ-39. Checking a step's request when the service starts

A connector gets a request only when a step runs, so the SQL a step gives is checked when the step first runs, while a `Query`'s is checked when the service starts (CPG-005). Should Core add an optional `IConnector.prepare`, which gives a connector the part of each step's request known when the service starts, such as its `sql`, so that it is checked as a `Query` is? The HTTP connector could check its paths in the same way, and the OpenAPI connector the operation a step names, which it looks up when the step runs (COAPI-003), so that a misspelt `operationId` stops the start.

### OQ-40. Declared responses

A connector type declares its request, which `tessere validate` checks what a step gives it against (CONN-008), and may declare its response, which a test's mock of it is checked against (CORE-016, TEST-009). Should `tessere validate` check against the response what later steps read of it too, such as `state.order.row`, as it checks what they read of a workflow's result (DSL-122)? A row's columns would need the query's, which only the database knows.

### OQ-41. Operations on tables

Should a database connector offer operations on a table, for the simplest reads and writes without SQL, such as `operation = "select"`, `table = "orders"`, `where = { status = "open" }`? They would be a second, weaker query language beside SQL, without joins or aggregates, and their tables and columns could come from data, so they would have to be checked against the database's catalog.

### OQ-42. Transactions across steps

A transaction is one operation of a connector: the statements of one step (CPG-007). Should a transaction span steps? One that does waits for a workflow that can handle a failed step ([OQ-12](#oq-12-workflow-outcomes-and-errors)), and for durability (DUR-002).

### OQ-43. Large results

A step gets at most `maxRows` rows (CPG-007). Should a workflow be able to read a result in pages across steps, or hand it on as a stream, so that it can handle more?

### OQ-44. Changes to a database's schema

A statement is checked when the service starts, or when it first runs (CPG-005). A change to the database after that is found only by the statements it breaks, when they run. Should a connector check its statements again, and when?

### OQ-45. Procedures

`CALL` isn't one of the statements the PostgreSQL connector takes, since Postgres's `PREPARE` doesn't take it (CPG-005). Should a connector run procedures, and how would it check them?

### OQ-46. Signing in without a password

Should database connectors sign in in other ways, such as with tokens of a cloud provider's identity service in place of a password? Related: [OQ-10](#oq-10-secrets).

### OQ-47. The name `Query`

A `Query` may also insert, update or delete. `Statement` would be more exact, and `Query` is the word most people use. Which should scripts write?

### OQ-48. Ids that differ on every run

`util.uuid()` in a session mapping or a handler's `params`, and a session's id, can't be expected by a test. Should `tessere test` give them in a sequence, which would need the JavaScript engine to take its source of ids from the execution?

### OQ-49. Time in tests

A `DelayStep` waits for real, and a mock can't answer slowly to test a timeout. Should the delay step and the timeouts read a clock through the execution, which `tessere test` would make one that doesn't wait?

### OQ-50. Responses that follow from others

A Postgres response's `rowCount` and `row` follow from its `rows` (CPG-009), and a test's mock must give all three. Should a connector type be able to complete a mock's response, as it builds its own?

### OQ-51. Recording mocks

Should `tessere test` have a mode that runs against the real systems and writes the calls they answered as mocks, the "recorded responses" of CLI-004? A recording would have to leave out secrets, as events do (LOG-025), and personal data, which the author would have to point out.

### OQ-52. What the HTTP connector sends

A test's mock of a connector sees the request a step gives it (TEST-009). Should a test be able to check the URL and the headers the HTTP connector's `Config` adds, by intercepting the connector's `fetch`, as an option of its mock?

### OQ-53. Expecting events

Should a test be able to expect events, such as that a `LogStep` wrote its warning: a list of events that must have happened, in order, among the others?

### OQ-54. Matchers in examples and mocks

An example matches by the values it gives (TEST-008). Should one be able to hold a matcher, as Jest's `expect.any(String)` can stand for a value inside `toMatchObject`, such as an id in a reply's body that can be any text? The DSL has no form of a value that says "a matcher" rather than "this value", so a `Check` names such a value instead. A mock's call matches a request by example, and by an expression for the rest (TEST-009); `Check` blocks with `request` in scope could match one with matchers too, such as a request whose `body.total` is greater than 100.

### OQ-55. Coverage of a script

Should `tessere test` report the routes, handlers, responders and steps that no test ran?

### OQ-56. Evaluating agents

A test gives an agent the replies its mock of a model describes (TEST-011). Should agents also be evaluated, with real models and judgement rather than expected values, apart from tests?

### OQ-57. Test results as data

Should `tessere test` write its results as data, such as JUnit for CI and JSON for the VS Code extension's Test Explorer (EXT-002)?

### OQ-58. Checking more of a test file

The DSL checks that `config.x` names a key of `Config`, but not that `fixtures.x` names a fixture: a name that isn't one reads `undefined`, which an example then expects to be missing. And `tessere test` checks a test's `step` before it runs (TEST-004), which the DSL could check if `within` could reach the steps of a workflow at every depth. Should `tessere validate` check both?

### OQ-59. Streamed replies in tests

An HTTP test that asks for server-sent events gets them as the body's text (LHTTP-020). Should its reply hold the events instead?

### OQ-60. Tests in parallel

The executions of a service share one store, so tests run one after another. Should they run in parallel, and what would each need of its own?

### OQ-61. The debug port

`tessere debug` listens on port 4711 by default, the port of the Debug Adapter Protocol's own examples (CLI-005). Is another less likely to be taken?

### OQ-62. A token for every address

Should a debug session that listens on an address other than the loopback one require a token (DBG-018), rather than warn without one? In a container on a network of its own, the session listens on all the container's addresses, though its port is published to the host's loopback only.

### OQ-63. Breakpoints on a connector

Should a breakpoint on a connector's definition pause at every call of it, from any step or tool? The session would find the connector's definition by its id.

### OQ-64. Breakpoints on a listener

Should a breakpoint on a listener's definition pause at each of its events?

### OQ-65. Changing values while paused

Should the author be able to change a value while paused, such as a parameter or a step's value, as the protocol's `setVariable` allows?

### OQ-66. A connector's own debug points

Should a connector report points within a call, such as the request the HTTP connector sends, after its `baseUrl` and headers, and each retry? Related: [OQ-52](#oq-52-what-the-http-connector-sends).

### OQ-67. Consuming while paused

The clocks of other systems go on while an execution is paused (DBG-016). The Kafka listener reads on while one of its messages is paused, so it stays in its group, and the messages of its other partitions run; a rebalance meanwhile gives the paused message's partition to another member, which handles the message again. The AMQP listener's paused message stays unacknowledged, and the broker delivers it again if the connection is lost. Should the two listeners stop consuming while one of their messages is paused?

### OQ-68. Reloading a script while debugging

Should `tessere debug` restart the service when its script changes, as `tessere run --watch` does (CLI-009, [OQ-8](#oq-8-hot-reload))?

### OQ-69. Debugging several workers

A service in debug mode runs in one process (DBG-015). Is a debug session for each worker ever worth it?

### OQ-70. Config beside every point

The debugger shows the service's config beside every point. Secrets are masked by their values (DBG-014), so a value derived from one shows. Should **Config** be left out, and only expressions read it?

### OQ-71. Frames of For each and Branch

_Resolved._ A switch step (WF-049) runs the step of the case it chose in a frame of its own, named after the switch and the case, and a for-each step (WF-050) runs each item in a frame of its own, named after the for-each step and the item's index, as `ForEachStep(users) › Item 3`, on a thread of its own when runs overlap ([section 6 of the workflow SPEC](packages/components/workflow/SPEC.md#6-debugging), [the ForEachStep proposal](docs/proposals/for-each-step.md)).

### OQ-72. Failures that a Catch handles

Should **Failures** pause at a failure that a Try/Catch ([#143](https://github.com/TessereHQ/tessere/issues/143)) handles, or only at one that reaches the listener, as a debugger's filters for caught and uncaught exceptions do? It pauses at every failure, at its first point, before a Catch could handle it.

### OQ-73. A case that stores nothing

A `LogStep` or an `AssertStep` as the only step of a switch's case makes the switch store `null` (WF-049), which is unlikely to be meant: a log in a branch belongs before or after the step that gives the value, in a bundle. Should `tessere validate` warn about a case whose step stores nothing? A case allows one, as a bundle does.

### OQ-74. Cases that match a computed value

A case's `equals` and `oneOf` are literals (WF-049), so that `tessere validate` can check the cases against each other (DSL-137), and a case can't depend on the state. Should they take an expression, for a value known only when the service runs, such as one from `config`? Until then, the switch's `value` can be computed against it, as `{{ state.tier === config.vipTier ? "vip" : state.tier }}`.

### OQ-75. A limit for a target system

A for-each step's `concurrency` (WF-050) limits the runs of one step. Several for-each steps, those of the workflows they run, and other executions of the same workflow can still send a target system more calls at once than it takes. Should a connector take a limit of its own, on the calls it has in flight, across everything that calls it? From [the ForEachStep proposal](docs/proposals/for-each-step.md), section 15.

### OQ-76. Several items for each run

A bulk API takes many items in one call. Should a for-each step (WF-050) give each run a group of items, as `chunk = 100`, with `item` a list? Until then, its `collection` can group its list itself.

### OQ-77. A snapshot for each item

A durable workflow persists its state after each step (DUR-002), and a for-each step (WF-050) is one step, so a workflow resumed after a crash runs every item again (DUR-004). Should it persist a snapshot after each item, so that it resumes where the for-each was? To be decided with durability.

### OQ-78. The index in a stream's events

A client following a run gets the events it names, with `workflow` and `step` (RSP-004), and the events of what a for-each step's runs do repeat for each item. Should their default form give the item's `index` too? To be decided with [OQ-35](#oq-35-the-volume-of-a-stream).

### OQ-79. Several roots

A distribution names one root (CORE-023): the Standard Distribution `Service`, and the CLI Distribution `App` (DIST-013), so a team that builds both services and apps installs both. Should a distribution be able to name more than one, so that a script's first block says which it is? The DSL already tells a main file by the type of its first block (DSL-072). It would change CORE-023, DSL-072, the export's `root`, `tessere distro update` and the VS Code extension. From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-80. What the CLI could read

An app reads its command line as `@tessere/cli` does (APP-002, CLI-012), which is what the `tessere` command needs. Each of these but the last would change the CLI, and the `tessere` command with it: refusing a directive the command doesn't know, which it ignores today, so that a mistyped `--wieght` gives the default weight; saying which argument or option is wrong, rather than only that one is; an exit code of its own for a line that can't be read, such as 2, as many tools give, in place of 1; positional arguments, values written `--weight=2.5`, and options given more than once, as a list; typed values, such as numbers, checked before the workflow sees them, where today they are text; and commands within commands, as `teashop customer show`, which the CLI reads (CLI-015), but an app's script can't describe yet. From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-81. Checking directives when a script is validated

`tessere validate` doesn't run components' code (CORE-017), so it doesn't see two parameters whose names or directives meet: the app refuses them when it is built (APP-006), when it first runs. Could a manifest keyword for values that are unique across blocks let the DSL check them? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-82. Settings only some commands need

Every run that runs a command evaluates the whole `Config` and builds every component (CORE-052), so a secret that only one command needs must be set for every command; only `--help`, `--version` and an empty line do without it (CLI-016). Could a placeholder that isn't set fail only the commands whose expressions reach it? The DSL knows what each expression reads, and a build of only what a command reaches, which the proposal's third phase plans, would know what a command reaches. From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-83. Asking while an app runs

Prompts, confirmations and passwords would make an app interactive, which NG5 and a workflow's parameters, fixed when it starts (WF-002), both rule out today. A confirmation can be a `--yes` switch and an output's condition. Should an app be able to ask? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-84. Formats of output

An output writes text as it is and anything else as JSON (APP-011). Should apps get tables and YAML, and a convention such as an `--output` option that every command of an app has without declaring it? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-85. Shell completion

Should an app, and the `tessere` command, write completion for bash, zsh and fish from their CLI definitions (CLI-012)? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-86. Files of settings

An app's users may want a file of settings of their own, such as `~/.config/teashop/config.yaml`. A `Config` reads only the environment and files relative to the project root (DSL-123). Should an app read such a file, and where would it be looked for? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-87. A quiet app log by default

A command that fails reports itself twice on a terminal: in its output, for the user (APP-012), and in the app log, as `command.failed` and the failure of its workflow or agent, for whoever collects the log (APP-015). The CLI Distribution's log goes to stderr from `warn` up (DIST-013). Should an app's app log be off until its `Logger`, or a variable, turns it on? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-88. Exit codes from errors

A command that fails exits with its `Output(failed)`'s code, or 1 (APP-012, APP-014). Could an error's `code` (CORE-004) choose the exit code, without an output, or a condition, for each? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-89. A precompiled script

A packaged app is valid when it is packaged, but every run parses and validates it again (CORE-052). Could a package carry its service model, for a distribution of the same version? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-90. Scripts as executables

A script whose first line is `#!/usr/bin/env -S tessere-cli run --script` would run as `./teashop.tess quote --country NL`, if the DSL skipped such a line, and `run` took the arguments after the script as the app's (CLI-002). Should it? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-91. One file to install

Node.js's single executable applications could give an app as one file, to run without Node.js installed, if they can hold the distribution's packages and their native modules. Should an app be shipped that way? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-92. A command that serves

A command such as `teashop serve`, which starts listeners and runs until it is stopped, would make an app a service too. Until then, an app and a service share their workflows by importing the same files (DSL-081). Should a command be able to serve? From [the apps proposal](docs/proposals/app.md#16-open-questions), section 16.

### OQ-93. Checking the requests a mock answers

In `tessere test`, a mock stands in for a connector (TEST-009). So a test's requests to an OpenAPI connector aren't checked against its document (COAPI-009), and a mock's response is checked only against what the connector type declares, not against the operation's. Should a mock ask the connector it replaces to check a request, and the response it is given? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-94. Checking responses against a document

The OpenAPI connector gives a step the response as it came (COAPI-002). The other system may stray from its own document, and a step that fails after its call succeeded invites a retry that repeats the call. Should the connector be able to check responses, as the OpenAPI listener's `checkResponses` does, off by default or only as a warning? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-95. Applying a document's security schemes

The OpenAPI connector doesn't apply the document's `security`: credentials are headers of the connector, or API keys that a step gives (COAPI-007). Should it add them itself, from settings named after the document's schemes, and refuse a call without them? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-96. A document's servers

Every call of an OpenAPI connector goes to its `baseUrl`, and the document's `servers` are not read (COAPI-002). Should `baseUrl` be optional for a document with one absolute server, and should an operation's own servers mean anything? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-97. An OpenAPI document from a URL

An OpenAPI connector's document is a file of the project (COAPI-001), so that it is reviewed, versioned and bundled with the script. Should it also come from a URL? It would need a timeout, credentials, a cache, and a rule for a document that changed. From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-98. OpenAPI documents in several files

A document must be one file, for the OpenAPI connector (COAPI-001) and for the OpenAPI listener: one in several files is bundled first, with another tool. Should `@tessere/openapi` follow a `$ref` to another file of the project? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-99. Multipart and file bodies

The OpenAPI connector sends JSON, text and forms (COAPI-008). `multipart/form-data` and files need the HTTP connector to send them first, and forms with nested values need a rule for how they are written. Which should it send, and how does a script give a file? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-100. Reserved characters and spaces in a query

The OpenAPI connector doesn't read a query parameter's `allowReserved`, which asks for characters such as `/` and `:` to be sent as they are, and it sends a `spaceDelimited` list with `+` for its spaces, where OpenAPI writes `%20`. Should it send both as the document says, for a server that reads only that? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

### OQ-101. Large OpenAPI documents

An OpenAPI document is read and validated as a whole when the service starts (COAPI-001), though a service may call few of its operations. Only the schemas of those it calls are compiled (COAPI-004). Should a large document cost less, such as by checking only what is called? From [the OpenAPI connector's proposal](docs/proposals/openapi-connector.md#12-open-questions), section 12.

## Appendix A. Glossary

| Term                      | Definition                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core**                  | The definition of interfaces used by components.                                                                                                                                                                                                                                                                                    |
| **Component**             | A building block that implements one or more `core` interfaces, published as its own package. Connectors and listeners are components; so is the workflow engine.                                                                                                                                                                   |
| **Component manifest**    | A YAML file in a component package that declares the types it provides: their kind, a JSON Schema for their blocks, and how to construct them. The DSL validates scripts against manifests.                                                                                                                                         |
| **Connector**             | A component that talks to another system on a workflow's behalf: an HTTP call, an SQL query, a Kafka message. Implements `IConnector`.                                                                                                                                                                                              |
| **Listener**              | A component that receives incoming events, such as HTTP requests or Kafka messages, matches each to a route, maps the event to the workflow's parameters, starts the workflow, and maps the workflow result to a protocol response. Implements `IListener`.                                                                         |
| **Workflow**              | A named, ordered set of steps that takes workflow parameters and produces a workflow result. A workflow knows nothing about the protocol that started it. Implements `IWorkflow`; `Workflow` is the standard implementation.                                                                                                        |
| **Agent**                 | A workflow whose steps a model chooses at run time, with the service's workflows and other agents as its tools. Implements `IWorkflow`; `Agent` in `@tessere/agent`.                                                                                                                                                                |
| **Model**                 | A component that calls an LLM provider for agents and prompt steps, such as `AnthropicModel` or `OpenAIModel`. Implements `IModel`, which `@tessere/agent` defines.                                                                                                                                                                 |
| **Tool**                  | A workflow or an agent that an agent may call, listed in its `Tools`. There is no tool type of its own.                                                                                                                                                                                                                             |
| **Turn**                  | One call of an agent's model, which answers, or asks for tools.                                                                                                                                                                                                                                                                     |
| **Progress channel**      | What a listener gives the code of a call, under the key `PROGRESS`, so that a client can follow the run: its start, an agent's text and the events the script names (RSP-004). `IProgress` in Core.                                                                                                                                 |
| **Public field**          | A field of an event's data that the component's manifest marks as safe to show to clients (`x-tessere.public`). Only public fields reach a client by default.                                                                                                                                                                       |
| **Workflow parameters**   | The values a workflow declares it expects as input, each with a name and type. They are the workflow's only input.                                                                                                                                                                                                                  |
| **Workflow result**       | The output a workflow declares it returns. It tells a listener what to expect, so the listener can map it to a response.                                                                                                                                                                                                            |
| **Schema**                | The shape of a value, written in a script's `Params`, `Result` and `Output` blocks in the schema language of scripts: its type, its properties and the limits on it. Tessere checks values against it, and exports it as JSON Schema for MCP clients and models.                                                                    |
| **Property**              | One entry of an object schema, written `name: type` below its schema: required unless a `?` follows its name, with an optional default, `= value`.                                                                                                                                                                                  |
| **Format**                | A named kind of string a schema can require, such as `email` or `date`: built in, or added by a distribution.                                                                                                                                                                                                                       |
| **Rule**                  | A condition that a workflow's or an agent's parameters must meet besides their schema, written in its `Params`' `Rules`, with the error to report when it doesn't hold.                                                                                                                                                             |
| **Step**                  | One unit of work in a workflow. Each step has a type (connector, branch, loop, ...) with its own behavior. Implements `IStep`.                                                                                                                                                                                                      |
| **State**                 | The tree of values a workflow execution builds up: the parameters, and each step's output under that step's id. Implements `IState`.                                                                                                                                                                                                |
| **Snapshot**              | A serialized form of state at a point in time, used by workflow implementations to persist and restore an execution.                                                                                                                                                                                                                |
| **Execution**             | One run of a workflow for one set of parameters, with its own id and state.                                                                                                                                                                                                                                                         |
| **Debug mode**            | A way of running a service in which components trigger the debugger at their debug points. Off by default.                                                                                                                                                                                                                          |
| **Debug point**           | A moment, defined by a Core interface, at which a component in debug mode triggers the debugger and exposes data, such as a listener receiving an event. The debugger may pause there.                                                                                                                                              |
| **Debug session**         | The component that a distribution names as its `debugger`, through which a service in debug mode reports its debug points to a debugger, such as VS Code's, over the Debug Adapter Protocol, and pauses where the debugger says.                                                                                                    |
| **Frame**                 | In debugging, the part of an execution that one definition runs, such as a listener's event, a workflow's run or a connector's call. Frames nest, and the debugger's call stack shows them, innermost first.                                                                                                                        |
| **Thread**                | In debugging, an execution, or a part of one that runs alongside the rest, such as a step of a concurrent bundle, which pauses and goes on by itself.                                                                                                                                                                               |
| **Script**                | One or more DSL documents that together define a service: its listeners, routes, workflows and component configuration.                                                                                                                                                                                                             |
| **Service**               | Has two meanings, so it is always used with the words around it. On its own, and in _service model_ and _service lifecycle_, it means the microservice a script defines. In _service locator_, _service definition_ and _service wiring_, it has its dependency injection meaning: a component the service locator can instantiate. |
| **Service model**         | The parsed form of a script: the components it configures and their parameters, workflows, and listeners with their routes and mappings. Produced by the DSL; the runtime engine starts the service from it. Defined in Core.                                                                                                       |
| **Runtime engine**        | `Runtime`, in `@tessere/runtime`: the logic that loads a distribution's service definition, has the DSL parse the script, and instantiates and starts the components the script configures. Every distribution's `tessere` command runs it. Not to be confused with the workflow engine.                                            |
| **Service definition**    | A YAML file, part of a distribution, that configures the service locator: which component packages are included, and the shared services injected into their components. Provided by the distribution maintainer; DSL authors never see it.                                                                                         |
| **Service wiring**        | The components a distribution can instantiate and how they are injected into one another, as declared by its service definition and its components' manifests. Scripts are validated against it.                                                                                                                                    |
| **Service Locator**       | The runtime's dependency injection container. It is configured from a service definition and instantiates components by name, injecting their dependencies.                                                                                                                                                                         |
| **Runtime**               | `@tessere/runtime`: what every distribution is built on, and Tessere for TypeScript and Node.js: anything a distribution can do, wired up in TypeScript. Provides the service locator and its service wiring, the service lifecycle, tool integration and the runtime engine.                                                       |
| **`@tessere/distro`**     | The base of every distribution: the `tessere` command, with its `distro` commands, which set a distribution up and keep its service definition in step with its dependencies.                                                                                                                                                       |
| **Distribution**          | A pre-packaged runtime: an npm package that holds a service definition, depends on `@tessere/distro` and on the components it wires, and provides the `tessere` command; published as that package, as a Docker image built from it, or as both. To customize Tessere, an organization builds its own.                              |
| **Standard Distribution** | The distribution published by the Tessere project: `@tessere/tessere`, the runtime wired with the standard components. It provides the `tessere` command and is also published as a Docker image built from its package. Most users start here.                                                                                     |
| **Durable workflow**      | A workflow whose execution state is persisted so that it can resume after a crash or restart, and can wait for long periods.                                                                                                                                                                                                        |
| **Durable backend**       | The mechanism a workflow implementation uses to persist and resume durable executions: the built-in backend of `Workflow`, or an external platform such as Temporal used by `TemporalWorkflow`.                                                                                                                                     |
| **System log**            | The log of Tessere as an engine, for the engineers who run Tessere and build components. Its structure is fixed by Tessere.                                                                                                                                                                                                         |
| **App log**               | The log of the application a script describes, such as a request, the state of a step or a functional error, for authors and end users. Written by the logger from the events components emit.                                                                                                                                      |
| **Event**                 | Something that happened in a component that concerns the application, such as `request.completed`. Declared in the component's manifest with a fixed level, emitted by the component, and written to the app log if the script asks for that level.                                                                                 |
| **Log sink**              | A component that delivers log records to one destination, such as the console, OpenTelemetry or Splunk. Implements `ILogSink`.                                                                                                                                                                                                      |

## Appendix B. OpenTelemetry

Tessere supports OpenTelemetry. For an end user it is a switch: turn it on, point it at a collector, and traces and metrics flow from every component that supports them. This appendix gathers what that means across layers; the requirements live in the layer they constrain.

| Where                                                                                                                                                                  | What it provides                                                                                                                                                                                                | Requirements                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Listeners ([3.4](#34-listeners))                                                                                                                                       | A span per incoming event, with the session's id, and the values of its `Telemetry`; trace context extracted from the event where the protocol supports it.                                                     | OBS-003, LSN-007, LSN-011                       |
| Workflow ([3.2](#32-workflow))                                                                                                                                         | A span per execution, and per step tried, with the result of its condition; execution counts, durations and outcomes.                                                                                           | OBS-003, OBS-004                                |
| Connectors ([3.3](#33-connectors))                                                                                                                                     | A span per call; trace context injected where the protocol supports it; call, latency and error metrics.                                                                                                        | OBS-003, OBS-004                                |
| All components                                                                                                                                                         | Nothing built for telemetry while it is off.                                                                                                                                                                    | OBS-006                                         |
| All components                                                                                                                                                         | Spans that mirror the script: one for each block that acts, or whose condition is tested, named as the script writes it and nested as the blocks nest, with the protocol's spans at the edges.                  | OBS-011                                         |
| All components                                                                                                                                                         | Values that the script names in `Telemetry`, and the kinds the operator captures, off by default, on failed or refused spans by default, masked and bounded                                                     | OBS-012 to OBS-016                              |
| The engine ([`@tessere/telemetry-otel`](packages/components/telemetry-otel/SPEC.md)) and the OTLP sink ([`@tessere/sink-otel`](packages/components/sink-otel/SPEC.md)) | The session's id and values on every span of its run, and on every exported record, masked and capped                                                                                                           | OBS-017                                         |
| The engine ([`@tessere/telemetry-otel`](packages/components/telemetry-otel/SPEC.md)), through the distribution's `services.yaml`                                       | The capture settings, `TESSERE_TELEMETRY_CAPTURE`, `TESSERE_TELEMETRY_CAPTURE_WHEN` and `TESSERE_TELEMETRY_CAPTURE_HEADERS`, and the masking of secrets in all a span records                                   | OBS-014, OBS-015                                |
| Runtime ([4.7](#47-observability))                                                                                                                                     | The on/off switch, configuration through `OTEL_*` variables.                                                                                                                                                    | OBS-005                                         |
| Logs ([logger SPEC](packages/components/logger/SPEC.md))                                                                                                               | Log records exported by a sink, `sink-otel`, with trace and span ids from the execution context, and as attributes the session's id and values, as on its spans, and the fields that the stream's layout gives. | LOG-018, OBS-002, OBS-017, SOTEL-001, SOTEL-008 |

Open: whether components use the OpenTelemetry API directly or a Core abstraction ([OQ-13](#oq-13-shared-abstractions-and-base-classes-in-core)). [The draft proposal](docs/proposals/opentelemetry.md) recommends a Core abstraction, which a component, `@tessere/telemetry-otel`, implements on the OpenTelemetry SDK; the repository implements it so, pending the proposal's acceptance.

## Appendix C. Security

These requirements apply to every layer.

- **NFR-002** (MUST) **Secrets.** Secrets MUST NOT be required in scripts, MUST NOT appear in logs, traces or error responses, and SHOULD be redacted in snapshots shown to users and in the debugger. In traces, no component puts a secret on a span, and the telemetry engine masks the script's secrets in every string it records, as text; what isn't caught is OBS-015's.
- **NFR-003** (MUST) **Expression safety.** Evaluating an expression MUST NOT be able to run arbitrary code or access anything outside the execution's state. Script authors are trusted ([OQ-2](#oq-2-expression-language)): this protects against mistakes in scripts and against data from outside, not against a script's author. Expression evaluation SHOULD be bounded in time and memory.
- **NFR-004** (MUST) **Secure defaults.** Debug ports, administrative endpoints and verbose error output MUST be off by default.

Related requirements in the layers: CONN-004 and DSL-004 (secrets by reference), WF-024 (redaction), RSP-002 (no internal details in error responses), DBG-008 (debugger off in production), DBG-014 (secrets and sensitive values masked in the debugger), TOTEL-021 (secrets masked in traces), DBG-018 (the debug session's token), RT-004 (non-root images), RT-009 (images on the latest Node.js, without npm), RT-026 (images scanned for known vulnerabilities), CPG-002 (SQL fixed when a script is written).

A connector whose requests hold statements in a language of their own, such as SQL, fixes them when the script is written and sends the values of a run apart from them, so that data can't change a statement: the PostgreSQL connector's SQL can't be an expression, which `tessere validate` refuses in it, and the values reach the database only as parameters, never in the text of a statement (CPG-002).

The debug session of `tessere debug` listens on `127.0.0.1`, on port 4711 by default, and on another address only when the command names it (DBG-008). It takes one debugger at a time, and, while `TESSERE_DEBUG_TOKEN` is set, only one that gives the token (DBG-018). Whoever connects to it can evaluate expressions in the service, with the service's access, since the engines' checks protect against mistakes and data from outside, not against whoever writes the expressions (NFR-003): its port is for the people who debug the service, and across a network, an SSH tunnel or `kubectl port-forward` carries it, since the protocol isn't encrypted. It shows the value of each secret as `‹secret›`, and what a schema marks `sensitive` as `‹sensitive›` (DBG-014), though a value derived from a secret isn't caught, and it writes nothing that points expose to the log.
