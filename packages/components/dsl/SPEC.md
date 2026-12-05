# @tessere/dsl specification

This document specifies the DSL component: the structural language of Tessere scripts and how the component turns a script into a service model. It is part of the Tessere specification: read [section 7 of the top-level SPEC.md](../../../SPEC.md#7-dsl) first, which holds the requirements on the DSL as a whole, and [section 3.5](../../../SPEC.md#35-dsl-and-cli) for the component's role. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a first draft, based on the example in [examples/extended/index.tess](../../../examples/extended/index.tess). It defines the structural part of the DSL, whose syntax, by indentation, is from [the proposal for scripts without braces](../../../docs/proposals/indented-syntax.md). The logic part, the language written between `{{ }}`, belongs to the expression engines ([OQ-2](../../../SPEC.md#oq-2-expression-language)); this document defines where expressions may appear, how they are delimited and how an engine is selected.

## 1. Overview

A script has two aspects:

- **Structure:** blocks that configure components, set their attributes and group them. This document specifies it.
- **Logic:** expressions between `{{ }}` for conditions, mappings and transformations, written in the language of an expression engine.

The structural DSL is generic. Every block in a script names a component type, and every rule about what that block may contain comes from the component's manifest ([manifest SPEC](../manifest/SPEC.md)). The DSL component knows nothing about HTTP, Kafka or any other component. A distribution's own components are therefore validated in the same way as standard ones (DSL-013).

The DSL component processes a script in this order:

1. **Parse** the files into a syntax tree that keeps source locations and comments ([sections 3 to 6](#3-lexical-structure)).
2. **Shape** the tree after the manifests: read each block written under the name of a collection as that collection (DSL-043), and the notation of each schema block into the blocks and keywords of the schema language ([section 13](#13-schemas)).
3. **Resolve** the type of every block through the nested scopes of the manifests ([section 7](#7-type-resolution)).
4. **Validate** every block's attributes and children against its type's manifest ([section 4](#4-blocks-attributes-and-children)).
5. **Resolve references** between definitions ([section 6](#6-references)).
6. **Check expressions**: their delimiters here, their contents through the expression language ([section 9](#9-expressions)).
7. **Build** the service model (CORE-015, [section 10](#10-output)).

Requirements:

- **DSL-020** (MUST) The DSL component MUST NOT contain knowledge of any specific component type. Every rule about what a block may contain MUST come from component manifests (CORE-016).
- **DSL-021** (MUST) The DSL component MUST be created with a set of component manifests, normally those listed in a distribution's service definition (CORE-022), and MUST validate scripts against those manifests only.
- **DSL-022** (MUST) Processing a script MUST return a list of diagnostics ([section 11](#11-diagnostics)), and a service model if and only if there are no errors.
- **DSL-023** (SHOULD) Processing SHOULD report as many errors as it can in one pass rather than stopping at the first.
- **DSL-024** (MUST) The DSL component MUST interpret the manifest schemas itself, as a description of what each block may contain, and MUST NOT validate a script by passing it, or values from it, to a general-purpose JSON Schema validator. Every violation, such as a missing required attribute, an undeclared entry or a value outside an `enum`, MUST be reported as a diagnostic at the file, line and column of the definition concerned (DSL-100).
- **DSL-025** (MAY) The DSL component MAY assume that the manifests it is given are valid, because they are verified before a component is published (CORE-031).

## 2. Example

This example is the script in [examples/extended/index.tess](../../../examples/extended/index.tess), shortened and adjusted to the rules in this document.

```text
Project
  title = "Customer registration"
  version = "1.0.0"
  license = "MIT"

  Config
    api_url = %env(CUSTOMER_API_URL)%
    api_token = %secret(CUSTOMER_API_TOKEN)%

  HttpConnector(customer-api)
    description = "The customer API"

    Config
      baseUrl = {{ config.api_url }}
      timeout = 30_000
      headers
        Authorization = "Bearer {{ config.api_token }}"

  HttpListener(public-api)
    Config
      port = 8080

    Routes
      Route(register)
        method = "POST"
        path = "/api/v1/customers"

        Handlers
          Handler
            Workflow(@register-customer)
              params
                firstname = {{ request.body?.firstname }}
                email = {{ request.body?.email }}

            Responders
              Responder(created)
                condition = {{ workflow.status == "success" }}
                statusCode = 201
                body
                  message = {{ workflow.message }}

              import "./server-error.responder.tess"

  import "./register-customer.workflow.tess"
```

The structure of a script is its indentation (DSL-032): the entries of a block are the lines below it, indented by two more spaces. The connector, the listener and the workflow are the project's definitions, written directly in `Project`: each goes to the collection of the project that accepts its type (DSL-126). The route is written directly in the listener, whose routes are an inline collection too, while the route's `Handlers` and the handler's `Responders` keep their names, since their blocks run in order. Each import is replaced by the blocks in the imported file, at the position of the import. `register-customer.workflow.tess` holds the workflow:

```text
Workflow(register-customer)
  description = "Registers a new customer"

  Params
    firstname: string
    email: email

  Result
    status?: string
    message?: string

  Steps
    ConnectorStep(create)
      connector = @customer-api
      options
        method = "POST"
        path = "/customers"
        body = {{ params }}
```

And `server-error.responder.tess` holds a responder that any handler can import:

```text
Responder(server-error)
  statusCode = 500
  body
    message = "Something went wrong"
```

The names used inside expressions, such as `config`, `request`, `workflow` and `params`, are illustrative. They are set by the components that evaluate the expressions, through their manifests ([section 9](#9-expressions)).

## 3. Lexical structure

- **DSL-030** (MUST) A script file MUST be UTF-8 text. Script files SHOULD use the extension `.tess`.
- **DSL-031** (MUST) The DSL MUST support line comments (`// ...`) and block comments (`/* ... */`, not nested). Comments MUST be kept in the syntax tree, so that the formatter can preserve them (DSL-096).
- **DSL-032** (MUST) The structure of a script MUST be its indentation. Each entry MUST start on a line of its own, and the entries of a block, an object or a list MUST be the lines below it, indented by exactly two more spaces: the first line indented less ends them. The blocks at the top of a file MUST start at its first column. A line indented by a number of spaces that is not a multiple of two, with a tab, or more than one level deeper than the entries it belongs to, MUST be `DSL_SYNTAX`, saying how far it is indented and how far those entries are. Blank lines, and lines that hold only a comment, MUST NOT count, however they are indented. Inside an expression, a string, a block comment and a list of values in brackets, indentation and newlines MUST NOT be significant, so that these can span lines. The items of a list in brackets MUST be separated by commas, and a comma MUST be followed by another item, so a trailing comma MUST be an error. Entries MUST NOT be separated by commas. A `{` or a `}` outside an expression MUST be `DSL_SYNTAX`, saying that structure is written by indentation. Other whitespace MUST NOT be significant.
- **DSL-033** (MUST) Names MUST follow these forms:

  | Name                  | Form                                           | Examples                                  |
  | --------------------- | ---------------------------------------------- | ----------------------------------------- |
  | Type and child names  | `[A-Z][A-Za-z0-9]*`                            | `HttpListener`, `Routes`, `Config`        |
  | Attribute names       | `[a-z_][A-Za-z0-9_]*`                          | `baseUrl`, `status_code`                  |
  | Ids                   | `[A-Za-z_][A-Za-z0-9_-]*`                      | `customer-api`, `create`                  |
  | Keys in object values | `[A-Za-z_][A-Za-z0-9_-]*`, or a string literal | `Content-Type`, `Authorization`, `"$ref"` |
  | Names of properties   | `[A-Za-z_][A-Za-z0-9_-]*`, or a string literal | `firstname`, `x-request-id`, `"@type"`    |

- **DSL-034** (MUST) In a block's body, a name that starts with an upper-case letter MUST denote a block: a child, a collection or a block of an inline collection (DSL-126). A name that starts with a lower-case letter or `_` MUST denote an attribute: followed by `=`, with its value on the same line; and alone on its line, with an object or a list below it (DSL-128). A name followed by `:` or `?:` MUST declare a property of a schema, whatever its case (DSL-117), and a line that starts with `- ` MUST be an item (DSL-118, DSL-128). Inside an object value, keys are data and this rule does not apply.
- **DSL-035** (MUST) `import`, `true`, `false` and `null` MUST be reserved words.
- **DSL-036** (MUST) A key in an object value, and the name of a property (DSL-117), MAY be a string literal (DSL-053), so that a key can hold any text, such as `"$ref"`, `"application/json"`, `"200"` or `"null"`. The key MUST be the text the literal stands for, so `x-id` and `"x-id"` are the same key (DSL-044). A quoted key MUST NOT contain an expression: an unescaped `{{` MUST be an error, and `\{{` stands for a literal `{{`. The key `$__value__` is reserved by Tessere (CORE-036) and MUST be an error.

## 4. Blocks, attributes and children

The grammar of the structure, in EBNF. `NL` is the end of a line, and `INDENT` and `DEDENT` the start of the lines indented by two more spaces, and of the line indented less after them (DSL-032). Values, objects and lists are in [section 5](#5-values); properties, types and the items of a list's schema in [section 13](#13-schemas).

```ebnf
script     = block ;                                   (* the main file *)
imported   = block { block } ;                         (* an imported file, section 8 *)
block      = header NL [ INDENT { entry } DEDENT ] ;
header     = TypeName [ "(" [ "@" ] Id ")" ] [ ":" type ] ;
entry      = attribute | object | block | property | item | import ;
attribute  = AttrName "=" value NL ;
object     = AttrName NL [ INDENT ( { member } | { listItem } ) DEDENT ] ;
import     = "import" String NL ;
```

A **block** configures one component instance. `HttpConnector(customer-api)` instantiates the type `HttpConnector` with the id `customer-api`. Below it, its entries:

- An **attribute** (`timeout = 30_000`) sets a value. One whose value is an object or a list is its name alone, with the value below it (DSL-128).
- A **child** (`Config`, with its entries below it) is a block written once in its parent, without an id. Its name is both the child's name in the parent and its type.
- A **collection** (`Handlers`, with its blocks below it) holds any number of blocks, each with its own type. A child and a collection are written alike: whether a name is one or the other, the manifest says (DSL-043).
- A block of an **inline collection**, such as `HttpListener(api)` in `Project`, is written directly in the body, with no collection's name above it, and belongs to the collection that accepts its type (DSL-126).
- An **import** (`import "./checkout.workflow.tess"`) brings in the blocks of another file at its position ([section 8](#8-multiple-files)).

A block with nothing below it has no entries.

A block whose id is written as a reference, `Handler(@check)`, is a **reference block** ([section 6](#6-references)).

What a block may contain is declared by its type's schema in the manifest (CORE-016, CORE-028). Each property of the schema is one entry of the block: an attribute, a child or a collection, depending on its name and schema.

- **DSL-040** (MUST) Each block MUST resolve to a type ([section 7](#7-type-resolution)). The id in parentheses MUST be required, allowed or rejected as the type's manifest declares.
- **DSL-041** (MUST) A block MUST be validated against its type's schema, with each attribute, child and collection as a property. An entry the schema does not declare MUST be an error unless the schema allows additional properties. A missing required property MUST be an error.
- **DSL-042** (MUST) Defaults declared in the schema MUST be applied, so that the service model holds every value the component is instantiated with.
- **DSL-043** (MUST) Each entry MUST be written in the form its property declares (CORE-028): an attribute as `name = value`, or as its name alone with an object or a list below it (DSL-128); and a data child, a component child or a collection as its name, with its entries below it. A script writes a child and a collection alike, so the DSL component MUST read a block whose name is that of a collection as the collection, and the blocks below it as its members: one that gives an id MUST be `DSL_ID_REQUIRED`, and one that gives attributes `DSL_UNKNOWN_ATTRIBUTE`, since a collection has neither. A data child holds only attributes, validated against the property's schema. Each block in a component child or collection MUST resolve to a type the property's `x-tessere.component` accepts (DSL-071), and MUST be validated against that type's own schema. Limits on a collection's size (`minItems`, `maxItems`) MUST be checked.
- **DSL-044** (MUST) A name MUST NOT appear more than once in the same block, whether as an attribute, a child or a collection. The blocks of an inline collection are told apart by their ids, so several of them MAY have the same type name (DSL-126). A key MUST NOT appear more than once in the same object value.
- **DSL-112** (MUST) A block whose type's schema names entries with `x-tessere.exactlyOne` (CORE-018) MUST give exactly one of them: none MUST be `DSL_MISSING_REQUIRED`, and more than one `DSL_EXCLUSIVE`. With `x-tessere.atMostOne`, it MAY give none, and more than one MUST be `DSL_EXCLUSIVE`. The same MUST hold for an object written as a literal whose schema names its keys so, such as a Postgres step's `query` and `sql` (DSL-132).
- **DSL-113** (MUST) A value whose schema has `x-tessere.events` names events, as a string or a list of strings, in which a `*` stands for one word of a name. Each MUST match an event that a type of the distribution declares, nested types included (CORE-039); one that matches none MUST be `DSL_UNKNOWN_EVENT`, so that a mistyped name does not silently match nothing.
- **DSL-114** (MUST) A block MUST NOT have an id that its type's schema lists in `x-tessere.reservedIds`; one that does MUST be `DSL_INVALID_VALUE`, naming the reserved ids.
- **DSL-127** (MUST) The blocks of a collection whose property declares `x-tessere.firstMatch` (CORE-018) are tried in order, and the first that matches is used, as a handler's responders are (LHTTP-008). A block matches when its `attribute` holds, and always matches when it doesn't give the attribute, or gives `true`. Each block that the blocks above it always take first MUST be reported as a warning, `DSL_NO_EFFECT`, naming those blocks. Without `per`, that is every block after the first that always matches. With `per`, it is a block for which the blocks above it that always match take, between them, everything its attribute `per` takes: the events of the distribution that its names take, as a listener matches them (CORE-043), for an attribute that declares `x-tessere.events`, or else the literal values it gives. An alias MUST be judged by the definition it stands for (DSL-106). A block whose attribute is an expression may or may not match, so it hides no other block, and neither does a block that is hidden itself, nor, with `per`, a block whose attribute `per` isn't written as literals or takes no event (DSL-113).
- **DSL-136** (MUST) The blocks of a collection whose property declares `x-tessere.stopsAt` (CORE-018) run in order, and none runs after a block that gives one of the entries it names, an entry that makes the block always answer. No component's manifest declares it now: a route's handlers once did, for a handler that calls a `Workflow` or an `Agent`, until such a handler let the next one run when none of its responders matches (LHTTP-012). Each block after such a block MUST be reported as a warning, `DSL_NO_EFFECT`, naming that block and the entry it gives. An alias MUST be judged by the definition it stands for (DSL-106). A block that gives none of the entries may or may not answer, so it hides no other block. The rule is an option of its own, rather than a part of `firstMatch` (DSL-127), as CORE-018 requires of a new rule, so that a DSL that doesn't know it, such as an editor's older copy, ignores it.
- **DSL-045** (MUST) Whether an attribute or a child of a block is required MUST be defined only by the manifest. A script MUST NOT mark it: a `?` marks only a property that a script declares itself (DSL-117), and nothing else.
- **DSL-046** (MUST) The order of blocks in a collection MUST be preserved in the service model.
- **DSL-126** (MUST) A collection whose property declares `x-tessere.inline` (CORE-018) is an **inline collection**: its blocks MUST be written directly in the body of the block that holds it, as entries of the body, and not below the collection's name. The project's listeners, for example, are written as `HttpListener(api)` in `Project`. A block in a body whose name is not a property of the block's schema MUST belong to the first inline collection, in the order the schema declares them, that accepts the type the name resolves to (DSL-070, DSL-071), or, for a block named `Schema`, to the inline collection of schema blocks (DSL-120). A property's name MUST take precedence over a type's, so that `Config` is the child `Config`. Otherwise:
  - An inline collection written under its name MUST be `DSL_UNKNOWN_ATTRIBUTE`, naming the form to use. The blocks written in it MUST still be validated.
  - A block that no inline collection accepts MUST be `DSL_UNKNOWN_TYPE` if its name resolves to no type, and `DSL_TYPE_NOT_ACCEPTED` otherwise, listing the block names accepted there: the block's children, and the types its inline collections accept.

  For every other rule, the blocks of an inline collection MUST be its entries, in the order they are written, wherever they are in the body: in the service model (DSL-046), for ids and references (DSL-061, DSL-062, DSL-109), for aliases (DSL-106, DSL-108) and for cycles (DSL-111). Its `required`, `minItems` and `maxItems` MUST count them. Since the collection has no name in the script, a violation of these MUST be reported at the block that holds it, naming the types the collection accepts, such as `Project needs at least one of: HttpListener, McpListener, ...`.

## 5. Values

| Value         | Syntax                                                               | Notes                                                  |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| String        | `"Customer registration"`, `'POST'`                                  | Always quoted, with single or double quotes (DSL-053). |
| Number        | `30`, `-1.5`, `2e3`, `0x1F`, `30_000`                                | As in JavaScript (DSL-104).                            |
| Boolean, null | `true`, `false`, `null`                                              | `null` explicitly sets a value to null.                |
| List          | `["firstname", "email"]`, or `- ` items below its name               | DSL-128.                                               |
| Object        | Its name alone on its line, with `key = value` entries below it      | Keys as in DSL-033 (DSL-128).                          |
| Reference     | `@customer-api`                                                      | Section 6.                                             |
| Placeholder   | `%env(NAME)%`, `%env(NAME, "default")%`, `%secret(NAME)%`            | DSL-052.                                               |
| File          | `%file("path")%`, `%json("path")%`, `%yaml("path")%`                 | DSL-052.                                               |
| Expression    | `{{ workflow.status == "success" }}`, `(mus){{ <p>{{ name }}</p> }}` | Section 9.                                             |
| Template      | `"Bearer {{ config.api_token }}"`                                    | A string containing expressions. Section 9.            |

- **DSL-050** (MUST) Values MUST map to JSON types, so that they can be validated with JSON Schema (CORE-018).
- **DSL-128** (MUST) An attribute whose value is an object, or a list written as items, MUST be written as its name alone on its line, with the value below it (DSL-032). Entries below it written as `key = value`, or as a key alone with an object or a list below it, MUST be an object. Items below it, each starting with `- `, MUST be a list: an item holds a value, as in `- "a"`, or an object whose first entry follows its dash, after one space, and whose other entries are aligned with that first one, as in `- name = "Ada"`. A list in brackets, `["a", "b"]`, holds values only, and MUST be the same value as the same items written below its name. A name with nothing below it MUST be an empty object, as a block with nothing below it has no entries. A name with both items and entries of its own below it, a line indented below a value written after `=`, a bare word such as `- word` (DSL-053), and braces or brackets around entries MUST be `DSL_SYNTAX`.
- **DSL-104** (MUST) A number literal MUST follow the rules of JavaScript numeric literals ([ECMAScript, Numeric Literals](https://tc39.es/ecma262/#sec-literals-numeric-literals)), apart from BigInt literals: a decimal integer, a decimal with a fraction or an exponent, or a hexadecimal (`0x`), binary (`0b`) or octal (`0o`) integer. A decimal number MAY start with `-`. Digits MAY be grouped with an underscore, the numeric separator, so that large values such as durations in milliseconds (NFR-014) are easy to read: `30_000`, `1_000.5`, `0xFF_FF`. An underscore MUST stand between two digits: a number MUST NOT end with one, have two in a row, have one next to `.`, the `e` of an exponent or a prefix such as `0x`, or have one after a leading `0`, so `30_`, `30__000`, `1_.5`, `0x_FF` and `0_1` MUST be errors. A number that runs directly into a letter or a second `.`, such as `30abc` or `1.5.2`, MUST be an error too. Separators MUST NOT change the value: `30_000` and `30000` MUST be the same number in the service model. Separators are for number literals in scripts only: a string converted to a number when the service starts, such as the value of `%env(...)%`, follows FW-003, so `"30_000"` is not converted.
- **DSL-051** _Withdrawn._ Previously allowed strings without quotes (words such as `MIT` or `POST`). String literals are always quoted (DSL-053).
- **DSL-053** (MUST) A string literal MUST be quoted, with single or double quotes, and MUST follow the rules of JavaScript string literals ([ECMAScript, String Literals](https://tc39.es/ecma262/#sec-literals-string-literals)), including their escape sequences and line continuations. Backtick template literals MUST NOT be used outside expressions. Inside a string literal, `\{{` MUST stand for a literal `{{`, so that it does not start an expression (DSL-091). Enum values are strings too, so they are quoted: `method = "POST"`.
- **DSL-052** (MUST) A placeholder MUST be the whole value. `%env(...)%` and `%secret(...)%` MUST be allowed only where the manifest permits them (`x-tessere.placeholders`, CORE-018), and a file placeholder as the next paragraph says. `%env(NAME)%` reads an environment variable, and `%secret(NAME)%` reads a secret through the configured secrets provider (FW-007). A value that is not set MUST fail the start of the service, naming it, unless the placeholder gives a default: `%env(NAME, "default")%` gives the default when the variable is not set. A variable that is set but empty is a value, and does not take the default. The default MUST be a string literal, since environment variables are strings, and MUST NOT contain an expression. `%secret(...)%` MUST NOT have a default, since the default would put the secret in the script. The DSL component MUST NOT resolve placeholders: it keeps them in the service model, and the runtime engine resolves them when it starts the service, so a script can be validated without its environment. A value from `%secret(...)%` MUST be marked as secret in the service model (NFR-002, WF-024).

  A file placeholder reads a file when the service starts (OQ-29): `%file("path")%` gives its text, as UTF-8, such as a page or an agent's long instructions; `%json("path")%` gives the data it holds as JSON; and `%yaml("path")%` the data it holds as one YAML 1.2 document, read with the core schema, in which a duplicate key, a second document or a tag of YAML 1.1 such as `!!binary` MUST be an error, so that the value is JSON data (DSL-050). Its path MUST be a string literal without an expression, relative to the directory of the script that holds the placeholder, and MUST NOT be absolute or leave the project root (DSL-123), so that a script cannot read files elsewhere on the machine: a path that does, MUST be `DSL_INVALID_VALUE`. The path MAY instead be a data URL, which holds the file's text itself (DSL-124). Unlike the environment, the files belong to the project, so a file placeholder MUST be allowed wherever a literal value is, whatever `x-tessere.placeholders` says, except where the value must be known when the script is validated or must be a reference: a value of the schema language (DSL-116), a value that names events (`x-tessere.events`), an attribute that a type's event takes its level or message from, unless it is a run-time value (CORE-039), all of which MUST be `DSL_NOT_ALLOWED`, and a reference (DSL-060), which MUST be `DSL_INVALID_VALUE`. The DSL component MUST read each file through its reader when it validates the script, report one it cannot read as `DSL_FILE_NOT_FOUND`, and one that `%json(...)%` or `%yaml(...)%` reads but that does not hold valid JSON or YAML as `DSL_INVALID_FILE`. It MUST NOT put the text or the data in the service model, which keeps the path, the kind of placeholder and its location. A file that cannot be read when the service starts, or does not hold the data it is read as, MUST fail the start, naming the path and where the script reads it. Its value is checked against the schema of the attribute when the service starts (FW-003), like any value known only then.

In the standard distribution, only the project's `Config` permits `%env(...)%` and `%secret(...)%`, and only its expressions read `process`, what the distribution gives about the process that runs the service (DSL-130). Components read configuration through expressions such as `{{ config.api_url }}`, so a script's dependencies on its environment are listed in one place. An expression cannot read a file placeholder either: a file whose text or data an expression needs is read into `Config`.

## 6. References

A reference, `@id`, refers to another definition by its id: a connector from a step, or a workflow from a handler. It is written as an attribute's value, `connector = @customer-api`, or as a block's id, `Workflow(@greet)` or `Handler(@check)`.

- **DSL-060** (MUST) A reference MUST be allowed only in an attribute whose schema declares the kind it refers to (`x-tessere.reference`, CORE-018). It MUST resolve to a definition of that kind, and an unresolved reference, or one to a definition of another kind, MUST be an error.
- **DSL-061** (MUST) Ids of the root block's **definitions**, the blocks of its collections, such as connectors, listeners and workflows, MUST be unique across the project, whatever their kind. For an inline collection (DSL-126), such as the project's, these are the blocks written directly in the root block. Ids of nested definitions, such as routes and steps, MUST be unique within their collection, or among the child blocks of the same block. Inside a collection whose manifest sets `uniqueIds` (CORE-018), such as a workflow's `Steps`, the ids of the blocks of the types the collection accepts MUST be unique among all such blocks at any depth inside it, such as the steps a step holds (WF-022). Blocks of other types inside them, such as the properties of a step's `Result`, follow the rule for nested definitions.
- **DSL-062** (MUST) A reference written as an attribute's value, or as the id of a block whose type's id is a reference (DSL-107), MUST resolve to one of the root block's definitions (DSL-061). An alias (DSL-106) resolves as DSL-108 says. A reference whose schema declares `within` beside `reference` (CORE-018) MUST instead resolve to a block of its kind in the collections of the definition that the named attribute of the same block refers to, such as a query of a step's `connector`, or, where the block has no such attribute, the definition that the nearest block written `Type(@id)` refers to, such as the connector a test's mock replaces (TEST-009), and to nothing else: an id that definition doesn't have MUST be `DSL_UNRESOLVED_REFERENCE`, naming the ids it has, even if another definition has a block with that id. When the named attribute's own reference doesn't resolve, only that MUST be reported. In the service model, the reference's target is the node of the block it resolves to, so that the runtime builds that block once.
- **DSL-105** (MUST) A block MAY write its id as a reference, `Type(@id)`: a reference block, which has a body when entries are written below it. Which of two things it is depends on its type: a block of its own whose id refers to a definition (DSL-107), or an alias of a definition (DSL-106).
- **DSL-106** (MUST) A reference block whose type's id is not a reference is an **alias**: it stands for the definition of the same type with that id, which is then the instance at both places. It MUST be an entry of a collection, MUST NOT have a body, and MUST NOT be inside the definition it stands for. The definition MUST resolve to the very same type, as resolved where it is written (DSL-070), not merely one of the same name; anything else MUST be an error that lists the ids it could stand for. An alias is never itself a definition another alias can stand for. In the HTTP listener, a route's `Handler(@check)` runs the listener's handler `check`.
- **DSL-107** (MUST) A type MAY declare its id as a reference to a kind, `id: { reference: <kind> }` (CORE-016): its blocks MUST then be written with a reference as their id, `Type(@id)`, with or without a body, and are blocks of their own, whose id MUST resolve to a definition of that kind (DSL-062). The block's id, without `@`, is passed as `$id` (CORE-020), and `$id` in `x-tessere.keysOf` refers to it (DSL-063). A handler's `Workflow(@greet)`, with its `params` below it, is such a block: a call of the workflow `greet`, not the workflow itself.
- **DSL-108** (MUST) An alias MUST resolve to the nearest definition: among the entries of the collections of the blocks enclosing it, the nearest block first and the root last, the first that has the alias's type name and id and is not an alias itself. A definition MAY be written before or after the alias.
- **DSL-109** (MUST) A collection MAY require an id of every block it holds, other than an alias, with `x-tessere.id: required` on its `items` (CORE-018), whatever the id rule of the block's type, so that a type can need an id where it is reused, such as a listener's `Handlers`, and not where it is written once, such as a route's.
- **DSL-135** (MUST) A block of a collection with an id of its own, not an alias, MUST be reported as a warning, `DSL_SHADOWED_ID`, when the definition that an alias written in its place would stand for (DSL-108), the block itself aside, is of the very same type, in a collection that requires ids (DSL-109), and doesn't enclose the block. The block is a definition of its own, though it was most likely written for the alias: a route's `Handler(request-id)` is a new handler, and the listener's handler `request-id` doesn't run there. The warning MUST name that definition. For a block without entries, which can only have been meant as the alias, it MUST give the alias as its fix (DSL-100), as in `did you mean Handler(@request-id)?`.

- **DSL-063** (MUST) An object attribute whose schema declares `x-tessere.keysOf` (CORE-018) MUST have its keys checked against the definition referenced by the named attribute of the same block, or, for `$target`, against the definition that the nearest block written `Type(@id)` refers to, such as the workflow a test's mock replaces, for the `params` and `result` of the mock's calls (TEST-010). The named schema block of that definition, such as its `Params` (DSL-115), MUST be an object schema for the keys to be checked: each key MUST be one of its properties, and each property that is `required` and has no `default` MUST have a key. A definition without the block takes no keys. Each value written as a literal, at any depth, MUST be checked against the schema of its property, and the keys of an object written as a literal against the properties of its schema, as the keys of the attribute are; a template is text, and MUST be refused where the schema takes no string. A value written whole, for a schema of something other than an object, MUST be checked against the schema in the same way. A value that is an expression is checked when it is used. For example, a route's `Handler` maps exactly the parameters its workflow declares (DSL-012, LSN-008). Keys declared `partial` MUST be properties of the schema, but need not include the required ones: an agent's tool binds some of its workflow's parameters, and the model gives the rest.

- **DSL-132** (MUST) A value whose schema declares `x-tessere.requestOf` (CORE-018), such as a Connector step's `options`, MUST be checked against the `request` declared by the type of the definition that the named attribute of the same block refers to (CONN-008): its keys, the values written as literals, its references, the entries it requires, `exactlyOne` and `atMostOne` on its keys (DSL-112), and where an expression, a template or a placeholder may be written, as the request's own `x-tessere` options say. A value that is left out MUST be checked as `{}`, so that a request that requires an entry reports it missing. A value whose definition, or whose definition's type, is not known, or declares no request, MUST NOT be checked, nor the references in it, so that only the definition's own reference is reported.
- **DSL-134** (MUST) A value whose schema declares `x-tessere.schemaOf` (CORE-018), such as the request and the response of a test's mock of a connector, MUST be checked against the schema that the type of the definition the nearest block written `Type(@id)` refers to declares under its `field` (CORE-016): with every property optional when it is `partial`, since an example gives only what it is about, and with that schema's defaults otherwise. A value whose definition, or whose definition's type, is not known, or declares no such schema, MUST NOT be checked.

- **DSL-111** (MUST) The root block's definitions MUST NOT refer to each other in a cycle, directly or through others, such as two agents that are each other's tools, or a workflow whose step runs itself. A reference counts if it resolves to a definition of the kind expected, whether written as an attribute's value or as a block's id (DSL-107). Each cycle MUST be reported once, as `DSL_REFERENCE_CYCLE`, at its first reference, naming the definitions in it.

Expressions refer to ids that contain `-`, such as a step's output, with a string key: `state["resource-data"]` ([OQ-2](../../../SPEC.md#oq-2-expression-language)).

## 7. Type resolution

Each block's type is found by name in nested **scopes**. A manifest type can declare nested types (CORE-021), such as the `Route` of `HttpListener`, which differs from the `Route` of `OpenApiListener`. This lets components use short, natural names without clashing.

- **DSL-070** (MUST) A block's type name MUST be looked up first among the nested types of its parent's type, then among those of each enclosing block's type in turn, and finally among the distribution's top-level types. The first match MUST be used.
- **DSL-071** (MUST) If the type found is not accepted by the `x-tessere.component` of the property the block fills (CORE-018), it MUST be an error, even if a type further out would be accepted. An unknown type name MUST be an error that lists the type names accepted at that point.
- **DSL-072** (MUST) The root block of a script MUST resolve to the distribution's root type (CORE-023), normally `Project`.
- **DSL-073** (MUST) The service model MUST record each block's type by its qualified name: the names of the enclosing types it was declared in, and its own, joined by `/`, such as `HttpListener/Route`.

In the example in [section 2](#2-example), `Route` resolves to `HttpListener/Route`, and `Workflow` inside its handler to `HttpListener/Handler/Workflow`, the call of a workflow. `HttpConnector` is not a nested type of `Project`, so it resolves to the top-level `HttpConnector`, as the `Workflow` written in `Project` resolves to the top-level `Workflow`.

## 8. Multiple files

A script can span files (DSL-005). The file passed to the DSL component is the **main file**. It holds the root block, so the whole structure of the project is always visible in one place. Other files are brought in with `import`, at the position where their content belongs: an import is an entry of a block's body or of a collection, such as `import "./register-customer.workflow.tess"` in `Project`, or `import "./server-error.responder.tess"` in a handler's `Responders`.

- **DSL-080** (MUST) An import MUST appear only as an entry of a block's body or of a collection. It MUST be replaced by the blocks of the imported file, in order, at the position of the import. Its path MUST be relative to the importing file, and MUST NOT leave the project root (DSL-123): an import that does MUST be `DSL_IMPORT`.
- **DSL-123** (MUST) A script MUST have a **project root**: a directory that holds every file the script imports or reads. It MUST default to the directory of the main file, and the runtime engine MUST let it be set otherwise (CLI-001, CLI-002, CLI-011). Paths stay relative to the file that holds them (DSL-052, DSL-080), and MAY use `..`, but MUST NOT lead outside the project root. A project can so lay out its files as it likes, such as its scripts in `src/` and its data in `data/` beside it, without the paths of either depending on where the main file is.
- **DSL-081** (MUST) An imported file MUST contain one or more blocks and nothing else, starting at its first column, whatever the column of the import. Its blocks MUST be resolved and validated as if they were written at the position of the import (DSL-043, DSL-070, DSL-071), so that every block is checked in the context of the project.
- **DSL-084** (MUST) An imported file MAY itself contain imports, in the collections of its blocks. An import that leads back to a file that is already being imported MUST be an error.
- **DSL-085** (MUST) A file MAY be imported more than once. Each import MUST insert its own copy of the file's blocks, resolved and validated at that position. Ids MUST still be unique (DSL-061), so a file of definitions directly under the root block, such as a workflow, can be imported only once, while a file of nested definitions, such as a responder, can be reused across routes.
- **DSL-082** (MUST) Source locations MUST name the file each definition came from (DSL-014). A diagnostic in an imported file SHOULD also name the import it was reached through.
- **DSL-083** (MUST) The DSL component MUST read files through a reader it is given, rather than from the file system directly, so that a script can also come from memory: inline source, a test, or an editor's unsaved buffer.
- **DSL-131** (MUST) A main file that the reader can't read, such as one whose path leads to no file, MUST be reported as `DSL_SCRIPT_NOT_FOUND`, not as `DSL_IMPORT`, which is for imports, and so MUST a file read on its own (DSL-086). It MUST have no location, unlike other diagnostics (DSL-100), since the file has no text to point into: its message MUST name the file instead, by its full path, as the path given resolves from the working directory, so that a relative path that leads elsewhere than meant shows where it leads, and MUST say why the file can't be read, as in `Cannot read the script /home/me/shop/src/index.tess: no such file or directory`.
- **DSL-086** (SHOULD) Editor tooling SHOULD validate an imported file in the context of the main files that import it. A file that no main file imports can only be checked for syntax.
- **DSL-133** (MUST) The DSL component MUST be able to check a file together with a script that doesn't import it, such as a test file (TEST-002): an **attached** file, whose root block MUST be of the type the distribution names for it, its test root (CORE-023). The attached file's root block MUST be checked as a block of the script's root, with the script's definitions, its `Config` and its named schemas, and MUST be in the service model there. The script's root type MUST accept such a block only when it is attached, so that a script itself can't hold one.
- **DSL-087** (SHOULD) Imported files SHOULD be named `<name>.<kind>.tess`, such as `register-customer.workflow.tess`, so that readers and tools can tell what a file holds before it is imported.

### 8.1 Data URLs

- **DSL-124** (MUST) The path of a file placeholder MAY be a `data:` URL ([RFC 2397](https://www.rfc-editor.org/rfc/rfc2397)), such as `%yaml("data:application/yaml;base64,bmFtZTogU2hvcAo=")%`, whose data MUST stand for the file's text: base64 if the URL says `;base64`, percent-encoded otherwise, as UTF-8 either way. Its media type is informational: the placeholder says how its text is read. The text MUST then be checked and read as a file's is (DSL-052), when the script is validated and when the service starts. A data URL that does not decode MUST be `DSL_INVALID_VALUE`. The project root does not apply to it.

### 8.2 Bundling

- **DSL-125** (SHOULD) The DSL component SHOULD be able to bundle a script that has no errors into one file that stands alone (CLI-011). Each import MUST be replaced by the text of the file it names, at its place and indented to it, which gives its blocks their place (DSL-032), recursively, so that comments and formatting stay as written, with a comment naming the file, relative to the project root. Each file placeholder's path MUST be replaced by a base64 data URL of the file (DSL-124), so the bundle reads no files. The bundle MUST give the same service model as the script, except for source locations, which name the bundle, the paths of file placeholders, and the indentation of the lines of expressions, which MUST change only where it cannot change their value: never in an expression of another engine than the default, nor in one that holds a JavaScript template literal.

Whether a reused definition can also be one shared instance, referred to rather than copied, is open ([OQ-18](../../../SPEC.md#oq-18-reusing-definitions)).

## 9. Expressions

This section defines how expressions are delimited, where they may appear and how an engine is selected. The language inside `{{ }}` belongs to the engine ([OQ-2](../../../SPEC.md#oq-2-expression-language)).

- **DSL-090** (MUST) An expression MUST be written between `{{` and `}}`. How its end is found MUST be declared by its engine (CORE-035). For an engine that scans `code`, it MUST end at the first `}}` that is outside any brace pair, string literal, template literal or comment the expression itself opens. For an engine that scans `text`, it MUST end at the first `}}` that is outside any `{{ }}` pair the expression itself opens, and all other text MUST be ignored.
- **DSL-091** (MUST) An expression written as a whole value (`body = {{ params }}`) MUST produce a value of any type. In the `js` engine it MAY be a single expression, whose result is the value, or a body of statements, whose `return` gives the value; a body that does not return produces `undefined`, as a JavaScript function does, and SHOULD be reported as a warning. A string that contains one or more expressions (`"Bearer {{ config.api_token }}"`) is a template, MUST produce a string, and MUST use the default engine. Each expression in it MUST end as DSL-090 says and MUST close inside the string: a `{{` that does not MUST be an error. Its text is taken as written, so a quote inside it MUST be the other kind of quote from the string's own.
- **DSL-092** (MUST) Expressions and templates MUST be allowed only in attributes whose schema permits them (`x-tessere.expression`, CORE-018). The manifest also declares when they are evaluated, and with which names in scope:
  - **At instantiation**, by the runtime engine before the component is created. The component receives the value. Only `config` is in scope, and the names declared by the `x-tessere.instantiationScope` of every property the expression is inside, which whoever builds it gives (CORE-018): a test file's `fixtures`, for one, and `process`, which the runtime engine gives from the distribution (DSL-130).
  - **At run time**, by the component itself, for example once per event or step. The component receives the compiled expression, not a value. In addition to `config`, the names in scope are those declared by the `x-tessere.scope` of every property the expression is inside, including the attribute it is in (CORE-018). In the example, an HTTP listener puts `request`, `session`, `workflow` and `vars` in scope inside its routes, and a workflow `params` and `state` inside its steps.

  `config` MUST be in scope in every expression. The values in scope are the expression's context, and it MUST be read-only: an expression MUST NOT be able to change it.

  Each expression runs in the context of where it is written. In the components of the Standard Distribution, that is:

  | Where the expression is                             | Evaluated                       | In scope                                                    |
  | --------------------------------------------------- | ------------------------------- | ----------------------------------------------------------- |
  | The project's `Config`                              | Once, at start, top to bottom   | `config`, with the keys above, `process`                    |
  | Other instantiation values, such as connectors'     | Once, when the component starts | `config`                                                    |
  | A listener's `Session`                              | For each request, first         | `config`, `request`                                         |
  | A listener's handlers, calls and responders         | For each request                | `config`, `request`, `session`, `workflow`, `agent`, `vars` |
  | An agent's `prompt`, `messages` and tools' `params` | For each run                    | `config`, `params`                                          |
  | A workflow's `Steps` and `Result`                   | For each step, and at the end   | `config`, `params`, `state`                                 |
  | The `Logger`'s `layout`                             | For each record                 | `config`, `log`, `session`, `workflow`, `vars`              |

  `workflow` is the result of the workflow a handler called, `agent` of the agent, and `vars` what handlers stored.

  `state` is the computed state of the workflow so far: it holds one entry for each step that has run, under the step's id. After a step `first_step`, the steps that follow read its output as `state.first_step`.

  Other components declare their own names, such as `metadata` for a gRPC route. The names are written directly, as in `request.body.firstname`, without a wrapping object. Engines MAY offer helpers of their own that are available everywhere and are not part of the context, such as `util` in the `js` engine.

- **DSL-103** (MUST) The component that evaluates an expression MUST pass it a context holding `config` and every name in scope at that position, and nothing else. The runtime engine evaluates expressions at instantiation; other expressions are evaluated by the component that declares them (DSL-092).
- **DSL-102** (MUST) An expression whose engine reports that its result can differ between runs (CORE-035) MUST be an error where the manifest asks for the same value on every run, with `x-tessere.deterministic` (CORE-018), as for a workflow's steps and result, which a durable workflow replays (DUR-005). Elsewhere, such as in a listener's `Session` or a responder, and wherever an expression is evaluated at instantiation, it is allowed.
- **DSL-110** (MUST) An expression MUST NOT declare at the top of its body a name it is given, such as `const state = …` in a workflow's step, since the name is already the value in scope: it MUST be an error during validation. The DSL component MUST give the engine the names in scope where it checks an expression (CORE-035), and the engine reports such a declaration, as it does a declaration of one of its own helpers.
- **DSL-097** (MUST) An expression that uses a name not in scope MUST be an error.
- **DSL-093** (MUST) The DSL component MUST check that expressions are delimited correctly, and MUST check their contents through their engine, reporting problems at their place in the script. It MUST keep each expression's source text, engine and location in the service model.
- **DSL-098** (MUST) An expression MAY select its engine with an indicator directly before `{{`, as in `(mus){{ ... }}`. Without one, it MUST use the distribution's default engine. An indicator MUST be one the distribution registers (CORE-035), and an unknown indicator MUST be an error that lists the available ones. Text in a string literal that looks like an indicator MUST remain text.
- **DSL-099** (MUST) The attributes of the project's `Config` MUST be evaluated from top to bottom. Reading a key of `config` that is not defined, or from an expression in `Config`, one that is not defined above it, MUST be an error. It MUST be reported during validation wherever the engine can tell which key is read, and otherwise when the expression is evaluated.
- **DSL-130** (MUST) `process` holds what the distribution gives about the process that runs the service, such as how many CPUs it may use (CORE-045). It MUST be in scope only where a manifest's `x-tessere.instantiationScope` names it, which in the Standard Distribution is the project's `Config` alone, and its shape MUST be the schema the distribution gives for it: each property an expression reads of it MUST be one the schema declares, or `DSL_UNKNOWN_PROPERTY`, which lists those it does, as for DSL-122. In a distribution that gives none, `process` has no properties. The DSL component MUST be given the schema with the manifests, so that a script is checked without its process; the runtime engine reads the values when it starts the service, before it evaluates the `Config` (DSL-099).
- **DSL-094** (SHOULD) Where an expression's result type can be known before it runs, it SHOULD be checked against the attribute's schema. Otherwise the check happens when the value is known (FW-003). What an expression reads of a name whose shape a schema gives MUST be checked against the schema (DSL-122).

## 10. Output

The DSL component's output is the service model (CORE-015), specified in [Core SPEC, section 9](../../core/SPEC.md#9-service-model). For each block it records the qualified type, the kind, the id, the attribute values with defaults applied, the children and collections, and the source location. References, placeholders and expressions are kept as typed values.

- **DSL-095** (MUST) The service model MUST NOT depend on the DSL's concrete syntax, so that a model built by hand or by another tool is the same as one built from a script.

## 11. Diagnostics

- **DSL-100** (MUST) Each diagnostic MUST have a severity (error, warning or hint), a stable code, a message, and the file and range it concerns. It SHOULD include a suggested fix where one is known, such as the closest valid type or attribute name (DSL-015). An entry that its block doesn't take, but that what holds the block one level up in the text takes, SHOULD be reported with a hint that it may be indented one level too deep, naming what takes it: the block around it, or the collection it is written under, in the same file.
- **DSL-101** (SHOULD) The parser SHOULD recover from syntax errors and continue, so that the editor can show all diagnostics and offer completion in an incomplete script (DBG-010).

The first error codes:

| Code                       | Raised when                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DSL_SYNTAX`               | The text does not match the grammar, or a line is not indented as DSL-032 says (DSL-032, DSL-128).                                                                                                           |
| `DSL_UNKNOWN_TYPE`         | A type name does not resolve (DSL-070, DSL-071).                                                                                                                                                             |
| `DSL_TYPE_NOT_ACCEPTED`    | A type is not accepted by its child or collection (DSL-071).                                                                                                                                                 |
| `DSL_ID_REQUIRED`          | A type requires an id and none is given, or forbids one and one is (DSL-040).                                                                                                                                |
| `DSL_UNKNOWN_ATTRIBUTE`    | An attribute, child or collection is not declared (DSL-041, DSL-043).                                                                                                                                        |
| `DSL_MISSING_REQUIRED`     | A required attribute or child is missing (DSL-041, DSL-043).                                                                                                                                                 |
| `DSL_INVALID_VALUE`        | A value does not match its schema (DSL-041).                                                                                                                                                                 |
| `DSL_DUPLICATE_NAME`       | A name appears twice in a block, a key twice in an object, or a property twice in its object (DSL-044, DSL-117).                                                                                             |
| `DSL_DUPLICATE_ID`         | An id is not unique (DSL-061).                                                                                                                                                                               |
| `DSL_UNRESOLVED_REFERENCE` | A reference has no target, or a target of the wrong kind (DSL-060).                                                                                                                                          |
| `DSL_REFERENCE_CYCLE`      | Definitions refer to each other in a cycle (DSL-111).                                                                                                                                                        |
| `DSL_EXCLUSIVE`            | A block gives more than one of the entries its type allows only one of (DSL-112).                                                                                                                            |
| `DSL_UNKNOWN_EVENT`        | A name of events matches no event a type declares (DSL-113).                                                                                                                                                 |
| `DSL_FILE_NOT_FOUND`       | The file of a `%file(...)%`, `%json(...)%` or `%yaml(...)%` cannot be read (DSL-052).                                                                                                                        |
| `DSL_INVALID_FILE`         | The file of a `%json(...)%` or `%yaml(...)%` is not valid JSON or YAML (DSL-052).                                                                                                                            |
| `DSL_NOT_ALLOWED`          | A reference, placeholder or expression appears where it is not permitted (DSL-102).                                                                                                                          |
| `DSL_SCRIPT_NOT_FOUND`     | The main file, or a file read on its own, can't be read (DSL-131), reported without a location, naming the file in full.                                                                                     |
| `DSL_IMPORT`               | An imported file is missing, holds no blocks, is outside the project root, or is imported in a cycle (DSL-080 to DSL-084), reported where the import is written.                                             |
| `DSL_UNKNOWN_NAME`         | An expression uses a name that is not in scope (DSL-097).                                                                                                                                                    |
| `DSL_UNKNOWN_CONFIG_KEY`   | An expression reads a key of `config` that is not defined, or not yet defined (DSL-099).                                                                                                                     |
| `DSL_NO_EFFECT`            | A warning: an entry has no effect, such as a rule's `when` that names a parameter always given (DSL-121), or a block that a block above it always takes first (DSL-127), or after which none runs (DSL-136). |
| `DSL_SHADOWED_ID`          | A warning: a block has the type and id of a definition it could stand for as an alias, such as a route's handler with the id of one of its listener's (DSL-135).                                             |
| `DSL_UNKNOWN_PROPERTY`     | An expression reads a property that the schema of what it reads doesn't declare (DSL-122, DSL-130).                                                                                                          |
| `DSL_INVALID_EXPRESSION`   | An expression's engine is unknown, or the engine rejects its contents (DSL-093, DSL-098).                                                                                                                    |
| `DSL_EXPRESSION_WARNING`   | An expression's engine reports a warning, such as a body with no `return` (DSL-091).                                                                                                                         |

## 12. Formatting

- **DSL-096** (SHOULD) The DSL component SHOULD provide a formatter that applies the canonical formatting (DSL-016), beyond the indentation that DSL-032 requires: a blank line between blocks in a collection, and string literals in double quotes unless that needs more escapes than single quotes. The formatter MUST preserve comments and MUST be idempotent.

## 13. Schemas

A script writes the shape of a value in the schema language of scripts, whose meaning the [schema SPEC](../schema/SPEC.md) defines: a workflow's and an agent's `Params` and `Result`, a prompt step's `Output`, and the project's named schemas. These blocks are part of the DSL, as references and expressions are, rather than components or data children: a manifest only marks where they go. They are written in a notation of their own, `name: type`, which the DSL component reads into the schema language before it validates the script. The design is in [the proposal for a schema language](../../../docs/proposals/schemas.md), and the notation in [the proposal for scripts without braces](../../../docs/proposals/indented-syntax.md).

```text
Params
  weight: number
    exclusiveMinimum = 0
    description = "The parcel's weight in kilograms"
  country: "NL" | "DE" | "FR"
  shout: boolean = false
  note?: string
  items:
    minItems = 1
    - sku: string
      quantity: integer
```

- **DSL-115** (MUST) A child, or each block of a collection, whose property declares `x-tessere.schema` (CORE-018) MUST be read as a schema block, with the rules of this section, rather than as a data child. Besides the entries of the schema language, it MUST take the entries the property declares, such as a `Result`'s `resolver`, which are checked as the manifest says. A schema block MUST give a schema, unless the property marks it `optional`. In the service model, a schema block MUST be an object holding its `schema` (SCH-001), with every type written out and every named schema it refers to written out in place, its `rules`, if any (DSL-121), and its own entries.
- **DSL-116** (MUST) A schema block, and the schema of a property or an item, MUST take its type after a colon (DSL-118); the declarations of its properties, for an object (DSL-117); its item, for a list (DSL-118); and these keywords of the language, as attributes: `title`, `description`, `examples`, `nullable`, `sensitive`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`, `uniqueItems` and `additionalProperties`. A map, written `map`, MAY give the schema of its values in a `Values` block, as in `Values: number`, which takes no id. Below any other type, `Values` written as a property, `Values: T`, MUST be a property named `Values`. Any other entry MUST be `DSL_UNKNOWN_ATTRIBUTE`, listing those it takes. A keyword's value MUST be written as plain data: an expression, a placeholder or a reference MUST be `DSL_NOT_ALLOWED`. A value of the wrong kind, such as a negative `minLength` or a `pattern` that is not a valid regular expression, MUST be `DSL_INVALID_VALUE`.
- **DSL-129** (MUST) The DSL component MUST read a schema's notation into the schema language: each property into a `Property` block, whose id is its name, in its object's `Properties`, with `required: true` unless it says `?` or gives a default; a property's default into `default`; a type word into `type`, a format into `format`, the values of an enum into `enum` and a named schema into `type`; and an item, `[T]` and `map(T)` into `Items` and `Values`. These entries of the schema language, `type`, `format`, `enum`, `required`, `default`, `name`, `Properties`, `Property` and `Items`, MUST NOT be written by a script: each one written MUST be `DSL_UNKNOWN_ATTRIBUTE`, saying what to write instead.
- **DSL-117** (MUST) A property MUST be declared as its name, a `?` if it may be left out, a colon, its type, and optionally `= value`, a literal default, with its keywords and, for an object, its properties on the lines below it (DSL-032), as in `weight: number`. Its name MUST take the form of a key of an object, or be a string literal for any other text, as in `"@type": string` (DSL-036), and MUST be unique in its object: a name given twice MUST be `DSL_DUPLICATE_NAME`. A property MUST be required unless a `?` follows its name or it gives a default; one with both MUST be `DSL_INVALID_VALUE`, since its default makes it optional already. Only a property MAY be optional: a schema block or an item written with a `?` MUST be `DSL_INVALID_VALUE`.
- **DSL-118** (MUST) A type after a colon MUST be one of: the words `string`, `number`, `integer`, `boolean`, `object`, `map` and `any`, for those types (SCH-002); the name of a format, built in or the distribution's, for a string in that format (SCH-020, SCH-021); `@name`, for a named schema (DSL-120); `[T]`, for a list whose items have the type T; `map(T)`, for a map whose values have it; and literal values joined by `|`, for an enum, as in `"NL" | "DE"`, all strings or all integers, after the last of which a line MAY break. `|` MUST join values only: a type among them MUST be `DSL_SYNTAX`, since a value has one type (SCH-003). A word that is neither a type nor a format MUST be `DSL_INVALID_VALUE`, listing the types and formats there are. The type MAY be left out where the lines below give it: properties make an object, and an item, `- `, a list whose items have the item's schema: a type with its keywords below it, as in `- integer`, or the properties of an object, the first after the dash, as in `- id: integer`. The list's own keywords are written beside its item. A list MUST have one schema for its items: two items, or an item and `[T]`, MUST be `DSL_INVALID_VALUE`. A schema block whose value isn't an object MUST give its type after its header, as in `Params: string`. A keyword MUST imply its type (SCH-004): `additionalProperties` an object, the limits of a list an array, the limits of a string a string, and the limits of a number a number. A type that differs from what a keyword implies, and keywords that imply different types, MUST be `DSL_INVALID_VALUE`, an integer being a number. A schema with no type, given or implied, MUST be `DSL_MISSING_REQUIRED`.
- **DSL-119** (MUST) A property's default, and each of a schema's `examples`, MUST match the schema, checked by the engine of `@tessere/schema` (SCH-032), with the pattern-based formats the distribution's manifests declare (SCH-021); one that doesn't MUST be `DSL_INVALID_VALUE`.
- **DSL-120** (MUST) The project's named schemas are `Schema(name)` blocks in a collection whose items declare `x-tessere.schema`, such as the project's `Schemas`, which is inline, so that they are written directly in `Project` (DSL-126). Their ids MUST be unique across the project, as those of other definitions (DSL-061). A schema MUST refer to one as its type, `@name`, which MUST resolve to a named schema (DSL-060); a schema that refers to one MAY add only `title`, `description`, `examples`, `nullable` and `sensitive`, and as a property a `?` and a default. Named schemas MUST NOT refer to each other in a cycle (DSL-111).
- **DSL-121** (MUST) A schema block whose property declares `x-tessere.schema.rules` MAY give `Rules` (WF-045): a collection of `Rule(name)` blocks, written under its name, with names unique in it, each with a `condition`, an expression with the names the property puts in scope, an `error`, an object of plain values, and optionally `when`, a path or a list of paths, and `path`, one path. A path (SCH-033) MUST name a parameter of the block's schema, through the properties of objects; one that names no parameter MUST be `DSL_UNKNOWN_PROPERTY`, and one that goes through something other than an object, or isn't a path, `DSL_INVALID_VALUE`. A `when` that names a parameter always given, required or with a default at every step, and never null, MUST be reported as a warning, `DSL_NO_EFFECT`. A rule without its `condition` or its `error` MUST be `DSL_MISSING_REQUIRED`, and another schema block that gives `Rules` MUST be `DSL_UNKNOWN_ATTRIBUTE`.
- **DSL-122** (MUST) Where a block or a property declares `x-tessere.schemas` (CORE-018), each name it lists MUST have the shape of the schema block it names, such as a workflow's `params` the shape of its `Params`, and the `workflow` a handler's responders read the shape of the `Result` of what the handler calls. Each property an expression there reads of the name, as its engine reports what it reads (CORE-035), MUST be one the schema declares, or `DSL_UNKNOWN_PROPERTY`. Reading MUST stop at a map, whose keys are data, at an object that takes other keys, and at a value of any other type, whose own properties, such as `length`, are not the schema's. An engine that cannot tell everything an expression reads is not checked.

## Status

`src/` contains the tokenizer, the parser, which reads the structure by indentation, `ParserLoader`, `Validator`, `ServiceModelBuilder` and `Dsl`, which runs them in order and together they cover [sections 3 to 11](#3-lexical-structure); `Shapes`, which reads each block written under a collection's name as the collection, and the notation of each schema block into the schema language, before a script is validated and its model built (DSL-043, DSL-129); and `Schemas` and `SchemaValidation`, which read and check schema blocks ([section 13](#13-schemas)). A default is written on its line, `= value`, so a default that is an object can't be written yet. Defaults are applied to attributes and to the keys of objects, not to children or collections, which no manifest gives a default. In a manifest's schemas, `format` is treated as an annotation and not enforced, as JSON Schema does by default; in a script's schemas, it is always checked (SCH-020). An expression's result is not yet checked against its attribute's schema (DSL-094), except that a template is a string; what it reads of a schema's shape is (DSL-122), and what it reads of `process` is checked against the schema `DslOptions.process` gives, the distribution's (DSL-130). The parser recovers from syntax errors (DSL-101), as the next paragraph but one says, and diagnostics give the range of what they concern (DSL-100). The formatter (DSL-096) is not implemented. `Bundler` bundles a script (DSL-125), through `Dsl.bundle`, and `DataUrl` reads and writes data URLs (DSL-124). `Inline` gathers the blocks of inline collections (DSL-126) into collection nodes marked `inline` before the script is validated and its model built, so that the rest of the component treats them as any other collection; manifests whose inline collections accept the same type are not rejected, since nothing verifies manifests yet (CORE-031), and the first in the schema's order is used. This document is a first draft; the grammar, the manifest keywords it relies on (CORE-018) and the service model (CORE-015) will be refined together. Declared requests (DSL-132), references within a definition (DSL-062), and `exactlyOne` and `atMostOne` on the keys of objects (DSL-112) are implemented.

`x-tessere.atLeastOne`, from [the draft proposal for validators in the HTTP listener](../../../docs/proposals/http-validators.md), is checked beside `exactlyOne` and `atMostOne` (DSL-112): a block that gives none of the entries its type's schema names, or an object written as a literal that gives none of the keys, is `DSL_MISSING_REQUIRED`, naming them, as in `Validator needs at least one of: Body, Query, Headers, Path, condition`.

`Dsl.isMainFile` says whether a file is a main file, by the type of its first block alone, and `Dsl.files` loads a script without checking it and gives its files, as tools need to check a file in the context of the main files that import it (DSL-086), such as `tessere test` for a test file. `Dsl` takes an `attachType`, and `process` an `attach` list of files, which it checks as DSL-133 says. `schemaOf` (DSL-134), `$target` in `keysOf` (DSL-063), and references `within` the definition the nearest block written `Type(@id)` refers to (DSL-062) are implemented.

A distribution's export (DIST-005), from [the draft proposal for errors as you type](../../../docs/proposals/language-server.md), is defined here, since it holds what the DSL needs: `readExport` reads one, as `tessere components --json` prints it, and checks its shape, ignoring the fields it doesn't know and refusing a newer `format` than `EXPORT_FORMAT`; `dslOptionsOf` turns it, with an engine for each of its engines, into what `Dsl` takes, for scripts or, with `tests`, for test files. `ScriptFinder` finds the scripts a file belongs to (DSL-086): the main files of the nearest directory, from the file's own up, that has any, and of those the ones that hold the file; and the scripts a test file is checked against. `tessere test` and the VS Code extension both use it. A file that no main file holds is checked by the extension for its syntax only.

Syntax errors and ranges follow phase 2 of [the draft proposal for errors as you type](../../../docs/proposals/language-server.md):

- **Recovery (DSL-101).** `Parser.parseAll` gives a file's blocks and every syntax error: after an entry it can't read, the parser reports it and goes on at the next line indented no deeper than the entry, skipping the lines below it, and a token it can't read, such as a string that isn't closed, is skipped with the rest of its line. A block whose header can't be read keeps what was read of it, and its body. `Parser.parse` throws the first syntax error, for a file that must be valid, as a bundle's. `ParserLoader.load` gives the root block and the problems of every file, going on past a file with a syntax error and past an import that fails, which it reports where the import is written, rather than at the start of the file it couldn't read. A main file it can't read is `DSL_SCRIPT_NOT_FOUND`, without a location, named by its full path, with the system's description of why for an error of the file system, such as `no such file or directory`, and so is a file `Dsl.checkSyntax` can't read (DSL-131). A block an entry of which couldn't be read, an import of which failed, or a header of which couldn't be read, is marked `incomplete`, and so is an object or a list an entry of which couldn't be read: the validator checks what they hold, but not what they lack, so that a missing required entry, too few blocks or items, a missing id, and a missing key of an object aren't reported. `Dsl.process` checks what loads, so `tessere validate` reports every syntax error and the other problems of the script at once, and builds no model while there is one. `Dsl.files` gives the files that load, with the problems, and `ScriptFinder` takes a main file it can't read, or an import of which fails, as holding any file, but not one with a syntax error, past which it reads.
- **Ranges (DSL-100).** A location has an `end` beside its start: a block's is the end of its header, with the end of its body in `Node.end`; an attribute's, the end of its value, or of its name for one with its entries below it; and values, imports, ids, references, placeholders, expressions and types have their own. A diagnostic's range is that of what it concerns. An expression's error is at the point where its engine finds it, and has no end. The service model's locations have no end, as Core defines them.
- **Expressions.** The parser uses the engines only to find where an expression ends (`ExpressionScans`); the validator checks every expression, at the engine's position for its errors. `Dsl.checkSyntax` checks a file read on its own, as one that no script holds (DSL-086): its syntax errors, and what its expressions' engines find wrong with them, or that an expression's engine isn't known.
- **What may go where.** `Context.ts` holds the rules the validator checks a script by: the place at a position of a script, with the type tables in scope (CORE-021) and what entering a property adds to it (`enter`), an entry's form (`formOf`), what a block takes (`takes`), the types a collection or a child accepts (`acceptedTypes`, `membersOf`), and what a block's parentheses take (`idTakenBy`). The language service uses them too, so that it can't describe what the validator rejects.
- **Keywords this version doesn't know**, in a newer distribution's manifests and export, are ignored, rather than the manifest or the export rejected (VER-007): the DSL reads only the keywords it knows, and an engine's `scan` that it doesn't know is read as `code`.

`LanguageService` gives what an editor shows of a script, from the manifests, as phase 3 of [the draft proposal](../../../docs/proposals/language-server.md) plans. It finds the block at a position from the indentation of the lines above it, past comments and expressions that span lines, rather than from a parsed tree, so that it works in a script that doesn't parse, and it resolves names, and decides what may go where, by the rules of `Context.ts` (DSL-070, DSL-071, DSL-126), with the validator's scope at each place, so that it never offers what the validator rejects:

- `complete` gives what may be written at a position, as snippets: on a new line, the entries of the block there that it doesn't have yet, the required ones first, and the blocks of its inline collections; below a collection, the types it accepts; a block with the id its type or its collection requires and its required entries, a collection with its first block if it accepts one type; after an attribute's `=`, the values of its `enum`, `true` and `false`, its default, a reference to each definition of the kind it refers to, the names of events, and `{{ }}`, `%env()%` and `%secret()%` where the scope allows them; after `Type(@`, the definitions of the kind its type refers to, or, for an alias, the blocks of its type; and in `import "`, the files an import can name. The definitions and the files come from the editor, only when they are needed, and each item's documentation is made only when it is asked for. `packages/qa` checks, on the distribution of the end-to-end tests, that no entry it offers at a place of a script is unknown there to the validator.
- `hover` describes what a block's type, a child, a collection or an attribute is, and, over a reference, the definition it refers to: one of the definitions the editor gives, those of the scripts that hold the file, or else the block of the file with that id, with where it is as a `file:` link whose `#L<line>,<column>` an editor opens it at. `document` gives the same for a type by its name, which `tessere components --type` prints.
- `symbols` gives an outline of a file: its blocks that can be read, each with those inside it, what the manifests say each is, and the ranges of its header and its body.

`Dsl.definitions` gives the definitions of a script that references can name (DSL-062), each with its type, the kind of its type, where it is and its `description`, as far as the script can be read. `Dsl.ids` gives where the ids of a script are written, in every file of it: the blocks with ids of their own, at any depth, and the references to ids, values, headers written `Type(@id)` and named schemas written as types, each over the id alone (`Node.idLocation` for a header's). For an editor's navigation, `LanguageService.idAt` gives the id at a position, `linksOf` the paths of the imports and file placeholders of a file, but data URLs, and `semanticTokens` the keys of objects written alone on their lines that start upper-case or are quoted, which a grammar that reads a line at a time takes for blocks or strings (DSL-128).

Diagnostics carry the fixes the DSL suggests (DSL-100, DSL-015), as edits of the script's text: for an entry, a type, a key of an object, an id that nothing defines, or a value of an enum, the one that was meant, when exactly one differs from it only in case, or else in the fewest edits, letters inserted, left out, changed or swapped, at most a third of its length (`closest`); and, for an entry that may be indented one level too deep, indenting its lines one level less. An attribute records where its value is (`valueLocation`) and where its entry ends (`end`).
