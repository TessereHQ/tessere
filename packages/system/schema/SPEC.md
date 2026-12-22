# @tessere/schema specification

This document specifies the schema language of Tessere scripts, what a schema means for the values it accepts, and `@tessere/schema`, the package that checks values against schemas and exports them as JSON Schema. It is part of the Tessere specification: read [section 3.2 of the top-level SPEC.md](../../../SPEC.md#32-workflow) first. How a script writes a schema, and what `tessere validate` checks of it, is in [section 13 of the DSL SPEC](../dsl/SPEC.md#13-schemas). The design is in [the proposal](../../../docs/proposals/schemas.md). Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

## 1. The language

A schema describes the shape of a value: a workflow's or an agent's parameters (WF-002) and result (WF-008), and a prompt step's output (AGT-030). Component manifests keep JSON Schema (CORE-018); this language is for what a script writes.

- **SCH-001** (MUST) A schema MUST be the `Schema` type of `@tessere/core`: plain data, which a library user can also write in code (FW-009). Its type MUST always be given there, also where a script leaves it implied (DSL-118), and a named schema a script refers to MUST be written out in place (DSL-120).
- **SCH-002** (MUST) A schema's `type` MUST be one of `string`, `number`, `integer`, `boolean`, `object`, `array`, `map` and `any`. An `integer` is a number without a fractional part. A `map` is an object whose keys are data, whose values all match its `values` schema. `any` accepts every value, `null` included.
- **SCH-003** (MUST) A value MUST have exactly one schema: the language MUST NOT have combinators, such as `oneOf`, `anyOf`, `allOf`, `not` or `if`. A feature added later MUST keep this, so that each problem is one problem (SCH-030) and the export stays exact (SCH-040).
- **SCH-004** (MUST) A keyword that constrains values MUST apply only to its own type: `minLength`, `maxLength` and `pattern` to strings; `minimum`, `maximum`, `exclusiveMinimum` and `exclusiveMaximum` to numbers and integers; `items`, `minItems`, `maxItems` and `uniqueItems` to arrays; `properties` and `additionalProperties` to objects; `values` to maps; and `enum` to strings and integers. A schema that gives a keyword of another type MUST be refused, rather than let values of other types through.
- **SCH-005** (MUST) Keywords MUST keep the names and meanings JSON Schema gives them, except that a `pattern` MUST match the whole string, as an ECMAScript regular expression with the `u` flag, and lengths MUST count code points. `enum` MUST list strings or integers, all of one type.
- **SCH-006** (MUST) An object MUST accept only the properties it declares, unless it gives `additionalProperties: true`, which accepts other keys, unchecked.
- **SCH-007** (MUST) A property MUST be optional unless it gives `required: true`. A property with a `default` MUST get a copy of the default when it is left out, and MUST NOT also be required. Defaults MUST apply inside objects that are there, including an object that a default gives; the properties of an object that is left out get nothing. A key whose value is undefined MUST count as left out; `null` is a value.
- **SCH-008** (MUST) `null` MUST be accepted only by a schema that gives `nullable: true`, or of type `any`.
- **SCH-009** (MUST) A value that a schema marks `sensitive` MUST be left out of logs and events, as WF-024 asks: a property or a map's value that is sensitive is left out of its object, a list whose items are sensitive is left out as a whole, and a value that is sensitive as a whole is left out of the event's data.
- **SCH-010** (MUST) `title`, `description` and `examples` MUST be optional documentation. Each of `examples` MUST match the schema.

## 2. Formats

- **SCH-020** (MUST) A schema MAY name a format. A format MUST imply its base type, and MUST always be checked. These formats MUST be built in, each for strings:

  | Format         | Accepts                                                         |
  | -------------- | --------------------------------------------------------------- |
  | `date`         | RFC 3339's `full-date`, a date that exists                      |
  | `time`         | RFC 3339's `full-time`, with an offset                          |
  | `date-time`    | RFC 3339's `date-time`, with an offset                          |
  | `duration`     | An ISO 8601 duration, such as `P3DT4H`                          |
  | `email`        | An email address, as the HTML specification defines a valid one |
  | `hostname`     | A host name, RFC 1123                                           |
  | `ipv4`, `ipv6` | An IP address                                                   |
  | `uri`          | An absolute URI, RFC 3986                                       |
  | `uuid`         | A UUID of any version, in upper or lower case                   |

- **SCH-021** (MUST) A distribution MAY add formats, declared under `formats` in the manifests of its component packages (CORE-016): each with its `type`, an optional `description`, and either a `pattern`, as data, or an `export` of the package, a function that takes a value of the base type and says whether it is valid. A format's name MUST be unique in the distribution, and MUST NOT be a built-in format's, nor a word a script writes a type with: `string`, `number`, `integer`, `boolean`, `object`, `array`, `map`, `any` and `list` (DSL-118). The service locator MUST build the distribution's formats when it is created, and give them to components as `$formats` (CORE-020). `tessere validate` MUST check literal values against a pattern-based format, and only the name of one checked in code (CORE-017).

## 3. Checking values

- **SCH-030** (MUST) Checking a value against a schema MUST report every problem, as an object with the `path` of the value, written as an expression reads it, such as `items[2].quantity`, empty for the whole value; a `code`, such as `required`, `type`, `unknown`, `enum`, `format`, `pattern`, or the name of the limit; and a `message`, a sentence that names the path and never shows the value. A value MUST report at most one problem of its own, and the values inside it their own, in the order of the properties and the items, then the keys an object doesn't declare.
- **SCH-031** (MUST) Checking MUST work on a copy, and MUST NOT change a value, apart from applying defaults. The copy MUST be the value as data: at any depth, a value that has a `toJSON` method, such as a `Date`, or a Day.js date that a helper of the distribution's own gives (CORE-051), MUST be checked, and given, as what that method gives, so that a date is its ISO text, which `date-time` accepts, and any other object that isn't a plain one, such as an `Error`, a `RegExp`, a `Map` or a `Set`, as a plain object of its own enumerable properties, as JSON writes it, which for those is `{}`. Binary data, such as a `Buffer`, is the exception, kept as it is, since what its `toJSON` gives isn't what it means. Every value that isn't an object is kept as it is, also where JSON would change it, such as `NaN`, or `undefined` in a list. It MUST NOT convert strings to numbers or booleans: a handler converts what a protocol sends as text (LSN-010).
- **SCH-032** (MUST) One engine MUST check values everywhere: the DSL, when it validates defaults, examples and literal values (DSL-063, DSL-119), and workflows, agents and prompt steps, at run time.
- **SCH-033** (MUST) A path of a parameter, such as a rule's `when` and `path` (WF-045), MUST be written as an expression reads it: names separated by dots, such as `account.number`, with a key that is not a name written in brackets as a JSON string, such as `headers["x-request-id"]`. It MUST go through the properties of objects only, never into a list or a map.

## 4. Exporting to JSON Schema

- **SCH-040** (MUST) A schema MUST be exported as JSON Schema, draft 2020-12, for MCP clients (LMCP-002) and model providers (AGT-010, MDL-004). The export MUST accept exactly the values the schema accepts: it writes out every type, the `required` properties, `additionalProperties: false` for a closed object, `null` for a nullable schema, each pattern wrapped in `^(?:…)$`, and a named schema in place. The one exception is a format checked in code, which JSON Schema can only name; a pattern-based format of the distribution goes with its pattern. `sensitive` is left out.
- **SCH-041** (MUST) A feature MUST join the language only if JSON Schema can express it, so that the export stays exact. Listeners for other protocols that export schemas in their own terms MUST say what they do with a feature their protocol can't express.

## Status

`src/` holds the engine, `checkValue` (SCH-030 to SCH-032), and `toData`, which gives a value as data (SCH-031), for the checks and for workflows, which store every step's value as data (WF-025); the built-in formats and `formatOf`, which makes a format of the distribution from its declaration (SCH-020, SCH-021); `toJsonSchema` (SCH-040); `validateSchema`, which says what is wrong with a schema written in code; `withoutProperties`, for the parameters a tool binds (AGT-011); and `redact` (SCH-009), which leaves out what a schema marks `sensitive`, or, given a mask, shows each such value as the mask, as the debug points of components do with Core's `SENSITIVE_MASK` (WF-024); and `readsSensitive`, which tells whether what an expression reads at a path may be, be inside or hold a value that a schema marks `sensitive`, or, with `any`, for a value that may be a copy, a part that is `any`, so that a value a script names for a span is masked whole (OBS-013), and `tessere validate` warns of it. `calledMask` uses it for a listener's or an app's `traced` maps, which read the result of what a route, a field or a command calls as `workflow` or `agent`: the `Result` of each workflow or agent a block may call, which `callees` collects from its calls' `$target`, masks what it marks `sensitive`, and a callee without a `Result`, or a part of it of type `any`, counts as sensitive when the callee holds anything sensitive, as its signature's `holdsSensitive` says, or else its `Params` or `Result`. The types are in `@tessere/core`. Every requirement is implemented.
