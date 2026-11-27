# Tessere Reference

The details of everything a script author uses: the `tessere` command, the script language, expressions, every block of the Standard Distribution, log records and events, and diagnostics. For an introduction to each topic, see the [User Guide](user-guide.md).

> Tessere is in early development. This reference describes the Standard Distribution as it is today, and marks what is planned as **Not available yet**. Each block's authoritative definition is the `manifest.yaml` of its package, linked from its section.

## Contents

- [The tessere command](#the-tessere-command)
- [Script syntax](#script-syntax)
- [Values](#values)
- [Expressions](#expressions)
- [Schemas](#schemas)
- [Blocks](#blocks)
- [Log records](#log-records)
- [Events](#events)
- [Diagnostics](#diagnostics)

## The tessere command

```
tessere <command> [arguments] [options]
```

| Command    | Arguments                                                         | What it does                                                                                                                                     | Exit code                                                     |
| ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `validate` | `--script`, `-s` `<file>`                                         | Checks the script and the files it imports, and prints each problem                                                                              | 0 if there are no errors, 1 otherwise                         |
| `run`      | `--script`, `-s` `<file>`                                         | Validates the script, starts the service, and runs it until `SIGINT` (Ctrl+C) or `SIGTERM`                                                       | 0 after it stops, 1 if the script has errors or doesn't start |
| `bundle`   | `--script`, `-s` `<file>`, `--target`, `-t` `<file or directory>` | Validates the script and writes it to the target as one file: see [Bundling a script](#bundling-a-script)                                        | 0 if it was written, 1 if the script has errors               |
| `test`     | `--path`, `-p` `<file or directory>`                              | Runs the tests of a path, in its `*.test.tess` files, with mocks in place of the systems their scripts call: see [Running tests](#running-tests) | 0 if every test passes, 1 otherwise                           |

| Command option            | Commands                            | What it does                                                                                                                                                  |
| ------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--root`, `-r` `<dir>`    | `validate`, `run`, `bundle`, `test` | The project root, which the script's imports and files can't leave. By default the script's directory. `test` looks for no script above it                    |
| `--script`, `-s` `<file>` | `test`                              | The script to check every test file against. By default, each is checked against the scripts that hold the file it tests: see [Running tests](#running-tests) |
| `--only` `<ids>`          | `test`                              | Runs only the tests, and the suites of tests, with these ids, separated by commas                                                                             |

| Option            | What it does                                       |
| ----------------- | -------------------------------------------------- |
| `--quiet`, `-q`   | Only show errors                                   |
| `--nocolor`, `-c` | Don't use colors                                   |
| `--version`, `-v` | Shows the name and version of the distribution     |
| `--help`, `-h`    | Shows the commands and options, as no arguments do |

Without arguments, `tessere` shows its commands, and a command without its arguments shows how to use it, such as `tessere test` without `--path`. Results, such as `index.tess is valid`, go to stdout. Problems and progress go to stderr, and so does the service's log when a `ConsoleSink` is set to `stderr`.

When it stops, `tessere run` stops each listener, which stops accepting requests and gives those in progress its `drainTimeout` to finish, and then flushes the logs.

### Bundling a script

`tessere bundle` turns a script of many files into one file, to deploy or to hand on. You never need to bundle a script to run it: `tessere run` runs the files as they are. It follows these rules:

1. **A project has a root.** The project root is a directory that holds every file the script uses. Set it with `--root`; by default it is the script's directory, so a script that keeps everything beside or below it needs no `--root`.
2. **Every path is relative to the file that holds it**: an `import`, and the path of a [file](#files), in any `.tess` file. A path can use `..`, but can't be absolute or leave the project root. `tessere validate` reports one that does, so a script that validates can also be bundled.
3. **The layout is yours.** Within the root, put scripts and data in any directories, at any depth. Nothing depends on a directory's name.
4. **A file's path can be a data URL**, which holds the file's text itself: see [Files](#files).
5. **Bundling writes one file**, and nothing else. The target is that file, or, if it is a directory, or ends with `/`, the directory the file goes in, under the name of the script: `--target dist` writes `dist/index.tess` for `index.tess`. In the bundle:
   - Each `import` is replaced, in its place and indented to it, by the text of the file it names, and so on for the imports in that file, with their comments. A comment before each names the file it came from. A file imported twice is there twice.
   - Each `%file(...)%`, `%json(...)%` and `%yaml(...)%` gets a base64 data URL of its file in place of its path. The data is still read when the service starts, from the bundle.
6. **The bundle stands alone.** It imports and reads no files, so you can validate and run it without `--root`, from anywhere, such as in a container image.
7. **It is the same service.** Only the source locations differ, which name the bundle, so problems found in it point into it; and the paths of files; and the indentation of expressions, which changes only where it can't change their value.
8. **It writes over nothing of yours.** The target's directory is created if needed, and an existing bundle is replaced, but a target that is one of the script's own files is refused.

For a project whose scripts are in `src/` and whose data is in `data/` beside it:

```
tessere bundle --script src/index.tess --root . --target dist

src/index.tess          ┐
src/workflow/*.tess     │  →  dist/index.tess
data/shop.yaml          ┘
```

`src/index.tess` reads `%yaml("../data/shop.yaml")%`, and `dist/index.tess` holds `%yaml("data:application/yaml;base64,…")%`.

### Running tests

`tessere test` runs the test files of `--path`, which it always needs: a directory's, at any depth, outside `node_modules`, such as `.` for the current directory's, or one test file. A path to any other file is refused. A test file `<name>.test.tess` tests `<name>.tess` beside it, and is checked against the scripts that hold that file. Their main files, whose block is `Project`, are looked for in the test file's directory, then in each one above, as far as `--root`, if it is given, until a directory has any. Of these, the scripts are those that import the file, at any depth, or are it. A test file with no such file beside it is checked against every main file of that directory, and one that no script holds isn't run. `--script` names the script for every test file instead.

Each script is checked first, and then each of its test files as part of it, as if its `TestSuite` were a block of the script's `Project`. A script with errors runs no tests: its test files are reported as not run. A test file with errors runs none of its own, and one checked against two scripts runs against each. Each test builds what it uses, with its [mocks](#mocks) in place, every other connector and model replaced by one that refuses every call, and its `env` as the only environment the script's placeholders read; the machine's environment and `.env` aren't read for them. No listener starts. The tests run one after another.

The report goes to stdout: each file, by its suite's `description`, if it gives one, and its path, after it the script it was checked against if there are several, each test with a ✓ or a ✗, and for a test that failed, what it found wrong, with the line of the test file, and the app log of its run. The system log goes to its sinks from `LOG_LEVEL`, `error` if it is not set. The report names each test under the suites that hold it. The blocks of a test file are [TestSuite](#testsuite), [Test](#test), [Expect](#expect), [Check](#check) and [Mocks](#mocks). [Testing Tessere scripts](testing.md) is the guide to writing them.

### Environment

| Name           | What it is                                                                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOG_LEVEL`    | The system log's level, and the app log's until a script sets its own: `trace`, `debug`, `info`, `warn`, `error` or `fatal`, in any case. By default `info`                                                |
| `LOG_FORMAT`   | How the system log is written to stdout, and the app log until a script gives it sinks of its own: `json`, `pretty` or `auto`, as a [ConsoleSink](#consolesink)'s `format`, in any case. By default `auto` |
| Any other name | Read only by a script's `Config`, through `%env(NAME)%` or `%secret(NAME)%`                                                                                                                                |

A file named `.env` in the working directory sets environment variables before the script is read, without replacing those already set. It holds one `NAME=value` per line.

> **Not available yet.** `tessere components`, which lists the blocks a distribution offers; `tessere debug`, `tessere init` and `tessere format`; and reloading a script when it changes.

## Script syntax

A script is a main file, which holds the root block, and the files it imports, each holding one or more blocks. Files are UTF-8 text, and by convention end in `.tess`. The structure of a script is its indentation: the entries of a block are the lines below it, indented by two more spaces.

```text
Project
  title = "Hello"

  HttpListener(api)
    Config
      port = 8080

    Routes
      Route(hello)
        method = "POST"
        path = "/hello"
```

```ebnf
script     = block ;                                 (* the main file *)
imported   = block { block } ;                       (* an imported file *)
block      = header NL [ INDENT { entry } DEDENT ] ;
header     = Name [ "(" [ "@" ] Id ")" ] [ ":" type ] ;
entry      = attribute | object | block | property | import ;
attribute  = Name "=" value NL ;
object     = Name NL [ INDENT ( { pair } | { item } ) DEDENT ] ;   (* an object, or a list of items *)
pair       = Key "=" value NL | Key NL [ INDENT ( { pair } | { item } ) DEDENT ] ;
item       = "- " ( value NL | pair { pair } ) ;
import     = "import" String NL ;

value      = String | Number | Boolean | Null | list | Reference
           | EnvPlaceholder | SecretPlaceholder | FilePlaceholder | Expression ;
list       = "[" [ value { "," value } ] "]" ;
Key        = Id | String ;
```

Properties and their types, written in schema blocks, are in [Schemas](#schemas).

| Terminal            | Form                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `NL`                | The end of a line                                                                            |
| `INDENT`, `DEDENT`  | The start of the lines indented by two more spaces, and of the line indented less after them |
| `Name`              | A letter or `_`, then letters, digits or `_`                                                 |
| `Id`, `Key`         | A `Name` that may also contain `-` after the first character                                 |
| `String`            | `" ... "` or `' ... '`                                                                       |
| `Number`            | Integer, float or exponent, optionally negative, or `0x`, `0b` or `0o` prefixed              |
| `Boolean`           | `true` or `false`                                                                            |
| `Null`              | `null`                                                                                       |
| `Reference`         | `@` followed by an `Id`                                                                      |
| `EnvPlaceholder`    | `%env(` `Id` [ `,` `String` ] `)%`, on one line                                              |
| `SecretPlaceholder` | `%secret(` `Id` `)%`                                                                         |
| `FilePlaceholder`   | `%file(`, `%json(` or `%yaml(`, then `String` `)%`, on one line                              |
| `Expression`        | `{{ ... }}` or `(engine){{ ... }}`, which may span lines                                     |

- **Indentation.** Each entry is on a line of its own. The entries of a block, an object or a list are the lines below it, indented by exactly two more spaces, and the first line indented less ends them. A line indented by an odd number of spaces, with a tab, or more than one level deeper than the entries it belongs to, is an error that says how far it should be. Blank lines and lines that hold only a comment don't count, however they are indented. There are no braces: a `{` or `}` outside an expression is an error.
- **Names.** A name that starts with a capital letter is a block: its type, a child or a collection, which are written alike, as a name with entries below it. One that starts with a lower-case letter or `_` is an attribute: with its value after `=`, on the same line, or alone on its line, with an object or a list below it.
- **Objects and lists.** An object is its name alone on a line, with `key = value` entries below it; a nested object is a key alone, with its own entries below it. A list of values is written in brackets, `["a", "b"]`, or as items below its name, each starting with `- `. An item that is an object has its first entry after the dash, and its others aligned with that first one. A name with nothing below it is an empty object.
- **Spanning lines.** An expression, a list in brackets and a block comment can span lines, and the lines inside them can be indented in any way, so that JavaScript, Mustache and CoffeeScript keep their own layout.
- **Commas** separate the items of a list in brackets, and only those. A comma must be followed by another item, so a trailing comma is an error.
- **Comments.** `// ...` to the end of a line, and `/* ... */`, may appear between any tokens.
- **Reserved words.** `true`, `false` and `null` can't be used as names, ids or keys, and `import` can't be used as a name.
- **Quoted keys.** A key in an object, and the name of a property, can be quoted to hold any other text, such as `"@timestamp"` or `"application/json"`. A quoted key can't contain an expression. The key `"$__value__"` is reserved.
- **Imports.** `import "path"` inserts the blocks of another file where it stands, at the level of the entries it brings in, such as below a collection's name or in `Project`. The imported file's blocks start at its first column. The path is relative to the importing file. A file can't be imported in a cycle.

## Values

| Value       | Form                                                      | Allowed                                                      |
| ----------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| String      | `"text"` or `'text'`                                      | Everywhere                                                   |
| Number      | `8080`, `-1.5`, `1e3`, `0x1F`, `30_000`                   | Everywhere                                                   |
| Boolean     | `true`, `false`                                           | Everywhere                                                   |
| Null        | `null`                                                    | Everywhere                                                   |
| List        | `[value, value]`, or `- value` items below its name       | Everywhere                                                   |
| Object      | Its name alone, with one `key = value` below it per line  | Everywhere                                                   |
| Reference   | `@id`                                                     | Where an attribute takes one, such as a handler's `workflow` |
| Placeholder | `%env(NAME)%`, `%env(NAME, "default")%`, `%secret(NAME)%` | Only in the project's `Config`                               |
| File        | `%file("path")%`, `%json("path")%`, `%yaml("path")%`      | Where a literal is, with the exceptions in [Files](#files)   |
| Expression  | `{{ ... }}`, `(mus){{ ... }}`                             | Where an attribute takes one ([Blocks](#blocks) says which)  |
| Template    | `"text {{ ... }} text"`                                   | Where an expression is allowed                               |

Whether a value has the type an attribute expects is checked when you validate, and again when the service starts, for values that are only known then. When the service starts, a string where a number, an integer or a boolean is expected is converted if it is written exactly as JSON writes one: `"8080"` becomes `8080` and `"true"` becomes `true`, but `" 8080"`, `"0x1F"`, `"01"` and `"yes"` stay strings, and fail.

A number can group its digits with underscores, as in JavaScript: `30_000` is the same as `30000`. An underscore can only stand between two digits, so `30_`, `30__000` and `1_.5` are errors. Only numbers written in a script take underscores: a value from `%env(...)%` such as `"30_000"` stays a string.

Every amount of time is in milliseconds: a setting such as `timeout = 30_000` waits 30 seconds, and the `duration` of an event is in milliseconds too.

### Placeholders

| Placeholder              | Gives                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `%env(NAME)%`            | The environment variable `NAME`. The service doesn't start if it isn't set            |
| `%env(NAME, "default")%` | The variable, or the default, a string, if it isn't set. An empty variable is a value |
| `%secret(NAME)%`         | A secret: for now, the environment variable `NAME`. It can't have a default           |

Placeholders are read when the service starts. A placeholder is a whole value, never part of a string. To build a string from one, read it from another key with a template: `auth = "Bearer {{ config.api_token }}"`.

> **Not available yet.** Secrets from mounted files or secrets managers.

### Files

A file of the project gives a value, read when the service starts:

| Value            | Gives                                                                   |
| ---------------- | ----------------------------------------------------------------------- |
| `%file("path")%` | The text of the file, as UTF-8                                          |
| `%json("path")%` | The data the file holds, as JSON                                        |
| `%yaml("path")%` | The data the file holds, as one YAML 1.2 document, such as `rates.yaml` |

```text
Responder(page)
  headers
    "content-type" = "text/html; charset=utf-8"
  body = %file("chat.html")%
```

The files belong to the project, unlike its environment, so a file can be read anywhere a literal can be written, including inside a list or an object, and in `Config`. The exceptions are values that must be known when you validate, and references:

- a schema's keywords, and a rule's `when` and `path`;
- names of events, such as a `Stream`'s `events`;
- a log step's `level` and `message`;
- an attribute that takes a reference, such as an agent's `model`.

An expression can't read a file. To use one in an expression, read it into `Config`, and the expression reads `config.<key>`.

The path is a string, relative to the directory of the script that reads it, and can't be absolute or leave the [project root](#bundling-a-script), by default the directory of the main script: such a path is `DSL_INVALID_VALUE`.

The path can also be a [data URL](https://www.rfc-editor.org/rfc/rfc2397), which holds the file's text, base64 if it says `;base64` and percent-encoded otherwise: `%yaml("data:application/yaml;base64,cmF0ZTogMwo=")%` reads as a file that holds `rate: 3` would. Its media type is only a label: the placeholder says how the text is read. `tessere bundle` writes files this way. A data URL that can't be decoded is `DSL_INVALID_VALUE`. `tessere validate` reports a file that can't be read as `DSL_FILE_NOT_FOUND`, and a file that isn't valid JSON or YAML as `DSL_INVALID_FILE`. YAML is read with its core schema: `no` is a string, and a duplicate key, a second document or a YAML 1.1 tag such as `!!binary` is an error. The data is checked against what the attribute takes when the service starts, as any value is then.

### References

`@id` refers to one of the project's definitions, the blocks written directly in [`Project`](#project), by its id. Each attribute that takes a reference says what it must point to:

| Attribute                                                                                                                                                              | Points to                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `Handler.workflow`                                                                                                                                                     | A [Workflow](#workflow)                                                                        |
| `ConnectorStep.connector`                                                                                                                                              | A connector, such as an [HttpConnector](#httpconnector)                                        |
| `options.query` of a step whose connector is a [PostgresConnector](#postgresconnector), a [MysqlConnector](#mysqlconnector) or a [MongodbConnector](#mongodbconnector) | A [Query](#query) of that connector, or [a MongodbConnector's](#queries-of-a-mongodbconnector) |
| A schema's `type`                                                                                                                                                      | A [named schema](#named-schemas), `Schema(name)`                                               |

A reference gives the block itself: every reference to a block, and the block, are the same instance.

A reference to a query is looked for only among the `Queries` of the step's own connector, not among the project's definitions or another connector's queries. A query of another connector, even with the same id, is `DSL_UNRESOLVED_REFERENCE`, which lists the connector's queries.

## Expressions

| Engine     | Indicator         | Gives     |
| ---------- | ----------------- | --------- |
| JavaScript | `js`, the default | Any value |
| Mustache   | `mus`             | A string  |

`{{ ... }}` uses the default engine, and `(mus){{ ... }}` selects Mustache. A template, a string with expressions in it, always uses the default engine and gives a string. To write `{{` in a string without starting an expression, write `\{{`.

### When expressions are evaluated

| Timing          | Evaluated                                                  | Examples                                                                    |
| --------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| **At start**    | Once, when the service starts, before the block is created | `Config`, `HttpListener`'s `Config`, `HttpConnector`'s `Config`, `logLevel` |
| **Per request** | By the listener, for each request                          | `Handler.params`, `HttpResponder`'s `condition`, `headers` and `body`       |
| **Per run**     | By a `ScheduleListener`, each time a schedule is due       | Its `Session`, the `params` of a schedule's call                            |
| **Per step**    | By the workflow, each time the step runs                   | `DataStep.resolver`, a step's `condition`, `ConnectorStep.options`          |

The project's `Config` is evaluated first, from top to bottom, so that every other expression can read `config`.

### Names in scope

| Where                                              | Names                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------- |
| The project's `Config`                             | `config`, with the keys above                                                   |
| Other values evaluated at start                    | `config`                                                                        |
| A listener's `Session`                             | `config`, `request`                                                             |
| A listener's `Handlers`, `Responders` and `Routes` | `config`, `request`, `session`, `workflow`, `vars`                              |
| The `Responder` of a [Validator](#validator)       | `config`, `request`, `session`, `workflow`, `vars`, `errors`                    |
| A `ScheduleListener`'s `Session`                   | `config`, `schedule`                                                            |
| A `ScheduleListener`'s `Schedules`                 | `config`, `schedule`, `session`                                                 |
| A `FilesystemListener`'s `Session`                 | `config`, `file`                                                                |
| A `FilesystemListener`'s `Watchers`                | `config`, `file`, `session`                                                     |
| A workflow's `Steps` and `Result`                  | `config`, `params`, `state`                                                     |
| The `Rules` of a workflow's or an agent's `Params` | `config`, `params`                                                              |
| The `Logger`'s `layout`                            | `config`, `log`, `session`, `workflow`, `vars`                                  |
| A test file's `TestSuite`                          | `config`, `fixtures`, and the names its entries add, such as a mock's `request` |

| Name       | What it is                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------- |
| `config`   | The project's `Config`: every key, by name                                                  |
| `request`  | The incoming request ([Route](#route) describes an HTTP request)                            |
| `schedule` | The schedule that is due, and when ([ScheduleListener](#schedulelistener))                  |
| `file`     | The file that changed, and how ([FilesystemListener](#filesystemlistener))                  |
| `session`  | The request's session: its `id`, and what the listener's `Session` gave                     |
| `workflow` | The result of the last workflow a handler ran; undefined before the first                   |
| `vars`     | What handlers stored with `store`                                                           |
| `errors`   | What a [Validator](#validator) found wrong with the request, for its responder              |
| `params`   | The workflow's parameters, with defaults applied                                            |
| `state`    | The value of each step that has run so far, under the step's id                             |
| `log`      | The log record being written, with `log.workflow`, the workflow and step it belongs to      |
| `fixtures` | A test's [fixtures](testing.md#fixtures): those of its file, its suites and itself, by name |

The names are read-only. Using a name that isn't in scope is a `DSL_UNKNOWN_NAME` error, and reading a key of `config` that isn't defined is a `DSL_UNKNOWN_CONFIG_KEY` error.

### JavaScript

An expression is a single JavaScript expression, whose result is its value, or a body of statements, whose `return` gives the value. A body that doesn't return gives `undefined`, and is reported as a warning.

```text
total = {{ params.items.length * 2 }}

adults = {{
  const adults = params.users.filter((user) => user.age >= 18)
  return util.lodash.groupBy(adults, "country")
}}
```

The source is read as one expression if it can be, and as a body of statements otherwise, so an object literal can be written on its own: `{{ { accepted: true } }}`.

What an expression can use:

- The names in scope, read-only.
- `Math`, `JSON`, `Number`, `String`, `Boolean`, `parseInt` and `parseFloat`, and `Object` and `Array` with their data helpers, such as `Object.keys`.
- `util.lodash`: [lodash](https://lodash.com), without the functions that compile strings to code, run later or differ between runs.
- `util.jsonpath(data, path)`: a [JSONPath](https://www.npmjs.com/package/jsonpath-plus) query, which returns a list of matches.
- `util.date(value)`: a [Day.js](https://day.js.org) date in UTC. It needs a value, because the current time would differ between runs.
- `util.base64.encode(text)` and `util.base64.decode(text)`: Base64 for strings.
- `util.uuid()`: a random UUID.

What an expression can't use: `function`, `class`, `new`, `this`, `async`, `import`, `delete`, loops other than `for...of` and `for...in`, and any name that isn't in scope, such as `process` or `eval`. It can only assign to its own local variables. The properties `constructor`, `prototype` and `__proto__` are refused, also when the key is only known when the expression runs.

An expression in a workflow's `Steps` or `Result` must give the same result for the same input, since a durable workflow replays it, so `util.uuid()` is an error there. It is allowed everywhere else, such as in `Config` or a listener's `Session`.

These limits guard against mistakes. They are not a security boundary: scripts are written by the people who run the service.

### Mustache

```text
body = (mus){{
  <ul>
    {{#params.users}}<li>{{name}}</li>{{/params.users}}
  </ul>
}}
```

A Mustache template always gives a string. `{{name}}` escapes HTML, which suits HTML and XML; `{{{name}}}` doesn't escape. Partials are not supported, and the properties `constructor`, `prototype` and `__proto__` are refused. Only the names at the top level of a template are checked against the names in scope, since a tag inside a section can read the section's value.

## Schemas

A schema describes the shape of a value: a workflow's or an agent's parameters, in `Params`, and result, in `Result`, and the value a step stores, in its own `Result`. Each of these blocks is a schema itself. Tessere checks values against it, and gives MCP clients and models its JSON Schema. [Specification](../packages/components/schema/SPEC.md)

```text
Params
  weight: number
    exclusiveMinimum = 0
    description = "The parcel's weight in kilograms"
  country: "NL" | "DE" | "FR"
  express: boolean = false
```

### Types

| Written as             | Accepts                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| `string`               | A string                                                           |
| `number`               | A number                                                           |
| `integer`              | A number without a fractional part                                 |
| `boolean`              | `true` or `false`                                                  |
| `object`               | An object, which takes any keys with `additionalProperties = true` |
| `any`                  | Any value, unchecked                                               |
| `email`, `date`, ...   | A string in that [format](#formats)                                |
| `"NL" \| "DE" \| "FR"` | One of those values, all strings or all integers                   |
| `@name`                | What the [named schema](#named-schemas) `name` accepts             |
| `[string]`, `[@line]`  | A list whose items are of that type                                |
| `map(number)`          | An object whose keys are data, and whose values are of that type   |

A type is written after the colon of a property, or of a schema block, as in `Params: string`. Where the lines below give it, it is left out: properties make an object, and a `- ` item a list. `|` lists values only: `string | integer` is an error, since a value has one type. A keyword of another type, such as `maxLength` on a number, is an error; an integer is a number. `null` is accepted only with `nullable = true`, or by `any`.

### Keywords

| Keyword                                | For     | Meaning                                                                                  |
| -------------------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `minLength`, `maxLength`               | Strings | The length in characters, counted as code points                                         |
| `pattern`                              | Strings | A JavaScript regular expression, with the `u` flag, that the **whole** string must match |
| `minimum`, `maximum`                   | Numbers | Bounds the value may equal                                                               |
| `exclusiveMinimum`, `exclusiveMaximum` | Numbers | Bounds the value must not equal                                                          |
| `minItems`, `maxItems`                 | Lists   | How many items there may be                                                              |
| `uniqueItems`                          | Lists   | `true`: no two items are equal                                                           |
| `additionalProperties`                 | Objects | `true`: keys the object doesn't declare are accepted, unchecked                          |
| `nullable`                             | Any     | `true`: `null` is accepted too                                                           |
| `sensitive`                            | Any     | `true`: the value holds a secret or personal data, and is left out of logs and events    |
| `description`, `title`                 | Any     | Documentation, for people, models and MCP clients                                        |
| `examples`                             | Any     | A list of example values, each of which must match the schema                            |

Keywords are written on the lines below the property or the block they belong to, as plain data: an expression, a placeholder or a reference is an error.

### Properties, lists and maps

- **A property** is its name, a colon and its type, as `weight: number`, with its keywords below it. It must be given unless a `?` follows its name, as in `note?: string`, or it has a default, written after its type, as in `express: boolean = false`. Writing both is an error, since the default makes it optional already.
- **A property's name** has the form of a key, or is quoted for any other text, as in `"@type": string`. Names are unique in their object, and keep their order. Expressions read them as `params.weight`, or `params["x-request-id"]` for a name with `-`.
- **An object** accepts only the properties it declares, unless it says `additionalProperties = true`.
- **A default** applies when a property is left out, inside objects that are there. It is a literal value, on the line of its property, and must match the property's schema.
- **A list's items** have the schema of the `- ` item below it: a type with its keywords below it, or the properties of an object, the first after the dash. The list's own keywords are written beside its item, and a list has one item. `[T]` is the one-line form of a list whose items are a type word or a named schema.
- **A map's values** have the type of `map(T)`. Values that need keywords are written as a `Values` entry below a `map`, as `Values: number` with its keywords below it. Below any other type, `Values: number` declares a property named `Values`.

```text
tags:
  uniqueItems = true
  - string
    minLength = 1
lines:
  - sku: string
    quantity: integer
      minimum = 1
skus?: [string]
rates?: map(number)
limits?: map
  Values: number
    minimum = 0
```

### Named schemas

A shape several workflows or agents share is written once, directly in `Project`, and referred to as a type, `@name`:

```text
Schema(address)
  city: string

Workflow(ship)
  Params
    to: @address
```

A schema that refers to a named one can add only `title`, `description`, `examples`, `nullable` and `sensitive`, and as a property a `?` and a default. Named schemas can't refer to each other in a cycle. Their ids are unique across the project, whatever the kind of definition, and named schemas can live in a file of their own, imported into `Project`: `import "./schemas.tess"`.

### Formats

| Format         | Accepts                                                             |
| -------------- | ------------------------------------------------------------------- |
| `date`         | A date, as RFC 3339 writes it, such as `2026-11-19`                 |
| `time`         | A time with an offset, such as `09:30:00Z`                          |
| `date-time`    | A date and time with an offset, such as `2026-11-19T09:30:00+01:00` |
| `duration`     | An ISO 8601 duration, such as `P3DT4H`                              |
| `email`        | An email address, as the HTML specification defines a valid one     |
| `hostname`     | A host name                                                         |
| `ipv4`, `ipv6` | An IP address                                                       |
| `uri`          | An absolute URI                                                     |
| `uuid`         | A UUID of any version, in upper or lower case                       |

Each is for strings, and always checked. A distribution can add formats of its own, declared in a component's manifest. A value stays as it is: a `date-time` is a string in `params`, not a date.

### Rules

A workflow's or an agent's `Params` can give `Rules`, for what a schema can't state, such as a quantity that must be a multiple of 24.

| Entry       | Value                                                                                                       | Required |
| ----------- | ----------------------------------------------------------------------------------------------------------- | -------- |
| `condition` | What must hold, an expression that reads `config` and `params`                                              | Yes      |
| `error`     | An object of plain values, whose attributes are the script's own                                            | Yes      |
| `when`      | The path of a parameter, or a list of them, that must be given, present and not `null`, for the rule to run |          |
| `path`      | The path of the parameter the rule is about, reported with its error                                        |          |

```text
Rules
  Rule(australian-number)
    when = "account"
    path = "account.number"
    condition = {{ params.account.country !== "AU" || params.account.number.startsWith("61") }}
    error
      code = "INVALID_ACCOUNT_NUMBER"
      message = "The number of an Australian account must start with 61"
```

A path is written as an expression reads it, such as `account.number`, or `headers["x-request-id"]` for a name with `-`, through the properties of objects. `tessere validate` checks that each names a parameter, and warns about a `when` that names one always given, required or with a default.

Rules run once the parameters match the schema, with its defaults applied. Each rule whose condition doesn't hold is reported as `{ "rule", "path", "error" }`: its name, its `path` if it gives one, and its error. The parameters are then rejected, as parameters of the wrong shape are. A condition that can't be evaluated is a mistake in the script, and the workflow fails.

### Problems

A value that doesn't match its schema gives a problem for each value that is wrong: its `path`, as an expression reads it, such as `items[2].quantity`; a `code`, such as `required`, `type`, `unknown`, `enum`, `format` or the name of a limit; and a `message`, such as `items[2].quantity must be at least 1`. A message never shows the value. Parameters that are rejected give the problems, or the errors of the rules that don't hold, to the log, to MCP clients and to models.

Strings aren't converted: a handler converts what a protocol sends as text, as in `page = {{ Number(request.query.page) }}`.

### JSON Schema

MCP clients and models get a workflow's `Params` and `Result` as JSON Schema, which accepts exactly what the schema does: every type written out, the `required` properties listed, closed objects with `additionalProperties: false`, and each pattern wrapped in `^(?:…)$`. A format checked in code is only named, and rules aren't part of it: describe them in a `description`, which callers read.

## Blocks

Each section below describes one block: the package that provides it, where it goes, whether it takes an id, and its entries.

In the tables, **Expression** says whether a value can be an expression, and when it is evaluated: at start, per request or per step. A dash means it must be written as a plain value.

| Block                                       | Package                                                   | Goes in                                                      |
| ------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| [Project](#project)                         | `@tessere/project`                                        | The root of the script                                       |
| [Config](#config)                           | `@tessere/config`                                         | `Project`                                                    |
| [Logger](#logger)                           | `@tessere/logger`                                         | `Project`                                                    |
| [ConsoleSink](#consolesink)                 | `@tessere/sink-console`                                   | `Logger.Sinks`                                               |
| [HttpListener](#httplistener)               | `@tessere/listener-http`                                  | `Project`                                                    |
| [Route](#route)                             | `@tessere/listener-http`                                  | `HttpListener.Routes`                                        |
| [Handler](#handler)                         | `@tessere/listener-http`                                  | `HttpListener.Handlers`, `Route.Handlers`                    |
| [Validator](#validator)                     | `@tessere/listener-http`                                  | `HttpListener.Validators`, `Handler.Validators`              |
| [Responder](#responder)                     | `@tessere/listener-http`                                  | `HttpListener.Responders`, `Handler.Responders`, `Validator` |
| [OpenApiListener](#openapilistener)         | `@tessere/listener-openapi`                               | `Project`                                                    |
| [HttpConnector](#httpconnector)             | `@tessere/connector-http`                                 | `Project`                                                    |
| [OpenApiConnector](#openapiconnector)       | `@tessere/connector-openapi`                              | `Project`                                                    |
| [McpConnector](#mcpconnector)               | `@tessere/connector-mcp`                                  | `Project`                                                    |
| [FilesystemConnector](#filesystemconnector) | `@tessere/connector-filesystem`                           | `Project`                                                    |
| [PostgresConnector](#postgresconnector)     | `@tessere/connector-postgres`                             | `Project`                                                    |
| [MysqlConnector](#mysqlconnector)           | `@tessere/connector-mysql`                                | `Project`                                                    |
| [Query](#query)                             | `@tessere/connector-postgres`, `@tessere/connector-mysql` | `PostgresConnector.Queries`, `MysqlConnector.Queries`        |
| [MongodbConnector](#mongodbconnector)       | `@tessere/connector-mongodb`                              | `Project`                                                    |
| [Query](#queries-of-a-mongodbconnector)     | `@tessere/connector-mongodb`                              | `MongodbConnector.Queries`                                   |
| [Workflow](#workflow)                       | `@tessere/workflow`                                       | `Project`                                                    |
| [DataStep](#datastep)                       | `@tessere/workflow`                                       | `Workflow.Steps`                                             |
| [HaltStep](#haltstep)                       | `@tessere/workflow`                                       | `Workflow.Steps`                                             |
| [AssertStep](#assertstep)                   | `@tessere/workflow`                                       | `Workflow.Steps`                                             |
| [DelayStep](#delaystep)                     | `@tessere/workflow`                                       | `Workflow.Steps`                                             |
| [BundleStep](#bundlestep)                   | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`                         |
| [ConnectorStep](#connectorstep)             | `@tessere/workflow`                                       | `Workflow.Steps`                                             |
| [LogStep](#logstep)                         | `@tessere/workflow`                                       | `Workflow.Steps`                                             |
| [WorkflowStep](#workflowstep)               | `@tessere/workflow`                                       | `Workflow.Steps`                                             |
| [AnthropicModel](#anthropicmodel)           | `@tessere/model-anthropic`                                | `Project`                                                    |
| [OpenAIModel](#openaimodel)                 | `@tessere/model-openai`                                   | `Project`                                                    |
| [BedrockModel](#bedrockmodel)               | `@tessere/model-bedrock`                                  | `Project`                                                    |
| [Agent](#agent)                             | `@tessere/agent`                                          | `Project`                                                    |
| [AgentStep](#agentstep)                     | `@tessere/agent`                                          | `Workflow.Steps`                                             |
| [PromptStep](#promptstep)                   | `@tessere/agent`                                          | `Workflow.Steps`                                             |
| [McpListener](#mcplistener)                 | `@tessere/listener-mcp`                                   | `Project`                                                    |
| [ScheduleListener](#schedulelistener)       | `@tessere/listener-schedule`                              | `Project`                                                    |
| [Schedule](#schedule)                       | `@tessere/listener-schedule`                              | `ScheduleListener.Schedules`                                 |
| [FilesystemListener](#filesystemlistener)   | `@tessere/listener-filesystem`                            | `Project`                                                    |
| [Watcher](#watcher)                         | `@tessere/listener-filesystem`                            | `FilesystemListener.Watchers`                                |

### Project

The root block of every script. It holds the service's configuration, its app log, and its **definitions**: its models, connectors, listeners, agents, workflows and named schemas. It takes no id. [Manifest](../packages/components/project/manifest.yaml)

| Attribute     | Value                                                                      | Required | Expression |
| ------------- | -------------------------------------------------------------------------- | -------- | ---------- |
| `title`       | String                                                                     | Yes      | —          |
| `description` | String                                                                     |          | —          |
| `version`     | String                                                                     |          | —          |
| `authors`     | List of objects, each with `name`, required, and `email`, an email address |          | —          |
| `license`     | String                                                                     |          | —          |

| Block          | What it is                                                                                                                                     | Required          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `Config`       | The project's [Config](#config)                                                                                                                |                   |
| `Logger`       | The app log's settings, a [Logger](#logger)                                                                                                    |                   |
| A model        | [AnthropicModel](#anthropicmodel), [OpenAIModel](#openaimodel) or [BedrockModel](#bedrockmodel)                                                |                   |
| A connector    | [HttpConnector](#httpconnector), [McpConnector](#mcpconnector) or [FilesystemConnector](#filesystemconnector)                                  |                   |
| A listener     | [HttpListener](#httplistener), [McpListener](#mcplistener), [ScheduleListener](#schedulelistener) or [FilesystemListener](#filesystemlistener) | Yes, at least one |
| An agent       | [Agent](#agent)                                                                                                                                |                   |
| A workflow     | [Workflow](#workflow)                                                                                                                          |                   |
| A named schema | `Schema(name)` ([Named schemas](#named-schemas))                                                                                               |                   |

`Config` and `Logger` are written at most once. The definitions are written directly in `Project`, as many as the project needs and in any order, each with an id that is unique across the project, whatever its kind. Models, connectors, agents, workflows and named schemas are referred to by their id, from anywhere in the script.

### Config

The project's configuration: the values the service depends on, under keys you choose. It is the only block where `%env(...)%` and `%secret(...)%` are allowed, and it takes no id. [Manifest](../packages/components/config/manifest.yaml)

```text
Config
  port = %env(PORT, "8080")%
  api_token = %secret(API_TOKEN)%
  region = "eu-west-1"
  auth = "Bearer {{ config.api_token }}"
```

Each attribute is a key, named like any attribute. Its value can be plain data, a placeholder, a [file](#files), or an expression or template evaluated at start, which reads `config` with the keys above it. The keys are evaluated once, from top to bottom. Every expression in the script can read them as `config.<key>`.

### Logger

The app log's settings: from which level it is written, and where to. Without this block, or for what it leaves out, the app log goes with the system log. It takes no id. [Manifest](../packages/components/logger/manifest.yaml)

| Attribute | Value                                                             | Default                | Expression |
| --------- | ----------------------------------------------------------------- | ---------------------- | ---------- |
| `level`   | `trace`, `debug`, `info`, `warn`, `error` or `fatal`, in any case | The system log's level | At start   |
| `layout`  | An object: what a sink writes for each record                     |                        | Per record |

| Entry   | Holds                                          | Default                |
| ------- | ---------------------------------------------- | ---------------------- |
| `Sinks` | Log sinks, such as [ConsoleSink](#consolesink) | The system log's sinks |

An empty `level`, such as from an environment variable that is set but empty, also keeps the system log's level.

> **Not available yet.** `layout`. A script whose `Logger` gives one doesn't start.

### ConsoleSink

Writes log records to standard output or standard error. It takes no id. [Manifest](../packages/components/sink-console/manifest.yaml)

| Attribute     | Value                      | Default  | Expression |
| ------------- | -------------------------- | -------- | ---------- |
| `description` | String                     |          | —          |
| `enabled`     | Boolean                    | `true`   | At start   |
| `output`      | `stdout` or `stderr`       | `stdout` | —          |
| `format`      | `json`, `pretty` or `auto` | `auto`   | —          |
| `color`       | Boolean                    | `true`   | At start   |

`json` writes each record as one JSON object, on a line of its own ([Log records](#log-records)). `pretty` writes a line for reading in a terminal: the time, the level, the stream and the message; where the record comes from, with the names a layout reads, such as `workflow.stepId`; and the event, as JSON:

```
2026-11-11T09:30:12.418Z DEBUG app    The step completed (component=greet session.id=495c… workflow.id=greet workflow.stepId=text) {"name":"step.completed",…}
```

`auto` writes `pretty` lines when the output is a terminal, and `json` when it goes to a file, a pipe or a container's log, so the same script reads well in development and gives a log collector data in production. A container run with a terminal attached, as by `docker run -t`, counts as a terminal: set `format = "json"` there, or `LOG_FORMAT=json` for the system log.

In a terminal that can show color, `pretty` lines are in color: the level by its severity (`DEBUG` blue, `INFO` green, `WARN` yellow, `ERROR` red, `FATAL` white on red), the message in the terminal's own color, where the record comes from in cyan, and the time, the stream, the event and `TRACE` dimmed. When the output goes to a file or a pipe, the lines are plain text. `color = false` always writes plain text. `json` lines are never in color, since they are data for other programs.

`enabled = false` turns the sink off, such as `enabled = {{ config.env !== "prod" }}`.

### HttpListener

Receives HTTP requests and routes them to workflows. It takes an id. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry        | Holds                                                                                                                          | Required          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| `Session`    | The attributes of each request's session, below, per request                                                                   | No                |
| `Config`     | The listener's settings, below                                                                                                 | Yes               |
| `Handlers`   | Reusable [Handler](#handler) blocks, each with an id, which run where a route refers to them                                   | No                |
| `Validators` | Reusable [Validator](#validator) blocks, each with an id, which check a request where a handler refers to them                 | No                |
| `Responders` | [Responder](#responder) blocks, each with an id, which replace a response the listener sends itself, or are reused in handlers | No                |
| `Routes`     | [Route](#route) blocks                                                                                                         | Yes, at least one |

`Config`:

| Attribute      | Value                                                                                       | Required | Default   | Expression |
| -------------- | ------------------------------------------------------------------------------------------- | -------- | --------- | ---------- |
| `port`         | Integer, 1 to 65535                                                                         | Yes      |           | At start   |
| `host`         | The address to listen on                                                                    |          | `0.0.0.0` | At start   |
| `drainTimeout` | Milliseconds that requests in progress get to finish when the service stops, 0 or more      |          | `10000`   | At start   |
| `keepAlive`    | Milliseconds without an event after which a stream sends a comment, so proxies keep it open |          | `15000`   | At start   |

A request that matches a route runs its handlers in order. Each first checks the request with its validators, if it has any, the first of which that the request doesn't pass answers it. Then it maps the request to its workflow's parameters, the workflow runs, and the first of the handler's responders whose condition holds sends the response; when none does, the next handler runs. The listener answers some requests itself, with a body such as `{ "message": "Not Found" }`, and puts the details in the log, never in the response:

| Status | When                                                                                                                  |
| ------ | --------------------------------------------------------------------------------------------------------------------- |
| 404    | No route matches the request                                                                                          |
| 405    | A route matches the path with another method; the `Allow` header lists the methods it takes                           |
| 400    | The body isn't valid JSON, a handler's `params` can't be evaluated, or the workflow rejects them                      |
| 500    | A workflow or a `store` fails, a responder fails, a validator's `condition` can't be evaluated, or no handler answers |

A responder in the listener's `Responders` whose id is that of one of these responses replaces it: `bad-request`, `not-found`, `method-not-allowed`, `payload-too-large`, `unsupported-media-type` or `internal-server-error`. Without a `statusCode` of its own, it keeps the response's status.

Each request ends in exactly one of the events `request.completed`, `request.unmatched`, `request.malformed`, `request.rejected` or `request.failed`, or `request.cancelled` for a stream whose client went away ([Events](#httplistener-events)).

Each request is handled in an execution of its own, whose session ties together its log records ([Log records](#log-records)), including a request that matches no route. Tessere gives the session only its `id`. The `Session` block adds values of your own, taken from the request, which every record of the request holds in its `session`, beside the `id`, such as the id it came in with:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
    tenant = {{ request.headers["x-tenant-id"] }}
  // ...
```

An attribute whose value is undefined, such as a header the request doesn't have, is left out. An attribute can't be named `id`, which is Tessere's. If `Session` fails, or doesn't give an object, the request is still handled, in a session with only its `id`, and the listener reports `session.unmapped`. Workflows can't read the session: pass what a workflow needs through the handler's `params`.

### Route

One route of an [HttpListener](#httplistener): which requests it matches, and the handlers that answer them. Only valid inside an `HttpListener`. It takes an id. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute | Value                                                                             | Required |
| --------- | --------------------------------------------------------------------------------- | -------- |
| `method`  | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`                                         | Yes      |
| `path`    | Starts with `/`. Path parameters are written in braces, as in `/orders/{orderId}` | Yes      |

| Entry      | Holds                                                                                             | Required          |
| ---------- | ------------------------------------------------------------------------------------------------- | ----------------- |
| `Handlers` | [Handler](#handler) blocks, run in order; `Handler(@id)` runs the listener's handler with that id | Yes, at least one |

A path parameter matches one segment of the path, or part of one, as in `/files/{name}.{ext}`. The rest of the path is matched as written.

`request`, an HTTP request:

| Field     | What it holds                                                                     |
| --------- | --------------------------------------------------------------------------------- |
| `method`  | The method, such as `"POST"`                                                      |
| `path`    | The path as requested, without the query string                                   |
| `params`  | The values of the path parameters, by name, as strings                            |
| `query`   | The query string's parameters; one given more than once is a list                 |
| `headers` | The headers, with lower-case names; one given more than once is a list            |
| `body`    | The parsed body: an object or a list for JSON, a string for text, `null` for none |

Path parameters, query parameters and headers are strings, as HTTP sends them. A [Validator](#validator) that declares them converts them to the types its schemas give, for everything that reads the request after it.

### Handler

One step of answering a request: it checks the request with its validators, if it has any, calls a workflow or an agent, if it has a call, keeps what later handlers need, and answers with the first of its responders whose condition holds. Only valid inside an `HttpListener`. It takes an id in the listener's `Handlers`, and none in a route. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute | Value                                                               | Expression  |
| --------- | ------------------------------------------------------------------- | ----------- |
| `store`   | An object: values to add to `vars`, for the handlers after this one | Per request |

| Entry        | Holds                                                                                                                            | Required               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `Validators` | [Validator](#validator) blocks, checked in order before anything else; `Validator(@id)` is the listener's validator with that id |                        |
| `Workflow`   | The call of a workflow: `Workflow(@id)`, with its `params` below it. Its result is `workflow`                                    | At most one of the two |
| `Agent`      | The call of an agent: `Agent(@id)`, with its `params` below it. Its result is `agent`                                            | At most one of the two |
| `Responders` | [Responder](#responder) blocks; `Responder(@id)` is the listener's responder with that id                                        |                        |

```text
Handler
  Workflow(@place-order)
    params
      item = {{ request.body?.item }}
      quantity = {{ request.body?.quantity }}
  Responders
    Responder
      condition = {{ workflow.accepted }}
      statusCode = 201
      body = {{ workflow }}
```

`Workflow(@id)` refers to a [Workflow](#workflow) of the project; it isn't the workflow itself. When its `params` is an object, validation checks that each key is a property of the workflow's `Params`, that every required one without a default is given, and that each value written as a literal, at any depth, matches its property's schema. `params` can also be one expression, such as `params = {{ request.body }}`, or a single value, such as `params = {{ request.headers["x-request-id"] }}` for a workflow whose `Params` is a string, which is checked only when it runs. Either way, the workflow checks the parameters it is given; if it rejects them, the request is answered with 400, and if the workflow fails, with 500, without trying the handler's responders. The workflow's result is then `workflow`, for this handler's responders and everything after it.

A handler without a call only runs its `store` and tries its responders, such as for a page, a health check or a redirect. One that holds only `Validators` checks them and hands a request that passes over to the next handler: written in the listener's `Handlers`, it gives several routes the same checks.

A call can have a [Stream](#stream) block, which answers a client that asks for server-sent events with a stream of the run.

### Validator

Checks a request before a handler calls anything: it states what a request must look like, and holds the responder that answers one that doesn't pass. Only valid inside an `HttpListener`. It takes an id in the listener's `Validators`, and may take one in a handler. A draft, described in [the proposal](proposals/http-validators.md). [Manifest](../packages/components/listener-http/manifest.yaml)

| Entry                              | Holds                                                                                     | Required                             | Expression  |
| ---------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------ | ----------- |
| `Body`, `Query`, `Headers`, `Path` | The shape of that part of the request: a [schema](#schemas), as a workflow's `Params` are | At least one of these or `condition` | —           |
| `condition`                        | Any value, taken as true or false: whether the request passes                             | At least one of the parts or this    | Per request |
| `Responder`                        | The [Responder](#responder) that answers a request that doesn't pass                      | Yes                                  |             |

```text
Validator
  Query
    page: integer = 1
    size: integer = 20
      maximum = 100

  Responder
    statusCode = 422
    body
      message = "The paging is not valid"
      errors = {{ errors }}
```

A handler checks its validators in the order they are written. The first one the request doesn't pass answers with its responder, and nothing else of the route runs: not the handler's call, not a stream, and not the handlers after it. The validators of a later handler are checked after the handlers before it have run, so they can read `workflow` and `vars`.

Each part is checked against its schema, and all of a validator's parts are checked, so that a client learns every problem at once:

| Part      | Checks            | A key the schema doesn't declare                |
| --------- | ----------------- | ----------------------------------------------- |
| `Body`    | `request.body`    | Refused, unless `additionalProperties = true`   |
| `Query`   | `request.query`   | Refused, unless `additionalProperties = true`   |
| `Headers` | `request.headers` | Accepted: every client sends headers of its own |
| `Path`    | `request.params`  | Refused, unless `additionalProperties = true`   |

- **Text is converted.** Query parameters, path parameters and headers arrive as text. Where a property's schema asks for a number, an integer or a boolean, a text written exactly as JSON writes that value is converted: `"2"`, `"1.5"`, `"true"`. Anything else stays text, such as `" 2"`, `"0x1F"` and `"yes"`, and is refused as a value of the wrong type. A body is never converted.
- **Lists.** A parameter or a header given more than once is a list. A property declared as a list, such as `tag: [string]`, takes a single value as a list of one. Any other property refuses a list.
- **Headers** are declared by their lower-case names, such as `x-request-id: uuid`.
- **No body** is `null`, which a `Body` refuses unless its schema says `nullable = true`.
- **What follows reads the result.** When a request passes, `request` holds the converted values and the defaults of the schemas, for the handler's call, its responders and the handlers after it: `request.query.page` is the number `2` for `?page=2`, and `1` without it.

A `condition` holds for a request that passes. In a validator that also gives parts, it is checked only when the parts pass, and reads the request as they leave it. A condition that can't be evaluated, such as one that reads `request.body.name` of a request without a body, is a mistake in the script: the request is answered with 500, and ends as `request.failed` with the reason `validator`.

The validator's `Responder` takes `statusCode`, `headers` and `body`, and no `condition`. Without a `statusCode`, it answers 400. It reads `errors`: a list with one entry for each value the parts found wrong, and undefined when it is the `condition` that doesn't hold:

| Key        | Contents                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `in`       | Where the value is: `body`, `query`, `header` or `path`                                                          |
| `name`     | The parameter or the header, such as `page`. Absent for the body                                                 |
| `path`     | Where the value is inside the body or the parameter, as an expression reads it, such as `items[0].price`         |
| `pointer`  | The same as a JSON Pointer, with the parameter's name first, such as `/items/0/price`                            |
| `problems` | The problems of the value, each with a `code` ([Problems](#problems)) and a `message` that never shows the value |

```json
[
  {
    "in": "query",
    "name": "size",
    "path": "",
    "pointer": "/size",
    "problems": [{ "code": "maximum", "message": "size must be at most 100" }]
  }
]
```

A request that a validator refuses ends as `request.rejected` with the reason `validation` ([Events](#httplistener-events)). An [OpenApiListener](#openapilistener)'s handlers take no validators: its document checks every request.

### Stream

How a handler's call, `Workflow(@id)` or `Agent(@id)`, streams to a client that asks for server-sent events (`Accept: text/event-stream`). Other clients get the response as without it. It takes no id. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute    | Value                                                                                                                                                                                                                                                                 | Default |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `events`     | A list of the names of events to send, such as `"tool.started"`. A `*` stands for one word: `"tool.*"`, `"*.failed"`                                                                                                                                                  | None    |
| `nested`     | Whether the events of the workflows and agents the call runs, at any depth, are sent too                                                                                                                                                                              | `false` |
| `nestedText` | Whether what the models of the agents the call runs write is sent too. It can show a client what those agents see, such as what their tools return and their instructions, and nothing checks it on its way: turn it on only for a client entitled to see all of that | `false` |

| Entry    | Holds                  |
| -------- | ---------------------- |
| `Events` | [Event](#event) blocks |

The response starts, with status 200 and `Content-Type: text/event-stream`, once the workflow or agent has accepted its parameters; a request rejected before then gets the usual 400. The data of each event is JSON:

| Event                                           | Data                                                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`                                         | `{}`                                                                                                                                          |
| `text`                                          | `{ "delta" }`: more of an agent's answer, for one without a `Result`                                                                          |
| `partial`                                       | `{ "value" }`: the whole answer so far, for an agent with a `Result`. A preview, not checked                                                  |
| `retry`                                         | `{}`: the answer didn't have its `Result`'s shape, and the model tries again; what was shown isn't the answer                                 |
| An event in `events`, such as `tool.started`    | `{ "type", "component", "workflow", "step", "message", "data" }`, with only the public fields of its data ([Events](#events))                 |
| The id of an [Event](#event) block              | What its `data` gives                                                                                                                         |
| `nested-text`, `nested-partial`, `nested-retry` | As above, with the nested `agent`'s id and its `run`, with `nestedText`                                                                       |
| `result`                                        | `{ "status", "body" }`: the response the responders give. It ends the stream                                                                  |
| `error`                                         | `{ "status", "body" }`: the response the listener gives when the run or a responder fails, such as a 500, without details. It ends the stream |

Headers a responder gives aren't sent. A comment, `: keep-alive`, is sent when nothing was sent for the listener's `keepAlive`. If the client goes away, an agent's run is cancelled.

### Event

An event of a run sent in your own form, under the block's id, inside a [Stream](#stream) or a [Progress](#mcplistener) block. It takes an id, which can't have a dot, nor be one of the stream's own events. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute   | Value                                                            | Required | Expression |
| ----------- | ---------------------------------------------------------------- | -------- | ---------- |
| `on`        | The name of the event it takes, or with a `*`, the events        | Yes      | —          |
| `condition` | Whether it takes this one. Without it, every one                 |          | Per event  |
| `data`      | What the client gets. Without it, the event as `events` sends it |          | Per event  |

Its expressions read `event`: its `name`, `type`, `component`, `workflow`, `step`, `message` and `data`, with all of the data, not only the public fields; a field you write into `data` is sent. The first block that takes an event and whose condition holds sends it, and the event isn't also sent under its own name. A block whose expression fails sends nothing for that event, and the listener reports `stream.event.failed`.

```text
Stream
  events = ["tool.completed"]
  Events
    Event(status)
      on = "tool.started"
      data
        text = "Looking up the price…"
        tool = {{ event.data.tool }}
```

### Responder

Turns what a request's handlers found, such as `workflow`, into an HTTP response. Only valid inside an `HttpListener`; `HttpResponder` is the same type, for other HTTP-based listeners. It takes an id in the listener's `Responders`, and may take one elsewhere. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute    | Value                                       | Default                                          | Expression  |
| ------------ | ------------------------------------------- | ------------------------------------------------ | ----------- |
| `condition`  | Any value, taken as true or false           | The responder matches                            | Per request |
| `statusCode` | Integer, 100 to 599                         | `200`, or the status of the response it replaces | —           |
| `headers`    | An object of header names and string values |                                                  | Per request |
| `body`       | Any value                                   | No body                                          | Per request |

A handler tries its responders in order, and the first one whose `condition` holds sends the response, so put a responder without a condition last: `tessere validate` warns about every responder after it, which is never reached. A `body` that is an object or a list is sent as JSON, and a string as plain text.

The `Responder` of a [Validator](#validator) differs in two ways: it takes no `condition`, since the validator decides whether it answers, and its `statusCode` is `400` by default. It can't be written as `Responder(@id)`.

### OpenApiListener

Serves the operations an OpenAPI document describes, checking requests and responses against it. It takes an id. A draft, described in [the proposal](proposals/openapi-listener.md). [Manifest](../packages/components/listener-openapi/manifest.yaml)

It runs an [HttpListener](#httplistener), so its entries are written as an `HttpListener`'s, and do the same, but for its `Config` and its routes:

| Entry                   | Value                                                                                                                                      | Required          | Default   | Expression  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | --------- | ----------- |
| `description`           | String                                                                                                                                     |                   |           | —           |
| `Session`               | Attributes of each request's session, from `request` as it came in, before it is checked                                                   |                   |           | Per request |
| `Config.port`           | Integer, 1 to 65535                                                                                                                        | Yes               |           | At start    |
| `Config.spec`           | The OpenAPI 3.0 or 3.1 document, as data: `%yaml(...)%` or `%json(...)%` of a file of the project, in one file                             | Yes               |           | —           |
| `Config.basePath`       | String starting with `/`: a prefix for the document's paths                                                                                |                   | None      | At start    |
| `Config.checkResponses` | Boolean: whether each response is checked against the document before it is sent                                                           |                   | `true`    | At start    |
| `Config.host`           | The address to listen on                                                                                                                   |                   | `0.0.0.0` | At start    |
| `Config.drainTimeout`   | Milliseconds that requests in progress get to finish when the service stops                                                                |                   | `10000`   | At start    |
| `Config.keepAlive`      | Milliseconds without an event after which a stream sends a comment                                                                         |                   | `15000`   | At start    |
| `Handlers`              | Reusable [Handler](#handler) blocks, each with an id                                                                                       |                   |           | Per request |
| `Responders`            | [Responder](#responder) blocks, each with an id, which replace a response the listener sends itself, or are reused; they can read `errors` |                   |           | Per request |
| `Routes`                | Route blocks, below                                                                                                                        | Yes, at least one |           | Per request |

A route implements one operation of the document. It takes an id, which is the operationId of its operation, and has no `method` or `path`, which are the document's:

| Entry       | Value                                                                    | Required          |
| ----------- | ------------------------------------------------------------------------ | ----------------- |
| `operation` | String: the operationId, for one that can't be written as an id          |                   |
| `Handlers`  | [Handler](#handler) blocks, run in order, as an `HttpListener`'s route's | Yes, at least one |

When the service starts, the listener reads the document and checks the script against it. Each of these stops `tessere run` with an error that lists every problem; `tessere validate` checks only that the file is there and is valid YAML or JSON:

- The document isn't valid OpenAPI 3.0 or 3.1, or has a `$ref` to another file.
- A route's operation isn't in the document, two routes implement one operation, or a route implements an operation whose method is `HEAD`, `OPTIONS` or `TRACE`.
- A route's responder gives a status its operation doesn't document, exactly, by a range such as `4XX`, or by `default`. The listener-level responders that replace the listener's own responses don't count.

An operation without a route is answered with 501, which a listener-level responder with the id `not-implemented` replaces, and reported as `operation.unimplemented`; a documented response that no responder gives is reported as `response.unanswered`.

Before a route's handlers run, the request is checked against its operation: its `Content-Type`, which must be one of the operation's media types and JSON or `text/plain`; its body, if the operation requires one; its parameters, decoded as their `style` and `explode` say and converted to the types of their schemas; and its body, against its schema. A request that passes reaches the handlers with `request` as an `HttpListener`'s, with these differences:

| `request.`  | What it holds                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `params`    | The path parameters, by the document's names, of their types                                     |
| `query`     | The query parameters; those the document declares of their types, with their defaults            |
| `headers`   | The headers, by lower-case name; those the document declares of their types, with their defaults |
| `cookies`   | The cookies, by name; those the document declares of their types, with their defaults            |
| `body`      | The parsed body, with the defaults of its schema                                                 |
| `operation` | The operationId                                                                                  |

A request that doesn't pass is answered with 400, or 415 for its `Content-Type`, and its handlers don't run. Without a `bad-request` or `unsupported-media-type` responder, the body is `{ "message": ..., "errors": [...] }`; such a responder reads `errors`, which is undefined for a response with another cause. A body that can't be read at all, such as JSON that isn't valid, is answered before the check with 400 and `{ "message": "Malformed request body" }`, always by the listener itself: a `bad-request` responder doesn't replace it. `errors` has one entry for each value that is wrong:

| Key        | What it holds                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `in`       | `path`, `query`, `header`, `cookie` or `body`                                                                                                                        |
| `name`     | The parameter or header, as the document names it. Absent for the body                                                                                               |
| `path`     | Where the value is inside it, as an expression reads it, such as `items[0].quantity`. Empty for the whole value                                                      |
| `pointer`  | The same as a JSON Pointer, with the parameter's name first, such as `/items/0/quantity`                                                                             |
| `problems` | Each with a `code`, such as `required`, `unknown`, `type` or `minimum`, a `message` that never shows the value, and details such as `limit`, `allowed` or `expected` |

A `oneOf` or an `anyOf` is explained by the alternative its `discriminator` names, or else the one that comes closest, rather than by every alternative.

With `checkResponses`, each response of a handler's responder, and of a listener-level responder that replaces the listener's own for a status the operation documents, is checked against the documented response before it is sent: its status, the headers it lists, its media type and its body. One that doesn't match is answered with 500 and reported as `response.invalid`. Turned off, nothing of the check is compiled or run. A response sent as a stream isn't checked.

### HttpConnector

Calls an HTTP API, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. [Manifest](../packages/components/connector-http/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute    | Value                                                             | Required | Default | Expression          |
| ------------ | ----------------------------------------------------------------- | -------- | ------- | ------------------- |
| `baseUrl`    | A URL, which every call's path is added to                        | Yes      |         | At start            |
| `timeout`    | Milliseconds a call may take before it fails, 1 or more           |          | `30000` | At start            |
| `headers`    | An object of header names and string values, sent with every call |          |         | At start, per value |
| `retryCount` | How many times a call that fails is tried again, 0 or more        |          | `0`     | At start            |
| `retryDelay` | Milliseconds to wait before each retry, 0 or more, such as `500`  |          | `0`     | At start            |

A [ConnectorStep](#connectorstep)'s `options` give the request:

| Field     | Value                                                                               | Required |
| --------- | ----------------------------------------------------------------------------------- | -------- |
| `method`  | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` or `TRACE`               | Yes      |
| `path`    | Added to `baseUrl`, with a `/` between them                                         | Yes      |
| `query`   | An object of names and string values, added to the URL                              |          |
| `headers` | An object of header names and values. They replace the connector's of the same name |          |
| `body`    | Any value, sent as its content type says, below                                     |          |

The content type is the `content-type` of the step's `headers`, or else of the connector's:

| `content-type`                                                            | The body is sent as                                                                           |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| None                                                                      | A string as text. Anything else as JSON, with the header `content-type: application/json`     |
| `application/json`, or a `+json` type, such as `application/problem+json` | JSON                                                                                          |
| `application/x-www-form-urlencoded`                                       | A form, from an object                                                                        |
| Anything else                                                             | The body as it is, which must then be text: any other value fails the call, without making it |

The step stores the response:

| Field        | What it holds                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| `status`     | The status code, such as `200`                                                                             |
| `statusText` | The status text, such as `"OK"`                                                                            |
| `headers`    | The response's headers, with lower-case names                                                              |
| `data`       | The body: parsed if its content type is JSON, including `+json` types, otherwise text, `""` if it is empty |

A response with an error status, such as 404 or 500, is a response like any other: the step doesn't fail, and the call isn't tried again. A call that can't be completed, such as to a host that doesn't answer, over a connection that drops, or one that takes longer than the timeout, fails:

- If its method is safe to repeat, `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` or `DELETE`, it is tried again up to `retryCount` times, after waiting `retryDelay` milliseconds each time. Each retry emits `call.retried`. `POST` and `PATCH` are never tried again.
- If it still fails, it emits `call.failed`, and the step fails.

A request that can't be sent at all, such as a body that doesn't fit its content type, fails at once, without being tried again.

### OpenApiConnector

Calls the operations an OpenAPI document describes, for the [ConnectorSteps](#connectorstep) that refer to it, and checks each request against the document before it is sent. It takes an id. A draft, described in [the proposal](proposals/openapi-connector.md). [Manifest](../packages/components/connector-openapi/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute    | Value                                                                                                                              | Required | Default | Expression          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- | ------------------- |
| `spec`       | The OpenAPI document of the API the connector calls, as data: `%yaml("warehouse.yaml")%` or `%json(...)%` of a file of the project | Yes      |         | —                   |
| `baseUrl`    | A URL, which every call's path is added to. The document's `servers` are not read                                                  | Yes      |         | At start            |
| `timeout`    | Milliseconds a call may take before it fails, 1 or more                                                                            |          | `30000` | At start            |
| `headers`    | An object of header names and string values, sent with every call                                                                  |          |         | At start, per value |
| `retryCount` | How many times a call that fails is tried again, 0 or more                                                                         |          | `0`     | At start            |
| `retryDelay` | Milliseconds to wait before each retry, 0 or more, such as `500`                                                                   |          | `0`     | At start            |

The document must be one an [OpenApiListener](#openapilistener) takes: OpenAPI 3.0 or 3.1, valid against the specification's schema, in one file, and with operationIds that each name one operation. A document that isn't stops the service from starting, and the error lists every reason.

A [ConnectorStep](#connectorstep)'s `options` give the request. It names its operation in one of two ways: by `operationId`, or by `method` and `path`.

| Field         | Value                                                                                                                            | Expression |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `operationId` | The operationId of the operation, as the document gives it                                                                       | —          |
| `method`      | The method of an operation that is named by its `path`: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` or `TRACE`    | —          |
| `path`        | The path of the operation as the document writes it, such as `/stock/{item}`: with the names of its parameters, not their values | —          |
| `params`      | An object: the path parameters, by name                                                                                          | Per step   |
| `query`       | An object: the query parameters, by name                                                                                         | Per step   |
| `headers`     | An object of header names and values. They replace the connector's of the same name                                              | Per step   |
| `cookies`     | An object: the cookie parameters, by name, sent in one `Cookie` header                                                           | Per step   |
| `body`        | Any value, sent as the media type the operation documents, below                                                                 | Per step   |

`operationId`, `method` and `path` are written in the script, never computed, so that data can't choose the operation.

Before the call, the connector writes the request as the document says, and checks it:

- **Parameters.** Each parameter the operation declares is written as its `style` and `explode` say, so a list or an object is given as a list or an object, not as text. It is then checked against its schema as a server reads it back, so `"2"` passes for an integer, as it would on the wire. A required parameter that is missing is a problem. A header parameter may come from the connector's `headers`.
- **Names the operation doesn't declare.** A name in `params`, `query` or `cookies` that the operation doesn't declare is a problem, since it is most often a mistake. The exception is the name of an API key of the document, a security scheme of type `apiKey` in the query or a cookie. A header the operation doesn't declare is sent as it is.
- **Path parameters.** A value is percent-encoded as a whole, so it can't add a segment to the path. One that is empty, `.` or `..` is a problem.
- **The body.** A body the operation requires must be there, and an operation that documents no body takes none. The media type is the `content-type` of the step's `headers`, or else of the connector's. Without one, it is the operation's first JSON media type, or else the first the connector can send: JSON, `text/plain` and `application/x-www-form-urlencoded`. The body is checked against that media type's schema. A property the schema marks `readOnly` isn't required.
- **Defaults.** The defaults of the document's schemas are not applied: the request is sent as the script wrote it.

A request with a problem isn't sent, and isn't tried again. The connector emits `call.rejected`, and the step fails with the code `OPENAPI_INVALID_REQUEST` and a message that names each problem without showing a value. A step also fails with:

| Code                            | When                                                                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENAPI_INVALID_REQUEST`       | The request doesn't match the document, or doesn't name its operation one way                                                                                          |
| `OPENAPI_UNKNOWN_OPERATION`     | The document has no operation with that `operationId`, or that `method` and `path`                                                                                     |
| `OPENAPI_UNSUPPORTED_OPERATION` | The connector can't call the operation: its body has only media types the connector can't send, such as `multipart/form-data`, or one of its schemas can't be compiled |
| `OPENAPI_CALL_FAILED`           | The request was sent, and got no answer, after the retries                                                                                                             |

An operation is checked when a step first calls it, not when the service starts or the script is validated: a connector doesn't know which operations its steps name. So a misspelt `operationId` passes `tessere validate`, and fails when its step runs.

The step stores the response, which has the fields of an [HttpConnector](#httpconnector)'s: `status`, `statusText`, `headers` and `data`. It isn't checked against the document. A response with an error status is a response like any other, and a call that gets no answer is tried again as an HttpConnector's is.

### McpConnector

Calls the tools of an MCP server elsewhere, over the Model Context Protocol's Streamable HTTP transport: for the [ConnectorSteps](#connectorstep) that refer to it, and for the agents that list it in their `Tools`, as `Connector(@id)`. It takes an id. [Manifest](../packages/components/connector-mcp/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute    | Value                                                                | Required | Default  | Expression          |
| ------------ | -------------------------------------------------------------------- | -------- | -------- | ------------------- |
| `url`        | The server's endpoint, an http or https URL                          | Yes      |          | At start            |
| `headers`    | An object of header names and string values, sent with every request |          |          | At start, per value |
| `timeout`    | Milliseconds one attempt may take before it fails, 1 or more         |          | `30000`  | At start            |
| `retryCount` | How many times a call that gets no answer is tried again, 0 or more  |          | `0`      | At start            |
| `retryDelay` | Milliseconds to wait before each retry, 0 or more                    |          | `0`      | At start            |
| `toolsTtl`   | Milliseconds a listing of the server's tools is kept, 0 or more      |          | `300000` | At start            |

A [ConnectorStep](#connectorstep)'s `options` give the call:

| Field       | Value                        | Required |
| ----------- | ---------------------------- | -------- |
| `tool`      | The name of the tool to call | Yes      |
| `arguments` | An object: the tool's input  |          |

The step stores what the tool gave:

| Field               | What it holds                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `content`           | The tool's content, as MCP gives it: a list of items of `type` `text`, `image`, `audio`, `resource` or `resource_link` |
| `structuredContent` | Its structured content, if it has any                                                                                  |
| `text`              | The `text` items of `content`, joined by newlines, `""` if there are none                                              |
| `isError`           | `true` when the tool reports that it failed                                                                            |

A tool that reports a failure is an answer, like an HTTP response with an error status: the step doesn't fail, and what the tool said is in `text`. A call fails, and the step with it:

- if the server answers with an error, such as for a tool it doesn't have, at once;
- if it gets no answer, such as from a server that doesn't answer or takes longer than the timeout, after it was tried again up to `retryCount` times, waiting `retryDelay` milliseconds each time, if it is safe to repeat: a listing of the tools, or a tool the server says is read-only or idempotent. Each retry emits `call.retried`, and the failure `call.failed`;
- if `options` name no tool, or `arguments` aren't an object, at once, without calling the server.

The connector connects when it is first used, so a server that is down doesn't stop the service from starting, and keeps the connection until the service stops, when it ends its session with the server. Authorization is with `headers` only, such as a bearer token; the stdio transport isn't supported. The design is a [draft proposal](proposals/mcp-connector.md).

### FilesystemConnector

Reads and writes files inside a root directory that no path can leave, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. A draft, described in [the proposal](proposals/filesystem.md). [Manifest](../packages/components/connector-filesystem/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute     | Value                                                                                                       | Required | Default    | Expression |
| ------------- | ----------------------------------------------------------------------------------------------------------- | -------- | ---------- | ---------- |
| `root`        | The directory it works in, anywhere on the host: absolute, or relative to the directory the service runs in | Yes      |            | At start   |
| `createRoot`  | Boolean: whether to create the root when it doesn't exist                                                   |          | `false`    | At start   |
| `readOnly`    | Boolean: whether to refuse everything but `read`, `list` and `stat`                                         |          | `false`    | At start   |
| `maxReadSize` | Bytes a read may give, 1 or more                                                                            |          | `10485760` | At start   |
| `timeout`     | Milliseconds an operation may take before it fails, 1 or more                                               |          | `30000`    | At start   |

A root that doesn't exist, unless `createRoot = true`, or that isn't a directory, stops the service from starting.

A [ConnectorStep](#connectorstep)'s `options` name the `operation`, and give its arguments. Paths are relative to the root, with `/` between their parts:

| `operation` | Arguments                                                                                                                                                        | The step stores                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `read`      | `path`; `format`: `text` (UTF-8, the default), `json` or `base64`                                                                                                | `{ path, content, size, modified }`                                    |
| `write`     | `path`; `content`; `format`; `mode`: `overwrite` (the default), `create` or `append`; `createDirectories`, `true` by default                                     | `{ path, size, created }`                                              |
| `list`      | `path`, a directory, the root by default; `pattern`, `*` by default; `type`: `file`, `directory` or `any` (the default); `limit`, 1000 by default, at most 10000 | `{ path, entries: [{ path, name, type, size, modified }], truncated }` |
| `stat`      | `path`                                                                                                                                                           | `{ path, exists, type, size, modified }`                               |
| `move`      | `from`, `to`; `overwrite`, `false` by default                                                                                                                    | `{ from, to }`                                                         |
| `copy`      | `from`, `to`; `overwrite`, `false` by default                                                                                                                    | `{ from, to, size }`                                                   |
| `delete`    | `path`; `recursive`, `false` by default                                                                                                                          | `{ path, deleted }`                                                    |
| `mkdir`     | `path`                                                                                                                                                           | `{ path, created }`                                                    |

- Paths given back are relative to the root, cleaned up. `size` is in bytes, for files only, and `modified` is ISO 8601 in UTC. `stat`'s `type` is `file`, `directory` or `other`.
- `write` without a `format` writes a string as text and anything else as JSON. `json` writes it indented, with a newline at the end.
- `write`, `copy` and `move` write a file under a hidden name beside its target and then rename it into place, so that no reader sees half of it; `append` adds to the file where it is. `create` fails if the file exists, and `move` and `copy` if their target does, unless `overwrite = true`.
- The directories a target needs are created, unless `createDirectories = false` for a write. `move` and `copy` take files only. `delete` takes an empty directory, or any with `recursive = true`, and deletes a link rather than what it points to.
- `list` matches `pattern` against each entry's path below the directory: `*.csv`, or `**/*.csv` to go into sub-directories. A name that starts with a dot is matched only by a pattern that names the dot. Links are left out. Entries come in order of name, and `truncated` is `true` when there were more than `limit`.
- A workflow can't catch a step that fails, so asking about a file answers: `stat` of a path that doesn't exist gives `exists: false`, `delete` of one `deleted: false`, and `mkdir` of a directory that exists `created: false`. Ask with `stat`, and put a [condition](#conditions-on-steps) on the steps that need the file.

No path can leave the root. An absolute path, a path with a `..` part, a `\` and a NUL are refused before anything is looked at. A path is resolved through the links on its way before it is used, and refused if it leads outside the root. Pipes, devices and sockets are refused. So a path that comes from a request or a model is safe to give the connector. The sandbox protects against paths, not against the script, whose author chooses the root, nor against another program that can rewrite the directories inside the root at the same time.

A step that fails has one of these error codes:

| Code                 | When                                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `FS_INVALID_REQUEST` | The `operation` is unknown, an argument is missing, of the wrong type or not one it takes, or a path isn't one |
| `FS_OUTSIDE_ROOT`    | The path leaves the root, or leads out of it through a link                                                    |
| `FS_READ_ONLY`       | A change on a read-only connector                                                                              |
| `FS_NOT_FOUND`       | The file, or the directory a write needs without `createDirectories`, doesn't exist                            |
| `FS_EXISTS`          | The target exists, and may not be replaced                                                                     |
| `FS_NOT_A_FILE`      | A file was needed, and the path is a directory, a pipe, a device or a socket                                   |
| `FS_NOT_A_DIRECTORY` | A directory was needed, and the path, or a directory on its way, is a file                                     |
| `FS_NOT_EMPTY`       | A directory to delete has entries, and `recursive` isn't set                                                   |
| `FS_TOO_LARGE`       | The file to read is larger than `maxReadSize`                                                                  |
| `FS_INVALID_CONTENT` | The file isn't valid JSON for `format = "json"`, or the content doesn't fit its format                         |
| `FS_TIMEOUT`         | The operation took longer than `timeout`                                                                       |
| `FS_IO`              | The system refused or failed, such as for permissions or a full disk; the message gives its code               |

The messages name paths relative to the root, never where the root is on the host. Nothing is tried again.

### PostgresConnector

Runs SQL against a PostgreSQL database whose tables exist, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. A draft, described in [the proposal](proposals/postgres.md). [Manifest](../packages/components/connector-postgres/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry     | Holds                                                  | Required |
| --------- | ------------------------------------------------------ | -------- |
| `Config`  | The connector's settings, below                        | Yes      |
| `Queries` | [Query](#query) blocks: the statements steps run by id |          |

`Config`:

| Attribute          | Value                                                                                                                              | Required | Default   | Expression |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ---------- |
| `connectionString` | Where the database is, as `postgresql://user:password@host:5432/database`; or `host` and the settings after it                     |          |           | At start   |
| `host`             | The server's host name or address                                                                                                  |          |           | At start   |
| `port`             | 1 to 65535                                                                                                                         |          | `5432`    | At start   |
| `database`         | The database's name                                                                                                                |          |           | At start   |
| `user`             | The role it connects as                                                                                                            |          |           | At start   |
| `password`         | The role's password, from a secret: `%secret(NAME)%` in [Config](#config), read as `{{ config.name }}`                             |          |           | At start   |
| `ssl`              | `disable`; `require`, encrypted without checking the server's certificate; or `verify`, which checks it and the server's host name |          | `disable` | At start   |
| `sslCa`            | For `verify`: the certificate of the authority to trust, in PEM, such as `%file("ca.pem")%`                                        |          |           | At start   |
| `readOnly`         | Boolean: whether the database refuses every write of this connector                                                                |          | `false`   | At start   |
| `poolSize`         | How many connections it keeps at most, 1 or more                                                                                   |          | `10`      | At start   |
| `timeout`          | Milliseconds an attempt may take, 1 or more: waiting for a connection, and running its statements                                  |          | `30000`   | At start   |
| `maxRows`          | Rows a step may get, 1 or more                                                                                                     |          | `1000`    | At start   |
| `retryCount`       | How many times an operation that failed in a way that is safe to repeat is tried again, 0 or more                                  |          | `0`       | At start   |
| `retryDelay`       | Milliseconds to wait before each retry, 0 or more                                                                                  |          | `0`       | At start   |
| `verify`           | Boolean: whether Postgres checks every query when the service starts                                                               |          | `true`    | At start   |
| `applicationName`  | The name its connections give, which `pg_stat_activity` shows                                                                      |          | `tessere` | At start   |

The service doesn't start with neither a `connectionString` nor a `host`; with a `connectionString` and `host`, `database`, `user` or `password`; or with a `connectionString` that has its own `sslmode` and `ssl` beside it.

A [ConnectorStep](#connectorstep)'s `options`:

| Field    | Value                                                                           | Expression |
| -------- | ------------------------------------------------------------------------------- | ---------- |
| `query`  | A reference to one of the connector's [queries](#query), such as `@order-by-id` | —          |
| `sql`    | The statement, when it isn't one of the queries: a string, or `%file(...)%`     | —          |
| `params` | An object: the value of each parameter of the SQL, by name                      | Per step   |

`options` give exactly one of `query` and `sql`. Neither may be an expression or a template, so that nothing a run gives can change a statement: `tessere validate` refuses `sql = {{ ... }}` with `DSL_NOT_ALLOWED`. The values of `params` are sent to Postgres apart from the SQL.

The step stores:

| Field      | What it holds                                                                 |
| ---------- | ----------------------------------------------------------------------------- |
| `rows`     | The rows the statement returned, as objects keyed by column name              |
| `rowCount` | The rows it returned, or for a write without `RETURNING`, the rows it changed |
| `row`      | The first row, or `null` when there is none                                   |

- **Parameters.** A parameter is written `:name` in the SQL. `params` must give exactly the names the SQL uses, each with a value: `null` is SQL's `NULL`, and a value that is `undefined`, such as an optional parameter that wasn't given, must be written `?? null`. A name used twice is one parameter. `:name` is not a parameter inside a string, a quoted name, a dollar quote or a comment, nor after a word, as in `tags[1:n]`; `::` is a cast, as in `:id::bigint`. Postgres's positional parameters, `$1`, are refused.
- **Types.** Postgres infers each parameter's type from where it is used. Where it can't, it takes text, and the SQL casts it, as in `:status::text IS NULL`. A list is sent as an array, as for `= ANY(:ids)`, except to a `json` or `jsonb` parameter, which is sent the JSON of its value.
- **Several statements**, separated by `;`, run in order in one transaction, and the step stores the last one's result.
- **Only reading and writing.** A statement must be a `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE` or `VALUES`, with or without `WITH`, which is what Postgres's `PREPARE` takes. Any other, such as `CREATE TABLE` or `BEGIN`, is `PG_INVALID_QUERY`.
- **Checked by Postgres.** When the service starts, with `verify`, Postgres checks every statement of every query against the database, without running it. A statement it refuses stops the service from starting, naming the query, Postgres's message, and the line and column of its SQL; so does a database that can't be reached. SQL in a step is checked the first time it runs. Without `verify`, queries are checked the first time they run too.
- **One transaction per operation.** Each operation runs in a transaction of its own, committed only once its rows are read and converted, so a step that fails has changed nothing. The exception is a connection lost while the commit is under way, whose outcome isn't known: the step fails with `PG_CONNECTION`. On a `readOnly` connector, a single statement runs without a transaction of its own.
- **At most `maxRows` rows.** Rows are read through a cursor, and a statement that gives more fails with `PG_TOO_MANY_ROWS`, without the rest being read.
- **Retries.** With `retryCount`, an operation is tried again only when it can't have changed anything: when a connection couldn't be had, or was lost before the commit, and when Postgres rolled the transaction back as a serialization failure (`40001`) or a deadlock (`40P01`). Each retry emits `call.retried`. An operation that timed out isn't tried again.

Each column is given as JSON data:

| Postgres type                                            | Value                                                                       |
| -------------------------------------------------------- | --------------------------------------------------------------------------- |
| `smallint`, `integer`, `real`, `double precision`, `oid` | A number                                                                    |
| `bigint`, `numeric`                                      | A number when it is exact; otherwise the step fails with `PG_UNSAFE_NUMBER` |
| `boolean`                                                | `true` or `false`                                                           |
| `json`, `jsonb`                                          | The data it holds                                                           |
| `date`                                                   | `"2026-11-23"`                                                              |
| `timestamp`                                              | `"2026-11-23T10:00:00.123"`, without a time zone                            |
| `timestamptz`                                            | ISO 8601 in UTC, `"2026-11-23T10:00:00.123Z"`                               |
| `bytea`                                                  | Its bytes in Base64                                                         |
| An array of these, or of text, `uuid` or times           | A list                                                                      |
| Anything else, such as `text`, `uuid`, enums, `interval` | The text Postgres gives                                                     |

A number is never rounded: a `bigint` beyond 2^53, a `numeric` with more digits than a JavaScript number holds, and `NaN` or infinity fail with `PG_UNSAFE_NUMBER`, naming the column; cast it to text in the SQL, `total::text`, for its digits. Dates and times are read from the text Postgres sends, in UTC, never through a JavaScript `Date`. A statement that gives two columns of the same name is `PG_INVALID_QUERY`.

A step that fails has one of these error codes:

| Code                 | When                                                                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PG_INVALID_REQUEST` | `params` misses a name the SQL uses, gives one it doesn't, gives a value that is `undefined`, or isn't an object                                           |
| `PG_INVALID_QUERY`   | The SQL can't be read, or Postgres refuses it: its syntax, a table or column that doesn't exist, a kind of statement not taken, or two columns of one name |
| `PG_INVALID_VALUE`   | A value doesn't fit its type, such as `"abc"` for an `integer` (Postgres's class `22`)                                                                     |
| `PG_CONSTRAINT`      | A constraint refused a change: unique, foreign key, not null, check or exclusion (class `23`)                                                              |
| `PG_CONFLICT`        | The transaction conflicted with another, and retries didn't help (`40001`, `40P01`)                                                                        |
| `PG_READ_ONLY`       | A write on a `readOnly` connector (`25006`)                                                                                                                |
| `PG_PERMISSION`      | The role may not do it (`42501`)                                                                                                                           |
| `PG_CONNECTION`      | The database can't be reached, refused the credentials, or the connection was lost                                                                         |
| `PG_TIMEOUT`         | The attempt took longer than `timeout`                                                                                                                     |
| `PG_TOO_MANY_ROWS`   | The statement gave more than `maxRows` rows                                                                                                                |
| `PG_UNSAFE_NUMBER`   | A `bigint`, `numeric` or floating-point value can't be a number exactly                                                                                    |
| `PG_ERROR`           | Anything else                                                                                                                                              |

The error gives Postgres's message, with the parts of a class `22` message that quote a value written `"…"`; its code, as `sqlState`; and the constraint, table and column it names. It never gives Postgres's detail or context, which can hold the values of a row or a parameter. A workflow can't catch a step that fails, so a lookup that finds nothing gives `row = null`, and an insert that may clash says what to do, as with `ON CONFLICT (email) DO NOTHING RETURNING id`, which gives `row = null` when nothing was inserted.

### MysqlConnector

Runs SQL against a MySQL database, 8.0 or later, whose tables exist, for the [ConnectorSteps](#connectorstep) that refer to it. It works as the [PostgresConnector](#postgresconnector) does, and this section gives where it differs. It takes an id. A draft, described in [the proposal](proposals/mysql.md). [Manifest](../packages/components/connector-mysql/manifest.yaml)

| Entry     | Holds                                                  | Required |
| --------- | ------------------------------------------------------ | -------- |
| `Config`  | The connector's settings: the PostgresConnector's      | Yes      |
| `Queries` | [Query](#query) blocks: the statements steps run by id |          |

Its `Config` is the PostgresConnector's, with these differences: `port` is `3306` by default; a `connectionString` is written `mysql://user:password@host:3306/database`, and one with settings after `?` stops the service from starting, since they could change how the driver behaves; and `applicationName` is the connections' `program_name`.

A [ConnectorStep](#connectorstep)'s `options` are the PostgresConnector's: `query` or `sql`, neither an expression, and `params`. The step stores:

| Field      | What it holds                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| `rows`     | The rows the statement returned, as objects keyed by column name                                             |
| `rowCount` | The rows it returned, or for a write, the rows it matched                                                    |
| `row`      | The first row, or `null` when there is none                                                                  |
| `insertId` | The id the statement gave a row it inserted, for an `AUTO_INCREMENT` column, the first of several; or `null` |

- **Parameters** are written `:name`, as for the PostgresConnector; a positional `?` is refused. A name used twice is sent twice. A list or an object is sent as its JSON, as text: to match one of a list, write `id MEMBER OF (CAST(:ids AS JSON))`.
- **The statements it runs.** Each statement must start with `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH`, `VALUES` or `TABLE`, since MySQL prepares statements that change tables, which commit on their own. `INTO OUTFILE`, `INTO DUMPFILE` and a comment MySQL runs, `/*! ... */`, are refused too. Each is `MYSQL_INVALID_QUERY`, before anything is sent.
- **SQL** is read as MySQL reads it by default: strings quoted with `'` or `"`, with backslash escapes; names quoted with backticks; comments that start with `#`, `-- ` with a space, or `/*`.
- **No `RETURNING`.** Several statements run in one transaction on one connection, so a statement after an `INSERT` reads its row back with `WHERE id = LAST_INSERT_ID()`.
- **Checked by MySQL.** When the service starts, with `verify`, MySQL prepares every statement of every query, which finds a table or column that doesn't exist without running it. SQL in a step is checked when it first runs.
- **Stopping a statement.** MySQL stops a `SELECT` that runs longer than `timeout` itself; for any other statement, the connector sends `KILL QUERY` from a connection of its own, and drops the statement's, which rolls its transaction back.
- **Retries** are as the PostgresConnector's, with a deadlock (`1213`) and a lock not granted in time (`1205`) as the conflicts.

Each column is given as JSON data:

| MySQL type                                                      | Value                                                                          |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `TINYINT`, `SMALLINT`, `MEDIUMINT`, `INT`, `YEAR`, `DOUBLE`     | A number                                                                       |
| `FLOAT`                                                         | The shortest decimal that is its value, such as `0.1`                          |
| `BIGINT`, `DECIMAL`                                             | A number when it is exact; otherwise the step fails with `MYSQL_UNSAFE_NUMBER` |
| `BOOLEAN`, which is `TINYINT(1)`                                | `0` or `1`                                                                     |
| `BIT`                                                           | The number its bits make                                                       |
| `DATE`                                                          | `"2026-11-23"`                                                                 |
| `DATETIME`                                                      | `"2026-11-23T10:00:00.123"`, without a time zone                               |
| `TIMESTAMP`                                                     | ISO 8601 in UTC, `"2026-11-23T10:00:00.123Z"`                                  |
| `JSON`                                                          | The data it holds                                                              |
| `BINARY`, `VARBINARY`, `BLOB`                                   | Its bytes in Base64                                                            |
| Anything else, such as `VARCHAR`, `TEXT`, `ENUM`, `SET`, `TIME` | The text MySQL gives                                                           |

A step that fails has one of these error codes, which follow MySQL's error numbers:

| Code                    | When                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MYSQL_INVALID_REQUEST` | `params` misses a name the SQL uses, gives one it doesn't, gives a value that is `undefined`, or isn't an object                                  |
| `MYSQL_INVALID_QUERY`   | The SQL can't be read, isn't a statement the connector runs, or MySQL refuses it, such as a column that doesn't exist, or two columns of one name |
| `MYSQL_INVALID_VALUE`   | A value doesn't fit its column, such as `"abc"` for an `INT`, or is too long for it                                                               |
| `MYSQL_CONSTRAINT`      | A unique key, foreign key, `NOT NULL` or check refused a change                                                                                   |
| `MYSQL_CONFLICT`        | A deadlock, or a lock not granted in time, and retries didn't help                                                                                |
| `MYSQL_READ_ONLY`       | A write on a `readOnly` connector, or on a server that is read-only                                                                               |
| `MYSQL_PERMISSION`      | The user may not do it                                                                                                                            |
| `MYSQL_CONNECTION`      | The database can't be reached, refused the credentials, or the connection was lost                                                                |
| `MYSQL_TIMEOUT`         | The attempt took longer than `timeout`                                                                                                            |
| `MYSQL_TOO_MANY_ROWS`   | The statement gave more than `maxRows` rows                                                                                                       |
| `MYSQL_UNSAFE_NUMBER`   | A `BIGINT`, `DECIMAL` or `BIT` value can't be a number exactly                                                                                    |
| `MYSQL_ERROR`           | Anything else                                                                                                                                     |

The error gives MySQL's message, with the values it quotes, as in `Duplicate entry '…' for key 'customers.email'`, written `'…'`; its error number, as `errno`, and SQLSTATE; and the constraint, table and column its message names.

### Query

A statement, or several, that the [ConnectorSteps](#connectorstep) of its [PostgresConnector](#postgresconnector) or [MysqlConnector](#mysqlconnector) run by its id, as `query = @order-by-id`. It goes in the connector's `Queries`, and takes an id, unique among the connector's queries. Manifests: [Postgres](../packages/components/connector-postgres/manifest.yaml), [MySQL](../packages/components/connector-mysql/manifest.yaml)

| Attribute     | Value                                                                                              | Required | Expression |
| ------------- | -------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                                             |          | —          |
| `sql`         | The SQL, as its connector describes it: a string, or a file of the project read with `%file(...)%` | Yes      | —          |

An SQL that can't be read, such as one with a string that isn't closed, stops the service from starting, naming the query and the line and column of its SQL.

### MongodbConnector

Reads and writes the documents of a MongoDB database, 4.4 or later, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. A draft, described in [the proposal](proposals/mongodb.md). [Manifest](../packages/components/connector-mongodb/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry     | Holds                                                                          | Required |
| --------- | ------------------------------------------------------------------------------ | -------- |
| `Config`  | The connector's settings, below                                                | Yes      |
| `Queries` | [Query](#queries-of-a-mongodbconnector) blocks: the operations steps run by id |          |

`Config`:

| Attribute         | Value                                                                                                                                                   | Required | Default   | Expression |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ---------- |
| `uri`             | Where the deployment is, `mongodb://host:27017` or `mongodb+srv://cluster.example.com`, with MongoDB's options after `?`, such as `replicaSet` or `tls` | Yes      |           | At start   |
| `database`        | The database the connector works in                                                                                                                     | Yes      |           | At start   |
| `user`            | The user it signs in as, when the uri doesn't say                                                                                                       |          |           | At start   |
| `password`        | The user's password, from a secret: `%secret(NAME)%` in [Config](#config), read as `{{ config.name }}`                                                  |          |           | At start   |
| `tlsCa`           | The certificate of the authority to trust, in PEM, such as `%file("ca.pem")%`; it turns TLS on                                                          |          |           | At start   |
| `readOnly`        | Boolean: whether the connector refuses every write                                                                                                      |          | `false`   | At start   |
| `poolSize`        | How many connections it keeps at most, 1 or more                                                                                                        |          | `10`      | At start   |
| `timeout`         | Milliseconds an attempt may take, 1 or more: finding a server, connecting, and running the operation, which MongoDB stops at `maxTimeMS`                |          | `30000`   | At start   |
| `maxDocuments`    | Documents a step may get, 1 or more                                                                                                                     |          | `1000`    | At start   |
| `retryCount`      | How many times an operation that failed in a way that is safe to repeat is tried again, 0 or more                                                       |          | `0`       | At start   |
| `retryDelay`      | Milliseconds to wait before each retry, 0 or more                                                                                                       |          | `0`       | At start   |
| `verify`          | Boolean: whether the collections of the queries are checked when the service starts, and a step's own when it first runs                                |          | `true`    | At start   |
| `applicationName` | The name its connections give, as their `appName`, which MongoDB's logs show                                                                            |          | `tessere` | At start   |

The service doesn't start with a uri that isn't `mongodb://` or `mongodb+srv://`; one that sets `appName`, `maxPoolSize`, `serverSelectionTimeoutMS`, `connectTimeoutMS` or `waitQueueTimeoutMS`, which the connector's own settings say; one that holds a user beside `user` or `password`; a `password` without a user; or a `readOnly` connector with a query that writes. Its errors never show the uri, which can hold a password.

A [ConnectorStep](#connectorstep)'s `options`:

| Field                                             | Value                                                                                                   | Expression |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------- |
| `query`                                           | A reference to one of the connector's [queries](#queries-of-a-mongodbconnector), such as `@order-by-id` | —          |
| `collection`, `operation` and the documents below | An operation of the step's own, as a query gives it                                                     | —          |
| `params`                                          | An object: the value of each parameter of the documents, by name                                        | Per step   |

`options` give exactly one of `query` and `operation`. No document may be an expression or a template, so that nothing a run gives can change an operation: `tessere validate` refuses `filter = {{ ... }}`, and an expression inside one, with `DSL_NOT_ALLOWED`. An operation of the step's own is read the first time the step runs.

The operations, and the documents each takes:

| `operation`                             | Needs                                   | Takes besides                                   |
| --------------------------------------- | --------------------------------------- | ----------------------------------------------- |
| `find`                                  |                                         | `filter`, `projection`, `sort`, `skip`, `limit` |
| `count`                                 |                                         | `filter`                                        |
| `aggregate`                             | `pipeline`                              |                                                 |
| `insertOne`                             | `document`                              |                                                 |
| `insertMany`                            | `documents`                             |                                                 |
| `updateOne`, `updateMany`               | `filter`, `update`                      | `upsert`                                        |
| `replaceOne`                            | `filter`, `replacement`                 | `upsert`                                        |
| `deleteOne`, `deleteMany`               | `filter`                                |                                                 |
| `findOneAndUpdate`, `findOneAndReplace` | `filter`, and `update` or `replacement` | `projection`, `sort`, `upsert`                  |
| `findOneAndDelete`                      | `filter`                                | `projection`, `sort`                            |

| Document      | Value                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `filter`      | Which documents: an object, such as one with `status = "open"` below it. An empty object matches every document; a write needs one |
| `projection`  | The fields to give, an object, such as one with `total = 1` below it; its values are aggregation expressions                       |
| `sort`        | An object of fields and directions, such as one with `_id = -1` below it                                                           |
| `skip`        | How many documents to pass over, a whole number, or a parameter                                                                    |
| `limit`       | The most documents to give, a whole number, or a parameter; `0` for no limit but `maxDocuments`                                    |
| `pipeline`    | The stages of an aggregation, a list of `- ` items, such as `- "$match"` with its document below it                                |
| `document`    | The document to insert, or a parameter whose value is one                                                                          |
| `documents`   | The documents to insert, in order, a list, or a parameter whose value is one; an empty list inserts nothing                        |
| `update`      | Update operators, such as `"$set"` with `status = "paid"` below it, or a pipeline of `$set`, `$unset` and the like                 |
| `replacement` | The document that replaces the one matched, without operators, or a parameter whose value is one                                   |
| `upsert`      | Boolean: whether to insert a document when the filter matches none. `false` if not given                                           |

A key that starts with `$` is quoted, as `"$set"`. A document may be read from a file of the project, as `pipeline = %json("queries/sales.json")%`.

The step stores:

| Field         | What it holds                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| `documents`   | The documents found, in order: for `find`, `aggregate` and the `findOneAnd` operations; otherwise `[]`    |
| `document`    | The first of them, or `null` when there is none                                                           |
| `count`       | The documents found or counted; for a write, those it inserted, matched, inserted by `upsert`, or deleted |
| `insertedIds` | The `_id` of each document inserted, by `insertOne`, `insertMany` or `upsert`, in order                   |
| `insertedId`  | The first of them, or `null`                                                                              |

- **Parameters.** A parameter is a whole string, `":name"`: a colon, then a letter or `_`, then letters, digits and `_`. `params` must give exactly the names the documents use, each with a value: `null` is MongoDB's `null`, and a value that is `undefined` must be written `?? null`. A name used twice is one parameter. A parameter is never part of a string, nor a key.
- **Values** are JSON data, and none may hold a key that starts with `$`, at any depth: `{ "$ne": null }` from a request fails with `MONGODB_INVALID_VALUE`, wherever it was to go. A value is copied before it is sent.
- **Types JSON lacks** are written as an object around a parameter, or a literal, whose one key names the type, as `_id` with `"$oid" = ":id"` below it: `"$oid"` for an ObjectId, of 24 hexadecimal digits; `"$date"` for a date, of ISO 8601 text with its offset, as `2026-11-23T10:00:00Z`, a day, or milliseconds since 1970; `"$numberLong"` for a 64-bit integer, of a whole number or its digits; `"$numberDecimal"` for a decimal, of a number or its digits; and `"$uuid"` for a UUID, of its text. Any other number is sent as a 32-bit integer when it is a whole number that fits, and otherwise as a double.
- **Where a parameter goes.** As the value of a field of a filter, or of a query operator, such as `$gt`, `$in` or `$regex`; as a value an update operator sets; in a document to insert or replace; and as a whole document, or list, to insert or replace: its value is sent as it is. In an aggregation expression, in `$expr`, a projection, or a stage other than `$match`, `$limit`, `$skip` and the parts of `$lookup`, `$facet`, `$unionWith`, `$graphLookup`, `$geoNear`, `$vectorSearch`, `$search` and `$searchMeta` that aren't expressions, its value is sent inside `$literal`, so that `"$status"` is text, not a field. A value of `$pull` must not be a document; `skip`, `limit`, `$limit` and `$skip` must be whole numbers, 0 or more.
- **Where a parameter can't go**: a whole filter, or one of `$and`, `$or`, `$nor` or `$elemMatch`; a whole update, or what an update operator holds; a pipeline or a stage; a sort; the new name in `$rename`; and the names of a stage, such as `$lookup`'s `from` or `$unwind`'s path. A query that puts one there doesn't start, naming the place, as `sort.total`; a step's own operation fails with `MONGODB_INVALID_QUERY`.
- **Refused**: `$where`, `$function` and `$accumulator`, which run JavaScript on the server, and in `aggregate`, `$out` and `$merge`, which write.
- **Collections that exist.** When the service starts, with `verify`, the connector checks that the collection of every query exists, and the service doesn't start when one doesn't, or when the database can't be reached. A step's own operation has its collection checked the first time it runs. Without `verify`, nothing is checked, and an insert makes a collection that doesn't exist.
- **One command per operation.** A change to one document is all or nothing. An operation on several, such as `updateMany` or `insertMany`, that fails part way has made some of its changes; the error of `insertMany`, which inserts in order, says how many. A write that timed out may have been made. A write whose result can't be given, such as a `findOneAndUpdate` whose document holds a 64-bit integer beyond 2^53, fails, and its error says MongoDB made the change.
- **`readOnly`** refuses every operation but `find`, `count` and `aggregate` before anything is sent, with `MONGODB_READ_ONLY`.
- **At most `maxDocuments` documents.** A `find` asks for one more, and a pipeline gets a `$limit` stage at its end that keeps one more: a result with more fails with `MONGODB_TOO_MANY_DOCUMENTS`, without the rest being read.
- **Retries.** With `retryCount`, an operation is tried again only when it can't have changed anything: when no server could be reached; when a server that isn't the primary refused it; and, for a read, when its connection failed or the server was in a state the driver's own retries wait out. Each retry emits `call.retried`. An operation that timed out isn't tried again, unless the driver knew no server all the while, which is `MONGODB_CONNECTION`: then nothing was sent. The driver's own retryable reads and writes stay as the uri says.

Each value is given as JSON data:

| BSON type                                                  | Value                                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Double, 32-bit integer                                     | A number                                                                         |
| 64-bit integer, decimal                                    | A number when it is exact; otherwise the step fails with `MONGODB_UNSAFE_NUMBER` |
| String, boolean, null                                      | As it is                                                                         |
| ObjectId                                                   | Its 24 hexadecimal digits, `"6b02bd200000000000000001"`                          |
| Date                                                       | ISO 8601 in UTC, `"2026-11-23T10:00:00.123Z"`                                    |
| UUID (binary, subtype 4)                                   | Its text, `"0f8fad5b-d9cb-469f-a165-70867728950e"`                               |
| Other binary                                               | Its bytes in Base64                                                              |
| Array, embedded document                                   | A list, an object                                                                |
| Anything else, such as a timestamp or a regular expression | MongoDB's relaxed Extended JSON, as `{ "$timestamp": { "t": 1, "i": 1 } }`       |

A number is never rounded: a 64-bit integer beyond 2^53, a decimal with more digits than a JavaScript number holds, a double that is `NaN` or infinite, and a date beyond what JavaScript holds fail with `MONGODB_UNSAFE_NUMBER`, naming the field, as `items.0.price`; convert it to text in the query, with `$toString` in a projection.

A step that fails has one of these error codes:

| Code                         | When                                                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MONGODB_INVALID_REQUEST`    | `params` misses a name the documents use, gives one they don't, gives a value that is `undefined`, or isn't an object; or `options` give a query and an operation     |
| `MONGODB_INVALID_QUERY`      | A step's own operation can't be read, as for a parameter where a name must be; its collection doesn't exist; or MongoDB refuses the query, as for an unknown operator |
| `MONGODB_INVALID_VALUE`      | A value isn't JSON data, holds a key that starts with `$`, isn't of the type its document names, or MongoDB can't convert it                                          |
| `MONGODB_CONSTRAINT`         | A unique index, or the collection's validation, refused a document                                                                                                    |
| `MONGODB_READ_ONLY`          | A write on a `readOnly` connector                                                                                                                                     |
| `MONGODB_PERMISSION`         | The user may not do it                                                                                                                                                |
| `MONGODB_CONNECTION`         | No server could be reached, the credentials were refused, or the connection was lost                                                                                  |
| `MONGODB_TIMEOUT`            | The attempt took longer than `timeout`                                                                                                                                |
| `MONGODB_TOO_MANY_DOCUMENTS` | A `find` or a pipeline found more than `maxDocuments`                                                                                                                 |
| `MONGODB_UNSAFE_NUMBER`      | A 64-bit integer, a decimal or a date can't be given exactly                                                                                                          |
| `MONGODB_ERROR`              | Anything else                                                                                                                                                         |

The error gives MongoDB's number for it, as `serverCode`, and its name, as `codeName`; and for a unique index, the index, as `index`, and the names of its fields, as `keys`. It never gives a value: a duplicate key is said as `a document with the same email exists, which the unique index 'customers_email' refuses`, a document that fails validation without MongoDB's details, and in any other message of MongoDB's, every document and quoted text is written `…`, except the quoted name of an operator. A workflow can't catch a step that fails, so a lookup that finds nothing gives `document = null`, and an update that matches nothing `count = 0`.

#### Queries of a MongodbConnector

An operation that the [ConnectorSteps](#connectorstep) of its [MongodbConnector](#mongodbconnector) run by its id, as `query = @order-by-id`. It is written `Query`, in the connector's `Queries`, and takes an id, unique among the connector's queries. [Manifest](../packages/components/connector-mongodb/manifest.yaml)

| Attribute                  | Value                                                                                           | Required              | Expression |
| -------------------------- | ----------------------------------------------------------------------------------------------- | --------------------- | ---------- |
| `description`              | String                                                                                          |                       | —          |
| `collection`               | The name of a collection                                                                        | Yes                   | —          |
| `operation`                | One of the operations above                                                                     | Yes                   | —          |
| `filter` and the documents | The documents the operation takes, as for a step's own; each a literal or a file of the project | As the operation says | —          |

A query that can't be read, such as one that gives a document its operation doesn't take, or a parameter where a name must be, stops the service from starting, naming the query and the place in it.

### Workflow

A named, ordered list of steps that takes parameters and returns a result. It takes an id, which handlers refer to. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                | Expression |
| ------------- | ---------------------------------------------------- | ---------- |
| `description` | String                                               | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` | At start   |

| Entry    | Holds                                                                                                                                                                                                                   | Required | Names in scope              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------- |
| `Params` | A [schema](#schemas) the parameters must match, with defaults; `Rules` they must meet besides                                                                                                                           |          | `config`, `params`          |
| `Result` | A [schema](#schemas) the result must match; `resolver`: what gives the result, per run                                                                                                                                  | Yes      | `config`, `params`, `state` |
| `Steps`  | Steps: [DataStep](#datastep), [HaltStep](#haltstep), [AssertStep](#assertstep), [DelayStep](#delaystep), [ConnectorStep](#connectorstep), [LogStep](#logstep), [WorkflowStep](#workflowstep), [BundleStep](#bundlestep) |          | `config`, `params`, `state` |

How a workflow runs:

1. It checks the parameters against the `Params` schema, and applies its defaults, and then against its `Rules`. Parameters that don't match, or don't meet a rule, are rejected, and the workflow doesn't start: an HTTP listener answers 400. A workflow without `Params` takes no parameters.
2. It runs the steps in order, skipping those whose [condition](#conditions-on-steps) gives `false`. A step that produces a value stores it in the state, under the step's id, checked against the step's [Result](#what-a-step-produces) if it gives one. A value of `undefined` is stored as `null`. A workflow without steps goes straight to its result.
3. Its result is what the `Result`'s `resolver` gives, else the value of the last step that produced one; a [HaltStep](#haltstep) that ends the workflow gives the result itself. The result is checked against the `Result`'s schema, and a result that doesn't match fails the workflow, a halt's result too. Every workflow gives a `Result` with a schema, so that its callers, such as handlers, steps, agents and MCP clients, know what they get; one whose result isn't checked says so with `type = "any"`.

```text
Workflow(check-id)
  Params: string
  Result: boolean
    resolver = {{ params.length === 36 }}
```

Values its schemas mark `sensitive` are left out of the events `workflow.started` and `workflow.completed`, and of the `step.completed` of a [HaltStep](#haltstep) that ends the workflow, since its result is the workflow's.

A step that fails ends the workflow, which fails with the step's error.

`logLevel` sets the app log's level while the workflow runs, for everything emitted meanwhile, including by the connectors its steps call. A step's own `logLevel` replaces it while that step runs.

#### Conditions on steps

Every step takes a `condition`, evaluated when the step's turn comes, with `config`, `params` and `state` in scope. The step runs only when it gives `true`; without one, it always runs.

```text
// Only customers with a loyalty account have points to look up.
ConnectorStep(loyalty)
  condition = {{ state.customer.body.loyaltyId !== null }}
  connector = @loyalty
  options
    method = "GET"
    path = {{ `/accounts/${state.customer.body.loyaltyId}` }}

// state.loyalty is null when the step above was skipped.
DataStep(points)
  resolver = {{ state.loyalty?.body.points ?? 0 }}
```

- A skipped step stores `null` under its id, so later steps can test for it. A [LogStep](#logstep), which never stores a value, stores nothing.
- A skipped step isn't the workflow's result: without a `resolver` in the `Result`, the result is the value of the last step that produced one.
- A condition must give `true` or `false`. Any other value, such as `[]` or `1`, fails the step with the error code `WORKFLOW_INVALID_CONDITION`; write `{{ state.order.items.length > 0 }}`, not `{{ state.order.items }}`. A condition that can't be evaluated fails the step too.
- A skipped [BundleStep](#bundlestep) runs neither its steps nor its `resolver`. A step inside a bundle reads in its condition what it reads in its other expressions.
- A skipped step emits `step.skipped` in place of `step.started` and `step.completed`.
- An [AssertStep](#assertstep)'s `condition` is different: it is the assertion, not whether the step runs, and it needn't give a boolean.

#### What a step produces

A step that stores a value can say what the value is, with a `Result`: a [schema](#schemas), as a workflow's `Result` is, without a `resolver`. It tells a reader what `state.<id>` holds, and the value is checked against it when the step has run:

```text
ConnectorStep(payment)
  connector = @payments
  options
    method = "POST"
    path = "/payments"
  // What the workflow reads of the response, which has other keys too.
  Result
    additionalProperties = true
    data:
      additionalProperties = true
      id: string
      retryAfterMs: integer = 0
```

- The step stores the checked value, with the schema's defaults applied: here `state.payment.data.retryAfterMs` is `0` when the response leaves it out.
- A value that doesn't match fails the step with the error code `WORKFLOW_STEP_INVALID_RESULT`, which says what is wrong, and the workflow fails: an HTTP listener answers 500. A value from another system is checked where it arrives, not in whichever expression reads it first.
- An object accepts only the properties it declares, so a `Result` that describes only part of a value says `additionalProperties = true`, as above.
- What the schema marks `sensitive` is left out of the step's `step.completed` event. A [WorkflowStep](#workflowstep) and an [AgentStep](#agentstep) also leave out what the `Result` of what they run marks, with or without a `Result` of their own.
- A skipped step's `null` isn't checked.
- Every step that stores a value takes one: `DataStep`, `ConnectorStep`, `WorkflowStep`, `BundleStep`, `DelayStep`, `AgentStep` and `PromptStep`, whose `Result` the model is asked for too. A `HaltStep` and a `LogStep` don't. A step's `Result` is optional, unlike a workflow's.

> **Not available yet.** Choosing one of several steps, loops, error handling and durable workflows.

### DataStep

Computes a value, and stores it in the state under the step's id. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute   | Value                                                                                                                                 | Required | Expression |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `logLevel`  | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          | At start   |
| `condition` | `true` or `false`: whether the step runs. Without it, the step always runs                                                            |          | Per step   |
| `Result`    | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          | —          |
| `resolver`  | Any value                                                                                                                             | Yes      | Per step   |

### HaltStep

Ends the workflow early: whenever it runs, so its `condition` says when. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute   | Value                                                  | Required | Default      | Expression |
| ----------- | ------------------------------------------------------ | -------- | ------------ | ---------- |
| `logLevel`  | `trace`, `debug`, `info`, `warn`, `error` or `fatal`   |          |              | At start   |
| `condition` | `true` or `false`: whether the step runs, and so halts |          | Always halts | Per step   |
| `resolver`  | Any value: the workflow's result                       |          | `null`       | Per step   |

When the step runs, the workflow ends, and its result is the value of `resolver`, in place of what the `Result`'s resolver would give; it is still checked against the `Result`'s schema. When its condition gives `false`, the step is skipped, as any step is: it stores `null`, and the workflow goes on.

### AssertStep

Checks something the workflow relies on, and fails the workflow as an internal error when it doesn't hold. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                                                    | Required | Expression |
| ------------- | ---------------------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                                   |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                     |          | At start   |
| `condition`   | Any value: truthy when all is as it should be                                            | Yes      | Per step   |
| `message`     | A string that isn't empty: what must hold, such as "Every customer must have an address" |          | —          |
| `data`        | Any value: what explains a failure, evaluated only when the condition doesn't hold       |          | Per step   |

```text
ConnectorStep(stock)
  connector = @warehouse
  options
    method = "GET"
    path = {{ `/stock/${params.item}` }}

// The warehouse knows every item the shop sells.
AssertStep(stock-known)
  condition = {{ state.stock.data.item === params.item }}
  message = "The warehouse must know every item the shop sells"
  data
    item = {{ params.item }}
    status = {{ state.stock.status }}
```

- The step runs every time: unlike every other step's, its `condition` is the assertion, not whether the step runs. It holds when it gives a truthy value, so `{{ state.customer.data }}` asserts that there is one; it fails on `false`, `null`, `undefined`, `0`, `NaN` and `""`.
- When the condition holds, the step produces no value: it leaves the state and the workflow's result as they were.
- When it doesn't, the step emits `assertion.failed`, an `error` record that says which step failed and in which workflow, where its condition is in the script, what the condition gave, and the step's `message` and `data`. Then it fails the workflow with the error code `WORKFLOW_ASSERTION_FAILED`, whose message says the same, without the `data`.
- A failed assertion is an internal error, a mistake in the workflow or in something it relies on, not in the request: an HTTP listener answers 500, and the client learns nothing more. To end a workflow on purpose, with a result of its own, use a [HaltStep](#haltstep).
- `message` is a plain value, so that a reviewer reads it in the script. `data` is written to the log as it is, so leave out what is secret.

### DelayStep

Waits a number of milliseconds, and stores that number in the state under the step's id. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                                                                                                 | Required | Expression |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                                                                                |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          | At start   |
| `condition`   | `true` or `false`: whether the step runs. Without it, the step always runs                                                            |          | Per step   |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          | —          |
| `duration`    | Integer from 0 to 2147483647: milliseconds                                                                                            | Yes      | Per step   |

```text
DelayStep(backoff)
  duration = {{ params.retryAfterSeconds * 1000 }}
```

The step stores the duration it was given, not the time it measured, so a later step can read it, as `state.backoff` here. A duration written as a number is checked by `tessere validate`. A computed one that isn't a whole number in that range fails the step with `WORKFLOW_INVALID_DELAY`. The wait happens in the service's process: it holds the run, and doesn't survive a restart.

### BundleStep

Groups steps. It runs them one after another, or all at once if `concurrent` is `true`, and once all of them have finished, stores what its `resolver` builds from their values in the state under the bundle's id. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Entry         | Value                                                                                                                                 | Required | Default     | Expression |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------- | ---------- |
| `description` | String                                                                                                                                |          |             | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          |             | At start   |
| `condition`   | `true` or `false`: whether the step runs                                                                                              |          | Always runs | Per step   |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          |             | —          |
| `concurrent`  | `true` to run the steps all at once                                                                                                   |          | `false`     | —          |
| `Steps`       | One or more steps, of any type, bundles too                                                                                           | Yes      |             | —          |
| `resolver`    | Any value: the bundle's value                                                                                                         | Yes      |             | Per step   |

```text
BundleStep(profile)
  concurrent = true
  Steps
    ConnectorStep(user)
      connector = @users
      options
        method = "GET"
        path = {{ `/users/${params.userId}` }}
    ConnectorStep(orders)
      connector = @orders
      options
        method = "GET"
        path = {{ `/orders?user=${params.userId}` }}
  resolver = {{ ({ name: state.user.body.name, orders: state.orders.body }) }}
```

What `state` holds, besides `config` and `params`, which every step and resolver reads:

| Where                         | `state` holds                                                      |
| ----------------------------- | ------------------------------------------------------------------ |
| A step of a bundle            | The steps before the bundle, and the bundle's steps before it      |
| A step of a concurrent bundle | The steps before the bundle                                        |
| The bundle's `resolver`       | The steps before the bundle, and every step of the bundle          |
| A step after the bundle       | The steps before it, with the bundle's value under the bundle's id |

The steps of a bundle are its own: the steps after it read `state.profile`, not `state.user`. Step ids must differ across the whole workflow, inside bundles too, or `tessere validate` reports `DSL_DUPLICATE_ID`.

If a step fails, the bundle and the workflow fail, and the app log names the step that failed. In a concurrent bundle, that happens at once: the other steps go on until they end, and their results are discarded. A [HaltStep](#haltstep) in a bundle ends the workflow, and the bundle's `resolver` doesn't run. If several steps of a concurrent bundle halt, the first of them in the script gives the result.

### ConnectorStep

Calls a connector, and stores its response in the state under the step's id. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                                                                                                 | Required | Expression            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------- |
| `description` | String                                                                                                                                |          | —                     |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          | At start              |
| `condition`   | `true` or `false`: whether the step runs. Without it, the step always runs                                                            |          | Per step              |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          | —                     |
| `connector`   | A reference to a connector                                                                                                            | Yes      | —                     |
| `options`     | An object: the request, whose fields the connector's type declares                                                                    |          | As the connector says |

A step gives its connector's request in `options`, and only there. Each connector type declares what its `options` hold, and `tessere validate` checks them against it: their fields, the values written as literals, their references, the fields they require, and where an expression may be written. An expression in `options` is evaluated each time the step runs, with `config`, `params` and `state` in scope. `options` left out are checked as an empty object, so a connector that requires a field reports it missing. These rules are a draft, from [the proposal for the Postgres connector](proposals/postgres.md#9-declared-requests).

For an [HttpConnector](#httpconnector), `options` are its request, and the step stores its response. For an [OpenApiConnector](#openapiconnector), `options` name an operation of its document and give its parameters and its body, and the step stores the response. For an [McpConnector](#mcpconnector), `options` name a tool and give its `arguments`, and the step stores what the tool gave. For a [FilesystemConnector](#filesystemconnector), `options` name an `operation`, such as `read`, and give its arguments, and the step stores what it gave. For a [PostgresConnector](#postgresconnector) or a [MysqlConnector](#mysqlconnector), `options` name one of its queries or give SQL, with the values of its parameters, and the step stores the rows. For a [MongodbConnector](#mongodbconnector), `options` name one of its queries or give an operation, with the values of its parameters, and the step stores the documents. Every field of an HttpConnector's, an McpConnector's and a FilesystemConnector's may be an expression; the `operationId`, `method` and `path` of an OpenApiConnector's, the SQL of the two SQL connectors, and the documents of a MongodbConnector, may not.

### LogStep

Writes one record to the app log, with a level, a message and data of the author's choosing. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                | Required | Default     | Expression |
| ------------- | ---------------------------------------------------- | -------- | ----------- | ---------- |
| `description` | String                                               |          |             | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` |          |             | At start   |
| `condition`   | `true` or `false`: whether the step runs             |          | Always runs | Per step   |
| `level`       | `trace`, `debug`, `info`, `warn`, `error` or `fatal` | Yes      |             | —          |
| `message`     | A string that isn't empty                            | Yes      |             | —          |
| `data`        | Any value: the record's data                         |          |             | Per step   |

Each time the step runs, it emits the event `outcome.logged` with its level, message and data; with a `condition`, it runs only when the condition gives `true`. The record is written if its level is at or above the level that applies where the step runs. `level` and `message` are plain values, so that they are known before the service runs. The step produces no value: it leaves the state and the workflow's result as they were, and stores nothing when it is skipped either.

### WorkflowStep

Runs another workflow, and stores its result in the state under the step's id. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                                                                                                 | Required | Expression |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                                                                                |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          | At start   |
| `condition`   | `true` or `false`: whether the step runs. Without it, the step always runs                                                            |          | Per step   |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          | —          |
| `workflow`    | A reference to a workflow                                                                                                             | Yes      | —          |
| `params`      | The workflow's parameters; as an object, its keys are checked against its `Params`                                                    |          | Per step   |

```text
WorkflowStep(address)
  workflow = @lookup-address
  params
    customerId = {{ params.customerId }}
```

The other workflow checks its parameters as it does for a handler. If it rejects them, the step fails with `WORKFLOW_STEP_INVALID_PARAMS`, and so does the workflow that runs it: the client's request was valid, and the script gave the wrong values, so an HTTP listener answers 500, not 400. The other workflow emits its own events, with its own id and its steps' ids. What its `Result` marks `sensitive` is left out of the step's `step.completed`, as it is from its own `workflow.completed`. Workflows that call each other in a cycle, or one that calls itself, are rejected with `DSL_REFERENCE_CYCLE`.

### AnthropicModel

Claude models, through the Anthropic API, for agents and prompt steps. It takes an id, which they refer to. [Manifest](../packages/components/model-anthropic/manifest.yaml)

| Entry                     | Value                                                                         | Required | Default  | Expression |
| ------------------------- | ----------------------------------------------------------------------------- | -------- | -------- | ---------- |
| `description`             | String                                                                        |          |          | —          |
| `Config.apiKey`           | String                                                                        | Yes      |          | At start   |
| `Config.model`            | The model's id, such as `claude-opus-5-5`                                     | Yes      |          | At start   |
| `Config.effort`           | `low`, `medium`, `high`, `xhigh` or `max`                                     |          |          | —          |
| `Config.maxTokens`        | Integer, the most tokens one reply may have                                   |          | `16000`  | At start   |
| `Config.timeout`          | Integer, milliseconds one call may take                                       |          | `120000` | At start   |
| `Config.retryCount`       | Integer, how many times a call that fails for a passing reason is tried again |          | `2`      | At start   |
| `Config.baseUrl`          | URI of another address for the API                                            |          |          | At start   |
| `Config.structuredOutput` | Boolean, whether the final answer is asked for as structured output           |          | `true`   | —          |

### OpenAIModel

OpenAI models, through the OpenAI Responses API. It takes an id. Its `Config` has the same entries as [AnthropicModel](#anthropicmodel)'s, with `organization`, the organization the calls are billed to, and `effort` of `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. [Manifest](../packages/components/model-openai/manifest.yaml)

### BedrockModel

Models on Amazon Bedrock, such as Claude, Amazon Nova or Llama, through the Converse API. It takes an id. Its `Config` has the same entries as [AnthropicModel](#anthropicmodel)'s, except that `apiKey` is optional, with these besides. Without `apiKey` or a key pair, the calls are signed with the default AWS credentials, such as the role the service runs as. [Manifest](../packages/components/model-bedrock/manifest.yaml)

| Entry                    | Value                                                                         | Required | Default | Expression |
| ------------------------ | ----------------------------------------------------------------------------- | -------- | ------- | ---------- |
| `Config.region`          | The AWS region, such as `us-east-1`                                           | Yes      |         | At start   |
| `Config.model`           | The model's id, an inference profile's id, or an ARN                          | Yes      |         | At start   |
| `Config.apiKey`          | String, a Bedrock API key                                                     |          |         | At start   |
| `Config.accessKeyId`     | String, with `secretAccessKey` the credentials that sign the calls            |          |         | At start   |
| `Config.secretAccessKey` | String                                                                        |          |         | At start   |
| `Config.sessionToken`    | String, the session token of temporary credentials                            |          |         | At start   |
| `Config.promptCaching`   | Boolean, whether the instructions and the conversation are marked for caching |          | `true`  | —          |

### Agent

A workflow whose steps a model chooses at run time. It takes an id, which handlers, steps and other agents refer to. [Manifest](../packages/components/agent/manifest.yaml)

| Entry           | Value                                                                                           | Required | Default        | Expression |
| --------------- | ----------------------------------------------------------------------------------------------- | -------- | -------------- | ---------- |
| `description`   | String, also the tool's description when another agent calls it                                 |          |                | —          |
| `logLevel`      | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                            |          |                | At start   |
| `model`         | A reference to a model                                                                          | Yes      |                | —          |
| `instructions`  | String: the system prompt                                                                       | Yes      |                | At start   |
| `prompt`        | The message the model answers                                                                   |          | params as JSON | Per run    |
| `messages`      | A list of `{ role, text }`: earlier turns                                                       |          |                | Per run    |
| `Params`        | A [schema](#schemas) of its parameters, with `Rules`, as a workflow's                           |          | None           | —          |
| `Result`        | A [schema](#schemas) of its answer                                                              |          | Text           | —          |
| `Tools`         | `Workflow(@id)` and `Agent(@id)`, each with `description` and `params`; `Connector(@id)`, below |          | None           | Per run    |
| `maxTurns`      | Integer                                                                                         |          | `10`           | At start   |
| `timeout`       | Integer, milliseconds                                                                           |          | `120000`       | At start   |
| `tokenBudget`   | Integer, tokens, with the agents it calls and the prompt steps of its tools                     |          | None           | At start   |
| `parallelTools` | Boolean                                                                                         |          | `true`         | —          |

Expressions in `prompt`, `messages` and the tools' `params` read `config` and `params`. A tool's `params` are values the model neither chooses nor sees; their keys must be parameters of what the tool calls. A key stays bound in a run in which its value is undefined, such as one read from a parameter the agent wasn't given: the model still doesn't see it, and a call of the tool fails without running it.

A `tokenBudget` counts the tokens of every model call of a run, read and written, those read from the provider's cache included. It is checked before each call, so a run can go over it by the calls in flight when it runs out. When a run ends, at its `timeout` or because nobody follows it any more, the agents it called end too, as `AGENT_CANCELLED`, and so do the calls of the prompt steps in its tools' workflows; the other steps of those workflows finish on their own.

`Connector(@id)` offers the tools of a connector that provides them, such as an [McpConnector](#mcpconnector). The agent lists them when a run starts, and the model sees each one with the name, description and input the connector's system gives it. A connector that provides no tools, such as an `HttpConnector`, is refused when the service starts.

| Attribute | Value                                                                            | Default   |
| --------- | -------------------------------------------------------------------------------- | --------- |
| `include` | A list of the names of the tools to offer, as the connector's system names them  | All tools |
| `prefix`  | Letters, digits, `_` and `-`, put before each name the model sees, such as `gh_` | None      |

A run ends with `AGENT_TOOLS_UNAVAILABLE` when the tools can't be listed, a tool in `include` isn't listed, or a name, with the prefix, isn't 1 to 64 letters, digits, `_` and `-`; and with `AGENT_TOOL_CONFLICT` when two of its tools have the same name. A tool that reports a failure gives the model what the tool said; a call that fails otherwise, an error without details. A call still running when the run times out or is cancelled is stopped.

### AgentStep

Runs an agent, and stores its result in the state under the step's id. It takes an id. [Manifest](../packages/components/agent/manifest.yaml)

| Attribute     | Value                                                                                                                                 | Required | Expression |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                                                                                |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          | At start   |
| `condition`   | `true` or `false`: whether the step runs. Without it, the step always runs                                                            |          | Per step   |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          | —          |
| `agent`       | A reference to an agent                                                                                                               | Yes      | —          |
| `params`      | The agent's parameters, checked against its `Params`                                                                                  |          | Per step   |

The agent checks its parameters as it does for a handler. If it rejects them, the step fails with `WORKFLOW_STEP_INVALID_PARAMS`, as a [WorkflowStep](#workflowstep) does, and so does the workflow that runs it: the script gave the wrong values, so an HTTP listener answers 500, not 400. What the agent's `Result` marks `sensitive` is left out of the step's `step.completed`.

### PromptStep

Asks a model once, and stores its answer in the state under the step's id: the text, or the value its `Result` describes. It takes an id. [Manifest](../packages/components/agent/manifest.yaml)

| Entry          | Value                                                                                                     | Required | Expression |
| -------------- | --------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description`  | String                                                                                                    |          | —          |
| `logLevel`     | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                      |          | At start   |
| `condition`    | `true` or `false`: whether the step runs. Without it, the step always runs                                |          | Per step   |
| `model`        | A reference to a model                                                                                    | Yes      | —          |
| `instructions` | String: the system prompt                                                                                 |          | At start   |
| `prompt`       | The message                                                                                               | Yes      | Per step   |
| `Result`       | A [schema](#schemas) of the answer, which the model is asked for, and which the answer is checked against |          | —          |

In a workflow that an agent runs as a tool, the step spends from the agent's `tokenBudget`, and fails with `AGENT_BUDGET` when nothing is left. When the agent's run ends, the step's call is stopped, and the step fails with `AGENT_CANCELLED`.

### McpListener

Lets agents elsewhere use workflows and agents as tools, over the Model Context Protocol. It takes an id. [Manifest](../packages/components/listener-mcp/manifest.yaml)

| Entry                 | Value                                                                              | Required | Default   | Expression  |
| --------------------- | ---------------------------------------------------------------------------------- | -------- | --------- | ----------- |
| `description`         | String                                                                             |          |           | —           |
| `Session`             | Attributes of each request's session, from `request`                               |          |           | Per request |
| `Config.port`         | Integer                                                                            | Yes      |           | At start    |
| `Config.host`         | String                                                                             |          | `0.0.0.0` | At start    |
| `Config.path`         | String starting with `/`                                                           |          | `/mcp`    | At start    |
| `Config.drainTimeout` | Integer, milliseconds                                                              |          | `10000`   | At start    |
| `Tools`               | `Workflow(@id)` and `Agent(@id)`, each with `description`, `params` and `Progress` | Yes      |           | Per request |

`request` holds the MCP request's `method`, `path` and `headers`. A tool's `params` read `request` and `session`. A key of them stays bound for a request in which its value is undefined, such as one read from a header the request doesn't have: the client doesn't see the parameter, and a call of the tool is rejected, as `tool.rejected` with the reason `mapping`.

A tool's `Progress` block tells a client that asks for progress on a call, with a progress token, of the run's events, as progress notifications before the result. It takes `events`, `nested` and [Event](#event) blocks, as a [Stream](#stream) does, but no `nestedText`: an agent's text isn't sent over MCP. A notification's message is the event's message, its name and its public data as JSON, or what an `Event` block's `data` gives: a string as it is, anything else as JSON.

### ScheduleListener

Starts workflows and agents on a timetable, written as cron expressions. It takes an id. A draft, described in [the proposal](proposals/schedule-listener.md). [Manifest](../packages/components/listener-schedule/manifest.yaml)

| Entry                 | Value                                                                                                   | Required | Default | Expression |
| --------------------- | ------------------------------------------------------------------------------------------------------- | -------- | ------- | ---------- |
| `description`         | String                                                                                                  |          |         | —          |
| `enabled`             | Boolean: whether any of its schedules is due                                                            |          | `true`  | At start   |
| `Session`             | Attributes of each run's session, from `schedule`                                                       |          |         | Per run    |
| `Config.timezone`     | String: the time zone of the schedules that name none, of the IANA database, such as `Europe/Amsterdam` |          | `UTC`   | At start   |
| `Config.drainTimeout` | Integer, milliseconds: how long runs in flight get to finish when the service stops                     |          | `10000` | At start   |
| `Schedules`           | [Schedule](#schedule) blocks                                                                            | Yes      |         | Per run    |

Each time a schedule is due is handled in an execution of its own, as a request is, with `schedule` in scope:

| `schedule.` | Value                                                                     |
| ----------- | ------------------------------------------------------------------------- |
| `id`        | The schedule's id                                                         |
| `cron`      | Its cron expression                                                       |
| `timezone`  | The time zone it is read in                                               |
| `time`      | When the run was due, ISO 8601 in UTC, such as `2026-11-23T06:00:00.000Z` |
| `date`      | The day it was due, in the schedule's time zone, as `YYYY-MM-DD`          |

In that execution the listener runs the schedule's workflow or agent, and keeps its result as `workflow` or `agent`. Nothing waits for the answer, so each time ends with an event: `run.completed`, `run.rejected`, `run.failed` or `run.skipped` ([ScheduleListener events](#schedulelistener-events)).

A run never starts before its time. A run that starts late, such as after the host was suspended, runs once, and the times missed meanwhile, or while the service wasn't running, aren't run. Every instance of a service runs every schedule: turn the schedules off with `enabled` on all instances but one.

When the service stops, the listener stops waiting for new times, and lets the runs in flight finish for up to `drainTimeout` milliseconds.

### Schedule

One line of a [ScheduleListener](#schedulelistener)'s timetable: a cron expression, and the workflow or agent to run when it is due. It takes an id.

| Entry                           | Value                                                                            | Required         | Default        | Expression |
| ------------------------------- | -------------------------------------------------------------------------------- | ---------------- | -------------- | ---------- |
| `description`                   | String                                                                           |                  |                | —          |
| `cron`                          | String: when it is due                                                           | Yes              |                | At start   |
| `timezone`                      | String: the time zone of its times                                               |                  | The listener's | At start   |
| `overlap`                       | `skip` or `allow`: what happens when it is due while its last run is still going |                  | `skip`         | —          |
| `enabled`                       | Boolean: whether it is ever due                                                  |                  | `true`         | At start   |
| `Workflow(@id)` or `Agent(@id)` | The call it makes, with `params`, checked against the `Params` of what it calls  | Yes, exactly one |                | Per run    |

`cron` has five fields, minute, hour, day of month, month and day of week, or six with seconds first:

| Field        | Values                                          | Also                                                   |
| ------------ | ----------------------------------------------- | ------------------------------------------------------ |
| Second       | `0`–`59`                                        | Only in six fields, first                              |
| Minute       | `0`–`59`                                        |                                                        |
| Hour         | `0`–`23`                                        |                                                        |
| Day of month | `1`–`31`                                        | `L`, the last day; `15W`, the weekday nearest the 15th |
| Month        | `1`–`12`, or `JAN`–`DEC`                        |                                                        |
| Day of week  | `0`–`7`, or `SUN`–`SAT`; `0` and `7` are Sunday | `5#2`, the second Friday; `FRI#L`, the last Friday     |

Each field takes `*`, a list (`1,15`), a range (`MON-FRI`) and a step (`*/15`). `@yearly`, `@annually`, `@monthly`, `@weekly`, `@daily`, `@midnight` and `@hourly` may stand for the whole expression. When both a day of month and a day of week are given, either makes the day due: `0 9 1 * MON` is due on the 1st, and on every Monday.

A schedule's times are wall-clock times in its time zone. On the days the clocks change, a time written without `*` or a step in its seconds, minutes and hours, such as `30 2 * * *` or `0 9,17 * * *`, runs once: when the clocks skip it, at the first time after the gap, and when they repeat it, the first time. Other times are intervals, such as `*/15 * * * *`: those the clocks skip don't run, and those they repeat run twice.

`overlap = "skip"` leaves out a time that is due while the schedule's last run is still going, with `run.skipped`, and `overlap = "allow"` runs it alongside.

An expression that isn't valid, including one of seven fields and `@reboot`, one that is never due, such as `0 0 30 2 *`, and a time zone that isn't one stop `tessere run` with an error that names the schedule and its line. `tessere validate` doesn't check them yet. A schedule that is turned off is checked too.

### FilesystemListener

Starts workflows and agents when files are created, changed or deleted in a directory. It takes an id. A draft, described in [the proposal](proposals/filesystem.md). [Manifest](../packages/components/listener-filesystem/manifest.yaml)

| Entry                 | Value                                                                                                              | Required | Default | Expression |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ | -------- | ------- | ---------- |
| `description`         | String                                                                                                             |          |         | —          |
| `enabled`             | Boolean: whether it watches anything                                                                               |          | `true`  | At start   |
| `Session`             | Attributes of each run's session, from `file`                                                                      |          |         | Per run    |
| `Config.root`         | String: the directory it watches, anywhere on the host: absolute, or relative to the directory the service runs in | Yes      |         | At start   |
| `Config.createRoot`   | Boolean: whether to create the root when it doesn't exist                                                          |          | `false` | At start   |
| `Config.settle`       | Integer, milliseconds a file's size must stay the same before a change to it is handled; `0` for at once           |          | `2000`  | At start   |
| `Config.poll`         | Integer, milliseconds between looks at the files, for a filesystem that sends no notifications; `0` to use them    |          | `0`     | At start   |
| `Config.concurrency`  | Integer, 1 or more: how many runs happen at the same time                                                          |          | `4`     | At start   |
| `Config.drainTimeout` | Integer, milliseconds: how long runs in flight get to finish when the service stops                                |          | `10000` | At start   |
| `Watchers`            | [Watcher](#watcher) blocks                                                                                         | Yes      |         | Per run    |

Each change that a watcher handles is handled in an execution of its own, as a request is, with `file` in scope:

| `file.`    | Value                                                                    |
| ---------- | ------------------------------------------------------------------------ |
| `watcher`  | The id of the watcher that handles it                                    |
| `event`    | `created`, `changed` or `deleted`                                        |
| `path`     | The file's path relative to the root, such as `inbox/order-7.json`       |
| `name`     | Its name, such as `order-7.json`                                         |
| `dir`      | Its directory relative to the root, such as `inbox`, or `.` for the root |
| `ext`      | Its extension, with the dot, such as `.json`, or `""`                    |
| `size`     | Its size in bytes, when the change was seen. Not given for `deleted`     |
| `modified` | When it was last modified, ISO 8601 in UTC. Not given for `deleted`      |
| `time`     | When the listener saw the change, ISO 8601 in UTC                        |

In that execution the listener runs the watcher's workflow or agent, and keeps its result as `workflow` or `agent`. Nothing waits for the answer, so each change ends with an event: `run.completed`, `run.rejected` or `run.failed` ([FilesystemListener events](#filesystemlistener-events)). The listener doesn't read the file: a workflow reads it with a [FilesystemConnector](#filesystemconnector) whose root is the same, which takes `file.path` as it is.

- **Files still being written** aren't handled until their size has stayed the same for `settle` milliseconds. A file written under another name and renamed into place is complete as soon as it appears, so `settle = 0` is safe when every writer does that.
- **The changes to one file** are handled one after another, in order, and a `changed` that is waiting absorbs any later `changed`. At most `concurrency` runs happen at once; the other changes wait.
- **A move** within the root is `deleted` at its old path and `created` at its new one.
- **Links** aren't reported, and linked directories aren't looked into, so nothing outside the root is seen. A directory a watcher watches that is a link stops the service from starting.
- **While the service is stopped**, nothing is seen. A watcher with `existing = true` handles the files there when the listener starts.
- **Every instance** that watches a shared directory sees every change: turn the listener off with `enabled` on all instances but one.

A root that doesn't exist, unless `createRoot = true`, stops the service from starting. When the service stops, the listener stops watching, drops the changes that haven't started, and lets the runs in flight finish for up to `drainTimeout` milliseconds.

### Watcher

One kind of file a [FilesystemListener](#filesystemlistener) reacts to: patterns, the kinds of change, and the workflow or agent to run. It takes an id.

| Entry                           | Value                                                                                       | Required         | Default              | Expression |
| ------------------------------- | ------------------------------------------------------------------------------------------- | ---------------- | -------------------- | ---------- |
| `description`                   | String                                                                                      |                  |                      | —          |
| `paths`                         | A list of patterns, relative to the root: the files it matches                              | Yes              |                      | —          |
| `ignore`                        | A list of patterns: the files it leaves out                                                 |                  |                      | —          |
| `on`                            | A list of `created`, `changed` and `deleted`: the kinds of change it takes                  |                  | `[created, changed]` | —          |
| `existing`                      | Boolean: whether the files it matches that are there when the listener starts are `created` |                  | `false`              | —          |
| `enabled`                       | Boolean: whether it matches anything                                                        |                  | `true`               | At start   |
| `Workflow(@id)` or `Agent(@id)` | The call it makes, with `params`, checked against the `Params` of what it calls             | Yes, exactly one |                      | Per run    |

The first watcher, in order, whose `paths` match a file's path, whose `ignore` doesn't, and whose `on` takes the change, handles it; a change no watcher handles is left out.

| Pattern              | Matches                                                |
| -------------------- | ------------------------------------------------------ |
| `config/prices.yaml` | That one file                                          |
| `inbox/*.json`       | The JSON files directly in `inbox/`                    |
| `inbox/**/*.csv`     | The CSV files in `inbox/` and every directory below it |
| `inbox/*.{json,csv}` | Either                                                 |
| `report-??.txt`      | `report-01.txt`, but not `report-1.txt`                |
| `**`                 | Any file under the root                                |

A name that starts with a dot, as temporary files' do, is matched only by a pattern that names the dot, such as `inbox/.*`. A pattern that is absolute, that holds `..` or `\`, or that starts with `!` stops `tessere run` with an error that names the watcher and its line; `tessere validate` doesn't check them yet. Only the directory part of each pattern is watched, such as `inbox` for `inbox/*.json`, and one that doesn't exist yet is watched for.

### TestSuite

The root block of a test file, `<name>.test.tess`, which `tessere test` checks as a block of the script's `Project`: its references are to the script's definitions, and its expressions read the script's `Config`. A `TestSuite` can hold suites of its own, at any depth, as Jest's `describe` does. A nested suite takes an id, which the report names it by and `--only` can name; the file's own takes none. A draft, described in [the proposal](proposals/testing.md). [Manifest](../packages/components/test/manifest.yaml)

| Entry                         | Value                                                                                                                                                                                       | Required | Default | Expression |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- | ---------- |
| `description`                 | String. The file's suite's is shown in the report before its path                                                                                                                           |          |         | —          |
| `env`                         | Strings, by name: the environment variables and secrets the script's placeholders read, the only ones they read. A nested suite's replace those of the suites around it with the same names |          |         | —          |
| `fixtures`                    | Values by name, literals or files, that the tests of the suite read as `fixtures.<name>`, at any depth. A nested suite's replace those of the suites around it with the same names          |          |         | —          |
| `Mocks`                       | [Mocks](#mocks) for every test of the suite, at any depth, which add to those around it                                                                                                     |          |         | —          |
| `Test` and `TestSuite` blocks | [Test](#test) blocks, and suites nested in it, written directly in `TestSuite`, each with an id, in the order they run                                                                      | Yes      |         | —          |

### Test

One test: a call, and what it must give. It takes an id, unique in its file.

| Entry                                            | Value                                                                                                            | Required         | Default | Expression |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ---------------- | ------- | ---------- |
| `description`                                    | String                                                                                                           |                  |         | —          |
| `env`                                            | Strings, by name, which replace those of the suites around it with the same names                                |                  |         | —          |
| `fixtures`                                       | Values by name, which replace those of the suites around it with the same names                                  |                  |         | —          |
| `Mocks`                                          | [Mocks](#mocks) of its own, whose calls are tried before those of the suites around it, for the same definitions |                  |         | —          |
| `Workflow(@id)`, `Agent(@id)` or `Listener(@id)` | Its call: see below                                                                                              | Yes, exactly one |         |            |
| `Expect`                                         | [Expect](#expect): what the call must give. Without it, the call must complete                                   |                  |         |            |

| Call            | Entry    | Value                                                                                                                               | Expression |
| --------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `Workflow(@id)` | `params` | The workflow's parameters, checked against its `Params`                                                                             | At start   |
|                 | `step`   | String: the id of one of its steps, at any depth, to run that step only                                                             | —          |
|                 | `state`  | The values the steps before `step` would have stored, by their ids                                                                  | At start   |
| `Agent(@id)`    | `params` | The agent's parameters, checked against its `Params`                                                                                | At start   |
| `Listener(@id)` | `event`  | Required: the event, of the shape its listener type takes, checked against it ([Testing a listener](testing.md#testing-a-listener)) | At start   |

Every connector and model of the script is replaced in a test, by its mock, or by one that refuses every call; the script's `Logger` is replaced, and no listener starts. Only what the test uses is built.

### Expect

What a test's call must give. Each value is an example: an object checks only the keys it gives, a list its length and each entry, and any other value must be equal.

| Entry          | Value                                                                                                   | Expression |
| -------------- | ------------------------------------------------------------------------------------------------------- | ---------- |
| `outcome`      | `completed`, `rejected` or `failed`, and for a step `skipped` or `halted`. `completed` if not given     | —          |
| `result`       | A workflow's or an agent's result, or a halting step's                                                  | At start   |
| `value`        | A step's value                                                                                          | At start   |
| `state`        | The values of the steps that ran, by their ids                                                          | At start   |
| `reply`        | A listener's reply                                                                                      | At start   |
| `error`        | The error the call ended with: its `message`, its `code`, and its other fields, such as `problems`      | At start   |
| `that`         | Boolean: must give `true`. Reads `outcome`, `result`, `value`, `state`, `reply`, `error` and `fixtures` | Per test   |
| `Check` blocks | [Check](#check) blocks, written directly in `Expect`                                                    | —          |

### Check

Compares one value of what a test's call gave with matchers, each of which must hold. It takes an optional id, which names it in the report.

| Entry                                                              | Value                                                                                            | Expression |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------- |
| `value`                                                            | Required: the value, from `outcome`, `result`, `value`, `state`, `reply`, `error` and `fixtures` | Per test   |
| `equals`                                                           | Equal to it entirely                                                                             | At start   |
| `like`                                                             | Matches it as an example                                                                         | At start   |
| `oneOf`                                                            | List: equal to one of its values                                                                 | At start   |
| `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual` | Number                                                                                           | At start   |
| `closeTo`, `tolerance`                                             | Numbers: differs by less than `tolerance`, 0.005 if not given                                    | At start   |
| `length`                                                           | Integer: the entries of a list, or the characters of a text                                      | At start   |
| `contains`                                                         | A list's entry, matched as an example, or a text's part                                          | At start   |
| `matches`                                                          | String: a regular expression that must match the whole text                                      | At start   |
| `startsWith`, `endsWith`                                           | String                                                                                           | At start   |
| `type`                                                             | `string`, `number`, `integer`, `boolean`, `object`, `array` or `null`                            | At start   |
| `defined`                                                          | Boolean: `true` for anything but `undefined`, `false` for `undefined`                            | At start   |
| `not`                                                              | Matchers, none of which may hold                                                                 | —          |

A matcher given a value of another type fails rather than converts it.

### Mocks

The definitions of the script that a test replaces, by their ids, written directly in `Mocks`.

| Mock             | Entries                                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Connector(@id)` | `Call` blocks; `tools`, for a connector that offers tools: each with its `name`, `description` and `input`; `replace` |
| `Workflow(@id)`  | `Call` blocks; `replace`                                                                                              |
| `Agent(@id)`     | `Call` blocks; `replace`                                                                                              |
| `Model(@id)`     | `Reply` blocks, one for each time the model is asked, in order                                                        |

A `Call` takes an optional id. Calls are tried in order, and the first that matches, and isn't used up, answers. For the same definition, a test's calls are tried first, then those of each suite around it, from the innermost out, and the file's last. A mock of a connector, a workflow or an agent that says `replace = true` replaces the mocks of the same definition around it instead; a mock of a model always does, since its replies are one conversation. A mock's other entries, such as a connector's `tools`, replace those around it.

| `Call` of a connector | Value                                                                                                   | Expression |
| --------------------- | ------------------------------------------------------------------------------------------------------- | ---------- |
| `times`               | Integer: how many times it must be made. Any number of times, none included, if not given               | —          |
| `request`             | An example of the requests it answers, checked against the connector's request, with every key optional | At start   |
| `condition`           | Boolean: whether it answers a request. Reads `request`                                                  | Per call   |
| `response`            | What the connector gives, checked against its response, with its defaults. Reads `request`              | Per call   |
| `error`               | Instead of a `response`: `message`, and `code` and other fields, which the call fails with              | At start   |

| `Call` of a workflow or an agent | Value                                                                                 | Expression |
| -------------------------------- | ------------------------------------------------------------------------------------- | ---------- |
| `times`                          | As for a connector                                                                    | —          |
| `params`                         | An example of the params it answers, checked against the `Params` of what it replaces | At start   |
| `condition`                      | Boolean. Reads `params`                                                               | Per call   |
| `result`                         | What it gives, checked against the `Result` of what it replaces. Reads `params`       | Per call   |
| `error`                          | Instead of a `result`, as for a connector                                             | At start   |

| `Reply` of a model | Value                                                                                                                | Expression |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- | ---------- |
| `condition`        | Boolean: whether the request, `request`, is as the test expects. A reply whose condition gives `false` fails the run | Per call   |
| `text`             | String: the model's text                                                                                             | At start   |
| `answer`           | An answer of the shape of the asker's `Result`, given as structured output                                           | At start   |
| `calls`            | The tools it asks for: each `tool`, its name, and `input`                                                            | At start   |
| `stop`             | `max_tokens` or `refusal`                                                                                            | —          |
| `usage`            | `input` and `output`: the tokens it counts                                                                           | —          |

Every expression of a mock, at start or per call, also reads `fixtures`. A connector that no mock names refuses every call, and so does a model. A mock's failures, a request nothing answers, a call made fewer or more times than `times`, a reply left unused, fail the test.

### Blocks not in the Standard Distribution yet

These packages declare blocks, but don't work yet, and the Standard Distribution doesn't include them:

| Package                      | Blocks                          |
| ---------------------------- | ------------------------------- |
| `@tessere/listener-grpc`     | `GrpcListener`, `GrpcResponder` |
| `@tessere/listener-graphql`  | `GraphqlListener`               |
| `@tessere/listener-kafka`    | `KafkaListener`                 |
| `@tessere/listener-postgres` | `PostgresListener`              |
| `@tessere/listener-mongodb`  | `MongodbListener`               |
| `@tessere/connector-grpc`    | `GrpcConnector`                 |
| `@tessere/connector-graphql` | `GraphqlConnector`              |
| `@tessere/connector-kafka`   | `KafkaConnector`                |
| `@tessere/connector-amqp`    | `AmqpConnector`                 |
| `@tessere/connector-mongodb` | `MongodbConnector`              |
| `@tessere/connector-redis`   | `RedisConnector`                |
| `@tessere/sink-splunk`       | `SplunkSink`                    |

## Log records

A record, as the `json` format of a [ConsoleSink](#consolesink) writes it:

| Field       | What it holds                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `timestamp` | When the record was written, ISO 8601 in UTC                                                                                 |
| `level`     | `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR` or `FATAL`                                                                         |
| `stream`    | `system`, the system log, or `app`, the app log                                                                              |
| `message`   | A message for people                                                                                                         |
| `event`     | For an app record: the event's `name`, the `type` that declares it, and its `data`, if any. For a system record: its details |
| `component` | The id of the block that reported the record, if known                                                                       |
| `session`   | The request the record belongs to: `id`, which is unique to the request, and beside it what the listener's `Session` gave    |
| `workflow`  | The workflow the record belongs to: its `id`, and `stepId`, the step that was running                                        |

A field that doesn't apply is left out, such as `workflow` outside a workflow.

An app record's level is its event's ([Events](#events)). It is written if that level is at or above the level that applies where the event was emitted, which is the first of:

1. the `logLevel` of the step that is running;
2. the `logLevel` of the workflow;
3. the `Logger` block's `level`;
4. the system log's level, `LOG_LEVEL`.

App records go to the `Logger` block's `Sinks`, or without them to the system log's. System records go to the sinks the distribution sets, from `LOG_LEVEL`; a script can't change them.

> **Not available yet.** Layouts, which shape what a sink writes for each record.

## Events

The events the blocks of the Standard Distribution emit, which the logger writes as app records. Each event's level is fixed by the component. A client that follows a run, through a [Stream](#stream) or a `Progress` block, gets an event only where the script names it, and only with its **public** fields, marked in bold below; the others are only logged.

### HttpListener events

Each request ends in exactly one of the outcomes after `request.received`. All of them have `method`, `path`, `statusCode`, and `duration`, in milliseconds. The path is without its query string, which can hold secrets.

| Event                 | Level   | When                                                                                         | Further data                                                                                                                                 |
| --------------------- | ------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `request.received`    | `debug` | A request matched a route, before anything else happens                                      | `route`. No `statusCode` or `duration` yet                                                                                                   |
| `session.unmapped`    | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`                         | `route`, if the request matches one; `error`. Comes first. No `statusCode` or `duration`                                                     |
| `request.completed`   | `info`  | A handler's responder answered the request                                                   | `route`, `workflow`; `handler` and `responder`, if they have ids                                                                             |
| `request.unmatched`   | `info`  | No route matches the request (404), or only with another method (405)                        | `allow`, for a 405; `responder`, if one replaced the response                                                                                |
| `request.malformed`   | `info`  | The request can't be read, such as a body that isn't valid JSON (400)                        | `error`                                                                                                                                      |
| `request.rejected`    | `info`  | A validator refused the request, or a handler can't give its workflow valid parameters (400) | `route`, `handler`, `workflow`; `validator` and `responder`, if they have ids; `reason`: `validation`, `mapping` or `parameters`; `problems` |
| `request.failed`      | `error` | The request was answered with a 500                                                          | `route`; `reason`: `validator`, `workflow`, `store`, `responder` or `internal`                                                               |
| `request.cancelled`   | `info`  | The client of a stream went away before its run ended                                        | `route`, `handler`, `workflow` or `agent`. No `statusCode`                                                                                   |
| `stream.event.failed` | `warn`  | An expression of a `Stream`'s `Event` block failed; nothing was sent for that event          | `route`, `form`, `event`, `error`. No `statusCode` or `duration`                                                                             |

`request.completed` and `request.failed` have `streamed: true` for a request answered with a stream.

For `request.rejected`: with reason `validation`, a [Validator](#validator) refused the request and its responder answered, with the status it chose; `problems` has each problem's `in`, `name`, `path`, `code` and `message`, and is empty when it was the validator's `condition` that didn't hold. With the other reasons, the request was answered with 400.

For `request.failed`: with reason `validator`, a validator's `condition` couldn't be evaluated, and `validator` and `error` say which and why. With reason `workflow`, `workflow` names the workflow, which reports the error itself, in `workflow.failed`. With reason `store`, a handler's `store` failed, and `error` says why. With reason `responder`, no handler answered, or a responder failed, and `responder` and `error` say which and why. With reason `internal`, something failed that the script didn't cause, and the error is in the system log.

### OpenApiListener events

The [HttpListener events](#httplistener-events), with `operation` beside `route`, and the reason `validation` for `request.rejected`, with each problem's `in`, `name`, `path`, `code` and `message`. A request whose response doesn't match the document ends as `response.invalid` instead of `request.failed`. `request.unmatched` is also for an operation that no route implements, with `operation` and status 501. When the service starts:

| Event                     | Level   | When                                                                                         | Data                                                                                                      |
| ------------------------- | ------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `operations.checked`      | `info`  | The document was read, and the routes match its operations                                   | `operations`, `routes`, `unimplemented`                                                                   |
| `operation.unimplemented` | `warn`  | No route implements an operation of the document                                             | `operation`, or `method` and `path` for one without an operationId                                        |
| `operation.unsupported`   | `warn`  | An operation's method, or a media type of its request body, isn't served yet                 | `operation`, `method`, `path`; `mediaTypes`                                                               |
| `response.unanswered`     | `warn`  | No responder of a route gives a response its operation documents                             | `route`, `operation`, `status`; `builtIn` and `responder`, for one only the listener's own gives          |
| `response.invalid`        | `error` | A responder's response doesn't match the document; the request was answered with 500 instead | `route`, `operation`, `handler`, `workflow` or `agent`, `responder`; `status`, the response's; `problems` |

### Workflow events

The workflow also emits the events of its steps.

| Event                | Level   | When                                                                                            | Data                                                                                                                                                                                                                                       |
| -------------------- | ------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workflow.started`   | `debug` | The workflow started                                                                            | `params`, with defaults applied                                                                                                                                                                                                            |
| `workflow.completed` | `debug` | The workflow ended                                                                              | `result`, **`duration`**                                                                                                                                                                                                                   |
| `workflow.failed`    | `error` | The workflow failed                                                                             | **`step`**, if a step failed; `error`, with its **`code`** and `message`; **`duration`**                                                                                                                                                   |
| `step.started`       | `debug` | A step started                                                                                  | **`type`**, the step's type                                                                                                                                                                                                                |
| `step.completed`     | `debug` | A step ended                                                                                    | `output`, what it produced, without what a `Result` marks `sensitive`: the step's own, the workflow's for a step that ended it, and that of the workflow or the agent the step ran; **`duration`**; **`halted`**, if it ended the workflow |
| `step.failed`        | `warn`  | A step failed                                                                                   | `error`, with its **`code`** and `message`; **`duration`**                                                                                                                                                                                 |
| `step.skipped`       | `debug` | A step's condition gave `false`, so it didn't run. It has no `step.started` or `step.completed` | **`type`**, the step's type                                                                                                                                                                                                                |

### Agent events

| Event               | Level | Data                                                                                                                   |
| ------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------- |
| `agent.started`     | debug | `params`                                                                                                               |
| `agent.completed`   | debug | `result`, **`turns`**, **`duration`**                                                                                  |
| `agent.failed`      | error | `error`, with its **`code`** and `message`; **`duration`**                                                             |
| `agent.cancelled`   | info  | **`duration`**: nobody follows the run any more, as when a streaming client went away, or the run that called it ended |
| `turn.completed`    | debug | **`turn`**, **`stop`**, **`tools`**, **`duration`**                                                                    |
| `tool.started`      | debug | **`tool`**, **`turn`**                                                                                                 |
| `tool.completed`    | debug | **`tool`**, **`turn`**, **`duration`**                                                                                 |
| `tool.failed`       | warn  | **`tool`**, **`turn`**, `error`, **`duration`**                                                                        |
| `message.generated` | trace | `turn`, `text`, `calls`                                                                                                |

### Model events

Every model type, such as `AnthropicModel`, `OpenAIModel` and `BedrockModel`, emits `call.completed` (debug), with **`model`**, **`stop`**, **`tokens`** (`input`, `output`, `cached`) and **`duration`**, and `call.failed` (warn), with `model`, `error` and `duration`.

### McpListener events

| Event                   | Level | Data                                                                                 |
| ----------------------- | ----- | ------------------------------------------------------------------------------------ |
| `session.unmapped`      | warn  | `error`                                                                              |
| `tool.completed`        | info  | `tool`, `duration`                                                                   |
| `tool.rejected`         | info  | `tool`, `reason`, `problems`                                                         |
| `tool.failed`           | error | `tool`, `error`, `duration`                                                          |
| `progress.event.failed` | warn  | `tool`, `form`, `event`, `error`: an expression of a `Progress` `Event` block failed |

### ScheduleListener events

Each time a schedule is due ends in exactly one of `run.completed`, `run.rejected`, `run.failed` and `run.skipped`. All of them have `schedule`, the schedule's id, and `time`, when it was due; those of a run have `workflow` or `agent`, what it runs. None is public: no client follows a scheduled run.

| Event              | Level   | When                                                                             | Further data                                                                    |
| ------------------ | ------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `session.unmapped` | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`             | `error`, and no `time`. Comes first                                             |
| `run.started`      | `debug` | A schedule was due, and its run starts                                           | `delay`: milliseconds after it was due                                          |
| `run.completed`    | `info`  | The workflow or agent finished                                                   | `duration`, in milliseconds                                                     |
| `run.skipped`      | `warn`  | The schedule was due while its last run was still going, with `overlap = "skip"` |                                                                                 |
| `run.rejected`     | `error` | Its parameters couldn't be mapped, or the workflow or agent rejected them        | `reason`: `mapping` or `parameters`; `problems`                                 |
| `run.failed`       | `error` | The workflow or agent failed, or something the script didn't cause               | `reason`: `workflow`, `agent` or `internal`; `duration`, but not for `internal` |

A schedule's parameters come from the script and its config, not from a client, so a run that is rejected is a mistake in the script: an error, where the HTTP listener's `request.rejected` is `info`. With reason `workflow` or `agent`, the workflow or agent reports the error itself, in `workflow.failed` or `agent.failed`. With reason `internal`, the error is in the system log.

### FilesystemListener events

Each change a watcher handles ends in exactly one of `run.completed`, `run.rejected` and `run.failed`. All of them have `watcher`, the watcher's id, and `path`, the file's path relative to the root; those of a run have `event`, the kind of change, and `workflow` or `agent`, what it runs. None is public: no client follows the run.

| Event              | Level   | When                                                                      | Further data                                                                    |
| ------------------ | ------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `session.unmapped` | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`      | `error`. Comes first                                                            |
| `run.started`      | `debug` | A change matched a watcher, and its run starts                            |                                                                                 |
| `run.completed`    | `info`  | The workflow or agent finished                                            | `duration`, in milliseconds                                                     |
| `run.rejected`     | `error` | Its parameters couldn't be mapped, or the workflow or agent rejected them | `reason`: `mapping` or `parameters`; `problems`                                 |
| `run.failed`       | `error` | The workflow or agent failed, or something the script didn't cause        | `reason`: `workflow`, `agent` or `internal`; `duration`, but not for `internal` |

As for a schedule, a watcher's parameters come from the script and the change, not from a client, so a run that is rejected is a mistake in the script. With reason `internal`, the error is in the system log.

### AssertStep events

| Event              | Level   | When                                    | Data                                                                                                                                                       |
| ------------------ | ------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assertion.failed` | `error` | The step's condition gave a falsy value | `message`, the step's; `condition`, with its `expression`, its `location` in the script as `file:line:column`, and the `value` it gave; `data`, the step's |

### LogStep events

| Event            | Level              | When         | Data              |
| ---------------- | ------------------ | ------------ | ----------------- |
| `outcome.logged` | The step's `level` | The step ran | The step's `data` |

### HttpConnector events

The `url` is without its query string, which can hold secrets.

| Event            | Level   | When                                 | Data                                      |
| ---------------- | ------- | ------------------------------------ | ----------------------------------------- |
| `call.completed` | `debug` | The other system answered            | `method`, `url`, `statusCode`, `duration` |
| `call.retried`   | `info`  | A call failed and is tried again     | `method`, `url`, `attempt`, `error`       |
| `call.failed`    | `warn`  | A call failed for good, or timed out | `method`, `url`, `error`, `duration`      |

### OpenApiConnector events

The events of an [HttpConnector](#httpconnector-events), with the `operationId` of an operation that has one, and its own. The `url` is the base URL and the path as the document writes it, such as `/stock/{item}`: without the values of its parameters, which can be personal data, and without the query string.

| Event              | Level   | When                                                  | Data                                                     |
| ------------------ | ------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `document.checked` | `info`  | The document was read, when the service starts        | `version`, `operations`                                  |
| `call.completed`   | `debug` | The other system answered                             | `operationId`, `method`, `url`, `statusCode`, `duration` |
| `call.retried`     | `info`  | A call failed and is tried again                      | `operationId`, `method`, `url`, `attempt`, `error`       |
| `call.failed`      | `warn`  | A call failed for good, or timed out                  | `operationId`, `method`, `url`, `error`, `duration`      |
| `call.rejected`    | `warn`  | A request doesn't match the document, and wasn't sent | `operationId`, `method`, `url`, `problems`               |

Each of `problems` says where it is (`in`, `name` and `path`), and gives its `code` and its `message`, which shows no value.

### McpConnector events

None holds a call's arguments or result, and the `url` is without its query string, which can hold secrets. `operation` is `tools/list` or `tools/call`, and `tool` is left out for a listing.

| Event            | Level   | When                                              | Data                                     |
| ---------------- | ------- | ------------------------------------------------- | ---------------------------------------- |
| `tools.listed`   | `debug` | The server's tools were listed                    | `url`, `count`, `duration`               |
| `call.completed` | `debug` | A tool was called                                 | `tool`, `isError`, `duration`            |
| `call.retried`   | `info`  | A call got no answer and is tried again           | `operation`, `tool`, `attempt`, `error`  |
| `call.failed`    | `warn`  | A listing or a call failed for good, or timed out | `operation`, `tool`, `error`, `duration` |

### FilesystemConnector events

One for each operation. None holds what a file contains, and paths are relative to the root, which is never named.

| Event            | Level   | When                                                                                            | Data                                                                                                       |
| ---------------- | ------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `call.completed` | `debug` | An operation finished                                                                           | `operation`, `path`, `to` for a move or copy, `bytes`, `duration`                                          |
| `call.refused`   | `warn`  | A path wasn't one it takes, left the root, or led out through a link; or a change was read-only | `operation`, `path` as given, `reason`: `invalid-path`, `outside-root`, `link-outside-root` or `read-only` |
| `call.failed`    | `warn`  | The request wasn't valid, or the operation failed                                               | `operation`, `path`, `code`, `error`, `duration`                                                           |

A path that leaves the root, `outside-root`, or leads out of it, `link-outside-root`, may be an attempt to get out: watch for `call.refused` in the app log.

### PostgresConnector events

One for each operation and retry. None holds the value of a parameter or a row; the SQL of a step is part of the script, not data.

| Event             | Level   | When                                                                    | Data                                                                                                 |
| ----------------- | ------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `queries.checked` | `debug` | Postgres checked the queries, when the service started                  | `count`, `duration`                                                                                  |
| `call.completed`  | `debug` | An operation completed                                                  | `query`, the query's id, or `sql`, cut short at 200 characters; `statements`, `rowCount`, `duration` |
| `call.retried`    | `info`  | An operation failed in a way that is safe to repeat, and is tried again | `query` or `sql`, `attempt`, `sqlState`, `error`                                                     |
| `call.failed`     | `warn`  | An operation failed                                                     | `query` or `sql`, `code`, `sqlState`, `error`, `duration`                                            |
| `connection.lost` | `warn`  | An idle connection of the pool failed                                   | `error`                                                                                              |

### MysqlConnector events

As the [PostgresConnector's](#postgresconnector-events), with MySQL's error number, `errno`, where they give `sqlState`.

| Event             | Level   | When                                                                    | Data                                                                                                 |
| ----------------- | ------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `queries.checked` | `debug` | MySQL checked the queries, when the service started                     | `count`, `duration`                                                                                  |
| `call.completed`  | `debug` | An operation completed                                                  | `query`, the query's id, or `sql`, cut short at 200 characters; `statements`, `rowCount`, `duration` |
| `call.retried`    | `info`  | An operation failed in a way that is safe to repeat, and is tried again | `query` or `sql`, `attempt`, `errno`, `error`                                                        |
| `call.failed`     | `warn`  | An operation failed                                                     | `query` or `sql`, `code`, `errno`, `error`, `duration`                                               |
| `connection.lost` | `warn`  | An idle connection of the pool failed                                   | `error`                                                                                              |

### MongodbConnector events

One for each operation and retry. None holds the value of a parameter or a document; the collection and the operation are part of the script, not data.

| Event             | Level   | When                                                                    | Data                                                                                      |
| ----------------- | ------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `queries.checked` | `debug` | The collections of the queries were found, when the service started     | `count`, `duration`                                                                       |
| `call.completed`  | `debug` | An operation completed                                                  | `query`, the query's id, if it is one; `collection`, `operation`, `count`, `duration`     |
| `call.retried`    | `info`  | An operation failed in a way that is safe to repeat, and is tried again | `query`, `collection`, `operation`, `attempt`, `serverCode`, `codeName`, `error`          |
| `call.failed`     | `warn`  | An operation failed                                                     | `query`, `collection`, `operation`, `code`, `serverCode`, `codeName`, `error`, `duration` |

The other blocks of the Standard Distribution emit no events of their own.

## Diagnostics

`tessere validate` and `tessere run` print each problem they find in a script:

```
index.tess:30:24: error DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'gret'. Available: greet
```

That is the file, line and column; the severity, `error` or `warning`; the code; and a message, often with the alternatives. A problem in an imported file also names the files that imported it. Errors stop a script from running, and warnings don't.

| Code                       | Raised when                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DSL_SYNTAX`               | The text doesn't match the grammar                                                                                                                                              |
| `DSL_IMPORT`               | An imported file is missing, holds no blocks, is outside the project root, or is imported in a cycle                                                                            |
| `DSL_UNKNOWN_TYPE`         | A block's type doesn't exist in the distribution                                                                                                                                |
| `DSL_TYPE_NOT_ACCEPTED`    | A block's type isn't accepted where it is written                                                                                                                               |
| `DSL_ID_REQUIRED`          | A block's type requires an id and none is given, or takes none and one is                                                                                                       |
| `DSL_UNKNOWN_ATTRIBUTE`    | An attribute, child block or collection isn't declared by the block's type, or blocks that go directly in a block, such as `Project`'s definitions, are written in a collection |
| `DSL_MISSING_REQUIRED`     | A required attribute, child block or collection is missing, or a block gives none of the entries it needs one of, such as a validator without a part or a `condition`           |
| `DSL_INVALID_VALUE`        | A value doesn't match what its attribute accepts                                                                                                                                |
| `DSL_DUPLICATE_NAME`       | A name appears twice in a block, or a key twice in an object                                                                                                                    |
| `DSL_DUPLICATE_ID`         | An id isn't unique where it must be                                                                                                                                             |
| `DSL_UNRESOLVED_REFERENCE` | A reference has no target, or one of the wrong kind                                                                                                                             |
| `DSL_REFERENCE_CYCLE`      | Definitions refer to each other in a cycle, such as two agents that are each other's tools                                                                                      |
| `DSL_EXCLUSIVE`            | A block gives more than one of the entries it takes only one of, such as a handler's `Workflow` and `Agent`                                                                     |
| `DSL_UNKNOWN_EVENT`        | A name in a `Stream`'s or `Progress`'s `events`, or an `Event`'s `on`, matches no event a block declares                                                                        |
| `DSL_FILE_NOT_FOUND`       | The file of a `%file(...)%`, `%json(...)%` or `%yaml(...)%` can't be read                                                                                                       |
| `DSL_INVALID_FILE`         | The file of a `%json(...)%` or `%yaml(...)%` isn't valid JSON or YAML                                                                                                           |
| `DSL_NOT_ALLOWED`          | A reference, placeholder or expression appears where it isn't allowed, or an expression whose result can differ between runs is evaluated more than once                        |
| `DSL_UNKNOWN_NAME`         | An expression uses a name that isn't in scope                                                                                                                                   |
| `DSL_UNKNOWN_CONFIG_KEY`   | An expression reads a key of `config` that isn't defined, or in `Config`, isn't defined above it                                                                                |
| `DSL_NO_EFFECT`            | A warning: an entry has no effect, such as a rule's `when` that names a parameter always given, or a responder after one without a condition, which is never reached            |
| `DSL_UNKNOWN_PROPERTY`     | An expression reads a property that the schema of what it reads doesn't declare, such as `params.nmae`                                                                          |
| `DSL_INVALID_EXPRESSION`   | An expression's engine is unknown, or the engine rejects what is in it                                                                                                          |
| `DSL_EXPRESSION_WARNING`   | An expression's engine reports a warning, such as a body without a `return`                                                                                                     |

Some problems only show when the service starts. They name the block and its place in the script:

```
Cannot evaluate config.greeting in Config at index.tess:13:3: The environment variable 'GREETING', read at index.tess:15:16, is not set
Cannot build HttpListener 'api' at index.tess:19:5: Config.port must be an integer, not 'abc'
```
