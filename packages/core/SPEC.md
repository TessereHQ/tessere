# @tessere/core specification

This document specifies `@tessere/core` in detail. It is part of the Tessere specification: read [section 2 of the top-level SPEC.md](../../SPEC.md#2-core) first, which explains Core's role and the rules that apply to it. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a skeleton. The interfaces will be specified here as they are designed.

## 1. Component contract

Every component exposes an id, a description, a type and its configuration (CORE-001), as `IConnector` and `IListener` already do through `getId()`, `getDescription()`, `getType()` and `getConfig()`. Configuration is a `Config`, currently `Record<string, unknown>`. Each component type publishes its configuration schema (CORE-006) in its package's component manifest ([section 7](#7-component-manifests)).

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
- **CORE-034** (MUST) Core MUST define the logging contracts that the logger and log sinks share ([logger SPEC](../components/logger/SPEC.md)): the log record (`LogRecord`), with its level (`LogLevel`), its stream (`LogStream`: `system` or `app`) and its log context (`LogContext`: trace, correlation, execution, workflow and step ids, and the component that wrote it); the store that holds the log context across asynchronous calls (`ILogContextStore`); and the sink interface (`ILogSink`). These contracts MUST NOT depend on OpenTelemetry (LOG-018).

## 5. Debugging

To be specified. Each interface above will state its debug points and what it exposes at each, as set out in CORE-011; for v1 these may be shaped around VS Code debugging. Whether Core also provides abstract base classes that implement them (CORE-014) is open ([OQ-13](../../SPEC.md#oq-13-shared-abstractions-and-base-classes-in-core)).

## 6. Shared abstractions

To be specified. Which shared abstractions or base classes Core provides (CORE-013), starting with telemetry, is open ([OQ-13](../../SPEC.md#oq-13-shared-abstractions-and-base-classes-in-core)).

## 7. Component manifests

> First draft, together with the [DSL component specification](../components/dsl/SPEC.md).

A component manifest describes the types a component package provides, and how to instantiate each one: one JSON Schema for the type's blocks, covering their attributes, their data and the components they hold, and the constructor arguments and method calls that build an instance. It is the component's half of the service wiring. The distribution's service definition ([section 8](#8-service-definition)) supplies the other half: which packages are included, and the shared services injected into them.

Because the manifest lives in the component's package, every distribution that includes the component gets the same rules, and custom components bring their own. The DSL component validates scripts against manifests ([DSL SPEC](../components/dsl/SPEC.md)), the runtime engine instantiates components from them, and editor tooling and `tessere components` (CLI-003) read them.

A type's `schema` describes a block of that type as a JSON object. Each property is one entry of the block, and its name decides how it is written in a script (DSL-034):

| Property                                                | Written in a script as           | Example                       |
| ------------------------------------------------------- | -------------------------------- | ----------------------------- |
| Lower-case name, any schema                             | An attribute                     | `timeout = 30`                |
| Upper-case name, `type: object`                         | A data child, holding attributes | `Config { port = 8080 }`      |
| Upper-case name, `x-tessere.component`                  | A component child                | `Handler { ... }`             |
| Upper-case name, `type: array` of `x-tessere.component` | A collection of components       | `Routes [ Route(a) { ... } ]` |

An example for `@tessere/connector-http`:

```yaml
# packages/components/connector-http/manifest.yaml (excerpt)
types:
  HttpConnector:
    kind: connector
    export: HttpConnector
    description: Calls HTTP APIs.
    id: required
    schema:
      type: object
      properties:
        description: { type: string }
        Config:
          type: object
          properties:
            baseUrl:
              {
                type: string,
                format: uri,
                x-tessere: { expression: instantiation },
              }
            timeout: { type: integer, minimum: 1, default: 30 }
            headers:
              type: object
              additionalProperties:
                { type: string, x-tessere: { expression: instantiation } }
          required: [baseUrl]
          additionalProperties: false
      required: [Config]
      additionalProperties: false
    construct:
      args: [$id, description, Config, '@Logger']
```

And for `@tessere/listener-http`, with a nested type, component children, and a collection injected through a method call:

```yaml
# packages/components/listener-http/manifest.yaml (excerpt)
types:
  HttpListener:
    kind: listener
    export: HttpListener
    id: required
    schema:
      type: object
      properties:
        description: { type: string }
        Config:
          type: object
          properties:
            port: { type: integer, minimum: 1, maximum: 65535 }
            host: { type: string, default: '0.0.0.0' }
          required: [port]
        Routes:
          type: array
          minItems: 1
          items: { x-tessere: { component: { type: Route } } }
      required: [Config, Routes]
    construct:
      args: [$id, description, Config, '@Logger']
      calls:
        - method: setRoutes
          args: [Routes]
    types:
      Route:
        kind: route
        export: Route
        id: required
        schema:
          type: object
          properties:
            method: { enum: [GET, POST, PUT, PATCH, DELETE] }
            path: { type: string }
            Validators:
              type: array
              items: { x-tessere: { component: { kind: validator } } }
            Handler:
              x-tessere: { component: { kind: handler }, scope: [request] }
            Responders:
              type: array
              minItems: 1
              items: { x-tessere: { component: { kind: responder } } }
              x-tessere: { scope: [request, result] }
          required: [method, path, Handler, Responders]
        construct:
          args: [$id, method, path, Validators, Handler, Responders]
```

The `Handler` a route accepts is a type of its own, provided here by `@tessere/project` so that every listener's routes can use it. Its schema declares that `workflow` is required and must reference a workflow, and that the keys of `params` must match that workflow's `Params`:

```yaml
# packages/components/project/manifest.yaml (excerpt)
types:
  Handler:
    kind: handler
    export: Handler
    id: none
    schema:
      type: object
      properties:
        workflow: { x-tessere: { reference: workflow } }
        params:
          type: object
          additionalProperties: { x-tessere: { expression: runtime } }
          x-tessere: { keysOf: { reference: workflow, collection: Params } }
      required: [workflow]
      additionalProperties: false
    construct:
      args: [workflow, params]
```

These are excerpts. Each component package's own `manifest.yaml`, such as [listener-http/manifest.yaml](../components/listener-http/manifest.yaml), is authoritative. Together, the manifests of the packages in [examples/extended/services.yaml](../../examples/extended/services.yaml) declare every type used by [examples/extended/index.tess](../../examples/extended/index.tess).

Requirements:

- **CORE-016** (MUST) Every component package that provides types for the service wiring MUST publish a component manifest: a YAML file, named in its `package.json` (`"tessere": { "manifest": "manifest.yaml" }`), normally `manifest.yaml` at the package root, and included in the published package. The manifest MUST declare each type the package provides, by name, with:
  - `kind`: the kind of component (CORE-019).
  - `export`: the name of the package export that implements it.
  - `description`.
  - `id`: whether an instance's id is `required`, `optional` or `none`.
  - `schema`: a JSON Schema for the type's blocks (CORE-018, CORE-028).
  - `construct`: how an instance is built (CORE-020).
  - `types`: nested types (CORE-021).
- **CORE-017** (MUST) A manifest MUST be data only. Tools MUST be able to read it without loading or running the component's code.
- **CORE-018** (MUST) Schemas in manifests MUST be written in JSON Schema, draft 2020-12, restricted to the profile in CORE-029, so that component authors use a notation they know and its tooling. Tessere adds one keyword, `x-tessere`, and no others. Its value is an object whose options say how a value may be written in a script:

  | Option         | Value                                                           | Meaning                                                                                                                                       |
  | -------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
  | `component`    | `{ kind: <kind> }` or `{ type: <TypeName> }`, or a list of them | The value is a component: a block whose type MUST be of that kind, or be that type (DSL-071). It is validated against its own type's schema.  |
  | `reference`    | a kind, such as `connector`                                     | The value is a reference (`@id`) to a definition of that kind (DSL-060).                                                                      |
  | `expression`   | `instantiation` or `runtime`                                    | The value, and any value nested in it, MAY be an expression or template, evaluated at that time (DSL-092).                                    |
  | `scope`        | a list of names, such as `[request]`                            | Names in scope for run-time expressions anywhere inside the value, in addition to those of enclosing properties (DSL-092).                    |
  | `placeholders` | `true`                                                          | The value, and any value nested in it, MAY be a placeholder such as `%env(NAME)%` (DSL-052).                                                  |
  | `keysOf`       | `{ reference, collection }`                                     | The keys of this object MUST match the ids of the blocks in `collection` of the definition that the property `reference` refers to (DSL-063). |

  For example, `x-tessere: { component: { kind: handler }, scope: [request] }` declares a component child of kind `handler`, with `request` in scope inside it.

- **CORE-028** (MUST) A type's `schema` MUST describe a block of that type as an object with `type: object`. Each property is an entry of the block:
  - A property whose name starts with a lower-case letter or `_` is an attribute, and MAY have any schema.
  - A property whose name starts with an upper-case letter MUST be one of: a data child (`type: object`, without `x-tessere.component`); a component child (`x-tessere.component`); or a collection (`type: array` whose `items` has `x-tessere.component`).

  JSON Schema keywords MUST carry their usual meaning, so that `required`, `default`, `minItems`, `maxItems` and `additionalProperties` apply to children and collections as they do to attributes.

- **CORE-019** (MUST) Core MUST define the set of kinds, and each kind MUST correspond to a Core interface that the type's export implements. Component slots and references refer to kinds, so that, for example, `Connectors` accepts every connector type in the distribution. The initial kinds are `project`, `config`, `connector`, `listener`, `route`, `handler`, `validator`, `responder`, `workflow`, `field`, `step` and `sink`.
- **CORE-020** (MUST) `construct.args` MUST list the constructor arguments in order. Each entry MUST be one of:
  - A property of the type's schema, by its name, such as `description` or `Config`.
  - A special value, whose name starts with `$`: `$id`, the instance's id, or `$attributes`, an object holding all of the block's attribute values, for types whose attributes are open-ended, such as `Config`.
  - A shared service from the service definition, as `@Name` (CORE-024).

  The `$` prefix keeps special values apart from properties, so that a type can also have an attribute named `id`. A property that is not given, and has no default, MUST be passed as `undefined`. `construct.calls` MAY list methods to call, in order, after construction, with arguments named in the same way.

- **CORE-021** (MUST) A type MAY declare nested types. They are visible only inside blocks of that type and their descendants, where they take precedence over types with the same name further out (DSL-070).
- **CORE-029** (MUST) Manifest schemas MUST use only these JSON Schema keywords, plus the `x-tessere` keyword in CORE-018:
  - Structure: `type`, `properties`, `required`, `additionalProperties`, `items`, `minItems` and `maxItems`.
  - Values: `enum`, `const`, `default`, `format`, `pattern`, `minimum`, `maximum`, `minLength` and `maxLength`.
  - Documentation: `title`, `description` and `examples`.
  - Reuse: `$defs`, at the top level of the manifest, and `$ref` to one of its definitions, as `#/$defs/<name>`.

  Combinators and conditionals, such as `oneOf`, `anyOf`, `allOf`, `not`, `if`/`then`/`else`, `patternProperties` and `dependentSchemas`, MUST NOT be used. The DSL component interprets manifest schemas itself (DSL-024), and this profile keeps every rule something it can check at a precise location in a script, explain in a diagnostic, and offer as completion. Keywords are added to the profile only when the DSL component supports them.

### 7.1 Manifest verification

Manifests are written by component authors, and they are checked when a component is built and published, not when a script is parsed. By the time a component is published, its manifest is valid, so the DSL component can rely on it.

- **CORE-030** (MUST) `@tessere/core` MUST publish a meta-schema for component manifests: a JSON Schema that a manifest MUST validate against, covering the manifest's structure, the profile (CORE-029) and the options of the `x-tessere` keyword (CORE-018).
- **CORE-031** (MUST) The Tessere project MUST provide a way to verify a component package's manifest, for component authors to run before they publish. Verification MUST validate the manifest against the meta-schema (CORE-030), and MUST also check the rules a schema cannot express:
  - Each type's `export` exists in the package and implements the interface of its `kind` (CORE-019).
  - Property names follow CORE-028, and upper-case properties have one of the forms it allows.
  - Every `construct` argument names a property of the type's schema, a special value (`$id`, `$attributes`), or a shared service (CORE-020).
  - Every type named in `x-tessere.component` exists among the type's nested types or the package's top-level types, and every kind is defined by Core (CORE-019).
  - Every `$ref` resolves within the manifest (CORE-029).
  - No `default` contains the reserved key `$__value__` (CORE-036).
- **CORE-032** (MUST) Tessere's own component packages MUST pass manifest verification in the packaging check (`npm run test:packages`), so that CI and the pre-commit hook reject an invalid manifest.
- **CORE-033** (SHOULD) When a service definition is loaded (CORE-022), the framework SHOULD check each manifest against the meta-schema and reject an invalid one with an error that names the package, so that an unverified custom component fails clearly rather than inside the DSL component.

## 8. Service definition

The service definition is the distribution's half of the service wiring (FW-011, DIST-007). It lists the component packages the distribution includes, whose manifests together define the types a script can use, and the shared services injected into components:

```yaml
# services.yaml of a distribution
root: Project

components:
  - '@tessere/project'
  - '@tessere/workflow'
  - '@tessere/listener-http'
  - '@tessere/connector-http'
  - package: '@acme/connector-sap'
    exclude: [SapLegacyConnector]

services:
  # The system log (LOG-013): the logger, the store of its log context, and the
  # sinks the system stream is delivered to.
  LogContext:
    class: '@tessere/logger#LogContextStore'
  SystemConsole:
    class: '@tessere/sink-console#ConsoleSink'
    args:
      ['system-console', 'Writes the system log to stdout.', 'stdout', 'json']
  Logger:
    class: '@tessere/logger#Logger'
    args: ['%env(LOG_LEVEL)%', '@LogContext', ['@SystemConsole']]
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#JavaScriptExpressionEngine'
  MustacheExpressions:
    class: '@tessere/expression-mustache#MustacheExpressionEngine'

# The expression engines scripts can use, by the indicator that selects them.
expressions:
  default: js
  engines:
    js: '@JavaScriptExpressions'
    mus: '@MustacheExpressions'
```

- **CORE-022** (MUST) A service definition MUST list the component packages it includes. The distribution's top-level types MUST be the union of the top-level types in their manifests. An entry MAY `exclude` types or `rename` them. Two packages that provide the same top-level type name MUST be an error unless one of them is excluded or renamed.
- **CORE-023** (MUST) A service definition MUST name its root type: the type of a script's root block (DSL-072).
- **CORE-024** (MUST) A service definition MAY declare shared services. Each MUST have a name, a `class` written as `<package>#<export>`, and constructor `args`, in which `@Name` refers to another shared service and `%env(NAME)%` to an environment variable. An argument MAY be a list, whose items follow the same rules. Shared services MUST be created once and injected wherever a manifest names them (CORE-020). A manifest that names a shared service the service definition does not declare MUST be an error when the service definition is loaded.

- **CORE-035** (MUST) A service definition MUST name the shared services that are its expression engines, each under an indicator, and which indicator is the default (DSL-098). Core MUST define the contract of an engine, `IExpressionEngine`: `check` reports problems with an expression, what it reads and whether its result can differ between runs, without evaluating it, and `compile` returns an `IResolver` that evaluates it against an `ExpressionContext`. An engine MUST declare how the end of its expressions is found (DSL-090). The DSL component and the runtime engine MUST use the same engines, so that a script that validates also compiles.

The same structure MUST be constructible in TypeScript for library use (FW-009, FW-011).

## 9. Service model

The service model (CORE-015) is the parsed form of a script: a tree of nodes, one for each block. The DSL component produces it ([DSL SPEC, section 10](../components/dsl/SPEC.md#10-output)), and the runtime engine instantiates components from it with the manifests. It does not depend on the DSL's syntax (DSL-095).

Its types are in [`src/ServiceModel.ts`](src/ServiceModel.ts). A node looks like this:

```ts
interface ServiceModelNode {
  type: string; // qualified type name, such as "HttpListener/Route" (DSL-073)
  kind: string; // CORE-019
  id?: string;
  attributes: Record<string, ServiceModelValue>;
  children: Record<string, ServiceModelNode | ServiceModelNode[]>;
  source?: SourceLocation; // file, import chain, line and column
}
```

The root node is the model. A value that is not plain data is an object with a `$__value__` property naming what it is (`reference`, `placeholder`, `expression` or `template`). A reference holds the node it resolves to, so a model is a graph in memory, and references need handling to serialize one.

- **CORE-025** (MUST) The service model MUST be a tree of nodes, one for each component block, each recording its qualified type, kind, id, attributes, and children and collections by name, with collections in order. A data child (CORE-028) has no type or kind of its own, and MUST be recorded as an attribute holding an object.
- **CORE-026** (MUST) An attribute value MUST be one of: a JSON value; a reference, to the node it resolves to; a placeholder, with its source (`env` or `secret`) and name; an expression, with its source text and the indicator of its engine; or a template, as a list of strings and expressions. Values from secrets MUST be marked as secret.
- **CORE-036** (MUST) A value that is not plain JSON MUST be marked by the key `$__value__` (exported as `SERVICE_MODEL_VALUE_KEY`), naming what it is. Tessere reserves that key, so that plain data is never mistaken for a marked value: an object in a script MUST NOT use it (DSL-036), and nor MUST a manifest's `default` (CORE-031).
- **CORE-027** (MUST) Nodes produced by the DSL component MUST carry their source location (DSL-014). Nodes built by hand MAY omit it.

## Status

The interfaces in `src/` are drafts: `IConnector`, `IListener`, `IWorkflow`, `IStep`, `IState`, `IResolver`, `IResponder`, `ILogger`, `LogLevel`, `LogRecord`, `LogStream`, `LogContext`, `ILogContextStore`, `ILogSink`, `DomainError`, `Snapshot`, `RootStateResolver` and `WorkflowResolver`. Gaps and inconsistencies against the specification:

- A workflow's input is an untyped `WorkflowRequest`, and `WorkflowResolver` and `IWorkflow.getState` return the execution's `IState`. There is no declaration of workflow parameters or a workflow result (CORE-009, CORE-010).
- `Snapshot` and `IState.hydrate` are durability concepts, which CORE-012 places in the workflow component rather than Core.
- `ResponderType.HTTP` is a protocol-specific enum in Core (CORE-012). `IResponder` also uses properties (`id`, `description`, `type`) while the other contracts use getters (CORE-001).
- `IListener.getDescription()` returns `string | undefined`, while `IConnector` and `IStep` return `string`.
- `ConnectorRequest` and `ConnectorResponse` are `unknown` (CORE-007).
- `IResolver.resolve` receives an `ExpressionContext`, and the workflow component supplies only `state` so far: no `params` or `config` (DSL-092).
- Every component package has a draft `manifest.yaml`, and the packaging check requires it to be packed, but nothing verifies manifests yet: there is no meta-schema (CORE-030) and no verification step (CORE-031, CORE-032).
- There are no types yet for component manifests (CORE-016) or service definitions (CORE-022), and no interfaces for routes, handlers, validators, fields or projects or configuration (CORE-019), configuration schemas (CORE-006), step types as components (WF-012), debug points (CORE-011) or shared abstractions and base classes (CORE-013, CORE-014).
