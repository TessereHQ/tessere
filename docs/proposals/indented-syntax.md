# Proposal: scripts without braces

Status: accepted and implemented, 2026-11-23. The specification now holds its requirements: DSL-032 to DSL-036, DSL-043, DSL-045, DSL-126 to DSL-129 and DSL-116 to DSL-121 in the [DSL SPEC](../../packages/components/dsl/SPEC.md); `firstMatch` in CORE-018, and the forms of entries, in the [manifest SPEC](../../packages/components/manifest/SPEC.md); SCH-021 in the [schema SPEC](../../packages/components/schema/SPEC.md); and [OQ-1](../../SPEC.md#oq-1-dsl-syntax), resolved. Every script, document and test is converted, and every example builds the service model it built before, apart from source locations. Where the implementation differs from this text, the specification is right. Implementing it changed these details:

- **Every collection keeps its name, except the project's definitions** ([section 7.1](#71-collections-keep-their-names)). The draft also wrote routes, sinks, queries and schedules directly in the block that holds them, since their order doesn't matter. In the converted scripts, an `HttpListener` then held its routes directly, beside its named `Handlers` and `Responders`, and nothing in the text said why. They keep their names, so that one rule remains, and no manifest gains `x-tessere.inline`.

- **`string | integer` is `DSL_SYNTAX`,** not `DSL_INVALID_VALUE`: `|` joins literal values in the grammar, so the parser rejects a type among them, with the same message.
- **An unknown type word** is reported with the types, the formats and the form of a named schema there are, without a guess at the closest one.
- **A default is a literal on its property's line,** so a property can't have an object as its default. No script had one.
- **Maps** (open question of section 13): `map(T)`, or `map` with a `Values` entry below it, as `Values: number` with its keywords below that. Below any other type, `Values: number` is a property named `Values`.
- **The ids.** The rules for objects and lists are DSL-128, and the reading of the notation into the schema language DSL-129, which also makes the schema language's own entries, such as `Properties` and `required`, `DSL_UNKNOWN_ATTRIBUTE` when a script writes them.
- **Code blocks** in the documentation are plain `text` blocks (open question of section 13).
- **The hint for an entry indented too deep** (section 10) looks one level up only, at the block or the collection the entry's block is written in, and only in the same file, since an import decides the level of what it brings in. It is in DSL-100.

This proposal changes how scripts are written, not what they mean. A script's structure is given by its indentation instead of by braces and brackets. Schemas get a notation of their own, `name: type`. The DSL also learns to warn about a block that can never run, such as a responder after one that always answers. Every script still builds the same service model (DSL-095), so the runtime, the Standard Distribution and the components don't change. Only the DSL component and a few manifests do.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. [Section 14](#14-accepting-the-proposal) says what changes in the specification.

## Contents

1. [Summary](#1-summary)
2. [Why](#2-why)
3. [Structure](#3-structure)
4. [Blocks, children and collections](#4-blocks-children-and-collections)
5. [Values](#5-values)
6. [Schemas](#6-schemas)
7. [Collections, and blocks that never run](#7-collections-and-blocks-that-never-run)
8. [The hard cases](#8-the-hard-cases)
9. [Grammar](#9-grammar)
10. [What tessere validate reports](#10-what-tessere-validate-reports)
11. [What stays the same](#11-what-stays-the-same)
12. [Alternatives considered](#12-alternatives-considered)
13. [Open questions](#13-open-questions)
14. [Accepting the proposal](#14-accepting-the-proposal)

## 1. Summary

Here is [examples/hello](../../examples/hello/index.tess) as it is today, without its opening comment:

```hcl
Project {
  title = "Hello"

  Config {
    port = %env(PORT, "8080")%
    greeting = "Hello"
  }

  HttpListener(api) {
    Config {
      port = {{ config.port }}
    }

    Routes [
      Route(hello) {
        method = "POST"
        path = "/hello"

        Handlers [
          Handler {
            Workflow(@greet) {
              params = {
                name = {{ request.body?.name }}
              }
            }

            Responders [
              Responder(greeting) {
                body = {
                  message = {{ workflow.message }}
                }
              }
            ]
          }
        ]
      }
    ]
  }

  Workflow(greet) {
    Params {
      Properties [
        Property(name) {
          type = "string"
          required = true
        }
      ]
    }

    Result {
      Properties [
        Property(message) {
          type = "string"
          required = true
        }
      ]
    }

    Steps [
      DataStep(message) {
        resolver = {{
          return { message: `${config.greeting}, ${params.name}!` }
        }}
      }
    ]
  }
}
```

And here it is with this proposal:

```text
Project
  title = "Hello"

  Config
    port = %env(PORT, "8080")%
    greeting = "Hello"

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(hello)
        method = "POST"
        path = "/hello"

        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}

            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string

    Result
      message: string

    Steps
      DataStep(message)
        resolver = {{
          return { message: `${config.greeting}, ${params.name}!` }
        }}
```

The proposal makes three changes, each of which could be accepted on its own:

1. **Structure by indentation** ([sections 3 to 5](#3-structure)). An entry's contents are the lines below it, indented by two more spaces. Blocks, collections and objects no longer have braces or brackets around them, and a list of objects is written with `-` items, as in YAML. Expressions keep their `{{ }}`.
2. **A notation for schemas** ([section 6](#6-schemas)). A property is written `name: string`, or `name?: string` when it may be left out. A list is written with a `-` item for the schema of its items, as a list of data is. The notation replaces the `Properties`, `Property` and `Items` blocks, and the keywords `type`, `format`, `enum`, `required`, `default` and `name`.
3. **A warning for blocks that never run** ([section 7.2](#72-blocks-that-never-run)). A manifest marks a collection whose first matching block is used, and the DSL warns about every block after one that always matches. It works in today's syntax too.

## 2. Why

The goal is a DSL that is easier to write, without giving up the checks that make it safe. Today an author faces four difficulties, measured on the 25 scripts in `examples/` and `docs/` (5,466 lines):

- **Choosing the right bracket.** A block's body is `{ }`, a collection is `[ ]`, an object value is `= { }`, and a list is `= [ ]`. The author must know which form each entry takes, since writing `Routes { }` or `Config [ ]` is an error (DSL-043), and that depends on whether the manifest declares a child or a collection.
- **Matching closers.** 1,248 of the 3,929 lines that are neither blank nor comments, 32%, hold nothing but `}` or `]`. Each must match its opener, and an edit in the middle of a nested structure means finding the right one.
- **Depth.** An HTTP responder's `body` holds its `message` 9 levels deep: `Project`, `HttpListener`, `Routes`, `Route`, `Handlers`, `Handler`, `Responders`, `Responder` and `body`. Each level adds a pair of brackets to match. The proposal removes the brackets, and keeps the levels: each collection's name says what its blocks are, and those of `Handlers` and `Responders` run in order ([section 7.1](#71-collections-keep-their-names)).
- **Schemas.** A property takes at least four lines, and its object two more for `Properties [ ]`. 151 of the 184 properties in the examples, 82%, say `required = true`. A result holding a list of customers with three fields takes 26 lines.

Every script in the examples is already indented by two spaces per level, so readers already follow the structure by its indentation. The brackets repeat what the indentation shows, and the author has to keep the two in agreement.

## 3. Structure

- **An entry's contents are the lines below it, indented by exactly two more spaces.** A line that is indented by an odd number of spaces, or more than one level deeper than the line above, is an error. So is a tab in the indentation.
- **Blank lines and lines that hold only a comment don't count.** They can be indented in any way.
- **Indentation means nothing inside an expression, a string, a `/* */` comment or a `[ ]` list of values.** Those are delimited, so their text keeps its own layout. The JavaScript of a resolver, the Mustache text of an agent's instructions and the CoffeeScript of a `(pour)` expression are written as freely as today.
- **`{` and `}` are no longer part of the structure.** One written outside an expression is an error, with a hint that blocks are written by indentation.
- **A file's top level is at column 0,** the main file's root block as much as an imported file's blocks (DSL-081). An `import` stands at the level of the entries it brings in.

Exactly two spaces, rather than any consistent width, gives one layout for every script, which DSL-016 asks of a formatter. It also lets every error name what was expected: "indented by 3 spaces: each level is 2".

## 4. Blocks, children and collections

- **A block is its header on a line of its own,** `Type`, `Type(id)` or `Type(@id)`, with its entries indented below it. A block with nothing below it has no entries, as in `ConsoleSink` or `Handler(@validate-auth-header)`.
- **A child and a collection are written alike:** an upper-case name, with the entries indented below it. The manifest says which one it is, so the author no longer chooses between `{` and `[`. A child holds attributes and blocks. A collection holds blocks, each starting with its type, and nothing else.
- **The case of a name still says what it is** (DSL-034). An upper-case name is a block, a child or a collection. A lower-case name followed by `=` is an attribute with a value on that line, and a lower-case name alone on its line is an object ([section 5](#5-values)).

```text
HttpListener(my-http-listener)
  description = "A listener for HTTP requests"

  Config
    port = 8080

  // Reusable handlers, which run only where a route refers to them.
  Handlers
    Handler(validate-auth-header)
      Workflow(@validate-auth-header)
        params
          auth = {{ request.headers.authorization }}

      Responders
        Responder
          condition = {{ !workflow }}
          statusCode = 401

  Routes
    Route(my-http-route)
      method = "POST"
      path = "/api/v1/resource"

      Handlers
        Handler(@validate-auth-header)

        Handler
          Workflow(@my-workflow)
            params
              firstname = {{ request.body?.firstname }}
              email = {{ request.body?.email }}

          Responders
            Responder
              condition = {{ workflow.status == 'success' }}
              body
                message = {{ workflow.message }}
```

`Config` is a child and `Routes` and `Handlers` are collections, and they look alike. Every collection is written under its name, as today ([section 7.1](#71-collections-keep-their-names)).

## 5. Values

- **A value on one line is written after `=`,** as today: a string, a number, a boolean, `null`, a reference, a placeholder, an expression, a template, or a list of values in brackets, `["tool.completed", "call.completed"]`.
- **An object is its name alone on a line, with its entries indented below it.** Inside an object, keys are data, as today (DSL-034): they can start with either case, contain `-`, or be quoted, as in `"@timestamp"`, `Authorization` or `x-custom`. A nested object is a key alone on its line:

  ```text
  options
    method = "POST"
    path = "payments"
    body
      customerId = {{ params.customerId }}
      amount = {{ state.total.total }}
  ```

- **A name with nothing below it is an empty object,** just as a block with nothing below it is an empty block. This matters: a responder's `body` that is an empty object is sent as `{}`, while a responder without a `body` sends an empty response (LHTTP-008). A comment below the name doesn't change that:

  ```text
  Responder(unauthorized)
    statusCode = 401
    body
      // The body we want to add for this response.
  ```

- **A list in block form is written with `-` items, as in YAML.** Each `- ` stands for one level. The item's first entry follows the dash, and its other entries are aligned with that first one:

  ```text
  authors
    - name = "Ada"
      email = "ada@example.com"
    - name = "Grace"
      email = "grace@example.com"
  ```

  An item can also be a single value, as in `- "inbox/*.json"`, which makes `["inbox/*.json", ...]` and a list of `-` items two ways of writing the same list. A name can't hold both `-` items and entries of its own.

- **A value written after `=` has nothing below it.** A line indented below `name = value` is an error, except inside an expression or a list of values in brackets, which can span lines.

## 6. Schemas

Schemas are written in the schema blocks that manifests declare (DSL-115), such as `Params`, `Result` and `Schema(address)`. Their meaning is that of the schema language (SCH-001 to SCH-041), which this proposal doesn't change.

### 6.1 Properties

A property is its name, a colon and its type:

```text
Params
  name: string
  lastname?: string
  shout: boolean = false
```

- **A property is required unless a `?` follows its name.** [Section 6.4](#64-required-unless-marked) explains why, since this reverses a decision of the schemas proposal.
- **`= value` gives a default.** The default is a literal value, which makes the property optional for the caller and always present inside the workflow (SCH-007). A property can't have both a `?` and a default, since the default makes it optional already.
- **The colon is what makes an entry a property.** `type: string` declares a property named `type`, while `description = "..."` sets a keyword. A property's name never clashes with a keyword.
- **A property's keywords are indented below it,** as `name = value`, with the names and meanings they have today (DSL-116):

  ```text
  weight: number
    exclusiveMinimum = 0
    description = "The parcel's weight in kilograms"
  ```

- **A property's name** takes the form of an object's key (DSL-033). Any other text is quoted, as in `"@type": string`, which replaces the keyword `name`. Names are unique within their object.

### 6.2 Types

| Written as                                      | Means                                                                      | Today                       |
| ----------------------------------------------- | -------------------------------------------------------------------------- | --------------------------- |
| `string`, `number`, `integer`, `boolean`, `any` | A value of that type                                                       | `type = "string"`, ...      |
| `email`, `date`, `uuid`, ...                    | A string of that format, built in or the distribution's (SCH-020, SCH-021) | `format = "email"`          |
| `"NL" \| "DE" \| "FR"`                          | One of those values, all of one type                                       | `enum = ["NL", "DE", "FR"]` |
| `"EUR"`                                         | That value and no other                                                    | `enum = ["EUR"]`            |
| `object`                                        | An object, which takes any keys with `additionalProperties = true`         | `type = "object"`           |
| `@address`                                      | The named schema `address` (DSL-120)                                       | `type = @address`           |
| `[string]`, `[@error]`                          | A list of items of that type                                               | `Items { ... }`             |
| `map(number)`                                   | A map whose values are of that type                                        | `Values { ... }`            |

- **Type words belong to the notation.** They are written only where a type goes, so they are not reserved words (DSL-035) and are never strings: a property can still be named `string`. A format that a distribution declares can't take the name of a type (SCH-021).
- **`|` lists values, never types.** `string | integer` is an error, since a value has exactly one schema (SCH-003).

### 6.3 Objects and lists

The lines below a property can give its type, and then nothing follows the colon:

- **Properties below it make it an object:**

  ```text
  payment?:
    id: string
    status: string
    waited: integer
      description = "Milliseconds"
  ```

- **A `-` item below it makes it a list,** and the item holds the schema of the list's items, just as a `-` item in data holds an item. Here is a result that holds a list of customers, which takes 26 lines today:

  ```text
  Result
    customers:
      - id: integer
        name: string
        email: email

    resolver = {{ ({ customers: state.customers.rows }) }}
  ```

  The list's own keywords are written beside its item, and the item's keywords below the item:

  ```text
  items:
    minItems = 1
    - sku: string
      quantity: integer
        minimum = 1
  ```

  An item can be a type with keywords of its own, as in `- integer` with `minimum = 1` below it. A list has one schema for its items, so a list can't have two `-` items.

- **`[T]` is the one-line form of a list whose items are a type word or a named schema,** as `["a", "b"]` is the one-line form of a list of data: `skus?: [string]`, `errors?: [@error]`.
- **A schema block whose value isn't an object gives its type after a colon,** as in `Params: string` or `Result: boolean`, and holds its keywords below. A schema block that holds a `-` item is a list.
- **A schema block keeps the entries its manifest declares,** such as a `Result`'s `resolver` (DSL-115), and `Params` its `Rules`, as today.

### 6.4 Required unless marked

The schemas proposal made properties optional unless they say `required = true`. It also considered the opposite ([section 11 there](schemas.md#11-alternatives-considered)): "A forgotten marker would fail loudly, and more tools would qualify for strict mode. But optional by default is what JSON Schema does and what authors expect, and the export's `required` list is then exactly what the author marks."

This proposal recommends the opposite for the new notation, for three reasons:

- **What authors expect depends on the notation.** In TypeScript, TypeSpec and CUE, `name: string` must be given, and only `name?: string` may be left out. Kotlin and Swift likewise require a property declared with a type, unless it has a default or a nullable type. GraphQL is the exception: there, `name: String` may be null, and only `String!` may not. In the block form, JSON Schema's default was the natural one. In this notation, it would surprise most readers.
- **Most properties are required:** 151 of the 184 in the examples. The default should be the common case.
- **A forgotten marker fails loudly.** If an author forgets a `?`, a caller that leaves the property out is rejected, with a problem that names it. If an author forgets `required = true` today, the workflow receives `undefined` where it expects a value. Required properties also help agents: a tool whose properties are all required can use a provider's strict mode ([section 8 of the schemas proposal](schemas.md#8-exporting-to-json-schema)).

Only the notation changes. The service model keeps `required: true` on each required property, as SCH-007 has it: the DSL sets it on every property without a `?` or a default. Library users' schemas in TypeScript (FW-009) and the export (SCH-040) stay as they are.

## 7. Collections, and blocks that never run

### 7.1 Collections keep their names

DSL-126 lets a manifest mark a collection `x-tessere.inline`. The blocks of such a collection are written directly in the block that holds it, and each goes to the collection that accepts its type. The project's definitions use this today. Nothing in the DSL makes it specific to the project, so any collection could use it.

**Every other collection keeps its name.** The draft of this proposal applied a rule: a collection would be inline when the order of its blocks doesn't matter, and their type names say what they are. That made four collections inline:

| Collection                                                           | Draft: inline | Why                                                                                                                                                                                          |
| -------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The `Routes` of `HttpListener` and of the other listeners            | Yes           | A request is matched to a route by its method and path, and two routes can't share both (LHTTP-003), so their order doesn't matter                                                           |
| `Logger.Sinks`                                                       | Yes           | Every sink gets every record                                                                                                                                                                 |
| The `Queries` of the database connectors                             | Yes           | A step uses a query by its id                                                                                                                                                                |
| `ScheduleListener.Schedules`                                         | Yes           | Each schedule runs on its own timetable                                                                                                                                                      |
| `Workflow.Steps`, `BundleStep.Steps`                                 | No            | Steps run in the order they are written, and read what the steps before them stored                                                                                                          |
| `HttpListener/Route.Handlers`                                        | No            | A route's handlers run in order, until one answers (LHTTP-012)                                                                                                                               |
| `HttpListener/Handler.Responders`                                    | No            | The first responder whose condition holds answers (LHTTP-008)                                                                                                                                |
| The `Events` of `Stream` and `Progress`                              | No            | An event is sent in the form of the first block whose condition holds (LHTTP-018)                                                                                                            |
| `FilesystemListener.Watchers`                                        | No            | The first watcher, in order, that matches a change handles it                                                                                                                                |
| The `Rules` of `Params`                                              | No            | Every rule runs, in order, and their errors are reported in that order                                                                                                                       |
| `HttpListener.Handlers`, `HttpListener.Responders`                   | No            | They hold reusable definitions, which run only where a route refers to them (LHTTP-013, LHTTP-015). A handler written directly in the listener would read as one that runs for every request |
| `Agent.Tools`, `McpListener.Tools`                                   | No            | `Workflow(@shipping-cost)` is a tool only because it is inside `Tools`. Written directly in an agent, it would read as a workflow the agent runs                                             |
| The `Responders` of `OpenApiListener/Route` and `GrpcListener/Route` | No            | Responders answer in order. These listeners are placeholders                                                                                                                                 |

It was dropped when the proposal was accepted. Whether a collection's order matters depends on what its component does at run time, such as how a listener matches a route to a request, and a script can't show it. In the converted scripts, an `HttpListener` held its routes directly, beside its named `Handlers` and `Responders`, and a reader couldn't tell from the text why one collection had no name and the others did. One rule, that a collection is written under its name, is easier to learn, and it costs a level only in the four collections above.

The project's definitions stay inline, in any order, as DSL-126 has them: they were inline before this proposal, and each one's type, such as `HttpListener` or `Workflow`, says what it is. The model records no difference between an inline collection and one written with its name, so the choice doesn't change any service model.

For the collections whose order matters, inline blocks would be wrong, not only harder to read. The blocks of an inline collection are gathered from wherever they are written in the body (DSL-126), which would let the text of an ordered collection contradict what runs. If a handler's responders were inline, this would be valid:

```text
Handler
  Responder(greeting)
    body
      message = {{ workflow.message }}

  Workflow(@greet)
    params
      name = {{ request.body?.name }}

  Responder(missing)
    condition = {{ !workflow }}
    statusCode = 404
```

The handler would still run its call first, and then try `greeting` and then `missing` (LHTTP-012), though `greeting` is written above the call, and the call splits the two responders. With `Responders` named, a handler's responders are written together, in the order in which they are tried. The collection as a whole can still be written above the call, as today, but its blocks can't be split up or mixed with other entries. Had the two responders both been called `greeting`, the second would be `DSL_DUPLICATE_ID`, as today, since ids are unique within a collection, inline or not (DSL-061).

### 7.2 Blocks that never run

The example has a second problem, which scripts can have today too: `greeting` has no condition, so it always answers, and `missing` never does. Nothing reports it.

A manifest marks a collection whose blocks are tried in order with a new keyword, `x-tessere.firstMatch`, which names the attribute that decides: `firstMatch: { attribute: condition }`. It says that the first block whose attribute holds is used, and that a block without the attribute, or whose attribute is `true`, always holds. The DSL then warns, with `DSL_NO_EFFECT`, about each block after one that always holds:

```text
Responder(missing) is never reached: Responder(greeting) above it has no condition, so it always matches first
```

- **An alias counts as its definition:** `Responder(@bad-request)` in a handler holds when the listener's `bad-request` does.
- **Blocks can compete for part of what is tried.** A stream's `Event` blocks don't all compete: an event takes the form of the first block whose `on` takes it and whose condition holds (LHTTP-018). Their collection says so with `per`, `firstMatch: { attribute: condition, per: on }`. A block is then hidden only when the blocks above it that always hold take, between them, every event that its `on` takes, among the events the distribution declares, matched as the listener matches them. Without a condition, an `Event(any)` with `on = "step.*"` hides an `Event(started)` below it with `on = "step.started"`, but not one with `on = "tool.started"`.
- **Where it is declared:** on a handler's `Responders`, and, with `per: on`, on the `Events` of `Stream` and of the MCP listener's `Progress`. The listener's own `Responders` are not marked, since they are chosen by their ids, not in order.
- **The DSL still knows no component** (DSL-020). The manifest says which collections are tried in order, and by which attribute.
- **It doesn't cover a handler that always answers,** which leaves the handlers after it in a route unused. Whether a handler answers depends on what the listener does with the handler as a whole, which a keyword on one collection can't say.
- **Today's examples raise no such warning.** In every handler and stream, the block without a condition comes last.
- **It works in today's syntax too,** so it can be added before the rest of the proposal.

## 8. The hard cases

These are the constructs in `examples/` that are hardest to write without braces, each converted.

**MongoDB documents: a list of nested objects.** The pipeline of `Query(order-by-id)` in [examples/hello-mongodb](../../examples/hello-mongodb/index.tess) is today:

```hcl
pipeline = [
  { "$match" = { _id = { "$oid" = ":id" } } },
  {
    "$lookup" = {
      from = "customers"
      localField = "customer"
      foreignField = "_id"
      as = "buyer"
    }
  },
  {
    "$set" = {
      customer = { "$first" = "$buyer.name" }
      created = { "$toDate" = "$_id" }
    }
  },
  { "$unset" = "buyer" }
]
```

It becomes:

```text
pipeline
  - "$match"
      _id
        "$oid" = ":id"
  - "$lookup"
      from = "customers"
      localField = "customer"
      foreignField = "_id"
      as = "buyer"
  - "$set"
      customer
        "$first" = "$buyer.name"
      created
        "$toDate" = "$_id"
  - "$unset" = "buyer"
```

**A list inside an object inside a list.** The filter of `ConnectorStep(orders)`, `{ "$or" = [ { "$expr" = { "$eq" = [":status", null] } }, { status = ":status" } ] }`, becomes:

```text
filter
  "$or"
    - "$expr"
        "$eq" = [":status", null]
    - status = ":status"
```

**An object on one line,** `update = { "$set" = { status = "cancelled" } }`, becomes:

```text
update
  "$set"
    status = "cancelled"
```

**A result that is a list.** In `examples/tea-shop/src/workflow/backend/backend-orders.tess`, 14 lines of `Result { Items { Properties [ ... ] } }` become:

```text
Result
  - id: string
    total: number
```

**A step's result: an open object, with a nested object and a default.** `ConnectorStep(payment)` in `examples/tea-shop/src/workflow/web/checkout.tess`:

```text
Result
  additionalProperties = true
  data:
    id: string
    status: "pending" | "settled"
    retryAfterMs: integer = 0
```

**A list of objects in a parameter.** `history` in [examples/hello-agent](../../examples/hello-agent/index.tess):

```text
Params
  question: string
  history?:
    - role: "user" | "assistant"
      text: string
```

**A non-object schema, a nullable result, named schemas and rules,** from [examples/extended](../../examples/extended/index.tess):

```text
Workflow(validate-request-id)
  Params: string
    description = "The request Id"

  Result: boolean
    description = "If the request ID validated"
    resolver = {{ … }}

Workflow(handle-ticket)
  Result
    nullable = true
    answer: string

Schema(error)
  type?: string
    description = "The error type"
  code?: string
    description = "The error code"
  description?: string
    description = "A description of the error"

Workflow(my-workflow)
  Result
    status: string
    message?: string
    errors?: [@error]

Workflow(shipping-cost)
  Params
    weight: number
      exclusiveMinimum = 0
    country: "NL" | "DE" | "FR"

    Rules
      Rule(france-weight)
        path = "weight"
        condition = {{ params.country !== "FR" || params.weight <= 20 }}
        error
          code = "TOO_HEAVY"
          message = "A parcel to France weighs at most 20 kg"
```

In `Schema(error)`, a property named `description` has the keyword `description`, without a clash.

**Nested bundles, each with a resolver after its steps.** `BundleStep(lookup)` in `checkout.tess`, with most expressions shortened. Indentation shows which bundle each `resolver` belongs to, as the closing `]` of `Steps` does today:

```text
BundleStep(lookup)
  concurrent = true

  Steps
    WorkflowStep(customer)
      workflow = @customer-overview
      params
        customerId = {{ params.customerId }}

    BundleStep(basket)
      Steps
        DataStep(lines)
          resolver = {{ … }}

        HaltStep(unknown-item)
          condition = {{ state.lines.some((line) => !line.known) }}
          resolver = {{ … }}

        DataStep(subtotal)
          resolver = {{ state.lines.reduce((sum, line) => sum + line.amount, 0) }}

      resolver = {{ ({ lines: state.lines, subtotal: state.subtotal }) }}

  resolver = {{ ({ customer: state.customer, basket: state.basket }) }}
```

**Expressions whose language uses indentation.** A `(pour)` resolver is CoffeeScript, in which indentation has meaning. Its text is inside `{{ }}`, so it keeps its own layout:

```text
Result
  cost: number
  currency: "EUR"

  resolver = (pour){{
    {base, perKg} = config.shipping_rates[params.country]
    cost: base + perKg * params.weight
    currency: "EUR"
  }}
```

**Empty objects.** The listener-level responders of `examples/extended` give `headers` and `body` as empty objects, each holding only a comment. They stay empty objects, as [section 5](#5-values) says, rather than being left out.

**Streams, tools and imports.** These come from `examples/extended` and `examples/hello-mcp-client`: a call that streams, with its `Events`; an agent's tools, which keep `Tools`, here with one tool of each kind; and an import, at the level of the blocks it brings in:

```text
Agent(@shipping-assistant)
  params
    question = {{ request.body?.question }}

  Stream
    events = ["tool.completed", "call.completed"]
    nested = true

    Events
      Event(status)
        on = "tool.started"
        condition = {{ event.workflow === 'shipping-assistant' }}
        data
          text = "Looking it up…"
          tool = {{ event.data.tool }}

Agent(shipping-assistant)
  model = @claude

  Tools
    Workflow(@shipping-cost)
    Agent(@packaging-advisor)
    Connector(@shipping)
      include = ["shipping-cost", "delivery-time"]

Route(createResource)
  Responders
    HttpResponder(my-http-responder)
      statusCode = 200

    import "./server-error.responder.tess"
```

## 9. Grammar

These rules replace the grammar of [section 4 of the DSL SPEC](../../packages/components/dsl/SPEC.md#4-blocks-attributes-and-children). `NL` is the end of a line. `INDENT` and `DEDENT` are the tokens that a line indented by two more spaces, or by fewer, gives. A `- ` gives `ITEM` followed by `INDENT`, so that an item's entries are one level deeper than its dash, the first of them on the dash's line.

```ebnf
script     = block ;                                   (* the main file *)
imported   = block { block } ;                         (* an imported file *)
block      = header NL [ INDENT { entry } DEDENT ] ;
header     = TypeName [ "(" [ "@" ] Id ")" ] [ ":" type ] ;
entry      = attribute | object | block | property | import ;
attribute  = Key "=" value NL ;
object     = Key NL [ INDENT ( { member } | { item } ) DEDENT ] ;   (* an object, empty, or a list *)
member     = attribute | object | Comment ;
item       = ITEM INDENT ( value NL | entry { entry } ) DEDENT ;
property   = Key [ "?" ] ":" [ type ] [ "=" value ] NL [ INDENT { entry | item } DEDENT ] ;
type       = TypeWord | Reference | "[" type "]" | "map" "(" type ")" | literal { "|" literal } ;
import     = "import" String NL ;
value      = String | Number | Boolean | "null" | Reference | Placeholder | Expression | Template | list ;
list       = "[" [ value { "," value } ] "]" ;                       (* newlines inside are free *)
Key        = Name | String ;
```

- **The grammar is wider than what is valid,** as today: the parser accepts any entry in any body, since it parses before it knows any manifest. The validator reports, among other things:
  - a property outside a schema block;
  - a bare word as data;
  - attributes in a collection.
- **Two tokens tell entries apart.** After a name, `=` starts an attribute, `:` or `?` a property, and `(` a block header. The end of the line starts a block when the name is upper-case, and otherwise an object or a list, which its first indented line tells apart.
- **Nothing that is valid today stays valid.** Every block of every script changes, which is why the change comes with a conversion of every script ([section 14](#14-accepting-the-proposal)).

## 10. What tessere validate reports

The checks of today stay, reported at the same places. These diagnostics are new or different:

| A script writes                                                                                                                | Diagnostic                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| A line indented by an odd number of spaces, or two levels deeper                                                               | `DSL_SYNTAX`, saying how far the line is indented and how far its entries are                                             |
| A tab in the indentation                                                                                                       | `DSL_SYNTAX`                                                                                                              |
| `{` or `}` outside an expression                                                                                               | `DSL_SYNTAX`, saying that blocks are written by indentation                                                               |
| A line indented below `name = value`                                                                                           | `DSL_SYNTAX`, saying that a value after `=` has nothing below it                                                          |
| An entry the block doesn't take, which an enclosing block does                                                                 | As today, with a hint that the entry may be indented one level too deep, naming the block that takes it (DSL-015)         |
| An attribute in a collection                                                                                                   | `DSL_UNKNOWN_ATTRIBUTE`, saying that a collection holds blocks                                                            |
| `-` items and entries under one name                                                                                           | `DSL_SYNTAX`                                                                                                              |
| A bare word as data, such as `- string` outside a schema                                                                       | `DSL_INVALID_VALUE`, saying that strings are quoted (DSL-053)                                                             |
| A property outside a schema block                                                                                              | `DSL_UNKNOWN_ATTRIBUTE`, saying that only schema blocks such as `Params` declare properties                               |
| A type word that doesn't exist                                                                                                 | `DSL_INVALID_VALUE`, with the types and formats there are, and the closest one                                            |
| `string \| integer`, or enum values of different types                                                                         | `DSL_INVALID_VALUE`, saying that `\|` lists values (SCH-003)                                                              |
| A property with both a `?` and a default                                                                                       | `DSL_INVALID_VALUE`, as a default on a required property is today (DSL-119)                                               |
| Two `-` items in a list's schema                                                                                               | `DSL_INVALID_VALUE`, saying that a list has one schema for its items                                                      |
| A keyword of another type, such as `minItems` below a list's item                                                              | `DSL_INVALID_VALUE`, as today, saying where the keyword belongs                                                           |
| A property's name written twice in an object                                                                                   | `DSL_DUPLICATE_NAME`, where two `Property` blocks with one id get `DSL_DUPLICATE_ID` today                                |
| `Properties`, `Property`, `Items`, or `type`, `format`, `enum`, `required`, `default` or `name` in a schema                    | `DSL_UNKNOWN_ATTRIBUTE`, naming the form that replaces it                                                                 |
| A block of a `firstMatch` collection that blocks above it always take first, such as a responder after one without a condition | `DSL_NO_EFFECT`, a warning, naming the blocks above that always match (DSL-127, [section 7.2](#72-blocks-that-never-run)) |

The hint for an entry indented too deep is the main answer to the drawback that OQ-1 names for indentation: "indentation errors". YAML can only report that a line doesn't fit. The DSL knows from the manifests which block takes each entry, so it can say where the line belongs.

## 11. What stays the same

- **The service model** (DSL-095). Every script, converted, builds the model it builds today, apart from source locations. The conversion is checked against that ([section 14](#14-accepting-the-proposal)). Everything that reads the model, such as the runtime, the Standard Distribution, the components, the schema engine and the export to JSON Schema, is unchanged.
- **Values.** String literals are always quoted (DSL-053), and DSL-051, which withdrew unquoted strings, stays withdrawn. Type words are a closed set, written in one place only.
- **Expressions and templates,** with their engines, selectors and checks (DSL-090 to DSL-110).
- **References, placeholders, file placeholders and data URLs.**
- **Imports.** Each file is parsed on its own, from column 0, and an import's blocks are put at its place (DSL-080).
- **Bundling** (DSL-125). The bundler already indents an imported file's text to the import's place. With this proposal, that indentation is needed for the bundle to mean what the script means, and not only for its looks. The lines of expressions keep the rule they have today.
- **Manifests keep JSON Schema** (CORE-018). The notation is only for what scripts write.

## 12. Alternatives considered

- **Shorter braces.** The schema notation with braces, and commas between entries on one line. It would save lines, but the author would still choose between brackets and match their closers, and long lines are not easier to write.
- **Closing keywords,** such as `end`, as in Ruby or Lua. Each block would still need its closer, written as a word.
- **YAML itself.** OQ-1 considered it. Ids, references, placeholders and expressions would become strings, read by conventions on top of YAML. A value that starts with `{{` must be quoted in YAML, which reads it as the start of an object, and Ansible's documentation warns about exactly that. YAML's errors also come from its parser, without the manifests' knowledge. This proposal borrows YAML's layout and its `-`, and keeps the DSL's own grammar, types and diagnostics.
- **Indentation of any consistent width,** as in Python. It would accept text pasted with four spaces, but it would give scripts more than one layout, and errors that can't say how deep a line should be.
- **Expressions without `{{ }}`,** such as `condition := workflow.found`, with an indented block for a multi-line one. It would remove the last braces of scripts. But a delimited expression keeps its own layout, a template still needs `{{ }}` inside its string, and indentation with `{{ }}` is a combination that authors know from GitHub Actions, Ansible and Helm.
- **`list` with an `Items` block, or `[object]`, for a list of objects in a schema.** A `-` item is how a list of data is written, so a list's schema is written the same way.
- **Optional by default, with `!` for required,** as GraphQL does. It would put a marker on 82% of properties, and keep the silent failure of [section 6.4](#64-required-unless-marked).
- **`enum("NL", "DE", "FR")` instead of `|`.** It couldn't be mistaken for a union of types, but `|` reads as "or", as it does in TypeScript and CUE, and a union of types gets a precise diagnostic.
- **Inline collections where order doesn't matter,** as the draft had it: routes, sinks, queries and schedules written directly in the block that holds them. It saves a level in each, but the rule depends on what components do at run time, which a script can't show ([section 7.1](#71-collections-keep-their-names)).
- **Every collection inline, in any order,** as DSL-126 lets the project's definitions be. It would save a level for steps, handlers and responders, but the text could then split or reorder blocks that run in order, as [section 7.1](#71-collections-keep-their-names) shows.
- **Every collection inline, with a rule of order:** in a body, the blocks of an inline collection come after its other blocks. It would forbid the responder above the call, and every example already follows it. But attributes could still stand between the blocks, such as a handler's `store` between two responders, and a reader would still collect a collection's blocks from the body, rather than find them together under a name.
- **A route's own handler,** in which a route takes a call and responders directly. It would save a level in 36 of 37 routes. But it needs the call types to move up to the listener, and a new manifest keyword, `atLeastOne`, so it is left for a proposal of its own.
- **Descriptions as strings before their property,** as GraphQL writes them. That would give a bare string a meaning that depends on where it stands.

## 13. Open questions

- **Maps.** No example uses one. `map(number)` is proposed for a map whose values are a type word or a named schema. Whether a map whose values need a schema of their own is written with a `Values` child, or otherwise, is decided with the first one.
- **An empty object, or a forgotten one.** `body` with nothing below it is an empty object. An author who meant to write its entries and forgot gets an empty body without a warning. The examples write a comment below such a name, which could become a convention.
- **Scalar `-` items in data.** This proposal allows `- "a"`, the block form of `["a"]`, which gives scalar lists two forms. Allowing only `[ ]` for them would keep one.
- **Literal types.** `currency: "EUR"` may read as a default to someone who doesn't know the notation. A default is always written with `=`.
- **Handlers that always answer.** A handler whose responders include one without a condition always answers, so the handlers after it in a route never run. `firstMatch` can't see that ([section 7.2](#72-blocks-that-never-run)). A keyword that says when a block always answers, by what it holds, could, and is left for when it is needed.
- **Code blocks in documentation.** `hcl` highlighting no longer fits scripts. The documents would use plain code blocks until an editor grammar exists.

## 14. Accepting the proposal

The change is made at once, so that scripts never have two syntaxes. Tessere is before version 1.0, so existing scripts are not converted automatically: they change along with the examples.

| Layer             | Change                                                                                                                                                                                                                                                                                                                                                                                                 | Touches                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| DSL               | The tokenizer gives `INDENT`, `DEDENT` and `ITEM`, and the tokens `:`, `?` and `\|`. The parser reads entries by indentation, and objects, `-` lists and property declarations. A pass decides, from the manifests, whether an upper-case entry is a child or a collection. The schema reader and the schema checks read the notation. The warning for blocks that never run is done (`FirstMatch.ts`) | `Tokenizer.ts`, `Parser.ts`, `Node.ts`, `Inline.ts`, `Schemas.ts`, `SchemaValidation.ts`, `Validator.ts`, `Values.ts`, `Bundler.ts` |
| Manifest format   | `x-tessere.firstMatch`, beside `exactlyOne` and `atMostOne`                                                                                                                                                                                                                                                                                                                                            | `packages/components/manifest`                                                                                                      |
| Manifests         | `firstMatch` on the collections of [section 7.2](#72-blocks-that-never-run)                                                                                                                                                                                                                                                                                                                            | The `manifest.yaml` of listener-http and listener-mcp                                                                               |
| Examples and docs | Every script, converted with a one-off script. The [Reference](../reference.md), the [User Guide](../user-guide.md), the [Tutorial](../tutorial.md), `docs/internals.md`, and the READMEs and SPECs that show scripts. Accepted proposals stay as they are, since they record what was accepted                                                                                                        | `examples/`, `docs/`, the READMEs of dsl, agent, listener-http, workflow and the connectors                                         |
| Tests             | Every test that writes a script, and new tests for indentation, `-` lists, empty objects, the notation and the hints                                                                                                                                                                                                                                                                                   | The DSL's tests, and `packages/tessere/src/example.test.ts` and `Runtime.test.ts`                                                   |

**Checking the conversion.** Before anything changes, the service model of every example is saved without its source locations. After the conversion, every converted script must build exactly that model. This is the check that the new syntax means what the old one did, the MongoDB documents and the empty bodies included.

**What changes in the specification:**

- **The [DSL SPEC](../../packages/components/dsl/SPEC.md):**
  - Section 3: DSL-032 is replaced by the rules of indentation, and DSL-034 gains `:` and `-`.
  - Section 4: the grammar, and DSL-043, since a child and a collection are written alike.
  - DSL-045: a `?` marks only a property that the script declares.
  - Section 5: objects, empty objects and `-` lists.
  - Sections 8.2 (bundling), 12 (formatting) and 13 (schemas), from DSL-116 to DSL-121.
  - The example of section 2, and the Status section.
- **The [top-level SPEC](../../SPEC.md):** OQ-1 is resolved, and section 7 describes the syntax.
- **The [schema SPEC](../../packages/components/schema/SPEC.md):** SCH-021, so that a format can't take the name of a type. SCH-007 stays, since it describes the model.
- **The [manifest SPEC](../../packages/components/manifest/SPEC.md):** the forms of entries, since a child and a collection are written alike. `firstMatch` is already in CORE-018 and CORE-031, and the listener SPECs say which collections declare it.
- **New requirements get their ids when the proposal is accepted,** since ids are never reused.
