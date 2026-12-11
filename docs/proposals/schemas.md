# Proposal: a schema language for scripts

Status: accepted and implemented, 2026-11-19, all four phases at once. The specification now holds its requirements: SCH-001 to SCH-041 in the [schema SPEC](../../packages/system/schema/SPEC.md), DSL-115 to DSL-122 in [section 13 of the DSL SPEC](../../packages/system/dsl/SPEC.md#13-schemas), and WF-045, with the changes of section 14. Where the implementation differs from this text, the specification is authoritative. It differs in these details:

- A manifest marks where a schema goes with `x-tessere.schema`, and the names whose shape a schema gives with a new option, `x-tessere.schemas`, which the check of expressions reads (DSL-122). Components that check values receive the distribution's formats as a new special value, `$formats` (CORE-020).
- Each recommendation of section 13 is implemented, among them `type = @name`, `additionalProperties = true` and `name`, literal defaults, and strict mode as today. Two questions were decided after it was implemented: when a script gives no `bad-request` responder of its own, the HTTP listener's 400 will present the errors of the rules that don't hold, to be built when error handling is designed; and `@tessere/validator-jsonschema` stays, since the OpenAPI listener may need it, and is dropped before the first release if it doesn't. It didn't, and the package was removed on 2026-11-27, with [the validators of the HTTP listener](http-validators.md).
- A value that is missing as a whole is reported as `The parameters must be given`.
- After it was accepted, rules gained `when`, the paths of parameters that must be given for a rule to run, and `path`, the path of the parameter a rule is about, both checked by `tessere validate`. A rule that doesn't hold is reported as `{ rule, path, error }`, so that the error itself stays the author's.

This proposal replaces JSON Schema in scripts with a schema language of Tessere's own: the way a script declares the shape of a workflow's parameters and result, of an agent's parameters and answer, and of a prompt step's output. It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 14 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Why](#2-why)
3. [Every example, rewritten](#3-every-example-rewritten)
4. [The language](#4-the-language)
5. [Formats](#5-formats)
6. [Checking values](#6-checking-values)
7. [What tessere validate checks](#7-what-tessere-validate-checks)
8. [Exporting to JSON Schema](#8-exporting-to-json-schema)
9. [Agents and prompt steps](#9-agents-and-prompt-steps)
10. [Changes to existing packages](#10-changes-to-existing-packages)
11. [Alternatives considered](#11-alternatives-considered)
12. [Phases](#12-phases)
13. [Open questions](#13-open-questions)
14. [Accepting the proposal](#14-accepting-the-proposal)

## 1. Summary

A script declares what a workflow takes and what it returns (WF-002, WF-008), and today it does so in JSON Schema. JSON Schema is a large language, built to be extended, and Tessere checks only part of what is written in it: a misspelled keyword is ignored, a keyword of one type lets values of every other type through, and the combinators `oneOf`, `anyOf`, `allOf` and `if` make it hard to say what is wrong with a value (section 2).

This proposal replaces it, everywhere a script declares a schema, with a smaller language written in the DSL's own blocks:

```hcl
Workflow(shipping-cost) {
  Params {
    Properties [
      Property(weight) {
        type = "number"
        exclusiveMinimum = 0
        description = "The parcel's weight in kilograms"
        required = true
      }
      Property(country) {
        enum = ["NL", "DE", "FR"]
        required = true
      }
    ]
  }

  // ...
}
```

- **Every level is a block.** `Params`, `Result` and `Output` are schemas themselves. An object's properties are `Property` blocks in its `Properties`, and an array's items are an `Items` block, at any depth.
- **A small vocabulary, checked when validating.** The keywords keep their JSON Schema names and meanings. Every keyword implies its type, a keyword that doesn't apply is an error, and there are no combinators, so every value has exactly one schema.
- **Closed objects and optional properties.** An object accepts only the properties it declares. A property may be left out unless it says `required = true`.
- **Rules for what the shape can't say.** `Params` can give `Rules`: conditions the parameters must also meet, each with the error to report when it doesn't hold, in a form the author chooses (section 4).
- **An engine of Tessere's own.** One engine checks values, the same when validating and at run time, and reports one problem per value, at a path such as `items[2].quantity` (section 6).
- **JSON Schema as an export.** MCP clients and model providers still receive JSON Schema, which Tessere produces from the schema (section 8).

The schema language applies only to what a script writes. Component manifests keep JSON Schema, apart from the small additions of section 10.

## 2. Why

Today Tessere checks values with Ajv, a JSON Schema validator. These are mistakes a script author can make, with what happens to them today, as `compileSchema` and `checkValue` in `@tessere/workflow` run them, and with the schemas of this proposal:

| An author writes                                         | Today                                                                                                                                                                                  | With this proposal                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `maxLenght = 3`, a misspelled keyword                    | Ignored, both by `tessere validate` and at run time: the limit doesn't exist                                                                                                           | `DSL_UNKNOWN_ATTRIBUTE` when validating, with the keywords there are  |
| `{ format = "uuid" }`, without a `type`                  | Accepts the number `42`                                                                                                                                                                | `format` implies a string, so `42` is rejected                        |
| `type = "strng"`                                         | Passes `tessere validate`, then fails when the service starts: `data/type must be equal to one of the allowed values, data/type must be array, data/type must match a schema in anyOf` | `DSL_INVALID_VALUE` when validating, at that line                     |
| An `anyOf` of a string and an object, given `{ a: "x" }` | Three problems for one value: `must be string`, `'a' must be integer`, `must match a schema in anyOf`                                                                                  | Can't be written. Every value has one schema, so there is one problem |
| A caller sends `nmae` instead of `name`                  | Passed on into `params`, unchecked                                                                                                                                                     | Rejected: `nmae` isn't a property                                     |
| `required = ["emial"]`                                   | Every call fails with `'emial' is required`                                                                                                                                            | Can't happen, since `required` is written on the property itself      |

There are three causes:

- **The DSL never looks inside a schema.** The workflow's manifest declares `Params.schema` as any object, so a schema's mistakes show only when the service starts, or never.
- **JSON Schema is built to be extended.** It accepts keywords it doesn't know, which is how Tessere's own `x-tessere` keyword works in manifests, so `maxLenght` is valid JSON Schema. Ajv's strict mode would reject it, but `compileSchema` turns strict mode off (`strict: false`). And each keyword constrains only values of its own type: `{ format = "uuid" }` means "if the value is a string, it must be a UUID", so a number passes.
- **`format` means two things.** Ajv enforces it at run time, while the DSL treats it as an annotation (`dsl/src/Values.ts`).

The combinators cost the most. Once a value may match one schema or another, a value that matches neither has no one thing wrong with it, and a checker reports what is wrong for every branch. CORE-029 leaves them out of component manifests for this reason: each rule stays "something [the DSL] can check at a precise location in a script, explain in a diagnostic, and offer as completion." This proposal applies the same reasoning to the schemas in scripts.

## 3. Every example, rewritten

Every schema of the example scripts and of `docs/index.tess`, 28 in all, in the new language. Each one names the definition it belongs to and the line where today's `schema = {` stands. Resolvers stay as they are, and are shown as `{{ … }}`. Where a schema is the same as one before it, it says so.

What changes in them, apart from the syntax:

- A `required = ["…"]` list becomes `required = true` on each property it names. The others stay optional, as they are today.
- `const = "EUR"` becomes `enum = ["EUR"]`.
- `format = "email"` needs no `type`, since the format implies it.
- Objects are closed. None of the examples relies on keys it doesn't declare.
- Comments that mention JSON Schema, such as "Workflow params are expressed in jsonschema", change with the schemas.

### examples/hello/index.tess

**`Workflow(greet)`, `Params`, line 57:**

```hcl
Params {
  Properties [
    Property(name) {
      type = "string"
      required = true
    }
  ]
}
```

**`Workflow(greet)`, `Result`, line 67:**

```hcl
Result {
  Properties [
    Property(message) {
      type = "string"
      required = true
    }
  ]
}
```

### examples/hello-agent/index.tess

**`Agent(shipping-assistant)`, `Params`, line 112:**

```hcl
Params {
  Properties [
    Property(question) {
      type = "string"
      required = true
    }
    Property(history) {
      Items {
        Properties [
          Property(role) {
            enum = ["user", "assistant"]
            required = true
          }
          Property(text) {
            type = "string"
            required = true
          }
        ]
      }
    }
  ]
}
```

**`Agent(shipping-assistant)`, `Result`, line 135:**

```hcl
Result {
  Properties [
    Property(answer) {
      type = "string"
      required = true
    }
  ]
}
```

**`Workflow(shipping-cost)`, `Params`, line 158:**

```hcl
Params {
  Properties [
    Property(weight) {
      type = "number"
      exclusiveMinimum = 0
      description = "The parcel's weight in kilograms"
      required = true
    }
    Property(country) {
      enum = ["NL", "DE", "FR"]
      description = "The destination, as an ISO country code"
      required = true
    }
  ]
}
```

**`Workflow(shipping-cost)`, `Result`, line 176:**

```hcl
Result {
  Properties [
    Property(cost) {
      type = "number"
      required = true
    }
    Property(currency) {
      enum = ["EUR"]
      required = true
    }
  ]

  // A workflow without steps goes straight to its resolver.
  resolver = {{ … }}
}
```

### examples/hello-mcp/index.tess

**`Workflow(shipping-cost)`, `Params`, line 51:** the same as hello-agent's, line 158.

**`Workflow(shipping-cost)`, `Result`, line 71:** the same as hello-agent's, line 176.

**`Workflow(delivery-time)`, `Params`, line 97:**

```hcl
Params {
  Properties [
    Property(country) {
      enum = ["NL", "DE", "FR"]
      description = "The destination, as an ISO country code"
      required = true
    }
  ]
}
```

**`Workflow(delivery-time)`, `Result`, line 110:**

```hcl
Result {
  Properties [
    Property(days) {
      type = "integer"
      required = true
    }
  ]

  resolver = {{ … }}
}
```

### examples/logging/index.tess

**`Workflow(place-order)`, `Params`, line 81:**

```hcl
Params {
  Properties [
    Property(item) {
      type = "string"
      required = true
    }
    Property(quantity) {
      type = "integer"
      required = true
    }
  ]
}
```

**`Workflow(place-order)`, `Result`, line 92:**

```hcl
Result {
  Properties [
    Property(accepted) {
      type = "boolean"
      required = true
    }
    Property(message) {
      type = "string"
      required = true
    }
  ]
}
```

### examples/extended/index.tess

**`Agent(shipping-assistant)`, `Params`, line 646:**

```hcl
Params {
  Properties [
    Property(question) {
      type = "string"
      required = true
    }
  ]
}
```

**`Agent(shipping-assistant)`, `Result`, line 658:** the same as hello-agent's, line 135.

**`Agent(packaging-advisor)`, `Params`, line 694:**

```hcl
Params {
  Properties [
    Property(item) {
      type = "string"
      description = "What is being sent, such as a glass vase"
      required = true
    }
  ]
}
```

**`Agent(packaging-advisor)`, `Result`, line 707:**

```hcl
Result {
  Properties [
    Property(advice) {
      type = "string"
      required = true
    }
  ]
}
```

**`Workflow(validate-auth-header)`, `Params`, line 728.** Today's schema has no `required` list, so `auth` stays optional:

```hcl
Params {
  Properties [
    Property(auth) {
      type = "string"
      description = "Bearer token string"
    }
  ]
}
```

**`Workflow(validate-auth-header)`, `Result`, line 744.** A result that is one value:

```hcl
Result {
  type = "boolean"
  description = "If auth validates or not"

  resolver = {{ … }}
}
```

**`Workflow(validate-request-id)`, `Params`, line 765.** Parameters that are one value:

```hcl
Params {
  type = "string"
  description = "The request Id"
}
```

**`Workflow(validate-request-id)`, `Result`, line 772:**

```hcl
Result {
  type = "boolean"
  description = "If the request ID validated"

  resolver = {{ … }}
}
```

**`Workflow(my-workflow)`, `Params`, line 786:**

```hcl
Params {
  Properties [
    Property(firstname) {
      type = "string"
      description = "A parameter for the workflow"
      required = true
    }
    Property(lastname) {
      type = "string"
      description = "Another parameter for the workflow"
    }
    Property(email) {
      format = "email"
      description = "An email parameter for the workflow"
      required = true
    }
  ]
}
```

**`Workflow(my-workflow)`, `Result`, line 811.** A property named `type`, and one named `description`, don't clash with the keywords, since a property's name is its block's id:

```hcl
Result {
  Properties [
    Property(status) {
      type = "string"
      description = "The status of the workflow"
      required = true
    }
    Property(message) {
      type = "string"
      description = "A message from the workflow"
    }
    Property(errors) {
      Items {
        Properties [
          Property(type) {
            type = "string"
            description = "The error type"
          }
          Property(code) {
            type = "string"
            description = "The error code"
          }
          Property(description) {
            type = "string"
            description = "A description of the error"
          }
        ]
      }
    }
  ]

  resolver = {{ … }}
}
```

**`Workflow(shipping-cost)`, `Params`, line 936:** the same as hello-agent's, line 158.

**`Workflow(shipping-cost)`, `Result`, line 954:** the same as hello-agent's, line 176.

**`Workflow(handle-ticket)`, `Params`, line 981:**

```hcl
Params {
  Properties [
    Property(text) {
      type = "string"
      required = true
    }
  ]
}
```

**`PromptStep(triage)`, `Output`, line 999:**

```hcl
Output {
  Properties [
    Property(team) {
      enum = ["shipping", "returns", "spam"]
      required = true
    }
  ]
}
```

### docs/index.tess

**`Workflow(greet)`, `Params`, line 70.** A property with a default is optional for the caller, and always there inside the workflow:

```hcl
Params {
  Properties [
    Property(name) {
      type = "string"
      required = true
    }
    Property(shout) {
      type = "boolean"
      default = false
    }
  ]
}
```

**`Workflow(greet)`, `Result`, line 84:**

```hcl
Result {
  Properties [
    Property(message) {
      type = "string"
      required = true
    }
    Property(refused) {
      type = "boolean"
      required = true
    }
  ]
}
```

## 4. The language

### Where schemas are written

| Block            | Written in                   | What it is                                                                                                         |
| ---------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `Params`         | `Workflow`, `Agent`          | The parameters, and optionally `Rules` for them. Without `Params`, the workflow or agent takes none                |
| `Result`         | `Workflow`, `Agent`          | The result, and in a workflow its `resolver` too. A workflow's `Result` that gives only a `resolver` isn't checked |
| `Output`         | `PromptStep`                 | The answer. Without it, the answer is text                                                                         |
| `Property(name)` | The `Properties` of a schema | One property of an object                                                                                          |
| `Items`          | A schema                     | The schema of an array's items                                                                                     |
| `Values`         | A schema                     | The schema of a map's values                                                                                       |
| `Schema(name)`   | Directly in `Project`        | A named schema, for reuse                                                                                          |

There is no `schema` attribute inside `Params`, `Result` and `Output`: each of them is the schema.

### Types

| `type`      | Accepts                                                           |
| ----------- | ----------------------------------------------------------------- |
| `"string"`  | A string                                                          |
| `"number"`  | A number                                                          |
| `"integer"` | A number without a fractional part                                |
| `"boolean"` | `true` or `false`                                                 |
| `"object"`  | An object with the properties its `Properties` declares           |
| `"array"`   | A list whose items each match its `Items`                         |
| `"map"`     | An object whose keys are data and whose values match its `Values` |
| `"any"`     | Any value, unchecked                                              |
| `@name`     | What the named schema `name` accepts                              |

Every keyword implies its type, so `type` is needed only where nothing else says it, such as for a boolean or an integer:

- `Properties` and `additionalProperties` imply an object, `Items`, `minItems`, `maxItems` and `uniqueItems` an array, and `Values` a map.
- `minLength`, `maxLength` and `pattern` imply a string, and `minimum`, `maximum`, `exclusiveMinimum` and `exclusiveMaximum` a number.
- `format` implies its base type, and `enum` the type of its values.

A `type` that conflicts with what the keywords imply is an error, and so are keywords that imply different types, such as `maxLength` with `minimum`. A schema with no type at all, given nor implied, is an error too. `null` is never accepted unless the schema says `nullable = true`, except by `"any"`.

### Keywords

They keep the names and meanings JSON Schema gives them, except where this table says otherwise.

| Keyword                                | For               | Meaning                                                                                        |
| -------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------- |
| `minLength`, `maxLength`               | Strings           | The length in characters, counted as code points                                               |
| `pattern`                              | Strings           | An ECMAScript regular expression, with the `u` flag, that the **whole** string must match      |
| `format`                               | Its base type     | One of the formats of section 5                                                                |
| `minimum`, `maximum`                   | Numbers           | Bounds the value may equal                                                                     |
| `exclusiveMinimum`, `exclusiveMaximum` | Numbers           | Bounds the value must not equal                                                                |
| `minItems`, `maxItems`                 | Arrays            | How many items there may be                                                                    |
| `uniqueItems`                          | Arrays            | `true`: no two items are equal                                                                 |
| `enum`                                 | Strings, integers | The values allowed, all of one type                                                            |
| `additionalProperties`                 | Objects           | `true`: keys the object doesn't declare are accepted, unchecked                                |
| `nullable`                             | Any               | `true`: `null` is accepted too                                                                 |
| `sensitive`                            | Any               | `true`: the value holds a secret or personal data, and is left out of logs and events (WF-024) |
| `description`, `title`                 | Any               | Documentation, for people, models and MCP clients. Optional                                    |
| `examples`                             | Any               | A list of example values, each of which must match the schema. Optional                        |

A `Property` also takes:

| Keyword    | Meaning                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| `required` | `true`: the property must be given. Without it, the property may be left out         |
| `default`  | The value the property gets when it is left out. It must match the property's schema |
| `name`     | The property's name, when it can't be the block's id, such as `"@type"` or `"200"`   |

A keyword that doesn't apply to the schema's type is an error, such as `maxLength` on a number, and so is a keyword the language doesn't have.

### Names

- **A property's name is its block's id:** letters, digits, `_` and `-`, starting with a letter or `_` (DSL-033). Properties keep the order in which they are written, and their names are unique in their `Properties`.
- **`name` gives a property any other name,** such as `Property(json_type) { name = "@type" }`. The id is then only the block's.
- **A property's name never clashes with a keyword.** `Property(type) { type = "string" }` is a property named `type`.
- **Expressions read properties as they do now:** `params.weight`, or `params["x-request-id"]` for a name with `-` (OQ-2).

### Objects are closed

An object accepts only the properties it declares, so a misspelled key is reported instead of being passed on. `additionalProperties = true` accepts other keys too, unchecked, for payloads whose fields a workflow doesn't all know, such as a webhook's. A map is the form for objects whose keys are data.

### Optional, required and defaults

- **A property may be left out** unless it says `required = true`.
- **A property with a `default` gets the default when it is left out,** so inside the workflow it is always there. A property with both a `default` and `required = true` is an error, since a caller never has to give it.
- **A default is a literal value,** not an expression, and must match the property's schema, which `tessere validate` checks.
- **Defaults apply inside objects that are there,** including an object that a default gives. The properties of an object that is left out get nothing.
- **`null` is a value, not a missing property.** An optional property given `null` is checked against its schema, and fails unless it is `nullable`.

### Reuse: named schemas

A shape used by several workflows or agents, such as an address, is written once, directly in `Project`, and referred to by its id:

```hcl
Project {
  Schema(address) {
    Properties [
      Property(street) {
        type = "string"
        required = true
      }
      Property(city) {
        type = "string"
        required = true
      }
    ]
  }

  Workflow(ship) {
    Params {
      Properties [
        Property(to) {
          type = @address
          required = true
        }
      ]
    }
  }
}
```

- **`type = @address` refers to the schema** `address` of the project, as references do (DSL-060, DSL-062).
- **A schema that refers to another can add only documentation,** `nullable` and `sensitive`, and as a property `required` and `default`. Constraints belong to the named schema.
- **Named schemas can't refer to themselves,** directly or through others. That is a cycle (DSL-111), so the first version has no recursive shapes.
- **Named schemas belong to the `Project`,** beside its workflows and agents, since both use them, and a reference reaches only the project's definitions (DSL-062). A schema written inside one workflow couldn't be used by another.
- **A named schema's id is unique across the project,** whatever the kind of definition (DSL-061), so a schema can't be called `order` when a workflow is. Naming schemas after things and workflows after actions, such as `order` and `place-order`, avoids that.
- **Named schemas can live in a file of their own,** imported into `Project` as `import "./schemas.tess"`, where the file holds the `Schema` blocks (DSL-081).
- **A shape that only one definition uses needs no name.** It is written inline, as in section 3.

### Maps

```hcl
Property(rates) {
  Values {
    type = "number"
    minimum = 0
  }
}
```

`Values` makes `rates` a map: an object whose keys are data, such as country codes, and whose values each match `Values`.

### Rules: what the shape can't say

`Params` can give `Rules`, for what a schema can't state, such as a quantity that must be a multiple of 24, or a date that must come after another one. Each rule has a `condition` that parameters of the right shape must also meet, and the `error` to report when it doesn't hold. Both are required. The attributes of `error` are the author's: Tessere neither requires nor reads any of them, so a script can give its errors the form of the API it serves.

```hcl
Params {
  Properties [
    Property(from) {
      format = "date"
      required = true
    }
    Property(until) {
      format = "date"
      required = true
    }
  ]

  Rules [
    Rule(in-order) {
      condition = {{ params.until > params.from }}
      error = {
        message = "until must be after from"
        path = "until"
      }
    }
  ]
}
```

- **Rules run after the schema check,** with defaults applied, and only when it passes, so a condition can rely on the parameters' shape. A rejection therefore holds either the schema's problems or the rules' errors, never both.
- **Every rule runs, in the order written.** A condition is taken as true or false, as other conditions are, and each rule whose condition doesn't hold adds its `error` to the rejection.
- **A condition reads `config` and `params`,** and must give the same value on every run, as every expression of a workflow must (DSL-102). One that can't be evaluated, such as one that reads a property of a value that isn't there, is a mistake in the script, and the workflow fails.
- **Parameters that a rule rejects are rejected as parameters of the wrong shape are,** before the workflow starts (WF-044): an HTTP listener answers 500, since the parameters its handler gave are the script's mistake (LSN-009), and the log, an MCP client and a model whose tool call is rejected get the errors.
- **An `error` holds plain values,** not expressions, so it is known when validating, can't fail, and holds none of the caller's values.
- **Describe a rule where callers read it,** in the `description` of the workflow or of a property, since the JSON Schema export can't express it (section 8).
- **A workflow's and an agent's `Params` take `Rules`.** `Result` and `Output` don't. A rule's id is unique in its `Rules`.

### What the language leaves out

- **Unions,** such as `oneOf` and `anyOf`. A tagged union, whose variant a discriminator property picks, would keep one schema per value. It is decided together with [OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors), since a workflow with several outcomes is the main case for one.
- **Conditional rules,** such as `if`, `then`, `else` and `dependentRequired`: "a state is required for the US", or "an email or a phone". `Rules` state them, and a check that needs other data, such as the stock of an item, belongs in a step.
- **`const`, `not`, tuples and `$ref`.** An enum with one value does what `const` does, and a named schema does what `$ref` is mostly used for.
- **Enums from data,** such as the result of a workflow. See [OQ-36](../../SPEC.md#oq-36-enums-from-data).

The rule behind these choices is that **every value has exactly one schema**. That is what makes each problem one problem, each diagnostic precise, and the export exact. A later feature must keep it.

## 5. Formats

| Format         | Base type | Accepts                                                                                     |
| -------------- | --------- | ------------------------------------------------------------------------------------------- |
| `date`         | String    | A date, RFC 3339's `full-date`, such as `2026-11-19`                                        |
| `time`         | String    | A time with an offset, RFC 3339's `full-time`, such as `09:30:00Z`                          |
| `date-time`    | String    | A date and time with an offset, RFC 3339's `date-time`, such as `2026-11-19T09:30:00+01:00` |
| `duration`     | String    | A duration, ISO 8601, such as `P3DT4H`                                                      |
| `email`        | String    | An email address, as the HTML specification defines a valid one                             |
| `hostname`     | String    | A host name, RFC 1123                                                                       |
| `ipv4`, `ipv6` | String    | An IP address                                                                               |
| `uri`          | String    | An absolute URI, RFC 3986                                                                   |
| `uuid`         | String    | A UUID of any version, in upper or lower case                                               |

- **A format implies its base type,** and a different `type` is an error.
- **A format is always checked,** when validating and at run time alike. An unknown format is an error.
- **A value stays as it is.** A `date-time` is a string in `params`, not a date, so that the state stays JSON for snapshots and replay (WF-023, DUR-005). Checking never changes a value, apart from applying defaults: trimming, changing case and parsing belong in steps.

### Formats of a distribution

A distribution can add formats, declared in the manifest of one of its component packages:

```yaml
# manifest.yaml of a component package (excerpt)
formats:
  postcode-nl:
    type: string
    pattern: '[1-9][0-9]{3} ?[A-Z]{2}'
    description: A Dutch postcode, such as 1234 AB
  iban:
    type: string
    export: isIban
    description: An IBAN with a valid checksum
```

- **A pattern-based format,** such as `postcode-nl`, is data. `tessere validate` checks literal values against it, and the engine needs no code for it.
- **A code-based format,** such as `iban`, names an export of the package: a function that takes a value of the base type and says whether it is valid. `tessere validate` checks only that the format exists, since it doesn't run component code (CORE-017).
- **A format's name is unique in the distribution,** and can't be a built-in format's.

Many formats a project needs are a named schema with a `pattern` (section 4), which needs no distribution at all.

## 6. Checking values

### The engine

One engine checks values against schemas. The DSL uses it when validating, for defaults, examples and literal values; workflows, agents and prompt steps use it at run time. It replaces Ajv and `problemOf` in `workflow/src/Schema.ts`.

It lives in a new component package, `@tessere/schema`, with the export of section 8. The schema's types live in `@tessere/core`, since the workflow contract names them (CORE-009).

### When values are checked

As today:

- **Parameters,** before a workflow's first step, with defaults applied, and then against the `Rules` of `Params`, if it has any. A workflow rejects invalid ones (WF-002), and a listener answers as LSN-009 says, such as an HTTP 500 for the parameters a handler gave.
- **A result,** when a workflow ends (WF-008). One that doesn't match fails the workflow.
- **An agent's parameters and its answer** (AGT-002). An answer that doesn't match gets one more turn, with the problems. A prompt step checks its output in the same way (AGT-030).
- **Strings aren't converted.** A handler that maps a query parameter to an `integer` converts it itself, as in `page = {{ Number(request.query.page) }}`, since what a protocol sends as text is the listener's business (LSN-010).

### Problems

Each problem is an object:

| Field     | Holds                                  | Example                                |
| --------- | -------------------------------------- | -------------------------------------- |
| `path`    | Where it is, as an expression reads it | `items[2].quantity`                    |
| `code`    | What kind of problem it is             | `minimum`                              |
| `message` | A sentence for people and models       | `items[2].quantity must be at least 1` |

The codes are `type`, `required`, `unknown` (a key the object doesn't declare), `enum`, `format`, `pattern`, the names of the limits, such as `maxLength` and `exclusiveMinimum`, and `uniqueItems`. Some messages:

| Problem               | Message                                   |
| --------------------- | ----------------------------------------- |
| A string for `weight` | `weight must be a number`                 |
| `country` left out    | `country is required`                     |
| `nmae` given          | `nmae is not a property. Available: name` |
| `country = "BE"`      | `country must be one of NL, DE, FR`       |
| `weight = 0`          | `weight must be greater than 0`           |
| `email = "x"`         | `email must be an email address`          |

- **One problem per value.** A value has one schema, so there is one thing wrong with it. The values inside it are checked too, and each reports its own.
- **Every problem, in a stable order:** the order of the properties and the items.
- **No values in run-time messages.** Parameters come from callers, and messages go to logs and to models. A diagnostic when validating may show a value, since it is in the script.
- **Who reads them:** the log, in an HTTP listener's `request.failed` and MCP's `tool.rejected`; MCP clients and models, in a tool call that is rejected; and models, in an agent's repair turn. `WorkflowResultError.problems` becomes a list of these objects.

A rule that doesn't hold gives its `error` instead, as the author wrote it (section 4). `WorkflowParamsError.problems` holds the schema's problems, or the errors of the rules that don't hold: never both, since rules run only after the schema check passes.

## 7. What tessere validate checks

A schema block is checked as it is written, with each diagnostic at its file, line and column (DSL-100):

| A script writes                                                      | Diagnostic                                           |
| -------------------------------------------------------------------- | ---------------------------------------------------- |
| A keyword the language doesn't have, such as `maxLenght`             | `DSL_UNKNOWN_ATTRIBUTE`, with the keywords there are |
| A `type` that doesn't exist                                          | `DSL_INVALID_VALUE`, with the types there are        |
| A keyword of another type, such as `maxLength` on a number           | `DSL_INVALID_VALUE`                                  |
| Keywords that imply different types, or a `type` that conflicts      | `DSL_INVALID_VALUE`                                  |
| A schema with no type, given or implied                              | `DSL_MISSING_REQUIRED`                               |
| An `enum` whose values aren't all of one type                        | `DSL_INVALID_VALUE`                                  |
| A `format` that no one defines                                       | `DSL_INVALID_VALUE`, with the formats there are      |
| A `pattern` that isn't a valid regular expression                    | `DSL_INVALID_VALUE`                                  |
| A `default`, or one of `examples`, that doesn't match its schema     | `DSL_INVALID_VALUE`, with the problem                |
| A `default` on a property that is `required`                         | `DSL_INVALID_VALUE`                                  |
| Two properties with one name, or two rules with one id               | `DSL_DUPLICATE_ID`                                   |
| A rule without its `condition` or its `error`                        | `DSL_MISSING_REQUIRED`                               |
| An expression in a rule's `error`                                    | `DSL_NOT_ALLOWED`                                    |
| `type = @name` with no such schema, or schemas that refer in a cycle | `DSL_UNRESOLVED_REFERENCE`, `DSL_REFERENCE_CYCLE`    |

It also checks what refers to a schema:

- **The `params` of handlers, steps and tools (DSL-063).** As today, each key must be a property, and each required property without a default must be given; a tool's bound parameters need only be properties. The check reads `Properties` and `required = true` instead of `properties` and a `required` list. Beyond that, it checks:
  - each value written as a literal against its property's schema, so that `country = "BE"` gets `country must be one of NL, DE, FR`;
  - the keys of an object written as a literal, at any depth.
- **Expressions (DSL-094).** It checks each name an expression reads against the schema it belongs to: `params.<name>` in a workflow's steps, its result and its rules' conditions, and `workflow.<name>` and `agent.<name>` in a handler's responders. A name the schema doesn't declare, such as `params.nmae`, gets a new diagnostic, `DSL_UNKNOWN_PROPERTY`; an object with `additionalProperties = true` accepts any name.

The check of expressions is the largest gain of the change: it catches, before the service runs, mistakes that today show only when an expression fails, or never. It needs the expression engines to report the names an expression reads, which is why it comes in phase 3 (section 12).

## 8. Exporting to JSON Schema

Some of what Tessere sends needs a schema in JSON Schema:

- **The MCP listener** lists each tool with its input, from the `Params`, and its output, from the `Result` when it is an object (LMCP-002).
- **An agent** gives its model each tool's input (AGT-010, AGT-011) and its `Result` as the shape of its answer, as a prompt step gives its `Output` (MDL-004).

The MCP specification and the providers' APIs define these fields as JSON Schema. One function in `@tessere/schema`, `toJsonSchema`, makes it from a Tessere schema:

| Tessere schema                           | Exported JSON Schema                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `Properties [ Property(name) {…} ]`      | `type: object`, `properties: { name: {…} }`                                               |
| `required = true`                        | The property listed in its object's `required`                                            |
| A closed object                          | `additionalProperties: false`                                                             |
| `additionalProperties = true`            | `additionalProperties: true`                                                              |
| `Items {…}`                              | `type: array`, `items: {…}`                                                               |
| `Values {…}`                             | `type: object`, `additionalProperties: {…}`                                               |
| A type that is implied                   | The `type`, written out                                                                   |
| `type = "any"`                           | `{}`                                                                                      |
| `nullable = true`                        | `null` added to `type`, or to `enum`                                                      |
| `pattern`                                | The pattern wrapped in `^(?:…)$`                                                          |
| `format`                                 | The `format`, and for a pattern-based format of a distribution its `pattern` too, wrapped |
| `type = @name`                           | The named schema, written out in place                                                    |
| `Property(json_type) { name = "@type" }` | The key `@type`                                                                           |
| `sensitive`                              | Left out                                                                                  |
| Any other keyword                        | The same keyword                                                                          |

`shipping-cost`'s `Params` of section 3 are exported as:

```json
{
  "type": "object",
  "properties": {
    "weight": { "type": "number", "exclusiveMinimum": 0, "description": "The parcel's weight in kilograms" },
    "country": {
      "type": "string",
      "enum": ["NL", "DE", "FR"],
      "description": "The destination, as an ISO country code"
    }
  },
  "required": ["weight", "country"],
  "additionalProperties": false
}
```

**The exported schema accepts exactly the values the engine accepts.** Three of the language's rules differ from JSON Schema's defaults: closed objects, implied types and whole-string patterns. The export writes each out; if it didn't, a client or a model would be told one contract and held to another. There are two exceptions, which JSON Schema can't express: a code-based format, which it can only name, and `Rules`. A client may send a value that the engine then rejects, and a model gets the problem back.

**A feature joins the language only if JSON Schema can express it,** so that the export stays exact. The listeners planned for other protocols will export the schema in their own terms, such as a GraphQL schema or protobuf messages. Where one can't express a feature, such as a map in GraphQL, it says what it does instead.

**Providers take only part of JSON Schema** for structured output and strict mode. `toStructuredOutput` and `toStrict` in `@tessere/agent` adapt the export to them, as they adapt the script's JSON Schema today. Strict mode requires every property, so a tool whose workflow has optional properties runs without it, as today. Section 13 leaves open whether to export optional properties as required and `nullable` instead.

**A tool's bound parameters** are left out of the input the model sees (AGT-011), and the MCP listener leaves out its own. Both become operations on the Tessere schema, before it is exported: `withoutKeys` takes a schema. A workflow whose parameters aren't an object is given as the input's `value`, as today (AGT-010).

## 9. Agents and prompt steps

An agent's `Params` and `Result`, and a prompt step's `Output`, are schemas in the same language, checked by the same engine:

- **An agent** checks its parameters against its `Params`, rules included, and its answer against its `Result`, as a workflow does. An answer that doesn't match gets one more turn, with the problems (AGT-002). Without a `Result`, the answer is text.
- **A prompt step** checks its answer against its `Output` (AGT-030). Without an `Output`, the answer is text.
- **A model** is asked for the answer's shape through the export (section 8), and sees each tool's input the same way.

The rewritten `Params` of `examples/hello-agent`'s agent, in section 3, show a list of objects; the `Output` of `examples/extended`'s `triage` step shows an enum.

## 10. Changes to existing packages

| Layer                  | Change                                                                                                                                                                                                                                                        | Touches                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Core                   | The schema's types, `Schema` and `Problem`. `WorkflowSignature.params` and `.result` are schemas, and `JsonSchema` goes. `WorkflowParamsError.problems` holds problems, or the errors of rules that don't hold                                                | `packages/system/core/src/Workflow.ts`, CORE-009, [core SPEC, section 2](../../packages/system/core/SPEC.md#2-workflow-contract) |
| New: `@tessere/schema` | The engine, the built-in formats and `toJsonSchema`                                                                                                                                                                                                           | A new component package                                                                                                          |
| Manifest format        | `x-tessere.schema: true` marks where a script writes a schema: a child, such as `Params`, or a collection, such as `Schemas`. `keysOf` names the `Params` block, not `Params.schema`. A manifest may declare `formats` (section 5)                            | CORE-016, CORE-018, `packages/system/manifest`                                                                                   |
| DSL                    | Reads schema blocks and checks them (section 7), and puts them in the service model as schemas. `keysOf` reads the new form, and checks literal values. Later, expressions (DSL-094)                                                                          | `packages/system/dsl/src/Validator.ts`, `Values.ts`, `ServiceModelBuilder.ts`, a new section of the DSL SPEC                     |
| Runtime                | The service locator loads the code-based formats of the distribution's manifests, and gives them to the engine                                                                                                                                                | `packages/runtime/src/ServiceLocator.ts`                                                                                         |
| project                | The inline collection `Schemas`, of named schemas, written directly in `Project` (DSL-126)                                                                                                                                                                    | `packages/components/project/manifest.yaml`, `src/index.ts`                                                                      |
| workflow               | `Params` and `Result` are schema blocks, checked by the engine instead of Ajv, and `Params` takes `Rules`. `compileSchema` and `checkValue` go. `workflow.started` and `workflow.completed` leave out `sensitive` values                                      | `packages/components/workflow/manifest.yaml`, `src/Schema.ts`, `src/index.ts`, WF-024                                            |
| agent                  | `Params`, `Result` and `Output` are schema blocks, checked by the engine, and `Params` takes `Rules`. `withoutKeys` takes a schema; `toStructuredOutput` and `toStrict` take the export                                                                       | `packages/components/agent/manifest.yaml`, `src/Agent.ts`, `src/PromptStep.ts`, `src/Schemas.ts`                                 |
| Models                 | They receive the export, through `@tessere/agent`                                                                                                                                                                                                             | `packages/components/model-anthropic/src/index.ts`, `packages/components/model-openai/src/index.ts`                              |
| listener-mcp           | `tools/list` gives the export, without the bound parameters                                                                                                                                                                                                   | `packages/components/listener-mcp/src/Tool.ts`, `manifest.yaml`                                                                  |
| listener-http, project | `keysOf` names `Params`                                                                                                                                                                                                                                       | `manifest.yaml`                                                                                                                  |
| validator-jsonschema   | Kept for now: the OpenAPI listener may need it. Dropped before the first release if it does not                                                                                                                                                               | `packages/components/validator-jsonschema`                                                                                       |
| Examples and docs      | The 28 schemas of section 3, and the comments that mention JSON Schema. The [Reference](../reference.md), the [User Guide](../user-guide.md) and the [Tutorial](../tutorial.md). The accepted proposals stay as they are, since they record what was accepted | `examples/*/index.tess`, `docs/index.tess`, `docs/*.md`                                                                          |
| Tests                  | The tests that parse and run the examples: `packages/tessere/src/example.test.ts` and `Runtime.test.ts`, and the DSL's `Parser.test.ts` and `ParserLoader.test.ts`. Every test that writes a JSON Schema for a script                                         | Across the packages above                                                                                                        |

Schema blocks are part of the DSL, as references and expressions are, rather than components or data children: a manifest only marks where they go. The listeners, the Processor and the expression engines don't change, apart from what section 7 asks of the engines in phase 3. Tessere is before version 1, so scripts that use JSON Schema aren't converted: they change with the examples.

## 11. Alternatives considered

- **JSON Schema restricted to a profile,** as component manifests have (CORE-029), with the DSL checking it. It would keep JSON Schema's spelling and defaults: `required` lists apart from their properties, objects open to any key, and keywords that let other types through. Those are where the mistakes of section 2 come from.
- **The new schemas converted to JSON Schema and checked by Ajv.** One engine less to write, but the DSL has to check defaults and literals itself in any case (DSL-024). There would be two checkers to keep in agreement, and Ajv's problems would still need rewording.
- **Schemas as values,** `properties = { name = { … } }` as today, with the smaller vocabulary. Any text could be a property's name, and the simplest properties could be one line, such as `name = "string"`. But DSL-032 makes every property with two keywords four lines anyway, keys and keywords look alike, and diagnostics and completion get no help from the structure of blocks.
- **Schema blocks as components,** with a type in a manifest for each kind of block. The DSL would check them as it checks any block, but every property would become an instance that the runtime builds, and the rules that keep a schema simple, such as implied types, can't be written in a manifest.
- **Data children that nest,** by relaxing DSL-043. A general change to the structure of scripts for one use, which would still leave the schema's own rules to code.
- **Properties required by default.** A forgotten marker would fail loudly, and more tools would qualify for strict mode. But optional by default is what JSON Schema does and what authors expect, and the export's `required` list is then exactly what the author marks.
- **One `validator` expression** in `Params`, as `Result` has one `resolver`. Less to write, but `false` can only say that the parameters aren't valid, with nothing structured for a client or a model to act on.
- **A fixed form for a rule's error,** such as a required `message`. Every consumer could rely on it, but it would impose a format on the APIs that scripts serve, which their authors design.
- **Enums from data,** such as a list that a workflow returns. See [OQ-36](../../SPEC.md#oq-36-enums-from-data).

## 12. Phases

| Phase                        | Delivers                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The language              | `@tessere/schema`, with the engine, the built-in formats and the export. Schema blocks in the DSL, checked as section 7's first table says. `Params`, `Result` and `Output` in workflows, agents and prompt steps, all at once, so that scripts never have two schema languages. `Rules` in `Params`. Problems as objects. The examples, the docs and the tests rewritten |
| 2. What refers to a schema   | `keysOf` checks literal values and the keys of nested objects. Named schemas, maps and `sensitive`                                                                                                                                                                                                                                                                        |
| 3. Expressions               | The names read from `params`, `workflow` and `agent` checked against their schemas (DSL-094)                                                                                                                                                                                                                                                                              |
| 4. Formats of a distribution | `formats` in manifests, pattern-based and code-based                                                                                                                                                                                                                                                                                                                      |
| Later                        | Tagged unions, with OQ-12. Enums from data, with OQ-36. Exports for the protocols of other listeners                                                                                                                                                                                                                                                                      |

Where these phases go in the [roadmap](../../SPEC.md#8-roadmap) is decided when the proposal is accepted.

## 13. Open questions

The first two are open questions of the specification. The others are details, most with a recommendation, to settle when the proposal is accepted.

- **Enums from data.** See [OQ-36](../../SPEC.md#oq-36-enums-from-data).
- **Tagged unions,** decided together with [OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors).
- **How a schema refers to a named one.** `type = @address`, recommended, reads as "of type address", but needs `type` to take either a type name or a reference, which no attribute does today. A separate attribute, such as `schema = @address`, needs no change to the DSL.
- **The keyword that opens an object.** `additionalProperties = true`, recommended, keeps JSON Schema's name.
- **The keyword that renames a property.** `name`, recommended.
- **Strict mode for tools with optional properties.** As today, recommended: such a tool runs without strict mode. Or the export makes optional properties required and `nullable`, and the agent drops the nulls a model sends before the engine checks them.
- **Defaults from `config`.** Literals only, recommended. A default read from `config` at start would let an environment set it, but `tessere validate` couldn't check it.
- **When defaults apply.** Inside objects that are there, recommended, including objects that a default gives.
- **Values in messages.** Not at run time, recommended, since parameters come from callers.
- **Rule errors over HTTP.** _Decided:_ when a script gives no `bad-request` responder of its own, the 400 presents the errors of the rules that don't hold. How, and what else an error response holds, is left to the design of error handling.
- **Formats.**
  - `date-time` and `time` with an offset, as RFC 3339 requires, recommended.
  - `email` as the HTML specification defines a valid address, recommended, rather than RFC 5321.
  - `uuid` in any version and either case, recommended.
- **`@tessere/validator-jsonschema`,** a placeholder. _Decided:_ kept for now, since the OpenAPI listener may use it, and dropped before the first release if it does not.

## 14. Accepting the proposal

If the proposal is accepted:

- The language and the engine become requirements of `@tessere/schema`'s SPEC, under a new prefix, `SCH-`. How the DSL reads and checks schema blocks becomes a new section of the [DSL SPEC](../../packages/system/dsl/SPEC.md), from DSL-115 on. A new requirement of the [workflow SPEC](../../packages/components/workflow/SPEC.md), from WF-045 on, gives `Params` its `Rules`. They get their ids then, since ids are never reused.
- These requirements change:
  - WF-002 and WF-008: the parameters and the result are declared as Tessere schemas, not JSON Schema 2020-12.
  - WF-024: `sensitive` marks a value.
  - WF-043: the result of a halt step is checked against the `Result`.
  - DSL-006, DSL-063 and DSL-094.
  - AGT-002, AGT-010, AGT-011 and AGT-030.
  - MDL-004 and LMCP-002: the providers and MCP clients get the export.
  - CORE-009: the workflow contract names the schema's types.
  - CORE-016 and CORE-018: `formats`, `x-tessere.schema` and `keysOf`.
- The diagnostics of the DSL SPEC get `DSL_UNKNOWN_PROPERTY`.
- The glossary gets Schema, Property and Format.
- The [Reference](../reference.md) and the [User Guide](../user-guide.md) describe the language, and the [Tutorial](../tutorial.md) uses it.
- The examples and `docs/index.tess` change as section 3 shows.
