# @tessere/dsl specification

This document specifies the DSL component: the structural language of Tessere scripts and how the component turns a script into a service model. It is part of the Tessere specification: read [section 7 of the top-level SPEC.md](../../../SPEC.md#7-dsl) first, which holds the requirements on the DSL as a whole, and [section 3.5](../../../SPEC.md#35-dsl-and-cli) for the component's role. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a first draft, based on the example in [examples/extended/index.tess](../../../examples/extended/index.tess). It defines the structural part of the DSL. The logic part, the expression language written between `{{ }}`, is out of scope ([OQ-2](../../../SPEC.md#oq-2-expression-language)); this document only defines where expressions may appear and how they are delimited.

## 1. Overview

A script has two aspects:

- **Structure:** blocks that configure components, set their attributes and group them. This document specifies it.
- **Logic:** expressions between `{{ }}` for conditions, mappings and transformations. They are specified separately.

The structural DSL is generic. Every block in a script names a component type, and every rule about what that block may contain comes from the component's manifest ([Core SPEC, section 7](../../core/SPEC.md#7-component-manifests)). The DSL component knows nothing about HTTP, Kafka or any other component. A distribution's own components are therefore validated in the same way as standard ones (DSL-013).

The DSL component processes a script in this order:

1. **Parse** the files into a syntax tree that keeps source locations and comments ([sections 3 to 6](#3-lexical-structure)).
2. **Resolve** the type of every block through the nested scopes of the manifests ([section 7](#7-type-resolution)).
3. **Validate** every block's attributes and children against its type's manifest ([section 4](#4-blocks-attributes-and-children)).
4. **Resolve references** between definitions ([section 6](#6-references)).
5. **Check expressions**: their delimiters here, their contents through the expression language ([section 9](#9-expressions)).
6. **Build** the service model (CORE-015, [section 10](#10-output)).

Requirements:

- **DSL-020** (MUST) The DSL component MUST NOT contain knowledge of any specific component type. Every rule about what a block may contain MUST come from component manifests (CORE-016).
- **DSL-021** (MUST) The DSL component MUST be created with a set of component manifests, normally those listed in a distribution's service definition (CORE-022), and MUST validate scripts against those manifests only.
- **DSL-022** (MUST) Processing a script MUST return a list of diagnostics ([section 11](#11-diagnostics)), and a service model if and only if there are no errors.
- **DSL-023** (SHOULD) Processing SHOULD report as many errors as it can in one pass rather than stopping at the first.
- **DSL-024** (MUST) The DSL component MUST interpret the manifest schemas itself, as a description of what each block may contain, and MUST NOT validate a script by passing it, or values from it, to a general-purpose JSON Schema validator. Every violation, such as a missing required attribute, an undeclared entry or a value outside an `enum`, MUST be reported as a diagnostic at the file, line and column of the definition concerned (DSL-100).
- **DSL-025** (MAY) The DSL component MAY assume that the manifests it is given are valid, because they are verified before a component is published (CORE-031).

## 2. Example

This example is the script in [examples/extended/index.tess](../../../examples/extended/index.tess), shortened and adjusted to the rules in this document.

```
Project {
  title = "Customer registration"
  version = "1.0.0"
  license = "MIT"

  Config {
    api_url = %env(CUSTOMER_API_URL)%
    api_token = %secret(CUSTOMER_API_TOKEN)%
  }

  Connectors [
    HttpConnector(customer-api) {
      description = "The customer API"

      Config {
        baseUrl = {{ config.api_url }}
        timeout = 30
        headers = {
          Authorization = "Bearer {{ config.api_token }}"
        }
      }
    }
  ]

  Listeners [
    HttpListener(public-api) {
      Config {
        port = 8080
      }

      Routes [
        Route(register) {
          method = "POST"
          path = "/api/v1/customers"

          Validators [
            JsonSchemaValidator(customer-body) {
              schema = {
                type = "object"
                required = ["firstname", "email"]
              }
            }
          ]

          Handler {
            workflow = @register-customer
            params = {
              firstname = {{ request.body.firstname }}
              email = {{ request.body.email }}
            }
          }

          Responders [
            HttpResponder(created) {
              condition = {{ result.status == "success" }}
              statusCode = 201
              body = {
                message = {{ result.message }}
              }
            }

            import "./server-error.responder.tess"
          ]
        }
      ]
    }
  ]

  Workflows [
    import "./register-customer.workflow.tess"
  ]
}
```

Each import is replaced by the blocks in the imported file, at the position of the import. `register-customer.workflow.tess` holds the workflow:

```
Workflow(register-customer) {
    description = "Registers a new customer"

    Params [
      Field(firstname) { type = "string" }
      Field(email) { type = "email" }
    ]

    Result [
      Field(status) { type = "string" }
      Field(message) { type = "string" }
    ]

    Steps [
      ConnectorStep(create) {
        connector = @customer-api
        options = {
          method = "POST"
          path = "/customers"
          body = {{ params }}
        }
      }
    ]
  }
```

And `server-error.responder.tess` holds a responder that any route can import:

```
HttpResponder(server-error) {
  statusCode = 500
  body = {
    message = "Something went wrong"
  }
}
```

The names used inside expressions, such as `config`, `request`, `result` and `params`, are illustrative. They are set by the components that evaluate the expressions, through their manifests ([section 9](#9-expressions)).

## 3. Lexical structure

- **DSL-030** (MUST) A script file MUST be UTF-8 text. Script files SHOULD use the extension `.tess`.
- **DSL-031** (MUST) The DSL MUST support line comments (`// ...`) and block comments (`/* ... */`, not nested). Comments MUST be kept in the syntax tree, so that the formatter can preserve them (DSL-096).
- **DSL-032** (MUST) Entries in a block, a collection, a list or an object MUST be separated by a newline or a comma. A trailing comma MUST be allowed. Other whitespace MUST NOT be significant.
- **DSL-033** (MUST) Names MUST follow these forms:

  | Name                  | Form                                           | Examples                                      |
  | --------------------- | ---------------------------------------------- | --------------------------------------------- |
  | Type and child names  | `[A-Z][A-Za-z0-9]*`                            | `HttpListener`, `Routes`, `Config`            |
  | Attribute names       | `[a-z_][A-Za-z0-9_]*`                          | `baseUrl`, `status_code`                      |
  | Ids                   | `[A-Za-z_][A-Za-z0-9_-]*`                      | `customer-api`, `create`                      |
  | Keys in object values | `[A-Za-z_][A-Za-z0-9_-]*`, or a string literal | `x-custom`, `Authorization`, `"Content-Type"` |

- **DSL-034** (MUST) In a block's body, a name that starts with an upper-case letter MUST denote a child or a collection, and a name that starts with a lower-case letter or `_` MUST denote an attribute. Inside an object value (`{ ... }` after `=`), keys are data and this rule does not apply.
- **DSL-035** (MUST) `import`, `true`, `false` and `null` MUST be reserved words.

## 4. Blocks, attributes and children

The grammar of the structure, in EBNF. `sep` is a newline or a comma (DSL-032).

```ebnf
script     = block ;                               (* the main file *)
imported   = block { [ sep ] block } ;             (* an imported file, section 8 *)
block      = TypeName [ "(" Id ")" ] body ;
body       = "{" { entry [ sep ] } "}" ;
entry      = attribute | block | collection ;
attribute  = AttrName "=" value ;
collection = TypeName "[" { ( block | import ) [ sep ] } "]" ;
import     = "import" string ;
```

A **block** configures one component instance. `HttpConnector(customer-api) { ... }` instantiates the type `HttpConnector` with the id `customer-api`. Inside a block's body:

- An **attribute** (`timeout = 30`) sets a value.
- A **child** (`Config { ... }`) is a block written once in its parent, without an id. Its name is both the child's name in the parent and its type.
- A **collection** (`Routes [ ... ]`) holds any number of blocks, each with its own type.

What a block may contain is declared by its type's schema in the manifest (CORE-016, CORE-028). Each property of the schema is one entry of the block: an attribute, a child or a collection, depending on its name and schema.

- **DSL-040** (MUST) Each block MUST resolve to a type ([section 7](#7-type-resolution)). The id in parentheses MUST be required, allowed or rejected as the type's manifest declares.
- **DSL-041** (MUST) A block MUST be validated against its type's schema, with each attribute, child and collection as a property. An entry the schema does not declare MUST be an error unless the schema allows additional properties. A missing required property MUST be an error.
- **DSL-042** (MUST) Defaults declared in the schema MUST be applied, so that the service model holds every value the component is instantiated with.
- **DSL-043** (MUST) Each entry MUST be written in the form its property declares (CORE-028): an attribute as `name = value`, a data child or component child as a block, and a collection as `Name [ ... ]`. A data child holds only attributes, validated against the property's schema. Each block in a component child or collection MUST resolve to a type the property's `x-tessere.component` accepts (DSL-071), and MUST be validated against that type's own schema. Limits on a collection's size (`minItems`, `maxItems`) MUST be checked.
- **DSL-044** (MUST) A name MUST NOT appear more than once in the same block, whether as an attribute, a child or a collection.
- **DSL-045** (MUST) Whether an attribute or child is required MUST be defined only by the manifest. A script MUST NOT mark it, so markers such as `!` and `?` are not part of the syntax.
- **DSL-046** (MUST) The order of blocks in a collection MUST be preserved in the service model.

## 5. Values

| Value         | Syntax                                  | Notes                                                  |
| ------------- | --------------------------------------- | ------------------------------------------------------ |
| String        | `"Customer registration"`, `'POST'`     | Always quoted, with single or double quotes (DSL-053). |
| Number        | `30`, `-1.5`, `2e3`                     | As in JSON.                                            |
| Boolean, null | `true`, `false`, `null`                 |                                                        |
| List          | `["firstname", "email"]`                |                                                        |
| Object        | `{ type = "string", format = "email" }` | Keys as in DSL-033.                                    |
| Reference     | `@customer-api`                         | Section 6.                                             |
| Placeholder   | `%env(NAME)%`, `%secret(NAME)%`         | DSL-052.                                               |
| Expression    | `{{ result.status == "success" }}`      | Section 9.                                             |
| Template      | `"Bearer {{ config.api_token }}"`       | A string containing expressions. Section 9.            |

- **DSL-050** (MUST) Values MUST map to JSON types, so that they can be validated with JSON Schema (CORE-018).
- **DSL-051** _Withdrawn._ Previously allowed strings without quotes (words such as `MIT` or `POST`). String literals are always quoted (DSL-053).
- **DSL-053** (MUST) A string literal MUST be quoted, with single or double quotes, and MUST follow the rules of JavaScript string literals ([ECMAScript, String Literals](https://tc39.es/ecma262/#sec-literals-string-literals)), including their escape sequences and line continuations. Backtick template literals MUST NOT be used outside expressions. Inside a string literal, `\{{` MUST stand for a literal `{{`, so that it does not start an expression (DSL-091). Enum values are strings too, so they are quoted: `method = "POST"`.
- **DSL-052** (MUST) A placeholder MUST be the whole value, and MUST be allowed only where the manifest permits it (`x-tessere.placeholders`, CORE-018). `%env(NAME)%` reads an environment variable, and `%secret(NAME)%` reads a secret through the configured secrets provider (FW-007). The DSL component MUST NOT resolve placeholders: it keeps them in the service model, and the runtime engine resolves them when it starts the service, so a script can be validated without its environment. A value from `%secret(...)%` MUST be marked as secret in the service model (NFR-002, WF-024).

In the standard distribution, only the project's `Config` permits placeholders. Components read configuration through expressions such as `{{ config.api_url }}`, so a script's dependencies on its environment are listed in one place.

## 6. References

A reference, `@id`, refers to another definition by its id: a connector from a step, or a workflow from a route's handler.

- **DSL-060** (MUST) A reference MUST be allowed only in an attribute whose schema declares the kind it refers to (`x-tessere.reference`, CORE-018). It MUST resolve to a definition of that kind, and an unresolved reference, or one to a definition of another kind, MUST be an error.
- **DSL-061** (MUST) Ids of the definitions directly in the root block's collections, such as connectors, listeners and workflows, MUST be unique across the project, whatever their kind. Ids of nested definitions, such as routes and steps, MUST be unique among the blocks in the same parent.
- **DSL-062** (MUST) A reference MUST resolve to a definition directly in the root block's collections. References to nested definitions are not supported in this draft.

- **DSL-063** (MUST) An object attribute whose schema declares `x-tessere.keysOf` (CORE-018) MUST have its keys checked against the definition referenced by the named attribute of the same block. Each key MUST be the id of a block in the named collection of that definition, and each block in that collection that is required and has no default MUST have a key. For example, a route's `Handler` maps exactly the parameters its workflow declares (DSL-012, LSN-008).

How expressions refer to ids that contain `-`, such as a step's output, is open ([OQ-2](../../../SPEC.md#oq-2-expression-language)).

## 7. Type resolution

Each block's type is found by name in nested **scopes**. A manifest type can declare nested types (CORE-021), such as the `Route` of `HttpListener`, which differs from the `Route` of `OpenApiListener`. This lets components use short, natural names without clashing.

- **DSL-070** (MUST) A block's type name MUST be looked up first among the nested types of its parent's type, then among those of each enclosing block's type in turn, and finally among the distribution's top-level types. The first match MUST be used.
- **DSL-071** (MUST) If the type found is not accepted by the `x-tessere.component` of the property the block fills (CORE-018), it MUST be an error, even if a type further out would be accepted. An unknown type name MUST be an error that lists the type names accepted at that point.
- **DSL-072** (MUST) The root block of a script MUST resolve to the distribution's root type (CORE-023), normally `Project`.
- **DSL-073** (MUST) The service model MUST record each block's type by its qualified name: the names of the enclosing types it was declared in, and its own, joined by `/`, such as `HttpListener/Route`.

In the example in [section 2](#2-example), `Route` resolves to `HttpListener/Route`. `JsonSchemaValidator` is not a nested type of `Route` or `HttpListener`, so it resolves to the top-level `JsonSchemaValidator`.

## 8. Multiple files

A script can span files (DSL-005). The file passed to the DSL component is the **main file**. It holds the root block, so the whole structure of the project is always visible in one place. Other files are brought in with `import`, at the position where their content belongs: an import is an entry of a collection, such as `Workflows [ import "./register-customer.workflow.tess" ]`.

- **DSL-080** (MUST) An import MUST appear only as an entry of a collection. It MUST be replaced by the blocks of the imported file, in order, at the position of the import. Its path MUST be relative to the importing file.
- **DSL-081** (MUST) An imported file MUST contain one or more blocks and nothing else. Its blocks MUST be resolved and validated as if they were written at the position of the import (DSL-043, DSL-070, DSL-071), so that every block is checked in the context of the project.
- **DSL-084** (MUST) An imported file MAY itself contain imports, in the collections of its blocks. An import that leads back to a file that is already being imported MUST be an error.
- **DSL-085** (MUST) A file MAY be imported more than once. Each import MUST insert its own copy of the file's blocks, resolved and validated at that position. Ids MUST still be unique (DSL-061), so a file of definitions directly under the root block, such as a workflow, can be imported only once, while a file of nested definitions, such as a responder, can be reused across routes.
- **DSL-082** (MUST) Source locations MUST name the file each definition came from (DSL-014). A diagnostic in an imported file SHOULD also name the import it was reached through.
- **DSL-083** (MUST) The DSL component MUST read files through a reader it is given, rather than from the file system directly, so that a script can also come from memory: inline source, a test, or an editor's unsaved buffer.
- **DSL-086** (SHOULD) Editor tooling SHOULD validate an imported file in the context of the main files that import it. A file that no main file imports can only be checked for syntax.
- **DSL-087** (SHOULD) Imported files SHOULD be named `<name>.<kind>.tess`, such as `register-customer.workflow.tess`, so that readers and tools can tell what a file holds before it is imported.

Whether a reused definition can also be one shared instance, referred to rather than copied, is open ([OQ-18](../../../SPEC.md#oq-18-reusing-definitions)).

## 9. Expressions

This section defines only how expressions are delimited and where they may appear. The language inside `{{ }}` is open ([OQ-2](../../../SPEC.md#oq-2-expression-language)).

- **DSL-090** (MUST) An expression MUST be written between `{{` and `}}`. It MUST end at the first `}}` that is outside any brace pair, string literal, template literal or comment the expression itself opens.
- **DSL-091** (MUST) An expression written as a whole value (`body = {{ params }}`) MUST produce a value of any type. A string that contains one or more expressions (`"Bearer {{ config.api_token }}"`) is a template, and MUST produce a string.
- **DSL-092** (MUST) Expressions and templates MUST be allowed only in attributes whose schema permits them (`x-tessere.expression`, CORE-018). The manifest also declares when they are evaluated, and with which names in scope:
  - **At instantiation**, by the runtime engine before the component is created. The component receives the value. Only `config` is in scope.
  - **At run time**, by the component itself, for example once per event or step. The component receives the compiled expression, not a value. The names in scope are those declared by the `x-tessere.scope` of every property the expression is inside, including the attribute it is in (CORE-018). In the example, a route puts `request` in scope inside its `Handler`, and `request` and `result` inside its `Responders`.
- **DSL-097** (MUST) A run-time expression that uses a name not in scope MUST be an error, once the expression language can identify the names an expression uses (OQ-2).
- **DSL-093** (MUST) The DSL component MUST check that expressions are delimited correctly, and MUST check their contents through the expression language once it is chosen. It MUST keep each expression's source text and location in the service model.
- **DSL-094** (SHOULD) Where an expression's result type can be known before it runs, it SHOULD be checked against the attribute's schema. Otherwise the check happens when the value is known (FW-003).

## 10. Output

The DSL component's output is the service model (CORE-015), specified in [Core SPEC, section 9](../../core/SPEC.md#9-service-model). For each block it records the qualified type, the kind, the id, the attribute values with defaults applied, the children and collections, and the source location. References, placeholders and expressions are kept as typed values.

- **DSL-095** (MUST) The service model MUST NOT depend on the DSL's concrete syntax, so that a model built by hand or by another tool is the same as one built from a script.

## 11. Diagnostics

- **DSL-100** (MUST) Each diagnostic MUST have a severity (error, warning or hint), a stable code, a message, and the file and range it concerns. It SHOULD include a suggested fix where one is known, such as the closest valid type or attribute name (DSL-015).
- **DSL-101** (SHOULD) The parser SHOULD recover from syntax errors and continue, so that the editor can show all diagnostics and offer completion in an incomplete script (DBG-010).

The first error codes:

| Code                       | Raised when                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `DSL_SYNTAX`               | The text does not match the grammar.                                                          |
| `DSL_UNKNOWN_TYPE`         | A type name does not resolve (DSL-070, DSL-071).                                              |
| `DSL_TYPE_NOT_ACCEPTED`    | A type is not accepted by its child or collection (DSL-071).                                  |
| `DSL_ID_REQUIRED`          | A type requires an id and none is given, or forbids one and one is (DSL-040).                 |
| `DSL_UNKNOWN_ATTRIBUTE`    | An attribute, child or collection is not declared (DSL-041, DSL-043).                         |
| `DSL_MISSING_REQUIRED`     | A required attribute or child is missing (DSL-041, DSL-043).                                  |
| `DSL_INVALID_VALUE`        | A value does not match its schema (DSL-041).                                                  |
| `DSL_DUPLICATE_NAME`       | A name appears twice in a block (DSL-044).                                                    |
| `DSL_DUPLICATE_ID`         | An id is not unique (DSL-061).                                                                |
| `DSL_UNRESOLVED_REFERENCE` | A reference has no target, or a target of the wrong kind (DSL-060).                           |
| `DSL_NOT_ALLOWED`          | A reference, placeholder or expression appears where it is not permitted.                     |
| `DSL_IMPORT`               | An imported file is missing, holds no blocks, or is imported in a cycle (DSL-080 to DSL-084). |

## 12. Formatting

- **DSL-096** (SHOULD) The DSL component SHOULD provide a formatter that applies the canonical formatting (DSL-016): two-space indentation, one entry per line, a blank line between blocks in a collection, and string literals in double quotes unless that needs more escapes than single quotes. The formatter MUST preserve comments and MUST be idempotent.

## Status

`src/` contains a placeholder `Dsl` class only. This document is a first draft; the grammar, the manifest keywords it relies on (CORE-018) and the service model (CORE-015) will be refined together.
