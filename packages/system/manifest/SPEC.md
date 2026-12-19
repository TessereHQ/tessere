# @tessere/manifest specification

This document specifies component manifests, the format in which a component package declares the types it provides to scripts, and `@tessere/manifest`, the package that reads them and checks values against them. It is part of the Tessere specification: read [section 2.5 of the top-level SPEC.md](../../../SPEC.md#25-the-dsl-manifest-and-schema) first, for the package's role in the System. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> First draft, together with the [DSL specification](../dsl/SPEC.md). The requirements keep the `CORE-` IDs they had when the format was part of `@tessere/core`, since an ID names its topic, not its location.

## 1. Component manifests

A component manifest describes the types a component package provides, and how to instantiate each one: one JSON Schema for the type's blocks, covering their attributes, their data and the components they hold, and the constructor arguments and method calls that build an instance. It is the component's half of the service wiring. The distribution's service definition ([Core SPEC, section 8](../core/SPEC.md#8-service-definition)) supplies the other half: which packages are included, and the shared services injected into them.

Because the manifest lives in the component's package, every distribution that includes the component gets the same rules, and custom components bring their own. The DSL validates scripts against manifests ([DSL SPEC](../dsl/SPEC.md)), the runtime engine instantiates components from them, and editor tooling and `tessere export components` (CLI-003) read them.

A type's `schema` describes a block of that type as a JSON object. Each property is one entry of the block, and its name decides how it is written in a script (DSL-034):

| Property                                                | Written in a script as           | Example                                |
| ------------------------------------------------------- | -------------------------------- | -------------------------------------- |
| Lower-case name, any schema                             | An attribute                     | `timeout = 30_000`                     |
| Upper-case name, `type: object`                         | A data child, holding attributes | `Config`, with `port = 8080` below it  |
| Upper-case name, `x-tessere.component`                  | A component child                | `Handler`, with its entries below it   |
| Upper-case name, `type: array` of `x-tessere.component` | A collection of components       | `Handlers`, with `Handler(a)` below it |
| The same, with `x-tessere.inline`                       | The blocks it holds, in the body | `HttpListener(api)`, in `Service`      |

A child and a collection are written alike, as a name with entries below it: the DSL tells them apart by this schema (DSL-043).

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
            baseUrl: { type: string, format: uri, x-tessere: { expression: instantiation } }
            timeout: { type: integer, minimum: 1, default: 30000 }
            headers:
              type: object
              additionalProperties: { type: string, x-tessere: { expression: instantiation } }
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
            drainTimeout: { type: integer, minimum: 0, default: 10000 }
          required: [port]
        Routes:
          type: array
          minItems: 1
          items: { x-tessere: { component: { type: Route } } }
          x-tessere: { scope: [request, session, workflow, vars] }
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
            path: { type: string, pattern: '^/' }
            Handlers:
              type: array
              minItems: 1
              items: { x-tessere: { component: { type: Handler } } }
          required: [method, path, Handlers]
        construct:
          args: [$id, method, path, Handlers]
      Handler:
        kind: handler
        export: Handler
        id: optional
        schema:
          type: object
          properties:
            Workflow: { x-tessere: { component: { type: Workflow } } }
            Responders:
              type: array
              items: { x-tessere: { component: { type: Responder } } }
          required: [Workflow]
        construct:
          args: [$id, Workflow, store, Responders]
        types:
          # The call of a workflow: Workflow(@my-workflow), with its params below it.
          Workflow:
            kind: call
            export: WorkflowCall
            id: { reference: workflow }
            schema:
              type: object
              properties:
                params:
                  x-tessere:
                    expression: runtime
                    keysOf: { reference: $id, schema: Params.schema }
            construct:
              args: [$id, params]
```

A route's `Handler` is a nested type of the listener, as its `Route` is: core defines no interface for handlers ([CORE-019](../core/SPEC.md#1-component-contract)), and the listener runs them. The id of a handler's `Workflow` is a reference to a workflow (DSL-107), and the keys of its `params` must match that workflow's `Params` schema. The scope of the listener's `Routes`, `[request, session, workflow, vars]`, applies to every expression inside them.

These are excerpts. Each component package's own `manifest.yaml`, such as [listener-http/manifest.yaml](../../components/listener-http/manifest.yaml), is authoritative. Together, the manifests of the packages in [examples/extended/services.yaml](../../../examples/extended/services.yaml) declare every type used by [examples/extended/index.tess](../../../examples/extended/index.tess).

Requirements:

- **CORE-016** (MUST) Every component package that provides types for the service wiring MUST publish a component manifest: a YAML file, named in its `package.json` (`"tessere": { "manifest": "manifest.yaml" }`), normally `manifest.yaml` at the package root, and included in the published package. The manifest MUST declare each type the package provides, by name, with:
  - `kind`: the kind of component (CORE-019).
  - `export`: the name of the package export that implements it.
  - `description`.
  - `id`: whether an instance's id is `required`, `optional` or `none`, or `{ reference: <kind> }` for an id that refers to a definition of that kind, written `Type(@id)` (DSL-107).
  - `schema`: a JSON Schema for the type's blocks (CORE-018, CORE-028).
  - `request`, for a type of kind `connector`: the schema of what a Connector step gives it in `options` (CONN-008), an object schema whose properties MAY have any option of `x-tessere`, as those of a type's schema do.
  - `response`, for a type of kind `connector`, optionally: the schema of what it gives back for a request, which a step stores, and against which a test's mock of it is checked (TEST-009).
  - `inject`, for a type of kind `listener` that implements `IInjectable` (CORE-048): `event`, the schema of an event it can be given to handle, such as by a test, and, optionally, `reply`, the schema of what it gives back (TEST-007).
  - `construct`: how an instance is built (CORE-020).
  - `events`: the events its instances emit (CORE-039).
  - `types`: nested types (CORE-021).

  A manifest MAY also declare, at its top level beside `types`, the `formats` the package adds to the schema language of scripts (SCH-021): each by name, with its `type`, an optional `description`, and either a `pattern` or the `export` of the package that checks a value.

  A package MAY also have a chapter, what it tells a coding agent of its blocks, which the skill that `tessere export skills` exports holds (CLI-014, SKILL-002). Its `package.json` names it beside the manifest, as `"tessere": { "manifest": "manifest.yaml", "skill": "skill/chapter.markdown" }`, and so MAY that of a package whose manifest declares only an expression engine, and that of a distribution. The chapter is a Markdown file, included in the published package, named `.markdown` since a distribution's image deletes every `.md` file. It MUST have, in this order:
  - frontmatter that gives its `description`: when to open the chapter, in at most 300 characters. A reader MUST ignore a field that it doesn't know, so that an older distribution can read the chapter of a newer component.
  - its title, the only heading of level 1, such as `# Workflows`.
  - its text. [The distro SPEC](../../distro/SPEC.md#5-the-skill) says how the skill holds it.

- **CORE-044** (SHOULD) A manifest MAY declare, at its top level beside `types`, the `services` the package can provide to a distribution as shared services: each by the name it has in a service definition, with the `export` of the package that is its class, and optionally its `args` and `scope`, written as a service definition writes them (CORE-024), `expressions`, the indicator under which it is an expression engine (CORE-035), `subscriber: true`, if it receives every event (CORE-041), `process: true`, if it gives what a script's `Config` reads as `process` (CORE-045), as `@tessere/config`'s `Process` does, and `debugger: true`, if it is a debug session (CORE-050), as `@tessere/debugger-dap`'s `Debugger` is. The runtime doesn't read them: `tessere distro update` adds them to the service definition of a distribution that depends on the package ([packages/distro/SPEC.md](../../distro/SPEC.md#3-keeping-servicesyaml-in-step)). A package that provides no types, such as an expression engine, has a manifest for its services alone, with `types: {}`. For example:

  ```yaml
  # packages/components/expression-javascript/manifest.yaml
  types: {}

  services:
    JavaScriptExpressions:
      export: ExpressionEngine
      expressions: js
  ```

- **CORE-017** (MUST) A manifest MUST be data only. Tools MUST be able to read it without loading or running the component's code.
- **CORE-018** (MUST) Schemas in manifests MUST be written in JSON Schema, draft 2020-12, restricted to the profile in CORE-029, so that component authors use a notation they know and its tooling. Tessere adds one keyword, `x-tessere`, and no others. Its value is an object whose options say how a value may be written in a script:

  | Option               | Value                                                                               | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
  | -------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `component`          | `{ kind: <kind> }` or `{ type: <TypeName> }`, or a list of them                     | The value is a component: a block whose type MUST be of that kind, or be that type (DSL-071). It is validated against its own type's schema.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
  | `reference`          | a kind, such as `connector`                                                         | The value is a reference (`@id`) to a definition of that kind (DSL-060).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
  | `within`             | an attribute's name, beside `reference`                                             | The reference resolves to a block of that kind in the collections of the definition that the named attribute of the same block refers to, such as a query of a step's `connector`, or, where the block has no such attribute, the definition the nearest block written `Type(@id)` refers to, as in a test's mock of a connector, rather than to one of the root block's definitions (DSL-062).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
  | `expression`         | `instantiation` or `runtime`                                                        | The value, and any value nested in it, MAY be an expression or template, evaluated at that time (DSL-092).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
  | `scope`              | a list of names, such as `[request]`                                                | Names in scope for run-time expressions anywhere inside the value, in addition to those of enclosing properties (DSL-092).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
  | `instantiationScope` | a list of names, such as `[fixtures]`                                               | Names in scope for expressions evaluated at instantiation anywhere inside the value, besides `config`, in addition to those of enclosing properties, which whoever builds the component gives (DSL-092), such as the `fixtures` of a test. A script's types declare none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | `placeholders`       | `true`                                                                              | The value, and any value nested in it, MAY be a placeholder such as `%env(NAME)%` (DSL-052). File placeholders, such as `%file("path")%`, do not need it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | `deterministic`      | `true`                                                                              | Expressions anywhere inside the value MUST give the same value on every run, as those of a durable workflow (DSL-102).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
  | `id`                 | `required`, on a collection's `items`                                               | Every block in the collection, other than an alias, MUST have an id, whatever its type's id rule (DSL-109).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
  | `noId`               | `true`, on a collection's `items`                                                   | No block in the collection has an id, whatever its type's id rule, such as the step of a switch's case, whose value is the switch's and is stored under no id of its own (DSL-109).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
  | `keysOf`             | `{ reference, schema, partial? }`                                                   | The keys of this object MUST match the properties of the schema block `schema` names, such as `Params`, of the definition that the property `reference` refers to, or that the block's own id refers to for `reference: $id` (DSL-063, DSL-107), or that the nearest block written `Type(@id)` refers to for `reference: $target`, as for the calls of a test's mock of a workflow, and the values written as literals MUST match their properties' schemas. `reference` MAY list several properties, of which the first the block gives is used. With `partial: true`, the keys need not include the required properties, as for the parameters a script binds and a model gives the rest of.                                                                                                                                                                                                                                                                                  |
  | `requestOf`          | an attribute's name                                                                 | The value is the request a block gives the definition that the named attribute of the same block refers to, such as a Connector step's `options` for its `connector`: its schema is the `request` that definition's type declares (CONN-008). The value is checked against the request in place of its own schema, so that the request alone says where an expression, a template or a placeholder may be written (DSL-132).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
  | `schemaOf`           | `{ field, partial? }`                                                               | The value is checked against the schema that the type of the definition the nearest block written `Type(@id)` refers to declares as `field`: a connector type's `request` or `response`, or a listener type's `event` or `reply` of its `inject` (CORE-016), with every property optional for `partial: true`, so that an example of a request in a test's mock of a connector can give only some of its keys (DSL-134).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
  | `uniqueIds`          | `true`, on a collection                                                             | The ids of the blocks the collection accepts MUST differ wherever those blocks are inside it: its own blocks, and the blocks of the types it accepts that are nested in them, at any depth, such as the steps of a workflow and the steps they hold, which share the workflow's state (WF-022). The DSL reports a clash with `DSL_DUPLICATE_ID`. Blocks of other types inside them, such as the properties of a step's `Result`, are not counted, and neither is a block whose id is a reference, as in `Type(@id)`, which has no id of its own.                                                                                                                                                                                                                                                                                                                                                                                                                                |
  | `inline`             | `true`, on a collection                                                             | The collection's blocks are written directly in the body of the block that holds it, rather than below the collection's name, and each goes to the inline collection that accepts its type, or, named `Schema`, to the one that holds schema blocks (DSL-126). The service's listeners are written `HttpListener(api)` in `Service`. The collection's name is still that of the service model and of the construct arguments.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
  | `exactlyOne`         | a list of entry names, on a type's `schema`, or of keys, on an object's             | A block MUST give exactly one of these entries, such as a handler's `Workflow` or `Agent`, and an object written as a literal exactly one of these keys, such as a Postgres step's `query` or `sql`. CORE-029 rules out `oneOf`; this is a narrower rule, which the DSL checks and explains at the block (DSL-041, DSL-112). A schema MAY have `atMostOne` too, such as the Redis connector's request, and each is then checked on its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
  | `atMostOne`          | a list of entry names, on a type's `schema`, or of keys, on an object's             | A block MAY give at most one of these entries, and none, and an object at most one of these keys: as `exactlyOne`, without the requirement of one, such as a handler's `Workflow` or `Agent`, which a handler that only responds leaves out (LHTTP-012). A schema MAY have `exactlyOne` too, and each is then checked on its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
  | `onlyWhen`           | `{ <entry>: { <attribute>: [<value>, ...] } }`, on a type's `schema` or an object's | A block MAY give the entry, and an object written as a literal the key, only when the named attribute of the same block, or key of the object, has one of the values, such as a Kafka route's `retryCount`, which only `onFailure` `skip` and `dead-letter` use. The attribute's value is the one written, or, when it is left out, its `default`; one without either, and one written as an expression or a placeholder, which is known only later, MUST NOT be checked. The entry MUST NOT have a `default`, since the component built would have it where the script leaves it out, and a rule whose entry has one MUST NOT be checked, by the DSL or when the component is built; the attribute the rule names MAY have one. CORE-029 rules out `if`/`then` and `dependentSchemas`; this is a narrower rule, which the DSL checks and explains at the entry (DSL-138), and `ValuesChecker` when a component is built. An entry MAY have both `onlyWhen` and `requiredWhen`. |
  | `requiredWhen`       | `{ <entry>: { <attribute>: [<value>, ...] } }`, on a type's `schema` or an object's | A block MUST give the entry, and an object written as a literal the key, when the named attribute has one of the values, such as a Kafka route's `deadLetter` for `onFailure` `dead-letter`. The attribute's value is found as for `onlyWhen`, the entry MUST NOT have a `default` either, and the rule is checked as it is (DSL-138).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
  | `firstMatch`         | `{ attribute, per? }`, on a collection                                              | The collection's blocks are tried in order, and the first that matches is used, such as a handler's responders (LHTTP-008). A block matches when its `attribute` holds, and always matches when it doesn't give it or gives `true`, so the DSL warns about each block that a block above it always takes first (DSL-127). With `per`, blocks compete only for what that attribute of theirs takes: the events it names, for an attribute with `events`, such as the `on` of a stream's `Event` blocks, or else its values.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
  | `stopsAt`            | a list of entry names, on a collection                                              | The collection's blocks run in order, and none runs after a block that gives one of these entries, an entry that makes the block always answer. So the DSL warns about each block after such a block (DSL-136).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
  | `matchesValues`      | a list of attribute names, on a collection                                          | The collection's blocks are tried in order, and the first that matches is used, each matching the values these attributes of it give, such as the `equals` and `oneOf` of a switch's cases: an attribute whose value is a list matches each of its items. So the DSL warns about a value given twice, a value that a block above already takes, and a block all of whose values blocks above take (DSL-137).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
  | `events`             | `true`                                                                              | The value names events, as a name or a list of names, in which a `*` stands for one word, such as `tool.*`. Each MUST match an event that a type of the distribution declares (CORE-039); the DSL reports one that does not with `DSL_UNKNOWN_EVENT`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
  | `reservedIds`        | a list of ids, on a type's `schema`                                                 | A block of the type MUST NOT have one of these ids, such as names a protocol uses itself: the event names of a stream (LHTTP-017).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
  | `reservedKeys`       | a list of keys, on an object's schema or a type's                                   | An object, written as a block or as a literal, MUST NOT have one of these keys, which only the runtime sets, such as the `id` of a session, which a listener's or a command's `Session` can't give (EXC-004). It is to an object's keys what `reservedIds` is to a block's ids, since CORE-029 rules out `propertyNames` and `not`. The DSL reports such a key where it is written (DSL-139).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
  | `public`             | `true`, on a property of an event's `data`                                          | The field is safe to show to clients that follow a run (RSP-004): a listener sends it with the event, and leaves out the fields that are not marked. A marked object is sent whole; inside an object that is not marked, its marked properties are sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
  | `schema`             | `true`, or `{ rules?: true, optional?: true }`                                      | The child, or each block of the collection, is a schema block, written in the schema language of scripts (DSL-115), such as a workflow's `Params`. Its other entries are those `properties` declares, such as a `Result`'s `resolver`. With `rules`, it MAY give `Rules` (WF-045); with `optional`, it MAY give no schema. A schema block's value is not checked against the manifest (FW-003), since the DSL has checked it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
  | `schemas`            | `{ <name>: { child, of? } }`                                                        | Inside this block or property, the name has the shape of the schema block `child` of the block it belongs to, such as `params` from `{ child: Params }`, or with `of`, of that schema block of the definition the child refers to, such as `workflow` from `{ child: Workflow, of: Result }`. What an expression reads of it is checked against the schema (DSL-122).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

  For example, `x-tessere: { component: { kind: handler }, scope: [request] }` declares a component child of kind `handler`, with `request` in scope inside it.

  A reader of manifests that checks scripts, such as the DSL, MUST ignore an option of `x-tessere` that it doesn't know, so that an editor's older DSL can check the scripts of a newer distribution of the same major version (VER-007). A new rule MUST therefore be an option of its own, or a part of an option that a reader that doesn't know it can ignore. It MUST NOT give an existing option a new reading, nor make optional what an existing option requires: a reader that doesn't know the rule then checks less, rather than reporting what isn't wrong. For this reason `stopsAt` (DSL-136) is an option of its own, rather than a `firstMatch` without its `attribute`, which an older DSL would read as a collection whose every block always matches.

- **CORE-028** (MUST) A type's `schema` MUST describe a block of that type as an object with `type: object`. Each property is an entry of the block:
  - A property whose name starts with a lower-case letter or `_` is an attribute, and MAY have any schema.
  - A property whose name starts with an upper-case letter MUST be one of: a data child (`type: object`, without `x-tessere.component`); a component child (`x-tessere.component`); or a collection (`type: array` whose `items` has `x-tessere.component`).

  A collection with `x-tessere.inline` is written as the blocks it holds, directly in the body (DSL-126), and its name never appears in a script.

  JSON Schema keywords MUST carry their usual meaning, so that `required`, `default`, `minItems`, `maxItems` and `additionalProperties` apply to children and collections as they do to attributes, an inline collection's to the blocks written in the body.

- **CORE-020** (MUST) `construct.args` MUST list the constructor arguments in order. Each entry MUST be one of:
  - A property of the type's schema, by its name, such as `description` or `Config`.
  - A special value, whose name starts with `$`: `$id`, the instance's id, which for an id that is a reference is the id it refers to, without `@` (DSL-107); `$target`, for an id that is a reference, the instance of the definition it refers to, such as the workflow an agent's `Workflow(@id)` tool calls; `$attributes`, an object holding all of the block's attribute values, for types whose attributes are open-ended, such as `Config`; `$events`, the instance's event emitter (CORE-039); `$debug`, the instance's debugger handle, the no-op handle outside debug mode (FW-019, CORE-049); or `$context`, the service's executions, as `IExecutionContext` (EXC-002); or `$formats`, the formats of the distribution (SCH-021).
  - A shared service from the service definition, as `@Name` (CORE-024).
  - An object whose values are entries of the forms above, by key, such as `{ id: $id, store, responders: Responders }`. The constructor receives one object, with each key's value, and without the keys whose value is `undefined`. A key without a value, written `{ store }`, names the property of the same name.

  The `$` prefix keeps special values apart from properties, so that a type can also have an attribute named `id`. A property that is not given, and has no default, MUST be passed as `undefined`. `construct.calls` MAY list methods to call, in order, after construction, with arguments named in the same way.

- **CORE-037** (MUST) A property whose schema has `x-tessere.expression: runtime` MUST be passed to the component as one `IResolver` for the whole value, which produces the value with every expression, template and nested value in it evaluated against the context the component gives it (DSL-092, DSL-103). This MUST hold whether or not the value contains an expression, so that a `body` with `message = {{ workflow.message }}` below it, and one with `message = "ok"`, both arrive as a resolver. A component evaluates such a value only through that resolver.

- **CORE-039** (MUST) A type MAY declare the events its instances emit ([logger SPEC, section 6](../../components/logger/SPEC.md#6-events)), under `events`, by name. Each MUST have:
  - `level`: `trace`, `debug`, `info`, `warn`, `error` or `fatal`, the same for every occurrence (LOG-022).
  - `message`: a sentence for people, which becomes the message of the app record.
  - `description` (optional): when the event is emitted, for documentation.
  - `data` (optional): a schema, in the profile of CORE-029, for the data the event carries. It documents the data for tools and for the rules an organization sets on log fields (LOG-016). It is not checked when the event is emitted. A property marked `x-tessere: { public: true }` is safe to show to clients that follow a run (RSP-004); a component author marks only what holds neither personal data nor internal details, such as a tool's name or a duration, and never parameters, results, outputs or error messages. Every component SPEC says which fields of its events are public.

  ```yaml
  events:
    call.failed:
      level: warn
      message: The call failed
      data:
        type: object
        properties:
          url: { type: string }
          error: { type: string }
  ```

  For an event that is the author's own, such as the outcome a log step records (LOG-015), `level` and `message` MAY each be `{ attribute: <name> }` instead: the value is then the one the block gives for that attribute. The attribute MUST be one of the type's schema. For `level`, it MUST NOT permit expressions or placeholders, and MUST be an `enum` of levels, so that the level is fixed for the block and known when the script is validated (LOG-022). For `message`, it MUST either permit neither, so that the message is fixed for the block, or be a run-time value (`x-tessere: { expression: runtime }`), so that the message is evaluated each time the event is emitted. The component emits the event like any other, but for a message that is a run-time value: it evaluates the attribute's resolver (CORE-037) and gives the message when it emits the event (CORE-040). A component's own events keep the fixed messages their manifests declare.

  A type that declares events receives its emitter by naming `$events` in `construct.args` or in a call's arguments (CORE-020). The emitter accepts only the events the type declares. A nested type declares its own events; it does not inherit those of the type it is nested in.

- **CORE-021** (MUST) A type MAY declare nested types. They are visible only inside blocks of that type and their descendants, where they take precedence over types with the same name further out (DSL-070).
- **CORE-029** (MUST) Manifest schemas MUST use only these JSON Schema keywords, plus the `x-tessere` keyword in CORE-018:
  - Structure: `type`, `properties`, `required`, `additionalProperties`, `items`, `minItems` and `maxItems`.
  - Values: `enum`, `const`, `default`, `format`, `pattern`, `minimum`, `maximum`, `minLength` and `maxLength`.
  - Documentation: `title`, `description` and `examples`.
  - Reuse: `$defs`, at the top level of the manifest, and `$ref` to one of its definitions, as `#/$defs/<name>`.

  Combinators and conditionals, such as `oneOf`, `anyOf`, `allOf`, `not`, `if`/`then`/`else`, `patternProperties` and `dependentSchemas`, MUST NOT be used. The DSL interprets manifest schemas itself (DSL-024), and this profile keeps every rule something it can check at a precise location in a script, explain in a diagnostic, and offer as completion. Keywords are added to the profile only when the DSL supports them.

## 2. Manifest verification

Manifests are written by component authors, and they are checked when a component is built and published, not when a script is parsed. By the time a component is published, its manifest is valid, so the DSL can rely on it.

- **CORE-030** (MUST) `@tessere/manifest` MUST publish a meta-schema for component manifests: a JSON Schema that a manifest MUST validate against, covering the manifest's structure, the profile (CORE-029) and the options of the `x-tessere` keyword (CORE-018).
- **CORE-031** (MUST) The Tessere project MUST provide a way to verify a component package's manifest, for component authors to run before they publish. Verification MUST validate the manifest against the meta-schema (CORE-030), and MUST also check the rules a schema cannot express:
  - Each type's `export` exists in the package and, where Core defines an interface for its `kind`, implements it ([CORE-019](../core/SPEC.md#1-component-contract)).
  - Property names follow CORE-028, and upper-case properties have one of the forms it allows.
  - Every `construct` argument, and every value of an argument written as an object, names a property of the type's schema, a special value (`$id`, `$target`, `$attributes`, `$events`, `$context`, `$formats`), or a shared service (CORE-020), and `$target` only for a type whose id is a reference.
  - Every name in an `exactlyOne` or `atMostOne`, of which a schema may have both, is a property of the type's schema, and none of them is `required`.
  - Every entry an `onlyWhen` or `requiredWhen` names is a property of the schema, neither `required` nor with a `default`, and the attribute each of its conditions names is another property of the same schema, an attribute (CORE-028), with a list of at least one value, each a string, a number, a boolean or null.
  - `firstMatch` is on collections only, and its `attribute`, and its `per` if it gives one, are properties of every type the collection accepts.
  - `stopsAt` is on collections only, and each of its names is a property of every type the collection accepts.
  - `matchesValues` is on collections only, and each of its names is a property of every type the collection accepts.
  - `noId` and `id` are on a collection's `items` only, and not both.
  - `inline` is on collections only. No type is accepted by two inline collections of the same schema, and a schema has at most one inline collection of schema blocks, so that each block written in a body belongs to one collection (DSL-126).
  - Every event has a name of the required form (LOG-023), a `level` and a `message`, each a valid value or an attribute that meets CORE-039; and a type names `$events` if and only if it declares events (CORE-039).
  - Every type named in `x-tessere.component` exists among the type's nested types or the package's top-level types, and every kind is defined by Core (CORE-019).
  - Every `$ref` resolves within the manifest (CORE-029).
  - No `default` contains the reserved key `$__value__` (CORE-036).
  - Every type of kind `connector` declares its `request` (CONN-008).
- **CORE-032** (MUST) Tessere's own component packages MUST pass manifest verification in the packaging check (`npm run test:packages`), so that CI and the pre-commit hook reject an invalid manifest.
- **CORE-033** (SHOULD) When a service definition is loaded (CORE-022), the runtime SHOULD check each manifest against the meta-schema and reject an invalid one with an error that names the package, so that an unverified custom component fails clearly rather than inside the DSL.

## 3. Checking values

The DSL checks a script against the manifests before anything runs. The runtime checks again when it instantiates a component (FW-003), because a value can be known only when the service starts, such as an environment variable or an expression evaluated then, and because a library user creates components without a script (FW-009). Both use this package, so a type's schema means the same everywhere.

`ValuesChecker.check(type, values)` checks the values of one instance against its type's schema:

- A child block, a reference, a run-time value (`x-tessere.expression: runtime`) and a request (`x-tessere.requestOf`) accept any value, since by then they are an instance or a resolver (CORE-037). The DSL has checked a request against its connector's (DSL-132).
- An entry that the type's `onlyWhen` doesn't allow, for the value the attribute it names is given, or else its default, and one left out that its `requiredWhen` requires, are reported, naming both and the values, such as `retryCount can be given only when onFailure is 'skip' or 'dead-letter', not 'retry'`. A run-time value, a resolver by now, isn't checked, nor is a rule whose entry has a `default` (CORE-018).
- A string where the schema expects a number, an integer or a boolean is converted first, if it is written exactly as JSON writes that value: `"8080"` becomes `8080` and `"true"` becomes `true`, while `" 8080"`, `"0x1F"`, `"01"` and `"yes"` stay strings and fail. Nothing else is converted.
- Every problem is reported, each as a sentence that names the property and the value, such as `Config.port must be an integer, not 'abc'`.

## Status

`src/` holds the manifest types (`Manifest.ts`) with the functions that resolve `$ref`s and look up properties and component selectors; `readManifest`, which reads an installed package's manifest without loading its code (CORE-016, CORE-017, `Read.ts`); `readChapter`, which reads a package's chapter, if its `package.json` names one, and refuses one that isn't written as CORE-016 says, naming the package and the file; and `ValuesChecker` with the conversion and messages it uses (`Schema.ts`), on Ajv's JSON Schema 2020-12 validator. `fieldSchemaOf` finds the schema a type declares under a field, for `schemaOf`, and `partialSchema` makes every property of one optional, and of the entries it gives exactly one of, at most one; a schema with `atMostOne` too keeps that group as well, of which an example also gives at most one, in `atMostOneGroups`, an internal option that only `partialSchema` writes, beside the `atMostOne` that an older reader checks. `ValuesChecker` and the DSL check each group on its own. `partialSchema` keeps `onlyWhen`, which an example that gives the attribute it names keeps to, and drops `requiredWhen`, as it drops `required`; since it drops defaults too, an example that leaves that attribute out isn't checked. `dependenciesOf` reads the rules of `onlyWhen` and `requiredWhen`, leaving out what is written in another form and a rule whose entry has a `default`, and `breaksDependency` says whether values break one. Gaps against the specification:

- Nothing verifies manifests yet: there is no meta-schema (CORE-030) and no verification step (CORE-031, CORE-032). `undescribed` gives the types and entries of a manifest that have no description, which editors show to the authors of scripts: every type, nested ones included, and every property of a type's schema, of the objects and lists of objects inside it, and of the manifest's `$defs`, a property whose `$ref` names a described definition counting as described. `tessere distro update` and `check` warn about them, ahead of verification, and every standard manifest describes them all; their `request`, `response` and event schemas are not counted.
- `x-tessere.atLeastOne`, from [the draft proposal for validators in the HTTP listener](../../../docs/proposals/http-validators.md): a list of entry names, on a type's `schema` or an object's, of which a block, or the object, gives at least one, and may give several, such as the parts and the `condition` of a validator. It stands beside `exactlyOne` and `atMostOne` (CORE-018). `ValuesChecker` refuses values that give none of them, and `partialSchema` drops it, since an example gives only what it is about.
- Workers, from [the draft proposal for workers](../../../docs/proposals/workers.md): a type of kind `listener` may declare `workers`, `all` if it can run in every worker of a service that runs on several, as one that serves connections can, or `one` if it must run in only one, as one must that acts on what every process sees. A listener type that doesn't declare it is `one`. The runtime's service locator refuses another value, and `workers` on a type of another kind, when a distribution is loaded.
- Telemetry, from [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md): `construct.args` and the arguments of calls may name `$telemetry`, the instance's telemetry handle (FW-016), beside `$events`; and a manifest's `services` may declare `telemetry: true` for the telemetry provider a package gives a distribution, which `tessere distro update` names under `telemetry` (CORE-047).
- The rules of CORE-039 for events are checked only when a distribution is loaded, by the runtime's service locator, not by a verification step.
- A schema that refers back to one it is inside, through a `$defs` definition, is checked only down to where it repeats.
