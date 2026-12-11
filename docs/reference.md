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
- [Telemetry](#telemetry)
- [Diagnostics](#diagnostics)

## The tessere command

```
tessere <command> [arguments] [options]
```

| Command      | Arguments                                                         | What it does                                                                                                                                                                                 | Exit code                                                     |
| ------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `validate`   | `--script`, `-s` `<file>`                                         | Checks the script and the files it imports, and prints each problem                                                                                                                          | 0 if there are no errors, 1 otherwise                         |
| `run`        | `--script`, `-s` `<file>`                                         | Validates the script, starts the service, and runs it until `SIGINT` (Ctrl+C) or `SIGTERM`                                                                                                   | 0 after it stops, 1 if the script has errors or doesn't start |
| `debug`      | `--script`, `-s` `<file>`                                         | Runs the service as `run` does, in debug mode, for a debugger to pause it at breakpoints: see [Debugging](#debugging)                                                                        | 0 after it stops, 1 if the script has errors or doesn't start |
| `bundle`     | `--script`, `-s` `<file>`, `--target`, `-t` `<file or directory>` | Validates the script and writes it to the target as one file: see [Bundling a script](#bundling-a-script)                                                                                    | 0 if it was written, 1 if the script has errors               |
| `test`       | `--path`, `-p` `<file or directory>`                              | Runs the tests of a path, in its `*.test.tess` files, with mocks in place of the systems their scripts call: see [Running tests](#running-tests), and with `--debug` [Debugging](#debugging) | 0 if every test passes, 1 otherwise                           |
| `components` |                                                                   | Lists the blocks scripts can use in the distribution, by kind, with their descriptions, or shows one: see [Listing the components](#listing-the-components)                                  | 0, 1 if the distribution doesn't load                         |

| Command option              | Commands                                     | What it does                                                                                                                                                  |
| --------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--root`, `-r` `<dir>`      | `validate`, `run`, `debug`, `bundle`, `test` | The project root, which the script's imports and files can't leave. By default the script's directory. `test` looks for no script above it                    |
| `--script`, `-s` `<file>`   | `test`                                       | The script to check every test file against. By default, each is checked against the scripts that hold the file it tests: see [Running tests](#running-tests) |
| `--only` `<ids>`            | `test`                                       | Runs only the tests, and the suites of tests, with these ids, separated by commas                                                                             |
| `--workers`, `-w` `<count>` | `run`                                        | How many workers run the service, in place of `TESSERE_WORKERS`: see [Running on several workers](#running-on-several-workers)                                |
| `--watch`                   | `run`                                        | Restarts the service when a file it reads changes, for development: see [Restarting on changes](#restarting-on-changes)                                       |
| `--debug`                   | `test`                                       | Runs the tests in debug mode, one at a time, once a debugger has attached and set its breakpoints: see [Debugging](#debugging)                                |
| `--debug-host` `<host>`     | `debug`, `test`                              | The address the debug session listens on. By default `127.0.0.1`, which only this machine reaches                                                             |
| `--debug-port` `<port>`     | `debug`, `test`                              | The port the debug session listens on, `0` for any free one, which the system log names. By default `4711`                                                    |
| `--no-wait`                 | `debug`                                      | Starts the listeners at once, without waiting for a debugger to set its breakpoints                                                                           |
| `--type` `<type>`           | `components`                                 | Shows what one type is and what can be written in it, such as `--type HttpListener`, as the editor shows it over a block of it                                |
| `--json`                    | `components`                                 | Prints the distribution's export instead, as JSON, for tools such as the VS Code extension                                                                    |

| Option            | What it does                                       |
| ----------------- | -------------------------------------------------- |
| `--quiet`, `-q`   | Only show errors                                   |
| `--nocolor`, `-c` | Don't use colors                                   |
| `--version`, `-v` | Shows the name and version of the distribution     |
| `--help`, `-h`    | Shows the commands and options, as no arguments do |

Without arguments, `tessere` shows its commands, and a command without its arguments shows how to use it, such as `tessere test` without `--path`. Results, such as `index.tess is valid`, go to stdout. Problems and progress go to stderr, and so does the service's log when a `ConsoleSink` is set to `stderr`.

When it stops, `tessere run` stops each listener, which stops accepting requests and gives those in progress its `drainTimeout` to finish, and then flushes the logs.

### Restarting on changes

While you write a script, `tessere run --watch` restarts the service each time you save a file it reads: the script, every file it imports, at any depth, the files of its `%file(...)%`, `%json(...)%` and `%yaml(...)%`, and the `.env` file in the working folder. Other files, such as the script's tests or a log the service writes beside it, restart nothing. A file the script starts or stops importing is watched, or no longer watched, from then on.

On a change, `tessere run` first checks the script, as `tessere validate` does. If it has errors, it prints them and leaves the service running as it was, so that a save halfway through an edit doesn't take it down. Otherwise it stops the service, as on `SIGTERM`, and starts it again. The system log says `The script changed`, with the files, and `The service restarted`. A service that can't start, such as one whose port is taken, waits for the next change, and so does a script that has errors when `tessere run --watch` starts. A changed `.env` sets its variables anew, but never those set in the environment `tessere run` started in.

`--watch` runs the service on one worker, so it can't be given with `--workers`, and `TESSERE_WORKERS` is ignored. It is never on unless you give it: a service in production that should never restart on its own runs without it.

### Running on several workers

A service runs in one process, whose JavaScript runs on one CPU. `tessere run` can run it on several **workers** instead: processes on the same machine, each of which runs the whole service, while the process `tessere run` started, their **primary**, shares each listener's port between them. `TESSERE_WORKERS`, or `--workers` in its place, says how many:

| Value                                           | Workers                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| Not set, empty, or `1`                          | One: the service runs in the process `tessere run` started, and in no other |
| A whole number above 0, such as `4`             | That many, even more than the CPUs, which the system log warns about        |
| `0`                                             | One for each CPU, as `process.cpus` counts them                             |
| A percentage from `1%` to `100%`, such as `50%` | That share of the CPUs, rounded down, and at least one                      |

Any other value, such as `-1`, `1.5`, `150%` or `auto`, stops `tessere run` before it starts anything.

With more than one, the primary checks the script once, and reports its problems; a script with errors starts no worker. It then starts the workers, each of which builds the script and starts its listeners, and writes `The service started` to the system log once all have. A listener whose type serves connections, `HttpListener`, `OpenApiListener` and `McpListener`, runs in every worker, and each new connection goes to the next worker. A `KafkaListener` runs in every worker too: each is a member of its consumer group, and Kafka shares the topics' partitions between them. So does an `AmqpListener`: each is a consumer of its queues, and the broker shares their messages between them. Any other listener, such as `ScheduleListener` and `FilesystemListener`, runs in the first worker only, since every worker would otherwise run each schedule and handle each file. A script with no listener that runs in every worker runs one worker, and the system log says why.

If a worker can't start, the primary stops the others and `tessere run` exits with 1, naming the worker and why. On `SIGINT` or `SIGTERM`, the primary stops every worker, each as `tessere run` stops a service of one, and exits with 0 once all have stopped. A worker that exits while the service runs has crashed: the primary writes an error to the system log and starts a new worker with its number. When workers crash five times within 60 seconds, the primary stops the others, and `tessere run` exits with 1.

Each worker has its own connections, such as a connector's `poolSize`, and its own memory; a script divides them with `process.workers` ([process](#process)). The system log's records of the service starting and stopping name the `worker`.

### Debugging

`tessere debug` runs a service as `tessere run` does, in one process, whatever `TESSERE_WORKERS` says, with a debug session that speaks the [Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/) over TCP, on `127.0.0.1:4711` unless `--debug-host` and `--debug-port` say otherwise. The system log says `Waiting for a debugger on 127.0.0.1:4711`: the service starts its listeners once a debugger has attached and set its breakpoints, or at once with `--no-wait`, and then `The debug session listens on 127.0.0.1:4711`. `tessere test --debug` runs the tests of `--path` with the same session, address and token: it waits for a debugger, then runs the tests one at a time, and a debugger that ends the session ends the run, the tests that hadn't started failing with `Not run: the debugger ended the tests`.

- **One debugger at a time.** The session takes the first connection that asks it something, and refuses the others while it is attached. A connection that asks nothing within 10 seconds is closed.
- **A token.** With `TESSERE_DEBUG_TOKEN` set, a debugger must give it, as the `token` of its `attach` or `launch` request, or the session closes the connection. On an address that isn't a loopback address without it, the system log warns, since whoever reaches the port can evaluate expressions in the service.
- **Stopping.** It stops on `SIGINT` (Ctrl+C) or `SIGTERM`, and when the debugger ends the debugging and terminates the service, as VS Code's Stop does after a launch. When the debugger only disconnects, the service runs on, and another debugger can attach.

`tessere run` never starts a debug session. What a debugger shows, and where breakpoints go, is in the User Guide's [Debugging](user-guide.md#debugging).

### Bundling a script

`tessere bundle` turns a script of many files into one file, to deploy or to hand on. You never need to bundle a script to run it: `tessere run` runs the files as they are. It follows these rules:

1. **A project has a root.** The project root is a directory that holds every file the script uses. Set it with `--root`; by default it is the script's directory, so a script that keeps everything beside or below it needs no `--root`.
2. **Every path is relative to the file that holds it**: an `import`, and the path of a [file](#files), in any `.tess` file. A path can use `..`, but can't be absolute or leave the project root. `tessere validate` reports one that does, so a script that validates can also be bundled.
3. **The layout is yours.** Within the root, put scripts and data in any directories, at any depth. Nothing depends on a directory's name.
4. **A file's path can be a data URL**, which holds the file's text itself: see [Files](#files).
5. **Bundling writes one file**, and nothing else. The target is that file, or, if it is a directory, or ends with `/`, the directory the file goes in, under the name of the script: `--target dist` writes `dist/index.tess` for `index.tess`. In the bundle:
   - Each `import` is replaced, in its place and indented to it, by the text of the file it names, and so on for the imports in that file, with their comments. A comment before each names the file it came from. A file imported twice is there twice. The bundle starts with a comment that names the main file and says to edit the sources.
   - Each `%file(...)%`, `%json(...)%` and `%yaml(...)%` gets a base64 data URL of its file in place of its path. The data is still read when the service starts, from the bundle. A data URL's media type follows the file's extension, `text/plain` when it is not a known one.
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

### Listing the components

`tessere components` lists the blocks that scripts can use in the distribution, grouped by kind, such as `listener` or `connector`, each with its description, from the manifests of the distribution's components. A custom distribution lists its own components with the standard ones it includes.

With `--type`, it shows one of them, as the VS Code extension shows it when you hold the pointer over a block of it: what it is and its package, what its parentheses take, such as its id, and tables of its children and its attributes, the required ones first, each marked `!` if it is required and `?` if it isn't, with what it takes and its description. A type nested in another, such as an HTTP listener's `Route`, can be named too:

```bash
./tessere components --type HttpListener
```

With `--json`, it prints the distribution's **export** instead: one JSON document holding everything needed to check a script against the distribution without running it. That is the distribution's name and version, the version of its DSL, the manifests of its components, its expression engines, and what `process` holds. The VS Code extension checks scripts with it. `tessere components` reads no `.env` file, so that the export is the same wherever it is made.

### Running tests

`tessere test` runs the test files of `--path`, which it always needs: a directory's, at any depth, outside `node_modules`, such as `.` for the current directory's, or one test file. A path to any other file is refused. A test file `<name>.test.tess` tests `<name>.tess` beside it, and is checked against the scripts that hold that file. Their main files, whose block is `Service`, are looked for in the test file's directory, then in each one above, as far as `--root`, if it is given, until a directory has any. Of these, the scripts are those that import the file, at any depth, or are it. A test file with no such file beside it is checked against every main file of that directory, and one that no script holds isn't run. `--script` names the script for every test file instead.

Each script is checked first, and then each of its test files as part of it, as if its `TestSuite` were a block of the script's `Service`. A script with errors runs no tests: its test files are reported as not run. A test file with errors runs none of its own, and one checked against two scripts runs against each. Each test builds what it uses, with its [mocks](#mocks) in place, every other connector and model replaced by one that refuses every call, and its `env` as the only environment the script's placeholders read; the machine's environment and `.env` aren't read for them. No listener starts. The tests run one after another.

The report goes to stdout: each file, by its suite's `description`, if it gives one, and its path, after it the script it was checked against if there are several, each test with a ✓ or a ✗, and for a test that failed, what it found wrong, with the line of the test file, and the app log of its run. The system log goes to its sinks from `LOG_LEVEL`, `error` if it is not set. The report names each test under the suites that hold it. The blocks of a test file are [TestSuite](#testsuite), [Test](#test), [Expect](#expect), [Check](#check) and [Mocks](#mocks). [Testing Tessere scripts](testing.md) is the guide to writing them.

### Environment

| Name                  | What it is                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LOG_LEVEL`           | The system log's level, and the app log's until a script sets its own: `trace`, `debug`, `info`, `warn`, `error` or `fatal`, in any case. By default `info`                                                        |
| `LOG_FORMAT`          | How the system log is written to stdout, and the app log until a script gives it sinks of its own: `json`, `pretty` or `auto`, as a [ConsoleSink](#consolesink)'s `format`, in any case. By default `auto`         |
| `TESSERE_WORKERS`     | How many workers `tessere run` runs the service on: a whole number, `0` for one for each CPU, or a share of the CPUs, such as `50%`. By default one: see [Running on several workers](#running-on-several-workers) |
| `TESSERE_TELEMETRY`   | `true` to record traces and metrics and export them with OpenTelemetry, configured by its `OTEL_*` variables: see [Telemetry](#telemetry). `true` or `false`, in any case. By default off                          |
| `TESSERE_DEBUG_TOKEN` | The token a debugger must give the debug session of `tessere debug` and `tessere test --debug`: see [Debugging](#debugging). By default none                                                                       |
| `OTEL_*`              | OpenTelemetry's variables, which configure telemetry while it is on: see [Telemetry](#telemetry)                                                                                                                   |
| Any other name        | Read only by a script's `Config`, through `%env(NAME)%` or `%secret(NAME)%`                                                                                                                                        |

A file named `.env` in the working directory sets environment variables before the script is read, without replacing those already set. It holds one `NAME=value` per line.

> **Not available yet.** `tessere init` and `tessere format`; and reloading a script when it changes.

## Script syntax

A script is a main file, which holds the root block, and the files it imports, each holding one or more blocks. Files are UTF-8 text, and by convention end in `.tess`. The structure of a script is its indentation: the entries of a block are the lines below it, indented by two more spaces.

```text
Service
  name = "Hello"

  HttpListener(api)
    Config
      port = 8080

    Routes
      Route(hello)
        method = "POST"
        path = "/hello"
```

```ebnf
script     = block ;                                 (* the main file: exactly one block *)
imported   = block { block } ;                       (* an imported file: blocks only, at its first column *)
block      = header NL [ INDENT { entry } DEDENT ] ;
header     = Name [ "(" [ "@" ] Id ")" ] [ ":" type ] ;
entry      = attribute | object | block | property | import ;   (* in a schema block also a "- " item: see Schemas *)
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

| Terminal            | Form                                                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NL`                | The end of a line: LF, CRLF or CR                                                                                                                                                |
| `INDENT`, `DEDENT`  | The start of the lines indented by two more spaces, and of the line indented less after them                                                                                     |
| `Name`              | A letter or `_`, then letters, digits or `_`. A letter is `A` to `Z`, `a` to `z`, or any character from U+00C0 up, such as `é`                                                   |
| `Id`                | A `Name` that may also contain `-` after the first character                                                                                                                     |
| `Key`               | An `Id`, or a `String` for any other text                                                                                                                                        |
| `String`            | `" ... "` or `' ... '`, on one line, with the escapes in [Values](#values)                                                                                                       |
| `Number`            | An integer, a float or a number with an exponent, optionally negative; or an integer prefixed `0x`, `0b` or `0o`, which can't be negative                                        |
| `Boolean`           | `true` or `false`, in lower case                                                                                                                                                 |
| `Null`              | `null`, in lower case                                                                                                                                                            |
| `Reference`         | `@` followed by an `Id`                                                                                                                                                          |
| `EnvPlaceholder`    | `%env(` `Id` [ `,` `String` ] `)%`, on one line, with no space between `(` and the name                                                                                          |
| `SecretPlaceholder` | `%secret(` `Id` `)%`, likewise                                                                                                                                                   |
| `FilePlaceholder`   | `%file(`, `%json(` or `%yaml(`, then `String` `)%`, on one line                                                                                                                  |
| `Expression`        | `{{ ... }}` or `(engine){{ ... }}`, with nothing between `)` and `{{`, which may span lines ([Expressions](#expressions) says which engines there are, and how the end is found) |

Spaces and tabs between tokens don't count, so `port=8080` and `Workflow (greet)` are read as `port = 8080` and `Workflow(greet)`.

- **Indentation.** Each entry is on a line of its own. The entries of a block, an object or a list are the lines below it, indented by exactly two more spaces, and the first line indented less ends them. A line indented by an odd number of spaces, with a tab, or more than one level deeper than the entries it belongs to, is an error that says how far it should be. Blank lines and lines that hold only a comment don't count, however they are indented. There are no braces: a `{` or `}` outside an expression is an error.
- **Names.** A name starts with a letter or `_`, followed by letters, digits or `_`. Letters beyond ASCII, such as `é`, are allowed. A name that starts with a capital letter `A` to `Z` is a block: its type, a child or a collection, which are written alike, as a name with entries below it. Any other name is an attribute: with its value after `=`, on the same line, or alone on its line, with an object or a list below it. A `-` is allowed only in an id, in a key of an object and in the name of a property: `my-key = 1` directly in a block is an error.
- **Objects and lists.** An object is its name alone on a line, with `key = value` entries below it; a nested object is a key alone, with its own entries below it. A list of values is written in brackets, `["a", "b"]`, or as items below its name, each starting with `- `. An item that is an object has its first entry after the dash, and its others aligned with that first one. A name with nothing below it is an empty object. The empty list is `[]`; there is no empty list of items. A list in brackets holds values and other lists in brackets, but no objects: write those as items. After the dash of an item comes exactly one space. An item that is itself a list is written in brackets, as `- [1, 2]`. A list holds items only and an object entries only: mixing them is an error, and so is a key written twice.
- **Spanning lines.** An expression, a list in brackets and a block comment can span lines, and the lines inside them can be indented in any way, so that JavaScript, Mustache and CoffeeScript keep their own layout.
- **Commas** separate the items of a list in brackets, and only those. A comma must be followed by another item, so a trailing comma is an error.
- **Comments.** `// ...` runs to the end of its line, and `/* ... */` can span lines. A comment can stand on lines of its own, however they are indented, after an entry on its line, and between the values of a list in brackets. It can't stand before an entry on the same line: `/* note */ port = 8080` is an indentation error. There is no `#` comment.
- **Reserved words.** `true`, `false` and `null` can't be used as names, ids or keys, unless a key is quoted, as `"null"`. `import` can't be the name of an attribute.
- **Quoted keys.** A key in an object, and the name of a property, can be quoted to hold any other text, such as `"@timestamp"`, `"application/json"` or `"200"`: a key that starts with a digit or holds anything but letters, digits, `_` and `-` must be. A quoted key takes the escapes of a string and can't contain an expression. An attribute's name can't be quoted. The key `"$__value__"` is reserved (`DSL_NOT_ALLOWED`).
- **Imports.** `import "path"` inserts the blocks of another file where it stands, at the level of the entries it brings in, such as below a collection's name or in `Service`. It stands on a line of its own inside a block or a collection: not at the first column of a file, and not inside an object. The imported file holds one or more blocks and nothing else, starting at its first column; it can't hold loose attributes or properties, so to share parameters, import a file that holds the whole `Params` block, or use a [named schema](#named-schemas). The path is a string, relative to the importing file and taken as written, without escapes or expressions; `./` and the `.tess` extension are conventions. It can't be absolute or leave the [project root](#bundling-a-script). Each import inserts its own copy, so importing a file twice into one collection repeats its ids. A file can't be imported in a cycle. Each of these is `DSL_IMPORT`.
- **Files** are UTF-8 text without a byte order mark, with LF, CRLF or CR line endings. A file that starts with a byte order mark is a syntax error at its first character.

A mistake in the layout is `DSL_SYNTAX`, with a message that says what to write:

| Written                                              | Message                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| A line indented by an odd number of spaces           | `This line is indented by 7 spaces: each level of indentation is 2 spaces`                                                                        |
| A tab in the indentation                             | `Indent with spaces, not tabs: each level of indentation is 2 spaces`                                                                             |
| A line more than one level deeper than its entries   | `This line is indented by 10 spaces, but the entries of a are indented by 6`                                                                      |
| An indented first line of a file                     | `This line is indented by 2 spaces, but the entries of the file start at column 1`                                                                |
| Lines indented below `name = value`                  | `A value written after = has nothing below it: write a alone on its line, with its entries below it, or leave out what is below it`               |
| `name =` with its value on the next line             | `Expected a value after =: write it on the same line, or write the name alone, with its entries below it`                                         |
| Two entries on a line, or a `;` or `,` after a value | `Unexpected 'b': each entry is on a line of its own`                                                                                              |
| A `{` or `}`                                         | `Blocks and objects are written by indentation, without braces: write the name alone on its line, with its entries indented by 2 spaces below it` |
| Anything but a block at the first column of a file   | `A file holds blocks, each starting with its type, such as Service or Workflow(greet)`                                                            |
| A word that isn't quoted                             | `'hello' is not a value: quote a string, as in "hello"`                                                                                           |

## Values

| Value       | Form                                                      | Allowed                                                                                                       |
| ----------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| String      | `"text"` or `'text'`                                      | Everywhere                                                                                                    |
| Number      | `8080`, `-1.5`, `1e3`, `0x1F`, `30_000`                   | Everywhere                                                                                                    |
| Boolean     | `true`, `false`                                           | Everywhere                                                                                                    |
| Null        | `null`                                                    | Everywhere                                                                                                    |
| List        | `[value, value]`, or `- value` items below its name       | Everywhere                                                                                                    |
| Object      | Its name alone, with one `key = value` below it per line  | Everywhere                                                                                                    |
| Reference   | `@id`                                                     | Where an attribute takes one, such as a step's `connector`                                                    |
| Placeholder | `%env(NAME)%`, `%env(NAME, "default")%`, `%secret(NAME)%` | Only in the service's `Config`                                                                                |
| File        | `%file("path")%`, `%json("path")%`, `%yaml("path")%`      | Where a literal is, with the exceptions in [Files](#files)                                                    |
| Expression  | `{{ ... }}`, `(mus){{ ... }}`, `(pour){{ ... }}`          | Where an attribute takes one ([Blocks](#blocks) says which)                                                   |
| Template    | `"text {{ ... }} text"`                                   | Where an expression is allowed. On one line; its expressions use the default engine ([Templates](#templates)) |

Whether a value has the type its attribute expects is checked when you validate, for a value written in the script: `port = "8080"` is `DSL_INVALID_VALUE`, since a quoted value is a string, and so is a template. A value that is only known when the service starts, from an expression, the environment or a file, is checked then. At that point a string where a number, an integer or a boolean is expected is converted if it is written exactly as JSON writes one: `"8080"`, `"8080.0"`, `"8.08e3"` and `"true"` convert, while `" 8080"`, `"+8080"`, `"0x1F"`, `"01"`, `"30_000"`, `""` and `"yes"` stay strings, and stop the start. The conversion happens where the value is used: `config.port` itself stays the string the environment gave.

A string is written between double or single quotes, which behave alike, and ends on the line it starts on. Inside it, a backslash escapes as in JavaScript:

| Escape                                   | Gives                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `\"`, `\'`, `\\`                         | The quote or the backslash                                              |
| `\n`, `\t`, `\r`, `\b`, `\f`, `\v`, `\0` | A line feed, a tab, and the other control characters of JavaScript      |
| `\xNN`, `\uNNNN`, `\u{N...}`             | The character with that code, in hexadecimal, such as `é` for `é`       |
| `\{{`                                    | A literal `{{`, which would otherwise start an expression               |
| `\` at the end of the line               | Nothing: the string goes on with the next line, leading spaces included |
| `\` before any other character           | That character                                                          |

A placeholder inside a string is not replaced: `"Bearer %secret(TOKEN)%"` is that text. Use a template that reads `config`.

A number is written in one of these forms:

| Form        | Examples            | Notes                                                         |
| ----------- | ------------------- | ------------------------------------------------------------- |
| Integer     | `8080`, `-3`, `007` | Leading zeros are allowed and don't make it octal: `007` is 7 |
| Float       | `1.5`, `-0.25`      | Digits on both sides of the point: `.5` and `5.` are errors   |
| Exponent    | `1e3`, `2.5E-3`     | `1e3` is the integer 1000                                     |
| Hexadecimal | `0x1F`, `0XFF`      | Not negative                                                  |
| Binary      | `0b1010`            | Not negative                                                  |
| Octal       | `0o17`              | Not negative                                                  |

There is no `+` sign. A number can group its digits with underscores, as in JavaScript: `30_000` is the same as `30000`. An underscore can only stand between two digits, so `30_`, `30__000` and `1_.5` are errors. Only numbers written in a script take underscores: a value from `%env(...)%` such as `"30_000"` stays a string. Numbers are JavaScript numbers: an integer beyond 2^53 loses its last digits, and a number beyond about `1.8e308` is not checked and has no value in JSON.

Every amount of time is in milliseconds: a setting such as `timeout = 30_000` waits 30 seconds, and the `duration` of an event is in milliseconds too.

### Placeholders

| Placeholder              | Gives                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `%env(NAME)%`            | The environment variable `NAME`. The service doesn't start if it isn't set            |
| `%env(NAME, "default")%` | The variable, or the default, a string, if it isn't set. An empty variable is a value |
| `%secret(NAME)%`         | A secret: for now, the environment variable `NAME`. It can't have a default           |

The name follows the parenthesis directly and has the form of an id. The default is one string, in single or double quotes, on the same line; it takes the escapes of a string and no expression. A placeholder can also be an item of a list or a value of an object in `Config`, as in `hosts = [%env(HOST_A)%, %env(HOST_B, "localhost")%]`. Its value is always a string, and that string is what `config.<key>` holds. Anywhere outside the service's `Config` a placeholder is `DSL_NOT_ALLOWED`.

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

- a schema's keywords and defaults, and a rule's `when`, `path` and `error` (`DSL_NOT_ALLOWED`);
- names of events: a `Stream`'s or `Progress`'s `events`, and an `Event`'s `on` (`DSL_NOT_ALLOWED`);
- a log step's `level` and `message` (`DSL_NOT_ALLOWED`);
- an attribute that takes a reference, such as an agent's `model` (`DSL_INVALID_VALUE`).

`%file(...)%` gives the file's text as it is, with its final line ending; trim it in an expression if that matters. A file is read as UTF-8, of any size. A JSON file must hold one JSON value, so an empty file is an error; an empty YAML file gives `null`. In YAML, `0x1F` is the number 31, while `1_000` and `2024-01-01` are strings. A path that names a directory is `DSL_FILE_NOT_FOUND`.

An expression can't read a file. To use one in an expression, read it into `Config`, and the expression reads `config.<key>`.

The path is a string, relative to the directory of the script that reads it, and can't be absolute or leave the [project root](#bundling-a-script), by default the directory of the main script: such a path is `DSL_INVALID_VALUE`.

The path can also be a [data URL](https://www.rfc-editor.org/rfc/rfc2397), which holds the file's text, base64 if it says `;base64` and percent-encoded otherwise: `%yaml("data:application/yaml;base64,cmF0ZTogMwo=")%` reads as a file that holds `rate: 3` would. Its media type is only a label: the placeholder says how the text is read. `tessere bundle` writes files this way. A data URL that can't be decoded is `DSL_INVALID_VALUE`. `tessere validate` reports a file that can't be read as `DSL_FILE_NOT_FOUND`, and a file that isn't valid JSON or YAML as `DSL_INVALID_FILE`. YAML is read with its core schema: `no` is a string, and a duplicate key, a second document or a YAML 1.1 tag such as `!!binary` is an error. The data is checked against what the attribute takes when the service starts, as any value is then.

### References

`@id` refers to one of the service's definitions, the blocks written directly in [`Service`](#service), by its id. A reference is written in two places: as the value of an attribute that takes one, and as the id of a block that calls or stands for a definition, such as a handler's `Workflow(@greet)`.

| Attribute                                                                                                                                                              | Points to                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ConnectorStep.connector`                                                                                                                                              | A connector, such as an [HttpConnector](#httpconnector)                                        |
| `WorkflowStep.workflow`                                                                                                                                                | A [Workflow](#workflow)                                                                        |
| `AgentStep.agent`                                                                                                                                                      | An [Agent](#agent)                                                                             |
| `Agent.model`, `PromptStep.model`                                                                                                                                      | A model, such as an [AnthropicModel](#anthropicmodel)                                          |
| `options.query` of a step whose connector is a [PostgresConnector](#postgresconnector), a [MysqlConnector](#mysqlconnector) or a [MongodbConnector](#mongodbconnector) | A [Query](#query) of that connector, or [a MongodbConnector's](#queries-of-a-mongodbconnector) |
| A schema's type, as in `to: @address`                                                                                                                                  | A [named schema](#named-schemas), `Schema(address)`                                            |

| Block                                                                                                                                                       | Its id points to                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Workflow(@id)` in a handler, a GraphQL resolver, a schedule, a watcher, a Kafka or AMQP route, an agent's or an `McpListener`'s `Tools`, a test or `Mocks` | A [Workflow](#workflow)                                                                                                                                                  |
| `Agent(@id)` in the same places                                                                                                                             | An [Agent](#agent)                                                                                                                                                       |
| `Connector(@id)` in an agent's `Tools` or in `Mocks`                                                                                                        | A connector                                                                                                                                                              |
| `Model(@id)` in `Mocks`                                                                                                                                     | A model                                                                                                                                                                  |
| `Listener(@id)` in a test                                                                                                                                   | A listener                                                                                                                                                               |
| `Handler(@id)`, `Validator(@id)`, `Responder(@id)` in an HTTP, OpenAPI or gRPC listener                                                                     | The listener's own handler, validator or responder with that id: not a definition of the service, but a block of the listener's `Handlers`, `Validators` or `Responders` |
| `Handler(@id)`, `Error(@id)` in a GraphQL listener                                                                                                          | The listener's own handler or error with that id, a block of its `Handlers` or `Errors`                                                                                  |

A reference gives the block itself: every reference to a block, and the block, are the same instance. A reference can point to a definition written further down, or in another file. It is a value of its own: it can't be written inside an expression or a string. A reference to nothing, or to a definition of another kind, is `DSL_UNRESOLVED_REFERENCE`, which lists the ids that fit; a plain value where a reference is expected is `DSL_INVALID_VALUE`; a reference where none is taken is `DSL_NOT_ALLOWED`.

A reference to a query is looked for only among the `Queries` of the step's own connector, not among the service's definitions or another connector's queries. A query of another connector, even with the same id, is `DSL_UNRESOLVED_REFERENCE`, which lists the connector's queries.

## Expressions

| Engine       | Indicator         | Gives     |
| ------------ | ----------------- | --------- |
| JavaScript   | `js`, the default | Any value |
| Mustache     | `mus`             | A string  |
| CoffeeScript | `pour`            | Any value |

`{{ ... }}` uses the default engine. An indicator in parentheses directly before the braces selects another: `(mus){{ ... }}`, `(pour){{ ... }}`, or `(js){{ ... }}` to name the default. Nothing may stand between the indicator and `{{`: `(mus) {{ ... }}` is `DSL_SYNTAX`. An indicator the distribution doesn't have is `DSL_INVALID_EXPRESSION`, which lists those it has: `Unknown expression engine 'ruby'. Available: js, mus, pour`.

The text between the braces is trimmed at both ends and given to the engine as it is written. The lines inside keep their indentation, which matters for the text Mustache gives and for CoffeeScript.

An expression ends at its closing `}}`, which is found without reading the language inside:

- **JavaScript:** the first `}}` outside a string, a template literal, a comment and a pair of braces the expression opens. So `{{ { a: { b: 1 }} }}` and `{{ "a }} b" }}` are read as you would expect. A regular expression is not recognised: one that holds a quote, or `\/` before its closing `/`, as in `/\//g`, is read as the start of a string or a comment, and gives `DSL_SYNTAX: Unterminated expression`. Use a string method there instead, such as `params.name.replaceAll("/", "-")`. A `//` comment runs to the end of its line, so a `}}` after it on that line doesn't close the expression.
- **Mustache and CoffeeScript:** the first `}}` that doesn't close a `{{` inside the expression. Text that holds `}}` of its own, such as JSON written in a Mustache template or `{a: {b: 1}}` in CoffeeScript, ends the expression early: write the braces apart, `} }`.

A string with expressions in it is a [template](#templates).

### When expressions are evaluated

| Timing                    | Evaluated                                                                     | Examples                                                                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **At start**              | Once, when the service starts, before the block is created                    | `Config`, a listener's, a connector's or a model's `Config`, `logLevel`, `enabled`, a schedule's `cron`, an agent's `instructions`                 |
| **Per request**           | By an HTTP, OpenAPI or MCP listener, for each request                         | `Session`, a handler's `store`, the `params` of its `Workflow(@id)`, a validator's `condition`, a responder's `condition`, `headers` and `body`    |
| **Per event**             | By a `Stream` or a `Progress`, for each event it may send                     | An `Event`'s `condition` and `data`                                                                                                                |
| **Per run**               | For each run a schedule, a file change or a call of an agent starts           | A `ScheduleListener`'s or `FilesystemListener`'s `Session` and the `params` of its calls; an agent's `prompt`, `messages` and its tools' `params`  |
| **Per step**              | By the workflow, each time the step runs                                      | A step's `condition`, `DataStep.resolver`, `ConnectorStep.options`, `WorkflowStep.params`, `PromptStep.prompt`, a `LogStep`'s `message` and `data` |
| **Per run of a workflow** | By the workflow: the rules before its first step, the resolver after its last | The `condition` of a `Rule` of its `Params`, the `resolver` of its `Result`                                                                        |
| **Per record**            | By the logger, for each record of the app log                                 | `Logger.layout`                                                                                                                                    |
| **Per call**              | In a test, each time a mock is called                                         | A mock's `condition`, `response` and `result`                                                                                                      |
| **Per test**              | In a test, once its call has ended                                            | `Expect.that`, a `Check`'s `value`                                                                                                                 |

The service's `Config` is evaluated first, from top to bottom, so that every other expression can read `config`. A workflow's `Result` `resolver` is evaluated once, after the last step, and the `condition` of each of its `Params`' rules once, before the first.

Every expression is checked when you validate, and compiled when the service starts. What an error does when one is evaluated depends on the timing:

- **At start**, the service doesn't start. It exits with 1 and says which value: `Cannot evaluate config.parsed in Config at index.tess:3:3: …`, or `Cannot build HttpListener 'api' at index.tess:7:3: …`.
- **Per request**, the request fails: an HTTP listener answers 500, `{"message":"Internal Server Error"}`, and the event `request.failed` carries the error's message. A call's `params` too, with the reason `mapping`: they are the script's to get right, so check what they read from a request with a [Validator](#validator) first.
- **Per step**, the step fails (`step.failed`), and so does the workflow (`workflow.failed`), with the error's message.

### Names in scope

`config` is in scope everywhere. A block adds names for everything written inside it, so the names of a row also hold for the blocks inside that place.

| Where                                                                                    | Names                                                                         |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| The service's `Config`                                                                   | `config`, with the keys above, `process`                                      |
| Other values evaluated at start, such as a block's `Config` or an agent's `instructions` | `config`                                                                      |
| An `HttpListener`'s or an `OpenApiListener`'s `Session`                                  | `config`, `request`                                                           |
| An `HttpListener`'s `Handlers`, `Validators`, `Responders` and `Routes`                  | `config`, `request`, `session`, `workflow`, `agent`, `vars`                   |
| The `Responder` of a [Validator](#validator)                                             | The same, and `errors`                                                        |
| An `OpenApiListener`'s `Handlers` and `Routes`                                           | `config`, `request`, `session`, `workflow`, `agent`, `vars`                   |
| An `OpenApiListener`'s own `Responders`                                                  | The same, and `errors`                                                        |
| The `Events` of a [Stream](#stream)                                                      | The names of its handler, and `event`                                         |
| An `McpListener`'s `Session`                                                             | `config`, `request`                                                           |
| An `McpListener`'s `Tools`                                                               | `config`, `request`, `session`                                                |
| The `Events` of a tool's `Progress`                                                      | The names of its tool, and `event`                                            |
| A `ScheduleListener`'s `Session`                                                         | `config`, `schedule`                                                          |
| A `ScheduleListener`'s `Schedules`                                                       | `config`, `schedule`, `session`                                               |
| A `FilesystemListener`'s `Session`                                                       | `config`, `file`                                                              |
| A `FilesystemListener`'s `Watchers`                                                      | `config`, `file`, `session`                                                   |
| A `GrpcListener`'s `Session`                                                             | `config`, `request`, `metadata`                                               |
| A `GrpcListener`'s `Handlers`, `Responders` and `Routes`                                 | `config`, `request`, `metadata`, `session`, `workflow`, `agent`, `vars`       |
| A `GraphqlListener`'s `Session`                                                          | `config`, `request`                                                           |
| A `GraphqlListener`'s `Handlers`, `Errors`, `Queries`, `Mutations` and `Resolvers`       | `config`, `request`, `session`, `args`, `parent`, `workflow`, `agent`, `vars` |
| A workflow's `Steps` and `Result`                                                        | `config`, `params`, `state`                                                   |
| The step of a `CollectionStep`, at any depth                                             | `config`, `params`, `state`, `item`, `index`                                  |
| The `Rules` of a workflow's or an agent's `Params`                                       | `config`, `params`                                                            |
| An agent's `prompt` and `messages`, and the `params` of its `Tools`                      | `config`, `params`                                                            |
| The `Logger`'s `layout`                                                                  | `config`, `log`, `session`, `workflow`, `vars`                                |
| A test file's values evaluated at start, in its tests and `Mocks`                        | `config`, `fixtures`                                                          |
| A test's `Expect`: `that`, and a `Check`'s `value`                                       | `config`, `outcome`, `result`, `value`, `state`, `reply`, `error`, `fixtures` |
| A mock of a connector: a `Call`'s `condition` and `response`                             | `config`, `request`, `fixtures`                                               |
| A mock of a workflow or an agent: a `Call`'s `condition` and `result`                    | `config`, `params`, `fixtures`                                                |
| A mock of a model: a `Reply`'s `condition`                                               | `config`, `request`, `fixtures`                                               |

| Name                                           | What it is                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`                                       | The service's `Config`: every key, by name                                                                                                                                                                                                                                  |
| `process`                                      | What the distribution gives about the process that runs the service, such as `process.cpus` ([Config](#process))                                                                                                                                                            |
| `request`                                      | The incoming request ([Route](#route) describes an HTTP request), a gRPC call's request message ([GrpcListener](#grpclistener)), or a GraphQL request's method, path, headers and operation ([GraphqlListener](#graphqllistener)); in a mock, the request it is called with |
| `metadata`                                     | A gRPC call's metadata, by lower-case name ([GrpcListener](#grpclistener))                                                                                                                                                                                                  |
| `args`                                         | A GraphQL field's arguments ([GraphqlListener](#graphqllistener))                                                                                                                                                                                                           |
| `parent`                                       | The object a GraphQL field is a field of, `null` for a field of `Query` or `Mutation` ([GraphqlListener](#graphqllistener))                                                                                                                                                 |
| `schedule`                                     | The schedule that is due, and when ([ScheduleListener](#schedulelistener))                                                                                                                                                                                                  |
| `file`                                         | The file that changed, and how ([FilesystemListener](#filesystemlistener))                                                                                                                                                                                                  |
| `session`                                      | The request's session: its `id`, and what the listener's `Session` gave                                                                                                                                                                                                     |
| `workflow`                                     | The result of the workflow a handler of this request called; undefined until it has run                                                                                                                                                                                     |
| `agent`                                        | The result of the agent a handler of this request called; undefined until it has run                                                                                                                                                                                        |
| `vars`                                         | What the handlers of this request stored with `store`; an empty object before the first                                                                                                                                                                                     |
| `errors`                                       | What a [Validator](#validator)'s parts, or an `OpenApiListener`'s document, found wrong with the request; undefined when a `condition` refused it                                                                                                                           |
| `event`                                        | The event a [Stream](#stream) or a `Progress` is about to send, for an [Event](#event) block                                                                                                                                                                                |
| `params`                                       | The workflow's or the agent's parameters, with defaults applied; in a mock, the parameters it is called with                                                                                                                                                                |
| `item`, `index`                                | The item a [CollectionStep](#collectionstep)'s run is for, and its position in the list, from 0                                                                                                                                                                             |
| `state`                                        | The value of each step that has run so far, under the step's id ([What each step stores](#what-each-step-stores))                                                                                                                                                           |
| `log`                                          | The log record being written, with `log.workflow`, the workflow and step it belongs to ([Logger](#logger))                                                                                                                                                                  |
| `fixtures`                                     | A test's [fixtures](testing.md#fixtures): those of its file, its suites and itself, by name                                                                                                                                                                                 |
| `outcome`, `result`, `value`, `reply`, `error` | What a test's call gave ([Expect](#expect))                                                                                                                                                                                                                                 |

The names are read-only ([JavaScript](#javascript) says what that means). Three mistakes are found when you validate:

- a name that isn't in scope is `DSL_UNKNOWN_NAME`, which lists the names there are;
- a key of `config` that isn't defined is `DSL_UNKNOWN_CONFIG_KEY`, as is, in `Config`, a key defined below the expression that reads it;
- a property the schema of a name doesn't declare is `DSL_UNKNOWN_PROPERTY`, such as `params.nmae`.

Where a schema says what a name holds, the properties an expression reads of it are checked:

| Name                | Checked against                                     | Where                      |
| ------------------- | --------------------------------------------------- | -------------------------- |
| `params`            | The `Params` of the workflow or the agent           | Everywhere inside it       |
| `workflow`, `agent` | The `Result` of what the handler's call refers to   | The handler's `Responders` |
| `process`           | What the distribution gives                         | The service's `Config`     |
| `item`              | The `Item` of the [CollectionStep](#collectionstep) | The step inside it         |

What an expression reads of `state` is not checked. A step id that doesn't exist, a step that hasn't run yet, a step of a bundle read from outside it, and a property its value doesn't have all pass `tessere validate`, and give `undefined` when the workflow runs. A [test](testing.md#testing-a-step) of the step finds them. Reading is checked through objects only: it stops at a map, at an object with `additionalProperties = true`, and at any other value, whose own properties, such as `length`, are not the schema's. A key that is computed, as in `params[key]`, isn't checked, nor is `config[key]`; `config["port"]` is. In a workflow without `Params`, `params` is an empty object, and nothing it reads is checked.

### JavaScript

An expression is a single JavaScript expression, whose result is its value, or a body of statements, whose `return` gives the value.

```text
total = {{ params.items.length * 2 }}

adults = {{
  const adults = params.users.filter((user) => user.age >= 18)
  return util.lodash.groupBy(adults, "country")
}}
```

The source is read as one expression if it can be, and as a body of statements otherwise. So `{{ { accepted: true } }}` and `{{ {} }}` are objects, while `{{ { return 1 } }}` is a body. Anything that isn't one expression is a body, also `a; b`, and a body gives a value only through `return`. One without a `return` at its top level gives `undefined` and the warning `DSL_EXPRESSION_WARNING: This expression has no return statement, so its value is undefined`; a `return` inside an arrow function doesn't count.

**What an expression has.** Besides the names in scope, exactly these:

| Name                           | Has                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| `undefined`, `NaN`, `Infinity` | The values                                                                                         |
| `Math`                         | Everything but `Math.random`                                                                       |
| `JSON`                         | `parse`, `stringify`                                                                               |
| `Object`                       | `keys`, `values`, `entries`, `fromEntries`                                                         |
| `Array`                        | `isArray`, `from`, `of`                                                                            |
| `Number(value)`                | `isFinite`, `isInteger`, `isNaN`, `parseFloat`, `parseInt`, `MAX_SAFE_INTEGER`, `MIN_SAFE_INTEGER` |
| `String(value)`                | `fromCharCode`                                                                                     |
| `Boolean(value)`               | Nothing more                                                                                       |
| `parseInt`, `parseFloat`       | The functions                                                                                      |
| `util`                         | The helpers the distribution mounts on the engine, below                                           |

The methods of values are all there: `text.padStart(…)`, `list.toSorted()`, `list.at(-1)`, `number.toFixed(2)`.

Nothing else is. There is no `Date`, `RegExp`, `Error`, `Map`, `Set`, `Symbol`, `Promise`, `Intl`, `isNaN`, `isFinite`, `encodeURIComponent`, `decodeURIComponent`, `structuredClone`, `console`, `process`, `globalThis`, `require`, `fetch`, `setTimeout`, `eval` or `arguments`: each is `DSL_UNKNOWN_NAME`. For a date, use `util.date`; for a copy, `util.lodash.cloneDeep`; for `Object.assign`, spread, `{ ...a, ...b }`. `Array` and `Object` are not the classes, so test a list with `Array.isArray(value)`, not `instanceof`.

**Helpers.** What is on `util` is the distribution's choice: the helpers it mounts on the engine ([Building a distribution](distro.md#helpers)). A distribution may add its own, such as `util.slugify`, or mount none, and then `util` is `DSL_UNKNOWN_NAME`. A member it doesn't mount is `DSL_INVALID_EXPRESSION`, which lists those it does: `util has no 'slugify'. It has: base64, date, jsonpath, lodash, uuid`. The Standard Distribution mounts these; a distribution that `tessere-distro init` set up mounts only `util.uuid()`, until its maintainer adds more:

| Helper                      | Gives                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `util.lodash.<function>`    | [lodash](https://lodash.com) 4, as an object of its functions                                         |
| `util.jsonpath(data, path)` | A list of the values a [JSONPath](https://www.npmjs.com/package/jsonpath-plus) matches; `[]` for none |
| `util.date(value)`          | A [Day.js](https://day.js.org) date in UTC                                                            |
| `util.base64.encode(text)`  | The Base64 of a string's UTF-8 bytes, with padding                                                    |
| `util.base64.decode(text)`  | The string a Base64 text holds, read as UTF-8                                                         |
| `util.uuid()`               | A random UUID, version 4, in lower case                                                               |

- **`util.lodash`** is not a function, so there is no `util.lodash(value)` and no chaining. It lacks the functions that compile text to code, run later or differ between runs: `template`, `templateSettings`, `runInContext`, `mixin`, `noConflict`, `chain`, `random`, `shuffle`, `sample`, `sampleSize`, `now`, `uniqueId`, `debounce`, `throttle`, `delay` and `defer`. `util.lodash.set` and the like leave a name in scope unchanged, without an error, since it is read-only.
- **`util.jsonpath`** always gives a list, also for one match: `util.jsonpath(params, "$.name")` is `["Ada"]`. Filters work, as in `$.items[?(@.qty > 1)].sku`. A path that isn't valid gives `[]`.
- **`util.date`** takes an ISO 8601 text, a number of milliseconds since 1970, or another `util.date`. It takes one argument: there is no format to parse with. Text without an offset is read as UTC, and text with one is converted: `util.date("2026-03-01T23:30:00+11:00").format()` is `2026-03-01T12:30:00Z`. Without a value, or with `null`, it fails: `util.date needs a value: the current time would differ on every run`. Text that isn't a date doesn't fail: `isValid()` gives `false` and `format()` gives `Invalid Date`. Only Day.js's own methods are there, such as `format`, `add`, `subtract`, `startOf`, `diff`, `isBefore`, `isSame`, `valueOf`, `unix` and `toISOString`, and none of its other plugins, such as time zones. `local()` gives the time zone of the machine the service runs on. As a value, in a body or a step's state, a date becomes its ISO text, `2026-03-01T12:30:00.000Z`.
- **`util.base64`** takes strings only: `util.base64.encode(12)` fails with `util.base64.encode needs a string`. `decode` doesn't fail on text that isn't Base64: it gives what the bytes it finds spell.

**The syntax it takes.** The engine accepts a fixed list of JavaScript, and refuses everything else:

| Accepted                                                                                                                       | Refused                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Strings, numbers (`1_000`, `0x1F`), `true`, `false`, `null`, `undefined`, `NaN`, `Infinity`, regular expressions               | BigInt literals, such as `10n`                                                      |
| Template literals, `` `Hello, ${name}` ``                                                                                      | Tagged templates                                                                    |
| Lists and objects, with spread (`...`), shorthand and computed keys                                                            | Methods and getters in an object (`{ total() { … } }`): write `{ total: () => … }`  |
| Every operator: arithmetic and `**`, comparison, `&&`, `\|\|`, `??`, `!`, bitwise, `? :`, `typeof`, `void`, `in`, `instanceof` | The comma operator (`a, b`), `delete`                                               |
| Optional chaining: `a?.b`, `a?.[0]`, `f?.()`                                                                                   | `new`, `this`, `class`, `import`                                                    |
| Arrow functions, with default, rest and destructured parameters                                                                | `function`, generators, `async` and `await`                                         |
| `const`, `let`, `var`, with destructuring                                                                                      | Computed keys when destructuring                                                    |
| Assignment, `+=`, `??=`, `++` and the like, to local variables                                                                 | Assignment to anything else                                                         |
| `if`/`else`, `switch`, `return`, `throw`, `try`/`catch`/`finally`                                                              | Labels, `with`, `debugger`                                                          |
| `for (const x of list)`, `for (const key in object)`, `break`, `continue`                                                      | `while`, `do…while`, `for (;;)`, and a `for…of` whose variable isn't declared in it |
| Comments, `//` and `/* */`                                                                                                     | A statement that is only `;`, such as the one after `if (a) { … };`                 |

A refused construct is `DSL_INVALID_EXPRESSION`, with the parser's name for it: `Invalid expression: NewExpression is not allowed in an expression`, and likewise `WhileStatement`, `FunctionExpression`, `SequenceExpression`, `ObjectMethod`, `TaggedTemplateExpression`, `LabeledStatement`, `EmptyStatement`. `throw` takes a value, since there is no `Error` to make: `throw "The order has no lines"` fails with that message.

**The names in scope can't be changed**, nor can anything inside them.

- Assigning to one, or to a property of one, is refused when you validate: `Only local variables can be assigned to, the context is read-only: params`.
- A method that changes its object fails when the expression runs: `state.lines.sort()` and `params.items.push(x)` throw a `TypeError`, such as `Cannot assign to read only property '0' of object '[object Array]'`. Use a method that gives a new value, `state.lines.toSorted()`, or a copy: `[...state.lines].sort()`.
- A copy made with spread is one level deep: the objects inside `{ ...params }` are still the originals. For a copy to change all the way down, use `util.lodash.cloneDeep(params)`.
- A body can't declare a name it is given at its top level: `const state = …` in a step is `'state' is already a name of the expression, so it cannot be declared here. Use another name`. The same holds for `config`, `util`, `Math` and the other names of the engine. An arrow function's parameter, or a variable inside a block, may have such a name.

**Blocked properties.** The properties `constructor`, `prototype`, `__proto__`, `__defineGetter__`, `__defineSetter__`, `__lookupGetter__` and `__lookupSetter__` are refused, as something read, as a key of an object the expression makes, and when destructuring: `The property 'constructor' is not allowed`. A key that is only known when the expression runs, as in `data[request.body.key]`, is checked then, and fails the expression with the same message. lodash's own path functions, such as `util.lodash.get`, are not covered.

**The same result for the same input.** An expression in a workflow's `Steps` or `Result`, or in the `Rules` of a workflow's or an agent's `Params`, must give the same result for the same input, since a durable workflow replays it. There, a helper that the distribution marks as varying, such as `util.uuid()`, is `DSL_NOT_ALLOWED`: `This expression can give a different value on every run, as a helper that varies does, such as util.uuid(), which a workflow cannot: a durable workflow replays it`. So is `util` used as a value of its own, as in `const u = util`, or with a key known only when it runs, as in `util[name]`, since it could reach `util.uuid`. Everything else of `util` is allowed there. `util.uuid()` is allowed everywhere else: in `Config`, where it gives one value for as long as the service runs, and in a listener's `Session` or a call's `params`, where it gives one for each request. A workflow that needs an id gets it as a parameter.

**No limits.** An expression runs until it is done: there is no time limit, and no limit on how often a loop runs or how large a value grows. Only JavaScript's own limits apply: a function that calls itself without end fails with `RangeError: Maximum call stack size exceeded`. `while` and `for (;;)` are refused so that a loop always runs over the items of a value, but a loop over a very large list, or an arrow function that calls itself, can still take long.

**No value, and `null`.** `undefined` means no value. A step whose `resolver` gives it stores `null`. In an object, a key whose value is `undefined` counts as left out: a schema takes its default or reports it as required, and a JSON body doesn't have the key. `null` is a value: it is kept, and a schema accepts it only with `nullable = true`. In JSON, `NaN` and `Infinity` are written as `null`, and a `util.date` as its ISO text.

These limits guard against mistakes. They are not a security boundary: scripts are written by the people who run the service.

### Mustache

```text
body = (mus){{
  <ul>
    {{#params.users}}<li>{{name}}</li>{{/params.users}}
  </ul>
}}
```

A Mustache template always gives a string.

| Tag                       | Gives                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `{{name}}`                | The value, with `&`, `<`, `>`, `"`, `'`, `/`, `` ` `` and `=` escaped for HTML                               |
| `{{{name}}}`, `{{&name}}` | The value as it is                                                                                           |
| `{{#name}} … {{/name}}`   | The text between, once for each item of a list, once for another value that holds, not for one that is empty |
| `{{^name}} … {{/name}}`   | The text between, only when the value is empty                                                               |
| `{{.}}`                   | The item itself, in a section over a list of values                                                          |
| `{{! note }}`             | Nothing: a comment                                                                                           |
| `{{=<% %>=}}`             | Nothing: from here on, tags are written `<% name %>`                                                         |
| `{{> name}}`              | An error: partials are not supported                                                                         |

- **Names** are dotted paths from the names in scope, as in `params.user.name`, `params.list.length` and `params.list.0`. Inside a section, a name is first looked up in the item, then in what is around it, so `{{name}}` reads the item and `{{config.env}}` still works.
- **Empty** is `false`, `0`, `""`, `null`, a name that isn't there, and a list without items.
- **A value is written as text:** a number as `1.5`, a boolean as `true`, a list as `1,2,3`, an object as `[object Object]`. A name that isn't there, or is `null`, gives nothing.
- **A line that holds only a section's tag** is left out of the text, with its line break.
- **The text is the template as it is written**, trimmed at both ends: its lines keep the indentation they have in the script.
- **Helpers** are those the distribution mounts on the engine, which a template finds on `util` and calls as lambdas: `{{util.today}}` writes what the function gives, and `{{#util.upper}}…{{/util.upper}}` calls the function it gives with the section's text ([Building a distribution](distro.md#helpers)). The Standard Distribution mounts none, so its templates have no `util` and can't compute: compute in JavaScript first, in a step or in `Config`, and render the result.

When you validate, a tag at the top level is checked as an expression's reads are: a name that isn't in scope is `DSL_UNKNOWN_NAME`, a key `Config` lacks `DSL_UNKNOWN_CONFIG_KEY`. A tag inside a section may read the section's item, so it isn't checked, and gives nothing if the name isn't there; a template with a section isn't checked against a schema either. A tag that names `constructor`, `prototype` or `__proto__`, a partial, and a section that isn't closed (`Unclosed section "params.users"`) or opened are `DSL_INVALID_EXPRESSION`.

### CoffeeScript

`(pour){{ ... }}` is [CoffeeScript](https://coffeescript.org) 2. It is compiled to JavaScript, which the distribution's JavaScript engine then checks and runs, so it reads the same names in scope, has the same helpers (`Math`, `JSON`, ..., and the `util` that the distribution mounts on the JavaScript engine), can't change what it reads, and is held to the same rule in workflows: `util.uuid()` is an error in a workflow's `Steps` and `Result`.

```text
DataStep(coffee)
  resolver = (pour){{ (u.name for u in (params.users ? []) when u.age >= 18).join ", " }}
DataStep(coffee_block)
  resolver = (pour){{
    # The last expression is the value.
    adults = (u for u in (params.users ? []) when u.age >= 18)
    count: adults.length
    byCountry: util.lodash.countBy adults, "country"
  }}
```

- **The value** is the expression's last expression, as in a CoffeeScript function, so it needs no `return`. `return` still ends it early: `return "early" if params.name is "Ada"`.
- **What works:** comprehensions (`x for x in list when ...`, `k for own k, v of object`), ranges (`[1..5] by 2`), destructuring, the existential operator `?` and `?.`, string interpolation (`"#{name}"`), block strings (`"""`), functions with `->` and `=>`, `do`, `if ... then ... else`, `switch`/`when`, `try`/`catch`, `throw`, `is`/`isnt`, `in`, chained comparisons (`1 < x < 3`), `//` and `%%`, splats, objects without braces, and comments with `#` and `###`.
- **What is refused:** `while`, `until` and `loop` (`'while' loops are not allowed in an expression: use 'for'`); JavaScript between backticks (`Embedded JavaScript is not allowed in an expression`); and what JavaScript expressions refuse: `new`, `class`, `@` and `this`, `::`, `delete`, `await`, a name that isn't in scope, and assigning to a name in scope or to a helper (`Only local variables can be assigned to, the context is read-only: state`).
- **Layout.** An expression starts on the line of `{{` or on the line after it. Its other lines are read as they are indented in the script: beside the first line, or as its block when the first line opens one, as `switch params.kind` and a line ending in `->`, `=>` or `try` do. Indent the lines of one block alike.
- **The end** is the first `}}`, wherever it is, since CoffeeScript's comments and `//` operator can't be scanned as JavaScript. So write nested braces apart, as in `{a: {b: 1} }`, or leave the braces out: `{a: {b: 1}}` is `Invalid expression: missing }`.
- **No limit** stops a long loop, such as `for i in [0..1e9]`.

A problem is reported at its place in the CoffeeScript, with the JavaScript engine's message where it is the one that refuses it, such as `NewExpression is not allowed in an expression`.

### Templates

A template is a string with one or more expressions in it. It always gives a string, also when it holds nothing but one expression: `"{{ 1 + 1 }}"` is the text `2`, where `{{ 1 + 1 }}` is the number.

- **Its expressions use the default engine.** An indicator before `{{` is text: `"(mus){{ params.name }}"` gives `(mus)Ada`.
- **Each value becomes text as JavaScript writes it:** `2`, `true`, `null`, `undefined`, `NaN`. A list becomes its items joined by commas, `1,2,3`, and an object `[object Object]`: write `{{ JSON.stringify(value) }}` for those, and `{{ value ?? "" }}` where a value may be missing.
- **`\{{` is a literal `{{`**: `"literal \{{ not an expression }}"`.
- **A template is on one line**, as every string is, and each expression must close inside it: otherwise `DSL_SYNTAX: Unterminated expression in a string: write \{{ for a literal {{`. Inside an expression, use the other kind of quote from the string's own.
- **It is allowed where an expression is.** A key of an object, a value of an enum, a placeholder's default and a file's path are never templates.

## Schemas

A schema describes the shape of a value. Tessere checks values against it, applies its defaults, and gives MCP clients and models its JSON Schema. [Specification](../packages/system/schema/SPEC.md)

```text
Params
  weight: number
    exclusiveMinimum = 0
    description = "The parcel's weight in kilograms"
  country: "NL" | "DE" | "FR"
  express: boolean = false
```

| Schema block                                                    | Describes                         | Checked                                            | A value that doesn't match                                                         |
| --------------------------------------------------------------- | --------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `Params` of a workflow or an agent                              | Its parameters                    | Before the first step, then its `Rules`            | The call is rejected, `WORKFLOW_INVALID_PARAMS`: an HTTP listener answers 400      |
| `Result` of a workflow                                          | Its result                        | When it ends                                       | The workflow fails, `WORKFLOW_INVALID_RESULT`: an HTTP listener answers 500        |
| `Result` of a step                                              | The value the step stores         | When the step has run; not a skipped step's `null` | The step fails, `WORKFLOW_STEP_INVALID_RESULT`                                     |
| `Result` of an agent or a `PromptStep`                          | The answer the model is asked for | When the model answers                             | The model is asked once more, and then the run or the step fails ([Agent](#agent)) |
| `Body`, `Query`, `Headers`, `Path` of a [Validator](#validator) | That part of the request          | For each request, before the handler's call        | The validator's responder answers, 400 by default                                  |
| `Schema(name)`, directly in `Service`                           | A [named schema](#named-schemas)  | Where it is referred to                            |                                                                                    |

A schema block takes no id, and can't be optional. `Params` can also hold [`Rules`](#rules), and a workflow's `Result` a `resolver`. A workflow's `Result` must give a schema even when it has a `resolver`: `Result: any` leaves the result unchecked. Defaults, examples, and the literal values of a call's `params` are checked when you validate. [A schema at a glance](#a-schema-at-a-glance) shows every form in one block.

### Types

| Written as              | Accepts                                                                           |
| ----------------------- | --------------------------------------------------------------------------------- |
| `string`                | A string                                                                          |
| `number`                | A number                                                                          |
| `integer`               | A number without a fractional part                                                |
| `boolean`               | `true` or `false`                                                                 |
| `object`                | An object, which takes any keys with `additionalProperties = true`                |
| `object`, alone         | Only `{}`: an object takes the properties it declares, and this one declares none |
| `any`                   | Any value, unchecked                                                              |
| `email`, `date`, ...    | A string in that [format](#formats)                                               |
| `"NL" \| "DE" \| "FR"`  | One of those values, all strings or all integers                                  |
| `"EUR"`, `1 \| 2 \| 3`  | One value, or one of several: strings, or integers                                |
| `@name`                 | What the [named schema](#named-schemas) `name` accepts                            |
| `[string]`, `[@line]`   | A list whose items are of that type                                               |
| `map(number)`           | An object whose keys are data, and whose values are of that type                  |
| `map`, with `Values: T` | The same, for values that need keywords                                           |

A type is written after the colon of a property, or of a schema block, as in `Params: string`. `|` lists values only: `string | integer` is an error, since a value has one type. A keyword of another type, such as `maxLength` on a number, is an error; an integer is a number. `null` is accepted only with `nullable = true`, or by `any`.

- **A number** is any finite number: `NaN` and `Infinity` are not. **An integer** is a number without a fractional part, so `2.0` is one. **An object** is not a list and not `null`.
- **The values of an enum** are all strings or all integers; decimals, `true`, `false` and `null` are not values (`The values of an enum, joined by |, must all be strings, or all integers`). A line may break after a `|`.
- **The type may be left out** where the lines below give it: properties make an object, a `- ` item a list, and a keyword the type it belongs to, so `code:` with `minLength = 2` below it is a string and `amount:` with `minimum = 0` a number. A property with nothing to tell its type is `DSL_MISSING_REQUIRED`.
- **`array` and `list` are not types**: `'array' is not a type: a list is written with a - item below it, or as [string]`. Nor is `?` after a type: optional is written after the name, `note?: string`.
- **A schema block that isn't an object** gives its type after its name, with its keywords below it: `Params: string`, `Result: [string]`, `Result: any`.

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

Keywords are written on the lines below the property or the block they belong to, as plain data:

| Keyword                                                        | Value                                       |
| -------------------------------------------------------------- | ------------------------------------------- |
| `minLength`, `maxLength`, `minItems`, `maxItems`               | An integer, 0 or more                       |
| `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`   | A number, also for an integer               |
| `pattern`                                                      | A string that is a valid regular expression |
| `uniqueItems`, `additionalProperties`, `nullable`, `sensitive` | `true` or `false`                           |
| `title`, `description`                                         | A string that is not empty                  |
| `examples`                                                     | A list in brackets                          |

A value of the wrong kind is `DSL_INVALID_VALUE`, and an expression, a template, a placeholder or a reference `DSL_NOT_ALLOWED`. A format takes the keywords of a string: `email` with `maxLength = 50`.

These are all the keywords. `type`, `format`, `enum`, `required` and `default` are written by the notation, as `name: string`, `name: email`, `name: "a" | "b"`, `name?:` and `= value`, and writing one as a keyword is `DSL_UNKNOWN_ATTRIBUTE`, which says what to write. There is no `const` (write one value as the type: `currency: "EUR"`), and no `multipleOf` or `oneOf`: state such a rule in [`Rules`](#rules).

A value gets at most one problem. It is checked for its type, then its enum, then its format, then its limits in this order: `minLength`, `maxLength`, `pattern`; `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`; `minItems`, `maxItems`, `uniqueItems`. The items of a list and the properties of an object are then checked each in turn. Two items are equal for `uniqueItems` when they hold the same data, whatever the order of their keys.

### Properties, lists and maps

- **A property** is its name, a colon and its type, as `weight: number`, with its keywords below it. It must be given unless a `?` follows its name, as in `note?: string`, or it has a default, written after its type, as in `express: boolean = false`. Writing both is an error, since the default makes it optional already.
- **A property's name** has the form of a key, or is quoted for any other text, as in `"@type": string`. Names are unique in their object, and keep their order. Expressions read them as `params.weight`, or `params["x-request-id"]` for a name with `-`. A name followed by a colon is always a property, whatever its capitals: in an object, `Values: number`, `Rules: string` and `Items?: string` declare properties of those names.
- **An object** accepts only the properties it declares, unless it says `additionalProperties = true`.
- **A default** is a literal on the line of its property, after its type: a string, a number, a boolean, `null`, or a list in brackets, as in `tags: [string] = []`. It can't be an object, an expression, a placeholder or a file. It must match the property's schema, its format and limits too: `when: date = "2026-02-30"` is `DSL_INVALID_VALUE: 'default' must be a date`. `null` is a default only for a property that is `nullable` or `any`. A default applies when the property is left out or is `undefined`; a `null` that is given stays `null`. It applies inside objects that are there: since an object can't be a default, the defaults inside an optional object apply only when the object is given.
- **A list's items** have the schema of the `- ` item below it: a type with its keywords below it, or the properties of an object, the first after the dash. The list's own keywords are written beside its item, and a list has one item.
- **`[T]` and `map(T)`** are the one-line forms of a list and of a map. `T` is anything that can be written as a type: a type word, a format, a named schema, values joined by `|`, or another `[T]` or `map(T)`, as in `[[integer]]`, `["x" | "y"]`, `[map(number)]` and `map([string])`. Items or values that need keywords, or are objects with properties, are written below instead.
- **A map's values** that need keywords are written as a `Values` entry below a bare `map`, as `Values: number` with its keywords below it. A map must give the type of its values, as `map(T)` or with `Values`: a bare `map` without it is not reported by `tessere validate`, but the service doesn't start, with `a map needs the schema of its values`. Below `map(T)`, which has given the type already, `Values` is an error.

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

A shape several workflows or agents share is written once, directly in `Service`, and referred to as a type, `@name`:

```text
Schema(address)
  city: string

Workflow(ship)
  Params
    to: @address
```

A schema that refers to a named one can add only `title`, `description`, `examples`, `nullable` and `sensitive`, and as a property a `?` and a default. Named schemas can't refer to each other in a cycle. Their ids are unique across the service, whatever the kind of definition, and named schemas can live in a file of their own, imported into `Service`: `import "./schemas.tess"`.

A named schema can have any type: `Schema(sku): string`, with a `pattern` below it, names a kind of string, and `Schema(tags): [string]` a list. It is used wherever a type is: `code: @sku`, `[@address]`, `map(@address)`. A keyword that isn't one of the five is `DSL_INVALID_VALUE` (`A schema that refers to @address can only add title, description, examples, nullable, sensitive: 'minLength' belongs in the named schema`). A name that isn't defined is `DSL_UNRESOLVED_REFERENCE`. A cycle is `DSL_REFERENCE_CYCLE` (`@a → @b → @a`), so a shape that holds itself, such as a tree, can't be described: use `any` for the part that repeats. A named schema takes no `Rules`.

### Formats

| Format         | Accepts                                                                                     | Refuses                                         |
| -------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `date`         | `YYYY-MM-DD`, a date that exists: `2024-02-29`                                              | `2023-02-29`, `2026-1-01`, a date with a time   |
| `time`         | `hh:mm:ss`, optional fractions, then `Z` or an offset: `09:30:00Z`, `23:59:60.5+01:00`      | `09:30:00` (no offset), `9:30:00Z`, `24:00:00Z` |
| `date-time`    | A `date`, `T` or `t`, and a `time`: `2026-11-19T09:30:00+01:00`                             | A space for the `T`, a time without an offset   |
| `duration`     | ISO 8601: `P3DT4H`, `PT0.5S`, `P2W`; fractions only in seconds                              | `P`, `PT`, `3D`, `P1H`, `P1.5D`                 |
| `email`        | An address as the HTML specification defines a valid one: `ada@example.com`                 | `ada@`, `@example.com`, `ada@-example.com`      |
| `hostname`     | Labels of letters, digits and `-`, at most 63 characters each and 253 together; a final `.` | `-api.example.com`, `api..com`, a space         |
| `ipv4`, `ipv6` | An address: `192.168.0.1`, `2001:db8::1`                                                    | `256.0.0.1`, `1.2.3`; an IPv4 address as `ipv6` |
| `uri`          | An absolute URI, with its scheme, in ASCII: `https://example.com/a?b=c#d`                   | `example.com`, `/relative`, a space, `%zz`      |
| `uuid`         | 8-4-4-4-12 hexadecimal digits, of any version, in upper or lower case                       | One without hyphens                             |

Each is for strings, and always checked. A distribution can add formats of its own, declared in a component's manifest. A value stays as it is: a `date-time` is a string in `params`, not a date.

### Rules

A workflow's or an agent's `Params` can give `Rules`, for what a schema can't state, such as a quantity that must be a multiple of 24. `Rules` holds `Rule(id)` blocks. The id is required, unique among the rules, and reported as `rule`.

| Entry       | Value                                                                                                           | Required |
| ----------- | --------------------------------------------------------------------------------------------------------------- | -------- |
| `condition` | What must hold: an expression that reads `config` and `params`. Any value that counts as true holds             | Yes      |
| `error`     | An object of plain values, also nested objects and lists, whose attributes are the script's own; no expressions | Yes      |
| `when`      | The path of a parameter, or a list of them, that must be given, present and not `null`, for the rule to run     |          |
| `path`      | The path of the parameter the rule is about, reported with its error                                            |          |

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

Rules run once the parameters match the schema, with its defaults applied. Each rule whose condition doesn't hold is reported as `{ "rule", "path", "error" }`: its name, its `path` if it gives one, and its error. The parameters are then rejected, as parameters of the wrong shape are.

- **Every rule runs**, in the order written, and all that don't hold are reported together. A rule doesn't stop the ones after it.
- **`when`** with a list needs every path of it given. A rule whose `when` isn't met is skipped, and counts as holding. `tessere validate` warns about a `when` that names a parameter always given, required or with a default.
- **A path** is written as an expression reads it, and goes through the properties of objects only: `account.number`. It can't go into a list or a map, so `lines[0].sku` is `DSL_INVALID_VALUE`. A key that isn't a name is written in brackets as a JSON string, also when it comes first: `when = '["x-request-id"]'`. `tessere validate` checks that each path names a parameter.
- **A condition** is held to the rule for workflows: `util.uuid()` is an error in it.
- A rule without a `condition` or an `error` is `DSL_MISSING_REQUIRED`; any other entry is `DSL_UNKNOWN_ATTRIBUTE`; two rules with one id are `DSL_DUPLICATE_ID`. Only the `Params` of a workflow or an agent take `Rules`.

A condition that can't be evaluated, such as one that reads a property of a parameter that wasn't given, is a mistake in the script. The run fails, and an HTTP listener answers 500, but the workflow hasn't started, so it writes no `workflow.failed`: the log has only the listener's `request.failed`, without the reason. Give the rule a `when` for each optional parameter it reads, and [test](testing.md#testing-a-workflow) it with those parameters left out; a test shows the error, `The rule '<id>' of workflow '<id>' cannot be evaluated: …`.

### Problems

A value that doesn't match its schema gives a problem for each value that is wrong: its `path`, a `code`, and a `message`, such as `items[2].quantity must be at least 1`. A message never shows the value.

| Code               | Message, after the path                                                                                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `required`         | `is required`; for the whole value, `must be given`                                                                                                                                                                                                         |
| `type`             | `must be a string`, `a number`, `an integer`, `true or false`, `an object`, `a list`; with `or null` for a nullable one                                                                                                                                     |
| `enum`             | `must be one of NL, DE`                                                                                                                                                                                                                                     |
| `format`           | `must be a date`, `a time with an offset`, `a date and time with an offset`, `a duration`, `an email address`, `a host name`, `an IPv4 address`, `an IPv6 address`, `an absolute URI`, `a UUID`; for a distribution's format, `must be in the format 'sku'` |
| `minLength`        | `must be at least 2 characters long`                                                                                                                                                                                                                        |
| `maxLength`        | `must be at most 5 characters long`                                                                                                                                                                                                                         |
| `pattern`          | `must match the pattern [A-Z]{3}`                                                                                                                                                                                                                           |
| `minimum`          | `must be at least 1`                                                                                                                                                                                                                                        |
| `maximum`          | `must be at most 100`                                                                                                                                                                                                                                       |
| `exclusiveMinimum` | `must be greater than 0`                                                                                                                                                                                                                                    |
| `exclusiveMaximum` | `must be less than 50`                                                                                                                                                                                                                                      |
| `minItems`         | `must have at least 1 item`                                                                                                                                                                                                                                 |
| `maxItems`         | `must have at most 3 items`                                                                                                                                                                                                                                 |
| `uniqueItems`      | `must not have two equal items`                                                                                                                                                                                                                             |
| `unknown`          | `is not a property. Available: item, quantity`, or `Available: none`                                                                                                                                                                                        |

- **The path** is written as an expression reads it: `account.number`, `items[2].quantity`, `headers["x-request-id"]`. It is empty for the value as a whole, and the message then names the value: `The parameters must be an object`, `The result …`, `The value …` for a step's, `The answer …` for a model's.
- **The order** is that of the schema: each property in the order declared, with what is inside it, then the keys the object doesn't declare, in the order given.
- A workflow without `Params` that is given parameters reports `unknown`: `The workflow takes no parameters`. It accepts none, or an empty object.
- **Who sees them.** The problems, or the failed rules, go to the log, in the event `request.failed` of an HTTP listener, to MCP clients and to models. Parameters that a handler gives are the script's mistake, so an HTTP client gets only `500` and `{"message":"Internal Server Error"}`. To answer a client's own mistake with `400` and its problems, check the request with a [Validator](#validator) before the handler calls the workflow.

Values aren't converted: the string `"2"` is not an integer. The one exception is a [Validator](#validator)'s `Query`, `Path` and `Headers`, which arrive as text and are converted where the schema asks for a number, an integer or a boolean. Without a validator, a handler converts what a protocol sends as text, as in `page = {{ Number(request.query.page) }}`.

### JSON Schema

A schema is given to others as JSON Schema, draft 2020-12, which accepts exactly what the schema does:

- an MCP client gets a tool's `Params` as its `inputSchema`, and its `Result` as its `outputSchema` when the result is an object;
- a model gets the `Params` of each of an agent's tools, and the `Result` of the agent or the `PromptStep` it answers for, as the shape of its answer.

Parameters a script binds for a tool are left out. Parameters that aren't an object, such as `Params: string`, are given as an object with one required property, `value`.

| In a script                              | In JSON Schema                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `string`, `number`, `integer`, `boolean` | `"type"`, written out also where the script leaves it implied                                  |
| `any`                                    | `{}`, without a type                                                                           |
| `nullable = true`                        | `"type": ["string", "null"]`, and `null` added to an enum's values                             |
| `"NL" \| "DE"`                           | `"type": "string", "enum": ["NL", "DE"]`                                                       |
| A format, such as `email`                | `"type": "string", "format": "email"`; a distribution's pattern format also gives its pattern  |
| `pattern`                                | Wrapped in `^(?:…)$`, since JSON Schema's patterns match anywhere in a string                  |
| The limits, `uniqueItems`                | The same keywords                                                                              |
| A list                                   | `"type": "array", "items": …`                                                                  |
| An object                                | `"type": "object"`, its `properties`, `"additionalProperties": false`, or `true` if it says so |
| A property without `?` or a default      | Listed in `required`                                                                           |
| A default                                | `"default"` in the property, which is not in `required`                                        |
| `map(T)`                                 | `"type": "object", "additionalProperties": …`, the schema of `T`                               |
| `@name`                                  | The named schema, written out in place: there are no `$ref`s                                   |
| `title`, `description`, `examples`       | Kept                                                                                           |
| `sensitive`, `Rules`                     | Left out: describe a rule in a `description`, which callers read                               |

A format a distribution checks in code is only named.

### A schema at a glance

Every form a schema block takes, here in a workflow's `Params`. `address` and `sku` are named schemas of the service.

```text
Params                              // No id. Object by its properties; or Params: string, Params: [string], Params: any
  description = "Every type"        // Keywords of the block itself: title, description, examples, nullable, sensitive, additionalProperties
  s: string                         // Required: no ? and no default
    minLength = 1                   // Integer, 0 or more
    maxLength = 10
    pattern = "[a-z]+"              // The whole string must match
  n: number
    minimum = 0                     // May equal
    maximum = 10
  x: number
    exclusiveMinimum = 0            // May not equal
    exclusiveMaximum = 1.5
  i: integer
    minimum = -5
  b: boolean
  o: object                         // Only {} without properties, unless:
    additionalProperties = true     // any keys, unchecked
  anything: any                     // Unchecked; null too
  e: email                          // A format is a string: date, time, date-time, duration, email, hostname, ipv4, ipv6, uri, uuid
  str_enum: "a" | "b" | "c"         // One of these strings
  int_enum: 1 | 2 | 3               // One of these integers
  wrapped: "first" |                // A line may break after |
    "second" |
    "third"
  to: @address                      // A named schema
  opt_to?: @address                 // ? makes it optional
    description = "Where it also goes"   // A referring schema adds only title, description, examples, nullable, sensitive
    nullable = true                 // null is accepted too
  code: @sku                        // A named schema that is a string
  list: [string]                    // One-line list
  list_of_named: [@address]
  list_of_enum: ["x" | "y"]
  nested_list: [[integer]]
  list_of_map: [map(number)]
  m: map(number)                    // Keys are data; every value a number
  map_of_list: map([string])
  map_of_named: map(@address)
  mk: map                           // A bare map needs Values below it
    Values: integer
      minimum = 0
  implied_object:                   // Properties below make it an object
    a: string
    b?: integer
  implied_list:                     // A - item below makes it a list
    minItems = 1                    // The list's own keywords, beside the item
    uniqueItems = true
    - string                        // The item's type, with its keywords below
      minLength = 1
  list_of_objects:
    - sku: string                   // The item's first property after the dash
      quantity: integer = 1         // A default makes it optional; no ? with it
        minimum = 1
  implied_string:                   // A keyword alone implies its type
    minLength = 2
  secret?: string
    sensitive = true                // Left out of logs and events
  with_default: integer = 5         // A literal: string, number, boolean, null or [list]
  def_list: [string] = ["a"]
  "x-quoted": string                // A quoted name, read as params["x-quoted"]
  "@type"?: string
  hy-phen?: string                  // A hyphen needs no quotes
  titled?: string
    title = "Titled"
    description = "A described one"
    examples = ["a", "b"]           // Each must match the schema
```

The named schemas it refers to, directly in `Service`:

```text
Schema(address)                     // Id required, unique among the service's definitions
  title = "Address"
  street: string
  city: string
  country: "NL" | "DE" = "NL"

Schema(sku): string                 // Any type, not only an object
  pattern = "[A-Z]{3}-[0-9]{4}"

Schema(tags): [string]
  maxItems = 5
```

## Blocks

Each section below describes one block: the package that provides it, where it goes, whether it takes an id, and its entries.

In the tables, **Expression** says whether a value can be an expression, and when it is evaluated: at start, per request or per step. A dash means it must be written as a plain value.

| Block                                                                                                                        | Package                                                   | Goes in                                                                                            | Id                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [Service](#service)                                                                                                          | `@tessere/service`                                        | The root of the script                                                                             | None                                                                           |
| [Config](#config)                                                                                                            | `@tessere/config`                                         | `Service`                                                                                          | None                                                                           |
| [Schema](#named-schemas)                                                                                                     | `@tessere/service`                                        | `Service`                                                                                          | Required: the schema's name                                                    |
| [Logger](#logger)                                                                                                            | `@tessere/logger`                                         | `Service`                                                                                          | None                                                                           |
| [ConsoleSink](#consolesink)                                                                                                  | `@tessere/sink-console`                                   | `Logger.Sinks`                                                                                     | None                                                                           |
| [OpenTelemetrySink](#opentelemetrysink)                                                                                      | `@tessere/sink-otel`                                      | `Logger.Sinks`                                                                                     | None                                                                           |
| [HttpListener](#httplistener)                                                                                                | `@tessere/listener-http`                                  | `Service`                                                                                          | Required                                                                       |
| [Route](#route)                                                                                                              | `@tessere/listener-http`                                  | `HttpListener.Routes`                                                                              | Required                                                                       |
| [Handler](#handler)                                                                                                          | `@tessere/listener-http`                                  | `HttpListener.Handlers`, `Route.Handlers`                                                          | Required in the listener's `Handlers`, optional in a route                     |
| [Validator](#validator)                                                                                                      | `@tessere/listener-http`                                  | `HttpListener.Validators`, `Handler.Validators`                                                    | Required in the listener's `Validators`, optional in a handler                 |
| [Responder](#responder)                                                                                                      | `@tessere/listener-http`                                  | `HttpListener.Responders`, `Handler.Responders`, `Validator`                                       | Required in the listener's `Responders`, optional elsewhere                    |
| `Workflow(@id)`, `Agent(@id)`: a handler's [call](#handler)                                                                  | `@tessere/listener-http`                                  | `Handler`                                                                                          | A reference: the workflow or agent it calls                                    |
| [Stream](#stream)                                                                                                            | `@tessere/listener-http`                                  | A handler's `Workflow(@id)` or `Agent(@id)`                                                        | None                                                                           |
| [Event](#event)                                                                                                              | `@tessere/listener-http`                                  | `Stream.Events`                                                                                    | Required                                                                       |
| [OpenApiListener](#openapilistener)                                                                                          | `@tessere/listener-openapi`                               | `Service`                                                                                          | Required                                                                       |
| The `Route`, `Handler`, `Responder`, `Stream` and `Event` of an [OpenApiListener](#openapilistener), and its handlers' calls | `@tessere/listener-openapi`                               | In an `OpenApiListener`, where an `HttpListener` takes them. It has no `Validator`                 | As in an `HttpListener`                                                        |
| [McpListener](#mcplistener)                                                                                                  | `@tessere/listener-mcp`                                   | `Service`                                                                                          | Required                                                                       |
| `Workflow(@id)`, `Agent(@id)`: a [tool](#mcplistener)                                                                        | `@tessere/listener-mcp`                                   | `McpListener.Tools`                                                                                | A reference: the workflow or agent offered                                     |
| [Progress](#mcplistener)                                                                                                     | `@tessere/listener-mcp`                                   | A tool's `Workflow(@id)` or `Agent(@id)`                                                           | None                                                                           |
| [Event](#event)                                                                                                              | `@tessere/listener-mcp`                                   | `Progress.Events`                                                                                  | Required                                                                       |
| [ScheduleListener](#schedulelistener)                                                                                        | `@tessere/listener-schedule`                              | `Service`                                                                                          | Required                                                                       |
| [Schedule](#schedule)                                                                                                        | `@tessere/listener-schedule`                              | `ScheduleListener.Schedules`                                                                       | Required                                                                       |
| `Workflow(@id)`, `Agent(@id)`: a schedule's [call](#schedule)                                                                | `@tessere/listener-schedule`                              | `Schedule`                                                                                         | A reference: the workflow or agent it calls                                    |
| [FilesystemListener](#filesystemlistener)                                                                                    | `@tessere/listener-filesystem`                            | `Service`                                                                                          | Required                                                                       |
| [Watcher](#watcher)                                                                                                          | `@tessere/listener-filesystem`                            | `FilesystemListener.Watchers`                                                                      | Required                                                                       |
| `Workflow(@id)`, `Agent(@id)`: a watcher's [call](#watcher)                                                                  | `@tessere/listener-filesystem`                            | `Watcher`                                                                                          | A reference: the workflow or agent it calls                                    |
| [KafkaListener](#kafkalistener)                                                                                              | `@tessere/listener-kafka`                                 | `Service`                                                                                          | Required                                                                       |
| [Route](#routes-of-a-kafkalistener)                                                                                          | `@tessere/listener-kafka`                                 | `KafkaListener.Routes`                                                                             | Required                                                                       |
| `Workflow(@id)`, `Agent(@id)`: a Kafka route's [call](#routes-of-a-kafkalistener)                                            | `@tessere/listener-kafka`                                 | A `KafkaListener`'s `Route`                                                                        | A reference: the workflow or agent it calls                                    |
| [AmqpListener](#amqplistener)                                                                                                | `@tessere/listener-amqp`                                  | `Service`                                                                                          | Required                                                                       |
| [Route](#routes-of-an-amqplistener)                                                                                          | `@tessere/listener-amqp`                                  | `AmqpListener.Routes`                                                                              | Required                                                                       |
| `Workflow(@id)`, `Agent(@id)`: an AMQP route's [call](#routes-of-an-amqplistener)                                            | `@tessere/listener-amqp`                                  | An `AmqpListener`'s `Route`                                                                        | A reference: the workflow or agent it calls                                    |
| [GrpcListener](#grpclistener)                                                                                                | `@tessere/listener-grpc`                                  | `Service`                                                                                          | Required                                                                       |
| [Route](#routes-of-a-grpclistener)                                                                                           | `@tessere/listener-grpc`                                  | `GrpcListener.Routes`                                                                              | Required                                                                       |
| [Handler](#handlers-of-a-grpclistener)                                                                                       | `@tessere/listener-grpc`                                  | `GrpcListener.Handlers`, a `GrpcListener`'s `Route.Handlers`                                       | Required in the listener's `Handlers`, optional in a route                     |
| `Workflow(@id)`, `Agent(@id)`: a gRPC handler's [call](#handlers-of-a-grpclistener)                                          | `@tessere/listener-grpc`                                  | A `GrpcListener`'s `Handler`                                                                       | A reference: the workflow or agent it calls                                    |
| [Responder](#responders-of-a-grpclistener)                                                                                   | `@tessere/listener-grpc`                                  | `GrpcListener.Responders`, a `GrpcListener`'s `Handler.Responders`                                 | Required in the listener's `Responders`, optional in a handler                 |
| [GraphqlListener](#graphqllistener)                                                                                          | `@tessere/listener-graphql`                               | `Service`                                                                                          | Required                                                                       |
| [Query](#resolvers-of-a-graphqllistener)                                                                                     | `@tessere/listener-graphql`                               | `GraphqlListener.Queries`                                                                          | Required: the field it resolves                                                |
| [Mutation](#resolvers-of-a-graphqllistener)                                                                                  | `@tessere/listener-graphql`                               | `GraphqlListener.Mutations`                                                                        | Required: the field it resolves                                                |
| [Type](#resolvers-of-a-graphqllistener)                                                                                      | `@tessere/listener-graphql`                               | `GraphqlListener.Resolvers`                                                                        | Required: the object type whose fields it resolves                             |
| [Field](#resolvers-of-a-graphqllistener)                                                                                     | `@tessere/listener-graphql`                               | A `GraphqlListener`'s `Type`, directly                                                             | Required: the field it resolves                                                |
| [Handler](#handlers-of-a-graphqllistener)                                                                                    | `@tessere/listener-graphql`                               | `GraphqlListener.Handlers`, the `Handlers` of a `GraphqlListener`'s `Query`, `Mutation` or `Field` | Required in the listener's `Handlers`, optional in a resolver                  |
| `Workflow(@id)`, `Agent(@id)`: a GraphQL resolver's or handler's [call](#resolvers-of-a-graphqllistener)                     | `@tessere/listener-graphql`                               | A `GraphqlListener`'s `Query`, `Mutation`, `Field` or `Handler`                                    | A reference: the workflow or agent it calls                                    |
| [Error](#errors-of-a-graphqllistener)                                                                                        | `@tessere/listener-graphql`                               | `GraphqlListener.Errors`, the `Errors` of a `GraphqlListener`'s resolver or `Handler`              | Required in the listener's `Errors`, optional in a resolver or a handler       |
| [SoapListener](#soaplistener)                                                                                                | `@tessere/listener-soap`                                  | `Service`                                                                                          | Required                                                                       |
| [Route](#routes-of-a-soaplistener)                                                                                           | `@tessere/listener-soap`                                  | `SoapListener.Routes`                                                                              | Required                                                                       |
| [Handler](#handlers-of-a-soaplistener)                                                                                       | `@tessere/listener-soap`                                  | `SoapListener.Handlers`, a `SoapListener`'s `Route.Handlers`                                       | Required in the listener's `Handlers`, optional in a route                     |
| `Workflow(@id)`, `Agent(@id)`: a SOAP handler's [call](#handlers-of-a-soaplistener)                                          | `@tessere/listener-soap`                                  | A `SoapListener`'s `Handler`                                                                       | A reference: the workflow or agent it calls                                    |
| [Responder](#responders-of-a-soaplistener)                                                                                   | `@tessere/listener-soap`                                  | `SoapListener.Responders`, a `SoapListener`'s `Handler.Responders`                                 | Required in the listener's `Responders`, optional in a handler                 |
| [HttpConnector](#httpconnector)                                                                                              | `@tessere/connector-http`                                 | `Service`                                                                                          | Required                                                                       |
| [OpenApiConnector](#openapiconnector)                                                                                        | `@tessere/connector-openapi`                              | `Service`                                                                                          | Required                                                                       |
| [McpConnector](#mcpconnector)                                                                                                | `@tessere/connector-mcp`                                  | `Service`                                                                                          | Required                                                                       |
| [FilesystemConnector](#filesystemconnector)                                                                                  | `@tessere/connector-filesystem`                           | `Service`                                                                                          | Required                                                                       |
| [PostgresConnector](#postgresconnector)                                                                                      | `@tessere/connector-postgres`                             | `Service`                                                                                          | Required                                                                       |
| [MysqlConnector](#mysqlconnector)                                                                                            | `@tessere/connector-mysql`                                | `Service`                                                                                          | Required                                                                       |
| [Query](#query)                                                                                                              | `@tessere/connector-postgres`, `@tessere/connector-mysql` | `PostgresConnector.Queries`, `MysqlConnector.Queries`                                              | Required                                                                       |
| [MongodbConnector](#mongodbconnector)                                                                                        | `@tessere/connector-mongodb`                              | `Service`                                                                                          | Required                                                                       |
| [Query](#queries-of-a-mongodbconnector)                                                                                      | `@tessere/connector-mongodb`                              | `MongodbConnector.Queries`                                                                         | Required                                                                       |
| [Neo4jConnector](#neo4jconnector)                                                                                            | `@tessere/connector-neo4j`                                | `Service`                                                                                          | Required                                                                       |
| [Query](#queries-of-a-neo4jconnector)                                                                                        | `@tessere/connector-neo4j`                                | `Neo4jConnector.Queries`                                                                           | Required                                                                       |
| [RedisConnector](#redisconnector)                                                                                            | `@tessere/connector-redis`                                | `Service`                                                                                          | Required                                                                       |
| [KafkaConnector](#kafkaconnector)                                                                                            | `@tessere/connector-kafka`                                | `Service`                                                                                          | Required                                                                       |
| [AmqpConnector](#amqpconnector)                                                                                              | `@tessere/connector-amqp`                                 | `Service`                                                                                          | Required                                                                       |
| [GrpcConnector](#grpcconnector)                                                                                              | `@tessere/connector-grpc`                                 | `Service`                                                                                          | Required                                                                       |
| [GraphqlConnector](#graphqlconnector)                                                                                        | `@tessere/connector-graphql`                              | `Service`                                                                                          | Required                                                                       |
| [Query](#queries-of-a-graphqlconnector)                                                                                      | `@tessere/connector-graphql`                              | `GraphqlConnector.Queries`                                                                         | Required                                                                       |
| [SoapConnector](#soapconnector)                                                                                              | `@tessere/connector-soap`                                 | `Service`                                                                                          | Required                                                                       |
| [Workflow](#workflow)                                                                                                        | `@tessere/workflow`                                       | `Service`                                                                                          | Required                                                                       |
| [DataStep](#datastep)                                                                                                        | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [HaltStep](#haltstep)                                                                                                        | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [AssertStep](#assertstep)                                                                                                    | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [DelayStep](#delaystep)                                                                                                      | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [BundleStep](#bundlestep)                                                                                                    | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [SwitchStep](#switchstep)                                                                                                    | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| `Case`, `Default`: a [SwitchStep](#switchstep)'s cases                                                                       | `@tessere/workflow`                                       | `SwitchStep.Cases`; `Default` in a `SwitchStep`                                                    | Optional for a `Case`: its name in events and the debugger. None for `Default` |
| [CollectionStep](#collectionstep)                                                                                            | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [ConnectorStep](#connectorstep)                                                                                              | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [LogStep](#logstep)                                                                                                          | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [WorkflowStep](#workflowstep)                                                                                                | `@tessere/workflow`                                       | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [AnthropicModel](#anthropicmodel)                                                                                            | `@tessere/model-anthropic`                                | `Service`                                                                                          | Required                                                                       |
| [OpenAIModel](#openaimodel)                                                                                                  | `@tessere/model-openai`                                   | `Service`                                                                                          | Required                                                                       |
| [BedrockModel](#bedrockmodel)                                                                                                | `@tessere/model-bedrock`                                  | `Service`                                                                                          | Required                                                                       |
| [Agent](#agent)                                                                                                              | `@tessere/agent`                                          | `Service`                                                                                          | Required                                                                       |
| `Workflow(@id)`, `Agent(@id)`, `Connector(@id)`: an agent's [tools](#agent)                                                  | `@tessere/agent`                                          | `Agent.Tools`                                                                                      | A reference: the workflow, agent or connector offered                          |
| [AgentStep](#agentstep)                                                                                                      | `@tessere/agent`                                          | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [PromptStep](#promptstep)                                                                                                    | `@tessere/agent`                                          | `Workflow.Steps`, `BundleStep.Steps`, a `SwitchStep`'s `Case` and `Default`, a `CollectionStep`    | Required, but none in a `Case`, a `Default` or a `CollectionStep`              |
| [TestSuite](#testsuite)                                                                                                      | `@tessere/test`                                           | The root of a test file, and `TestSuite`                                                           | None at the root, required inside a suite                                      |
| [Test](#test)                                                                                                                | `@tessere/test`                                           | `TestSuite`                                                                                        | Required                                                                       |
| `Workflow(@id)`, `Agent(@id)`, `Listener(@id)`: a test's [call](#test)                                                       | `@tessere/test`                                           | `Test`                                                                                             | A reference: what the test runs                                                |
| [Expect](#expect)                                                                                                            | `@tessere/test`                                           | `Test`                                                                                             | None                                                                           |
| [Check](#check)                                                                                                              | `@tessere/test`                                           | `Expect`                                                                                           | Optional                                                                       |
| [Mocks](#mocks)                                                                                                              | `@tessere/test`                                           | `TestSuite`, `Test`                                                                                | None                                                                           |
| `Connector(@id)`, `Workflow(@id)`, `Agent(@id)`, `Model(@id)`: a [mock](#mocks)                                              | `@tessere/test`                                           | `Mocks`                                                                                            | A reference: the definition it replaces                                        |
| `Call`, `Reply`: what a [mock](#mocks) answers                                                                               | `@tessere/test`                                           | `Call` in a mock of a connector, a workflow or an agent; `Reply` in a mock of a model              | Optional                                                                       |

The same name can be a different block in different places: `Workflow(greet)` in `Service` is a workflow, and `Workflow(@greet)` in a handler, a schedule, a watcher, a Kafka or AMQP route, an agent's or an `McpListener`'s `Tools`, a test or a test's `Mocks` is a block of that place, with its own entries. A block's name is looked up in the block that holds it first, then in the blocks around that one, and last among the project's types.

Schema blocks, such as a workflow's `Params` and `Result` or a validator's `Body`, are entries of their block and are listed in its section. They are written in the notation of [Schemas](#schemas).

### Service

The root block of every script. It holds the service's configuration, its app log, and its **definitions**: its models, connectors, listeners, agents, workflows and named schemas. It takes no id. [Manifest](../packages/components/service/manifest.yaml)

| Attribute     | Value                                                                      | Required | Expression |
| ------------- | -------------------------------------------------------------------------- | -------- | ---------- |
| `name`        | String                                                                     | Yes      | —          |
| `description` | String                                                                     |          | —          |
| `version`     | String                                                                     |          | —          |
| `authors`     | List of objects, each with `name`, required, and `email`, an email address |          | —          |
| `license`     | String                                                                     |          | —          |

| Block          | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Required          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `Config`       | The service's [Config](#config)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |                   |
| `Logger`       | The app log's settings, a [Logger](#logger)                                                                                                                                                                                                                                                                                                                                                                                                                                         |                   |
| A model        | [AnthropicModel](#anthropicmodel), [OpenAIModel](#openaimodel) or [BedrockModel](#bedrockmodel)                                                                                                                                                                                                                                                                                                                                                                                     |                   |
| A connector    | [HttpConnector](#httpconnector), [OpenApiConnector](#openapiconnector), [McpConnector](#mcpconnector), [FilesystemConnector](#filesystemconnector), [PostgresConnector](#postgresconnector), [MysqlConnector](#mysqlconnector), [MongodbConnector](#mongodbconnector), [Neo4jConnector](#neo4jconnector), [RedisConnector](#redisconnector), [KafkaConnector](#kafkaconnector), [AmqpConnector](#amqpconnector), [GrpcConnector](#grpcconnector) or [SoapConnector](#soapconnector) |                   |
| A listener     | [HttpListener](#httplistener), [OpenApiListener](#openapilistener), [McpListener](#mcplistener), [ScheduleListener](#schedulelistener) or [FilesystemListener](#filesystemlistener)                                                                                                                                                                                                                                                                                                 | Yes, at least one |
| An agent       | [Agent](#agent)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |                   |
| A workflow     | [Workflow](#workflow)                                                                                                                                                                                                                                                                                                                                                                                                                                                               |                   |
| A named schema | `Schema(name)` ([Named schemas](#named-schemas))                                                                                                                                                                                                                                                                                                                                                                                                                                    |                   |

`version` is a string, so quote it: `version = "1.4.0"`. An author's `email` is checked when the service starts, not by `tessere validate`. The attributes describe the service: `name` appears as `service` in the system log when the service starts and stops, and telemetry names the service with it, unless `OTEL_SERVICE_NAME` does. The listeners start in the order they are written.

`Config` and `Logger` are written at most once. The definitions are written directly in `Service`, as many as the service needs and in any order, each with an id that is unique across the service, whatever its kind. Models, connectors, agents, workflows and named schemas are referred to by their id, from anywhere in the script.

A service and its `Config` at a glance:

```text
Service                                      // the root block: exactly one per script, no id
  name = "Shop"                              // required; string; `service` in the system log's start record
  description = "Sells tea."                 // optional; string
  version = "1.4.0"                          // optional; a string, so quoted
  authors                                    // optional; a list of objects
    - name = "Ada"                           //   required in each item; string
      email = "ada@example.com"              //   optional; checked as an email address at start
  license = "MIT"                            // optional; string

  Config                                     // optional, at most one, no id; evaluated once at start, top to bottom
    port = %env(PORT, "8080")%               // a key of your choice, named like an attribute; the value is a string
    api_token = %secret(API_TOKEN)%          // no default; the service doesn't start without it
    region = "eu-west-1"                     // plain data
    rates = %yaml("data/rates.yaml")%        // a file of the project, read at start
    auth = "Bearer {{ config.api_token }}"   // a template or an expression reads only `config`, and only the keys above
    limits                                   // an object; its keys can be hyphenated or quoted
      max-items = 50
    hosts = [%env(HOST_A, "a")%, %env(HOST_B, "b")%]   // placeholders also inside lists and objects

  // Then, in any order, directly in Service, each with an id that is unique across the service:
  //   Logger (at most one, no id), Schema(name), a model, a connector, an agent, a workflow,
  //   and at least one listener. `import "./file.tess"` brings in blocks of another file.
  HttpListener(api)
    Config
      port = {{ config.port }}               // the string "8080" is converted to 8080 here, at start
    Routes
      Route(root)
        method = "GET"
        path = "/"
        Handlers
          Handler
            Responders
              Responder(ok)
                statusCode = 200
                body
                  message = "Hello"
```

### Config

The service's configuration: the values the service depends on, under keys you choose. It is the only block where `%env(...)%` and `%secret(...)%` are allowed, and it takes no id. [Manifest](../packages/components/config/manifest.yaml)

```text
Config
  port = %env(PORT, "8080")%
  api_token = %secret(API_TOKEN)%
  region = "eu-west-1"
  auth = "Bearer {{ config.api_token }}"
```

Each attribute is a key, named like any attribute. Its value can be plain data, a placeholder, a [file](#files), or an expression or template evaluated at start, which reads `config` with the keys above it. The keys are evaluated once, from top to bottom. Every expression in the script can read them as `config.<key>`.

A key is named like an attribute: a letter or `_`, then letters, digits or `_`, without `-` and without quotes, starting in lower case. Inside an object below a key, keys follow the rules of any object. An expression in `Config` can read only `config` and `process`, and only the keys of `config` above it: a later key is `DSL_UNKNOWN_CONFIG_KEY`, with the advice to move it up. Only the key itself is checked, not what is read inside it: `config.limits.typo` validates. A reference is not allowed. `Config` is optional; a script without one has an empty `config`.

#### process

An expression in `Config` also reads `process`: facts about the process that runs the service, which the distribution chooses. They are read once, when the service starts, before the first key. The Standard Distribution gives these:

| Name               | Type    | What it is                                                                                                            |
| ------------------ | ------- | --------------------------------------------------------------------------------------------------------------------- |
| `process.pid`      | integer | The id of the process                                                                                                 |
| `process.arch`     | string  | The CPU architecture Node.js was built for, such as `x64` or `arm64`                                                  |
| `process.platform` | string  | The operating system, such as `linux` or `darwin`                                                                     |
| `process.cpus`     | integer | How many CPUs the process may use                                                                                     |
| `process.memory`   | integer | The bytes of memory the process may use: its container's limit, if it has one, and otherwise the machine's memory     |
| `process.hostname` | string  | The machine's host name: by default, the pod's name in Kubernetes, and the container's short id in Docker             |
| `process.worker`   | integer | The number of the worker that runs the service, from 1: see [Running on several workers](#running-on-several-workers) |
| `process.workers`  | integer | How many workers run the service, 1 unless `TESSERE_WORKERS` says more                                                |

```text
Config
  // 40 connections for the service, however many workers it runs.
  pool_size = {{ Math.max(1, Math.floor(40 / process.workers)) }}
  client_id = {{ `shop-${process.hostname}-${process.pid}` }}
```

Only `Config` reads `process`. A block that needs one of its values reads what `Config` makes of it, as `config.pool_size`, so that what a script takes from the machine is in one place, as what it takes from the environment is. A name the distribution doesn't give is `DSL_UNKNOWN_PROPERTY` when you validate, and lists the names it gives: `process.cpu` is reported, with `cpus` among them. A [test](testing.md#pinning-process) can pin the values, so that it gives the same result on every machine. A custom distribution may give other values, or none; [Building a distribution](distro.md#process) says how.

### Logger

The app log's settings: from which level it is written, and where to. Without this block, or for what it leaves out, the app log goes with the system log. It takes no id. [Manifest](../packages/components/logger/manifest.yaml)

| Attribute | Value                                                                                                              | Default                | Expression |
| --------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------- | ---------- |
| `level`   | `trace`, `debug`, `info`, `warn`, `error` or `fatal`, in any case                                                  | The system log's level | At start   |
| `layout`  | An object, or one expression that gives one: what a sink writes for each app record, in place of the record itself |                        | Per record |

| Entry   | Holds                                          | Default                |
| ------- | ---------------------------------------------- | ---------------------- |
| `Sinks` | Log sinks, such as [ConsoleSink](#consolesink) | The system log's sinks |

An empty `level`, such as from an environment variable that is set but empty, also keeps the system log's level.

`layout` shapes each app record into the fields a logging standard asks for:

```text
Logger
  layout
    "@timestamp" = {{ log.timestamp }}
    message = {{ log.message }}
    event = {{ log.event?.name }}
    request_id = {{ session?.requestId }}
    step = {{ log.workflow?.stepId }}
```

Its values are evaluated for each record, and read:

| Name       | What it holds                                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `log`      | The record, with the fields [Log records](#log-records) lists, such as `log.timestamp`, `log.level`, `log.message`, `log.event` and `log.workflow` |
| `session`  | The session of the request the record belongs to: its `id`, and what the listener's `Session` gave. Undefined outside a request                    |
| `workflow` | The result of the workflow a handler called                                                                                                        |
| `vars`     | What handlers stored with `store`                                                                                                                  |
| `config`   | The service's `Config`                                                                                                                             |

A field whose value is undefined is left out, and so is an object that is left empty. A sink writes what the layout gives instead of the record: with the layout above, the `json` format writes `{"@timestamp":"…","message":"The request was answered","event":"request.completed","request_id":"…"}`. A layout that fails for a record doesn't lose it: the record is written as it is, with the error as `layoutFailed`. A layout can't read the request: take what the log needs from it in the listener's `Session`. The system log's records are never laid out.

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

### OpenTelemetrySink

Exports log records over OTLP, as OpenTelemetry log records, where the service's [telemetry](#telemetry) goes, each with the trace and span of the code that wrote it. It takes no id. [Manifest](../packages/components/sink-otel/manifest.yaml)

| Attribute     | Value   | Default | Expression |
| ------------- | ------- | ------- | ---------- |
| `description` | String  |         | —          |
| `enabled`     | Boolean | `true`  | At start   |

It drops every record while telemetry is off, or `OTEL_LOGS_EXPORTER` is `none`. A record's level is its severity, its message the body, and an app record's event its event name; its event's data, the ids of its component, session, workflow and step, and in a [CollectionStep](#collectionstep)'s run, the item's position, are attributes, named `tessere.event.data`, `tessere.component.id`, `tessere.session.id`, `tessere.workflow.id`, `tessere.step.id` and `tessere.step.index`. The sink ignores the `Logger`'s `layout`, since OpenTelemetry's records have fields of their own. It exports records in batches, when it has 512 or when the oldest has waited a second, one export at a time. An export that fails is tried again after a second, and then twice as long after each failure, up to 30 seconds. Meanwhile it holds 2048 records at most: beyond that, it drops debug records before warnings and errors, and of records of the same level, the latest. `OTEL_BLRP_MAX_EXPORT_BATCH_SIZE`, `OTEL_BLRP_SCHEDULE_DELAY` and `OTEL_BLRP_MAX_QUEUE_SIZE` change these ([Telemetry](#telemetry)). The system log says when the sink fails, drops records, and delivers again ([Log records](#log-records)).

### HttpListener

Receives HTTP requests and routes them to workflows and agents. It takes an id. [An HttpListener at a glance](#an-httplistener-at-a-glance) shows every entry in its place. [Manifest](../packages/components/listener-http/manifest.yaml)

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

The blocks of the listener's `Handlers`, `Validators` and `Responders` do nothing by themselves, except a responder with the id of one of the listener's own responses, below. They are used where a reference names them:

| Written          | Where                    | Stands for                                             |
| ---------------- | ------------------------ | ------------------------------------------------------ |
| `Handler(@id)`   | A route's `Handlers`     | The block with that id in this listener's `Handlers`   |
| `Validator(@id)` | A handler's `Validators` | The block with that id in this listener's `Validators` |
| `Responder(@id)` | A handler's `Responders` | The block with that id in this listener's `Responders` |

A reference stands for the whole block and has no entries of its own (`DSL_NOT_ALLOWED`): to answer with another status, write a responder. It can't name a block of another listener, a block of another type, or one written inside a route (`DSL_UNRESOLVED_REFERENCE`). An id must be unique among the listener's `Handlers`, among its `Validators` and among its `Responders`, each on its own, so a handler and a responder may share an id; route ids must be unique too. The ids of handlers, validators and responders written inside a route only name them in events, and may repeat.

`Config`:

| Attribute      | Value                                                                                                  | Required | Default   | Expression |
| -------------- | ------------------------------------------------------------------------------------------------------ | -------- | --------- | ---------- |
| `port`         | Integer, 1 to 65535                                                                                    | Yes      |           | At start   |
| `host`         | The address to listen on                                                                               |          | `0.0.0.0` | At start   |
| `drainTimeout` | Milliseconds that requests in progress get to finish when the service stops, 0 or more                 |          | `10000`   | At start   |
| `keepAlive`    | Milliseconds without an event after which a stream sends a comment, so proxies keep it open, 1 or more |          | `15000`   | At start   |

Each value is a literal, or an expression of `config` that is evaluated once, when the service starts. A value read from the environment is text, so a port is written `port = {{ Number(config.port) }}`. `tessere validate` checks a literal; what an expression gives is checked when the service starts, which then fails with a message such as `Cannot build HttpListener 'api' at index.tess:19:5: Config.port must be an integer, not 'abc'`.

When the service starts, the listener opens its port on `host`, and the system log says `The HTTP listener started`, with its `listener`, `host` and `port`. Each listener needs a port of its own: if the port can't be opened, the service doesn't start, and says `The HTTP listener 'api' cannot listen on 0.0.0.0:8080`, with the reason. `host = "127.0.0.1"` takes requests from the same machine only.

When the service stops, the listener takes no new requests and waits for those in progress. After `drainTimeout`, it logs the warning `Closing requests still in flight after the drain timeout` and closes their connections. Then the system log says `The HTTP listener stopped`.

The listener sets no time limit on a request: it waits as long as the handlers' workflows and agents take, so bound those with their own timeouts. A connection that a client keeps open without sending a request is closed after 72 seconds.

A request that matches a route runs its handlers in order. Each first checks the request with its validators, if it has any, the first of which that the request doesn't pass answers it. Then it maps the request to its workflow's parameters, if it calls one, the workflow runs, and the first of the handler's responders whose condition holds sends the response; when none does, the next handler runs, so that a handler can answer just the requests it refuses. When no handler answers, the request is answered with 500. The listener answers some requests itself, with a body such as `{ "message": "Not Found" }`, and puts the details in the log, never in the response:

| Status | Body's `message`         | When                                                                                                                                                                                                             | Ends as             | Replaced by the responder |
| ------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------- |
| 400    | `Bad Request`            | The body is JSON that isn't valid, or is empty although the request says `Content-Type: application/json`                                                                                                        | `request.malformed` | `bad-request`             |
| 404    | `Not Found`              | No route matches the path                                                                                                                                                                                        | `request.unmatched` | `not-found`               |
| 405    | `Method Not Allowed`     | A route matches the path, with another method. The `Allow` header lists the methods the path takes                                                                                                               | `request.unmatched` | `method-not-allowed`      |
| 413    | `Payload Too Large`      | The body is larger than 1 MiB (1,048,576 bytes)                                                                                                                                                                  | `request.malformed` | `payload-too-large`       |
| 415    | `Unsupported Media Type` | The request has a body whose `Content-Type` is neither `application/json` nor `text/plain`, or has none                                                                                                          | `request.malformed` | `unsupported-media-type`  |
| 500    | `Internal Server Error`  | A handler's `params` can't be evaluated (reason `mapping`), or the workflow or agent rejects its parameters (reason `parameters`): a mistake in the script                                                       | `request.failed`    | `internal-server-error`   |
| 500    | `Internal Server Error`  | A workflow or an agent fails; a `store` fails or doesn't give an object; a responder fails, also a validator's or one that replaces a response; a validator's `condition` can't be evaluated; no handler answers | `request.failed`    | `internal-server-error`   |

The body is JSON with the status's reason phrase and nothing else, as `{ "message": "Not Found" }`: the details are in the event, never in the response.

A responder in the listener's `Responders` whose id is that of one of these responses, in the last column, replaces it. Without a `statusCode` of its own, it keeps the response's status.

A responder that replaces one of these responses is an ordinary responder:

- It reads the names every responder reads. For a request that matched no route, or whose body couldn't be read, no handler has run: `workflow` and `agent` are undefined, `vars` is empty and `request.body` is `null`. For a 400 or a 500 of a handler, they hold what the handlers left until then; a workflow that failed leaves `workflow` as it was. It can't read `errors`.
- Its `condition` selects the requests it answers. For the others, the listener's own response is sent.
- Its `statusCode`, if it has one, replaces the status as well. A 405 keeps its `Allow` header.
- `bad-request` replaces every 400 of the table, and `internal-server-error` every 500.
- If it fails, the request is answered with the listener's own 500, and ends as `request.failed` with the reason `responder`.
- A handler can also use it, as `Responder(@not-found)`. There it replaces nothing, and answers 200 unless it has a `statusCode`: give it one if handlers refer to it.

Each request the listener handles ends in exactly one of the events `request.completed`, `request.unmatched`, `request.malformed`, `request.rejected` or `request.failed`, or `request.cancelled` for a stream whose client went away ([Events](#httplistener-events)).

The HTTP server refuses a few requests before the listener sees them. They are answered in the server's own form, such as `{ "error": "Bad Request", "code": "FST_ERR_BAD_URL", "message": "...", "statusCode": 400 }`, whose message can quote the path. They leave no event, and no responder replaces them:

| Status | When                                                                                                |
| ------ | --------------------------------------------------------------------------------------------------- |
| 400    | The path isn't validly percent-encoded, as in `/orders/%zz`, or the request can't be parsed as HTTP |
| 414    | A path parameter's value is longer than 100 characters                                              |
| 431    | The request's headers are larger than 16 KiB together                                               |

Each request is handled in an execution of its own, whose session ties together its log records ([Log records](#log-records)), including a request that matches no route. Tessere gives the session only its `id`. The `Session` block adds values of your own, taken from the request, which every record of the request holds in its `session`, beside the `id`, such as the id it came in with:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
    tenant = {{ request.headers["x-tenant-id"] }}
  // ...
```

`Session` reads `config` and `request`, with the body as it was parsed. An attribute whose value is undefined, such as a header the request doesn't have, is left out, also inside an object. The session's `id` is a UUID that Tessere gives each request: an attribute named `id` is not reported by `tessere validate`, and is dropped for each request, which reports `session.unmapped` and keeps the other attributes. If an expression of `Session` fails, the request is still handled, in a session with only its `id`, without any of the attributes, and the listener reports `session.unmapped` with the error. Workflows can't read the session: pass what a workflow needs through the handler's `params`.

#### An HttpListener at a glance

Every entry of an `HttpListener` in its place, with what each takes. `my-workflow` is a workflow of the service; an `Agent(@id)` call is written as the `Workflow(@id)` call is, and takes its place.

```text
// Takes an id. Config and Routes are required; everything else is optional.
HttpListener(my-listener)
  // Optional. A string.
  description = "What this listener is for"

  // Required. Each value is a literal or an expression of config,
  // evaluated once, when the service starts.
  Config
    // Required. Integer, 1 to 65535.
    port = 8080
    // Optional. The address to listen on. Default "0.0.0.0".
    host = "0.0.0.0"
    // Optional. Milliseconds, 0 or more. Default 10000.
    drainTimeout = 10000
    // Optional. Milliseconds, 1 or more. Default 15000.
    keepAlive = 15000

  // Optional. Attributes of each request's session, evaluated per
  // request, before anything else. Reads config and request.
  Session
    requestId = {{ request.headers["x-request-id"] }}

  // Optional. Each block needs an id, and runs only where a route says
  // Handler(@check-token).
  Handlers
    Handler(check-token)
      Responders
        Responder
          condition = {{ !request.headers.authorization }}
          statusCode = 401

  // Optional. Each block needs an id, and checks a request only where a
  // handler says Validator(@has-request-id).
  Validators
    Validator(has-request-id)
      Headers
        x-request-id: uuid
      Responder
        body
          message = "Send an x-request-id header"

  // Optional. Each block needs an id. One with the id bad-request,
  // not-found, method-not-allowed, payload-too-large,
  // unsupported-media-type or internal-server-error replaces that
  // response of the listener. The others answer where a handler says
  // Responder(@unauthorized).
  Responders
    Responder(not-found)
      body
        message = "There is nothing at this address"
    Responder(unauthorized)
      statusCode = 401

  // Required, at least one Route.
  Routes
    // Takes an id, which events report as route.
    Route(my-route)
      // Required. "GET", "POST", "PUT", "PATCH" or "DELETE".
      method = "POST"
      // Required. Starts with "/". Parameters in braces.
      path = "/things/{thingId}"

      // Required, at least one. Run in order until one answers.
      Handlers
        // The listener's handler with that id. No entries of its own.
        Handler(@check-token)

        // The id is optional here. Events report it as handler.
        Handler(main)
          // Optional. Checked in order, before anything else.
          Validators
            Validator(@has-request-id)
            // The id is optional. At least one of Path, Query, Headers,
            // Body and condition, and a Responder.
            Validator(shape)
              // Schemas of request.params, request.query,
              // request.headers and request.body.
              Path
                thingId: integer
              Query
                dryRun: boolean = false
              Headers
                x-request-id: uuid
              Body
                name: string
              // Optional. Per request, once the parts pass.
              condition = {{ !request.query.dryRun }}
              // Required. No condition. Reads errors.
              Responder(refused)
                // Optional. Integer, 100 to 599. Default 400.
                statusCode = 422
                // Optional. Per request.
                headers
                  "x-reason" = "validation"
                // Optional. Per request.
                body
                  errors = {{ errors ?? [] }}

          // Optional. At most one of Workflow(@id) and Agent(@id), which
          // takes the same params and Stream.
          Workflow(@my-workflow)
            // Optional. Per request. An object, or one expression.
            params
              name = {{ request.body.name }}
            // Optional. No id. For clients that ask for text/event-stream.
            Stream
              // Optional. Names of events to send. Default: none.
              events = ["step.completed"]
              // Optional. Default false.
              nested = false
              // Optional. Default false.
              nestedText = false
              // Optional.
              Events
                // Takes an id, the name the client sees.
                Event(progress)
                  // Required. An event's name, or a pattern with *.
                  on = "step.started"
                  // Optional. Per event. Reads event.
                  condition = {{ event.workflow === "my-workflow" }}
                  // Optional. Per event. Default: the event's usual form.
                  data
                    step = {{ event.step }}

          // Optional. Per request, after the call. Added to vars.
          store
            ok = {{ workflow.ok }}

          // Optional. Tried in order; the first whose condition holds
          // answers.
          Responders
            // The id is optional. Events report it as responder.
            Responder(done)
              // Optional. Per request. Default: it always matches.
              condition = {{ workflow.ok }}
              // Optional. Integer, 100 to 599. Not an expression.
              // Default 200.
              statusCode = 201
              // Optional. Per request. Names and string values.
              headers
                "x-thing" = {{ String(request.params.thingId) }}
              // Optional. Per request. Default: no body.
              body = {{ workflow }}
            // The listener's responder with that id.
            Responder(@unauthorized)
```

### Route

One route of an [HttpListener](#httplistener): which requests it matches, and the handlers that answer them. Only valid inside an `HttpListener`. It takes an id. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute | Value                                                                             | Required |
| --------- | --------------------------------------------------------------------------------- | -------- |
| `method`  | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`                                         | Yes      |
| `path`    | Starts with `/`. Path parameters are written in braces, as in `/orders/{orderId}` | Yes      |

| Entry      | Holds                                                                                             | Required          |
| ---------- | ------------------------------------------------------------------------------------------------- | ----------------- |
| `Handlers` | [Handler](#handler) blocks, run in order; `Handler(@id)` runs the listener's handler with that id | Yes, at least one |

A route takes one method, written in upper case. To serve a path with several methods, write a route for each.

- **HEAD.** Every `GET` route also answers `HEAD` requests. Its handlers run as for a `GET`, workflows included, with `request.method` as `"HEAD"`, and the response is sent with its status and headers, without its body.
- **OPTIONS and other methods.** No route can take them. A request with a method that no route of its path takes is answered with 405, and one whose path matches no route with 404. So the listener doesn't answer the preflight requests that browsers send for cross-origin calls (CORS).
- **405.** Its `Allow` header lists the methods of the routes that match the path, in the order `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, with `HEAD` last when `GET` is one of them: `Allow: GET, POST, HEAD`.

A path parameter is written in braces. Its name starts with a letter or `_`, holds only letters, digits and `_`, and is used once in a path. It matches one segment of the path, or part of one:

| Path                     | Request                   | `request.params`                           |
| ------------------------ | ------------------------- | ------------------------------------------ |
| `/orders/{orderId}`      | `/orders/42`              | `{ "orderId": "42" }`                      |
| `/orders/{orderId}`      | `/orders/`                | `{ "orderId": "" }`: a value can be empty  |
| `/orders/{orderId}`      | `/orders/a%2Fb`           | `{ "orderId": "a/b" }`                     |
| `/files/{name}.{ext}`    | `/files/report.final.pdf` | `{ "name": "report.final", "ext": "pdf" }` |
| `/items/{id}.json`       | `/items/7.json`           | `{ "id": "7" }`                            |
| `/from-{start}-to-{end}` | `/from-a-to-b`            | `{ "start": "a", "end": "b" }`             |

- A value never spans a `/` of the path as it was requested. It is percent-decoded, so `%2F` gives a `/` inside a value, and `%20` a space. `request.path` keeps the path as it was requested.
- A value is at most 100 characters long. A request with a longer one is answered with 414.
- Text after a parameter in the same segment must start with `.` or `-`, and a second parameter must be separated from the first by one of the two. Any other character there, as in `/orders/{id}:cancel` or `/at/{lat},{lng}`, is not matched as written: it becomes part of the parameter's name, and the route also matches `/orders/7`. Nothing reports this, so write `/orders/{id}/cancel` or `/at/{lat}-{lng}` instead.
- With two parameters in a segment, the first takes as much as it can: `/files/{name}.{ext}` splits at the last `.`.
- A path can't contain `*`, nor a `{` or `}` that isn't around a parameter's name.

The rest of the path is matched as written. How a request's path is matched to a route:

- **Case and slashes count.** `/Orders` doesn't match the route `/orders`. Neither does `/orders/`, with a slash at the end, nor `//orders`. To serve both `/orders` and `/orders/`, write two routes.
- **The query string isn't part of the path.** A route whose path holds a `?` never matches.
- **Encoding.** The requested path is percent-decoded before it is matched. Write a route's text as it reads, `/thé/{id}` or `/a b/{id}`, not percent-encoded. A `+` is a plus sign, not a space.
- **The most specific route wins**, in whatever order the routes are written. With the routes `/items/special` and `/items/{id}`, a request for `/items/special` goes to the first, and one for `/items/Special` to the second.
- **Two routes can't have the same method and path.** Paths that differ only in the names of their parameters, such as `/things/{id}` and `/things/{name}`, are the same path.

`tessere validate` checks only that a path starts with `/`. The other mistakes show when the service starts, which then fails: two routes with the same method and path as `Method 'GET' already declared for route '/things'`, and a path that isn't valid as `Cannot build HttpListener/Route 'order' at index.tess:10:7: The path '/orders/{order-id}' has an invalid parameter name '{order-id}'`.

`request`, an HTTP request:

| Field     | What it holds                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`  | The method, such as `"POST"`                                                                                                                                                 |
| `path`    | The path as requested, without the query string                                                                                                                              |
| `params`  | The values of the path parameters, by name, as strings                                                                                                                       |
| `query`   | The query string's parameters, each a string, `""` for one without a value. One given more than once is a list                                                               |
| `headers` | The headers, with lower-case names, each a string. A header sent more than once is one string, its values joined with `, ` (`cookie` with `; `); only `set-cookie` is a list |
| `body`    | The body, read by its `Content-Type`: see below                                                                                                                              |

Path parameters, query parameters and headers are strings, as HTTP sends them. A [Validator](#validator) that declares them converts them to the types its schemas give, for everything that reads the request after it.

`request.query` holds the parameters of the query string. Names and values are percent-decoded, and a `+` is a space:

| Query string           | `request.query`                                               |
| ---------------------- | ------------------------------------------------------------- |
| None                   | `{}`                                                          |
| `?page=2`              | `{ "page": "2" }`                                             |
| `?tag=a&tag=b`         | `{ "tag": ["a", "b"] }`                                       |
| `?q=` or `?q`          | `{ "q": "" }`                                                 |
| `?q=a%20b+c`           | `{ "q": "a b c" }`                                            |
| `?filter[status]=open` | `{ "filter[status]": "open" }`: brackets are part of the name |

The listener reads a body of at most 1 MiB (1,048,576 bytes), of two content types:

| The request has                                                                                                                                                                  | `request.body`                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `Content-Type: application/json`, with or without a `charset`                                                                                                                    | The parsed JSON: an object, a list, a string, a number or `null` |
| `Content-Type: text/plain`                                                                                                                                                       | The text, as a string; `""` for an empty body                    |
| No body and no `Content-Type`                                                                                                                                                    | `null`                                                           |
| The method `GET` or `HEAD`                                                                                                                                                       | `null`: a body sent with it isn't read, whatever its type        |
| `application/json` and a body that is empty, isn't valid JSON, or is an object with a `__proto__` key                                                                            | The request is answered with 400                                 |
| A body of any other type, such as a form (`application/x-www-form-urlencoded`, `multipart/form-data`), XML or `application/merge-patch+json`, or a body without a `Content-Type` | The request is answered with 415                                 |
| A body larger than 1 MiB                                                                                                                                                         | The request is answered with 413, and the connection is closed   |

Since a missing body is `null`, an expression that reads a field of it writes `request.body?.name`, unless a [Validator](#validator) has checked the body first.

### Handler

One step of answering a request: it checks the request with its validators, if it has any, calls a workflow or an agent, if it has a call, keeps values in `vars`, and answers with the first of its responders whose condition holds. Only valid inside an `HttpListener` or an [OpenApiListener](#openapilistener), whose handlers take no `Validators`. It takes an id in the listener's `Handlers`, where a route refers to it by that id, and may take one in a route. A handler's id is the `handler` of the request's [events](#httplistener-events), so give the handlers of a route that has several of them ids, to see in the log which one answered. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute | Value                                                                                      | Expression  |
| --------- | ------------------------------------------------------------------------------------------ | ----------- |
| `store`   | An object: values to add to `vars`, for the handler's responders and the handlers after it | Per request |

| Entry        | Holds                                                                                                                            | Required               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `Validators` | [Validator](#validator) blocks, checked in order before anything else; `Validator(@id)` is the listener's validator with that id |                        |
| `Workflow`   | The call of a workflow: `Workflow(@id)`, with its `params` below it. Its result is `workflow`                                    | At most one of the two |
| `Agent`      | The call of an agent: `Agent(@id)`, with its `params` below it. Its result is `agent`                                            | At most one of the two |
| `Responders` | [Responder](#responder) blocks; `Responder(@id)` is the listener's responder with that id                                        | Yes, at least one      |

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

`Workflow(@id)` refers to a [Workflow](#workflow) of the service; it isn't the workflow itself. When its `params` is an object, validation checks that each key is a property of the workflow's `Params`, that every required one without a default is given, and that each value written as a literal, at any depth, matches its property's schema. `params` can also be one expression, such as `params = {{ request.body }}`, or a single value, such as `params = {{ request.headers["x-request-id"] }}` for a workflow whose `Params` is a string, which is checked only when it runs. Either way, the workflow checks the parameters it is given. Parameters it rejects are a mistake in the script, not in the request: the request is answered with 500, as when the workflow fails, without trying the handler's responders, and `request.failed`, with the reason `parameters`, says what is wrong with them. Check what a client sends with a [Validator](#validator). The workflow's result is then `workflow`, for this handler's responders and everything after it.

A call without `params` passes no parameters, which suits a workflow without a `Params` block. A workflow or an agent that has `Params` rejects such a call, also when every parameter has a default: the request is answered with 500, and `request.failed`, with the reason `parameters`, says `The parameters must be given`. `tessere validate` reports a call without `params` only when a required parameter has no default. To run with the defaults alone, write `params = {{ ({}) }}`.

`Agent(@id)` refers to an [Agent](#agent) of the service, and its `params` are checked in the same way. Its result is `agent`. `tessere validate` also checks what the handler's own `Responders` read of the result against the `Result` of what the handler calls: a responder that reads `workflow.fuond` where the `Result` declares `found` is a `DSL_UNKNOWN_PROPERTY` error. The handler's `store` and the responders of other handlers aren't checked this way.

A handler does four things in this order, and each reads what the ones before it left:

1. Its `Validators`, in order. The first that refuses the request answers it.
2. Its call. `params` is evaluated, the workflow or agent runs, and its result becomes `workflow` or `agent`, for this handler's `store` and responders.
3. Its `store`. Each key it gives is added to `vars`, replacing a key of that name. A key whose value is undefined is left out; `null` is kept. All the expressions of one `store` read `vars` as the handlers before it left it.
4. Its `Responders`, in order, which read `vars` with what this handler stored.

A `store` that fails, or that is one expression that doesn't give an object, ends the request with 500 (`request.failed`, reason `store`), without trying the responders. When none of the responders of a handler matches, the next handler runs, with what its `store` kept in `vars`, and when the last handler doesn't answer, the request is answered with 500 (`request.failed`, reason `responder`). So a handler can refuse some requests before the handler that answers the others, such as those without a header the route needs, or whose token a workflow it calls doesn't accept. The result of a call is for its own handler's `store` and responders: the next handler sees `workflow` and `agent` as undefined, and reads what the handlers before it kept in `vars`. A request that needs the results of several workflows together runs one workflow that calls the others, with a [WorkflowStep](#workflowstep).

A handler without a call only runs its `store` and tries its responders, such as for a page, a health check or a redirect. Written in the listener's `Handlers`, a handler, with or without a call, gives several routes the same check. To give several routes the same validators, refer to the listener's in each handler, as `Validator(@id)`.

A block in a route with the id of one of the listener's handlers, validators or responders, written without the `@`, such as `Handler(check-token)`, is a new block, not the listener's: `tessere validate` warns about it (`DSL_SHADOWED_ID`).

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

A handler checks its validators in the order they are written. The first one the request doesn't pass answers with its responder, and nothing else of the route runs: not the handler's call, not a stream, and not the handlers after it. The validators of a later handler are checked after the handlers before it have run, so they can read what those stored in `vars`.

Each part is checked against its schema, and all of a validator's parts are checked, so that a client learns every problem at once:

| Part      | Checks            | A key the schema doesn't declare                                                                                                          |
| --------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `Body`    | `request.body`    | Refused, unless `additionalProperties = true`                                                                                             |
| `Query`   | `request.query`   | Refused, unless `additionalProperties = true`                                                                                             |
| `Headers` | `request.headers` | Accepted: every client sends headers of its own                                                                                           |
| `Path`    | `request.params`  | Refused, unless `additionalProperties = true`. So declare every parameter of the route's path: one that is left out refuses every request |

- **Text is converted.** Query parameters, path parameters and headers arrive as text. Where a property's schema asks for a number, an integer or a boolean, a text written exactly as JSON writes that value is converted: `"2"`, `"1.5"`, `"true"`. Anything else stays text, such as `" 2"`, `"0x1F"` and `"yes"`, and is refused as a value of the wrong type. A body is never converted.
- **Lists.** A query parameter given more than once is a list. A property declared as a list, such as `tag: [string]`, takes a single value as a list of one. Any other property refuses a list, as a value of the wrong type. A header sent more than once is not a list: its values arrive joined in one string, as in `"a, b"`, so declare a header as a string, and split it yourself.
- **Headers** are declared by their lower-case names, such as `x-request-id: uuid`. A name written with capitals never matches a header, and nothing reports it.
- **What counts as a number.** A text that JSON reads as a number: `"2"`, `"-1.5"`, `"1e3"`. For an integer its value must be whole, so `"2.0"` passes. `"+2"`, `".5"`, `"007"` and an empty value, as in `?page=`, are refused. A boolean is `"true"` or `"false"`, in lower case.
- **A value the schema doesn't declare**, in a part that refuses it, is a problem with the code `unknown`, whose message names the ones available: `line is not a parameter. Available: id`.
- **A text body** is declared as `Body: string`, with its keywords below it.
- **The order of `errors`** is that of a request: `Path`, `Query`, `Headers`, `Body`, however the validator writes them.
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

The response starts, with status 200 and `Content-Type: text/event-stream`, once the workflow or agent has accepted its parameters; a request answered before then gets the usual response, such as a validator's 400, or a 500 for parameters that can't be mapped or are rejected. The data of each event is JSON:

| Event                                           | Data                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`                                         | `{}`                                                                                                                                                                                                                                                                                                                                            |
| `text`                                          | `{ "delta" }`: more of an agent's answer, for one without a `Result`                                                                                                                                                                                                                                                                            |
| `partial`                                       | `{ "value" }`: the whole answer so far, for an agent with a `Result`. A preview, not checked                                                                                                                                                                                                                                                    |
| `retry`                                         | `{}`: the answer didn't have its `Result`'s shape, and the model tries again; what was shown isn't the answer                                                                                                                                                                                                                                   |
| An event in `events`, such as `tool.started`    | `{ "type", "component", "workflow", "step", "message", "data" }`, with only the public fields of its data ([Events](#events))                                                                                                                                                                                                                   |
| The id of an [Event](#event) block              | What its `data` gives                                                                                                                                                                                                                                                                                                                           |
| `nested-text`, `nested-partial`, `nested-retry` | As above, with the nested `agent`'s id and its `run`, with `nestedText`                                                                                                                                                                                                                                                                         |
| `result`                                        | `{ "status", "body" }`: the response the responders give. It ends the stream                                                                                                                                                                                                                                                                    |
| `error`                                         | `{ "status", "body" }`: the response of a request that didn't end with a responder of a handler answering it. That is the listener's 500, without details, when the run or a responder fails or no handler answers; or what a handler after the streaming one gave: its validator's response, or the 400 for its parameters. It ends the stream |

- **Who gets a stream.** A request whose `Accept` header contains `text/event-stream`, anywhere in it and whatever its `q`. `Accept: */*` doesn't.
- **When it starts.** When the first call with a `Stream` block has its parameters accepted. Until then the request is answered as any other: by a validator, by a handler before that call, or with the 400 for its parameters. From then on the HTTP status is 200, whatever follows: the status the responders give is the `status` of `result`.
- **Headers.** `content-type: text/event-stream; charset=utf-8`, `cache-control: no-cache`, `connection: keep-alive`, and `x-accel-buffering: no`, which keeps nginx from buffering the stream.
- **Order.** `start` comes first, then the events in the order they happened, and `result` or `error` last, once. The run's own `workflow.started` or `agent.started` comes after `start`.
- **Which events.** Only those named in `events` or taken by an `Event` block. Without `nested`, only those of the call's own workflow or agent, its steps and tools included; with `nested = true`, also those of the workflows and agents it runs. A `Stream` with neither `events` nor `Events` sends `start` and the end, and for an agent its text.
- **Patterns.** A `*` stands for exactly one word between dots: `step.*` takes `step.started` and `step.completed`. `tessere validate` reports a name or a pattern that matches no event of any block (`DSL_UNKNOWN_EVENT`).
- **Several calls with a `Stream` in one route.** Each sends `start` when it starts. The stream stays open until the request ends, with one `result` or `error`.
- **Keep-alive.** The comment is sent between one and one and a half times `keepAlive` after the last thing sent.

An event sent as it is, such as `step.completed`:

```json
{
  "type": "Workflow",
  "component": "place-order",
  "workflow": "place-order",
  "step": "reserve",
  "message": "The step completed",
  "data": { "duration": 1.2 }
}
```

Headers a responder gives aren't sent. A comment, `: keep-alive`, is sent when nothing was sent for the listener's `keepAlive`. If the client goes away, the agents of the run stop calling their models, and report `agent.cancelled`. The steps of a workflow aren't stopped: its run goes on to the end, and its result is dropped. The request then ends as `request.cancelled`, reported when the run has ended, and no responder runs.

### Event

An event of a run sent in your own form, under the block's id, inside a [Stream](#stream) or a [Progress](#mcplistener) block. It takes an id, which can't have a dot, nor be one of the stream's own events. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute   | Value                                                            | Required | Expression |
| ----------- | ---------------------------------------------------------------- | -------- | ---------- |
| `on`        | The name of the event it takes, or with a `*`, the events        | Yes      | —          |
| `condition` | Whether it takes this one. Without it, every one                 |          | Per event  |
| `data`      | What the client gets. Without it, the event as `events` sends it |          | Per event  |

Its expressions read `event`: its `name`, `type`, `component`, `workflow`, `step`, `message` and `data`, with all of the data, not only the public fields; a field you write into `data` is sent. The first block that takes an event and whose condition holds sends it, and the event isn't also sent under its own name. A block whose expression fails sends nothing for that event, and the listener reports it: an `HttpListener` as `stream.event.failed`, an `McpListener` as `progress.event.failed`.

Without `data`, a block of a `Stream` sends the event as `events` would, with only its public fields, under the block's id. When the `condition` of every block that takes an event doesn't hold, the event is sent under its own name if `events` names it, and not at all otherwise. `event.name` is the event's own name, such as `step.completed`. The expressions also read the listener's names, such as `request` and `vars`. An `Event`'s id must be unique in its `Stream`, and `tessere validate` warns about a block that the blocks above it always take the events of (`DSL_NO_EFFECT`).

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

Turns what a request's handlers found, such as `workflow`, into an HTTP response. Only valid inside an `HttpListener` or an `OpenApiListener`. It takes an id in the listener's `Responders`, and may take one elsewhere. [Manifest](../packages/components/listener-http/manifest.yaml)

| Attribute    | Value                                       | Default                                          | Expression  |
| ------------ | ------------------------------------------- | ------------------------------------------------ | ----------- |
| `condition`  | Any value, taken as true or false           | The responder matches                            | Per request |
| `statusCode` | Integer, 100 to 599                         | `200`, or the status of the response it replaces | —           |
| `headers`    | An object of header names and string values |                                                  | Per request |
| `body`       | Any value                                   | No body                                          | Per request |

A handler tries its responders in order, and the first one whose `condition` holds sends the response, so put a responder without a condition last: `tessere validate` warns about every responder after it, which is never reached.

`statusCode` is a plain integer and can't be an expression: to answer with different statuses, write a responder for each, with its `condition`.

What `body` gives decides how it is sent:

| `body` gives                        | Sent as                                          | `Content-Type`                    |
| ----------------------------------- | ------------------------------------------------ | --------------------------------- |
| An object or a list                 | JSON. A key whose value is undefined is left out | `application/json; charset=utf-8` |
| A number, `true`, `false` or `null` | JSON: `42`, `false`, `null`                      | `application/json; charset=utf-8` |
| A string                            | The text as it is, also when it is empty         | `text/plain; charset=utf-8`       |
| Undefined, or no `body`             | No body                                          | None                              |

- A `content-type` in `headers` replaces the one above. Give one for a string that isn't plain text, such as a page (`"text/html; charset=utf-8"`), or JSON that is already text, which is sent as it is. An object or a list needs a JSON type, such as `application/problem+json`: with any other `content-type` the response can't be sent, and the request is answered with 500.
- Each header's value is a string. A number or a boolean that an expression gives is written as text. Any other value fails the responder, and the request is answered with 500 (`request.failed`, reason `responder`): that includes undefined, as for a header copied from a request that doesn't have it, so write `{{ request.headers["x-request-id"] ?? "" }}`. A value written as a literal must be a string. Header names are sent in lower case.
- The listener adds `content-length`, and the server `Date`, `Connection` and `Keep-Alive`. It adds nothing else: no CORS headers, and none for caching.
- With `statusCode = 204`, no body and no `content-type` are sent, even when `body` gives one. With `304`, no body is sent either.

The `Responder` of a [Validator](#validator) differs in two ways: it takes no `condition`, since the validator decides whether it answers, and its `statusCode` is `400` by default. It can't be written as `Responder(@id)`.

### OpenApiListener

Serves the operations an OpenAPI document describes, checking requests and responses against it. It takes an id. A draft, described in [the proposal](proposals/openapi-listener.md). [An OpenApiListener at a glance](#an-openapilistener-at-a-glance) shows every entry in its place. [Manifest](../packages/components/listener-openapi/manifest.yaml)

It runs an [HttpListener](#httplistener). Its `Session`, `Handlers` and `Responders`, and the [Handler](#handler), [Responder](#responder), [Stream](#stream) and [Event](#event) blocks in them, are written as an `HttpListener`'s and do the same. It differs in four ways: its `Config` also takes the document; its routes name operations of the document rather than a method and a path; it takes no validators, neither a `Validators` entry of its own nor `Validators` in a handler, since the document checks every request; and its listener-level responders can read `errors`.

| Entry                   | Value                                                                                                                                                                                                                                                                                                                  | Required          | Default   | Expression  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------- | ----------- |
| `description`           | String                                                                                                                                                                                                                                                                                                                 |                   |           | —           |
| `Session`               | Attributes of each request's session, from `request` as it came in, before it is checked: every value is text, without defaults, and without `cookies` and `operation`. Read headers and query parameters there, not path parameters: one whose name isn't a plain name, such as `order-id`, isn't under that name yet |                   |           | Per request |
| `Config.port`           | Integer, 1 to 65535                                                                                                                                                                                                                                                                                                    | Yes               |           | At start    |
| `Config.spec`           | The OpenAPI 3.0 or 3.1 document, as data: `%yaml(...)%` or `%json(...)%` of a file of the project, in one file                                                                                                                                                                                                         | Yes               |           | —           |
| `Config.basePath`       | String starting with `/`: a prefix for every path of the document, such as `/v1`. A `/` at its end is dropped. The document's `servers` are not read                                                                                                                                                                   |                   | None      | At start    |
| `Config.checkResponses` | Boolean: whether each response is checked against the document before it is sent                                                                                                                                                                                                                                       |                   | `true`    | At start    |
| `Config.host`           | The address to listen on                                                                                                                                                                                                                                                                                               |                   | `0.0.0.0` | At start    |
| `Config.drainTimeout`   | Milliseconds that requests in progress get to finish when the service stops                                                                                                                                                                                                                                            |                   | `10000`   | At start    |
| `Config.keepAlive`      | Milliseconds without an event after which a stream sends a comment                                                                                                                                                                                                                                                     |                   | `15000`   | At start    |
| `Handlers`              | Reusable [Handler](#handler) blocks, each with an id                                                                                                                                                                                                                                                                   |                   |           | Per request |
| `Responders`            | [Responder](#responder) blocks, each with an id, which replace a response the listener sends itself, or are reused; they can read `errors`                                                                                                                                                                             |                   |           | Per request |
| `Routes`                | Route blocks, below                                                                                                                                                                                                                                                                                                    | Yes, at least one |           | Per request |

A route implements one operation of the document. It takes an id, which is the operationId of its operation, and has no `method` or `path`, which are the document's:

| Entry       | Value                                                                    | Required          |
| ----------- | ------------------------------------------------------------------------ | ----------------- |
| `operation` | String: the operationId, for one that can't be written as an id          |                   |
| `Handlers`  | [Handler](#handler) blocks, run in order, as an `HttpListener`'s route's | Yes, at least one |

A request is for the operation whose method and path it has, after the `basePath`. Paths are compared as written: case-sensitively, and `/orders/` is not `/orders`. The value of a `{name}` in a path is percent-decoded before it is checked. A request for a path that no operation has is answered with 404, and one for a path that operations have only with other methods with 405. `request.path`, and the `path` of every event, is the path as requested, with the `basePath`.

An operation without a route is answered with 501, which a listener-level responder with the id `not-implemented` replaces, and reported as `operation.unimplemented` when the service starts. Its requests are not checked: an invalid one is a 501 too. An operation without an `operationId` can't have a route, so it is always answered with 501; give it an `operationId` to implement it. `head`, `options` and `trace` operations are not served at all: a request for one is a 404, or a 405 if the path has other operations.

What is an `HttpListener`'s, and what is the listener's own:

|                                                                                                                                      | In an `OpenApiListener`                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `Config.port`, `host`, `drainTimeout`, `keepAlive`                                                                                   | As an `HttpListener`'s                                                                      |
| `Config.spec`, `basePath`, `checkResponses`                                                                                          | Its own                                                                                     |
| `Session`                                                                                                                            | As an `HttpListener`'s. It reads the request before it is checked                           |
| `Handlers`, and a route's `Handlers`: `Workflow`, `Agent`, `params`, `store`, `vars`, `Responders`, `Handler(@id)`, `Responder(@id)` | As an `HttpListener`'s, in the same order, with the same 400 and 500                        |
| `Stream`, `Event`                                                                                                                    | As an `HttpListener`'s. A response sent as a stream isn't checked against the document      |
| `Validators`, `Validator`                                                                                                            | Not available                                                                               |
| `Route`                                                                                                                              | Its own: an id or `operation` that is an operationId, and `Handlers`. No `method` or `path` |
| `Responders` of the listener                                                                                                         | As an `HttpListener`'s, with one more id, `not-implemented`, and with `errors` in scope     |
| `request` in handlers                                                                                                                | Converted and extended, below                                                               |
| 404, 405 with `Allow`, `HEAD` for a `GET`, 413                                                                                       | As an `HttpListener`'s                                                                      |
| 400 for a body that can't be read                                                                                                    | Its own message, `Malformed request body`, which `bad-request` doesn't replace              |
| 415                                                                                                                                  | Its own: given by the check, with `errors`. JSON is also read for `+json` media types       |
| 400 with `errors`, 501, `response.invalid`                                                                                           | Its own                                                                                     |
| Events                                                                                                                               | An `HttpListener`'s, with `operation`, and five of its own                                  |
| In a test                                                                                                                            | `Listener(@id)` takes the same `event` and gives the same `reply`                           |

#### The document

`spec` is an OpenAPI 3.0.x or 3.1.x document, in one file of the project. The listener uses these parts of it, and no others:

| In the document                                                                                | What the listener does with it                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `paths`, with `get`, `post`, `put`, `patch` and `delete` operations                            | Serves each as a route. The `basePath` goes before the path                                                                                                                                                                                                                                                                                                                                    |
| `head`, `options` and `trace` operations                                                       | Not served, and reported as `operation.unsupported`. A route can't implement one. A `HEAD` request for a path with a `get` operation is answered as the `GET`, without the body, as by an `HttpListener`                                                                                                                                                                                       |
| `operationId`                                                                                  | What a route names its operation by. An operation without one can't have a route, and is answered with 501                                                                                                                                                                                                                                                                                     |
| `parameters`, of the path item and of the operation, in `path`, `query`, `header` and `cookie` | Read, converted and checked ([Parameters of a request](#parameters-of-a-request)). The operation's replace the path item's of the same name and place. A header parameter named `Accept`, `Content-Type` or `Authorization` is ignored, as OpenAPI says                                                                                                                                        |
| `requestBody`                                                                                  | Checked, for `application/json`, any `+json` type and `text/plain`. Other media types, such as `multipart/form-data`, `application/x-www-form-urlencoded` and `application/octet-stream`, are answered with 415 and reported as `operation.unsupported`                                                                                                                                        |
| `responses`, with their `headers` and `content`                                                | Compared with the route's responders when the service starts, and with each response when `checkResponses` is on. A status, a range such as `4XX`, in either case, and `default`                                                                                                                                                                                                               |
| `$ref`                                                                                         | Followed, inside the document: `#/components/...` and any other place that starts with `#`. A `$ref` to another file or a URL stops the start                                                                                                                                                                                                                                                  |
| Schemas                                                                                        | Checked as JSON Schema 2020-12, which OpenAPI 3.1 uses. For 3.0, `nullable: true` allows `null`, also beside a `$ref`, and `exclusiveMinimum: true` and `exclusiveMaximum: true` make their limit exclusive. `allOf`, `oneOf`, `anyOf`, `not`, `if`, `additionalProperties`, `patternProperties` and the other keywords are checked                                                            |
| `format`                                                                                       | Checked: `date`, `time`, `date-time`, `duration`, `uri`, `uri-reference`, `uri-template`, `url`, `email`, `hostname`, `ipv4`, `ipv6`, `regex`, `uuid`, `json-pointer`, `relative-json-pointer`, `byte`, and `int32`, a whole number from -2147483648 to 2147483647. `int64` only requires a whole number. `float`, `double`, `password`, `binary` and any format not listed here check nothing |
| `readOnly`, `writeOnly`                                                                        | A `readOnly` property that the schema lists in `required` isn't required in a request, and a `writeOnly` one isn't in a response. Neither is refused where it is given                                                                                                                                                                                                                         |
| `discriminator`                                                                                | Checks nothing itself: the `oneOf` or `anyOf` beside it does. It decides which alternative a problem is reported for ([Errors of a refused request](#errors-of-a-refused-request))                                                                                                                                                                                                             |
| `default`                                                                                      | Filled in for a parameter the request leaves out. For a body, see `request.body` below                                                                                                                                                                                                                                                                                                         |

Everything else is ignored. In particular:

- **`security` and `securitySchemes` are not enforced.** A request without the credentials the document asks for reaches the handlers. Check them in a handler, as in an `HttpListener`, and document the 401 it answers.
- **`servers` are not read.** The paths are served from `/`, or from `basePath`.
- `callbacks`, `webhooks`, `links`, `tags`, `examples`, `deprecated`, `allowEmptyValue` and `allowReserved` have no effect. Neither does the `Accept` header of a request: the listener never answers 406.
- The listener serves only the document's operations. A path the document doesn't describe, such as `/health`, needs an `HttpListener` on another port.

> **Not available yet.** A document in several files, Swagger 2.0, enforcing `security`, bodies other than JSON and text, and serving the document itself, such as at `/openapi.json`.

#### When the service starts

When the service starts, the listener reads the document and checks the script against it. `tessere validate` checks only that the file is there and is valid YAML or JSON (`DSL_FILE_NOT_FOUND`, `DSL_INVALID_FILE`); everything below is found by `tessere run`, which then prints one error and exits with status 1:

```
Cannot build OpenApiListener 'api' at index.tess:9:3: The OpenAPI listener 'api' can't start:
- The route 'sayHelo' implements the operation 'sayHelo', which the document doesn't have. Available: sayHello
- The route 'get-order' gives 409, by the 1st responder of the 1st handler, which its operation doesn't document. It documents: 200, 404
```

| Cause                                                                                                                                                                                                     | What the error says                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `spec` isn't an object, such as a file that holds a list                                                                                                                                                  | `The OpenAPI document must be an object, as %yaml(...)% or %json(...)% reads a file`                                                             |
| The document is Swagger 2.0, has no `openapi` version, or one other than 3.0.x or 3.1.x                                                                                                                   | `Swagger 2.0 isn't supported: convert the document to OpenAPI 3.0 or 3.1`, and the like                                                          |
| A `$ref` names another file or a URL: anything that doesn't start with `#`                                                                                                                                | Each such `$ref`, with where it is. Bundle the document into one file first, such as with `redocly bundle`                                       |
| The document isn't valid against the schema of its OpenAPI version                                                                                                                                        | The first violation only, with where it is, such as `/info must have required property 'version'`                                                |
| Two operations have the same operationId                                                                                                                                                                  | Each such operationId, with its operations                                                                                                       |
| A route's operation isn't in the document                                                                                                                                                                 | The route, and the operationIds the document has. The match is exact, and case-sensitive                                                         |
| Two routes implement one operation                                                                                                                                                                        | Both routes                                                                                                                                      |
| A route implements an operation whose method is `HEAD`, `OPTIONS` or `TRACE`                                                                                                                              | The route and the method                                                                                                                         |
| A responder of a route gives a status its operation doesn't document, exactly, by a range such as `4XX`, or by `default`                                                                                  | The route, the status, the responder (by its id, or its place, such as `the 2nd responder of the 1st handler`), and what the operation documents |
| A schema of an operation's parameters or body can't be compiled, such as a `pattern` that isn't a regular expression; with `checkResponses`, also a schema of a response of an operation that has a route | `The operation 'createOrder' can't be served: The schema at <JSON Pointer> can't be compiled: ...`                                               |
| A path has two parameters with nothing between them (`/{a}{b}`), the same parameter twice, or a `*`                                                                                                       | `The operation 'x' can't be served: The path '...' ...`                                                                                          |
| `basePath`, from an expression, doesn't start with `/`                                                                                                                                                    | `Config.basePath must match pattern "^/", not 'v9'`                                                                                              |

Each of the first five causes ends the check on its own. The next six are collected, and the error lists all of them. The last is found before the document is read.

The statuses a route can give are those of the responders of its handlers: a responder's `statusCode`, or 200 for one without. A `condition` isn't looked at, and a handler or a responder of the listener that a route uses, as `Handler(@id)` or `Responder(@id)`, counts in every route that uses it: a shared handler that answers 401 needs a `401` in each of those operations. The listener's own responses, and the responders that replace them, don't count.

A documented response, other than `default`, that no responder of the route gives is reported as `response.unanswered`, a warning. The listener's own 400 and 500, and 415 for an operation with a request body, count as given; but if the document gives such a response `content`, and no listener-level responder replaces the listener's own, it is reported with `builtIn: true` and `responder`, the id that responder needs, since the listener's own body isn't the one the document describes.

#### Checked requests

Before a route's handlers run, the request is checked against its operation: its parameters, its `Content-Type` and its body. A request that passes reaches the handlers with `request` as an `HttpListener`'s, with these differences:

| `request.`  | What it holds                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `params`    | The path parameters the document declares, by its names, of their types                                                                                                                                                                                                                                                                                                                                                     |
| `query`     | The query parameters; those the document declares of their types, with their defaults                                                                                                                                                                                                                                                                                                                                       |
| `headers`   | The headers, by lower-case name; those the document declares of their types, with their defaults                                                                                                                                                                                                                                                                                                                            |
| `cookies`   | The cookies, by name; those the document declares of their types, with their defaults                                                                                                                                                                                                                                                                                                                                       |
| `body`      | The parsed body: an object or a list for JSON, a string for `text/plain`, `null` for none. The defaults of its schema's properties are filled in, at any depth, with two exceptions for now: a default written in a schema that a property refers to with `$ref` isn't, and none are when the listener has a `Session` block that reads `request`. So don't rely on a body's defaults: give them in the workflow's `Params` |
| `operation` | The operationId                                                                                                                                                                                                                                                                                                                                                                                                             |

A request that doesn't pass is answered with 400, or 415 for its `Content-Type`, and its handlers don't run ([Errors of a refused request](#errors-of-a-refused-request)).

#### Parameters of a request

Each parameter the operation declares is read from where its `in` says, decoded as its `style` and `explode` say, converted to the types of its schema, and checked against the schema. A header is read by its lower-case name, one sent more than once as its values joined with `,`; a cookie from the `Cookie` header, percent-decoded.

| `in`     | `style`, `explode`                    | A list `[3, 4]`                  | An object `{ role: "a", size: 2 }`                       |
| -------- | ------------------------------------- | -------------------------------- | -------------------------------------------------------- |
| `query`  | `form`, `explode: true` (the default) | `id=3&id=4`                      | `role=a&size=2`: only the properties the schema declares |
| `query`  | `form`, `explode: false`              | `id=3,4`                         | `id=role,a,size,2`                                       |
| `query`  | `spaceDelimited`, `explode: false`    | `id=3%204`                       | —                                                        |
| `query`  | `pipeDelimited`, `explode: false`     | `id=3\|4`                        | —                                                        |
| `query`  | `deepObject`                          | —                                | `id[role]=a&id[size]=2`                                  |
| `path`   | `simple` (the default)                | `3,4`                            | `role,a,size,2`; with `explode: true`, `role=a,size=2`   |
| `path`   | `label`                               | `.3,4`; exploded `.3.4`          | exploded `.role=a.size=2`                                |
| `path`   | `matrix`                              | `;id=3,4`; exploded `;id=3;id=4` | `;id=role,a,size,2`; exploded `;role=a;size=2`           |
| `header` | `simple`                              | `3,4`                            | `role,a,size,2`; with `explode: true`, `role=a,size=2`   |
| `cookie` | `form`                                | `3,4`                            | `role=a,size=2`                                          |

A value that isn't a list or an object is its text; with `label` it follows a `.`, with `matrix` `;id=`. A parameter given with `content` rather than `schema` is parsed as JSON when its media type is JSON, and is text otherwise.

Text is converted only where it is of the schema's type, and is otherwise left for the check to refuse:

| Schema `type`               | Text that converts                                                                    | Refused, for example              |
| --------------------------- | ------------------------------------------------------------------------------------- | --------------------------------- |
| `integer`                   | An optional `-` and digits without a leading zero: `7`, `-3`, `0`                     | `007`, `+7`, `7.0`, `1e2`, `0x10` |
| `number`                    | Anything JavaScript's `Number()` reads as a finite number: `3.5`, `1e3`, `.5`, `0x10` | `abc`, `Infinity`, an empty text  |
| `boolean`                   | `true` and `false`                                                                    | `1`, `yes`, `TRUE`                |
| `null`, or `nullable: true` | An empty text, or `null`, unless the schema also allows a string                      |                                   |
| `string`, or no `type`      | Stays text                                                                            |                                   |

An integer beyond 2^53 loses precision, whatever its `format`.

- **A parameter the request leaves out** is a problem (`required`) if it is `required`, which a path parameter always is. Otherwise it gets the `default` of its schema, also one behind a `$ref`, and is absent from `request` without one.
- **A query key given more than once** is a list for a parameter whose schema is a list, and its first value otherwise. An empty value, `id=`, is an empty list for `explode: false`.
- **What the document doesn't declare is not refused.** A query parameter, a header or a cookie the operation doesn't declare stays in `request` as the text it came as. A path parameter that the path has but the operation doesn't declare is absent from `request.params`.
- **The keys an object was read from stay.** After `?filter[min]=1`, `request.query` has `filter`, the object, and `"filter[min]"`, the text.
- A header parameter named `Accept`, `Content-Type` or `Authorization` is ignored: not required, not converted, not checked.

> **Not available yet.** A query parameter given with `content` whose schema is an object isn't read from its own key: it stays text in `request.query`, unchecked, and one that is `required` is refused as missing. Use `style: deepObject`, or declare it as a string and parse it in the workflow. `allowReserved` and `allowEmptyValue` have no effect.

#### The body of a request

| The operation's `requestBody` | The request                                                                                                                                     | Outcome                                                                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| None                          | Any body                                                                                                                                        | Not checked. A JSON body reaches the handlers parsed and a `text/plain` body as a string; a body of another type as bytes, which an expression can't use |
| Not `required`                | No body, or the JSON value `null`                                                                                                               | Passes; `request.body` is `null`                                                                                                                         |
| `required: true`              | No body, or the JSON value `null`                                                                                                               | 400: `in: body`, code `required`, "The body is required"                                                                                                 |
| Any                           | A body whose `Content-Type` matches none of its media types, or matches one that isn't JSON or `text/plain`, or a body without a `Content-Type` | 415: `in: header`, `name: content-type`, code `contentType`, with `allowed`, the media types the document lists                                          |
| Any                           | A body of a matching media type                                                                                                                 | Checked against that media type's schema; one without a schema takes any body                                                                            |

A `Content-Type` is compared without its parameters, such as `; charset=utf-8`, and in lower case. It matches a documented media type that is equal to it, or else a range of it, such as `application/*`, or else `*/*`. JSON is `application/json` and every type that ends in `+json`, such as `application/merge-patch+json`; a `+json` type matches `application/json` only through a range. A `text/plain` body is a string.

A body the server can't read, JSON that isn't valid or an empty body sent as JSON, is answered with 400 and `{ "message": "Malformed request body" }` before the check. A body over 1 MiB is answered with 413, which a `payload-too-large` responder replaces.

#### Errors of a refused request

Without a `bad-request` or `unsupported-media-type` responder, the body of the 400 or the 415 is `{ "message": ..., "errors": [...] }`; such a responder reads `errors`, which is undefined for a response with another cause. `errors` has one entry for each value that is wrong:

| Key        | What it holds                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| `in`       | `path`, `query`, `header`, `cookie` or `body`                                                                   |
| `name`     | The parameter or header, as the document names it, such as `X-Count`. Absent for the body                       |
| `path`     | Where the value is inside it, as an expression reads it, such as `items[0].quantity`. Empty for the whole value |
| `pointer`  | The same as a JSON Pointer, with the parameter's name first, such as `/items/0/quantity`                        |
| `problems` | Each with a `code`, a `message` that never shows the value, and the details of its code, below                  |

The entries are in the order path, query, headers, cookies, body; within one place, in the order the document declares the parameters, and for a body, the order of its schema. One entry holds every problem of one value. In a `message`, a parameter is named by its name, such as `filter.min`, and the whole body as `The body`.

| `code`                                                       | `message`, after the place                                                                                                                                                         | Details                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `required`                                                   | `is required`: a parameter, the body (`The body is required`), or a property, at the property's own place                                                                          |                                                         |
| `unknown`                                                    | `is not a property. Available: a, b`: a property that `additionalProperties: false` refuses, at its own place; `is not a property the document allows` for `unevaluatedProperties` |                                                         |
| `type`                                                       | `must be a string`, `an integer`, `a number`, `true or false`, `null`, ..., joined by `or`; `must be JSON` for a `content` parameter that can't be parsed                          | `expected`: the type, or a list of types                |
| `enum`                                                       | `must be one of a, b`                                                                                                                                                              | `allowed`                                               |
| `const`                                                      | `must be a`                                                                                                                                                                        | `allowed`, a list of one                                |
| `format`                                                     | `must be an email address`, `a date and time with an offset`, `a date`, `a UUID`, ...; `must be in the format 'x'` for one Tessere's schemas don't name, such as `int32`           | `format`                                                |
| `pattern`                                                    | `must match the pattern ^a`                                                                                                                                                        | `pattern`                                               |
| `minLength`, `maxLength`                                     | `must be at least 3 characters long`, `at most`                                                                                                                                    | `limit`                                                 |
| `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` | `must be at least 1`, `at most`, `greater than`, `less than`                                                                                                                       | `limit`                                                 |
| `multipleOf`                                                 | `must be a multiple of 5`                                                                                                                                                          | `limit`                                                 |
| `minItems`, `maxItems`                                       | `must have at least 1 item`, `at most`                                                                                                                                             | `limit`                                                 |
| `uniqueItems`                                                | `must not have two equal items`                                                                                                                                                    |                                                         |
| `minProperties`, `maxProperties`                             | `must have at least 2 properties`, `at most`                                                                                                                                       | `limit`                                                 |
| `dependentRequired`                                          | `is required when a is given`, at the missing property                                                                                                                             | `property`                                              |
| `contains`                                                   | `must have at least 1 item of the form the document asks for`, `at most`                                                                                                           | `limit`                                                 |
| `propertyNames`                                              | `is not a name the document allows`, at the property                                                                                                                               |                                                         |
| `oneOf`                                                      | `must match one of the 2 forms the document allows`; or `must match only one of the 2 forms the document allows, and matches 2`                                                    | `alternatives`, how many; or `matches`, their positions |
| `anyOf`                                                      | `must match at least one of the 2 forms the document allows`                                                                                                                       | `alternatives`                                          |
| `not`                                                        | `has a form the document doesn't allow`; `is not allowed` for the schema `false`                                                                                                   |                                                         |
| `contentType`                                                | `content-type must be one of application/json, text/plain`: the only problem of a 415. Its entry has `in: header`, `name: content-type`, `pointer: /content-type`                  | `allowed`, the media types the document lists           |
| Another keyword's name                                       | `doesn't match the document`                                                                                                                                                       |                                                         |

A value of the wrong type has only its `type` problem. A value that matches no alternative of a `oneOf` or an `anyOf` gets the problems of one alternative: the one its `discriminator` names, through its `mapping` or by the name of the schema an alternative refers to; a missing discriminating property is `required`, and one that names no alternative is `enum`, with the names in `allowed`. Without a `discriminator`, it is the alternative whose problems start deepest inside the value, then the one with the fewest; when none stands out, the value gets the one problem `oneOf` or `anyOf`.

Two more codes appear only where a response or an outgoing request is checked: `status`, with `documented`, in `response.invalid`, and `style`, in an [OpenApiConnector](#openapiconnector)'s `errors`.

#### Responses an OpenApiListener sends itself

The listener answers these requests itself. A responder in its `Responders` with the id in the last column replaces the response, keeps its status unless it sets a `statusCode`, and answers only if its `condition` holds:

| Status | When                                                                                                                                                    | Body                                                       | Replaced by                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| 400    | The request doesn't match its operation                                                                                                                 | `{ "message": "Bad Request", "errors": [...] }`            | `bad-request`, which reads `errors`            |
| 400    | A handler's `params` can't be evaluated, or the workflow rejects them                                                                                   | `{ "message": "Bad Request" }`                             | `bad-request`; `errors` is undefined           |
| 400    | The body can't be read, such as JSON that isn't valid                                                                                                   | `{ "message": "Malformed request body" }`                  | Nothing: always the listener's own             |
| 404    | No operation has the path                                                                                                                               | `{ "message": "Not Found" }`                               | `not-found`                                    |
| 405    | An operation has the path with another method. `Allow` lists the methods of the document's operations for it, implemented or not, and `HEAD` with `GET` | `{ "message": "Method Not Allowed" }`                      | `method-not-allowed`                           |
| 413    | The body is larger than 1 MiB                                                                                                                           | `{ "message": "Payload Too Large" }`                       | `payload-too-large`                            |
| 415    | The body's `Content-Type` isn't one the operation takes, or one the listener reads                                                                      | `{ "message": "Unsupported Media Type", "errors": [...] }` | `unsupported-media-type`, which reads `errors` |
| 500    | As an `HttpListener`'s; also a response that doesn't match the document                                                                                 | `{ "message": "Internal Server Error" }`                   | `internal-server-error`                        |
| 501    | The document has the operation, and no route implements it. The request isn't checked                                                                   | `{ "message": "Not Implemented" }`                         | `not-implemented`                              |

`errors` can be read only by the responders in the listener's `Responders`; anywhere else, `tessere validate` reports `DSL_UNKNOWN_NAME`. In a responder that replaces one of these responses, `request` is the request as it came in, as in `Session`: its values are texts, it has no `cookies` and no `operation`, and a path parameter whose name isn't a letter or `_` followed by letters, digits or `_`, such as `order-id`, is not under its own name.

With `checkResponses`, the response of a replacing responder is checked like any other when the operation documents its status, by itself, a range or `default`. So if the document gives the `400` of an operation a schema, the `bad-request` responder must produce it, and if it gives the `400` no `content`, the responder must have no `body`: otherwise every refused request ends as a 500.

#### Checked responses

With `checkResponses`, the response of a handler's responder is checked before it is sent, against the response the operation documents for its status: the status itself, or else its range, such as `4XX`, or else `default`.

| Part                                       | Rule                                                                                                                                                                                                                 | Problem                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Headers                                    | Only those the documented response lists, whatever the case of their names; `Content-Type` is skipped. A `required` one must be there. One that is there is read as text, converted to its schema's type and checked | `in: header`, `required`, `type`, ...                              |
| A body where the document has no `content` | Refused                                                                                                                                                                                                              | `contentType`: "The response has no body in the document"          |
| No body where the document has `content`   | Refused                                                                                                                                                                                                              | `in: body`, `required`: "The body is required"                     |
| Media type                                 | The responder's `content-type` header, or else `text/plain` for a string and `application/json` for anything else. It must match a documented media type: itself, a range such as `text/*`, or `*/*`                 | `contentType`, with `allowed`                                      |
| Body                                       | Checked against the schema of the media type that matched; one without a schema takes any body. A string sent as JSON is parsed first                                                                                | `in: body`, the codes of `errors`; `type`: "The body must be JSON" |

A `writeOnly` property that the schema requires isn't required in a response, and isn't refused in one either. Defaults are not filled in: the response is sent as the responder gave it.

A response that doesn't match isn't sent. The request is answered with 500, by the `internal-server-error` responder if there is one, and that 500 isn't checked. The request ends as `response.invalid`.

Not checked: the responses the listener sends itself; a listener-level responder's replacement for a status the operation doesn't document; the 404, 405, 413 and 501, whoever gives them; a response sent as a stream. Turned off, nothing of the check is compiled or run, so a response schema that can't be compiled no longer stops the start.

#### An OpenApiListener at a glance

Every entry of an `OpenApiListener` in its place. `validate-token` and `greet` are workflows of the service.

```text
OpenApiListener(api)                        // id required
  description = "The shop's API"            // optional
  Config                                    // required
    port = {{ config.port }}                // required; 1 to 65535; at start
    spec = %yaml("openapi.yaml")%           // required; %yaml% or %json% of one file; never an expression
    basePath = "/v1"                        // optional; starts with /; at start
    checkResponses = {{ config.env != 'PROD' }}  // optional; default true; at start
    host = "0.0.0.0"                        // optional; default 0.0.0.0; at start
    drainTimeout = 10000                    // optional; ms; default 10000; at start
    keepAlive = 15000                       // optional; ms; default 15000; at start

  Session                                   // optional; per request; reads config and request, before the check
    requestId = {{ request.headers['x-request-id'] }}

  Handlers                                  // optional; reusable handlers, each with an id
    Handler(check-token)
      Workflow(@validate-token)             // or Agent(@id); at most one of the two
        params
          auth = {{ request.headers.authorization }}
      Responders
        Responder
          condition = {{ !workflow }}
          statusCode = 401                  // every operation that uses this handler must document 401
          body
            message = "Unauthorized"

  Responders                                // optional; each needs an id; only these read errors
    Responder(bad-request)                  // replaces the 400 of a refused request, and 400s without errors
      headers
        content-type = "application/problem+json"
      body
        title = "The request is not valid"
        errors = {{ (errors ?? []).map(e => ({ pointer: e.pointer, detail: e.problems.map(p => p.message).join('; ') })) }}
    Responder(unsupported-media-type)       // replaces the 415; reads errors
      body
        message = "Send JSON"
    Responder(not-implemented)              // replaces the 501 of an operation without a route
      body
        message = "Not available yet"
    Responder(not-found)                    // also: method-not-allowed, payload-too-large, internal-server-error
      body
        message = "Nothing here"

  Routes                                    // required; at least one; no Validators anywhere
    Route(sayHello)                         // id required: the operationId
      Handlers                              // required; at least one
        Handler(@check-token)               // a listener-level handler
        Handler                             // id optional here
          Workflow(@greet)
            params
              name = {{ request.body.name }}   // request is checked and converted here
          store                             // optional; per request; added to vars
            greeted = {{ request.body.name }}
          Responders
            Responder                       // id optional; the first whose condition holds answers
              condition = {{ workflow.found }}   // optional; per request
              statusCode = 200              // optional; default 200; not an expression; must be documented
              headers                       // optional; per request
                x-total = "1"
              body = {{ workflow }}         // optional; per request
    Route(get-order)                        // an id of its own, when the operationId can't be an id
      operation = "orders.get"              // optional; the operationId
      Handlers
        Handler
          Responders
            Responder
              body = {{ request.operation }}
```

### HttpConnector

Calls an HTTP API, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. [Manifest](../packages/components/connector-http/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute    | Value                                                                                                   | Required | Default | Expression          |
| ------------ | ------------------------------------------------------------------------------------------------------- | -------- | ------- | ------------------- |
| `baseUrl`    | A URL, which every call's path is added to                                                              | Yes      |         | At start            |
| `timeout`    | Milliseconds one attempt may take, from sending the request until the whole response is read, 1 or more |          | `30000` | At start            |
| `headers`    | An object of header names and string values, sent with every call                                       |          |         | At start, per value |
| `retryCount` | How many times a call that fails is tried again, 0 or more                                              |          | `0`     | At start            |
| `retryDelay` | Milliseconds to wait before each retry, 0 or more, such as `500`                                        |          | `0`     | At start            |

A [ConnectorStep](#connectorstep)'s `options` give the request:

| Field     | Value                                                                               | Required |
| --------- | ----------------------------------------------------------------------------------- | -------- |
| `method`  | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` or `TRACE`               | Yes      |
| `path`    | Added to `baseUrl`, with a `/` between them                                         | Yes      |
| `query`   | An object of names and values, added to the URL as its query string, below          |          |
| `headers` | An object of header names and values. They replace the connector's of the same name |          |
| `body`    | Any value, sent as its content type says, below                                     |          |

**The URL** of a call is `baseUrl`, then `path`, then the `query`:

- `baseUrl` keeps its own path, and `path` is added to it with exactly one `/` between them, whether or not `baseUrl` ends in one and `path` starts with one: `baseUrl = "https://api.example.com/v2/"` and `path = "stock"` call `https://api.example.com/v2/stock`. An empty `path` calls `baseUrl` with a `/` after it. Give `baseUrl` no query string: the path would be added after it.
- `path` is used as it is written. Spaces and characters outside ASCII are percent-encoded, but a `/`, a `?` or a `#` in it keeps its meaning: a `?` starts a query string, which is sent, with the entries of `query` after it, and what follows a `#` is not sent. An expression has no function that encodes a value for a path, so put a value that can hold such characters in `query`, which encodes it.
- Each entry of `query` is added in the order it is written, encoded as a form encodes it: a space is sent as `+`, and `&`, `=`, `/` and the like are percent-encoded. A value that isn't a string is turned into text: `5` is sent as `5`, `true` as `true`, and a list as one value with commas between its items, `["a", "b"]` as `a,b`, not as a name given twice. An empty string is sent as `name=`. A value that is `null` or undefined is sent as the text `null` or `undefined`, so give a default where a value can be missing, as in `page = {{ params.page ?? 1 }}`.

**Headers.** Header names are compared without regard to case, so a step's `Content-Type` replaces the connector's `content-type`. A header of a step whose value is undefined is left out, and the connector's header of that name, if it has one, is sent. A step's value that is a number is sent as text, and a list as one header, its items joined with `, `. The connector's own `headers` must be strings: a value that is undefined when the service starts, such as a config key that isn't set, stops the start.

Besides these, every request has `accept: */*`, `accept-language: *`, `user-agent: node`, `accept-encoding: gzip, deflate` and `sec-fetch-mode: cors`, each of which a header of the same name replaces, and `host`, `connection` and, with a body, `content-length`.

**The body.** The content type is the `content-type` of the step's `headers`, or else of the connector's:

| `content-type`                                                            | A string is sent                                        | Any other value is sent                                         |
| ------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------- |
| None                                                                      | As it is, with `content-type: text/plain;charset=UTF-8` | As JSON, with `content-type: application/json`                  |
| `application/json`, or a `+json` type, such as `application/problem+json` | As a JSON string, in quotes                             | As JSON                                                         |
| `application/x-www-form-urlencoded`                                       | Not as a form: give an object                           | An object as a form, its values turned into text as a `query`'s |
| Anything else                                                             | As it is                                                | Not at all: the call fails, without being made                  |

The content type is matched whatever its case and its parameters, such as `; charset=utf-8`. `null` is a value, sent as the JSON `null`; a `body` whose expression gives undefined sends no body. Under a JSON content type, give the value, not JSON text: a string is encoded again, quotes and all. A `GET` or a `HEAD` can't have a body: the call fails with `Request with GET/HEAD method cannot have body.`, after its retries.

**The response.** The step stores:

| Field        | What it holds                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------- |
| `status`     | The status code, such as `200`                                                                     |
| `statusText` | The reason the server sent with the status, such as `"OK"`, which can be empty                     |
| `headers`    | The response's headers, by name in lower case. Each value is a string, or a list of strings, below |
| `data`       | The body, below                                                                                    |

| The response                                                         | `data`                                                |
| -------------------------------------------------------------------- | ----------------------------------------------------- |
| No body, as for a 204 or a `HEAD`, whatever its content type         | `""`                                                  |
| `content-type: application/json` or a `+json` type, whatever follows | The parsed value: an object, a list, a string, `null` |
| The same, with a body that isn't valid JSON                          | None: the call fails, below                           |
| Any other content type, or none                                      | The body as text, also when it holds JSON             |

The body is always read as UTF-8 text, so a response that isn't text, such as an image, can't be used. A compressed response is decompressed first. A redirect is followed: the step stores the response at the end of it, and never sees the 301 or 302.

A header's value is a list of strings in three cases, and a string otherwise:

- `set-cookie` is always a list, one entry for each cookie, also when there is only one.
- A header sent more than once is a list of its values.
- A header whose value holds a comma is split at the commas, and each part trimmed: `cache-control: no-cache, no-store` is `["no-cache", "no-store"]`, and `cache-control: no-cache` is `"no-cache"`. So test such a header with `[].concat(state.stock.headers["cache-control"])`, which is a list either way. The headers that hold a date are never split: `date`, `expires`, `last-modified`, `if-modified-since`, `if-unmodified-since` and `retry-after`.

**When a call fails.** A response with an error status, such as 404 or 500, is a response like any other: the step doesn't fail, and the call isn't tried again. A response that says it is JSON and isn't, such as `content-type: application/json` with a body that can't be parsed, is the exception: it fails the call as one that can't be completed does, and `call.failed` gives the parser's message as its `error`. A call that can't be completed, such as to a host that doesn't answer, over a connection that drops, or one that takes longer than the timeout, fails:

- If its method is safe to repeat, `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` or `DELETE`, it is tried again up to `retryCount` times, after waiting `retryDelay` milliseconds each time. Each retry emits `call.retried`. `POST` and `PATCH` are never tried again.
- If it still fails, it emits `call.failed`, and the step fails, with the message `Failed to execute HTTP request`, and so does the workflow. The reason is the `error` of `call.failed`, in the app log: `fetch failed` for a connection that is refused or drops, and for a `baseUrl` that isn't http or https; `The operation was aborted due to timeout` for a timeout.

A request that can't be sent at all, such as a body that doesn't fit its content type, fails at once, without being tried again.

Each attempt gets the whole `timeout`, so a call can take up to `(retryCount + 1) × timeout + retryCount × retryDelay` milliseconds before its step fails.

**What is checked when.**

| When                    | What                                                                                                                                                             | How it shows                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | The attributes of `Config` and the fields of `options` that exist, the ones they require, and the type, range and allowed values of what is written as a literal | A diagnostic, such as `'options' has no 'url'. Available: method, path, query, headers, body`                           |
| When the service starts | The values of `Config` that are expressions, against the same rules, and that `baseUrl` is a URL, also when it is a literal                                      | The service doesn't start: `Cannot build HttpConnector '<id>' at <file>:<line>: Config.retryCount must be >= 0, not -1` |
| When a step runs        | Nothing about the request: a `method` or a `path` that an expression gives is sent as it is                                                                      | A call that fails, fails the step                                                                                       |

The connector has only the settings above. There is none for TLS certificates, proxies or redirects, and none per call: every call of a connector has its `timeout` and its retries, so a call that needs others gets a connector of its own. The delay between retries is always `retryDelay`: it doesn't grow, and a `Retry-After` header isn't read. A call is tried again only when it got no usable response, never because of a status: a workflow that wants to try a 503 again has to do so in its own steps.

### OpenApiConnector

Calls the operations an OpenAPI document describes, for the [ConnectorSteps](#connectorstep) that refer to it, and checks each request against the document before it is sent. It takes an id. A draft, described in [the proposal](proposals/openapi-connector.md). [Manifest](../packages/components/connector-openapi/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute    | Value                                                                                                                                                                                        | Required | Default | Expression          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- | ------------------- |
| `spec`       | The OpenAPI document of the API the connector calls, as data: `%yaml("warehouse.yaml")%` or `%json(...)%` of a file of the project                                                           | Yes      |         | —                   |
| `baseUrl`    | A URL, which the path of each operation is added to. It may hold a path of its own, such as `https://api.example.com/v2`; a `/` at its end is dropped. The document's `servers` are not read | Yes      |         | At start            |
| `timeout`    | Milliseconds one attempt of a call may take before it fails, 1 or more                                                                                                                       |          | `30000` | At start            |
| `headers`    | An object of header names and string values, sent with every call                                                                                                                            |          |         | At start, per value |
| `retryCount` | How many times a call that fails is tried again, 0 or more                                                                                                                                   |          | `0`     | At start            |
| `retryDelay` | Milliseconds to wait before each retry, 0 or more, such as `500`                                                                                                                             |          | `0`     | At start            |

There are no settings for credentials, TLS or a proxy: credentials are `headers`.

The document is read when the service starts, as an [OpenApiListener](#openapilistener) reads its own: OpenAPI 3.0.x or 3.1.x, valid against the specification's schema, in one file, and with operationIds that each name one operation. One that isn't stops the start:

```
Cannot build OpenApiConnector 'warehouse' at index.tess:8:3: The OpenAPI connector 'warehouse' can't read its document: Swagger 2.0 isn't supported: convert the document to OpenAPI 3.0 or 3.1
```

The connector uses an operation's method, path, `parameters` and `requestBody`, with the schemas they refer to, and the names of the `apiKey` security schemes. It doesn't use anything else:

- **`security` is not applied.** The connector adds no credentials. Give them yourself: a header in the connector's `headers`, such as `Authorization`, or an API key in a step's `query` or `cookies`, under the name its security scheme has.
- **`servers` are not read.** Every call goes to `baseUrl`.
- **`responses` are not read**: a response isn't checked against the document.

Operations are not checked when the service starts. An operation whose schema can't be compiled, such as a `pattern` that isn't a regular expression, fails only the steps that call it, with `OPENAPI_UNSUPPORTED_OPERATION`.

> **Not available yet.** Applying `security`, a document from a URL or in several files, `multipart/form-data` and binary bodies, checking responses, and checking a step's operation before it runs.

A [ConnectorStep](#connectorstep)'s `options` give the request. It names its operation in one of two ways: by `operationId`, or by `method` and `path`.

| Field         | Value                                                                                                                            | Required                                    | Expression |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------- |
| `operationId` | The operationId of the operation, as the document gives it                                                                       | One of `operationId` and `path`, never both | —          |
| `method`      | The method of an operation that is named by its `path`: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` or `TRACE`    | With `path`                                 | —          |
| `path`        | The path of the operation as the document writes it, such as `/stock/{item}`: with the names of its parameters, not their values | One of `operationId` and `path`, never both | —          |
| `params`      | An object: the path parameters, by name                                                                                          |                                             | Per step   |
| `query`       | An object: the query parameters, by name                                                                                         |                                             | Per step   |
| `headers`     | An object of header names and values. They replace the connector's of the same name                                              |                                             | Per step   |
| `cookies`     | An object: the cookie parameters, by name, sent in one `Cookie` header                                                           |                                             | Per step   |
| `body`        | Any value, sent as the media type the operation documents, below                                                                 |                                             | Per step   |

`operationId`, `method` and `path` are written in the script, never computed, so that data can't choose the operation.

`tessere validate` reports an expression in one of the three (`DSL_NOT_ALLOWED`), both `operationId` and `path` (`DSL_EXCLUSIVE`), neither (`DSL_MISSING_REQUIRED`), and a `method` that isn't one of the eight, in upper case, a `path` that doesn't start with `/`, or a field that `options` doesn't take (`DSL_INVALID_VALUE`). It doesn't read the document, so these fail only when the step runs:

| In `options`                                                   | The step fails with                                                                                                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An `operationId` the document doesn't have. The match is exact | `OPENAPI_UNKNOWN_OPERATION`: `The document has no operation 'getStok'. Available: getStock, removeStock, ...`, at most 20 of them                                                                       |
| A `method` and `path` the document doesn't have                | `OPENAPI_UNKNOWN_OPERATION`, with a hint: `Write the path as the document does, /stock/{item}, with its parameters in params` for a path written with its values, or `It has GET, DELETE for that path` |
| `path` without `method`, or `operationId` with `method`        | `OPENAPI_INVALID_REQUEST`: `A request names its operation with operationId, or else with method and path`                                                                                               |

Before the call, the connector writes the request as the document says, and checks it:

- **Values, not text.** Give each parameter the value its schema describes: a list for a list, an object for an object, anything else as a string, a number or a boolean. The connector writes it as the parameter's `style` and `explode` say, in the forms an [OpenApiListener reads](#parameters-of-a-request): `tags = ["a", "b"]` becomes `tags=a&tags=b`, or `tags=a,b` with `explode: false`, and `filter = { min: 3 }` becomes `filter[min]=3` for a `deepObject`. Query keys and values are percent-encoded, a space as `+`. `null` is written as an empty text, and a value that is `undefined` is left out. `params`, `query`, `headers` and `cookies` are objects; one that is `null` is as if it wasn't there.
- **Checked as a server reads it.** What was written is read back and checked against the parameter's schema, so `"2"` passes for an integer. A required parameter that is missing is a problem, and so is every parameter of the path, declared or not. Defaults are not sent: the request is sent as the script wrote it.
- **Path parameters.** A value is percent-encoded as a whole, so it can't add a segment: `green tea/2` becomes `green%20tea%2F2`.
- **Headers.** A header parameter the operation declares may come from the step's `headers` or the connector's. Any other header is sent as it is: a string, a list of strings, or a number or a boolean as text; one that is `null` isn't sent by the step. `Accept`, `Content-Type` and `Authorization` are never checked.
- **Cookies** are percent-encoded and sent in one `Cookie` header, after a `Cookie` header the step gives.
- **Names the operation doesn't declare.** A name in `params`, `query` or `cookies` that the operation doesn't declare is a problem, since it is most often a mistake. The exception is the name of an API key of the document, a security scheme of type `apiKey` in the query or a cookie, whose value must be a string or a number.
- **The body.** The connector sends JSON (`application/json` and `+json` types), `text/plain` and `application/x-www-form-urlencoded`. The media type is the `content-type` of the step's `headers`, or else of the connector's; it must be one the operation documents, by itself or a range, and one the connector sends. Without one, it is the operation's first JSON media type; else `application/json` if a range the operation documents, such as `application/*` or `*/*`, takes it; else the first of `text/plain` and the form type that it documents. The connector then sends that `content-type`.

  | Media type                          | The body must be                                                                                                                    |
  | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
  | JSON                                | Any value JSON can hold. It is checked as the JSON that is sent: a date is its text, and a property that is `undefined` isn't there |
  | `text/plain`                        | A string                                                                                                                            |
  | `application/x-www-form-urlencoded` | An object, checked against the schema as it is given                                                                                |

  An operation that documents only media types the connector can't send, such as `multipart/form-data`, fails a step that gives it a body with `OPENAPI_UNSUPPORTED_OPERATION`; a step without a body can call it.

The problems a request can have, beside those of a schema ([Errors of a refused request](#errors-of-a-refused-request)). They are in the order path, query, headers, cookies, body:

| `code`        | `message`, after the name                                                                                                                                                                                    | When                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `required`    | `is required`; `The body is required`                                                                                                                                                                        | A required parameter, or a parameter of the path, isn't given; a required body is missing, and `null` is no body                                                                                             |
| `unknown`     | `is not a query parameter of the operation. Available: tags, limit`; `The body is not allowed: the operation has none in the document`                                                                       | A name the operation doesn't declare, in `params`, `query` or `cookies`; a body for an operation that documents none                                                                                         |
| `type`        | `must be a list`, `must be an object`, `must be an integer`, ...                                                                                                                                             | The value has another shape than its schema                                                                                                                                                                  |
| `type`        | `must be a list of single values`, `must be an object of single values`                                                                                                                                      | A list or an object holds a list or an object, which no style writes                                                                                                                                         |
| `type`        | `must be a string`                                                                                                                                                                                           | An undeclared header that is an object, or an API key that isn't a string or a number                                                                                                                        |
| `type`        | `params must be an object of values that JSON can hold`, and so for `query`, `headers`, `cookies`; `The body must be a value that JSON can hold`; `The body must be a string, for the media type text/plain` | The place isn't an object; the body doesn't fit its media type                                                                                                                                               |
| `contentType` | `content-type must be one of ...`, on `in: header`, `name: content-type`                                                                                                                                     | A `content-type` the operation doesn't document or the connector can't send                                                                                                                                  |
| `style`       | `has a value with ',' in it, which its style separates values with`                                                                                                                                          | A list's item, or an object's key or value, holds the separator of its style: `,`, `.`, `;`, a space or a vertical bar, and `=` in an exploded object. An exploded `form` list in the query has no separator |
| `style`       | `has the property 'x', which its schema doesn't declare and its style can't carry`                                                                                                                           | An exploded `form` object in the query with a property its schema doesn't declare                                                                                                                            |
| `style`       | `must not be empty`; `must not be '.' or '..'`                                                                                                                                                               | A path parameter that would drop or change a segment                                                                                                                                                         |
| `style`       | `must not have a line break in it`                                                                                                                                                                           | A header                                                                                                                                                                                                     |

A request with a problem isn't sent, and isn't tried again. The connector emits `call.rejected`, and the step fails with the code `OPENAPI_INVALID_REQUEST` and a message that names each problem without showing a value. A step also fails with:

| Code                            | When                                                                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENAPI_INVALID_REQUEST`       | The request doesn't match the document, or doesn't name its operation one way                                                                                          |
| `OPENAPI_UNKNOWN_OPERATION`     | The document has no operation with that `operationId`, or that `method` and `path`                                                                                     |
| `OPENAPI_UNSUPPORTED_OPERATION` | The connector can't call the operation: its body has only media types the connector can't send, such as `multipart/form-data`, or one of its schemas can't be compiled |
| `OPENAPI_CALL_FAILED`           | The request was sent, and got no answer, after the retries                                                                                                             |

The error of a failed step has:

| Field       | What it holds                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`      | One of the four codes                                                                                                                                                                                                                                                                                                                                                                                                 |
| `message`   | `OpenApiConnector 'warehouse': the request for getStock doesn't match the document, and wasn't sent: quantity must be at least 1; item must not be '.' or '..'`: every problem's message, joined with `; `, none of which shows a value. For the other codes: `OpenApiConnector 'warehouse': The document has no operation 'getStok'. Available: ...` and `OpenApiConnector 'warehouse': the call of getStock failed` |
| `operation` | The operation as the step names it: its `operationId`, or `POST /stock/{item}/reservations`                                                                                                                                                                                                                                                                                                                           |
| `errors`    | For `OPENAPI_INVALID_REQUEST`: one entry for each value that is wrong, in the form of an OpenApiListener's `errors` (`in`, `name`, `path`, `pointer`, `problems`). Empty otherwise                                                                                                                                                                                                                                    |
| `attempts`  | For `OPENAPI_CALL_FAILED`: how many times the call was tried. 0 otherwise                                                                                                                                                                                                                                                                                                                                             |

Only a request that doesn't match the document emits `call.rejected`. An unknown operation, a request that doesn't name its operation one way, and an operation the connector can't call fail the step without an event of the connector's. `OPENAPI_CALL_FAILED` follows the `call.failed` of the call.

An operation is checked when a step first calls it, not when the service starts or the script is validated: a connector doesn't know which operations its steps name. So a misspelt `operationId` passes `tessere validate`, and fails when its step runs.

The step stores the response, which isn't checked against the document:

| Field        | What it holds                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`     | The status code, such as `200`                                                                                                                                                                             |
| `statusText` | The status text, such as `"OK"`                                                                                                                                                                            |
| `headers`    | The response's headers, with lower-case names. A value with a comma in it is a list of its parts, except for the headers that hold a date; `set-cookie` is always a list ([HttpConnector](#httpconnector)) |
| `data`       | The body: parsed if its content type is JSON, including `+json` types, otherwise text, `""` if it is empty                                                                                                 |

A response with an error status, such as 404 or 500, is a response like any other: the step doesn't fail, and the call isn't tried again. A call that gets no answer, from a host that doesn't answer, over a connection that drops, or within `timeout`, is tried again up to `retryCount` times, `retryDelay` milliseconds apart, if its operation's method is `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` or `DELETE`; `POST` and `PATCH` never are. Then the step fails with `OPENAPI_CALL_FAILED`. A response whose `content-type` is JSON and whose body isn't valid JSON counts as a call that got no answer.

An `OpenApiConnector` and the steps that call it, at a glance:

```text
OpenApiConnector(warehouse)                 // id required
  description = "The warehouse's API"       // optional
  Config                                    // required
    spec = %yaml("warehouse.yaml")%         // required; %yaml% or %json% of one file; never an expression
    baseUrl = {{ config.warehouse_url }}    // required; a URL; at start; the document's servers are not read
    timeout = 30000                         // optional; ms, 1 or more; default 30000; at start
    headers                                 // optional; sent with every call; at start, per value
      Authorization = "Bearer {{ config.warehouse_token }}"   // the document's security is not applied
    retryCount = 0                          // optional; default 0; at start
    retryDelay = 0                          // optional; ms; default 0; at start

ConnectorStep(stock)
  connector = @warehouse                    // required
  options
    operationId = "getStock"                // exactly one of operationId and path; never an expression
    params                                  // path parameters, by name; per step
      item = {{ params.item }}
    query                                   // query parameters, by name; a list as a list; per step
      warehouses = ["north", "south"]
    headers                                 // replace the connector's of the same name; per step
      X-Trace = {{ params.trace }}
    cookies                                 // cookie parameters, by name; per step
      session = {{ params.session }}

ConnectorStep(reservation)
  connector = @warehouse
  options
    method = "POST"                         // with path: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS or TRACE
    path = "/stock/{item}/reservations"     // as the document writes it, with the names of its parameters
    params
      item = {{ params.item }}
    body                                    // any value; per step; sent as the media type the operation documents
      quantity = {{ params.quantity }}
// state.stock and state.reservation hold: status, statusText, headers, data
```

### McpConnector

Calls the tools of an MCP server elsewhere, over the Model Context Protocol's Streamable HTTP transport: for the [ConnectorSteps](#connectorstep) that refer to it, and for the agents that list it in their `Tools`, as `Connector(@id)`. It takes an id. [Manifest](../packages/components/connector-mcp/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute    | Value                                                                                                                         | Required | Default  | Expression          |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------- | -------- | ------------------- |
| `url`        | The server's endpoint, an http or https URL                                                                                   | Yes      |          | At start            |
| `headers`    | An object of header names and string values, sent with every request                                                          |          |          | At start, per value |
| `timeout`    | Milliseconds one attempt may take before it fails, 1 or more                                                                  |          | `30000`  | At start            |
| `retryCount` | How many times a call that gets no answer is tried again, 0 or more. For a tool's call, see below                             |          | `0`      | At start            |
| `retryDelay` | Milliseconds to wait before each retry, 0 or more                                                                             |          | `0`      | At start            |
| `toolsTtl`   | Milliseconds a listing of the server's tools is kept, for the agents that offer them, 0 or more. `0` lists them for every run |          | `300000` | At start            |

A [ConnectorStep](#connectorstep)'s `options` give the call:

| Field       | Value                                                                                                                      | Required |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- | -------- |
| `tool`      | The name of the tool to call, as the server lists it. Not empty                                                            | Yes      |
| `arguments` | An object: the tool's input. `{}` if left out. The server checks it against the tool's input schema, the connector doesn't |          |

The step stores what the tool gave:

| Field               | What it holds                                                                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content`           | The tool's content, as MCP gives it: a list of items, each with a `type`, `text`, `image`, `audio`, `resource` or `resource_link`, and the fields of that type |
| `structuredContent` | Its structured content, an object, if it has any. Left out otherwise, so read it as `state.<id>.structuredContent?.cost`                                       |
| `text`              | The `text` of the items of `content` whose `type` is `text`, joined by newlines, `""` if there are none                                                        |
| `isError`           | `true` when the tool reports that it failed, `false` otherwise                                                                                                 |

A tool of a Tessere [McpListener](#mcplistener) gives its result as JSON in `text`, and, when the result is an object, as `structuredContent` too.

A tool that reports a failure is an answer, like an HTTP response with an error status: the step doesn't fail, and what the tool said is in `text`. A call fails, and the step with it:

- if the server answers with an error, such as for a tool it doesn't have, at once;
- if it gets no answer, such as from a server that doesn't answer or takes longer than the timeout. Before it fails, it is tried again up to `retryCount` times, waiting `retryDelay` milliseconds each time, but only if it is safe to repeat: a listing of the tools always is, and a tool's call is when the server's listing marks the tool read-only or idempotent (MCP's `readOnlyHint` and `idempotentHint`). The connector knows that only once it has listed the tools, which it does for an agent that offers them with `Connector(@id)`, never for a step. So a step's call is made once, whatever `retryCount` says, until an agent's run has listed the tools. Each retry emits `call.retried`, and the failure `call.failed`;
- if `options` name no tool, or `arguments` aren't an object, at once, without calling the server.

| What happens                                                           | The step                                                      | Events                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------- |
| The tool answers, also with a failure of its own                       | Stores the answer, with `isError`                             | `call.completed`                                     |
| The server answers with an error, such as for a tool it doesn't have   | Fails: `Failed to call the MCP tool '<tool>'`                 | `call.failed`, whose `error` is the server's message |
| No answer: the server is down, drops the connection, or takes too long | Fails with the same message, after the retries it is allowed  | `call.retried` for each retry, then `call.failed`    |
| `options` give no `tool`, when an expression gives none                | Fails: `An MCP request must name its tool`                    | None: the server isn't called                        |
| `arguments` aren't an object                                           | Fails: `The arguments of the tool '<tool>' must be an object` | None                                                 |

The `url` must be an http or https URL. `tessere validate` doesn't check that; the service doesn't start: `Cannot build McpConnector '<id>' at <file>:<line>: McpConnector url must be an http or https URL`.

The connector connects when it is first used, so a server that is down doesn't stop the service from starting: the first step or run that needs it fails instead. It keeps the connection, and opens a new one for the call after one that got no answer. With a server that keeps sessions, it keeps its session too; if the server has forgotten it, the connector opens another, once per call, which doesn't count as a retry. When the service stops, it ends its session and closes the connection.

It lists the server's tools only for an agent that offers them with `Connector(@id)`, and keeps the listing for `toolsTtl` milliseconds: a tool the server adds, removes or describes differently is seen by the first run after that. A step calls its tool without a listing.

It introduces itself to servers as `tessere`. Authorization is with `headers` only, such as a bearer token; a query string in `url` is sent, and left out of the events. Only the Streamable HTTP transport is supported, not stdio, and only a server's tools are used, not its resources or prompts. The design is a [draft proposal](proposals/mcp-connector.md).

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

| When                    | What is checked                                                                                                                                                                               | How it shows                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | The id; `Config` and its attributes; in `options`: that `operation` is given, the names of the arguments, and the values written as literals, such as an `operation`, a `format` or a `limit` | `DSL_ID_REQUIRED`, `DSL_MISSING_REQUIRED`, `DSL_UNKNOWN_ATTRIBUTE`, `DSL_INVALID_VALUE`; `DSL_NOT_ALLOWED` for `options` written as one expression        |
| When the service starts | `Config` values that come from expressions; that the root exists and is a directory                                                                                                           | The service doesn't start: `Cannot build FilesystemConnector 'files' at index.tess:7:3: FilesystemConnector: The root '/var/spool/orders' does not exist` |
| Per step                | That the arguments are the operation's own, and the required ones are given; values that come from expressions; paths; `readOnly`; everything on disk                                         | The step fails with an `FS_` code                                                                                                                         |

So `tessere validate` accepts a `read` without a `path` or with a `content`, and a `write` to a read-only connector: these fail when the step runs.

A [ConnectorStep](#connectorstep)'s `options` name the `operation`, and give its arguments. Paths are relative to the root, with `/` between their parts:

| `operation` | Argument            | Value                                          | Required | Default                          |
| ----------- | ------------------- | ---------------------------------------------- | -------- | -------------------------------- |
| `read`      | `path`              | String: a file                                 | Yes      |                                  |
|             | `format`            | `text`, `json` or `base64`                     |          | `text`                           |
| `write`     | `path`              | String: a file                                 | Yes      |                                  |
|             | `content`           | Any value; a string for `text` and `base64`    | Yes      |                                  |
|             | `format`            | `text`, `json` or `base64`                     |          | `text` for a string, else `json` |
|             | `mode`              | `overwrite`, `create` or `append`              |          | `overwrite`                      |
|             | `createDirectories` | Boolean                                        |          | `true`                           |
| `list`      | `path`              | String: a directory; `""` or `"."` is the root |          | The root                         |
|             | `pattern`           | String: a glob, matched below the directory    |          | `*`                              |
|             | `type`              | `file`, `directory` or `any`                   |          | `any`                            |
|             | `limit`             | Integer, 1 to 10000                            |          | `1000`                           |
| `stat`      | `path`              | String; `""` or `"."` is the root              | Yes      |                                  |
| `move`      | `from`, `to`        | Strings: a file, and the path it gets          | Yes      |                                  |
|             | `overwrite`         | Boolean                                        |          | `false`                          |
| `copy`      | `from`, `to`        | Strings: a file, and the path of the copy      | Yes      |                                  |
|             | `overwrite`         | Boolean                                        |          | `false`                          |
| `delete`    | `path`              | String: a file, a link or a directory          | Yes      |                                  |
|             | `recursive`         | Boolean                                        |          | `false`                          |
| `mkdir`     | `path`              | String: a directory                            | Yes      |                                  |

Every argument may be an expression, evaluated per step. One that gives `undefined` or `null` counts as not given, except `content`, for which `null` is a value. An argument of another operation, such as `content` for a `read`, fails the step with `FS_INVALID_REQUEST`.

| `operation` | The step stores                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`      | `path`; `content`: a string for `text`, the data for `json`, a Base64 string for `base64`; `size`: the bytes read; `modified`                                   |
| `write`     | `path`; `size`: the file's size after the write, the whole file's for an `append`; `created`: `true` if the file didn't exist                                   |
| `list`      | `path`, `.` for the root; `entries`, a list of `{ path, name, type, size, modified }`, with `type` `file` or `directory` and `size` for files only; `truncated` |
| `stat`      | `{ path, exists: false }` for nothing there; else `path`, `exists: true`, `type`: `file`, `directory` or `other`, `size` for a file only, `modified`            |
| `move`      | `from`, `to`                                                                                                                                                    |
| `copy`      | `from`, `to`; `size`: the bytes copied                                                                                                                          |
| `delete`    | `path`; `deleted`: `false` if nothing was there                                                                                                                 |
| `mkdir`     | `path`; `created`: `false` if the directory existed                                                                                                             |

Paths are strings relative to the root, cleaned up, so an entry's `path` can be given to another operation. Sizes are integers, in bytes. `modified` is a string, ISO 8601 in UTC, such as `2026-11-24T10:00:00.000Z`.

**Formats.**

| `format` | `read` stores as `content`                                                                                                                  | `write` takes as `content`                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `text`   | The file as a string, read as UTF-8. Bytes that aren't UTF-8 become `�`, and a byte order mark is kept                                      | A string, written as UTF-8                                                                                               |
| `json`   | The data the file holds. A byte order mark is skipped. A file that isn't valid JSON, an empty one included, fails with `FS_INVALID_CONTENT` | Any value, written indented by two spaces with a newline at the end. A string is written in quotes, and `null` as `null` |
| `base64` | The file's bytes as a Base64 string, for a file that isn't text                                                                             | A Base64 string, which may hold white space                                                                              |

There is no other encoding and no format for YAML, CSV or lines. `maxReadSize` is compared with the file's size in bytes, whatever the format, and limits `read` only. A file is read whole, into memory. To add one line of JSON to a file, write the line yourself:

```text
ConnectorStep(journal)
  connector = @files
  options
    operation = "write"
    path = "log/changes.log"
    content = {{ JSON.stringify(params.file) + "\n" }}
    mode = "append"
```

**`write`.**

| `mode`      | The file exists                                   | The file doesn't exist |
| ----------- | ------------------------------------------------- | ---------------------- |
| `overwrite` | Replaced as a whole, keeping its permissions      | Created                |
| `create`    | The step fails with `FS_EXISTS`; the file is kept | Created                |
| `append`    | The content is added at its end, where it is      | Created                |

For `overwrite` and `create` the content is first written beside the target as `.<name>.<8 hex digits>.tmp`, and then put in place, so a reader sees the old file, the new one or none, never part of one. `copy` and `move` write their target the same way. A pattern that names the dot, such as `inbox/.*`, matches these files while they exist. An `append` is not atomic. The directories the file needs are created in every mode; with `createDirectories = false`, a missing one fails the step with `FS_NOT_FOUND`. An empty string writes an empty file.

**`list`.**

- An entry is a file or a directory; `type = "file"` or `"directory"` keeps one kind. Links, pipes, devices and sockets are never entries, and linked directories are not gone into.
- `pattern` is matched against each entry's path below the listed directory, with `/` between its parts:

  | Pattern        | Matches                                                |
  | -------------- | ------------------------------------------------------ |
  | `*`            | Every entry directly in the directory                  |
  | `*.json`       | Its JSON files                                         |
  | `**/*.json`    | The JSON files in it and in every directory below it   |
  | `**`           | Every entry at any depth                               |
  | `sub/*`        | The entries of its directory `sub`                     |
  | `*.{json,csv}` | Either; `?` is one character, and `[abc]` one of those |
  | `.*`           | The entries whose names start with a dot               |

  Without `**`, a listing goes only as deep as the pattern has parts. A name that starts with a dot is matched only by a pattern that names the dot, and a directory with such a name is gone into only then. On Linux, upper and lower case differ. A pattern may not be absolute, hold `..` or `\`, or be empty.

- Entries are in order of name within a directory, by character code: capitals before lower case, and `10.txt` before `9.txt`. A directory's entries follow it, before the next name.
- At most `limit` entries are stored. `truncated` is `true` when there were more.
- A directory that doesn't exist fails the step with `FS_NOT_FOUND`, and a file with `FS_NOT_A_DIRECTORY`: ask with `stat` first for a directory that may not be there yet.

**`move`, `copy`, `delete`, `mkdir` and `stat`.**

- **`move` and `copy`** take one file. `to` is the path the file gets, with its name, not the directory to put it in: `to = "done"` fails with `FS_NOT_A_FILE` when `done` is a directory. A directory as `from` fails with `FS_NOT_A_FILE`, and a missing one with `FS_NOT_FOUND`. The directories `to` needs are created. A target that exists fails with `FS_EXISTS`, unless `overwrite = true`. A `move` to the path the file already has does nothing and completes. A `copy` to it fails with `FS_EXISTS`, also with `overwrite = true`.
- **`delete`** takes a file, a link, an empty directory, or any directory with `recursive = true`. A directory with entries and no `recursive` fails with `FS_NOT_EMPTY`. Nothing there stores `deleted: false`, also when a directory on the way is missing or is a file. The root itself can't be deleted.
- **`mkdir`** creates the directory and those above it. One that exists stores `created: false`. A file at the path fails with `FS_EXISTS`, and a file on the way with `FS_NOT_A_DIRECTORY`.
- **`stat`** never fails for what is or isn't there: a missing path, also below a missing directory or a file, stores `exists: false`. For a link that stays inside the root it says what the link points to. A pipe, device or socket is `type: other`.

A workflow can't catch a step that fails, so asking about a file answers: ask with `stat`, and put a [condition](#conditions-on-steps) on the steps that need the file.

**Paths.** No path can leave the root. A path is cleaned up before it is used: `.` parts, repeated slashes and a slash at the end are dropped, so `./inbox//a.json` is `inbox/a.json`. An empty path and `.` are the root itself. Names are matched as the filesystem matches them: on Linux, `Notes.txt` is not `notes.txt`.

| Path                                                                               | The step fails with  | Event                               |
| ---------------------------------------------------------------------------------- | -------------------- | ----------------------------------- |
| Absolute: `/etc/passwd`, or a drive letter, as in `C:/data` or `c:file.txt`        | `FS_OUTSIDE_ROOT`    | `call.refused`, `outside-root`      |
| Goes up out of the root: `../x`, `a/../../x`                                       | `FS_OUTSIDE_ROOT`    | `call.refused`, `outside-root`      |
| Any other `..` part: `a/../b`                                                      | `FS_INVALID_REQUEST` | `call.refused`, `invalid-path`      |
| Holds a `\` or a NUL character                                                     | `FS_INVALID_REQUEST` | `call.refused`, `invalid-path`      |
| Leads through a link to a place outside the root, whether or not anything is there | `FS_OUTSIDE_ROOT`    | `call.refused`, `link-outside-root` |
| The root itself, for `read`, `write`, `move`, `copy` and `delete`                  | `FS_INVALID_REQUEST` | `call.failed`                       |
| Not a string, or not given                                                         | `FS_INVALID_REQUEST` | `call.failed`                       |

`list` and `stat` take the root, and `mkdir` of it stores `created: false`. A `list`'s `pattern` follows the same rules.

Links that stay inside the root are followed: `read`, `write`, `stat`, `list`, `move` and `copy` act on what a link points to, so a `move` of a link moves the file and leaves the link. `delete` deletes the link itself, also one that points outside the root. A `write` to a link that points nowhere replaces the link with the file. `list` leaves links out. Pipes, devices and sockets are refused.

So a path that comes from a request or a model is safe to give the connector. The sandbox protects against paths, not against the script, whose author chooses the root, nor against another program that can rewrite the directories inside the root at the same time.

**Failures.** A failed step ends the workflow. Its code and message are in the app log: in the connector's `call.failed` (`code`, `error`) or `call.refused` (`reason`), in the step's `step.failed` and in the workflow's `workflow.failed` (`error.code`, `error.message`). A client sees neither: an HTTP listener answers 500. In a test, they are `error.code` and `error.message`.

| Code                 | When                                                                                                                                                                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FS_INVALID_REQUEST` | The `operation` is unknown; an argument is missing, of the wrong type or not one the operation takes; a path isn't one, is the root where a file is needed, or has a name the system finds too long; or a `write` with `format = "text"` or `"base64"` has `content` that isn't a string |
| `FS_OUTSIDE_ROOT`    | The path leaves the root, or leads out of it through a link                                                                                                                                                                                                                              |
| `FS_READ_ONLY`       | A change on a read-only connector                                                                                                                                                                                                                                                        |
| `FS_NOT_FOUND`       | The file, the directory to `list`, the `from` of a move or copy, or the directory a write needs without `createDirectories`, doesn't exist. Also a `read` or a `list` below a file                                                                                                       |
| `FS_EXISTS`          | The target exists, and may not be replaced; a `mkdir` where a file is; a `copy` onto the file itself                                                                                                                                                                                     |
| `FS_NOT_A_FILE`      | A file was needed, and the path is a directory, a pipe, a device or a socket                                                                                                                                                                                                             |
| `FS_NOT_A_DIRECTORY` | `list` was given a file; or a `write`, `move`, `copy` or `mkdir` needs a directory where a file is, as in `notes.txt/a.txt`                                                                                                                                                              |
| `FS_NOT_EMPTY`       | A directory to delete has entries, and `recursive` isn't set                                                                                                                                                                                                                             |
| `FS_TOO_LARGE`       | The file to read is larger than `maxReadSize`                                                                                                                                                                                                                                            |
| `FS_INVALID_CONTENT` | A `read` with `format = "json"` of a file that isn't valid JSON, an empty file included; a `write` with `format = "base64"` whose string isn't Base64; or content that can't be written as JSON                                                                                          |
| `FS_TIMEOUT`         | The operation took longer than `timeout`. The system may still finish what it started, such as a move on a slow share                                                                                                                                                                    |
| `FS_IO`              | The system refused or failed, such as for permissions or a full disk; the message gives its code                                                                                                                                                                                         |

| Message                                                                         | For                      |
| ------------------------------------------------------------------------------- | ------------------------ |
| `The read of 'inbox/a.json' failed: it does not exist`                          | An operation that failed |
| `The read request is not valid: read needs 'path', a path relative to the root` | `FS_INVALID_REQUEST`     |
| `The read was refused: The path '../x' leaves the root`                         | A refusal                |

The messages name paths relative to the root, never where the root is on the host. Nothing is tried again.

### PostgresConnector

Runs SQL against a PostgreSQL database whose tables exist, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. [Manifest](../packages/components/connector-postgres/manifest.yaml)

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

### Neo4jConnector

Runs Cypher against a Neo4j graph, 5 or later, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. A draft, described in [the proposal](proposals/neo4j.md). [Manifest](../packages/components/connector-neo4j/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry     | Holds                                                                     | Required |
| --------- | ------------------------------------------------------------------------- | -------- |
| `Config`  | The connector's settings, below                                           | Yes      |
| `Queries` | [Query](#queries-of-a-neo4jconnector) blocks: the queries steps run by id |          |

`Config`:

| Attribute         | Value                                                                                                                                                                                      | Required | Default   | Expression |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | --------- | ---------- |
| `uri`             | Where Neo4j is: `neo4j://host:7687`, which finds the members of a cluster, or `bolt://host:7687`, one server; `neo4j+s://` or `bolt+s://` for TLS, `+ssc` without checking the certificate | Yes      |           | At start   |
| `user`            | The user it signs in as, with `password`; without either, it signs in as nobody                                                                                                            |          |           | At start   |
| `password`        | The user's password, from a secret: `%secret(NAME)%` in [Config](#config), read as `{{ config.name }}`                                                                                     |          |           | At start   |
| `database`        | The database; without it, the user's home database                                                                                                                                         |          |           | At start   |
| `readOnly`        | Boolean: whether the connector refuses every query that writes                                                                                                                             |          | `false`   | At start   |
| `poolSize`        | How many connections it keeps at most to each server, 1 or more                                                                                                                            |          | `10`      | At start   |
| `timeout`         | Milliseconds an attempt may take, 1 or more: waiting for a connection, and running its query                                                                                               |          | `30000`   | At start   |
| `maxRows`         | Records a step may get, 1 or more                                                                                                                                                          |          | `1000`    | At start   |
| `retryCount`      | How many times a query that failed in a way that is safe to repeat is tried again, 0 or more                                                                                               |          | `0`       | At start   |
| `retryDelay`      | Milliseconds to wait before each retry, 0 or more                                                                                                                                          |          | `0`       | At start   |
| `verify`          | Boolean: whether Neo4j checks every query when the service starts                                                                                                                          |          | `true`    | At start   |
| `applicationName` | The name its connections and transactions give, which `SHOW TRANSACTIONS` shows                                                                                                            |          | `tessere` | At start   |

The service doesn't start with a `uri` of another scheme, or one that holds a user, a password, a path or options after `?`; nor with a `user` without a `password`, or the reverse.

A [ConnectorStep](#connectorstep)'s `options`:

| Field    | Value                                                                                              | Expression |
| -------- | -------------------------------------------------------------------------------------------------- | ---------- |
| `query`  | A reference to one of the connector's [queries](#queries-of-a-neo4jconnector), such as `@customer` | —          |
| `cypher` | The query, when it isn't one of the queries: a string, or `%file(...)%`                            | —          |
| `params` | An object: the value of each parameter of the Cypher, by name                                      | Per step   |

`options` give exactly one of `query` and `cypher`. Neither may be an expression or a template, so that nothing a run gives can change a query: `tessere validate` refuses `cypher = {{ ... }}` with `DSL_NOT_ALLOWED`. The values of `params` are sent to Neo4j apart from the Cypher.

The step stores:

| Field      | What it holds                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rows`     | The records the query returned, as objects keyed by the names its `RETURN` gives                                                                                          |
| `rowCount` | How many records it returned                                                                                                                                              |
| `row`      | The first record, or `null` when there is none                                                                                                                            |
| `counters` | What the query changed: `nodesCreated`, `nodesDeleted`, `relationshipsCreated`, `relationshipsDeleted`, `propertiesSet`, `labelsAdded` and `labelsRemoved`, each a number |

- **Parameters.** A parameter is written `$name`, as Cypher writes it. `params` must give exactly the names the Cypher uses, each with a value: `null` is Cypher's `null`, and a value that is `undefined` must be written `?? null`. A name used twice is one parameter. `$name` is not a parameter inside a string, a name in backticks or a comment. Positional parameters, `$0`, are refused.
- **Values sent.** A whole number is sent as an integer, any other number as a float, and a list of numbers with a fraction in any of them as floats, so that a list is of one kind. A date or a time is given as text, which the query converts, as `date($day)`.
- **One query in each text.** A query chains as many clauses as it needs, reads and writes alike, and runs in one transaction. A `;` at its end is left out; one anywhere else is refused.
- **Refused before anything is sent**, with `NEO4J_INVALID_QUERY`: labels and relationship types taken from a value, `$(...)`, `$any(...)` and `$all(...)`, so that data never chooses what part of the graph a query reaches; `LOAD CSV`, which reads files and URLs; and `CALL { ... } IN TRANSACTIONS`, which commits as it goes.
- **Checked by Neo4j.** When the service starts, with `verify`, Neo4j plans every query with `EXPLAIN`, without running it. A query it refuses stops the service from starting, naming the query, Neo4j's message, and the line and column of its Cypher; so does a Neo4j that can't be reached. A query that changes the graph's schema, such as `CREATE INDEX`, is refused. What Neo4j warns of, such as a label that no node has, is reported as `query.warned`, and the service starts. Cypher in a step is checked the first time it runs.
- **Reads and writes.** What Neo4j planned as a read runs in a transaction that reads, which a cluster gives to a reader; a write, in one that writes, which goes to the leader. The connector's reads see its earlier writes, through the bookmarks of its commits. A `readOnly` connector refuses a write with `NEO4J_READ_ONLY` before it is sent.
- **One transaction per query.** Each query runs in a transaction of its own, which Neo4j is given the time left of `timeout` as its time limit, committed only once its records are read and converted, so a step that fails has changed nothing. The exception is a connection lost while the commit is under way, whose outcome isn't known: the step fails with `NEO4J_CONNECTION`.
- **At most `maxRows` records.** A query that gives more fails with `NEO4J_TOO_MANY_ROWS`, without the rest being read.
- **Retries.** With `retryCount`, a query is tried again only when it can't have changed anything: when Neo4j rolled it back as transient, such as a deadlock; when a cluster's leader changed; and when a connection couldn't be had, or was lost before the commit, or during the commit of a read. Each retry emits `call.retried`. A query that timed out isn't tried again.

Each value is given as JSON data:

| Neo4j type                                  | Value                                                                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `INTEGER`                                   | A number when it is within 2^53; otherwise the step fails with `NEO4J_UNSAFE_NUMBER`               |
| `FLOAT`, `STRING`, `BOOLEAN`, `LIST`, `MAP` | As they are                                                                                        |
| `NODE`                                      | `{ elementId, labels, properties }`                                                                |
| `RELATIONSHIP`                              | `{ elementId, type, start, end, properties }`, with `start` and `end` its nodes' `elementId`s      |
| `PATH`                                      | `{ nodes, relationships }`, in order                                                               |
| `DATE`                                      | `"2026-12-04"`                                                                                     |
| `LOCAL TIME`, `ZONED TIME`                  | `"10:00:00.123"`, and the zoned one with its offset, `"10:00:00+01:00"`                            |
| `LOCAL DATETIME`                            | `"2026-12-04T10:00:00.123"`, without a time zone                                                   |
| `ZONED DATETIME`                            | ISO 8601 with its offset, `"2026-12-04T10:00:00+01:00"`, or `Z` for UTC; a zone's name is left out |
| `DURATION`                                  | ISO 8601, `"P1M14DT16H12M0.5S"`                                                                    |
| `POINT`                                     | `{ srid, x, y }`, with `z` for a point in 3D                                                       |
| `ByteArray`                                 | Its bytes in Base64                                                                                |

A number is never rounded: return an integer beyond 2^53 as text, with `toString()`, for its digits. A time is never shifted to another zone.

A step that fails has one of these error codes:

| Code                    | When                                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEO4J_INVALID_REQUEST` | `params` misses a name the Cypher uses, gives one it doesn't, gives a value that is `undefined`, or isn't an object                                        |
| `NEO4J_INVALID_QUERY`   | The Cypher can't be read, is refused before it is sent, or Neo4j refuses it: its syntax, a variable that isn't defined, or a query that changes the schema |
| `NEO4J_INVALID_VALUE`   | A value can't be sent, such as a number that isn't finite, or Neo4j refuses it, such as a text where a number goes                                         |
| `NEO4J_CONSTRAINT`      | A constraint refused a change, such as a property that must be unique                                                                                      |
| `NEO4J_CONFLICT`        | A deadlock, and retries didn't help                                                                                                                        |
| `NEO4J_READ_ONLY`       | A write on a `readOnly` connector, or on a database or member that only reads                                                                              |
| `NEO4J_PERMISSION`      | The user may not do it                                                                                                                                     |
| `NEO4J_CONNECTION`      | Neo4j can't be reached, refused the credentials, has no such database, or the connection was lost                                                          |
| `NEO4J_TIMEOUT`         | The attempt took longer than `timeout`                                                                                                                     |
| `NEO4J_TOO_MANY_ROWS`   | The query gave more than `maxRows` records                                                                                                                 |
| `NEO4J_UNSAFE_NUMBER`   | An integer beyond 2^53, or a float that isn't finite                                                                                                       |
| `NEO4J_ERROR`           | Anything else                                                                                                                                              |

The error gives Neo4j's message, with each value it quotes, as in `property \`email\` = '…'`, written `'…'`or`"…"`, other than in the message of a query that isn't valid, which quotes the query; Neo4j's code, as `neo4jCode`, such as `Neo.ClientError.Schema.ConstraintValidationFailed`, and its GQL status, as `gqlStatus`. A lookup that finds nothing gives `row = null`.

#### Queries of a Neo4jConnector

A query that the [ConnectorSteps](#connectorstep) of its Neo4jConnector run by its id, as `query = @customer`. It goes in the connector's `Queries`, and takes an id, unique among the connector's queries.

| Attribute     | Value                                                                  | Required | Expression |
| ------------- | ---------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                 |          | —          |
| `cypher`      | The Cypher: a string, or a file of the project read with `%file(...)%` | Yes      | —          |

Cypher that can't be read, such as one with a string that isn't closed, or that uses `$0`, stops the service from starting, naming the query and the line and column of its Cypher.

Its events are in [Neo4jConnector events](#neo4jconnector-events).

### RedisConnector

Runs one Redis command, of Redis 6.2 or later or a server that speaks its protocol, such as Valkey, for each [ConnectorStep](#connectorstep) that refers to it. It takes an id. A draft, described in [the proposal](proposals/redis.md). [Manifest](../packages/components/connector-redis/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute    | Value                                                                                                                                                  | Required | Default | Expression |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------- | ---------- |
| `url`        | Where Redis is, `redis://host:6379`, or `rediss://host:6380` for TLS, with a user and password, percent-encoded, and the number of a database, as `/2` | Yes      |         | At start   |
| `user`       | The user it signs in as, of Redis's ACLs, when the url doesn't say                                                                                     |          |         | At start   |
| `password`   | Its password, or Redis's `requirepass` alone, from a secret: `%secret(NAME)%` in [Config](#config), read as `{{ config.name }}`                        |          |         | At start   |
| `database`   | The number of the database, 0 or more, when the url doesn't say                                                                                        |          | `0`     | At start   |
| `tlsCa`      | The certificate of the authority to trust, in PEM, such as `%file("ca.pem")%`, for a `rediss://` url                                                   |          |         | At start   |
| `keyPrefix`  | A text before every key, such as `shop:`; never before a channel                                                                                       |          |         | At start   |
| `readOnly`   | Boolean: whether the connector refuses every command that writes                                                                                       |          | `false` | At start   |
| `timeout`    | Milliseconds an attempt of a command may take, 1 or more, the wait for a connection included; and connecting, when the service starts                  |          | `30000` | At start   |
| `maxItems`   | Items a step may get, in a list or an object, 1 or more                                                                                                |          | `1000`  | At start   |
| `retryCount` | How many times a command that failed in a way that is safe to repeat is tried again, 0 or more                                                         |          | `0`     | At start   |
| `retryDelay` | Milliseconds to wait before each retry, 0 or more                                                                                                      |          | `0`     | At start   |
| `verify`     | Boolean: whether it connects, signs in and sends `PING` when the service starts                                                                        |          | `true`  | At start   |

The service doesn't start with a url that isn't `redis://` or `rediss://` with a host; one with options after `?`, or a fragment; one whose path isn't the number of a database; a user or a password in the url beside `user` or `password`; a database in the url beside `database`; or a `tlsCa` without `rediss://`. With `verify`, it doesn't start either when Redis can't be reached within `timeout`, or refuses the user. Its errors never show the url, which can hold a password.

A [ConnectorStep](#connectorstep)'s `options`:

| Field           | Value                                                                                                                         | Expression          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `command`       | One of the commands below, as Redis names it. Required                                                                        | —                   |
| `key`           | The key: a text, as `"popular"`, or a list of parts, as `["cart", {{ params.customer }}]`, which the connector joins with `:` | Each part of a list |
| `channel`       | The channel of `PUBLISH`, written as a key is, without `keyPrefix`                                                            | Each part of a list |
| `value`         | A value, as `format` writes it                                                                                                | Per step            |
| `values`        | A list of values, at least one                                                                                                | Per step            |
| `field`         | The name of a field of a hash, a text or a number                                                                             | Per step            |
| `fields`        | A list of the names of fields, for `HMGET` and `HDEL`; an object of fields and their values, for `HSET` and `XADD`            | Per step            |
| `members`       | The members of `ZADD`, a list of objects, each with its `value` and `score`                                                   | Per step            |
| `ttl`           | Milliseconds the key lives, a whole number, 1 or more                                                                         | Per step            |
| `condition`     | `NX`, to set a key, or add a member, only if it isn't there yet; `XX`, only if it is                                          | —                   |
| `by`            | How much to add, 1 if not given; a whole number for `INCRBY` and `HINCRBY`                                                    | Per step            |
| `count`         | How many `LPOP` and `RPOP` take, or the most `ZRANGE` gives by score, 1 or more                                               | Per step            |
| `start`, `stop` | Where `LRANGE`, `LTRIM` and `ZRANGE` start and stop, both included, counted from 0, or from the end with -1                   | Per step            |
| `min`, `max`    | The lowest and the highest score `ZRANGE` gives, both included                                                                | Per step            |
| `offset`        | How many members `ZRANGE` skips, by score, 0 if not given                                                                     | Per step            |
| `reverse`       | Boolean: whether `ZRANGE` takes the members from the highest score                                                            | —                   |
| `withScores`    | Boolean: whether `ZRANGE` gives each member with its score                                                                    | —                   |
| `maxLength`     | The entries `XADD` keeps the stream to, about, as `MAXLEN ~` does, 1 or more                                                  | Per step            |
| `format`        | `text`, the default, or `json`                                                                                                | —                   |

`options` give exactly one of `key` and `channel`, and at most one of `value`, `values`, `members`, `field` and `fields`. `tessere validate` refuses a `command`, `condition`, `reverse`, `withScores` or `format` that is an expression, with `DSL_NOT_ALLOWED`, as it does a key written as an expression, as `{{ ["cart", params.id] }}`, or as a text with one in it, as `"cart:{{ params.id }}"`; and a part of a key, written in the script, that is empty or holds `:` or `%`, with `DSL_INVALID_VALUE`. A field the command doesn't take, and one it needs that a step doesn't give, fail the step with `REDIS_INVALID_REQUEST`, before anything is sent.

The commands, what each takes besides its `key`, or `channel`, and the `value` the step stores:

| Command       | Takes                                                                              | Gives                                                                  | Writes |
| ------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------ |
| `GET`         |                                                                                    | The value, or `null`                                                   |        |
| `SET`         | `value`; `ttl`, `condition`                                                        | `true`, or `false` when `condition` isn't met                          | Yes    |
| `DEL`         |                                                                                    | `1` when the key was removed, else `0`                                 | Yes    |
| `EXISTS`      |                                                                                    | `1` when the key exists, else `0`                                      |        |
| `PEXPIRE`     | `ttl`                                                                              | `true`, or `false` when there is no key                                | Yes    |
| `PERSIST`     |                                                                                    | `true` when the key had a `ttl`, which it no longer has                | Yes    |
| `PTTL`        |                                                                                    | Milliseconds left; `-1` for a key without a `ttl`, `-2` for no key     |        |
| `INCRBY`      | `by`                                                                               | The new value                                                          | Yes    |
| `INCRBYFLOAT` | `by`                                                                               | The new value                                                          | Yes    |
| `HGET`        | `field`                                                                            | The field's value, or `null`                                           |        |
| `HMGET`       | `fields`, a list of names                                                          | Their values, in order, `null` for a field that isn't there            |        |
| `HGETALL`     |                                                                                    | An object of the fields and their values, `{}` when there is no key    |        |
| `HSET`        | `fields`, an object of names and values                                            | How many fields it added                                               | Yes    |
| `HDEL`        | `fields`, a list of names                                                          | How many fields it removed                                             | Yes    |
| `HEXISTS`     | `field`                                                                            | `true` or `false`                                                      |        |
| `HINCRBY`     | `field`; `by`                                                                      | The field's new value                                                  | Yes    |
| `HLEN`        |                                                                                    | How many fields                                                        |        |
| `LPUSH`       | `values`                                                                           | The list's length                                                      | Yes    |
| `RPUSH`       | `values`                                                                           | The list's length                                                      | Yes    |
| `LPOP`        | `count`                                                                            | The value, or `null`; with `count`, a list of up to `count`, or `null` | Yes    |
| `RPOP`        | `count`                                                                            | As `LPOP`, from the end                                                | Yes    |
| `LRANGE`      | `start`, `0`, and `stop`, `-1`, if not given                                       | The values from `start` to `stop`                                      |        |
| `LTRIM`       | `start`, `stop`, both required                                                     | `true`                                                                 | Yes    |
| `LLEN`        |                                                                                    | The list's length                                                      |        |
| `SADD`        | `values`                                                                           | How many it added                                                      | Yes    |
| `SREM`        | `values`                                                                           | How many it removed                                                    | Yes    |
| `SISMEMBER`   | `value`                                                                            | `true` or `false`                                                      |        |
| `SMEMBERS`    |                                                                                    | The members, in no order                                               |        |
| `SCARD`       |                                                                                    | How many members                                                       |        |
| `ZADD`        | `members`; `condition`                                                             | How many it added                                                      | Yes    |
| `ZINCRBY`     | `value`; `by`                                                                      | The member's new score                                                 | Yes    |
| `ZSCORE`      | `value`                                                                            | The member's score, or `null`                                          |        |
| `ZREM`        | `values`                                                                           | How many it removed                                                    | Yes    |
| `ZRANGE`      | `start` and `stop`, or `min`, `max`, `offset` and `count`; `reverse`, `withScores` | The members in order of score; with `withScores`, `{ value, score }`   |        |
| `ZCARD`       |                                                                                    | How many members                                                       |        |
| `PUBLISH`     | `value`, to its `channel`                                                          | How many subscribers received it                                       | Yes    |
| `XADD`        | `fields`, an object of names and values; `maxLength`                               | The new entry's id, such as `1764770400000-0`                          | Yes    |

- **Keys.** A text is sent as it is, after `keyPrefix`. A list is of at least one part, each a text that isn't empty, or a finite number, written as its JSON, and the connector joins them with `:`, after `keyPrefix`. In each part, `%` is written `%25` and `:` is written `%3A`, so that a part a run gives can't add a part of its own: customer `ann:orders` has the key `cart:ann%3Aorders`, never `cart:ann:orders`. A part of another kind fails the step with `REDIS_INVALID_VALUE`, naming it by its place, from 1.
- **Values.** Each is one argument of the command, never a key, an option or a command. With `format = "text"`, a value is a text, sent as it is, or a number or a boolean, sent as its JSON; anything else fails with `REDIS_INVALID_VALUE`. With `format = "json"`, a value is any JSON data, sent as its JSON. `format` applies to `value`, `values`, the members' values, the values of `fields`, and what Redis gives back: as text, or with `json` as the data the JSON is; a value Redis holds that isn't JSON fails with `REDIS_INVALID_VALUE`. It never applies to keys, names of fields, scores or the numbers of a command.
- **Numbers.** A count, a length, a counter, a time or a score is a number. A whole number beyond 2^53, which JSON can't hold exactly, and a score that isn't finite, such as `inf`, fail with `REDIS_INVALID_VALUE`; for a command that writes, the message says that Redis ran it.
- **`ZRANGE`** takes members by their place, from `start` to `stop`; or, with any of `min`, `max`, `offset` and `count`, by score, from `min` to `max`, `-inf` and `+inf` if not given, skipping `offset` and taking at most `count`. Giving `start` or `stop` with one of those fails with `REDIS_INVALID_REQUEST`. `reverse` takes them from the highest score.
- **At most `maxItems` items.** A list or an object of more fails with `REDIS_TOO_MANY_ITEMS`. `LPOP` and `RPOP`, which take what they give, refuse a `count` of more before anything is sent, and `ZRANGE` by score asks for no more than `maxItems + 1` when it gives no `count`.
- **`readOnly`** refuses every command that writes, as the table says, `PUBLISH` among them, before anything is sent, with `REDIS_READ_ONLY`.
- **One connection.** Commands go over one connection, one after another, and Redis runs each whole, so a step's command is all or nothing; two steps are two commands, and another client's can come between them. When the connection is lost, the connector connects again, after 50 milliseconds, then twice as long each time, up to 2 seconds, and writes to the system log when it lost it, at `warn`, and when it is back, at `info`.
- **Timeouts.** An attempt that hasn't been sent within `timeout`, while there is no connection, fails with `REDIS_CONNECTION`, and one behind other commands with `REDIS_TIMEOUT`; one sent without a reply within `timeout` fails with `REDIS_TIMEOUT`, and Redis may have run it.
- **Retries.** With `retryCount`, a command is tried again only when it can't have changed anything: when it wasn't sent; when Redis refused it with `LOADING`, `BUSY`, `TRYAGAIN` or `MASTERDOWN`; and, for a command that only reads, after a timeout or a lost connection. Each retry emits `call.retried`, and waits `retryDelay` first.
- **Not commands of the connector**: those that block, such as `BLPOP` and `XREAD`; `MULTI`, `EVAL` and `FUNCTION`; and those that reach every key or the server, such as `KEYS`, `SCAN`, `FLUSHALL` and `CONFIG`.

A step that fails has one of these error codes:

| Code                    | When                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REDIS_INVALID_REQUEST` | The command doesn't take a field, or needs one a step doesn't give; or a number, a `condition` or a flag isn't of its kind, such as a `ttl` of 0   |
| `REDIS_INVALID_VALUE`   | A part of a key, a field's name or a value can't be written, as an object with `format = "text"`; or a value or a number Redis gives can't be read |
| `REDIS_READ_ONLY`       | A command that writes, on a `readOnly` connector                                                                                                   |
| `REDIS_WRONG_TYPE`      | The key holds another type, such as a hash for `GET`: Redis's `WRONGTYPE`                                                                          |
| `REDIS_PERMISSION`      | The user may not run the command, or reach the key: Redis's `NOPERM`, `NOAUTH` or `WRONGPASS`                                                      |
| `REDIS_CONNECTION`      | There was no connection to Redis within `timeout`, the connection was lost before the reply, or the connector is closed                            |
| `REDIS_TIMEOUT`         | The attempt took longer than `timeout`                                                                                                             |
| `REDIS_TOO_MANY_ITEMS`  | Redis gave more than `maxItems` items, or `count` asks `LPOP` or `RPOP` for more                                                                   |
| `REDIS_ERROR`           | Anything else, such as Redis's `OOM`                                                                                                               |

The error gives the command, as `command`, and the first word of Redis's error, such as `WRONGTYPE`, as `redisError`. It never gives a key, a field or a value: every quoted text in Redis's messages, and the client's, is written `'…'` or `"…"`. A workflow can't catch a step that fails, so a key that isn't there gives `null`, `0` or `{}`, and a `SET` whose `condition` isn't met `false`.

Its events are in [RedisConnector events](#redisconnector-events).

### KafkaConnector

Sends messages to the topics of an [Apache Kafka](https://kafka.apache.org) cluster, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. A draft, described in [the proposal](proposals/kafka.md). [Manifest](../packages/components/connector-kafka/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config` holds the settings of [Connecting to Kafka](#connecting-to-kafka), of which `brokers` is required, and these:

| Attribute     | Value                                                                                                                                   | Required | Default            | Expression |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------ | ---------- |
| `clientId`    | The name it gives Kafka, which the brokers' logs and quotas use                                                                         |          | The connector's id | At start   |
| `compression` | `none`, `gzip`, `snappy`, `lz4` or `zstd`: how it compresses what it sends                                                              |          | `none`             | At start   |
| `timeout`     | Milliseconds, 1 or more, that connecting, asking Kafka about a topic, and each send may take, the client's own retries included         |          | `30000`            | At start   |
| `verify`      | Boolean: whether it connects and signs in when the service starts, so that a broker it can't reach or a password Kafka refuses stops it |          | `true`             | At start   |

A [ConnectorStep](#connectorstep)'s `options`, each of which may be an expression, evaluated each time the step runs:

| Field       | Value                                                                                                                                                                       | Required                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `topic`     | String: the topic it sends to, by its exact name                                                                                                                            | Yes                                   |
| `value`     | The message's value, written as `format` says. `null` is a message without a value, a tombstone, in every format                                                            | Exactly one of `value` and `messages` |
| `key`       | The message's key, written as `keyFormat` says. Without it, or with `null`, the message has none                                                                            |                                       |
| `headers`   | An object of names and values. A value is a text, a number or a boolean, written as its text, or a list of them, which gives the name once for each; `null` leaves it out   |                                       |
| `partition` | Integer, 0 or more: the partition to send it to, rather than the one its key gives                                                                                          |                                       |
| `format`    | `json`, `text` or `base64`: how `value` is written. Default `json`                                                                                                          |                                       |
| `keyFormat` | `json`, `text` or `base64`: how `key` is written. Default `text`                                                                                                            |                                       |
| `messages`  | A list of messages, each an object with a `value`, which is required, and its own `key`, `headers` and `partition`, written in `format` and `keyFormat` and sent to `topic` | Exactly one of `value` and `messages` |

With `messages`, the step gives no `key`, `headers` or `partition` of its own. It stores the same for one message and for several:

| Field       | Value                                                                    |
| ----------- | ------------------------------------------------------------------------ |
| `topic`     | The topic                                                                |
| `partition` | Integer: the partition Kafka wrote the first message to, or the only one |
| `offset`    | Integer: that message's offset in its partition                          |
| `messages`  | A list of `{ partition, offset }`: where each message is, in order       |

```text
KafkaConnector(shop-events)
  Config
    brokers = {{ config.kafka.brokers }}

Workflow(place-order)
  …
  Steps
    ConnectorStep(published)
      connector = @shop-events
      options
        topic = "shop.orders"
        key = {{ params.orderId }}
        value
          orderId = {{ params.orderId }}
          items = {{ params.items }}
        headers
          type = "OrderPlaced"
```

- **Formats.** `json` writes the JSON of the value: an object, a list, a text, a number or a boolean, with no `undefined` in a list and no number that isn't finite; an object's property that is `undefined` is left out, as JSON leaves it. `text` writes a text in UTF-8, and `base64` the bytes that a text in Base64 holds, for values that aren't text; both refuse anything but a text. A key, a value or a header that its format can't write fails the step with `KAFKA_INVALID_REQUEST` before anything is sent, saying where it is, such as `messages.2.key`, and never what it holds.
- **Delivery.** Kafka writes each message once, in order: the connector's producer is idempotent, and Kafka answers it once every replica that must have a message has it (`acks=all`). Within `timeout`, the client tries again by itself, which can't write a message twice. The connector never tries a step again: after `KAFKA_TIMEOUT`, whether Kafka has the message isn't known, so sending it again could write it twice (CONN-003).
- **Partitions.** A message with a key goes to the partition its key gives, as Kafka's Java client chooses it, with murmur2, so that the messages of a key stay in one partition, in order, whichever program sends them. A message without a key or a `partition` goes to any partition.
- **Topics.** The connector never has Kafka create a topic. The first send to a topic asks Kafka whether it exists, and fails at once with `KAFKA_UNKNOWN_TOPIC` when it doesn't, rather than when `timeout` runs out. A topic found isn't asked about again.
- **Several messages** are sent at once, each as a message of its own, with its own partition and offset. They aren't a transaction: if one fails, the step fails with its error, whose message says how many of the others Kafka has, and those stay written.
- **The trace.** With [telemetry](#telemetry) on, each message carries the trace of its step on, in the headers `traceparent` and `tracestate`, which take the place of a step's own headers with those names. A [KafkaListener](#kafkalistener) that reads the message continues the trace.
- **Closing.** When the service stops, the connector waits for the messages being sent, for up to `timeout`, and disconnects.

The error a step fails with has one of these codes, and, in its `kafkaError`, Kafka's name for what went wrong, such as `MSG_SIZE_TOO_LARGE`, or `_MSG_TIMED_OUT` for one that the client raised itself. Its message names the connector and the topic, never a key, a value, a header or a setting such as a password.

| Code                    | When                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `KAFKA_INVALID_REQUEST` | The `options` aren't a request it can send, such as a `value` that isn't a text with `format = "text"`. Nothing was sent |
| `KAFKA_UNKNOWN_TOPIC`   | The topic doesn't exist, or the partition doesn't                                                                        |
| `KAFKA_NOT_AUTHORIZED`  | Kafka doesn't let the connector's user write to the topic                                                                |
| `KAFKA_AUTHENTICATION`  | Kafka refused the user and password                                                                                      |
| `KAFKA_TOO_LARGE`       | A message is larger than the topic or the brokers take                                                                   |
| `KAFKA_CONNECTION`      | No broker could be reached, or TLS failed                                                                                |
| `KAFKA_TIMEOUT`         | Kafka didn't answer within `timeout`: whether it has the message isn't known                                             |
| `KAFKA_ERROR`           | Anything else                                                                                                            |

What is checked when:

| When                    | What stops it                                                                                                                                                                                                          | How it shows                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id or `brokers`; an unknown entry or field of `options`; a literal of the wrong type or out of range, such as `partition = -1`; `options` without `topic`, or with both or neither of `value` and `messages` | `DSL_` diagnostics                                                                                                                     |
| When the service starts | Settings that don't go together, or that hold what they can't, such as a broker without a port (see [Connecting to Kafka](#connecting-to-kafka))                                                                       | `Cannot build KafkaConnector 'events' at index.tess:4:3: KafkaConnector 'events': sslCa is used only with ssl = "verify"`              |
|                         | With `verify`, a broker it can't reach within `timeout`, or credentials Kafka refuses                                                                                                                                  | `Cannot build KafkaConnector 'events' at index.tess:4:3: KafkaConnector 'events' could not connect to Kafka: broker transport failure` |
| When a step runs        | `options` that its formats can't write, a topic that doesn't exist, and everything Kafka refuses                                                                                                                       | The step fails with one of the codes above                                                                                             |

Its events are in [KafkaConnector events](#kafkaconnector-events).

#### Connecting to Kafka

A [KafkaConnector](#kafkaconnector) and a [KafkaListener](#kafkalistener) take the same settings in their `Config` to find the cluster and sign in. Each may be an expression evaluated when the service starts.

| Attribute  | Value                                                                                                                                                                                              | Required | Default   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- |
| `brokers`  | The brokers to start from, each as `host:port`: a list, or one text with commas between them, as an environment variable such as `KAFKA_BROKERS` holds them. The client finds the others from them | Yes      |           |
| `ssl`      | `disable`; `require`, encrypted, without checking the brokers' certificates; or `verify`, which checks them, and that each names the host it was reached at                                        |          | `disable` |
| `sslCa`    | The certificate of the authority to trust for `verify`, in PEM, such as `%file("ca.pem")%`. Without it, the authorities Node.js trusts                                                             |          |           |
| `sslCert`  | The client's certificate, in PEM, for brokers that know their clients by certificate, with `ssl` set                                                                                               |          |           |
| `sslKey`   | The private key of `sslCert`, in PEM, without a passphrase: from a secret, `%secret(NAME)%`                                                                                                        |          |           |
| `sasl`     | `plain`, `scram-sha-256` or `scram-sha-512`: how it signs in, with `user` and `password`. Without it, it doesn't sign in                                                                           |          |           |
| `user`     | The user it signs in as                                                                                                                                                                            |          |           |
| `password` | The user's password, from a secret: `%secret(NAME)%` in [Config](#config), read as `{{ config.name }}`                                                                                             |          |           |

The service doesn't start with a broker that isn't a host and a port; an `ssl` or `sasl` it doesn't know; `sslCa` without `ssl = "verify"`, or one that isn't a certificate in PEM; `sslCert` without `sslKey`, or the other way round, or without `ssl`, or a key that isn't a private key in PEM; `sasl` without `user` and `password`, or `user` or `password` without `sasl`. `sasl = "plain"` without `ssl` sends the password as it is, and the system log says so with a warning when the service starts. A managed cluster, such as Confluent Cloud or Amazon MSK with SCRAM, usually takes `ssl = "verify"`, whose authorities Node.js already trusts, and `sasl = "plain"` or `scram-sha-512` with the key or the user it gives. Signing in with OAUTHBEARER, with Kerberos (GSSAPI) or with IAM is **not available yet**.

### AmqpConnector

Sends messages to a broker that speaks [AMQP 1.0](https://docs.oasis-open.org/amqp/core/v1.0/os/amqp-core-overview-v1.0-os.html), such as RabbitMQ 4, ActiveMQ Classic or ActiveMQ Artemis, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. A draft, described in [the proposal](proposals/amqp.md). [Manifest](../packages/components/connector-amqp/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config` holds the settings of [Connecting to an AMQP broker](#connecting-to-an-amqp-broker), of which `brokers` is required, and these:

| Attribute | Value                                                                                                                            | Required | Default | Expression |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- | ---------- |
| `timeout` | Milliseconds, 1 or more, that connecting, and each send until the broker settles each message, may take                          |          | `30000` | At start   |
| `verify`  | Boolean: whether it connects and signs in when the service starts, so that a broker it can't reach or a user it refuses stops it |          | `true`  | At start   |

A [ConnectorStep](#connectorstep)'s `options`, each of which may be an expression, evaluated each time the step runs:

| Field                                 | Value                                                                                                                                                         | Required                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `address`                             | String: where to send it, as the broker names it ([Addresses](#addresses-of-amqp-brokers))                                                                    | Yes                                   |
| `value`                               | The message's body, written as `format` says                                                                                                                  | Exactly one of `value` and `messages` |
| `format`                              | `json`, `text` or `base64`: how the body is written. Default `json`                                                                                           |                                       |
| `contentType`                         | String: the content type to give, in place of the format's                                                                                                    |                                       |
| `messageId`                           | String: its message id. A new UUID if not given                                                                                                               |                                       |
| `correlationId`, `subject`, `replyTo` | Strings: its properties of these names                                                                                                                        |                                       |
| `properties`                          | An object of its application properties: names and texts, numbers or booleans; `null` leaves one out                                                          |                                       |
| `annotations`                         | An object of its message annotations, each named `x-…`, of texts, numbers or booleans, such as Artemis's `x-opt-delivery-delay`                               |                                       |
| `durable`                             | Boolean: whether the broker keeps it on disk. Default `true`                                                                                                  |                                       |
| `priority`                            | Integer, 0 to 255: its priority                                                                                                                               |                                       |
| `ttl`                                 | Integer, milliseconds, 1 or more: how long it lives                                                                                                           |                                       |
| `messages`                            | A list of messages, each an object with a `value`, which is required, and its own `messageId`, `correlationId`, `subject` and `properties`, sent to `address` | Exactly one of `value` and `messages` |

With `messages`, the step gives no `messageId`, `correlationId`, `subject` or `properties` of its own; its `format`, `contentType`, `replyTo`, `annotations`, `durable`, `priority` and `ttl` are each message's. It stores the same for one message and for several:

| Field       | Value                                                        |
| ----------- | ------------------------------------------------------------ |
| `address`   | The address                                                  |
| `messageId` | String: the message id of the first message, or the only one |
| `messages`  | A list of `{ messageId }`: the message id of each, in order  |

```text
AmqpConnector(shop-events)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}

Workflow(place-order)
  …
  Steps
    ConnectorStep(placed)
      connector = @shop-events
      options
        address = "/exchanges/shop/order.placed"
        subject = "OrderPlaced"
        correlationId = {{ params.correlationId }}
        value
          orderId = {{ params.orderId }}
          items = {{ params.items }}
```

- **Bodies.** A body is written as one data section, which every broker hands on as it is, and RabbitMQ gives to consumers of AMQP 0-9-1 and MQTT as the message's bytes. `json` writes the JSON of the value, with the content type `application/json`: an object, a list, a text, a number, a boolean or `null`, with no `undefined` in a list and no number that isn't finite. `text` writes a text in UTF-8, as `text/plain; charset=utf-8`, and `base64` the bytes that a text in Base64 holds, as `application/octet-stream`; both refuse anything but a text. A value, a property or an annotation that can't be written fails the step with `AMQP_INVALID_REQUEST` before anything is sent, saying where it is, such as `messages.2.value`, and never what it holds.
- **Properties** are sent as AMQP types: a text as a string, a boolean as a boolean, a whole number as a long, and any other number as a double. A JMS consumer reads them as `String`, `Boolean`, `Long` and `Double`.
- **Delivery.** A step completes once the broker has accepted each message: on RabbitMQ, once every queue it was routed to has it. The connector never sends a message again (CONN-003): after `AMQP_TIMEOUT`, or a connection lost before the broker settled a message, whether the broker has it isn't known, so a consumer that must not handle it twice tells it by its `messageId`.
- **Outcomes.** A message the broker rejects, as RabbitMQ rejects one for a full queue, fails the step with `AMQP_REJECTED`, and the broker's reason. One it releases, as RabbitMQ releases a message that no queue is bound for, fails it with `AMQP_RELEASED`: nobody would get it.
- **Links.** The connector sends to each address on a link of its own, attached when a step first sends there, and keeps the links of up to 100 addresses: the one used longest ago is closed when another is needed. An address the broker refuses to attach, such as RabbitMQ's exchange that doesn't exist, fails the step with `AMQP_NOT_FOUND`.
- **Several messages** are sent on the link at once. They aren't a transaction: if the broker refuses one, the step fails with its error, whose message says how many of the others the broker accepted, and those stay sent.
- **The trace.** With [telemetry](#telemetry) on, each message carries the trace of its step on, in its application properties `traceparent` and `tracestate`, which take the place of a step's own properties of those names. An [AmqpListener](#amqplistener) that reads the message continues the trace.
- **The connection** is kept, and made again when it is lost, as for a listener ([Connecting to an AMQP broker](#connecting-to-an-amqp-broker)). When the service stops, the connector waits for the outcomes of what it is sending, for up to `timeout`, and closes it.

The error a step fails with has one of these codes, and, in its `condition`, AMQP's name for what went wrong when the broker gave one, such as `amqp:not-found`. Its message names the connector and the address, never a body, a property or a setting such as a password.

| Code                   | When                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `AMQP_INVALID_REQUEST` | The `options` aren't a request it can send, such as a `value` that isn't a text with `format = "text"`. Nothing was sent |
| `AMQP_NOT_FOUND`       | The address doesn't exist, as RabbitMQ's exchange or queue that doesn't                                                  |
| `AMQP_NOT_AUTHORIZED`  | The broker doesn't let the connector's user send there                                                                   |
| `AMQP_AUTHENTICATION`  | The broker refused the user and password                                                                                 |
| `AMQP_REJECTED`        | The broker rejected the message, such as for a full queue                                                                |
| `AMQP_RELEASED`        | The broker didn't take the message: it routed it to no queue                                                             |
| `AMQP_TOO_LARGE`       | The message is larger than the link takes                                                                                |
| `AMQP_CONNECTION`      | No broker could be reached, TLS failed, or the connection was lost before the outcome came                               |
| `AMQP_TIMEOUT`         | The broker didn't settle the message within `timeout`: whether it has it isn't known                                     |
| `AMQP_ERROR`           | Anything else                                                                                                            |

What is checked when:

| When                    | What stops it                                                                                                                                                                                                            | How it shows                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `tessere validate`      | A missing id or `brokers`; an unknown entry or field of `options`; a literal of the wrong type or out of range, such as `priority = 300`; `options` without `address`, or with both or neither of `value` and `messages` | `DSL_` diagnostics                                                                                                             |
| When the service starts | Settings that don't go together, or that hold what they can't ([Connecting to an AMQP broker](#connecting-to-an-amqp-broker))                                                                                            | `Cannot build AmqpConnector 'events' at index.tess:4:3: AmqpConnector 'events': sslCa is used only with ssl = "verify"`        |
|                         | With `verify`, no broker it can reach within `timeout`, or a user the broker refuses                                                                                                                                     | `Cannot build AmqpConnector 'events' at index.tess:4:3: AmqpConnector 'events' could not connect to the broker rabbit:5672: …` |
| When a step runs        | `options` that can't be written, an address the broker refuses, and every message it doesn't accept                                                                                                                      | The step fails with one of the codes above                                                                                     |

Its events are in [AmqpConnector events](#amqpconnector-events).

#### Connecting to an AMQP broker

An [AmqpConnector](#amqpconnector) and an [AmqpListener](#amqplistener) take the same settings in their `Config` to find the broker and sign in. Each may be an expression evaluated when the service starts.

| Attribute  | Value                                                                                                                                                                                                                             | Required | Default                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------- |
| `brokers`  | The brokers, each as `host:port`: a list, or one text with commas between them. A broker without a port is at 5672, or 5671 with `ssl`. The connection goes to the first it can reach, in turn, and to the next when it loses one | Yes      |                                          |
| `ssl`      | `disable`; `require`, encrypted, without checking the broker's certificate; or `verify`, which checks it, and that it names the host it was reached at                                                                            |          | `disable`                                |
| `sslCa`    | The certificate of the authority to trust for `verify`, in PEM, such as `%file("ca.pem")%`. Without it, the authorities Node.js trusts                                                                                            |          |                                          |
| `sslCert`  | The client's certificate, in PEM, for brokers that know their clients by certificate, with `ssl` set                                                                                                                              |          |                                          |
| `sslKey`   | The private key of `sslCert`, in PEM, without a passphrase: from a secret, `%secret(NAME)%`                                                                                                                                       |          |                                          |
| `sasl`     | `plain`, with `user` and `password`; `anonymous`; or `external`, which signs in by the client's certificate                                                                                                                       |          | `plain` with `user`, `anonymous` without |
| `user`     | The user it signs in as                                                                                                                                                                                                           |          |                                          |
| `password` | The user's password, from a secret: `%secret(NAME)%` in [Config](#config), read as `{{ config.name }}`                                                                                                                            |          |                                          |
| `vhost`    | RabbitMQ's virtual host, which the connection names in its open frame as `vhost:<name>`. Without it, the broker's default                                                                                                         |          |                                          |

The service doesn't start with a broker that isn't a host, with a port if it has one; an `ssl` or `sasl` it doesn't know; `sslCa` without `ssl = "verify"`, or one that isn't a certificate in PEM; `sslCert` without `sslKey`, or the other way round, or without `ssl`, or a key that isn't a private key in PEM; `plain` without `user` and `password`; `user` or `password` with `anonymous` or `external`; or `external` without `sslCert` and `sslKey`. `sasl = "plain"` without `ssl` sends the password as it is, and the system log says so with a warning when the service starts.

- **SASL is always used**, since RabbitMQ refuses a connection without it: `anonymous` is SASL's `ANONYMOUS`. RabbitMQ refuses its `guest` user from anywhere but its own host, so a service connects as a user of its own.
- **OAuth 2.0** tokens, which RabbitMQ takes as the password of `plain`, work as passwords. SCRAM and Kerberos (GSSAPI) are **not available yet**.
- **A lost connection** is made again, after a delay that grows to a minute. The system log says when it is lost and when it is back, each problem at most once a minute.
- **The container id** of each connection is `tessere-<id>-<random>`, with the component's id, which the brokers' management pages show.

A listener's or a connector's connection writes these records to the system log, with `listener` or `connector`, its id, and `broker`, the broker it is connected to, as `host:port`. Each warning is written at most once a minute for one error.

| Level  | Message                                                           | When                                                           |
| ------ | ----------------------------------------------------------------- | -------------------------------------------------------------- |
| `warn` | `The connection to the AMQP broker was lost, and is opened again` | The connection was lost. `error` says why, if the client knows |
| `warn` | `The AMQP broker closed the connection, which is opened again`    | The broker closed the connection with an error, in `error`     |
| `warn` | `The AMQP broker broke the protocol`                              | The broker sent what AMQP doesn't allow, in `error`            |
| `warn` | `The AMQP connection failed`                                      | The client failed in another way, in `error`                   |
| `info` | `The connection to the AMQP broker was restored`                  | The connection is back, to the same broker or another          |

#### Addresses of AMQP brokers

What an address means is the broker's, so a script names addresses as its broker does, and the components send them as they are given:

| Broker           | A listener reads                       | A connector sends to                                                                                                   |
| ---------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| RabbitMQ 4       | `/queues/<queue>`, which must exist    | `/exchanges/<exchange>/<routing key>`, `/exchanges/<exchange>`, or `/queues/<queue>`. The exchange or queue must exist |
| ActiveMQ Classic | `queue://<queue>`, or the queue's name | `queue://<queue>` or `topic://<topic>`. Destinations are created as they are used                                      |
| ActiveMQ Artemis | The address's name, such as `orders`   | The address's name. Addresses and queues are created as they are used, where its address settings allow                |

RabbitMQ needs its names percent-encoded in an address: the routing key `order/123` is `/exchanges/shop/order%2F123`. An address can come from [Config](#config), as `address = {{ config.amqp.orders }}`, so that one script runs on more than one broker.

### GrpcConnector

Calls the unary methods of one service of a [gRPC](https://grpc.io) server, as its `.proto` files declare them, for the [ConnectorSteps](#connectorstep) that refer to it. It takes an id. A draft, described in [the proposal](proposals/grpc.md). [Manifest](../packages/components/connector-grpc/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute        | Value                                                                                                                                                                             | Required | Default   | Expression |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ---------- |
| `address`        | String: the server, as `host:port`, or any target gRPC takes, such as `dns:///stock.internal:443`                                                                                 | Yes      |           | At start   |
| `proto`          | The text of the service's `.proto` file, read with `%file("stock.proto")%`, or a list of them, for a file that imports others ([Messages of gRPC calls](#messages-of-grpc-calls)) | Yes      |           | —          |
| `service`        | String: the service it calls, with its package, such as `stock.v1.Inventory`                                                                                                      | Yes      |           | At start   |
| `tls`            | Boolean: whether it connects with TLS, checking the server's certificate                                                                                                          |          | `true`    | At start   |
| `tlsCa`          | The certificate of the authority to trust, in PEM. Without it, the authorities Node.js trusts                                                                                     |          |           | At start   |
| `tlsCert`        | The client's certificate, in PEM, with `tlsKey`, for a server that asks for one                                                                                                   |          |           | At start   |
| `tlsKey`         | The private key of `tlsCert`, in PEM, from a secret: `%secret(NAME)%`                                                                                                             |          |           | At start   |
| `serverName`     | String: the name the server's certificate must hold, in place of the address's host, and the authority each call names                                                            |          |           | At start   |
| `metadata`       | An object: metadata for every call, by name ([Metadata of gRPC calls](#metadata-of-grpc-calls)), such as `authorization = {{ "Bearer " + config.stock.token }}`                   |          |           | At start   |
| `timeout`        | Integer, milliseconds, 1 or more: each call's deadline, which the server sees too                                                                                                 |          | `30000`   | At start   |
| `retryCount`     | Integer, 0 or more: how many times a call that ended `UNAVAILABLE` is tried again, of a method that is safe to repeat (below)                                                     |          | `2`       | At start   |
| `retryDelay`     | Integer, milliseconds, 0 or more, before the first retry; each retry after it waits twice as long as the one before                                                               |          | `200`     | At start   |
| `maxMessageSize` | Integer, bytes, 1 or more: the largest response message it takes                                                                                                                  |          | `4194304` | At start   |
| `verify`         | Boolean: whether it connects when the service starts, so that a server it can't reach within `timeout` stops it. Without it, the first call connects                              |          | `false`   | At start   |

A [ConnectorStep](#connectorstep)'s `options`, each of which may be an expression, evaluated each time the step runs:

| Field      | Value                                                                                                                                   | Required |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `method`   | String: the name of a unary method of the connector's service, such as `GetStock`                                                       | Yes      |
| `body`     | The request message, by the JSON names of its fields ([Messages of gRPC calls](#messages-of-grpc-calls)). Without it, the empty message |          |
| `metadata` | An object: metadata for this call, whose names replace the connector's                                                                  |          |
| `timeout`  | Integer, milliseconds, 1 or more: this call's deadline, in place of the connector's                                                     |          |

It stores the server's answer, whatever its status:

| Field      | Value                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `code`     | The status the call ended with, such as `"OK"` or `"NOT_FOUND"` ([Status codes of gRPC](#status-codes-of-grpc))       |
| `message`  | The status's message, as the server gave it with a status other than `OK`. `""` with `OK`                             |
| `body`     | With `OK`, the response message, by the JSON names of its fields. `null` with any other status                        |
| `metadata` | The response's headers and trailers, together, by lower-case name ([Metadata of gRPC calls](#metadata-of-grpc-calls)) |

```text
GrpcConnector(stock)
  Config
    address = {{ config.stock.address }}
    proto = %file("stock.proto")%
    service = "stock.v1.Inventory"
    metadata
      authorization = {{ "Bearer " + config.stock.token }}

Workflow(stock-level)
  …
  Steps
    ConnectorStep(stock)
      connector = @stock
      options
        method = "GetStock"
        body
          sku = {{ params.sku }}
        timeout = 2000
```

- **The request** is checked against the method's request type before anything is sent: a field the type doesn't have, or a value of the wrong kind, fails the step with `GRPC_INVALID_REQUEST`, naming each problem by its path, such as `body.items[0].quantity`, and never the value. So does a method the service doesn't have, whose error lists those it has, and a streaming method.
- **A status other than `OK`**, such as `NOT_FOUND`, is the server's answer, as an HTTP response with status 404 is, and doesn't fail the step: the step stores it, with `body = null`, so that the workflow decides what it means, with a [condition](#conditions-on-steps) on `state.stock.code`, or in its `Result`'s `resolver` (CONN-009).
- **No answer.** A call that ends `UNAVAILABLE`, when the server can't be reached or the connection drops, `DEADLINE_EXCEEDED`, when its deadline passes, or `CANCELLED`, when the service stops while it's going, got no answer, and fails the step with `GRPC_` and the status's name, and a message that names the connector and the method, with the status's message. The error holds the status's name as `status` too. A server that answers with one of these statuses itself is taken the same way.
- **Retries.** A call that ends `UNAVAILABLE`, which says that the server didn't take it, is tried again, up to `retryCount` times, but only of a method that the `.proto` marks safe to repeat, with `option idempotency_level = IDEMPOTENT` or `NO_SIDE_EFFECTS`. No other status is tried again, and no call of another method, since whether the server did what it asked isn't known. Each attempt has its own deadline.
- **The trace.** With [telemetry](#telemetry) on, each call carries the trace of its step on, in its metadata `traceparent` and `tracestate`, which take the place of any that the step or the connector gives. A [GrpcListener](#grpclistener) that serves the call continues the trace.
- **The channel** connects when the first call needs it, or when the service starts, with `verify`, and again when it is lost. When the service stops, the connector closes it, and the calls still going fail with `GRPC_CANCELLED`.
- **TLS** is on unless `tls = false`, with the server's certificate checked against `tlsCa`, or the authorities Node.js trusts, and against the address's host, or `serverName`. Without it, metadata travel unencrypted: a connector with `metadata` of its own, often a credential, and `tls = false` says so with a warning in the system log when the service starts.
- **Streaming methods** are not available yet: a step that names one fails with `GRPC_INVALID_REQUEST`.

The error a step fails with has one of these codes. Its message names the connector and the method, never a message, metadata or a setting such as a token.

| Code                     | When                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `GRPC_INVALID_REQUEST`   | The `options` aren't a call it can make, such as a `body` that doesn't fit the method's request type. Nothing was sent |
| `GRPC_UNAVAILABLE`       | The server couldn't be reached, or the connection dropped, after the retries there are                                 |
| `GRPC_DEADLINE_EXCEEDED` | The call's deadline passed                                                                                             |
| `GRPC_CANCELLED`         | The service stopped while the call was going                                                                           |
| `GRPC_INVALID_RESPONSE`  | The response isn't a message of the method's response type                                                             |
| `GRPC_UNKNOWN`           | Anything else                                                                                                          |

What is checked when:

| When                    | What stops it                                                                                                                                                                                                   | How it shows                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id, `address`, `proto` or `service`; an expression in `proto`; an unknown entry or field of `options`; a literal of the wrong type or out of range, such as `timeout = 0`; `options` without `method` | `DSL_` diagnostics                                                                                                                                                        |
| When the service starts | `.proto` files that can't be read, or that don't declare `service`; metadata that can't be sent; TLS settings that don't go together                                                                            | `Cannot build GrpcConnector 'stock' at index.tess:4:3: GrpcConnector 'stock': the .proto files declare no service 'stock.v1.Inventry'. They declare 'stock.v1.Inventory'` |
|                         | With `verify`, a server it can't reach within `timeout`                                                                                                                                                         | `Cannot build GrpcConnector 'stock' at index.tess:4:3: GrpcConnector 'stock' can't connect to stock.internal:443 within 30000 ms: …`                                      |
| When a step runs        | `options` that can't be sent, a method the service doesn't have, and a call that gets no answer                                                                                                                 | The step fails with one of the codes above                                                                                                                                |

Its events are in [GrpcConnector events](#grpcconnector-events).

#### Messages of gRPC calls

A [GrpcListener](#grpclistener) and a [GrpcConnector](#grpcconnector) read their services from `.proto` files, which `proto` holds as text, as `%file("orders.proto")%` reads one, and never as an expression, so that they are the same on every start. A file that imports others takes them all, as a list: `proto = [%file("orders.proto")%, %file("common.proto")%]`. An `import` finds what it imports by the types it names, not by the file's name, so the files' names don't matter. Protocol Buffers' own files, such as `google/protobuf/timestamp.proto`, are always there.

A message is a value of the script, as [Protocol Buffers' JSON mapping for proto3](https://protobuf.dev/programming-guides/json/) has it: what a listener's `request` holds and a responder's `body` gives, and what a connector's step sends as `body` and stores as `body`.

| Field                                              | Value                                                                                                                                                                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A message                                          | An object, by the JSON names of its fields: their `json_name`, or their names in lower camel case, such as `customerId` for `customer_id`. Writing takes the names as the `.proto` writes them too |
| `string`, `bool`                                   | A text, a boolean                                                                                                                                                                                  |
| `int32`, `uint32`, `sint32`, `fixed32`, `sfixed32` | A number                                                                                                                                                                                           |
| `int64`, `uint64`, `sint64`, `fixed64`, `sfixed64` | A text of its digits, such as `"650"`, so that none loses its precision: `Number(…)` reads one that is small enough. Written from such a text, or from a number that is a safe integer             |
| `float`, `double`                                  | A number, or `"NaN"`, `"Infinity"` or `"-Infinity"`. Written from a text of a number too                                                                                                           |
| `bytes`                                            | A text in Base64                                                                                                                                                                                   |
| An enum                                            | The name of its value, such as `"NL"`. A number that names none of its values is read as the number                                                                                                |
| `repeated`                                         | A list                                                                                                                                                                                             |
| `map<…>`                                           | An object, whose keys are texts, also those of integers and booleans                                                                                                                               |
| `google.protobuf.Timestamp`                        | A time in RFC 3339, such as `"2026-12-02T10:00:00Z"`                                                                                                                                               |
| `google.protobuf.Duration`                         | Seconds, such as `"1.5s"`                                                                                                                                                                          |
| `google.protobuf.Struct`, `Value`, `ListValue`     | An object, any value, a list                                                                                                                                                                       |
| A wrapper, such as `google.protobuf.StringValue`   | The value it wraps, or `null`                                                                                                                                                                      |
| `google.protobuf.Empty`                            | `{}`                                                                                                                                                                                               |
| `google.protobuf.FieldMask`                        | Its paths in lower camel case, with commas between them                                                                                                                                            |
| `google.protobuf.Any`                              | `{ typeUrl, value }`, its value in Base64                                                                                                                                                          |

- **Reading gives every field**: one that wasn't set as its default, `0`, `""`, `false`, its enum's first value, `[]` or `{}`, and a message that wasn't set as `null`. A field of a `oneof`, or one marked `optional`, is there only when it was set, and a `oneof` gives the JSON name of its field that is set under its own name, such as `payment: "card"`, which writing takes too.
- **Writing is strict.** A field the type doesn't have, a value of the wrong kind, an integer out of its type's range, bytes that aren't Base64, a name that isn't one of the enum's, two fields of one `oneof`, and `null` in a list or as a map's value are refused, each problem with its path, such as `body.items[0].quantity`, and what it is, such as `a text`, never the value. `null` leaves a field unset; `undefined` and `null` as the whole message give the empty message.

#### Metadata of gRPC calls

Metadata are a call's headers: names and values that a client sends with its request, and a server with its response. A [GrpcListener](#grpclistener) reads a call's as `metadata`, and a [GrpcConnector](#grpcconnector) stores a response's as `metadata`, by lower-case name: a text, or a list of texts for a name given more than once. A name that ends in `-bin` holds bytes, in Base64. gRPC's own, whose names start with `grpc-`, and HTTP/2's, such as `content-type`, `te`, `user-agent` and `host`, are left out.

Metadata to send, a connector's, a step's or a responder's, are an object of names and values. A name is letters, digits, `-`, `_` and `.`, and is sent in lower case; gRPC's own, whose names start with `grpc-`, and HTTP/2's, such as `content-type` and `te`, are refused, since gRPC sets them. A value is a text, or a list of texts, in printable ASCII; under a name that ends in `-bin`, bytes in Base64. `null` and `undefined` leave the name out.

#### Status codes of gRPC

A gRPC call ends with a status: `OK`, or one of sixteen that say what went wrong. A [GrpcListener](#grpclistener)'s responder answers with one, by name, as its `code`, and a [GrpcConnector](#grpcconnector)'s step stores the one its call ended with, as `code`, or fails with `GRPC_` and its name for `CANCELLED`, `DEADLINE_EXCEEDED` and `UNAVAILABLE`, which mean that the call got no answer.

| Number | Name                  | Means                                                                                   |
| ------ | --------------------- | --------------------------------------------------------------------------------------- |
| 0      | `OK`                  | The call succeeded                                                                      |
| 1      | `CANCELLED`           | The caller cancelled it                                                                 |
| 2      | `UNKNOWN`             | An error that no other status says                                                      |
| 3      | `INVALID_ARGUMENT`    | The request is wrong, whatever the state of the system                                  |
| 4      | `DEADLINE_EXCEEDED`   | Its deadline passed before it ended                                                     |
| 5      | `NOT_FOUND`           | What it asks for doesn't exist                                                          |
| 6      | `ALREADY_EXISTS`      | What it would create exists                                                             |
| 7      | `PERMISSION_DENIED`   | The caller may not do it                                                                |
| 8      | `RESOURCE_EXHAUSTED`  | A quota or a limit is used up, such as the size of a message                            |
| 9      | `FAILED_PRECONDITION` | The system isn't in the state the call needs, such as a product out of stock            |
| 10     | `ABORTED`             | A conflict, such as with another call, stopped it: it can be tried again from the start |
| 11     | `OUT_OF_RANGE`        | It asks for something past an end, such as a page after the last                        |
| 12     | `UNIMPLEMENTED`       | The server doesn't serve the method                                                     |
| 13     | `INTERNAL`            | The server failed                                                                       |
| 14     | `UNAVAILABLE`         | The server can't take the call now: it can be tried again                               |
| 15     | `DATA_LOSS`           | Data was lost or corrupted                                                              |
| 16     | `UNAUTHENTICATED`     | The caller didn't say who it is, in a way the server takes                              |

`UNKNOWN`, `DEADLINE_EXCEEDED`, `UNIMPLEMENTED`, `INTERNAL`, `UNAVAILABLE` and `DATA_LOSS` are the server's errors, as OpenTelemetry counts them, and fail the listener's span; the others are the caller's to handle.

### GraphqlConnector

Sends queries and mutations to a [GraphQL](https://graphql.org) API, as [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/draft/) says, for the [ConnectorSteps](#connectorstep) that refer to it, and checks them against the API's schema, when it has it. It takes an id. A draft, described in [the proposal](proposals/graphql.md). [Manifest](../packages/components/connector-graphql/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry     | Holds                                                                          | Required |
| --------- | ------------------------------------------------------------------------------ | -------- |
| `Config`  | The connector's settings, below                                                | Yes      |
| `Queries` | [Query](#queries-of-a-graphqlconnector) blocks: the documents steps send by id |          |

`Config`:

| Attribute    | Value                                                                                                                                                                                           | Required | Default | Expression |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- | ---------- |
| `endpoint`   | String: the API's URL, `http` or `https`, such as `https://api.example.com/graphql`, to which every call is sent                                                                                | Yes      |         | At start   |
| `schema`     | The API's schema, in GraphQL's schema language, read with `%file("catalog.graphql")%`, or a list of them, for a schema in several files. Without it, documents and variables are sent unchecked |          |         | —          |
| `headers`    | An object: headers for every call, by name, such as `authorization = {{ "Bearer " + config.catalog.token }}`                                                                                    |          |         | At start   |
| `timeout`    | Integer, milliseconds, 1 or more: how long each attempt may take                                                                                                                                |          | `30000` | At start   |
| `retryCount` | Integer, 0 or more: how many times a query whose attempt failed is tried again. A mutation never is (below)                                                                                     |          | `0`     | At start   |
| `retryDelay` | Integer, milliseconds, 0 or more: how long to wait before each retry                                                                                                                            |          | `0`     | At start   |

A [ConnectorStep](#connectorstep)'s `options`:

| Field           | Value                                                                                                         | Required       | Expression |
| --------------- | ------------------------------------------------------------------------------------------------------------- | -------------- | ---------- |
| `query`         | One of the connector's queries, as `query = @product`                                                         | One of the two | —          |
| `document`      | String: a document of the step's own, a query or a mutation, for one that isn't among the connector's queries | One of the two | —          |
| `operationName` | String: the operation to send, of a document of several                                                       |                | —          |
| `variables`     | An object: the values of the operation's variables, by name, such as `sku = {{ params.sku }}` below it        |                | Per step   |
| `headers`       | An object: headers for this call, which replace the connector's of the same names                             |                | Per step   |

It stores the API's response, whatever it holds:

| Field        | Value                                                                                                                                                           |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`     | The HTTP status, such as `200`, `294` for a response with errors, or `422` for a request the API refused                                                        |
| `headers`    | The response's headers, by lower-case name, as an [HttpConnector](#httpconnector) gives them                                                                    |
| `data`       | The response's data, as the operation selects it. `null` when it has none                                                                                       |
| `errors`     | The response's errors, each with its `message`, and the `path`, `locations` and `extensions` the API gives it, such as `extensions.code`. `[]` when it has none |
| `extensions` | The response's extensions. `{}` when it has none                                                                                                                |

```text
GraphqlConnector(catalog)
  Config
    endpoint = {{ config.catalog.url }}
    schema = %file("catalog.graphql")%
    headers
      authorization = {{ "Bearer " + config.catalog.token }}

  Queries
    Query(product)
      document = %file("queries/product.graphql")%

Workflow(show-product)
  …
  Steps
    ConnectorStep(product)
      connector = @catalog
      options
        query = @product
        variables
          sku = {{ params.sku }}
```

- **The call** is one `POST` to the `endpoint`, with the body `{ "query", "operationName", "variables" }`, leaving out what the step doesn't give, and the headers `Content-Type: application/json` and `Accept: application/graphql-response+json, application/json;q=0.9`, beside the connector's and the step's own. It reads a response of either media type.
- **Errors are an answer.** A response with `errors`, such as one with a field that failed, or one the API refused with `422`, doesn't fail the step: the step stores it, so that the workflow decides what it means, with a [condition](#conditions-on-steps) on `state.product.errors.length`, an [AssertStep](#assertstep), or in its `Result`'s `resolver` (CONN-009). A field that failed is `null` in `data`, and its error says why, often with a code of the API's, in `extensions.code`.
- **Checks.** The connector's queries are checked against the `schema` when the service starts, and a step's own `document` the first time it is sent. Each call's variables are checked against those of its operation: one that is missing, `null` where it can't be, or of the wrong kind fails the step with `GRAPHQL_INVALID_REQUEST`, naming where it is, never its value, and nothing is sent. Without a `schema`, a document is only parsed, and the API checks the rest.
- **Retries.** An attempt that fails, because it timed out or couldn't connect, is tried again, up to `retryCount` times, `retryDelay` milliseconds apart, but only of a query, which only reads, and so is safe to repeat, though it is sent with `POST`. A mutation is never tried again, since it may have run before its attempt failed. Nor is a response, whatever it holds.
- **The trace.** With [telemetry](#telemetry) on, each call carries the trace of its step on, in its headers `traceparent` and `tracestate`, as an HttpConnector's does. A [GraphqlListener](#graphqllistener) that serves it continues the trace.
- **Subscriptions** are not available: a step that sends one fails with `GRAPHQL_INVALID_REQUEST`. Nor are uploads of files.

The error a step fails with has one of these codes. Its message names the connector, and the query or the operation, never a variable's value or a header.

| Code                       | When                                                                                                                                                                                                                                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GRAPHQL_INVALID_REQUEST`  | The `options` aren't a request it can send, and nothing was sent: a document that can't be parsed, or doesn't match the schema; an `operationName` the document doesn't have, or none for a document of several; a subscription; or variables that don't fit, or can't be written as JSON. Its `problems` say what is wrong |
| `GRAPHQL_CALL_FAILED`      | The call got no response, after its attempts: the API couldn't be reached, the connection dropped, or the call timed out                                                                                                                                                                                                    |
| `GRAPHQL_INVALID_RESPONSE` | The response isn't GraphQL's, such as a proxy's page, an empty body, or JSON that can't be parsed                                                                                                                                                                                                                           |

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                 | How it shows                                                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id or `endpoint`; an expression in `schema`, or in a query's or a step's `document`; an unknown entry or field of `options`; both or neither of `query` and `document`; a `query` that isn't one of the connector's | `DSL_` diagnostics                                                                                                                                                                            |
| When the service starts | An `endpoint` that isn't an HTTP URL; a `schema` that can't be read; a query that can't be parsed, or doesn't match the schema                                                                                                | `Cannot build GraphqlConnector 'catalog' at index.tess:4:3: GraphqlConnector 'catalog': the query 'product' doesn't match the schema: line 1: Cannot query field "colour" on type "Product".` |
| When a step runs        | A request that can't be sent, a call that gets no response, and a response that isn't GraphQL's                                                                                                                               | The step fails with one of the codes above                                                                                                                                                    |

Its events are in [GraphqlConnector events](#graphqlconnector-events).

#### Queries of a GraphqlConnector

A document that the [ConnectorSteps](#connectorstep) of its GraphqlConnector send by its id, as `query = @product`. It goes in the connector's `Queries`, and takes an id, unique among the connector's queries.

| Attribute     | Value                                                                                                                                                       | Required | Expression |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                                                                                                      |          | —          |
| `document`    | The document, a query or a mutation, or several, of which a step names one with `operationName`: a string, or a file of the project read with `%file(...)%` | Yes      | —          |

A document that can't be parsed, or that doesn't match the connector's `schema`, stops the service from starting, naming the query and the line of each problem, so that a field the API doesn't have is found before any step sends it.

### SoapConnector

Calls the operations of one endpoint of a SOAP service, as its WSDL declares them, in SOAP 1.1 or 1.2, for the [ConnectorSteps](#connectorstep) that refer to it, such as a service of WCF, JAX-WS or SAP. It takes an id. A draft, described in [the proposal](proposals/soap.md). [Manifest](../packages/components/connector-soap/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                           | Required |
| -------- | ------------------------------- | -------- |
| `Config` | The connector's settings, below | Yes      |

`Config`:

| Attribute                  | Value                                                                                                                                                          | Required | Default    | Expression |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- | ---------- |
| `wsdl`                     | The text of the WSDL, read with `%file("crm.wsdl")%`, or a list of it and the WSDLs and schemas it imports ([Messages of SOAP calls](#messages-of-soap-calls)) | Yes      |            | —          |
| `service`                  | String: the WSDL's service, by name, when it has more than one                                                                                                 |          |            | At start   |
| `endpoint`                 | String: the service's port to call, by name, when it has more than one of SOAP over HTTP. Its binding says the version                                         |          |            | At start   |
| `address`                  | String: the URL to call, `http:` or `https:`, in place of the endpoint's `soap:address`                                                                        |          |            | At start   |
| `headers`                  | An object: SOAP header blocks for every call, by local name ([Headers and security of SOAP calls](#headers-and-security-of-soap-calls))                        |          |            | At start   |
| `httpHeaders`              | An object of texts: HTTP headers for every call, by name                                                                                                       |          |            | At start   |
| `security.usernameToken`   | WS-Security's username token on every call: `username`, `password`, from a secret, and `passwordType`, `text` or `digest`                                      |          | `text`     | At start   |
| `security.timestamp`       | WS-Security's timestamp on every call, with `ttl`, milliseconds until it expires                                                                               |          | `300000`   | At start   |
| `auth`                     | HTTP authentication: `type`, `basic` for now, `username` and `password`, from a secret                                                                         |          |            | At start   |
| `addressing`               | Boolean: whether each call carries WS-Addressing's headers, as WCF's `wsHttpBinding` needs                                                                     |          | `false`    | At start   |
| `tlsCa`                    | The certificate of the authority to trust, in PEM. Without it, the authorities Node.js trusts                                                                  |          |            | At start   |
| `tlsCert`, `tlsKey`        | The client's certificate and its private key, in PEM, the key from a secret, for a server that asks for one                                                    |          |            | At start   |
| `serverName`               | String: the name the server's certificate must hold, in place of the address's host                                                                            |          |            | At start   |
| `timeout`                  | Integer, milliseconds, 1 or more: how long each call may take                                                                                                  |          | `30000`    | At start   |
| `retryCount`, `retryDelay` | Integers, 0 or more: how many times a call that got no answer is tried again (below), after `retryDelay` milliseconds, doubled for each retry after the first  |          | `2`, `200` | At start   |
| `idempotent`               | A list of the names of the operations safe to call again, which WSDL 1.1 doesn't say                                                                           |          | `[]`       | At start   |
| `maxBodySize`              | Integer, bytes, 1 or more: the largest answer it reads                                                                                                         |          | 16 MiB     | At start   |
| `maxDepth`                 | Integer, 1 or more: how deep an answer may nest elements                                                                                                       |          | `64`       | At start   |

A [ConnectorStep](#connectorstep)'s `options`, each of which may be an expression, evaluated each time the step runs:

| Field         | Value                                                                                                                                      | Required |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `operation`   | String: the name of an operation of the connector's endpoint, such as `GetCustomer`                                                        | Yes      |
| `body`        | The request message, by the local names of its elements ([Messages of SOAP calls](#messages-of-soap-calls)). Without it, the empty message |          |
| `headers`     | An object: SOAP header blocks for this call, which replace the connector's of the same names                                               |          |
| `httpHeaders` | An object of texts: HTTP headers for this call, which replace the connector's of the same names                                            |          |
| `timeout`     | Integer, milliseconds, 1 or more: how long this call may take, in place of the connector's                                                 |          |

It stores the server's answer, whatever it is:

| Field         | Value                                                                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `status`      | The HTTP status, such as `200`, or `500` with a fault                                                                                                        |
| `httpHeaders` | The answer's HTTP headers, by lower-case name                                                                                                                |
| `headers`     | The answer's SOAP header blocks, by local name, or `null` for an answer without an envelope                                                                  |
| `body`        | The response message, by the local names of its elements, or `null` with a fault, for a one-way operation, or for an answer without an envelope              |
| `fault`       | `null`, or the fault the server answered with: `name`, `code`, `subcodes`, `reason`, `lang`, `role`, `node` and `detail` ([Faults of SOAP](#faults-of-soap)) |

```text
SoapConnector(crm)
  Config
    wsdl = %file("crm.wsdl")%
    endpoint = "CustomerServiceSoap12"
    address = {{ config.crm.address }}
    security
      usernameToken
        username = {{ config.crm.user }}
        password = {{ config.crm.password }}
        passwordType = "digest"
    idempotent = ["GetCustomer"]

Workflow(customer)
  …
  Steps
    ConnectorStep(customer)
      connector = @crm
      options
        operation = "GetCustomer"
        body
          customerId = {{ params.customerId }}
```

- **The request** is checked against the operation's input, and its header blocks against those the binding declares, before anything is sent: a key its type doesn't have, a value of the wrong kind, or a required element left out, fails the step with `SOAP_INVALID_REQUEST`, naming each problem by its path, such as `body.item[0].quantity`, and never the value. So does an operation the endpoint doesn't have, whose error lists those it has.
- **A fault**, such as the WSDL's `CustomerNotFound` or SOAP's own `Sender`, is the server's answer, as an HTTP response with status 404 is, and doesn't fail the step: the step stores it, with `body = null`, so that the workflow decides what it means, with a [condition](#conditions-on-steps) on `state.customer.fault`, or in its `Result`'s `resolver` (CONN-009). So is an answer of HTTP without an envelope, such as a `401` or a `404` of a proxy, with its status, and `null` for the rest.
- **No answer.** A call that the server doesn't answer, or not in time, fails the step: `SOAP_UNAVAILABLE`, when the server can't be reached, the connection drops, or a proxy answers `502`, `503` or `504` without an envelope; `SOAP_TIMEOUT`, when it takes longer than its timeout; and `SOAP_CANCELLED`, when the service stops while it's going.
- **Retries.** A call that got no answer is tried again, up to `retryCount` times: one that surely wasn't sent, since the connector couldn't connect, of any operation; one that may have been, only of the operations listed in `idempotent`, since whether the server did what it asked isn't known. Each attempt has its own timeout, and a fresh username token and timestamp.
- **The trace.** With [telemetry](#telemetry) on, each call carries the trace of its step on, in its HTTP headers `traceparent` and `tracestate`, which take the place of any that the step or the connector gives. A [SoapListener](#soaplistener) that serves the call continues the trace.
- **Connections** are kept open between calls, by an agent of the connector's own. When the service stops, the connector closes them, and the calls still going fail with `SOAP_CANCELLED`.
- **TLS** is used for an `https:` address, with the server's certificate checked against `tlsCa`, or the authorities Node.js trusts, and against the address's host, or `serverName`. A connector that sends a password, in its username token or its `auth`, to an `http:` address, says so with a warning in the system log when the service starts.
- **Not yet**: WS-Security's X.509 signatures and encryption, MTOM's attachments, NTLM and Kerberos, and rpc/encoded: a WSDL that needs one is refused, or warned about, when the service starts, naming what it needs.

The error a step fails with has one of these codes. Its message names the connector and the operation, never a message, a header or a password.

| Code                    | When                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `SOAP_INVALID_REQUEST`  | The `options` aren't a call it can make, such as a `body` that doesn't fit the operation's input. Nothing was sent                        |
| `SOAP_UNAVAILABLE`      | The server couldn't be reached, the connection dropped, or a proxy answered `502`, `503` or `504`, after the retries there are            |
| `SOAP_TIMEOUT`          | The call took longer than its timeout                                                                                                     |
| `SOAP_CANCELLED`        | The service stopped while the call was going                                                                                              |
| `SOAP_INVALID_RESPONSE` | The answer can't be read: a success without an envelope, a response of another version, or a message or a fault's detail that doesn't fit |
| `SOAP_UNKNOWN`          | Anything else                                                                                                                             |

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                                                                      | How it shows                                                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id or `wsdl`; an expression in `wsdl`; an unknown entry or field of `options`; a literal of the wrong type or out of range, such as `timeout = 0`; `options` without `operation`                                                                                         | `DSL_` diagnostics                                                                                                                                                                    |
| When the service starts | A WSDL that can't be read, or whose imports aren't given; a service or an endpoint it doesn't have, or one of several that isn't named; an address that isn't `http:` or `https:`; `idempotent` naming an operation the endpoint doesn't have; TLS settings that don't go together | `Cannot build SoapConnector 'crm' at index.tess:4:3: SoapConnector 'crm': the service has several endpoints, so endpoint must name one: CustomerServiceSoap11, CustomerServiceSoap12` |
| When a step runs        | `options` that can't be sent, an operation the endpoint doesn't have, and a call that gets no answer                                                                                                                                                                               | The step fails with one of the codes above                                                                                                                                            |

Its events are in [SoapConnector events](#soapconnector-events).

#### Messages of SOAP calls

A [SoapListener](#soaplistener) and a [SoapConnector](#soapconnector) read their service from its WSDL 1.1, which `wsdl` holds as text, as `%file("orders.wsdl")%` reads one, and never as an expression, so that it is the same on every start. A WSDL that imports others, or schemas, takes them all, as a list: `wsdl = [%file("orders.wsdl")%, %file("orders.xsd")%]`. An import, `wsdl:import`, `xs:import` or `xs:include`, finds what it imports among them by its namespace, and then by its file's name, never by fetching its location. Its bindings may be document/literal, wrapped or bare, or rpc/literal.

A message is a value of the script: what a listener's `request` holds and a responder's `body` gives, and what a connector's step sends as `body` and stores as `body`. For document/literal, it is the content of the operation's element, such as `{ sku: "tea", quantity: 2 }` for `<PlaceOrder><sku>tea</sku><quantity>2</quantity></PlaceOrder>`; for rpc/literal, its parts, by name.

| XML                                                                         | Value                                                                                                                                                 |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| An element or an attribute                                                  | A key, by its local name, without its prefix: the schema says its namespace. An attribute whose name an element of the same type has too is `"@name"` |
| An element that may repeat, by its `maxOccurs` or that of a group around it | A list, always, even of one                                                                                                                           |
| An optional element that is absent                                          | Left out. `xsi:nil`, of a nillable element, is `null`                                                                                                 |
| A simple content beside attributes                                          | `"$value"`                                                                                                                                            |
| A choice                                                                    | Only the key that is chosen                                                                                                                           |
| `string`, `boolean`                                                         | A text, a boolean, read from `1` and `0` too                                                                                                          |
| `int`, `short`, `byte` and their unsigned kinds                             | A number                                                                                                                                              |
| `long`, `integer`, `unsignedLong` and the other unbounded integers          | A text of its digits, such as `"650"`, so that none loses its precision                                                                               |
| `decimal`                                                                   | A text, as written, such as `"6.50"`, so that money keeps its digits                                                                                  |
| `float`, `double`                                                           | A number, or `"NaN"`, `"INF"` or `"-INF"`                                                                                                             |
| Dates, times and durations                                                  | Their texts, such as `"2026-12-06"`, checked                                                                                                          |
| `base64Binary`, `hexBinary`                                                 | Their texts                                                                                                                                           |
| `QName`                                                                     | A text, `{namespace}local`                                                                                                                            |
| An enumeration, a list, a union                                             | One of its texts; a list of its items; the value of the first of its types that takes it                                                              |
| `xsi:type`                                                                  | `"$type"`, the type's local name                                                                                                                      |
| `xs:any`, `anyType` and mixed content                                       | `"$any"`, a list of XML texts; and its XML, a text                                                                                                    |

- **Writing is strict.** A key the type doesn't have, a value of the wrong kind, one a facet refuses, such as a text longer than its `maxLength`, a required element left out, and two keys of one choice are refused, each problem with its path, such as `body.item[0].quantity`, and what it must be, never the value. Elements are written in the schema's order, whatever the order of the keys.
- **Reading** is as strict for a listener's request, which is refused with a `Sender` fault when it doesn't fit. A connector reads the answer leniently: what the schema doesn't declare is left out, and its paths are in the `ignored` of the step's `call.completed` event.

#### Faults of SOAP

A SOAP call that fails is answered with a fault, in the call's version, in place of the response message. A [SoapListener](#soaplistener)'s responder answers with one as its `fault`, and a [SoapConnector](#soapconnector)'s step stores the one the server answered with, as `fault`:

| Field      | Value                                                                                                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | The name of one of the operation's faults, as the WSDL's `wsdl:fault` names it, whose `detail` is a value of its element. `null` for a fault the WSDL doesn't declare                                                                                               |
| `code`     | `Sender`, `Receiver`, `MustUnderstand`, `VersionMismatch` or `DataEncodingUnknown`, by SOAP 1.2's names, which SOAP 1.1 calls `Client`, `Server`, …; or `{namespace}local`, a code of the service's own, which SOAP 1.2 sends as a `Receiver` fault's first subcode |
| `subcodes` | A list of codes that say more, each `{namespace}local`, or a local name in the service's namespace. SOAP 1.1 dots their local names onto its code, as in `Client.Authentication`                                                                                    |
| `reason`   | A text that says what went wrong, for people                                                                                                                                                                                                                        |
| `lang`     | The reason's language, `en` if not given                                                                                                                                                                                                                            |
| `role`     | The role of the node that faulted, SOAP 1.1's `faultactor`, or `null`                                                                                                                                                                                               |
| `node`     | The node that faulted, in SOAP 1.2, or `null`                                                                                                                                                                                                                       |
| `detail`   | A value of the fault's element, for a fault with a `name`; else its XML, a text, or `null`                                                                                                                                                                          |

A fault declared by `name` takes `Receiver` as its code unless it gives its own, such as `Sender` for a mistake of the client's. Its HTTP status is SOAP's: `500` for every fault in SOAP 1.1, as WS-I's Basic Profile says, and in SOAP 1.2 `400` for `Sender`, and `500` for the others. A one-way operation is answered `202`, without an envelope.

#### Headers and security of SOAP calls

**Header blocks** are the entries of a call's SOAP `Header`, by local name: a listener reads a call's as `headers`, a responder gives its answer's as `headers`, and a connector sends its own and a step's, and stores the answer's. Those the operation's binding declares, as `soap:header`, are values, as a message is, and are checked as it is; any other is its XML, a text, which a connector sends as it is. A header block that a call marks `mustUnderstand`, and that neither the binding nor the listener understands, is refused with a `MustUnderstand` fault before any handler runs.

**WS-Security.** A connector's `security` adds a `wsse:Security` header to each call, with a username token, its password as text or as its digest with a nonce, and a timestamp, fresh for each attempt. A listener reads them as `security`: `usernameToken`, with `username`, `password`, `passwordType`, `text` or `digest`, `nonce` and `created`, or `null`, and `timestamp`, with `created` and `expires`, or `null`. It refuses a timestamp that expired, or that was made in the future, by more than `clockSkew`, and a header with a signature, encryption or a binary token, which it can't check yet. It doesn't check a password: a handler compares one given as text with a secret of the script's.

**WS-Addressing.** A connector with `addressing` sends WS-Addressing 1.0's headers on each call: `Action`, `MessageID`, `To` and an anonymous `ReplyTo`. A listener reads them as `addressing`, with `action`, `messageId`, `to`, `from`, `replyTo` and `relatesTo`, or `null`, and answers a call that has them with `Action` and `RelatesTo`. It refuses a `ReplyTo` that isn't anonymous, since it answers only on the call's own connection.

### Workflow

A named, ordered list of steps that takes parameters and returns a result. It takes an id, which handlers, steps, schedules, watchers, tools and tests refer to. [A workflow at a glance](#a-workflow-at-a-glance) shows every entry of a workflow and of each step in its place. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                | Expression |
| ------------- | ---------------------------------------------------- | ---------- |
| `description` | String                                               | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` | At start   |

| Entry    | Holds                                                                                                                                                                                                                                                                                                                                     | Required | Names in scope              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------- |
| `Params` | A [schema](#schemas) the parameters must match, with defaults; `Rules` they must meet besides                                                                                                                                                                                                                                             |          | `config`, `params`          |
| `Result` | A [schema](#schemas) the result must match; `resolver`: what gives the result, per run                                                                                                                                                                                                                                                    | Yes      | `config`, `params`, `state` |
| `Steps`  | Steps: [DataStep](#datastep), [HaltStep](#haltstep), [AssertStep](#assertstep), [DelayStep](#delaystep), [ConnectorStep](#connectorstep), [LogStep](#logstep), [WorkflowStep](#workflowstep), [BundleStep](#bundlestep), [SwitchStep](#switchstep), [CollectionStep](#collectionstep), [AgentStep](#agentstep), [PromptStep](#promptstep) |          | `config`, `params`, `state` |

How a workflow runs:

1. It checks the parameters against the `Params` schema, and applies its defaults, and then, if they match, against its `Rules`. Values aren't converted: the string `"5"` is not an `integer` ([Problems](#problems)). Parameters that don't match are rejected with every problem the schema finds, or else with the error of every rule that doesn't hold, and the workflow doesn't start ([What a caller gets](#what-a-caller-gets)). With `Params: string`, `params` is the value itself. A workflow without `Params` takes no parameters: it accepts none, `null` or an empty object, with `params` an empty object, and rejects anything else.
2. It runs the steps in order, skipping those whose [condition](#conditions-on-steps) gives `false`. A step that produces a value stores it in the state, under the step's id, checked against the step's [Result](#what-a-step-produces) if it gives one. A value of `undefined` is stored as `null`. A workflow without steps goes straight to its result.
3. Its result is what the `Result`'s `resolver` gives, else the value of the last step that produced one; a [HaltStep](#haltstep) that ends the workflow gives the result itself. The result is checked against the `Result`'s schema, and a result that doesn't match fails the workflow, a halt's result too. Every workflow gives a `Result` with a schema, so that its callers, such as handlers, steps, agents and MCP clients, know what they get; one whose result isn't checked says so, with `Result: any`.

```text
Workflow(check-id)
  Params: string
  Result: boolean
    resolver = {{ params.length === 36 }}
```

`Result` is written in one of these ways, each with an optional `resolver` on a line below it:

| Written                                  | The result is                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `Result`, with properties below it       | An object with those properties                                                                     |
| `Result: boolean`, `Result: [string]`, … | A single value, a list or a map, with its keywords below it                                         |
| `Result: @name`                          | What a [named schema](#named-schemas) accepts, without a `resolver`: the last step gives the result |
| `Result: any`                            | Anything, unchecked                                                                                 |

- A `Result` needs a type: one that has only a `resolver` is a `DSL_MISSING_REQUIRED` error.
- `resolver` is an expression, a template, a literal, or an object whose values may be expressions. `tessere validate` doesn't check a literal against the schema: a mismatch fails each run.
- Without a `resolver`, the result is the value of the last step of `Steps` that produced one. A skipped step, a `LogStep` and an `AssertStep` produce none; a step that gave `null` does. If no step produced one, the result is `null`, which the `Result` must accept, with `any` or `nullable = true`, or the workflow fails with `WORKFLOW_INVALID_RESULT`.
- The caller gets the checked result, with the schema's defaults applied.
- The entries of a `Workflow` may be written in any order; `Steps` appears once.

Values its schemas mark `sensitive` are left out of the events `workflow.started` and `workflow.completed`, and of the `step.completed` of a [HaltStep](#haltstep) that ends the workflow, since its result is the workflow's.

That covers the workflow's own two events. Each step's `step.completed`, a `debug` record, has the step's whole value as its `output`, also when the workflow's `Params` or `Result` mark that value `sensitive` elsewhere: a `DataStep` that copies `params.password`, a `ConnectorStep` that gets a token, or the last step, whose value becomes the result. To keep a secret out of it, give the step a [Result](#what-a-step-produces) that marks the property `sensitive`. A workflow with `Result: any` marks nothing, so its whole result is in `workflow.completed`.

A step that fails ends the workflow, which fails with the step's error ([Errors of a workflow](#errors-of-a-workflow)).

`logLevel` replaces the app log's level while the workflow runs, for everything emitted meanwhile, including by the connectors its steps call. It can lower the level, to see more, or raise it, to see less. A step's own `logLevel` replaces it while that step runs, for the step's own events too. Where steps nest, the innermost one that sets a level wins: a step of a [BundleStep](#bundlestep) has the bundle's unless it sets its own, and a workflow that a [WorkflowStep](#workflowstep) runs has the step's, or the calling workflow's, unless it sets its own. `logLevel` may be an expression that reads `config`, evaluated when the service starts.

#### What a caller gets

A run of a workflow ends in one of three ways, and each caller turns that into its own answer:

- **Completed**: the workflow gives its result. A run that a [HaltStep](#haltstep) ended is a completed run too: its caller gets the halt's result as any other, and nothing but the result tells them apart.
- **Rejected**: the parameters don't match `Params`, or break a rule. The workflow doesn't start and emits no event; the caller's own event has the `problems`.
- **Failed**: a step failed, or the result doesn't match `Result`. The workflow emits `workflow.failed`, with the error.

| Caller                                                                                                    | Rejected                                                                                                                                                                          | Failed                                                                                                |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A [Handler](#handler) of an HTTP or OpenAPI listener                                                      | 500, with the body `{ "message": "Internal Server Error" }`; `request.failed` at `error`, with reason `parameters` and the `problems`: a mistake in the script                    | 500, with the body `{ "message": "Internal Server Error" }`; `request.failed`, with reason `workflow` |
| A [Handler of a GrpcListener](#handlers-of-a-grpclistener)                                                | `INTERNAL`; `request.failed` at `error`, with reason `parameters` and the `problems`: a mistake in the script                                                                     | `INTERNAL`; `request.failed`, with reason `workflow`                                                  |
| A [WorkflowStep](#workflowstep)                                                                           | The step fails with `WORKFLOW_STEP_INVALID_PARAMS`, and so does its workflow                                                                                                      | The step fails with the same error, and so does its workflow                                          |
| A [Schedule](#schedule) or a [Watcher](#watcher)                                                          | `run.failed` at `error`, with reason `parameters` and the `problems`: a mistake in the script                                                                                     | `run.failed` at `error`, with reason `workflow`                                                       |
| A route of a [KafkaListener](#routes-of-a-kafkalistener) or an [AmqpListener](#routes-of-an-amqplistener) | `message.rejected` at `error`, with reason `parameters` and the `problems`: a mistake in the script. The message isn't run again; its route's `onFailure` says what happens to it | `message.retried` at `warn`, and the message runs again, as its route's `onFailure` says              |
| An [Agent](#agent) that has it as a tool                                                                  | The model gets `{ "error": "The arguments are not valid", "problems": [...] }` as the tool's result, and can call it again; `tool.failed` at `warn`                               | The model gets `{ "error": "The tool failed" }`; `tool.failed` at `warn`                              |
| A client of an [McpListener](#mcplistener)                                                                | A tool result with `isError`, `The arguments are not valid` and the `problems`; `tool.rejected` at `info`                                                                         | A tool result with `isError` and `The tool failed`; `tool.failed` at `error`                          |
| A [Test](#test)                                                                                           | The outcome `rejected`, with the `error` and its `problems`                                                                                                                       | The outcome `failed`, with the `error` and the `state` up to the failure                              |

An HTTP client never gets the problems or the error: they are in the log. To answer with a body of your own, give the listener a `bad-request` or `internal-server-error` responder, or check the request with a [Validator](#validator) before the workflow runs.

#### What each step stores

A step that runs stores one value in the state, under its id, and the steps after it read it as `state.<id>`, or `state["<id>"]` for an id with `-`, such as `state["stock-level"]`.

| Step                              | Stores when it runs                                                                                                                                                                       | Stores when it is skipped                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| [DataStep](#datastep)             | What its `resolver` gives                                                                                                                                                                 | `null`                                              |
| [ConnectorStep](#connectorstep)   | What the connector returns, such as an HttpConnector's `status`, `headers` and `data`                                                                                                     | `null`                                              |
| [WorkflowStep](#workflowstep)     | The other workflow's result                                                                                                                                                               | `null`                                              |
| [BundleStep](#bundlestep)         | What its `resolver` gives. The values of its steps are not kept                                                                                                                           | `null`                                              |
| [SwitchStep](#switchstep)         | What the step of the case it ran stored, or `null` if no case matched and it has no `Default`. The step of the case stores nothing of its own                                             | `null`                                              |
| [CollectionStep](#collectionstep) | The list of the values its step gave, one for each item, in the order of the list, `null` for a run whose step was skipped. Nothing if its step never stores a value, such as a `LogStep` | `null`, or nothing if its step never stores a value |
| [DelayStep](#delaystep)           | Its `duration`, the number of milliseconds it was given                                                                                                                                   | `null`                                              |
| [AgentStep](#agentstep)           | The agent's result                                                                                                                                                                        | `null`                                              |
| [PromptStep](#promptstep)         | The model's answer                                                                                                                                                                        | `null`                                              |
| [HaltStep](#haltstep)             | Nothing: the workflow ends, and its `resolver` gives the workflow's result                                                                                                                | `null`                                              |
| [LogStep](#logstep)               | Nothing                                                                                                                                                                                   | Nothing                                             |
| [AssertStep](#assertstep)         | Nothing                                                                                                                                                                                   | It is never skipped                                 |

- A value of `undefined` is stored as `null`, so the state holds only what JSON can. A script can't tell a skipped step from one that gave `null`; the step's events can, as `step.skipped` or `step.completed`.
- With a [Result](#what-a-step-produces), the step stores the checked value, with the schema's defaults applied.
- A step that fails stores nothing, and the workflow ends.
- `state` is read-only, and holds only the steps that have had their turn: reading a step that comes later, or one inside a [BundleStep](#bundlestep) from after it, gives `undefined`. `tessere validate` doesn't check what an expression reads of `state` ([Names in scope](#names-in-scope)).

#### What every step takes

Every step takes an id, which is required, names the step in the log, and is the key of its value in `state`. Step ids differ across the whole workflow, inside bundles too. The exceptions are the step of a [SwitchStep](#switchstep)'s case, which takes no id: its value is the switch's; and the step of a [CollectionStep](#collectionstep), whose values are the collection's.

| Step            | `description` | `logLevel` | `condition`   | `Result`                              |
| --------------- | ------------- | ---------- | ------------- | ------------------------------------- |
| `DataStep`      | —             | Yes        | Yes           | Yes                                   |
| `HaltStep`      | —             | Yes        | Yes           | —                                     |
| `AssertStep`    | Yes           | Yes        | Its assertion | —                                     |
| `DelayStep`     | Yes           | Yes        | Yes           | Yes                                   |
| `BundleStep`    | Yes           | Yes        | Yes           | Yes                                   |
| `ConnectorStep` | Yes           | Yes        | Yes           | Yes                                   |
| `LogStep`       | Yes           | Yes        | Yes           | —                                     |
| `WorkflowStep`  | Yes           | Yes        | Yes           | Yes                                   |
| `AgentStep`     | Yes           | Yes        | Yes           | Yes                                   |
| `PromptStep`    | Yes           | Yes        | Yes           | Yes: also what the model is asked for |

All four are optional, but an `AssertStep`'s `condition`. A step's `description` is for whoever reads the script: it isn't logged. A `DataStep` and a `HaltStep` take none; use a comment. A workflow's `description` is also what a model or an MCP client reads when the workflow is offered as a tool, unless the tool gives its own.

#### Conditions on steps

Every step takes a `condition`, evaluated when the step's turn comes, with `config`, `params` and `state` in scope. The step runs only when it gives `true`; without one, it always runs.

```text
// Only customers with a loyalty account have points to look up.
ConnectorStep(loyalty)
  condition = {{ state.customer.data.loyaltyId !== null }}
  connector = @loyalty
  options
    method = "GET"
    path = {{ `/accounts/${state.customer.data.loyaltyId}` }}

// state.loyalty is null when the step above was skipped.
DataStep(points)
  resolver = {{ state.loyalty?.data.points ?? 0 }}
```

- A skipped step stores `null` under its id, so later steps can test for it. A [LogStep](#logstep), which never stores a value, stores nothing.
- A skipped step isn't the workflow's result: without a `resolver` in the `Result`, the result is the value of the last step that produced one.
- A condition must give `true` or `false`. Any other value, such as `[]` or `1`, fails the step with the error code `WORKFLOW_INVALID_CONDITION`; write `{{ state.order.items.length > 0 }}`, not `{{ state.order.items }}`. A condition that can't be evaluated fails the step too.
- A skipped [BundleStep](#bundlestep) runs neither its steps nor its `resolver`. A step inside a bundle reads in its condition what it reads in its other expressions.
- A skipped step emits `step.skipped` in place of `step.started` and `step.completed`.
- An [AssertStep](#assertstep)'s `condition` is different: it is the assertion, not whether the step runs, and it needn't give a boolean.
- A condition that fails comes before the step starts: the step emits `step.failed` without a `step.started`.
- Written as a value, a condition is `true` or `false`; any other literal is a `DSL_INVALID_VALUE` error.
- There is no `else`: give two steps opposite conditions, and read whichever ran, as `{{ state.express ?? state.standard }}`, since the skipped one is `null`.

| `condition` of               | Says                          | Holds when it gives                              |
| ---------------------------- | ----------------------------- | ------------------------------------------------ |
| A step, but an `AssertStep`  | Whether the step runs         | `true`. `false` skips it; anything else fails it |
| An [AssertStep](#assertstep) | What the workflow relies on   | A truthy value. A falsy one fails the workflow   |
| A [Rule](#rules) of `Params` | What the parameters must meet | A truthy value. A falsy one rejects them         |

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
- Without a `Result`, the step's whole value is in its `step.completed` event, at `debug`. What the schema marks `sensitive` is left out of it. A [WorkflowStep](#workflowstep) and an [AgentStep](#agentstep) also leave out what the `Result` of what they run marks, with or without a `Result` of their own.
- A skipped step's `null` isn't checked.
- Every step that stores a value takes one: `DataStep`, `ConnectorStep`, `WorkflowStep`, `BundleStep`, `DelayStep`, `AgentStep` and `PromptStep`, whose `Result` the model is asked for too. A `HaltStep`, an `AssertStep` and a `LogStep` take none, and `tessere validate` reports one as `DSL_UNKNOWN_ATTRIBUTE`: a halt's value is the workflow's result, which the workflow's `Result` checks, and the other two store nothing. A step's `Result` is optional, unlike a workflow's.

#### Errors of a workflow

A step that fails ends the workflow, which fails with the step's error: no later step runs, and the `Result`'s resolver doesn't either. The step emits `step.failed`, and the workflow `workflow.failed`, which names the step and has the error's `code`, if it has one, and its `message`. A workflow has no way to catch an error or to try a step again.

| Code                           | When                                                                                                                          | Message, and what a test's `error` also holds                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `WORKFLOW_INVALID_PARAMS`      | The parameters don't match `Params`, or break a rule. The run is rejected, not failed                                         | `The parameters of workflow 'w' are not valid: …`; `problems`                                                                                |
| `WORKFLOW_INVALID_CONDITION`   | A step's `condition` gave something other than `true` or `false`                                                              | `The condition of step 's' must give true or false, not 1`; `stepId`, `value`                                                                |
| `WORKFLOW_INVALID_COLLECTION`  | A [CollectionStep](#collectionstep)'s `collection` gave something other than a list, or an item that doesn't match its `Item` | `The collection of step 's' is not valid: The collection must be a list`; `stepId`, `problems`                                               |
| `WORKFLOW_STEP_INVALID_RESULT` | A step's value doesn't match its `Result`                                                                                     | `The value of step 's' is not valid: id must be a string`; `stepId`, `problems`                                                              |
| `WORKFLOW_INVALID_DELAY`       | A [DelayStep](#delaystep)'s `duration` isn't a whole number from 0 to 2147483647                                              | `The duration of step 's' must be a whole number of milliseconds from 0 to 2147483647, not 1.5`; `duration`                                  |
| `WORKFLOW_INVALID_LOG_MESSAGE` | A [LogStep](#logstep)'s `message` gave something other than text that isn't empty                                             | `The message of step 's' must give text that isn't empty, not undefined`; `stepId`, `value`                                                  |
| `WORKFLOW_ASSERTION_FAILED`    | An [AssertStep](#assertstep)'s `condition` gave a falsy value                                                                 | ``The assertion of step 's' failed: <message> (its condition `<expression>` at index.tess:12:17 gave false)``; `stepId`, `assertion`, `data` |
| `WORKFLOW_STEP_INVALID_PARAMS` | A [WorkflowStep](#workflowstep) or an [AgentStep](#agentstep) gave parameters that were rejected                              | `The step 's' gave workflow 'w' parameters it rejects: …`; `stepId`, `workflowId`, `problems`                                                |
| `WORKFLOW_INVALID_RESULT`      | The workflow's result, a halt's too, doesn't match its `Result`. `workflow.failed` names no step                              | `The result of workflow 'w' is not valid: message must be a string`; `problems`                                                              |
| A connector's code             | A [ConnectorStep](#connectorstep)'s connector failed                                                                          | As the connector's section says                                                                                                              |
| None                           | An expression threw, such as one that reads a property of `undefined` or of `null`                                            | JavaScript's message, such as `Cannot read properties of undefined (reading 'data')`                                                         |

The messages of `WORKFLOW_INVALID_CONDITION`, `WORKFLOW_INVALID_DELAY` and `WORKFLOW_INVALID_LOG_MESSAGE` quote the value when it is a string, and they reach the log.

#### Common mistakes in a workflow

| Mistake                                                                                                         | `tessere validate` says                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A workflow without `Result`                                                                                     | `DSL_MISSING_REQUIRED: Workflow is missing 'Result'`                                                                                                                                                                                                                                                          |
| A `Result` with only a `resolver`, or with `type = "any"`                                                       | `DSL_MISSING_REQUIRED: Result needs a type: properties below it, as in name: string, or a type after it, as in Result: string`                                                                                                                                                                                |
| A step without an id                                                                                            | `DSL_ID_REQUIRED: DataStep needs an id, as in DataStep(my-id)`                                                                                                                                                                                                                                                |
| A step id used twice, also inside a bundle                                                                      | `DSL_DUPLICATE_ID: The id 'a' is already used by another definition`                                                                                                                                                                                                                                          |
| `Steps` without a step                                                                                          | `DSL_INVALID_VALUE: 'Steps' needs at least 1 entry`                                                                                                                                                                                                                                                           |
| An attribute the step doesn't take, such as `description` on a `DataStep`, or `retry`                           | `DSL_UNKNOWN_ATTRIBUTE: DataStep has no 'description'. Available: logLevel, condition, Result, resolver`                                                                                                                                                                                                      |
| A `Result` on a `HaltStep`, a `LogStep` or an `AssertStep`                                                      | `DSL_UNKNOWN_ATTRIBUTE: 'Result:' declares a property, which only a schema block, such as Params, does: a value is written Result = ...`                                                                                                                                                                      |
| A `BundleStep` without `resolver` or `Steps`; an `AssertStep` without `condition`                               | `DSL_MISSING_REQUIRED: BundleStep is missing 'resolver'`                                                                                                                                                                                                                                                      |
| A `condition` written as `"yes"` or `1`                                                                         | `DSL_INVALID_VALUE: 'condition' must be of type boolean, not string`                                                                                                                                                                                                                                          |
| A `duration` written as `-1`, `1.5` or `"500"`                                                                  | `DSL_INVALID_VALUE: 'duration' must be at least 0`, `… must be of type integer, not number`                                                                                                                                                                                                                   |
| An expression in `concurrent`, a `LogStep`'s `level`, an `AssertStep`'s `message`, or as the whole of `options` | `DSL_NOT_ALLOWED: An expression is not allowed in 'concurrent'`                                                                                                                                                                                                                                               |
| `request` or `Date` in a step                                                                                   | `DSL_UNKNOWN_NAME: The name 'request' is not available here. Available: config, params, state`                                                                                                                                                                                                                |
| A parameter that `Params` doesn't declare                                                                       | `DSL_UNKNOWN_PROPERTY: 'params.nmae' reads 'nmae', which params doesn't have. Available: name, address`                                                                                                                                                                                                       |
| `util.uuid()` in `Steps`, `Result` or `Rules`                                                                   | `DSL_NOT_ALLOWED: This expression can give a different value on every run, as a helper that varies does, such as util.uuid(), which a workflow cannot: a durable workflow replays it`                                                                                                                         |
| A `WorkflowStep` whose `params` don't fit                                                                       | `DSL_INVALID_VALUE: 'nope' is not one of the Params of @other. Available: customerId, limit, note`; `DSL_MISSING_REQUIRED: 'customerId' is required by the Params of @other`; `DSL_INVALID_VALUE: 'params.limit' must be an integer`; `DSL_INVALID_VALUE: 'x' is not a parameter of @plain, which takes none` |
| `workflow = @id` of something else, or `connector = @id` of a workflow                                          | `DSL_UNRESOLVED_REFERENCE: '@backend' is a connector, but a workflow is expected here`                                                                                                                                                                                                                        |
| A workflow that runs itself, directly or through others                                                         | `DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @w → @w`                                                                                                                                                                                                                              |
| A `ConnectorStep` whose `options` don't fit its connector                                                       | `DSL_MISSING_REQUIRED: 'options' is missing 'method'`; `DSL_INVALID_VALUE: 'options' has no 'nope'. Available: method, path, query, headers, body`                                                                                                                                                            |

These pass `tessere validate`, and show only when the workflow runs, so [test](testing.md#testing-a-workflow) for them:

- Reading `state.<id>` of a step that doesn't exist, comes later, or is inside a bundle: `undefined`.
- A `condition` that gives something other than `true` or `false`: `WORKFLOW_INVALID_CONDITION`.
- A result, or a step's value, that doesn't match its `Result`: `WORKFLOW_INVALID_RESULT`, `WORKFLOW_STEP_INVALID_RESULT`.
- Steps after a `HaltStep` without a `condition`: they never run.
- Changing a value of `state` or `params` in place, as `state.items.sort()` does.

> **Not available yet.** Choosing one of several steps, loops, catching an error within a workflow, trying a step again, a time limit for a workflow or a step, cancelling a run, and durable workflows. A `Workflow` and its steps take no `timeout`, `retry` or `onError`: `tessere validate` reports them as `DSL_UNKNOWN_ATTRIBUTE`.
>
> Until then, a run lasts as long as its steps do. What limits it is what its steps call: a connector's own timeout and retries, and an agent's limits. A run isn't cancelled when its caller goes away, nor when the service stops ([DelayStep](#delaystep)).

#### A workflow at a glance

Every entry of a `Workflow`, and of each step of `@tessere/workflow`, in its place. `warehouse` is a connector of the service and `lookup-address` another workflow.

```text
// The id is required. Handlers, steps, schedules, watchers, tools and tests refer to it as @place-order.
Workflow(place-order)
  // Optional. For readers, and for models and MCP clients that get the workflow as a tool.
  description = "Accepts an order if there is enough stock."
  // Optional. trace, debug, info, warn, error or fatal. At start.
  logLevel = "info"

  // Optional: without it, the workflow takes no parameters. A schema; params is its value.
  Params
    item: string
    // A default makes a parameter optional.
    quantity: integer = 1
      minimum = 1
    // A ? makes it optional without a default.
    note?: string

    // Optional. Checked once the parameters match the schema.
    Rules
      // The id is required: it is reported as the rule's name.
      Rule(whole-boxes)
        // Optional. Run the rule only when these parameters are given.
        when = "note"
        // Optional. The parameter the rule is about, reported with its error.
        path = "quantity"
        // Required. Holds when truthy. Per run; reads config and params.
        condition = {{ params.quantity % 24 === 0 }}
        // Required. Plain values, of your own choosing.
        error
          code = "NOT_WHOLE_BOXES"
          message = "quantity must be a multiple of 24"

  // Required. A schema: properties, or a type after the colon, as in Result: any.
  Result
    accepted: boolean
    reason?: string
    // Optional. Per run, once the steps have run; reads config, params and state.
    // Without it, the result is the value of the last step that produced one.
    resolver = {{ ({ accepted: true }) }}

  // Optional, at least one step if given. They run in order.
  // Each id is required and unique across the workflow, inside bundles too.
  Steps
    // Stores what its resolver gives. Takes no description.
    DataStep(wanted)
      // Optional. At start.
      logLevel = "debug"
      // Optional. Per step; true runs the step, false skips it, anything else fails it.
      condition = {{ params.quantity > 0 }}
      // Required. Per step; an expression, a template, a literal or an object.
      resolver = {{ ({ item: params.item, quantity: params.quantity }) }}
      // Optional. A schema of the value, checked when the step has run.
      Result
        item: string
        quantity: integer

    // Stores what the connector returns.
    ConnectorStep(stock)
      // Optional. For readers.
      description = "Ask the warehouse"
      logLevel = "debug"
      condition = {{ params.quantity > 0 }}
      // Required. A reference to a connector.
      connector = @warehouse
      // The request, as the connector's type declares it. Always an object; its fields may be expressions, per step.
      options
        method = "GET"
        path = {{ `/stock/${params.item}` }}
      Result
        additionalProperties = true
        data:
          available: integer

    // Stores nothing, and is never skipped. Takes no Result.
    AssertStep(stock-known)
      description = "The warehouse knows every item"
      logLevel = "debug"
      // Required. The assertion, not whether the step runs: holds when truthy. Per step.
      condition = {{ state.stock.data.available >= 0 }}
      // Optional. A plain string, not empty.
      message = "The warehouse must know every item the shop sells"
      // Optional. Per step, only when the assertion fails. Written to the log as it is.
      data
        item = {{ params.item }}

    // Ends the workflow when it runs. Stores nothing when it runs, null when it is skipped.
    // Takes no description and no Result.
    HaltStep(refused)
      logLevel = "debug"
      // Optional. Without it, the step always halts.
      condition = {{ state.stock.data.available < params.quantity }}
      // Optional, null without it. Per step: the workflow's result, checked against its Result.
      resolver = {{ ({ accepted: false, reason: "Not enough stock" }) }}

    // Stores nothing, also when it is skipped. Takes no Result.
    LogStep(accepted)
      description = "Record the order"
      logLevel = "info"
      condition = {{ params.quantity > 100 }}
      // Required. A plain value: trace, debug, info, warn, error or fatal.
      level = "info"
      // Required. A plain string, not empty.
      message = "A large order was accepted"
      // Optional. Per step: an object, an expression or a plain value.
      data
        item = {{ params.item }}
        quantity = {{ params.quantity }}

    // Stores its duration.
    DelayStep(settle)
      description = "Give the warehouse time to settle"
      logLevel = "debug"
      condition = {{ params.quantity > 100 }}
      // Required. Per step: a whole number of milliseconds from 0 to 2147483647.
      duration = 500
      Result: integer

    // Stores the other workflow's result.
    WorkflowStep(address)
      description = "Where the order goes"
      logLevel = "debug"
      condition = {{ params.quantity > 0 }}
      // Required. A reference to a workflow; not this one, directly or through others.
      workflow = @lookup-address
      // The other workflow's parameters, per step: an object, or one expression. Checked against its Params.
      params
        customerId = {{ params.item }}
      Result
        country: string

    // Stores what its resolver gives; the values of its steps are its own.
    BundleStep(summary)
      description = "Put the answer together"
      logLevel = "debug"
      // Optional. false skips its steps and its resolver.
      condition = {{ params.quantity > 0 }}
      // Optional, false without it. A plain value: true runs the steps all at once.
      concurrent = false
      // Required, at least one step, of any type, bundles too.
      Steps
        DataStep(country)
          resolver = {{ state.address.country }}
        DataStep(line)
          resolver = {{ `${params.quantity} x ${params.item} to ${state.country}` }}
      // Required. Per step, once all its steps have ended; reads the state before the bundle and its steps'.
      resolver = {{ ({ line: state.line }) }}
      Result
        line: string
```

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

- To its caller, a workflow that halted completed: it emits `workflow.completed`, a handler's responders read the halt's result as `workflow`, and only the step's `step.completed`, with `halted`, says that it halted. So give the result something to tell by, such as `found = false`.
- The workflow's `Result` must accept every halt's result besides the normal one, for example with properties that are optional. A halt's result that doesn't match fails the workflow with `WORKFLOW_INVALID_RESULT`.
- `resolver` reads `config`, `params` and the `state` of the steps before the halt. A step that halts stores nothing.
- Without a `condition`, the step always halts, and the steps after it never run; `tessere validate` doesn't warn about them.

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

- The record's `condition.value` is text: the value as a script writes it, such as `false`, `0`, `''`, `null`, `undefined` or `NaN`. `expression` and `location` are there when the condition is a single expression. `message` and `data` are left out when the step gives none.
- A `condition` or a `data` that can't be evaluated, such as one that reads a property of `null`, fails the step with that error instead: there is no `assertion.failed` and no `WORKFLOW_ASSERTION_FAILED`. Write `{{ state.customer?.data?.address }}` where a part may be missing.
- An assertion can't be skipped. One to check only sometimes says so in its condition, as `{{ !state.customer.vip || state.customer.limit > 0 }}`, or goes in a [BundleStep](#bundlestep) with a `condition`.
- A template as `message` is a `DSL_NOT_ALLOWED` error. What varies goes in `data`.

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

- The step stores the duration it was given, not the time it measured, so a later step can read it, as `state.backoff` here.
- `duration` is a whole number of milliseconds from `0`, which goes on at once, to `2147483647`, about 24.8 days. Written as a number, it is checked by `tessere validate` (`DSL_INVALID_VALUE`). A computed one that isn't a whole number in that range, such as `1.5` or the string `"500"`, fails the step with `WORKFLOW_INVALID_DELAY`.
- The wait happens in the service's process: it holds the run, and its caller, and doesn't survive a restart.
- Nothing ends a wait early. When the service stops, an HTTP listener waits for its requests in flight for its `drainTimeout`, 10 seconds unless its `Config` says otherwise, and then closes their connections, so the client gets no response. The run goes on all the same: the delay ends, the steps after it run and make their calls, and the process ends only when the run has. Keep a delay well below the listener's `drainTimeout`.
- `tessere test` waits for real too, so keep the delays a test reaches short.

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
  resolver = {{ ({ name: state.user.data.name, orders: state.orders.data }) }}
```

What `state` holds, besides `config` and `params`, which every step and resolver reads:

| Where                         | `state` holds                                                      |
| ----------------------------- | ------------------------------------------------------------------ |
| A step of a bundle            | The steps before the bundle, and the bundle's steps before it      |
| A step of a concurrent bundle | The steps before the bundle                                        |
| The bundle's `resolver`       | The steps before the bundle, and every step of the bundle          |
| A step after the bundle       | The steps before it, with the bundle's value under the bundle's id |

The steps of a bundle are its own: the steps after it read `state.profile`, not `state.user`. Step ids must differ across the whole workflow, inside bundles too, or `tessere validate` reports `DSL_DUPLICATE_ID`.

- **What the resolver reads.** `state` has `null` for a step of the bundle that was skipped, and no entry for one that stores nothing, such as a `LogStep`.
- **Concurrent.** All steps start at once; there is no limit on how many. None can read another: `state.<sibling>` is `undefined` there, and `tessere validate` doesn't report it.
- **A step fails.** The bundle fails, and so does the workflow: the step and the bundle each emit `step.failed`, and `workflow.failed` names the step. In a bundle that isn't concurrent, the steps after it don't run. In a concurrent one, the bundle fails at once, but its other steps can't be stopped: they run to their end, their calls are made, and their events come after `workflow.failed`, when the caller has been answered. If two fail, `workflow.failed` names the one that failed first.
- **A step halts.** A [HaltStep](#haltstep) in a bundle ends the workflow, and the bundle's `resolver` doesn't run; the bundle's `step.completed` has the halt's result and `halted`. In a concurrent bundle, the workflow ends once every step of the bundle has ended; if several halt, the first of them in the script gives the result; and if one fails, the workflow fails, whatever halted.
- **Nesting.** A bundle can hold bundles. Two sequences that run at once are two bundles inside a concurrent one.

### SwitchStep

Chooses one of several steps by a value. It runs the step of the first case that matches its `value`, else its `Default`, and stores that step's value in the state under the switch's own id, so that the steps after it read one value, whichever case ran. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Entry         | Value                                                                                                                                 | Required | Default     | Expression |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------- | ---------- |
| `description` | String                                                                                                                                |          |             | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          |             | At start   |
| `condition`   | `true` or `false`: whether the step runs                                                                                              |          | Always runs | Per step   |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          |             | —          |
| `value`       | Any value: what the cases are matched against                                                                                         | Yes      |             | Per step   |
| `Cases`       | One or more `Case` blocks, tried in order                                                                                             | Yes      |             | —          |
| `Default`     | The step that runs when no case matches                                                                                               |          |             | —          |

A `Case` takes an optional id, which names it in the switch's events and in the debugger, and never reaches `state`, and these entries. It gives either `equals` or `oneOf`, not both:

| Entry         | Value                                                                     |
| ------------- | ------------------------------------------------------------------------- |
| `description` | String                                                                    |
| `equals`      | A string, a number, `true`, `false` or `null`: the value the case matches |
| `oneOf`       | A list of those: the values the case matches, any of them                 |
| A step        | Exactly one step of any type, written directly in the case, without an id |

`Default` takes the same one step, and a `description`, and no id.

```text
SwitchStep(price)
  value = {{ state.customer.tier }}
  Cases
    Case(premium)
      oneOf = ["gold", "platinum"]
      ConnectorStep
        connector = @pricing
        options
          method = "GET"
          path = "/premium"
    Case
      equals = "silver"
      DataStep
        resolver = 20
  Default
    DataStep
      resolver = 10

// Whichever case ran, the steps after the switch read state.price.
DataStep(total)
  resolver = {{ state.price * params.quantity }}
```

- **Matching.** `value` is evaluated once the switch's `condition` holds. A case matches when `value` is `===` to its `equals`, or to one of the values of its `oneOf`, so `1` doesn't match `"1"`. A value of `undefined` matches as `null`. The first case that matches runs, else the `Default`. A branch on ranges, or on several fields, computes a value to match: `value = {{ state.total >= 100 ? "large" : "small" }}`.
- **One step per case.** The step of a case has no id: what it gives is the switch's, and it stores nothing under an id of its own. A case that needs several steps runs a [BundleStep](#bundlestep), without an id, whose own steps have theirs, as in any bundle, and its `resolver`.
- **What it stores.** The value of the step it ran, checked against the switch's `Result` if it gives one. It stores `null` when no case matches and it has no `Default`, and when the step of the case is skipped or stores nothing, such as a [LogStep](#logstep); its `Result` doesn't check that `null`, as it doesn't check a skipped step's.
- **A step of a case halts.** A [HaltStep](#haltstep) ends the workflow, as anywhere.
- **A step of a case fails.** The switch fails with its error, and so does the workflow, whose `workflow.failed` names the switch. A `value` that can't be evaluated fails the switch before it starts, as a condition does.
- **Events.** The step of a case emits no `step.started` or `step.completed` of its own: what it does, such as a connector's call, has the switch's id as its step. The switch's `step.started` says which case it runs, as **`case`**: the case's id, else its position among the cases, counted from 0, as text, such as `"1"`, or `"default"`. It has no `case` when nothing matches. A position changes when a case is added above it, so give an id to each case that a dashboard or an alert relies on. Its span has the same as `tessere.step.case`.
- **Validation.** `tessere validate` warns, with `DSL_NO_EFFECT`, about a value of `equals` or `oneOf` that a case above already takes, about a case all of whose values are taken, which is never reached, and about a value `oneOf` lists twice. A step with an id in a case is a `DSL_ID_REQUIRED` error, and so is a `Case` with the id `default`.
- **Debugging.** The switch's point shows the `case` it chose. The step of the case runs in a frame named after the switch and the case, such as `SwitchStep(price) › Case(premium)`, so that step into pauses at it, and step over runs the whole switch.

### CollectionStep

Runs one step for each item of a list, one at a time or several at once, and stores the list of the values its runs gave in the state under its own id, in the order of the list. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Entry         | Value                                                                                                                               | Required | Default     | Expression        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------- | ----------------- |
| `description` | String                                                                                                                              |          |             | —                 |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                |          |             | At start          |
| `condition`   | `true` or `false`: whether the step runs                                                                                            |          | Always runs | Per step          |
| `Result`      | A [schema](#schemas) of the list the step stores, which the list is checked against ([What a step produces](#what-a-step-produces)) |          |             | —                 |
| `collection`  | A list: the items to run the step for                                                                                               | Yes      |             | Per step          |
| `concurrency` | A whole number of at least 1: how many runs may be in flight at once                                                                |          | `1`         | At start (config) |
| `Item`        | A [schema](#schemas) of each item, which every item is checked against before any of them runs                                      |          |             | —                 |
| A step        | Exactly one step of any type, written directly in the collection, without an id                                                     | Yes      |             | —                 |

```text
CollectionStep(users)
  collection = {{ params.userIds }}
  concurrency = 8
  Item: integer
  ConnectorStep
    connector = @api
    options
      method = "GET"
      path = {{ `/users/${item}` }}

// One response for each id, in the order of params.userIds.
DataStep(names)
  resolver = {{ state.users.map((user) => user.data.name) }}
```

- **What a run reads.** The step reads `config`, `params` and the state of the steps before the collection, as a step in its place would, and two names of its own: **`item`**, the item, and **`index`**, its position in the list, counted from 0. Only the step inside the collection reads them: `tessere validate` reports `DSL_UNKNOWN_NAME` for either in the collection's own `condition` or `collection`, or after it. Runs never read each other's values. In a collection inside another, the inner `item` and `index` hide the outer ones; the inner `collection` can carry the outer item along, as `{{ item.lines.map((line) => ({ order: item, line })) }}`.
- **One step.** The step has no id: its values are the collection's. For several steps for each item, use a [BundleStep](#bundlestep) without an id, whose own steps have theirs, and whose `resolver` gives the item's value.
- **What it stores.** The list of the values its runs gave, in the order of the list, whichever ended first; `null` in the place of a run whose step was skipped, so that places match; `[]` for an empty list. A collection whose step never stores a value, such as a [LogStep](#logstep) or an [AssertStep](#assertstep), stores nothing, so that logging or checking each item leaves the state as it was. The step's own `Result` checks each value, and the collection's `Result` the list.
- **`concurrency`.** How many runs may be in flight at once: the first items start together, and each time a run ends, the next one in the list starts, so that a slow run holds only its own place. With `1`, the default, the items run one after another. It limits this step alone: nested collections, the workflows a run calls, and other requests to the same workflow each have their own. It may be an expression that reads `config`, evaluated when the service starts. To space calls out in time as well, put a [DelayStep](#delaystep) after the call, in a bundle.
- **`Item`.** The whole list is checked against it, with its defaults applied, before any item runs, so that a bad item fails the step before anything is called. `tessere validate` checks what the step reads of `item` against it, as it checks `params` against `Params`, and the debugger masks what it marks `sensitive`. Without it, `item` is read unchecked, and shown as it is.
- **A list that isn't one.** A `collection` that gives anything but a list, or an item that doesn't match `Item`, fails the step with `WORKFLOW_INVALID_COLLECTION`, whose `problems` name each item by its place, as `[3].id`.
- **A run fails.** The collection fails at once with the run's error, and so does the workflow, and no item starts after it. Runs already in flight can't be stopped: they run to their end, their calls are made, and their events come after `workflow.failed`, when the caller has been answered. The collection's `step.failed` gives **`index`**, the item whose run failed.
- **A run halts.** A [HaltStep](#haltstep) ends the workflow, with its result, once the runs in flight have ended, and no item starts after it. If several runs halt, the first of them in the list gives the result.
- **Events and logs.** The step of the collection emits no `step.started` or `step.completed` of its own, as the step of a switch's case doesn't. Everything a run does runs with the item's index: the records of a bundle's steps, of a connector's call and of a log step have it as `workflow.index`, beside `workflow.stepId` ([Log records](#log-records)). Each run is in a span of its own, `step <id> item`, beneath the collection's, with `tessere.step.index`.
- **Debugging.** Each item runs in a frame of its own, named after the collection and its index, such as `CollectionStep(users) › Item 3`, so that step into pauses at the step of the first item, and step over runs the whole collection. The points of a run show `item` and `index`. With `concurrency` above 1, each run is on a thread of its own.
- **Testing.** A test runs a step inside a collection, such as a bundle's, with the `item` and `index` it gives ([Tests](#tests)).

### ConnectorStep

Calls a connector, and stores its response in the state under the step's id. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                                                                                                 | Required | Expression            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------- |
| `description` | String                                                                                                                                |          | —                     |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          | At start              |
| `condition`   | `true` or `false`: whether the step runs. Without it, the step always runs                                                            |          | Per step              |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          | —                     |
| `connector`   | A reference to a connector                                                                                                            | Yes      | —                     |
| `options`     | An object: the request, whose fields the connector's type declares. Always written as an object: `options = {{ … }}` is an error      |          | As the connector says |

A step gives its connector's request in `options`, and only there. Each connector type declares what its `options` hold, and `tessere validate` checks them against it: their fields, the values written as literals, their references, the fields they require, and where an expression may be written. An expression in `options` is evaluated each time the step runs, with `config`, `params` and `state` in scope. `options` left out are checked as an empty object, so a connector that requires a field reports it missing. If the connector fails, the step fails with the connector's error. What a connector returns as a value, such as an HTTP response with the status 404, doesn't fail the step: test it in a later step's `condition`.

`options` itself is never an expression: its fields are written below it, and `options = {{ ... }}` is an error. A field's value can be one, and so can a field that holds an object, as a whole: `query = {{ params.filters }}`. What an expression gives is not checked again when the step runs, so a value of the wrong kind reaches the connector as it is: an `HttpConnector` sends a `method` it doesn't know to the other system, and treats one that isn't written in capitals as not safe to repeat.

| Connector                                   | `options` hold                                                                                                                                                            | The step stores                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [HttpConnector](#httpconnector)             | `method`, `path`, `query`, `headers`, `body`                                                                                                                              | `status`, `statusText`, `headers`, `data`                                               |
| [OpenApiConnector](#openapiconnector)       | `operationId`, or `method` and `path`; `params`, `query`, `headers`, `cookies`, `body`                                                                                    | `status`, `statusText`, `headers`, `data`                                               |
| [McpConnector](#mcpconnector)               | `tool`, `arguments`                                                                                                                                                       | `content`, `structuredContent`, `text`, `isError`                                       |
| [FilesystemConnector](#filesystemconnector) | `operation`, and its arguments, such as `path` and `format`                                                                                                               | What the operation gives, such as `path`, `content`, `size` and `modified` for a `read` |
| [PostgresConnector](#postgresconnector)     | `query` or `sql`; `params`                                                                                                                                                | `rows`, `rowCount`, `row`                                                               |
| [MysqlConnector](#mysqlconnector)           | `query` or `sql`; `params`                                                                                                                                                | `rows`, `rowCount`, `row`, `insertId`                                                   |
| [MongodbConnector](#mongodbconnector)       | `query`, or `collection`, `operation` and its documents; `params`                                                                                                         | `documents`, `document`, `count`, `insertedIds`, `insertedId`                           |
| [Neo4jConnector](#neo4jconnector)           | `query` or `cypher`; `params`                                                                                                                                             | `rows`, `rowCount`, `row`, `counters`                                                   |
| [RedisConnector](#redisconnector)           | `command`; `key` or `channel`; what the command takes, such as `value`, `fields`, `ttl` or `condition`; `format`                                                          | `value`                                                                                 |
| [KafkaConnector](#kafkaconnector)           | `topic`; `value`, or `messages`; `key`, `headers`, `partition`, `format`, `keyFormat`                                                                                     | `topic`, `partition`, `offset`, `messages`                                              |
| [AmqpConnector](#amqpconnector)             | `address`; `value`, or `messages`; `format`, `contentType`, `messageId`, `correlationId`, `subject`, `replyTo`, `properties`, `annotations`, `durable`, `priority`, `ttl` | `address`, `messageId`, `messages`                                                      |

Every field of an HttpConnector's, an McpConnector's, a FilesystemConnector's, a KafkaConnector's and an AmqpConnector's may be an expression; the `operationId`, `method` and `path` of an OpenApiConnector's, the SQL of the two SQL connectors, the Cypher of a Neo4jConnector, and the documents of a MongodbConnector, may not. A RedisConnector's values, and each part of a key written as a list, may be; its `command`, `condition`, `reverse`, `withScores` and `format`, and a key written as a text, may not.

### LogStep

Writes one record to the app log, with a level, a message and data of the author's choosing. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                | Required | Default     | Expression |
| ------------- | ---------------------------------------------------- | -------- | ----------- | ---------- |
| `description` | String                                               |          |             | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` |          |             | At start   |
| `condition`   | `true` or `false`: whether the step runs             |          | Always runs | Per step   |
| `level`       | `trace`, `debug`, `info`, `warn`, `error` or `fatal` | Yes      |             | —          |
| `message`     | Text that isn't empty                                | Yes      |             | Per step   |
| `data`        | Any value: the record's data                         |          |             | Per step   |

Each time the step runs, it evaluates its message and its data, and emits the event `outcome.logged` with them, at its level; with a `condition`, it runs only when the condition gives `true`. The record is written if its level is at or above the level that applies where the step runs. `level` is a plain value, the same for every record of the step, so that it is known before the service runs. The step produces no value: it leaves the state and the workflow's result as they were, and stores nothing when it is skipped either.

```text
LogStep(order-refused)
  condition = {{ params.quantity > state.stock }}
  level = "warn"
  message = "Order for {{ params.item }} refused: not enough stock"
  data
    item = {{ params.item }}
    wanted = {{ params.quantity }}
```

The record has what the step's `message` gave as its `message`, the step's id as its `component`, and the event `outcome.logged`, of the type `LogStep`, with what the step's `data` gave. `message` is plain text, a template such as `"Order {{ params.id }} refused"`, or one expression, such as ``{{ `Order ${params.id} refused` }}``. A message that gives anything but text that isn't empty, such as a number or `undefined`, fails the step with `WORKFLOW_INVALID_LOG_MESSAGE`; a template always gives text, with `undefined` for a value that is undefined. `data` is an object whose values may be expressions, a single expression, or a plain value; without it, the event has no data. `level` takes no expression.

A client that follows the run, through a [Stream](#stream) or a `Progress` block that names `outcome.logged`, gets the record's message, though none of its data is public: write in the message only what that client may see.

### WorkflowStep

Runs another workflow, and stores its result in the state under the step's id. It takes an id. [Manifest](../packages/components/workflow/manifest.yaml)

| Attribute     | Value                                                                                                                                      | Required | Expression |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------- |
| `description` | String                                                                                                                                     |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                       |          | At start   |
| `condition`   | `true` or `false`: whether the step runs. Without it, the step always runs                                                                 |          | Per step   |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces))      |          | —          |
| `workflow`    | A reference to a workflow                                                                                                                  | Yes      | —          |
| `params`      | The other workflow's parameters: an object whose values may be expressions, or one expression. Left out, the workflow gets an empty object |          | Per step   |

```text
WorkflowStep(address)
  workflow = @lookup-address
  params
    customerId = {{ params.customerId }}
```

- `tessere validate` checks `params` as far as they are written out: each key must be a parameter, each required parameter without a default must be given, and a literal value must match its schema. What an expression gives is checked when the step runs; with `params = {{ … }}`, all of it is.
- The other workflow gets only these parameters. It can't read the `state` or the `params` of the workflow that runs it.
- A [HaltStep](#haltstep) in the other workflow ends that workflow only: its result is the step's value, and the workflow that runs it goes on.
- If the other workflow fails, the step fails with the same error. The log then has two `workflow.failed` records: the other workflow's, which names its step, and this one's, which names the `WorkflowStep`.
- The step's `logLevel` also applies while the other workflow runs, unless that workflow sets its own.

The other workflow checks its parameters as it does for a handler. If it rejects them, the step fails with `WORKFLOW_STEP_INVALID_PARAMS`, and so does the workflow that runs it: the client's request was valid, and the script gave the wrong values, so an HTTP listener answers 500, not 400. The other workflow emits its own events, with its own id and its steps' ids. What its `Result` marks `sensitive` is left out of the step's `step.completed`, as it is from its own `workflow.completed`. Workflows that call each other in a cycle, or one that calls itself, are rejected with `DSL_REFERENCE_CYCLE`.

### AnthropicModel

Claude models, through the Anthropic API, for agents and prompt steps. It takes an id, which they refer to as `model = @id`. [Manifest](../packages/components/model-anthropic/manifest.yaml)

| Attribute     | Value  | Expression |
| ------------- | ------ | ---------- |
| `description` | String | —          |

| Entry    | Holds                       | Required |
| -------- | --------------------------- | -------- |
| `Config` | The model's settings, below | Yes      |

`Config`:

| Attribute          | Value                                                                                                           | Required | Default         | Expression |
| ------------------ | --------------------------------------------------------------------------------------------------------------- | -------- | --------------- | ---------- |
| `apiKey`           | String: the API key, from a secret, as `{{ config.anthropic_api_key }}`                                         | Yes      |                 | At start   |
| `model`            | The model's id, such as `claude-opus-5-5`                                                                       | Yes      |                 | At start   |
| `effort`           | `low`, `medium`, `high`, `xhigh` or `max`: how much the model thinks before it answers                          |          | The model's own | —          |
| `maxTokens`        | Integer, 1 or more: the most tokens one reply may have                                                          |          | `16000`         | At start   |
| `timeout`          | Integer, 1 or more: milliseconds one call may take before it fails                                              |          | `120000`        | At start   |
| `retryCount`       | Integer, 0 or more: how many times a call that fails for a passing reason, such as a rate limit, is tried again |          | `2`             | At start   |
| `baseUrl`          | A URI: another address for the API, such as a gateway                                                           |          | The provider's  | At start   |
| `structuredOutput` | Boolean: whether an answer with a `Result` is asked for as structured output                                    |          | `true`          | —          |

What holds for every model type:

- **One call per turn.** An [Agent](#agent) calls its model once for each turn of a run, and a [PromptStep](#promptstep) once, or twice when the first answer doesn't have the shape asked for. Each call emits `call.completed` or `call.failed` ([Model events](#model-events)), with the tokens it used.
- **Retries** are the provider's client's: a call that fails for a passing reason, such as a rate limit, is tried again up to `retryCount` times, and only then fails. `timeout` is for one call.
- **Structured output.** For an agent or a prompt step with a `Result`, the model is given the `Result` as JSON Schema, and the provider holds its answer to it. With `structuredOutput = false`, for a model or a gateway that doesn't offer it, the schema is added to the instructions instead, as text. Either way the answer is checked against the `Result` when it arrives.
- **A reply the model couldn't finish** fails what asked for it:

  | Code                | When                                                                                                                                    |
  | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
  | `MODEL_CALL_FAILED` | The provider couldn't be called, or answered with an error, after the retries. The message is `The model '<id>' could not be called: …` |
  | `MODEL_REFUSED`     | The model declined to answer                                                                                                            |
  | `MODEL_TRUNCATED`   | The reply was cut off at `maxTokens`                                                                                                    |

- **Nothing a model reads or writes is logged**, except in an agent's `message.generated`, at `trace`.

### OpenAIModel

OpenAI models, through the OpenAI Responses API. It takes an id. [Manifest](../packages/components/model-openai/manifest.yaml)

Its `Config` is the [AnthropicModel](#anthropicmodel)'s, with these differences:

| Attribute      | Value                                                                                                      | Required | Default         | Expression |
| -------------- | ---------------------------------------------------------------------------------------------------------- | -------- | --------------- | ---------- |
| `model`        | The model's id at OpenAI                                                                                   | Yes      |                 | At start   |
| `organization` | String: the organization the calls are billed to                                                           |          |                 | At start   |
| `effort`       | `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`: how much the model reasons before it answers |          | The model's own | —          |

### BedrockModel

Models on Amazon Bedrock, such as Claude, Amazon Nova or Llama, through the Converse API. It takes an id. [Manifest](../packages/components/model-bedrock/manifest.yaml)

Its `Config` is the [AnthropicModel](#anthropicmodel)'s, with these differences:

| Attribute         | Value                                                                                                               | Required | Default         | Expression |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- | -------- | --------------- | ---------- |
| `region`          | The AWS region, such as `us-east-1`                                                                                 | Yes      |                 | At start   |
| `model`           | The model's id, such as `anthropic.claude-opus-5-5`, an inference profile's id, or an ARN                           | Yes      |                 | At start   |
| `apiKey`          | String: a Bedrock API key                                                                                           |          |                 | At start   |
| `accessKeyId`     | String: with `secretAccessKey`, the credentials that sign the calls                                                 |          |                 | At start   |
| `secretAccessKey` | String                                                                                                              |          |                 | At start   |
| `sessionToken`    | String: the session token of temporary credentials                                                                  |          |                 | At start   |
| `effort`          | As an AnthropicModel's, for the models that support it                                                              |          | The model's own | —          |
| `promptCaching`   | Boolean: whether the instructions and the conversation are marked for caching. Turn it off where it isn't available |          | `true`          | —          |

The calls are authorized with `apiKey`; or else signed with `accessKeyId` and `secretAccessKey`; or else with the default AWS credentials, such as the role the service runs as. `baseUrl` is for an address such as a VPC endpoint.

### Agent

A workflow whose steps a model chooses at run time. It takes an id, which handlers, steps and other agents refer to. [Manifest](../packages/components/agent/manifest.yaml)

| Entry           | Value                                                                                                                   | Required | Default                 | Expression |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------- | ---------- |
| `description`   | String, for people, and the tool's description when another agent, or an MCP client, calls the agent                    |          |                         | —          |
| `logLevel`      | `trace`, `debug`, `info`, `warn`, `error` or `fatal`: the app log's level while the agent runs                          |          |                         | At start   |
| `model`         | A reference to a model, such as `@claude`                                                                               | Yes      |                         | —          |
| `instructions`  | String: the system prompt, the same on every run                                                                        | Yes      |                         | At start   |
| `prompt`        | Any value, made into text: the message the model answers                                                                |          | The parameters, as JSON | Per run    |
| `messages`      | A list of `{ role, text }`, with the role `user` or `assistant`: earlier turns of a conversation, put before the prompt |          | None                    | Per run    |
| `Params`        | A [schema](#schemas) of its parameters, with `Rules`, as a workflow's                                                   |          | No parameters           | —          |
| `Result`        | A [schema](#schemas) of its answer                                                                                      |          | The answer is text      | —          |
| `Tools`         | What the model may call: `Workflow(@id)`, `Agent(@id)` and `Connector(@id)` blocks, below                               |          | No tools                | Per run    |
| `maxTurns`      | Integer, 1 or more: the most turns one run may take                                                                     |          | `10`                    | At start   |
| `timeout`       | Integer, 1 or more: milliseconds one run may take, with its tools                                                       |          | `120000`                | At start   |
| `tokenBudget`   | Integer, 1 or more: the most tokens one run may spend, with the agents it calls and the prompt steps of its tools       |          | No limit                | At start   |
| `parallelTools` | Boolean: whether the model may call several tools in one turn, which then run at the same time                          |          | `true`                  | —          |

```text
Agent(shipping-assistant)
  description = "Answers questions about shipping costs"
  model = @claude
  instructions = "You answer questions about the cost of shipping parcels. Use the shipping-cost tool for every price."
  prompt = {{ params.question }}
  maxTurns = 6

  Params
    question: string
    customerId?: string

  Result
    answer: string

  Tools
    Workflow(@shipping-cost)
    Workflow(@find-orders)
      description = "Finds the customer's own orders. Call it when the question is about an order."
      params
        customerId = {{ params.customerId }}
    Connector(@carrier)
      include = ["track-parcel"]
      prefix = "carrier_"
```

Expressions in `prompt`, `messages` and the tools' `params` read `config` and `params`. `instructions` are evaluated once, when the service starts, and read only `config`: what differs per run goes in the `prompt`.

How an agent runs:

1. It checks its parameters against `Params` and its `Rules`, as a workflow does, and applies the defaults. Parameters that don't match are rejected, and the agent doesn't start ([What a caller gets](#what-a-caller-gets) holds for an agent too, with `agent` where it says `workflow`).
2. It gathers its tools: its `Workflow(@id)` and `Agent(@id)` blocks, with the parameters each binds, and what each `Connector(@id)` lists at that moment.
3. It starts the conversation: the `instructions` as the system prompt, the `messages`, if it gives any, and the `prompt` as the user's message. Without a `prompt`, the message is the parameters as JSON.
4. It calls the model, which either asks for tools or answers. That is one turn. The tools it asks for are run, all at once unless `parallelTools = false`, and their results go back to the model, for the next turn.
5. When the model answers, the run ends. Without a `Result`, the answer is the model's text, a string. With one, the text is read as JSON and checked against the `Result`, with its defaults applied, and that value is the answer. An answer that doesn't match gets one more turn, in which the model is told what is wrong with it; a second one that doesn't match fails the run with `WORKFLOW_INVALID_RESULT`.

What a caller gets is the answer: a handler as `agent`, an [AgentStep](#agentstep) in its `state`, another agent or an MCP client as a tool's result.

**Tools.** The model sees each tool with a name, a description and an input:

| Tool                          | Name                                                           | Description                                                                        | Input                                                                                                                                                                    |
| ----------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Workflow(@id)`, `Agent(@id)` | The id of the workflow or the agent                            | The block's own `description`; or else that of the workflow or agent; or else none | Its `Params`, as JSON Schema, without the parameters the block binds. For `Params` that aren't an object, such as `Params: string`, an object with one property, `value` |
| `Connector(@id)`              | Each tool's name at the connector's system, after the `prefix` | As the connector's system gives it                                                 | As the connector's system gives it                                                                                                                                       |

| Entry of `Workflow(@id)` and `Agent(@id)` | Value                                                                                                                                                                                                | Expression |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `description`                             | String: replaces the description of what the tool calls, for the model. Best written to say when to call the tool                                                                                    | —          |
| `params`                                  | An object: parameters the script binds, which the model neither chooses nor sees. Their keys must be parameters of what the tool calls, and needn't include the required ones, which the model gives | Per run    |

| Entry of `Connector(@id)` | Value                                                                                      | Default   |
| ------------------------- | ------------------------------------------------------------------------------------------ | --------- |
| `include`                 | A list of the names of the tools to offer, as the connector's system names them, each once | All tools |
| `prefix`                  | Letters, digits, `_` and `-`, put before each name the model sees, such as `gh_`           | None      |

- **Bound parameters win.** A tool runs with the model's arguments and the parameters the block binds over them. A key stays bound in a run in which its value is undefined, such as one read from a parameter the agent wasn't given: the model still doesn't see it, and a call of the tool fails without running it. To give such a run a value all the same, write the default in the expression, as in `{{ params.region ?? "EU" }}`.
- **A tool's result** goes to the model as JSON: the workflow's or agent's result, or what a connector's tool gave.
- **A tool that fails doesn't fail the run.** The model is told, and can try something else. Each failure emits `tool.failed`, whose `error` has the details, which the model doesn't get:

  | Failure                                                        | The model gets                                                                                                               |
  | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
  | The model asks for a tool the agent doesn't have               | `{ "error": "There is no tool '<name>'" }`                                                                                   |
  | The workflow or agent rejects the arguments                    | `{ "error": "The arguments are not valid", "problems": [...] }`, with each [problem](#problems), so that it can correct them |
  | The workflow or agent fails, or a bound parameter has no value | `{ "error": "The tool failed" }`                                                                                             |
  | A connector's tool reports a failure                           | What the tool said                                                                                                           |
  | A connector's call fails otherwise                             | `{ "error": "The tool failed" }`                                                                                             |

- **`Connector(@id)`** offers the tools of a connector that provides them, such as an [McpConnector](#mcpconnector). The agent asks the connector for them when a run starts; an McpConnector keeps its listing for its `toolsTtl`. A connector that provides no tools, such as an `HttpConnector`, is refused when the service starts. The tools are offered in the order of `include`, or without it in the server's order; `include = []` offers none. The model sees a tool under its name with the `prefix` before it, and the agent's events `tool.started`, `tool.completed` and `tool.failed` name it that way too; the server is called with the name it gave. The agent sends the model's arguments as they are: the tool's input schema is the server's, and the server checks them. The model gets back the tool's structured content as JSON, if it has any, and otherwise the text of its content; images and other items that aren't text are not passed on. A tool that reports a failure emits `tool.failed`, with the error `The tool reported a failure`, and the model gets what the tool said.
- **Agents as tools.** An agent in `Tools` runs as an agent does, with its own model, instructions, tools and limits, and gives back only its answer. Agents can't be each other's tools in a cycle: `tessere validate` reports `DSL_REFERENCE_CYCLE`.

**Limits.** A run that goes over a limit fails:

- `maxTurns` counts the model's replies, the one that repeats an answer of the wrong shape too.
- `timeout` covers the whole run, with its tools. When it is over, the agents the run called end too, as `AGENT_CANCELLED`, and so do the calls of the prompt steps in its tools' workflows; the other steps of those workflows finish on their own.
- `tokenBudget` counts the tokens of every model call of the run, read and written, those read from the provider's cache included: the run's own, those of the agents it calls, and those of the prompt steps in its tools' workflows. It is checked before each call, so a run can go over it by the calls in flight when it runs out. An agent without one draws on the budget of the agent that called it, if that has one.

An agent's run fails with one of these codes, in `agent.failed`, and in the error its caller gets: a handler answers 500, with `request.failed` and the reason `agent`, and an [AgentStep](#agentstep) fails with the same error.

| Code                                                    | When                                                                                                                                                                               |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_TURN_LIMIT`                                      | The model didn't answer within `maxTurns` turns                                                                                                                                    |
| `AGENT_TIMEOUT`                                         | The run took longer than `timeout`                                                                                                                                                 |
| `AGENT_BUDGET`                                          | The `tokenBudget` was used up before a call                                                                                                                                        |
| `AGENT_CANCELLED`                                       | Nobody follows the run any more, as when the client of a [Stream](#stream) went away, or the run of the agent that called it ended. It emits `agent.cancelled`, not `agent.failed` |
| `AGENT_TOOLS_UNAVAILABLE`                               | A connector's tools can't be listed, a tool in `include` isn't listed, or a tool's name, with the prefix, isn't 1 to 64 letters, digits, `_` and `-`                               |
| `AGENT_TOOL_CONFLICT`                                   | Two of the run's tools have the same name. Give a connector's tools a `prefix`                                                                                                     |
| `MODEL_CALL_FAILED`, `MODEL_REFUSED`, `MODEL_TRUNCATED` | The model's call failed, the model declined to answer, or its reply was cut off ([AnthropicModel](#anthropicmodel))                                                                |
| `WORKFLOW_INVALID_RESULT`                               | The answer didn't match the `Result`, twice                                                                                                                                        |
| None                                                    | `messages` doesn't give a list of `{ role, text }`, or a tool's `params` doesn't give an object                                                                                    |

Values that `Params` and `Result` mark `sensitive` are left out of `agent.started` and `agent.completed`. What the model said is only in `message.generated`, at `trace`, since it can hold personal data.

### AgentStep

Runs an agent, and stores its answer in the state under the step's id: a string, or the value the agent's `Result` describes. It takes an id. [Manifest](../packages/components/agent/manifest.yaml)

| Attribute     | Value                                                                                                                                 | Required | Expression |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                                                                                |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                  |          | At start   |
| `condition`   | `true` or `false`: whether the step runs. Without it, the step always runs                                                            |          | Per step   |
| `Result`      | A [schema](#schemas) of the value the step stores, which the value is checked against ([What a step produces](#what-a-step-produces)) |          | —          |
| `agent`       | A reference to an agent                                                                                                               | Yes      | —          |
| `params`      | The agent's parameters; as an object, its keys are checked against its `Params`                                                       |          | Per step   |

```text
AgentStep(advice)
  agent = @packaging-advisor
  params
    items = {{ state.order.items }}
```

The agent checks its parameters as it does for a handler. If it rejects them, the step fails with `WORKFLOW_STEP_INVALID_PARAMS`, as a [WorkflowStep](#workflowstep) does, and so does the workflow that runs it: the script gave the wrong values, so an HTTP listener answers 500, not 400. If the agent's run fails, the step fails with the agent's error, such as `AGENT_TIMEOUT`. What the agent's `Result` marks `sensitive` is left out of the step's `step.completed`.

### PromptStep

Asks a model once, without tools, and stores its answer in the state under the step's id: the text, or the value its `Result` describes. It takes an id. [Manifest](../packages/components/agent/manifest.yaml)

| Entry          | Value                                                                                                     | Required | Expression |
| -------------- | --------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| `description`  | String                                                                                                    |          | —          |
| `logLevel`     | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                      |          | At start   |
| `condition`    | `true` or `false`: whether the step runs. Without it, the step always runs                                |          | Per step   |
| `model`        | A reference to a model                                                                                    | Yes      | —          |
| `instructions` | String: the system prompt. Without it, none                                                               |          | At start   |
| `prompt`       | Any value, made into text: the message. It reads `config`, `params` and `state`, as any step does         | Yes      | Per step   |
| `Result`       | A [schema](#schemas) of the answer, which the model is asked for, and which the answer is checked against |          | —          |

```text
PromptStep(category)
  model = @claude
  instructions = "Classify the customer's message."
  prompt = {{ params.message }}
  Result
    category: "order" | "complaint" | "other"
```

- Without a `Result`, the step stores the model's text. With one, the text is read as JSON and checked, with the schema's defaults applied. An answer that doesn't match gets one more call, in which the model is told what is wrong with it; a second one that doesn't match fails the step.
- The step fails with `MODEL_CALL_FAILED`, `MODEL_REFUSED` or `MODEL_TRUNCATED` when the model's call does ([AnthropicModel](#anthropicmodel)). Its only time limit is the model's `timeout`.
- In a workflow that an agent runs as a tool, the step spends from the agent's `tokenBudget`, and fails with `AGENT_BUDGET` when nothing is left. When the agent's run ends, the step's call is stopped, and the step fails with `AGENT_CANCELLED`.

### McpListener

Lets agents elsewhere use workflows and agents as tools, over the Model Context Protocol. It takes an id, which is also the name the server gives itself. [An McpListener at a glance](#an-mcplistener-at-a-glance) shows every entry in its place. [Manifest](../packages/components/listener-mcp/manifest.yaml)

| Entry                   | Value                                                                                                           | Required | Default                           | Expression  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------- | ----------- |
| `description`           | String                                                                                                          |          |                                   | —           |
| `Session`               | Attributes of each request's session, from `request`                                                            |          |                                   | Per request |
| `Config.port`           | Integer, 0 to 65535. With `0` the system picks a free port, which the system log names when the listener starts | Yes      |                                   | At start    |
| `Config.host`           | The address to listen on                                                                                        |          | `0.0.0.0`                         | At start    |
| `Config.path`           | The path MCP requests are sent to. Starts with `/`                                                              |          | `/mcp`                            | At start    |
| `Config.drainTimeout`   | Milliseconds that requests in progress get to finish when the service stops, 0 or more                          |          | `10000`                           | At start    |
| `Config.allowedHosts`   | The host names clients reach the listener by, below                                                             |          | Below                             | At start    |
| `Config.allowedOrigins` | The host names of the web pages that may call it, below                                                         |          | `localhost`, `127.0.0.1`, `[::1]` | At start    |
| `Tools`                 | One or more of `Workflow(@id)` and `Agent(@id)`, each once, below                                               | Yes      |                                   |             |

The listener serves MCP's Streamable HTTP transport at `http://<host>:<port><path>`, and nothing else: a client sends each request as a `POST` to exactly that path, and gets its answer as a stream of server-sent events. It keeps no sessions between requests, so every request stands alone, and a client needs no `initialize` first. It introduces itself with its id as its name, and offers tools only: `initialize`, `ping`, `tools/list` and `tools/call` are answered, any other method with the error `Method not found`.

| A request                                                           | Gets                                  |
| ------------------------------------------------------------------- | ------------------------------------- |
| To another path, also the path with a `/` after it                  | 404, `{ "message": "Not Found" }`     |
| From a web page, or for a host, that it doesn't allow, below        | 403, with the JSON-RPC error `-32000` |
| A `GET` or a `DELETE`                                               | 405, with `Allow: POST`               |
| That doesn't accept both `application/json` and `text/event-stream` | 406                                   |
| Whose body isn't JSON                                               | 400, with the JSON-RPC error `-32700` |

**Host and Origin.** A web page in a browser on the listener's machine, or its network, could reach the listener under a name of its own, through DNS rebinding, and call its tools. So the listener refuses a request whose `Origin` header names a web page that `allowedOrigins` doesn't allow, or isn't an origin, such as `null`, and one whose `Host` header names a host that `allowedHosts` doesn't allow. It answers with a 403 and `{ "jsonrpc": "2.0", "error": { "code": -32000, "message": "Invalid Origin: evil.example" }, "id": null }`, without reading its body, and reports it as `request.rejected`, a warning, with the `reason`, `host` or `origin`, and the request's `host` and `origin`. A request without an `Origin` header passes, since only browsers send one: a client that is not a web page, such as Claude Code or another service, isn't refused for it.

| Setting          | Holds                                                                                                                                                                                                                                                                                                                          | Unless given                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `allowedHosts`   | Host names, such as `mcp.example.com`, and IP addresses, an IPv6 one with or without brackets, compared with the `Host` header without its port, in any case                                                                                                                                                                   | On a loopback address, in `127.0.0.0/8` or `::1`, such as with `host = "127.0.0.1"` or `"localhost"`: `localhost`, `127.0.0.1` and `[::1]`. On another, such as `0.0.0.0`: every host, since DNS or a gateway gives it names it can't know |
| `allowedOrigins` | The host names of web pages, compared with the `Origin` header's without its scheme and port, so `app.example.com` allows `https://app.example.com` and `http://app.example.com:8080`. A browser extension by its id, or every extension of a browser by its scheme, as `moz-extension://*`, but not `http://*` or `https://*` | `localhost`, `127.0.0.1` and `[::1]`, on any address                                                                                                                                                                                       |

Each is a list, as `["mcp.example.com", "localhost"]`, or one text with commas between them, as an environment variable holds it. An entry with a scheme, a port or a path, such as `https://mcp.example.com` or `localhost:8090`, and a setting without entries, are errors: the service doesn't start. A listener on a loopback address behind a gateway on the same machine that passes on the name it was called by allows that name: `allowedHosts = "mcp.example.com"`. A test's call of a tool isn't checked (`inject`), since it is no HTTP request.

These checks keep web pages out, not other clients. The listener doesn't check who calls it: put it behind a gateway that does, or give it a `host` that only trusted clients reach. When the service stops, it takes no new requests, lets those in progress finish for `drainTimeout` milliseconds, and then closes the connections still open, with a warning in the system log.

Each MCP request, a `tools/list` as much as a `tools/call`, is handled in an execution of its own, with a session id of its own: the session ties together the records of one request, not the requests of one client. `Session` adds values to it from `request`, as an [HttpListener](#httplistener)'s does, and every record of the request holds them, those of the tool's workflow and of its connectors too. To tell clients apart, map a header they send, as in `client = {{ request.headers["x-client-id"] }}`. An attribute whose value is undefined is left out. One named `id` is left out too, and reported as `session.unmapped`, since the id is Tessere's; `tessere validate` doesn't report it. If `Session` fails, the request is still handled, in a session with only its `id`, the listener reports `session.unmapped`, and a tool whose `params` read the session is rejected.

`request` holds the MCP request's `method`, `path` and `headers`, with lower-case names. It has no body: the arguments of a call reach the workflow or agent as its parameters, and nothing else reads them.

**Tools.** Each entry of `Tools` offers one workflow or agent as a tool:

| Attribute     | Value                                                                                                              | Default                       | Expression  |
| ------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------- | ----------- |
| `description` | String: what clients are told the tool does                                                                        | The workflow's or agent's own | —           |
| `params`      | An object: values for parameters that clients neither choose nor see. Its keys are `Params` of what the tool calls | None                          | Per request |
| `Progress`    | What a client that asks for progress is told of the run, below                                                     | Nothing                       |             |

What a client sees of a tool, in `tools/list`:

| Of the tool    | Is                                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`         | The id of the workflow or agent                                                                                                                                                                                    |
| `description`  | The tool's `description`, else the workflow's or agent's, else empty                                                                                                                                               |
| `inputSchema`  | Its `Params`, as JSON Schema, without the keys of the tool's `params`. Without `Params`, an object without properties. `Params` that aren't an object, such as `Params: string`, are asked for as `{ "value": … }` |
| `outputSchema` | Its `Result`, as JSON Schema, when that is an object. Left out otherwise                                                                                                                                           |

The listener says nothing else of a tool, such as whether it only reads.

A tool's `params` read `config`, `request` and `session`, and are evaluated for each request, for a `tools/list` too. A key of them is bound for every request: the client doesn't see the parameter, and a value it sends for it is replaced. If the value is undefined for a request, such as one read from a header the request doesn't have, a call of the tool is rejected, as `tool.rejected` with the reason `mapping`, and its workflow or agent doesn't run. Write these expressions so that they can't fail, as in `{{ request.headers["x-customer-id"]?.trim() }}`: one that fails rejects a call in the same way, but makes `tools/list` fail as a whole for that request, with the expression's error as the message the client gets.

**A call.** A call of a tool runs its workflow or agent with the client's arguments, and the tool's `params` over them. What the client gets:

| What happens                                                              | The client gets                                                                                                                            | Event                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| The workflow or agent gives its result                                    | `content`: one `text` item, the result as JSON, a string in quotes too. `structuredContent`: the result itself, when it is an object       | `tool.completed`                     |
| It rejects the arguments                                                  | `isError`, and as text `{ "error": "The arguments are not valid", "problems": [...] }`, each problem with its `path`, `code` and `message` | `tool.rejected`, reason `parameters` |
| A key of the tool's `params` has no value, or an expression of them fails | `isError`, and `{ "error": "The arguments could not be mapped" }`. Nothing runs                                                            | `tool.rejected`, reason `mapping`    |
| The workflow or agent fails                                               | `isError`, and `{ "error": "The tool failed" }`, without details                                                                           | `tool.failed`, with the error        |
| The listener has no tool of that name                                     | A JSON-RPC error, code `-32602`: `There is no tool '<name>'`                                                                               | `tool.rejected`, reason `unknown`    |

A result marked `isError` is an answer, which the calling agent reads and can act on, such as by correcting its arguments. Why a tool failed is only in the app log.

**Progress.** A tool's `Progress` block lets a client follow a call. It takes no id.

| Attribute | Value                                                                                                    | Default |
| --------- | -------------------------------------------------------------------------------------------------------- | ------- |
| `events`  | A list of the names of events to send, such as `"step.completed"`. A `*` stands for one word: `"step.*"` | None    |
| `nested`  | Whether the events of the workflows and agents the call runs, at any depth, are sent too                 | `false` |

| Entry    | Holds                                                   |
| -------- | ------------------------------------------------------- |
| `Events` | [Event](#event) blocks, each with an id, tried in order |

A client asks for progress by giving a `progressToken`, a string or a number, in the `_meta` of its `tools/call`. It then gets one `notifications/progress` for each event the block lets through, in the order they happened, before the result and in the same response. Without a token, or for a tool without the block, it gets the result only. A notification holds the client's `progressToken`, `progress`, which counts the notifications of the call from 1, and a `message`, a string:

| The event is taken by                             | `message`                                                                                                             |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| A name in `events`                                | The event's message, its name and its public data: `The step completed (step.completed) {"duration":4.5}`             |
| An `Event` block whose `data` gives a string      | That string                                                                                                           |
| An `Event` block whose `data` gives another value | The value as JSON                                                                                                     |
| An `Event` block without `data`                   | The JSON of `{ "type", "component", "workflow", "step", "message", "data" }`, with only the public fields of its data |

The first `Event` block that takes an event and whose `condition` holds sends it, and it isn't sent again for its name in `events`. A block's id is not sent: it names the block in `progress.event.failed`, which the listener reports when one of the block's expressions fails, and nothing is sent for that event. An `Event` block's expressions read `event`, and also `config`, `request` and `session`.

The events in reach are those emitted while the tool's own workflow or agent runs, once it has accepted its parameters. With `nested`, those of the workflows and agents it runs are added. `tessere validate` reports a name in `events` or `on` that no block declares. There is no `nestedText`: an agent's text isn't sent over MCP, which has no way to stream a tool's result.

#### An McpListener at a glance

Every entry of an `McpListener` in its place. `quote` and `name-of` are workflows of the service, and `assistant` is an agent.

```text
// In Service. The id is required, and is the name the server gives itself.
McpListener(tools)
  // Optional. A string, never an expression.
  description = "Tools for agents elsewhere"

  // Required. Each value may be an expression, evaluated once, at start, reading config.
  Config
    // Required. 0 to 65535; 0 picks a free port.
    port = {{ config.mcp_port }}
    // Optional. Default "0.0.0.0".
    host = "127.0.0.1"
    // Optional. Starts with /. Default "/mcp".
    path = "/mcp"
    // Optional. Milliseconds, 0 or more. Default 10000.
    drainTimeout = 1000
    // Optional. Host names, a list or one text with commas. Default: on a loopback address localhost,
    // 127.0.0.1 and [::1], on another every host.
    allowedHosts = ["localhost", "mcp.example.com"]
    // Optional. Host names of web pages, or a scheme as moz-extension://*. Default localhost, 127.0.0.1, [::1].
    allowedOrigins = "localhost, app.example.com"

  // Optional. Per request, reading config and request (method, path, headers). Not an attribute named id.
  Session
    client = {{ request.headers["x-client-id"] }}

  // Required, at least one entry. Each workflow or agent once.
  Tools
    // The tool's name is the id.
    Workflow(@quote)
      // Optional. A string, never an expression. Default: the workflow's description.
      description = "Quotes the cost of shipping a parcel"
      // Optional. Per request, reading config, request and session. Keys are Params of the workflow.
      params
        customerId = {{ session.client }}

      // Optional. Takes no id.
      Progress
        // Optional. Names of events; a * stands for one word.
        events = ["step.*", "workflow.completed", "call.completed"]
        // Optional. Default false.
        nested = true

        // Optional. Event blocks, tried in order. Each needs an id, without a dot.
        Events
          Event(status)
            // Required. An event's name, or with a *, several. Never an expression.
            on = "step.started"
            // Optional. Per event, reading event, config, request and session.
            condition = {{ event.step === "cost" && session.client === "c1" }}
            // Optional. Per event. A string is the message; anything else is sent as JSON.
            data = {{ `Asking the shipping server for ${request.headers["x-client-id"]} (${config.port})` }}
          Event(raw)
            on = "step.completed"
          Event(obj)
            on = "workflow.completed"
            data
              done = true
              seconds = {{ event.data.duration / 1000 }}
              result = {{ event.data.result }}

    Workflow(@name-of)

    Agent(@assistant)
```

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

In that execution the listener runs the schedule's workflow or agent, and keeps its result as `workflow` or `agent`. Nothing waits for the answer, so each time ends with an event: `run.completed`, `run.failed` or `run.skipped` ([ScheduleListener events](#schedulelistener-events)).

A run never starts before its time. A run that starts late, such as after the host was suspended, runs once, and the times missed meanwhile, or while the service wasn't running, aren't run. Every instance of a service runs every schedule: turn the schedules off with `enabled` on all instances but one. A service on [several workers](#running-on-several-workers) runs them in its first worker only.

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

A `ScheduleListener` and its schedules at a glance:

```text
// Takes an id. Only Schedules is required.
ScheduleListener(jobs)
  description = "The nightly jobs"         // optional
  enabled = {{ config.run_schedules }}     // optional, default true; at start. false: none of its schedules is due
  Config                                   // optional
    timezone = "Europe/Amsterdam"          // optional, default "UTC"; at start. For the schedules that name none
    drainTimeout = 10_000                  // optional, milliseconds, 0 or more, default 10000; at start
  Session                                  // optional; per run; reads config and schedule
    job = {{ schedule.id }}
  Schedules                                // required, at least one
    Schedule(daily-report)                 // takes an id, unique in the listener
      description = "Yesterday's sales"    // optional
      cron = "0 7 * * MON-FRI"             // required; five fields, or six with seconds first; at start
      timezone = "Europe/London"           // optional, default the listener's; at start
      overlap = "skip"                     // optional: "skip" (the default) or "allow"
      enabled = true                       // optional, default true; at start
      Workflow(@send-sales-report)         // exactly one of Workflow(@id) and Agent(@id)
        params                             // per run; reads config, schedule and session
          day = {{ schedule.date }}
```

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

| `file.`    | Value                                                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `watcher`  | The id of the watcher that handles it                                                                                             |
| `event`    | `created`, `changed` or `deleted`                                                                                                 |
| `path`     | The file's path relative to the root, such as `inbox/order-7.json`                                                                |
| `name`     | Its name, such as `order-7.json`                                                                                                  |
| `dir`      | Its directory relative to the root, such as `inbox`, or `.` for the root                                                          |
| `ext`      | String: its last extension, with the dot: `.json`, `.gz` for `a.tar.gz`, and `""` for a name without one or a name such as `.env` |
| `size`     | Integer: its size in bytes, when the change was seen. Absent, not `null`, for `deleted`                                           |
| `modified` | String: when it was last modified, ISO 8601 in UTC. Absent for `deleted`                                                          |
| `time`     | String: when the listener handed the change on, after `settle`, ISO 8601 in UTC                                                   |

`Session` adds attributes to the session of each change, as an [HttpListener](#httplistener)'s does for a request, from `config` and `file`: an attribute whose value is undefined is left out, and one named `id`, or a `Session` that fails, is reported as `session.unmapped` while the change is still handled. Every record of the run holds the session.

In that execution the listener runs the watcher's workflow or agent. Nothing reads its result: it shows in the `workflow.completed` or `agent.completed` event, and in a test as `reply.result`. Nothing waits for the answer either, so each change ends with an event: `run.completed` or `run.failed` ([FilesystemListener events](#filesystemlistener-events)). The listener doesn't read the file: a workflow reads it with a [FilesystemConnector](#filesystemconnector) whose root is the same, which takes `file.path` as it is.

The listener does nothing to a file after its run, whatever the outcome: it doesn't move, delete or mark it, and it runs nothing again. A file whose run failed stays where it is, and is handled again only when it changes, if its watcher takes `changed`, or when the service starts again, if its watcher has `existing = true`. Filing a file away, such as moving it to `done/`, is a step of the workflow.

- **Files still being written** aren't handled until their size has stayed the same for `settle` milliseconds, counted from when the file last changed. So `file.time` is at least `settle` later than `file.modified` for a file that was just written, and a file moved in with an older modification time can be handled sooner. `settle` doesn't delay a `deleted`, nor the files that are there when the listener starts, which are handled at once. A file written under another name and renamed into place is complete as soon as it appears, so `settle = 0` is safe when every writer does that.
- **What counts as a change.** `created` is a file the listener hasn't seen, `changed` one whose size or modification time differs from what it last saw, and `deleted` one it saw that is gone. A file written again with the same size and time is no change. The files there at the start are seen, with or without `existing`, so changing one later is `changed` and deleting it `deleted`. Directories are never changes: a watcher on a marker file covers a batch delivered as a directory.
- **The changes to one file** are handled one after another, in the order they were seen. While a `changed` waits, a further `changed` of the same file takes its place: one run, with the later `size`, `modified` and `time`. A `changed` whose run has started absorbs nothing, and neither does a `created` or a `deleted`. At most `concurrency` runs happen at once, across all watchers; the changes beyond that wait, without limit, and start in the order their files were first seen.
- **A move** within the watched directories is `deleted` at the old path and `created` at the new one, for the watchers that match each, and the file keeps its `modified`. Moving a directory does so for each file in it. A file moved out of the watched directories is only `deleted`, and one moved in only `created`.
- **`poll`** replaces the system's notifications with a look at the files every `poll` milliseconds. With notifications, the listener also looks once more a second after it starts and after a directory appears, for what the notifications missed.
- **Links** aren't reported, and linked directories aren't looked into, so nothing outside the root is seen. A directory a watcher watches that is a link stops the service from starting.
- **While the service is stopped**, nothing is seen. A watcher with `existing = true` handles the files there when the listener starts.
- **Every instance** that watches a shared directory sees every change: turn the listener off with `enabled` on all instances but one. A service on [several workers](#running-on-several-workers) watches in its first worker only.

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                                                                        | How it shows                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id, `Config.root` or `Watchers`; an unknown entry; a literal out of range; two watchers with one id; a watcher without a call or with two; `params` that aren't the `Params` of what is called; an expression where none is allowed, or one that reads a name not in scope | `DSL_` diagnostics                                                                                                                            |
| When the service starts | A `Config` value from an expression that isn't of its type, such as `enabled` that is neither `true` nor `false`                                                                                                                                                                     | `Cannot build FilesystemListener 'inbox' at index.tess:17:3: enabled must be a boolean, not 'no'`                                             |
|                         | A pattern that isn't one (see [Watcher](#watcher))                                                                                                                                                                                                                                   | `Cannot build FilesystemListener/Watcher 'orders' at index.tess:15:7: The pattern '../inbox/*.json' leaves the root, in the watcher 'orders'` |
|                         | A root that doesn't exist, unless `createRoot = true`, or that isn't a directory                                                                                                                                                                                                     | `The root '/var/spool/orders' does not exist`                                                                                                 |
|                         | A directory to watch that is, or lies behind, a link                                                                                                                                                                                                                                 | `The filesystem listener 'inbox' cannot watch 'box', which leads through a link: watch where the link points`                                 |

The root is looked for even when `enabled = false`: an instance that watches nothing still needs it, or `createRoot = true`. `createRoot` also creates the directories above the root. A root may itself be a link to a directory.

When the service stops, the listener stops watching, drops the changes that haven't started, and lets the runs in flight finish for up to `drainTimeout` milliseconds. The changes that are dropped are not kept anywhere: after a restart their files are handled only by a watcher with `existing = true`. A run that is still going after `drainTimeout` is not cancelled; it goes on for as long as the process lives. The listener writes these records to the system log:

| Level   | Message                                                      | Data                                                                                                  |
| ------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `info`  | `The filesystem listener started`                            | `listener`, `root`, `watching`: the directories and files it watches, `watchers`                      |
| `info`  | `The filesystem listener is disabled, so it watches nothing` | `listener`                                                                                            |
| `warn`  | `Changes that had not started were dropped`                  | `listener`, `count`                                                                                   |
| `warn`  | `Runs were still going after the drain timeout`              | `listener`, `drainTimeout`, `paths`                                                                   |
| `error` | `The filesystem listener could not watch`                    | `listener`, `error`, `code`, such as `ENOSPC` when the host's limit on watched directories is reached |
| `error` | `A run for a file failed unexpectedly`                       | `listener`, `watcher`, `path`, `error`, `stack`                                                       |
| `info`  | `The filesystem listener stopped`                            | `listener`                                                                                            |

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

A change is handled by the first watcher, in order, for which all of these hold; a change for which none does is left out, without an event:

1. it is enabled;
2. its `on` takes the kind of change;
3. for a file that was there when the listener started: it has `existing = true`;
4. one of its `paths` matches the file's path;
5. none of its `ignore` patterns does.

So a watcher that matches a path but doesn't take the kind of change doesn't keep the change from the watchers after it. A file that is there at the start is a `created` change, so `existing = true` needs `created` in `on`, and such a file can go to a later watcher than the one that takes it when it arrives.

`paths`, `ignore`, `on` and `existing` are written as literals: an expression there is a `DSL_NOT_ALLOWED` error. `enabled` is evaluated at start and reads `config`. A watcher's id is unique in its listener, and is what `file.watcher` and the events' `watcher` hold.

`Workflow(@id)` and `Agent(@id)` take one entry, `params`, as a [Handler](#handler)'s call does: an object, whose keys and literals `tessere validate` checks against the `Params` of what is called, or one expression, such as `params = {{ ({ path: file.path }) }}`, which is checked only when it runs. It reads `config`, `file` and `session`. Parameters that can't be evaluated, or that the workflow or agent rejects, are a mistake in the script, and end the run with `run.failed`.

| Pattern              | Matches                                                      |
| -------------------- | ------------------------------------------------------------ |
| `config/prices.yaml` | That one file                                                |
| `inbox/*.json`       | The JSON files directly in `inbox/`                          |
| `inbox/**/*.csv`     | The CSV files in `inbox/` and every directory below it       |
| `inbox/*.{json,csv}` | Either                                                       |
| `report-??.txt`      | `report-01.txt`, but not `report-1.txt`                      |
| `inbox/[ab]*.json`   | The JSON files in `inbox/` whose names start with `a` or `b` |
| `*.json`             | The JSON files directly in the root                          |
| `**`                 | Any file under the root                                      |

`ignore` takes the same patterns. On Linux, upper and lower case differ. A special character can't be escaped, since `\` is refused. A name that starts with a dot, as temporary files' do, is matched only by a pattern that names the dot, such as `inbox/.*`. A pattern that names no file, such as `.`, also stops `tessere run`. A pattern that is absolute, that holds `..` or `\`, or that starts with `!` stops `tessere run` with an error that names the watcher and its line; `tessere validate` doesn't check them yet. Only the directory part of each pattern is watched, such as `inbox` for `inbox/*.json`, and one that doesn't exist yet is watched for.

A `FilesystemListener` and its watchers at a glance:

```text
// Takes an id.
FilesystemListener(inbox)
  description = "Text"                   // optional
  enabled = {{ config.watch_files == "true" }}  // optional, default true, at start
  Config                                 // required; every value may be an expression, evaluated at start
    root = {{ config.files_root }}       // required
    createRoot = false                   // optional, default false
    settle = 2000                        // optional, milliseconds, 0 or more, default 2000
    poll = 0                             // optional, milliseconds, 0 or more, default 0
    concurrency = 4                      // optional, 1 or more, default 4
    drainTimeout = 10_000                // optional, milliseconds, 0 or more, default 10000
  Session                                // optional; per change; reads config and file
    file = {{ file.path }}
  Watchers                               // required, at least one
    Watcher(orders)                      // takes an id, unique in the listener
      description = "Text"               // optional
      paths = ["inbox/*.json", "inbox/**/*.csv"]  // required, at least one pattern; literals
      ignore = ["inbox/drafts/**"]       // optional; literals
      on = ["created", "changed", "deleted"]      // optional, default ["created", "changed"]
      existing = false                   // optional, default false; a literal
      enabled = true                     // optional, default true, at start
      Workflow(@import-order)            // exactly one of Workflow(@id) and Agent(@id)
        params                           // optional; per change; reads config, file and session
          path = {{ file.path }}
          name = {{ file.name }}
          event = {{ file.event }}
```

### KafkaListener

Consumes the messages of [Apache Kafka](https://kafka.apache.org) topics, as a member of a consumer group, and runs a workflow or agent for each. It takes an id. A draft, described in [the proposal](proposals/kafka.md). [Manifest](../packages/components/listener-kafka/manifest.yaml)

| Entry                   | Value                                                                                                                                                                                                | Required | Default           | Expression  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------- | ----------- |
| `description`           | String                                                                                                                                                                                               |          |                   | —           |
| `enabled`               | Boolean: whether it consumes anything                                                                                                                                                                |          | `true`            | At start    |
| `Session`               | Attributes of each message's session, from `message`                                                                                                                                                 |          |                   | Per message |
| `Config`                | The settings of [Connecting to Kafka](#connecting-to-kafka), of which `brokers` is required, and those below                                                                                         | Yes      |                   | At start    |
| `Config.groupId`        | String: the consumer group it is a member of. Each listener should have one of its own                                                                                                               | Yes      |                   | At start    |
| `Config.clientId`       | The name it gives Kafka, which the brokers' logs and quotas use                                                                                                                                      |          | The listener's id | At start    |
| `Config.startFrom`      | `latest` or `earliest`: where it starts in a partition for which its group has no offset, or one Kafka no longer keeps: with the messages that come next, or with the oldest Kafka holds             |          | `latest`          | At start    |
| `Config.groupProtocol`  | `classic`, or `consumer`, the group protocol of KIP-848, for clusters of Kafka 4.0 or later                                                                                                          |          | `classic`         | At start    |
| `Config.sessionTimeout` | Integer, milliseconds, 1 or more: how long the group waits for a member that stopped sending heartbeats before it gives the member's partitions to others. Not with `consumer`, whose brokers set it |          | `45000`           | At start    |
| `Config.concurrency`    | Integer, 1 or more: how many messages it handles at the same time, each of a partition of its own                                                                                                    |          | `10`              | At start    |
| `Config.drainTimeout`   | Integer, milliseconds, 0 or more: how long runs in progress get to finish when the service stops, or when the group takes their partitions away                                                      |          | `10000`           | At start    |
| `Config.verify`         | Boolean: whether it checks, when the service starts, that its topics and dead-letter topics exist                                                                                                    |          | `true`            | At start    |
| `Routes`                | [Route](#routes-of-a-kafkalistener) blocks: the topics it reads, and what it runs for their messages                                                                                                 | Yes      |                   | Per message |

Each message a route takes is handled in an execution of its own, as a request is, with `message` in scope:

| `message.`  | Value                                                                                                                                                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `topic`     | The topic it came from                                                                                                                                                                                                                       |
| `partition` | Integer: its partition                                                                                                                                                                                                                       |
| `offset`    | Integer: its offset in the partition                                                                                                                                                                                                         |
| `key`       | Its key, read as its routes' `keyFormat` says; `null` for none                                                                                                                                                                               |
| `value`     | Its value, read as its routes' `format` says; `null` for none, as a tombstone has none                                                                                                                                                       |
| `headers`   | An object: each header's value by its name, as a text, or, for a name that comes more than once, a list of its texts, in order. Names keep their case, as Kafka keeps it, so read them as they are sent: `message.headers["correlation-id"]` |
| `timestamp` | String: when its producer made it, or when Kafka appended it, as its topic says, ISO 8601 in UTC                                                                                                                                             |

How keys and values are read, by format:

| Format   | Reads                                                                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json`   | Its JSON, in UTF-8. An empty value is `null`. A number is read as JavaScript reads one, so an integer beyond 2<sup>53</sup> is rounded: read such ids with `text`    |
| `text`   | A text in UTF-8                                                                                                                                                      |
| `base64` | Any bytes, as a text in Base64, for values that aren't text: a workflow can hand them on, such as to a FilesystemConnector that writes them with `format = "base64"` |

A key or a value that its format can't read, such as one that isn't JSON, gets the message rejected, with the reason `format`, rather than its run started. A header's bytes that aren't UTF-8 are read as U+FFFD, so that a header no workflow reads never stops a message.

`Session` adds attributes to the session of each message, as an [HttpListener](#httplistener)'s does for a request, from `config` and `message`: an attribute whose value is undefined is left out, and one named `id`, or a `Session` that fails, is reported as `session.unmapped` while the message is still handled. Every record of the run holds the session. A route's `condition` and its call's `params` read `config`, `message` and `session`.

In that execution the listener runs the route's workflow or agent. Nothing reads its result: it shows in the `workflow.completed` or `agent.completed` event, and in a test as `reply.result`. Nothing waits for the answer either, so each message ends with an event: `message.skipped`, `message.completed`, `message.rejected` or `message.failed`, but for one still waiting to run again when the service stops ([KafkaListener events](#kafkalistener-events)).

- **Order.** The messages of a partition are handled one after another, in the order of their offsets, and at most `concurrency` at once, each of a partition of its own. A message waiting to run again holds up its partition, and only its partition. The listener reads ahead: when 50 messages of a partition are waiting, it stops reading the partition until half of them have been handled.
- **At least once.** A message's offset is committed once its handling has ended: completed, skipped, given up or sent to its dead-letter topic. Commits go to Kafka once a second, when the group takes a partition away, unless it was lost, and when the service stops. So a message can be handled twice: after a crash, after a commit Kafka refused, or when the group took its partition away while its run went on past `drainTimeout`. Make the workflows idempotent, by keying what they do on the message's `topic`, `partition` and `offset`, or on an id the message holds.
- **Groups.** Every `KafkaListener` with the same `groupId`, on every instance of a service and in every one of its [workers](#running-on-several-workers), is a member of the group, and Kafka gives each partition of the topics to one member. A member beyond the topics' partitions gets none, and waits.
- **Rebalances.** When the group takes partitions away, as when a member joins or leaves, the listener drops the messages of those partitions that haven't started, ends their waits, lets their runs in progress finish for up to `drainTimeout`, commits what has finished, and then lets the partitions go. Only the partitions that move to another member are taken away, with `classic`, whose assignor is cooperative-sticky, as with `consumer`, so the others go on being handled meanwhile.
- **Turned off.** A listener whose `enabled` is false joins no group. Its messages wait in Kafka, and are handled from where its group left off once it is on.
- **Stopping.** When the service stops, the listener stops reading, drops the messages it read ahead, which its group reads again, ends every wait, lets the runs in progress finish for up to `drainTimeout`, commits what has finished, and leaves its group. A run still going after `drainTimeout` isn't cancelled: it goes on for as long as the process lives, and its message is handled again.

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                                                                                                                                                       | How it shows                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id, `brokers`, `groupId` or `Routes`; an unknown entry; a literal of the wrong type, out of range, or not among the values an entry takes; two routes with one id; a route without a `topic`, without a call or with two; `params` that aren't the `Params` of what is called; an expression where none is allowed, or one that reads a name not in scope | `DSL_` diagnostics. A route that can never take a message, after one of its topic without a `condition`, is a `DSL_NO_EFFECT` warning                                                                                |
| When the service starts | Connection settings that don't go together ([Connecting to Kafka](#connecting-to-kafka)); `sessionTimeout` with `groupProtocol = "consumer"`; two routes of a topic with different formats; a route whose failure settings don't go together                                                                                                                        | `Cannot build KafkaListener/Route 'placed' at index.tess:10:7: The route 'placed': retryCount is used only with onFailure = "skip" or "dead-letter": with "retry", a message is tried again until its run completes` |
|                         | With `verify`, a topic or a dead-letter topic that doesn't exist                                                                                                                                                                                                                                                                                                    | `Cannot start KafkaListener 'fulfilment': the topic 'shop.ordrs' of the route 'placed' doesn't exist`                                                                                                                |
|                         | Brokers it can't reach, within about 30 seconds, or credentials Kafka refuses                                                                                                                                                                                                                                                                                       | `KafkaListener 'fulfilment' could not connect to Kafka: broker transport failure`                                                                                                                                    |

The listener writes these records to the system log:

| Level           | Message                                                                                 | Data                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `info`          | `The Kafka listener started`                                                            | `listener`, `group`, `topics`, `partitions`: those the group gave it, as `topic/partition`                          |
| `info`          | `The Kafka listener is disabled, so it consumes nothing`                                | `listener`                                                                                                          |
| `info`          | `Partitions were assigned`                                                              | `listener`, `partitions`                                                                                            |
| `info`          | `Partitions were revoked`                                                               | `listener`, `partitions`, `lost`: whether the group took them without waiting, as from a member it couldn't reach   |
| `warn`          | `The Kafka listener has no partitions yet, and goes on waiting for them`                | `listener`, `group`: after a minute without any, when the service starts anyway                                     |
| `warn`          | `Runs were still going after the drain timeout`                                         | `listener`, `drainTimeout`, `partitions`                                                                            |
| `warn`          | `The Kafka listener could not commit its offsets`                                       | `listener`, `partitions`, `error`. Their messages are handled again by whoever reads them next                      |
| `warn`          | `The Kafka listener could not leave its group cleanly`                                  | `listener`, `error`                                                                                                 |
| `warn`          | `KafkaListener 'fulfilment': sasl = "plain" without ssl sends the password unencrypted` | `listener`. When the service starts                                                                                 |
| `warn`, `error` | `The Kafka client reported a problem`                                                   | `listener`, `message`: what the client that reads reports, at its level, such as a broker it lost and reconnects to |
| `warn`          | `The Kafka client reported an error`                                                    | `listener`, `error`: what the client that sends dead letters reports, at most once a minute for one error           |
| `error`         | `The Kafka listener could not send a message to its dead-letter topic, and tries again` | `listener`, `route`, `topic`, `message`: where it came from, as `topic/partition/offset`, `error`                   |
| `error`         | `A Kafka message failed unexpectedly`                                                   | `listener`, `topic`, `partition`, `offset`, `error`, `stack`                                                        |
| `info`          | `The Kafka listener stopped`                                                            | `listener`, `dropped`: the messages read ahead that hadn't started                                                  |

#### Routes of a KafkaListener

A topic a [KafkaListener](#kafkalistener) reads, which of its messages to take, and the workflow or agent to run for each. It takes an id.

| Entry                           | Value                                                                                                               | Required         | Default | Expression  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------- | ------- | ----------- |
| `description`                   | String                                                                                                              |                  |         | —           |
| `topic`                         | String: the topic it reads, by its exact name                                                                       | Yes              |         | At start    |
| `condition`                     | `true` or `false`: whether it takes a message. Without it, it takes every message that no route before it took      |                  |         | Per message |
| `format`                        | `json`, `text` or `base64`: how its topic's values are read                                                         |                  | `json`  | —           |
| `keyFormat`                     | `json`, `text` or `base64`: how its topic's keys are read                                                           |                  | `text`  | —           |
| `onFailure`                     | `retry`, `skip` or `dead-letter`: what happens to a message whose run fails, or that is rejected (below)            |                  | `retry` | —           |
| `retryDelay`                    | Integer, milliseconds, 0 or more, before the first retry; each retry after it waits twice as long as the one before |                  | `1000`  | —           |
| `maxRetryDelay`                 | Integer, milliseconds, 0 or more: the longest wait between two attempts                                             |                  | `60000` | —           |
| `retryCount`                    | Integer, 0 or more: retries before `skip` or `dead-letter` give a message up. Not with `retry`                      |                  | `3`     | —           |
| `deadLetter`                    | String: the topic to which `dead-letter` sends a message it gives up. Required with `dead-letter`, and only with it |                  |         | At start    |
| `Workflow(@id)` or `Agent(@id)` | What it runs, with `params` from `config`, `message` and `session`                                                  | Yes, exactly one |         | Per message |

```text
KafkaListener(fulfilment)
  Config
    brokers = {{ config.kafka.brokers }}
    groupId = "fulfilment"

  Routes
    Route(placed)
      topic = "shop.orders"
      condition = {{ message.headers.type === "OrderPlaced" }}
      onFailure = "dead-letter"
      deadLetter = "shop.orders.dead"

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
          items = {{ message.value.items }}

    Route(cancelled)
      topic = "shop.orders"
      condition = {{ message.headers.type === "OrderCancelled" }}

      Workflow(@stop-fulfilment)
        params
          orderId = {{ message.key }}
```

The routes of a message's topic are tried in the order the script gives them, and the first whose `condition` holds takes the message. A message no route takes is skipped: committed, with a `message.skipped` at `debug`. The routes of one topic read it alike, with the same `format` and `keyFormat`, since each message is read once, before a route takes it, so a message that can't be read is rejected by the first route of its topic.

A message a route takes ends in one of these outcomes:

- **`completed`**: its workflow or agent finished.
- **`rejected`**: it can't be handled as it is, so running it again would only fail again: its key or value can't be read in its format (`format`), the route's `condition` threw (`condition`), its `params` can't be mapped (`mapping`), or its workflow or agent refused them (`parameters`).
- **`failed`**: its workflow or agent failed.

What happens next is the route's `onFailure`:

| `onFailure`         | A run that failed                                                                                                                       | A message that was rejected                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `retry`, by default | Runs again after `retryDelay`, then after twice as long each time, up to `maxRetryDelay`, until it completes, while its partition waits | Stops its partition: nothing after it is handled until a script handles it, or the group's offset is moved past it |
| `skip`              | Runs again up to `retryCount` times, then is given up, and committed                                                                    | Is given up at once, and committed                                                                                 |
| `dead-letter`       | Runs again up to `retryCount` times, then is sent to the topic `deadLetter` names, and committed                                        | Is sent to the topic `deadLetter` names at once, and committed                                                     |

- **`retry` loses nothing.** A message is either handled or still in its topic, and the order of its partition holds, since the messages after it wait. A partition that waits shows as the group's lag, and in the app log, which has a `message.retried` for each attempt, and a `message.rejected` for a partition that stops.
- **A partition that stopped** at a rejected message waits for the script to change, since a restart would reject the message again. A script that maps it, or gives the route an `onFailure` of `skip` or `dead-letter`, frees it. So does moving the group's offset past the message with Kafka's own tools, such as `kafka-consumer-groups.sh --reset-offsets`, while the service is stopped.
- **`skip` loses the message**, unless someone sends it again from its topic, which keeps it until its retention ends. `message.failed` or `message.rejected` says so, at `error`.
- **`dead-letter` parks the message.** It is sent to the dead-letter topic as it came, with its key, value and headers, and with these headers added, so that it can be looked into, and sent back once its cause is fixed:

  | Header                                                                                                          | Value                                                                                                                               |
  | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
  | `tessere.original.topic`, `tessere.original.partition`, `tessere.original.offset`, `tessere.original.timestamp` | Where it came from, and its timestamp, ISO 8601 in UTC                                                                              |
  | `tessere.consumer.group`                                                                                        | The listener's group                                                                                                                |
  | `tessere.route`                                                                                                 | The route that gave it up                                                                                                           |
  | `tessere.reason`                                                                                                | `format`, `condition`, `mapping`, `parameters`, `workflow` or `agent`                                                               |
  | `tessere.error`                                                                                                 | The error's code, if it has one, and its message, as `CODE: message`, or, for a rejected message, its problems: never a stack trace |
  | `tessere.attempts`                                                                                              | How many times its workflow or agent ran: 0 for a rejected message                                                                  |

  The message is committed only once the dead-letter topic has it. If the send fails, its partition waits, and the listener tries again, with the route's delays, writing each failure to the system log. A message sent to a dead-letter topic leaves the order of its key: the messages with the same key after it are handled while it waits there.

- **A fault the script didn't cause**, such as an execution that can't be started, is written to the system log with its error, and reported as a `message.retried` with the reason `internal`. Whatever the route's `onFailure`, the message is handled again from the start after the route's delays, and its partition waits, so that no commit passes it.
- **A rejection is an error.** Parameters that can't be mapped, or that the workflow or agent rejects, are a mistake in the script, as they are for an HTTP listener, which answers them with 500 (LSN-009). A message that can't be read in its format is its producer's, but no producer learns that its message was rejected.

### AmqpListener

Consumes the messages of queues on a broker that speaks [AMQP 1.0](https://docs.oasis-open.org/amqp/core/v1.0/os/amqp-core-overview-v1.0-os.html), such as RabbitMQ 4, ActiveMQ Classic or ActiveMQ Artemis, and runs a workflow or agent for each. It takes an id. A draft, described in [the proposal](proposals/amqp.md). [Manifest](../packages/components/listener-amqp/manifest.yaml)

| Entry                 | Value                                                                                                                          | Required | Default | Expression  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------- | ------- | ----------- |
| `description`         | String                                                                                                                         |          |         | —           |
| `enabled`             | Boolean: whether it consumes anything. While it is off, its messages wait in their queues                                      |          | `true`  | At start    |
| `Session`             | Attributes of each message's session, from `message`                                                                           |          |         | Per message |
| `Config`              | The settings of [Connecting to an AMQP broker](#connecting-to-an-amqp-broker), of which `brokers` is required, and those below | Yes      |         | At start    |
| `Config.prefetch`     | Integer, 1 or more: how many messages of each address the broker may send it ahead of their settlement                         |          | `10`    | At start    |
| `Config.concurrency`  | Integer, 1 or more: how many messages it handles at the same time, of all its addresses                                        |          | `10`    | At start    |
| `Config.drainTimeout` | Integer, milliseconds, 0 or more: how long runs in progress get to finish when the service stops                               |          | `10000` | At start    |
| `Routes`              | [Route](#routes-of-an-amqplistener) blocks: the addresses it reads, and what it runs for their messages                        | Yes      |         | Per message |

Each message a route takes is handled in an execution of its own, as a request is, with `message` in scope:

| `message.`                                | Value                                                                                                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `address`                                 | The address it came from, as its routes name it                                                                                                      |
| `value`                                   | Its body, read as its routes' `format` says; `null` for none                                                                                         |
| `messageId`, `correlationId`              | Its message id and correlation id, as texts: a number as its digits, a UUID in its usual form, and bytes in Base64; `null` for none                  |
| `subject`, `replyTo`, `to`, `contentType` | Its properties of these names, as texts; `null` for none                                                                                             |
| `properties`                              | An object: its application properties, by name                                                                                                       |
| `annotations`                             | An object: its message annotations, by name, such as RabbitMQ's `x-exchange` and `x-routing-key`, the exchange and routing key it was published with |
| `durable`                                 | Boolean: whether its publisher had the broker keep it on disk                                                                                        |
| `priority`                                | Integer: its priority; 4, AMQP's default, for none                                                                                                   |
| `deliveryCount`                           | Integer: how many of its deliveries failed before, as the broker counts them: 0 the first time                                                       |
| `creationTime`                            | String: when its publisher made it, ISO 8601 in UTC; `null` for none                                                                                 |

How bodies are read, by format. A body is the bytes of one data section or several, as the [AmqpConnector](#amqpconnector) sends it and RabbitMQ gives messages from AMQP 0-9-1 and MQTT, or an AMQP value, as a JMS `TextMessage` or `MapMessage` sends it:

| Format   | Reads                                                                                                                                                                                                                                                                                              |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json`   | The JSON of its bytes, in UTF-8, or of a text value. An empty body is `null`. Any other value, such as a map or a list, is read as it is: a time as ISO 8601, bytes in Base64. A number is read as JavaScript reads one, so an integer beyond 2<sup>53</sup> is rounded: read such ids with `text` |
| `text`   | Its bytes as a text in UTF-8, or a text value                                                                                                                                                                                                                                                      |
| `base64` | Its bytes, or a text value's in UTF-8, as a text in Base64, for bodies that aren't text: a workflow can hand them on, such as to a FilesystemConnector that writes them with `format = "base64"`                                                                                                   |

A body that its format can't read, such as one that isn't JSON, gets the message rejected, with the reason `format`, rather than its run started. A property or an annotation is read as a value of the script, as a `json` body's value is.

`Session` adds attributes to the session of each message, as an [HttpListener](#httplistener)'s does for a request, from `config` and `message`: an attribute whose value is undefined is left out, and one named `id`, or a `Session` that fails, is reported as `session.unmapped` while the message is still handled. Every record of the run holds the session. A route's `condition` and its call's `params` read `config`, `message` and `session`.

In that execution the listener runs the route's workflow or agent. Nothing reads its result: it shows in the `workflow.completed` or `agent.completed` event, and in a test as `reply.result`. Nothing waits for the answer either, so each message ends with an event: `message.unmatched`, `message.completed`, `message.requeued`, `message.rejected` or `message.failed`, but for one still waiting to run again when the service stops ([AmqpListener events](#amqplistener-events)).

- **Settled once handled.** A message is settled only once its handling has ended, as the [route](#routes-of-an-amqplistener) says: accepted, which has the broker delete it; rejected, which has it dead-letter the message, or drop it where its queue has no dead-letter target; or, under `requeue`, given back, with its failed delivery counted. So a message is never lost while it is handled, but can be handled twice: after a crash, or a connection lost before the broker had the outcome, the broker delivers it again, to this consumer or another. Make the workflows idempotent, by keying what they do on the message's `messageId`, or on an id the message holds.
- **Reading ahead.** The broker sends each address's messages ahead, until `prefetch` of them aren't settled, and the listener starts them in the order they came, `concurrency` at most at once. A message waiting to run again keeps its place among both until it is settled, so messages that all wait hold up the others: as they should, when what fails is a database that every run needs.
- **Order.** With `concurrency` above 1, messages run side by side, and finish in any order. For the messages of a queue to be handled one after another, in order, give the listener `concurrency = 1` and `prefetch = 1`, keep the route's `onFailure` at `retry`, so that a message that fails is run again before the next one, and have the queue let one consumer at a time read it, as RabbitMQ's `x-single-active-consumer` does, since every worker and instance of the service is a consumer.
- **Consumers.** Every `AmqpListener`, on every instance of a service and in every one of its [workers](#running-on-several-workers), is a consumer of its addresses, and the broker gives each message of a queue to one of them.
- **Lost deliveries.** When the connection is lost, the messages in flight can't be settled any more, and the broker delivers them again: a run of one that is in progress goes on, but its outcome is dropped, and one waiting to run again stops waiting. So does a message the broker takes back itself, as RabbitMQ's quorum queues do with a message a consumer holds longer than their consumer timeout, from RabbitMQ 4.3. Once the connection is back, the listener reads again; an address the broker detaches, as when its queue is deleted, is attached again, after a delay that grows to a minute.
- **Turned off.** A listener whose `enabled` is false reads nothing, and its messages wait in their queues.
- **Stopping.** When the service stops, the listener stops reading, releases the messages it holds that haven't started, which the broker delivers again without counting them as failed, ends every wait, releasing its message too, lets the runs in progress finish for up to `drainTimeout`, settling each, and closes its connection. A run still going after `drainTimeout` isn't cancelled: it goes on for as long as the process lives, and the broker, which never had its outcome, delivers its message again.

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                                                                                                                                               | How it shows                                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id, `brokers` or `Routes`; an unknown entry; a literal of the wrong type, out of range, or not among the values an entry takes; two routes with one id; a route without an `address`, without a call or with two; `params` that aren't the `Params` of what is called; an expression where none is allowed, or one that reads a name not in scope | `DSL_` diagnostics. A route that can never take a message, after one of its address without a `condition`, is a `DSL_NO_EFFECT` warning                                                                 |
| When the service starts | Connection settings that don't go together ([Connecting to an AMQP broker](#connecting-to-an-amqp-broker)); two routes of an address with different formats; a route whose failure settings don't go together                                                                                                                                               | `Cannot build AmqpListener/Route 'placed' at index.tess:10:7: The route 'placed': retryCount is used only with onFailure = "reject" or "skip": with "retry", a message is run again until it completes` |
|                         | No broker it can reach within 30 seconds, or a user the broker refuses                                                                                                                                                                                                                                                                                      | `AmqpListener 'fulfilment' could not connect to the broker rabbit:5672: the broker refused to let it sign in (SASL outcome 1)`                                                                          |
|                         | An address the broker refuses, as RabbitMQ refuses a queue that doesn't exist                                                                                                                                                                                                                                                                               | `AmqpListener 'fulfilment' could not read '/queues/shop.ordrs': no queue 'shop.ordrs' in vhost '/'`                                                                                                     |

The listener writes these records to the system log, and those of its connection ([Connecting to an AMQP broker](#connecting-to-an-amqp-broker)):

| Level   | Message                                                                                | Data                                                                              |
| ------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `info`  | `The AMQP listener started`                                                            | `listener`, `addresses`                                                           |
| `info`  | `The AMQP listener is disabled, so it consumes nothing`                                | `listener`                                                                        |
| `warn`  | `The AMQP broker detached a receiver, which is attached again`                         | `listener`, `address`, `error`, `delay`: milliseconds before it is attached again |
| `info`  | `The AMQP broker attached a receiver again`                                            | `listener`, `address`                                                             |
| `warn`  | `Runs were still going after the drain timeout`                                        | `listener`, `drainTimeout`, `running`: how many                                   |
| `warn`  | `AmqpListener 'fulfilment': sasl = "plain" without ssl sends the password unencrypted` | `listener`. When the service starts                                               |
| `error` | `An AMQP message failed unexpectedly`                                                  | `listener`, `address`, `messageId`, `error`, `stack`                              |
| `info`  | `The AMQP listener stopped`                                                            | `listener`, `released`: the messages it held that hadn't started                  |

#### Routes of an AmqpListener

An address an [AmqpListener](#amqplistener) reads, which of its messages to take, and the workflow or agent to run for each. It takes an id.

| Entry                           | Value                                                                                                               | Required         | Default | Expression  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------- | ------- | ----------- |
| `description`                   | String                                                                                                              |                  |         | —           |
| `address`                       | String: the address it reads, as the broker names it ([Addresses](#addresses-of-amqp-brokers))                      | Yes              |         | At start    |
| `condition`                     | `true` or `false`: whether it takes a message. Without it, it takes every message that no route before it took      |                  |         | Per message |
| `format`                        | `json`, `text` or `base64`: how its address's bodies are read                                                       |                  | `json`  | —           |
| `onFailure`                     | `retry`, `requeue`, `reject` or `skip`: what happens to a message whose run fails, or that is rejected (below)      |                  | `retry` | —           |
| `retryDelay`                    | Integer, milliseconds, 0 or more, before the first retry; each retry after it waits twice as long as the one before |                  | `1000`  | —           |
| `maxRetryDelay`                 | Integer, milliseconds, 0 or more: the longest wait between two attempts                                             |                  | `60000` | —           |
| `retryCount`                    | Integer, 0 or more: retries before `reject` or `skip` give a message up. Only with those                            |                  | `3`     | —           |
| `Workflow(@id)` or `Agent(@id)` | What it runs, with `params` from `config`, `message` and `session`                                                  | Yes, exactly one |         | Per message |

```text
AmqpListener(fulfilment)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}

  Routes
    Route(placed)
      address = "/queues/shop.orders"
      condition = {{ message.subject === "OrderPlaced" }}
      onFailure = "reject"

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
          items = {{ message.value.items }}

    Route(cancelled)
      address = "/queues/shop.orders"
      condition = {{ message.subject === "OrderCancelled" }}

      Workflow(@stop-fulfilment)
        params
          orderId = {{ message.value.orderId }}
```

The routes of a message's address are tried in the order the script gives them, and the first whose `condition` holds takes the message. A message no route takes is rejected, with a `message.unmatched` at `warn`, so that the broker dead-letters it. The routes of one address read it alike, with the same `format`, since each message is read once, before a route takes it, so a message that can't be read is rejected by the first route of its address.

A message a route takes ends in one of these outcomes:

- **`completed`**: its workflow or agent finished.
- **`rejected`**: it can't be handled as it is, so running it again would only fail again: its body can't be read in its format (`format`), the route's `condition` threw (`condition`), its `params` can't be mapped (`mapping`), or its workflow or agent refused them (`parameters`).
- **`failed`**: its workflow or agent failed.

What happens next is the route's `onFailure`:

| `onFailure`         | A run that failed                                                                                                                                  | A message that was rejected       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `retry`, by default | Runs again after `retryDelay`, then after twice as long each time, up to `maxRetryDelay`, until it completes, while the listener holds the message | Is rejected                       |
| `requeue`           | Goes back to the broker, which counts the failed delivery, and delivers it again, to this consumer or another                                      | Is rejected                       |
| `reject`            | Runs again up to `retryCount` times, then is rejected                                                                                              | Is rejected at once               |
| `skip`              | Runs again up to `retryCount` times, then is given up, and accepted                                                                                | Is given up at once, and accepted |

- **A rejected message is the broker's to dead-letter.** RabbitMQ sends it to its queue's dead-letter exchange, `x-dead-letter-exchange`, with the annotation `x-opt-deaths`, saying where it came from; ActiveMQ to its dead-letter queue or address. A queue without one drops it. The rejection says why, as AMQP's error `amqp:internal-error`, whose description is the reason and its problems, such as `format: its body is not JSON, as json reads it`.
- **`retry` holds the message.** While it waits, it isn't settled, so the broker gives it to no one else, and the messages after it are handled, as long as `concurrency` leaves room. A message keeps its order only as **Order** above says.
- **`requeue` leaves it to the broker**, whose settings decide what comes next: a RabbitMQ quorum queue dead-letters a message after its delivery limit, 20 failed deliveries by default, and, from RabbitMQ 4.3, with its delayed retry turned on, waits longer before each delivery after a failed one; ActiveMQ follows its redelivery policy. Where the broker sets no limit, a message that always fails goes round for ever.
- **`skip` loses the message.** `message.failed` or `message.rejected` says so, at `error`.
- **A fault the script didn't cause**, such as an execution that can't be started, is written to the system log with its error, and reported as a `message.retried` with the reason `internal`. Whatever the route's `onFailure`, the message is handled again from the start after the route's delays, while the listener holds it.
- **A rejection is an error.** Parameters that can't be mapped, or that the workflow or agent rejects, are a mistake in the script, as they are for an HTTP listener, which answers them with 500 (LSN-009). A message that can't be read in its format is its publisher's, but no publisher learns that its message was rejected.

### GrpcListener

Serves the unary methods of [gRPC](https://grpc.io) services, as their `.proto` files declare them, and runs a workflow or agent for each call. It takes an id. A draft, described in [the proposal](proposals/grpc.md). [Manifest](../packages/components/listener-grpc/manifest.yaml)

| Entry                      | Value                                                                                                                                                                                               | Required | Default   | Expression |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ---------- |
| `description`              | String                                                                                                                                                                                              |          |           | —          |
| `Session`                  | Attributes of each call's session, from `request` and `metadata`                                                                                                                                    |          |           | Per call   |
| `Config`                   | The listener's settings, below                                                                                                                                                                      | Yes      |           | At start   |
| `Config.port`              | Integer, 1 to 65535: the port it listens on                                                                                                                                                         | Yes      |           | At start   |
| `Config.host`              | String: the address it listens on, such as `127.0.0.1` to take calls only from this machine                                                                                                         |          | `0.0.0.0` | At start   |
| `Config.proto`             | The text of the `.proto` file that declares the services, read with `%file("orders.proto")%`, or a list of them, for a file that imports others ([Messages of gRPC calls](#messages-of-grpc-calls)) | Yes      |           | —          |
| `Config.drainTimeout`      | Integer, milliseconds, 0 or more: how long the calls in progress get to finish when the service stops, after which they are cancelled                                                               |          | `10000`   | At start   |
| `Config.maxMessageSize`    | Integer, bytes, 1 or more: the largest request message it takes. A larger one is answered `RESOURCE_EXHAUSTED`                                                                                      |          | `4194304` | At start   |
| `Config.health`            | Boolean: whether it serves gRPC's health service (below)                                                                                                                                            |          | `true`    | At start   |
| `Config.reflection`        | Boolean: whether it serves server reflection (below)                                                                                                                                                |          | `false`   | At start   |
| `Config.tlsCert`           | Its certificate chain, in PEM, with `tlsKey`, to serve TLS. Without them, it serves without TLS                                                                                                     |          |           | At start   |
| `Config.tlsKey`            | The private key of `tlsCert`, in PEM, from a secret: `%secret(NAME)%`                                                                                                                               |          |           | At start   |
| `Config.tlsCa`             | The certificate of the authority whose client certificates it takes, in PEM                                                                                                                         |          |           | At start   |
| `Config.requireClientCert` | Boolean: whether a client must show a certificate that `tlsCa` signed: mutual TLS                                                                                                                   |          | `false`   | At start   |
| `Handlers`                 | [Handler](#handlers-of-a-grpclistener) blocks, each with an id, which run only where a route refers to one, as `Handler(@id)`                                                                       |          |           | Per call   |
| `Responders`               | [Responders](#responders-of-a-grpclistener), each with an id, that replace the answers the listener gives itself, or that handlers reuse, as `Responder(@id)`                                       |          |           | Per call   |
| `Routes`                   | [Route](#routes-of-a-grpclistener) blocks: the methods it serves, one each                                                                                                                          | Yes      |           | Per call   |

It serves the services of which a route serves a method, and every method of them: one that no route serves, such as a streaming one, is answered `UNIMPLEMENTED`. A call of a service it doesn't serve is answered `UNIMPLEMENTED` by gRPC itself, and gives no event.

Each call is handled in an execution of its own, as a request is, with these in scope:

| Name       | Value                                                                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`  | The request message, by the JSON names of its fields, such as `request.customerId` for `customer_id` ([Messages of gRPC calls](#messages-of-grpc-calls)) |
| `metadata` | The call's metadata, by lower-case name, such as `metadata["x-request-id"]` ([Metadata of gRPC calls](#metadata-of-grpc-calls))                          |

`Session` adds attributes to the session of each call, as an [HttpListener](#httplistener)'s does for a request, from `config`, `request` and `metadata`: an attribute whose value is undefined is left out, and one named `id`, or a `Session` that fails, is reported as `session.unmapped` while the call is still handled. Every record of the call holds the session.

A call is answered by its route's [handlers](#handlers-of-a-grpclistener), which run in order until one answers, as an [HttpListener](#httplistener)'s do. Their expressions read `config`, `request`, `metadata` and `session`, and `vars`, what the handlers before them kept, and `workflow` or `agent`, the result of the workflow or agent the handler called. A handler of the listener's `Handlers` runs where a route refers to it, as `Handler(@check-token)` below, so that several routes check their calls the same way.

```text
GrpcListener(orders)
  Config
    port = {{ Number(config.grpc_port) }}
    proto = %file("orders.proto")%

  Session
    requestId = {{ metadata["x-request-id"] }}

  Handlers
    Handler(check-token)
      Workflow(@check-token)
        params
          token = {{ metadata.authorization?.replace(/^Bearer /i, "") }}

      Responders
        Responder(unauthenticated)
          condition = {{ !workflow.valid }}
          code = "UNAUTHENTICATED"
          message = "A valid bearer token is required"

  Routes
    Route(place-order)
      method = "shop.v1.Orders/PlaceOrder"

      Handlers
        Handler(@check-token)
        Handler
          Workflow(@place-order)
            params
              customerId = {{ request.customerId }}
              items = {{ request.items }}

          Responders
            Responder(out-of-stock)
              condition = {{ workflow.outOfStock.length > 0 }}
              code = "FAILED_PRECONDITION"
              message = {{ `Out of stock: ${workflow.outOfStock.join(", ")}` }}
            Responder(placed)
              body
                orderId = {{ workflow.orderId }}
```

- **Health.** With `health`, it serves [gRPC's health service](https://github.com/grpc/grpc/blob/master/doc/health-checking.md), `grpc.health.v1.Health`, which Kubernetes' gRPC probes ask. It says `SERVING` for the whole server, the service `""`, and for each service it serves, while it is started, and `NOT_SERVING` once it stops; it answers `NOT_FOUND` for any other service.
- **Reflection.** With `reflection`, it serves [server reflection](https://github.com/grpc/grpc/blob/master/doc/server-reflection.md), `v1` and `v1alpha`, with which tools such as [grpcurl](https://github.com/fullstorydev/grpcurl) and Postman list its services, and call them, without the `.proto` files. It describes only the services it serves, but to whoever can reach the port, so it is off by default.
- **TLS.** With `tlsCert` and `tlsKey`, it serves TLS, and nothing else. With `tlsCa` too, it asks each client for a certificate that `tlsCa` signed, and with `requireClientCert`, it refuses a client without one: mutual TLS.
- **Workers.** Every [worker](#running-on-several-workers) of a service runs the listener, and each connection reaches one of them. Nothing is kept between calls.
- **Deadlines.** A call whose client goes away, or whose deadline passes, before it is answered, ends as `request.cancelled`, and nothing is sent. Its run goes on to its end, since a run can't be cancelled yet.
- **Stopping.** When the service stops, the listener says `NOT_SERVING` to the health service, takes no more calls, and lets those in progress finish, for up to `drainTimeout`, after which it cancels them.
- **Streaming methods** are not available yet: a route can't serve one.

Calls of the health service and of reflection aren't executions, and give no event.

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | How it shows                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id, `port`, `proto` or `Routes`; an expression in `proto`; an unknown entry; a literal of the wrong type, out of range, or not among the values an entry takes, such as a `method` that isn't `<package>.<Service>/<Method>` or a `code` gRPC doesn't have; a route without `Handlers`; a handler with both a workflow and an agent; a handler or responder of the listener without an id, or two with one id; a `Handler(@id)` or `Responder(@id)` that names none of the listener's; `params` that aren't the `Params` of what is called; an expression that reads a name not in scope | `DSL_` diagnostics. A responder after one without a `condition`, which can never answer, is a `DSL_NO_EFFECT` warning                                                                                                             |
| When the service starts | `.proto` files that can't be read; a route's `method` that they don't declare, or that is streaming; two routes of one method; a responder with a `body` and a `code` other than `OK`; TLS settings that don't go together                                                                                                                                                                                                                                                                                                                                                                         | `Cannot build GrpcListener 'orders' at index.tess:10:3: GrpcListener 'orders', route 'place': the .proto files declare no method 'shop.v1.Orders/PlaceOrdr'. They declare 'shop.v1.Orders/PlaceOrder', 'shop.v1.Orders/GetOrder'` |
|                         | A port it can't listen on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `GrpcListener 'orders' can't listen on 0.0.0.0:50051: …`                                                                                                                                                                          |

The listener writes these records to the system log:

| Level   | Message                                                          | Data                                                              |
| ------- | ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| `info`  | `The gRPC listener started`                                      | `listener`, `host`, `port`, `services`; `tls`, when it serves TLS |
| `warn`  | `Calls still in progress were cancelled after the drain timeout` | `listener`, `drainTimeout`                                        |
| `error` | `A gRPC call failed unexpectedly`                                | `listener`, `route`, `method`, `error`, `stack`                   |
| `info`  | `The gRPC listener stopped`                                      | `listener`                                                        |

#### Routes of a GrpcListener

A method a [GrpcListener](#grpclistener) serves, and the handlers that answer its calls. It takes an id.

| Entry         | Value                                                                                                                                                    | Required          | Default | Expression |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------- | ---------- |
| `description` | String                                                                                                                                                   |                   |         | —          |
| `method`      | String: the method, as `<package>.<Service>/<Method>`, such as `shop.v1.Orders/PlaceOrder`: a unary method of a service of the listener's `.proto` files | Yes               |         | —          |
| `Handlers`    | [Handler](#handlers-of-a-grpclistener) blocks, run in order until one answers; `Handler(@id)` runs the listener's handler with that id                   | Yes, at least one |         | Per call   |

A call of a route's method ends in one of these ways, each with its event ([GrpcListener events](#grpclistener-events)):

| What happens                                                                              | Answer             | Event                                                                 |
| ----------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------- |
| A handler's responder answers                                                             | Its own            | `request.completed`, whatever its code                                |
| The request message can't be read                                                         | `INVALID_ARGUMENT` | `request.rejected`, reason `decoding`                                 |
| A handler's `params` can't be mapped                                                      | `INTERNAL`         | `request.failed`, reason `mapping`: a mistake in the script           |
| Its workflow or agent rejects them                                                        | `INTERNAL`         | `request.failed`, reason `parameters`: a mistake in the script        |
| Its workflow or agent fails                                                               | `INTERNAL`         | `request.failed`, reason `workflow` or `agent`                        |
| Its `store` fails, or gives no object                                                     | `INTERNAL`         | `request.failed`, reason `store`                                      |
| No responder of the handler that called answers, no handler answers, or a responder fails | `INTERNAL`         | `request.failed`, reason `responder`                                  |
| A responder's `body` or `metadata` doesn't fit                                            | `INTERNAL`         | `request.failed`, reason `response`                                   |
| Something fails that the script didn't cause                                              | `INTERNAL`         | `request.failed`, reason `internal`, with the error in the system log |
| The client goes away, or the deadline passes, first                                       | Nothing is sent    | `request.cancelled`                                                   |

The listener's own answers name only their status, as `Invalid argument`, `Internal error`, and `Method not implemented` for a method no route serves, never what went wrong, which is in the event. A responder of the listener can replace each ([Responders of a GrpcListener](#responders-of-a-grpclistener)).

#### Handlers of a GrpcListener

One step of answering a call, as an [HttpListener](#handler)'s handler is, without `Validators`: the `.proto` checks every request message. It calls a workflow or an agent, if it has a call, keeps values in `vars`, and answers with the first of its responders whose condition holds. It takes an id in the listener's `Handlers`, where a route refers to it by that id, and may take one in a route. A handler's id is the `handler` of the call's [events](#grpclistener-events), so give the handlers of a route that has several of them ids, to see in the log which one answered.

| Attribute | Value                                                                                      | Expression |
| --------- | ------------------------------------------------------------------------------------------ | ---------- |
| `store`   | An object: values to add to `vars`, for the handler's responders and the handlers after it | Per call   |

| Entry        | Holds                                                                                                                        | Required               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `Workflow`   | The call of a workflow: `Workflow(@id)`, with its `params` below it. Its result is `workflow`                                | At most one of the two |
| `Agent`      | The call of an agent: `Agent(@id)`, with its `params` below it. Its result is `agent`                                        | At most one of the two |
| `Responders` | [Responder](#responders-of-a-grpclistener) blocks, tried in order; `Responder(@id)` is the listener's responder with that id | Yes, at least one      |

A call's `params` are checked as those of an [HttpListener's handler](#handler) are, against the `Params` of what it calls, and so is what the handler's own `Responders` read of its result. A handler does three things in this order, and each reads what the ones before it left:

1. Its call. `params` is evaluated, the workflow or agent runs, and its result becomes `workflow` or `agent`, for this handler's `store` and responders.
2. Its `store`. Each key it gives is added to `vars`, replacing a key of that name. A key whose value is undefined is left out; `null` is kept.
3. Its `Responders`, in order, which read `vars` with what this handler stored.

A `store` that fails, or that doesn't give an object, ends the call `INTERNAL` (`request.failed`, reason `store`), without trying the responders. When none of the responders of a handler answers, the next handler runs, with what its `store` kept in `vars`, as an [HttpListener's](#handler) does, and when the last handler doesn't answer, the call is answered `INTERNAL` (`request.failed`, reason `responder`). The next handler sees `workflow` and `agent` as undefined: the result of a call is for its own handler. A handler without a call only runs its `store` and tries its responders, such as one that refuses a call without a request id.

A handler of the listener without a call can keep what the route's own handler needs, and answer with a responder of the listener that other handlers reuse:

```text
GrpcListener(orders)
  …
  Handlers
    Handler(check-token)
      store
        token = {{ metadata.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}

      Responders
        Responder(@unauthenticated)

  Responders
    Responder(unauthenticated)
      condition = {{ !vars.token }}
      code = "UNAUTHENTICATED"
      message = "A bearer token is required"

  Routes
    Route(place-order)
      method = "shop.v1.Orders/PlaceOrder"

      Handlers
        Handler(@check-token)
        Handler
          // place-order checks the token, with a workflow it calls.
          Workflow(@place-order)
            params
              token = {{ vars.token }}
              items = {{ request.items }}

          Responders
            Responder
              condition = {{ !workflow.authorized }}
              code = "UNAUTHENTICATED"
              message = "A valid bearer token is required"
            Responder
              body
                orderId = {{ workflow.orderId }}
```

#### Responders of a GrpcListener

The answer to a call, given when its `condition` holds. In a [handler](#handlers-of-a-grpclistener)'s `Responders`, its id is optional; in the listener's own, it is required: it names the answer it replaces, or is how a handler reuses it, as `Responder(@id)`.

| Entry       | Value                                                                                                                                                                                                                                     | Required | Default                                       | Expression |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------- | ---------- |
| `condition` | `true` or `false`: whether it answers. Without it, it always does                                                                                                                                                                         |          |                                               | Per call   |
| `code`      | The status it answers with, by name, such as `NOT_FOUND` ([Status codes of gRPC](#status-codes-of-grpc))                                                                                                                                  |          | `OK`, or the status of the answer it replaces | —          |
| `message`   | String: the status message, which a client sees beside a status other than `OK`                                                                                                                                                           |          |                                               | Per call   |
| `body`      | The response message, with `OK`: by the JSON names of its fields, such as `orderId = {{ workflow.orderId }}` below it, or one expression for all of it. It must fit the method's response type. gRPC sends no message with another status |          | The empty message                             | Per call   |
| `metadata`  | An object of texts: metadata to send, by name, as the response's headers with `OK`, and as its trailers with another status ([Metadata of gRPC calls](#metadata-of-grpc-calls))                                                           |          |                                               | Per call   |

A responder of the listener whose id is one of these replaces the answer the listener gives itself; a handler reuses any other, such as `unauthenticated` in the example above, as `Responder(@id)`:

| Id                 | Replaces                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `invalid-argument` | `INVALID_ARGUMENT`, `Invalid argument`: the request message can't be read, or the parameters can't be mapped, or are rejected |
| `unimplemented`    | `UNIMPLEMENTED`, `Method not implemented`: no route serves the method                                                         |
| `internal`         | `INTERNAL`, `Internal error`: a run or a store failed, no handler answered, or something failed that the script didn't cause  |

One answers when its `condition` holds, or it has none, with its own `code`, or the one it replaces; otherwise the listener's own answer stands. One that fails, or whose answer doesn't fit, leaves the plain `INTERNAL`, with `request.failed` and its id. It reads what a handler's responders read, but `workflow`, `agent` and `vars` only once the handlers gave them.

```text
GrpcListener(orders)
  …
  Responders
    Responder(invalid-argument)
      message = "Give the order's customer, and an item or more"
```

### GraphqlListener

Serves a [GraphQL](https://graphql.org) schema over HTTP, as [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/draft/) says, and resolves its fields with workflows and agents, as GraphQL's servers do, with a resolver for each field. It takes an id. A draft, described in [the proposal](proposals/graphql.md). [Manifest](../packages/components/listener-graphql/manifest.yaml)

| Entry                  | Value                                                                                                                                                                   | Required | Default                            | Expression  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- | ----------- |
| `description`          | String                                                                                                                                                                  |          |                                    | —           |
| `Session`              | Attributes of each request's session, from `request`                                                                                                                    |          |                                    | Per request |
| `Config`               | The listener's settings, below                                                                                                                                          | Yes      |                                    | At start    |
| `Config.port`          | Integer, 1 to 65535: the port it listens on                                                                                                                             | Yes      |                                    | At start    |
| `Config.host`          | String: the address it listens on, such as `127.0.0.1` to take requests only from this machine                                                                          |          | `0.0.0.0`                          | At start    |
| `Config.path`          | String: the path it serves GraphQL on. A request to another path is answered `404`                                                                                      |          | `/graphql`                         | At start    |
| `Config.schema`        | The schema it serves, in GraphQL's schema language, read with `%file("schema.graphql")%`, or a list of them, for a schema in several files                              | Yes      |                                    | —           |
| `Config.drainTimeout`  | Integer, milliseconds, 0 or more: how long the requests in progress get to finish when the service stops, after which their connections are closed                      |          | `10000`                            | At start    |
| `Config.maxBodySize`   | Integer, bytes, 1 or more: the largest body it reads. A larger one is answered `413`                                                                                    |          | `1048576`                          | At start    |
| `Config.maxDepth`      | Integer, 1 or more: how deep a request may nest fields, `order { customer { name } }` being three deep, counting through fragments. A deeper one is answered `422`      |          | `10`                               | At start    |
| `Config.introspection` | Boolean: whether it answers introspection, with which tools read the schema (below)                                                                                     |          | `false`, or `true` with `graphiql` | At start    |
| `Config.graphiql`      | Boolean: whether a browser that opens its path gets GraphiQL, in which to read the schema and try requests (below). It turns introspection on                           |          | `false`                            | At start    |
| `Handlers`             | [Handler](#handlers-of-a-graphqllistener) blocks, each with an id, which run only where a resolver refers to one, as `Handler(@id)`                                     |          |                                    | Per field   |
| `Errors`               | [Error](#errors-of-a-graphqllistener) blocks, each with an id, that replace the errors the listener gives itself, or that resolvers and handlers reuse, as `Error(@id)` |          |                                    | Per field   |
| `Queries`              | [Query](#resolvers-of-a-graphqllistener) blocks: the fields of the query type it resolves, one each                                                                     | Yes      |                                    | Per field   |
| `Mutations`            | [Mutation](#resolvers-of-a-graphqllistener) blocks: the fields of the mutation type it resolves, one each                                                               |          |                                    | Per field   |
| `Resolvers`            | [Type](#resolvers-of-a-graphqllistener) blocks: the fields of the schema's other object types it resolves, by type                                                      |          |                                    | Per field   |

A request is a `POST` of JSON to its `path`, `{ "query", "operationName", "variables" }`, as GraphQL's clients send it. The listener reads and checks it, and runs its operation, a query or a mutation, as GraphQL says: it resolves each field that the request reads, those of a query side by side, and those at the top of a mutation one after the other, in order. A field that a resolver resolves runs it, once for each of its values that the request reads.

Each request is handled in an execution of its own, as an HTTP request is, with these in scope:

| Name      | Value                                                                                                                                                                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request` | The request: its `method`, `path` and `headers`, by lower-case name, such as `request.headers.authorization`, and, once its operation is known, `operation`, `query` or `mutation`, and `operationName`, if it has one. Not its document or its variables |
| `args`    | The field's arguments, as GraphQL read them, with their defaults, such as `args.id`                                                                                                                                                                       |
| `parent`  | The object the field is a field of, as its parent field gave it, such as `parent.customerId` for `Order.customer`. `null` for a field of `Query` or `Mutation`                                                                                            |

`Session` adds attributes to the session of each request, as an [HttpListener](#httplistener)'s does, from `config` and `request`, which it reads as the request came in: an attribute whose value is undefined is left out, and one named `id`, or a `Session` that fails, is reported as `session.unmapped` while the request is still handled. Every record of the request holds the session.

A field is resolved by its [resolver](#resolvers-of-a-graphqllistener): its handlers, in order, then the workflow or agent it calls, then its errors, and else its value. Their expressions read `config`, `request`, `session`, `args` and `parent`, and `vars`, what the handlers kept, and `workflow` or `agent`, the result of the call. These are the field's own: the fields resolved beside it, and the other values of it, such as those of each order of a list, don't see them. A handler of the listener's `Handlers` runs where a resolver refers to it, as `Handler(@check-token)` below, so that several resolvers check their requests the same way.

```text
GraphqlListener(api)
  Config
    port = {{ Number(config.graphql_port) }}
    schema = %file("schema.graphql")%
    graphiql = {{ config.graphiql === "true" }}

  Session
    requestId = {{ request.headers["x-request-id"] }}

  Handlers
    Handler(check-token)
      Workflow(@check-token)
        params
          token = {{ request.headers.authorization?.replace(/^Bearer /i, "") }}

      Errors
        Error(unauthenticated)
          condition = {{ !workflow.valid }}
          message = "A valid bearer token is required"
          code = "UNAUTHENTICATED"

  Queries
    Query(order)
      Handlers
        Handler(@check-token)

      Workflow(@get-order)
        params
          orderId = {{ args.id }}

      Errors
        Error(missing)
          condition = {{ workflow.order === null }}
          message = {{ `No order ${args.id}` }}
          code = "NOT_FOUND"

      value = {{ workflow.order }}

  Resolvers
    Type(Order)
      Field(customer)
        Workflow(@get-customer)
          params
            customerId = {{ parent.customerId }}
```

- **Fields without a resolver** read the property of their name of the object their parent field gave, its own properties only, as GraphQL's servers do: `Order.status` reads `parent.status`. A field of `Query` or `Mutation` without a resolver is answered with the error `Not implemented`, whose code is `NOT_IMPLEMENTED`, and the listener warns of each when it starts, with `field.unimplemented`.
- **Values** are checked against their fields' types, and never converted: an `Int` takes a whole number, a `Float` a number, a `String` a text, an `ID` a text or a whole number, a `Boolean` `true` or `false`, an enum the name of one of its values, an object type an object, and a list a list. An interface or a union takes an object that names its type, one of theirs, with `__typename`. A value that doesn't fit fails its field.
- **Errors.** A field that fails, or that an error answers, is `null`, and the response's `errors` hold the error, with the field's `path` and `locations`. `null` in a field that can't be `null` makes its parent `null` in its place, up to the nearest field that can be, as GraphQL says, so that one in a field of `Query` that can't be `null` makes the response's `data` `null`.
- **GraphiQL.** With `graphiql = true`, a `GET` of its `path` whose `Accept` takes `text/html`, as a browser's does, is answered with the page of [GraphiQL](https://github.com/graphql/graphiql), in which to read the schema, with its descriptions, and to write queries and mutations, which it completes as you type, and send them, with headers of your own. The page loads GraphiQL from esm.sh, each file pinned to its version and its hash, so the browser must reach esm.sh; it is never cached, and no other page may frame it. GraphiQL reads the schema by introspection, which `graphiql` turns on, so it is for development, as `graphiql = {{ config.graphiql === "true" }}`; `introspection = false` with it is refused.
- **Introspection** is off by default, unless `graphiql` is on, so that the schema is shown only where you choose: a request for `__schema` or `__type` is answered `422`, and the listener's errors suggest no names. With `introspection = true`, tools such as GraphiQL, Postman and Insomnia read the schema, and complete a query as you type it. `__typename` is always answered.
- **Workers.** Every [worker](#running-on-several-workers) of a service runs the listener, and each connection reaches one of them. Nothing is kept between requests.
- **A client that goes away** before its request is answered ends it as `request.cancelled`. The runs it started go on to their ends, since a run can't be cancelled yet, but no field starts a run after it, and nothing is sent.
- **Stopping.** When the service stops, the listener takes no more requests, and lets those in progress finish, for up to `drainTimeout`, after which it closes their connections.
- **Subscriptions** are not available yet, and neither are queries with `GET`, `@defer` and `@stream`, and batches of requests: a subscription is answered `422`, and the subscription type's fields have no resolvers.

A request is answered with one of these statuses, each with its event ([GraphqlListener events](#graphqllistener-events)). The listener answers those it refuses with GraphQL's errors, `{ "errors": [...] }`, without `data`:

| Status | When                                                                                                                                                                                                                                                                                      | Event                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `200`  | The operation ran, and its response has no errors                                                                                                                                                                                                                                         | `request.completed`                                                               |
| `200`  | With `graphiql`, a `GET` whose `Accept` takes `text/html`: GraphiQL's page                                                                                                                                                                                                                | `graphiql.served`                                                                 |
| `294`  | The operation ran, and its response has errors, of a field that failed or that an error answered. `200` for a client that takes only `application/json` (below)                                                                                                                           | `request.completed`                                                               |
| `404`  | A request to another path                                                                                                                                                                                                                                                                 | `request.unmatched`                                                               |
| `405`  | A method other than `POST`, with `Allow: POST`; with `graphiql`, any other `GET` too, with `Allow: GET, POST`                                                                                                                                                                             | `request.rejected`, reason `method`                                               |
| `406`  | An `Accept` that takes neither `application/graphql-response+json` nor `application/json`                                                                                                                                                                                                 | `request.rejected`, reason `accept`                                               |
| `415`  | A body that isn't `application/json`                                                                                                                                                                                                                                                      | `request.rejected`, reason `media-type`                                           |
| `413`  | A body larger than `maxBodySize`, which isn't read further, and whose connection is closed                                                                                                                                                                                                | `request.rejected`, reason `size`                                                 |
| `400`  | A body that isn't JSON, or a document that can't be parsed                                                                                                                                                                                                                                | `request.rejected`, reason `body` or `syntax`                                     |
| `422`  | A body that isn't a GraphQL request, such as one without a `query`; a document that doesn't match the schema, asks for introspection while it is off, or nests fields deeper than `maxDepth`; an operation that can't be told, or a subscription; or variables that don't fit their types | `request.rejected`, reason `parameters`, `validation`, `operation` or `variables` |
| `500`  | Something failed that the script didn't cause, outside a field                                                                                                                                                                                                                            | `request.failed`, with the error in the system log                                |

It answers with `application/graphql-response+json` a client whose `Accept` names it, as GraphQL's newer clients do, and with `application/json` any other, such as one that sends no `Accept`. Its errors say what is wrong with the request, such as `Cannot query field "colour" on type "Product".`, and name a variable that doesn't fit, and the path in its value, never the value.

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | How it shows                                                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere validate`      | A missing id, `port`, `schema` or `Queries`; an expression in `schema`; an unknown entry; a literal of the wrong type, or out of range; an empty `Queries`, `Mutations`, `Resolvers`, `Handlers` or `Errors`, or a `Type` without a `Field`; two blocks with one id in one of them, such as two `Query(order)`; a resolver or a handler with both a workflow and an agent; a handler or an error of the listener without an id; a `Handler(@id)` or `Error(@id)` that names none of the listener's; `params` that aren't the `Params` of what is called; an expression that reads a name not in scope | `DSL_` diagnostics. An error after one without a `condition`, which can never answer, is a `DSL_NO_EFFECT` warning                              |
| When the service starts | A schema that can't be read; a resolver's field that its type doesn't have, or an id that isn't a field's name; `Mutations` for a schema without a mutation type; a `Type` that isn't an object type of the schema, or is its query, mutation or subscription type; a resolver that calls nothing and has neither a `value` nor a last error without a `condition`; a handler that calls nothing, and has no `store` and no errors; an error without a `message`, but one of the listener's that replaces its own; `introspection = false` with `graphiql = true`                                     | `Cannot build GraphqlListener 'api' at index.tess:10:3: GraphqlListener 'api', Query(ordr): Query has no field ordr. Its fields: order, orders` |
|                         | A port it can't listen on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `GraphqlListener 'api' can't listen on 0.0.0.0:4000: …`                                                                                         |

The listener writes these records to the system log:

| Level   | Message                                                           | Data                                                                                                                              |
| ------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `info`  | `The GraphQL listener started`                                    | `listener`, `host`, `port`, `path`                                                                                                |
| `warn`  | `Requests still in progress were cut off after the drain timeout` | `listener`, `drainTimeout`, `connections`                                                                                         |
| `error` | `A GraphQL request failed unexpectedly`                           | `listener`; what is known of the request or the field, such as `operation`, `operationName`, `field` and `path`; `error`, `stack` |
| `info`  | `The GraphQL listener stopped`                                    | `listener`                                                                                                                        |

#### Resolvers of a GraphqlListener

What resolves one field of a [GraphqlListener](#graphqllistener)'s schema, named by its id, the field's name, as the schema writes it: a `Query`, in the listener's `Queries`, for a field of the query type, such as `Query(order)`; a `Mutation`, in its `Mutations`, for one of the mutation type, such as `Mutation(placeOrder)`; and a `Field`, in a `Type` of its `Resolvers`, for one of another object type, such as `Field(customer)` in `Type(Order)`. A `Type`, named by an object type of the schema, holds a `Field` for each of the type's fields it resolves, written directly in it, and may have a `description`. It can't be an interface or a union, whose fields are resolved on their object types, nor the query, mutation or subscription type.

| Entry         | Value                                                                                                                                   | Required                                                 | Default                | Expression |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------- | ---------- |
| `description` | String                                                                                                                                  |                                                          |                        | —          |
| `Handlers`    | [Handler](#handlers-of-a-graphqllistener) blocks, run in order before its call; `Handler(@id)` runs the listener's handler with that id |                                                          |                        | Per field  |
| `Workflow`    | The call of a workflow: `Workflow(@id)`, with its `params` below it. Its result is `workflow`                                           | At most one of the two                                   |                        | Per field  |
| `Agent`       | The call of an agent: `Agent(@id)`, with its `params` below it. Its result is `agent`                                                   | At most one of the two                                   |                        | Per field  |
| `Errors`      | [Error](#errors-of-a-graphqllistener) blocks, tried in order after its call; `Error(@id)` is the listener's error with that id          |                                                          |                        | Per field  |
| `value`       | The field's value, such as `{{ workflow.order }}`, or an object of its fields below it. It must fit the field's type                    | Without a call, unless its last error has no `condition` | The result of its call | Per field  |

A resolver runs only for a request that reads its field, and once for each of the field's values that the request reads: once for `{ order(id: "o-17") { customer { name } } }`, and once for each order for `{ orders { customer { name } } }`, each with its own `parent`. It does these in order, and each reads what the ones before it left:

1. Its `Handlers`, in order. One that answers with an error answers the field, and nothing after it runs.
2. Its call, if it has one. `params` is evaluated, the workflow or agent runs, and its result becomes `workflow` or `agent`.
3. Its `Errors`, in order: the first whose `condition` holds, or that has none, answers the field.
4. Its `value`, or, without one, the result of its call, which is the field's value.

A call's `params` are checked as those of an [HttpListener's handler](#handler) are, against the `Params` of what it calls, and so is what its `Errors` and `value` read of its result. A resolver without a call needs a `value`, such as `{{ parent.totalCents / 100 }}`, or a last error without a `condition`, which always answers, such as one that says the field isn't available yet.

A field ends in one of these ways, those that fail each with their event ([GraphqlListener events](#graphqllistener-events)):

| What happens                                                                                                           | The field                     | Event                                                               |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------- |
| Its resolver gives its value, or the result of its call                                                                | Its value                     |                                                                     |
| An error of its resolver's, or of one of its handlers', answers                                                        | `null`, with the error        |                                                                     |
| A call's `params` can't be mapped                                                                                      | `null`, with `Internal error` | `field.failed`, reason `mapping`: a mistake in the script           |
| Its workflow or agent rejects them                                                                                     | `null`, with `Internal error` | `field.failed`, reason `parameters`: a mistake in the script        |
| Its workflow or agent fails                                                                                            | `null`, with `Internal error` | `field.failed`, reason `workflow` or `agent`                        |
| A handler's `store` fails, or gives no object                                                                          | `null`, with `Internal error` | `field.failed`, reason `store`                                      |
| An error's `condition`, `message` or `extensions` fails, or its `message` gives no text, or its `extensions` no object | `null`, with `Internal error` | `field.failed`, reason `error`, with its `errorId`                  |
| Its `value` fails                                                                                                      | `null`, with `Internal error` | `field.failed`, reason `value`                                      |
| Its value doesn't fit the field's type                                                                                 | `null`, with `Internal error` | `field.failed`, reason `data`                                       |
| Something fails that the script didn't cause                                                                           | `null`, with `Internal error` | `field.failed`, reason `internal`, with the error in the system log |

`Internal error`'s code, in its `extensions`, is `INTERNAL_SERVER_ERROR`. It never says what went wrong, which is in the event. An error of the listener can replace it ([Errors of a GraphqlListener](#errors-of-a-graphqllistener)).

#### Handlers of a GraphqlListener

A step that runs before a resolver's call, such as a check of a request's token, without `Validators`: the schema checks every request's arguments. It calls a workflow or an agent, if it has a call, keeps values in `vars`, and answers the field with the first of its errors whose condition holds; when none does, the next handler runs, then the resolver's call. It answers only with an error: the field's value is its resolver's. It takes an id in the listener's `Handlers`, where a resolver refers to it by that id, and may take one in a resolver. A handler's id is the `handler` of a field's [events](#graphqllistener-events), so give the handlers of a resolver that has several of them ids, to see in the log which one failed.

| Attribute | Value                                                                                                | Expression |
| --------- | ---------------------------------------------------------------------------------------------------- | ---------- |
| `store`   | An object: values to add to `vars`, for the handler's errors, the handlers after it and the resolver | Per field  |

| Entry      | Holds                                                                                                           | Required               |
| ---------- | --------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `Workflow` | The call of a workflow: `Workflow(@id)`, with its `params` below it. Its result is `workflow`                   | At most one of the two |
| `Agent`    | The call of an agent: `Agent(@id)`, with its `params` below it. Its result is `agent`                           | At most one of the two |
| `Errors`   | [Error](#errors-of-a-graphqllistener) blocks, tried in order; `Error(@id)` is the listener's error with that id |                        |

A handler does these in order, and each reads what the ones before it left:

1. Its call. `params` is evaluated, the workflow or agent runs, and its result becomes `workflow` or `agent`, for this handler's `store` and errors only: the handlers after it, and the resolver, read what it keeps in `vars`.
2. Its `store`. Each key it gives is added to `vars`, replacing a key of that name. A key whose value is undefined is left out; `null` is kept.
3. Its `Errors`, in order, which read `vars` with what this handler stored.

A `store` that fails, or that doesn't give an object, fails the field (`field.failed`, reason `store`), without trying the errors. A handler does at least one of the three: one without a call, a `store` or errors is refused when the service starts.

A handler of the listener without a call can keep what the resolver needs, and answer with an error of the listener that other handlers and resolvers reuse:

```text
GraphqlListener(api)
  …
  Handlers
    Handler(check-token)
      store
        token = {{ request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}

      Errors
        Error(@unauthenticated)

  Errors
    Error(unauthenticated)
      condition = {{ !vars.token }}
      message = "A bearer token is required"
      code = "UNAUTHENTICATED"

  Mutations
    Mutation(placeOrder)
      Handlers
        Handler(@check-token)

      // place-order checks the token, too.
      Workflow(@place-order)
        params
          token = {{ vars.token }}
          lines = {{ args.lines }}

      Errors
        Error
          condition = {{ !workflow.authorized }}
          message = "A valid bearer token is required"
          code = "UNAUTHENTICATED"

      value = {{ workflow.order }}
```

#### Errors of a GraphqlListener

An error that answers a field when its `condition` holds: the field is `null`, and the response's `errors` hold the error, its `message`, with the field's `path` and `locations`, and its `extensions`. In a resolver's or a handler's `Errors`, its id is optional; in the listener's own, it is required: it names the error it replaces, or is how a resolver or a handler reuses it, as `Error(@id)`.

| Entry        | Value                                                                                                                         | Required                                                 | Default                              | Expression |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------ | ---------- |
| `condition`  | `true` or `false`: whether it answers. Without it, it always does                                                             |                                                          |                                      | Per field  |
| `message`    | String: the error's message, which the client sees                                                                            | Yes, but in one that replaces an error of the listener's | The message of the error it replaces | Per field  |
| `code`       | String: the error's code, in its `extensions`, such as `NOT_FOUND`, for clients to tell errors apart                          |                                                          | The code of the error it replaces    | —          |
| `extensions` | An object: more of the error's `extensions`, such as `retryable = true` below it. `code` takes the place of a code of its own |                                                          |                                      | Per field  |

GraphQL has no codes of its own: those of [Apollo Server](https://www.apollographql.com/docs/apollo-server/data/errors#built-in-error-codes), such as `BAD_USER_INPUT`, `UNAUTHENTICATED` and `FORBIDDEN`, are what many clients know.

An error of the listener whose id is one of these replaces the error the listener gives itself; resolvers and handlers reuse any other, such as `unauthenticated` in the example above, as `Error(@id)`:

| Id                | Replaces                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `internal`        | `Internal error`, `INTERNAL_SERVER_ERROR`: a field failed, for any of the reasons of [Resolvers of a GraphqlListener](#resolvers-of-a-graphqllistener) |
| `not-implemented` | `Not implemented`, `NOT_IMPLEMENTED`: a field of `Query` or `Mutation` without a resolver                                                              |

One answers when its `condition` holds, or it has none, with its own `message` and `code`, or those of the error it replaces; otherwise the listener's own error stands. One that fails leaves the plain `Internal error`, with `field.failed` and its id, `errorId`. It reads what a resolver's errors read, but `workflow`, `agent` and `vars` only once the handlers and the call gave them.

```text
GraphqlListener(api)
  …
  Errors
    Error(internal)
      message = "Something went wrong. Try again later"
      extensions
        requestId = {{ session.requestId }}
```

### SoapListener

Serves the operations of a SOAP service, as its WSDL declares them, in SOAP 1.1 and 1.2, and runs a workflow or agent for each call. It takes an id. A draft, described in [the proposal](proposals/soap.md). [Manifest](../packages/components/listener-soap/manifest.yaml)

| Entry                      | Value                                                                                                                                                             | Required | Default   | Expression |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ---------- |
| `description`              | String                                                                                                                                                            |          |           | —          |
| `Session`                  | Attributes of each call's session, from what the call reads (below)                                                                                               |          |           | Per call   |
| `Config`                   | The listener's settings, below                                                                                                                                    | Yes      |           | At start   |
| `Config.port`              | Integer, 1 to 65535: the port it listens on                                                                                                                       | Yes      |           | At start   |
| `Config.host`              | String: the address it listens on, such as `127.0.0.1` to take calls only from this machine                                                                       |          | `0.0.0.0` | At start   |
| `Config.wsdl`              | The text of the WSDL, read with `%file("orders.wsdl")%`, or a list of it and the WSDLs and schemas it imports ([Messages of SOAP calls](#messages-of-soap-calls)) | Yes      |           | —          |
| `Config.service`           | String: the WSDL's service it serves, by name, when it has more than one                                                                                          |          |           | At start   |
| `Config.path`              | String: the path it serves every endpoint at, such as `/orders`, in place of the paths of their addresses                                                         |          |           | At start   |
| `Config.drainTimeout`      | Integer, milliseconds, 0 or more: how long the calls in progress get to finish when the service stops, after which their connections are closed                   |          | `10000`   | At start   |
| `Config.maxBodySize`       | Integer, bytes, 1 or more: the largest request it reads. A larger one is answered `413`                                                                           |          | 4 MiB     | At start   |
| `Config.maxDepth`          | Integer, 1 or more: how deep a request may nest elements                                                                                                          |          | `64`      | At start   |
| `Config.publishWsdl`       | Boolean: whether it publishes its WSDL (below)                                                                                                                    |          | `false`   | At start   |
| `Config.publicUrl`         | String: the URL the published WSDL gives as the endpoints' address, `http:` or `https:`, for a listener behind a proxy. Without it, the address the client called |          |           | At start   |
| `Config.clockSkew`         | Integer, milliseconds, 0 or more: how far a WS-Security timestamp may be off from the listener's clock                                                            |          | `300000`  | At start   |
| `Config.tlsCert`           | Its certificate chain, in PEM, with `tlsKey`, to serve HTTPS. Without them, it serves HTTP                                                                        |          |           | At start   |
| `Config.tlsKey`            | The private key of `tlsCert`, in PEM, from a secret: `%secret(NAME)%`                                                                                             |          |           | At start   |
| `Config.tlsCa`             | The certificate of the authority whose client certificates it takes, in PEM                                                                                       |          |           | At start   |
| `Config.requireClientCert` | Boolean: whether a client must show a certificate that `tlsCa` signed: mutual TLS                                                                                 |          | `false`   | At start   |
| `Handlers`                 | [Handler](#handlers-of-a-soaplistener) blocks, each with an id, which run only where a route refers to one, as `Handler(@id)`                                     |          |           | Per call   |
| `Responders`               | [Responders](#responders-of-a-soaplistener), each with an id, that replace the faults the listener gives itself, or that handlers reuse, as `Responder(@id)`      |          |           | Per call   |
| `Routes`                   | [Route](#routes-of-a-soaplistener) blocks: the operations it serves, one each                                                                                     | Yes      |           | Per call   |

It serves every endpoint of its service, each port of SOAP 1.1 or 1.2 over HTTP, at the path of its address, or all at `path`: a call's media type, `text/xml` or `application/soap+xml`, tells the versions apart at one path. An operation of an endpoint that no route serves is answered with a `Receiver` fault, `Not implemented`. A request at another path is answered `404`.

Each call is handled in an execution of its own, as a request is, with these in scope:

| Name          | Value                                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`     | The request message, by the local names of its elements, such as `request.customerId` ([Messages of SOAP calls](#messages-of-soap-calls))                                  |
| `headers`     | Its SOAP header blocks, by local name ([Headers and security of SOAP calls](#headers-and-security-of-soap-calls))                                                          |
| `httpHeaders` | Its HTTP headers, by lower-case name                                                                                                                                       |
| `soap`        | Its `version`, `"1.1"` or `"1.2"`, its `action`, and the `endpoint` and the `operation` it was dispatched to                                                               |
| `security`    | Its WS-Security header: `usernameToken`, with `username`, `password`, `passwordType`, `nonce` and `created`, and `timestamp`, with `created` and `expires`, each or `null` |
| `addressing`  | Its WS-Addressing headers, `action`, `messageId`, `to`, `from`, `replyTo` and `relatesTo`, or `null`                                                                       |
| `client`      | With TLS, `{ certificate }`, the certificate its client showed, with its `subject`, `issuer`, `serialNumber`, `fingerprint256`, `validFrom` and `validTo`, or `null`       |

`Session` adds attributes to the session of each call, as an [HttpListener](#httplistener)'s does for a request, from `config` and those names: an attribute whose value is undefined is left out, and one named `id`, or a `Session` that fails, is reported as `session.unmapped` while the call is still handled. Every record of the call holds the session.

A call is answered by its route's [handlers](#handlers-of-a-soaplistener), which run in order until one answers, as an [HttpListener](#httplistener)'s do. Their expressions read those names, `config`, `session`, and `vars`, what the handlers before them kept, and `workflow` or `agent`, the result of the workflow or agent the handler called. A handler of the listener's `Handlers` runs where a route refers to it, as `Handler(@check-user)` below, so that several routes check their calls the same way.

```text
SoapListener(orders)
  Config
    port = {{ Number(config.soap_port) }}
    wsdl = [%file("orders.wsdl")%, %file("orders.xsd")%]

  Session
    messageId = {{ addressing?.messageId }}

  Handlers
    Handler(check-user)
      store
        user = {{ security.usernameToken?.username }}

      Responders
        Responder(unauthenticated)
          condition = {{ !vars.user }}
          fault
            code = "Sender"
            reason = "A WS-Security username token is required"

  Routes
    Route(place-order)
      operation = "PlaceOrder"

      Handlers
        Handler(@check-user)
        Handler
          Workflow(@place-order)
            params
              customerId = {{ request.customerId }}
              items = {{ request.item }}

          Responders
            Responder(out-of-stock)
              condition = {{ workflow.missing.length > 0 }}
              fault
                name = "OutOfStock"
                reason = "Some items are out of stock"
                detail
                  sku = {{ workflow.missing }}
            Responder(placed)
              body
                orderId = {{ workflow.orderId }}
```

- **Before any handler runs**, a call is read and checked, and refused with a fault of the listener's own if it fails a check: its XML, which may hold no DTD, its envelope and its version, the header blocks it must understand, its WS-Security and WS-Addressing headers, its operation, by the element of its body and its action, and its header blocks and its message, against the WSDL ([Messages of SOAP calls](#messages-of-soap-calls)).
- **Publishing.** With `publishWsdl`, `GET <path>?wsdl` answers with the WSDL, with only the service and its endpoints it serves, at the address the client called, or at `publicUrl`; `?wsdl=<n>` and `?xsd=<n>` answer with the files it imports, which point at the listener too, so that SoapUI and other clients read the whole of it. It shows the service to whoever can reach the port, so it is off by default.
- **TLS.** With `tlsCert` and `tlsKey`, it serves HTTPS, and nothing else. With `tlsCa` too, it asks each client for a certificate that `tlsCa` signed, which the call reads as `client`, and with `requireClientCert`, it refuses a client without one: mutual TLS.
- **Workers.** Every [worker](#running-on-several-workers) of a service runs the listener, and each connection reaches one of them. Nothing is kept between calls.
- **Cancellation.** A call whose client goes away before it is answered ends as `request.cancelled`, and nothing is sent. Its run goes on to its end, since a run can't be cancelled yet.
- **Stopping.** When the service stops, the listener takes no more calls, answers those that arrive meanwhile with `Connection: close`, and lets those in progress finish, for up to `drainTimeout`, after which it closes their connections.

What is checked when:

| When                    | What stops it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | How it shows                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tessere validate`      | A missing id, `port`, `wsdl` or `Routes`; an expression in `wsdl`; an unknown entry; a literal of the wrong type or out of range; a route without `Handlers`; a handler with both a workflow and an agent; a responder with both a `body` and a `fault`; a handler or responder of the listener without an id, or two with one id; a `Handler(@id)` or `Responder(@id)` that names none of the listener's; `params` that aren't the `Params` of what is called; an expression that reads a name not in scope | `DSL_` diagnostics. A responder after one without a `condition`, which can never answer, is a `DSL_NO_EFFECT` warning                                              |
| When the service starts | A WSDL that can't be read, or whose imports aren't given; a service without an endpoint of SOAP over HTTP; two endpoints of one version at one path with different port types; a route's `operation` that no endpoint has, or that endpoints have with different port types, unqualified; two routes of one operation of one endpoint; a `path` or `publicUrl` of the wrong form; TLS settings that don't go together                                                                                        | `Cannot build SoapListener 'orders' at index.tess:10:3: SoapListener 'orders', route 'place': PlaceOrdr isn't an operation of its endpoints: PlaceOrder, GetOrder` |
|                         | A port it can't listen on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `SoapListener 'orders' can't listen on 0.0.0.0:8080: …`                                                                                                            |

The listener writes these records to the system log:

| Level   | Message                                                                    | Data                                                                            |
| ------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `warn`  | `The listener's WSDL: …`, such as a port of SOAP over JMS it doesn't serve | `listener`                                                                      |
| `info`  | `The SOAP listener started`                                                | `listener`, `host`, `port`, `service`, `endpoints`; `tls`, when it serves HTTPS |
| `warn`  | `Calls still in progress were cut off after the drain timeout`             | `listener`, `drainTimeout`, `connections`                                       |
| `error` | `A SOAP call failed unexpectedly`                                          | `listener`, `route`, `operation`, `error`, `stack`                              |
| `info`  | `The SOAP listener stopped`                                                | `listener`                                                                      |

#### Routes of a SoapListener

An operation a [SoapListener](#soaplistener) serves, and the handlers that answer its calls. It takes an id.

| Entry         | Value                                                                                                                                                                                                                 | Required          | Default | Expression |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------- | ---------- |
| `description` | String                                                                                                                                                                                                                |                   |         | —          |
| `operation`   | String: the operation, by its name, such as `PlaceOrder`, of every endpoint that has it; or as `<endpoint>/<operation>`, of one endpoint, needed when endpoints have operations of the name with different port types | Yes               |         | —          |
| `Handlers`    | [Handler](#handlers-of-a-soaplistener) blocks, run in order until one answers; `Handler(@id)` runs the listener's handler with that id                                                                                | Yes, at least one |         | Per call   |

A call ends in one of these ways, each with its event ([SoapListener events](#soaplistener-events)). The listener's own faults say only what kind of thing went wrong, never what, which is in the event:

| What happens                                                                                                                         | Answer                                                            | Event                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------- |
| A handler's responder answers                                                                                                        | Its own message or fault                                          | `request.completed`, with its status, and the fault's code for a fault      |
| No route serves the operation                                                                                                        | `Receiver`, `Not implemented`                                     | `request.unmatched`                                                         |
| Its XML, its envelope, its operation, its action, its header blocks, its message, or its WS-Security or WS-Addressing can't be taken | `Sender`, such as `The request message doesn't fit the operation` | `request.rejected`, with the reason and the problems                        |
| It is of another version than the endpoint's                                                                                         | `VersionMismatch`, with an `Upgrade` header block                 | `request.rejected`, reason `version`                                        |
| A header block it must understand isn't understood                                                                                   | `MustUnderstand`, with `NotUnderstood` in SOAP 1.2                | `request.rejected`, reason `must-understand`                                |
| A handler's `params` can't be mapped, or its workflow or agent rejects them                                                          | `Receiver`, `The request could not be answered`                   | `request.failed`, reason `mapping` or `parameters`: a mistake in the script |
| Its workflow or agent fails, or its `store`                                                                                          | `Receiver`, `The request could not be answered`                   | `request.failed`, reason `workflow`, `agent` or `store`                     |
| No responder of the handler that called answers, no handler answers, or a responder fails                                            | `Receiver`, `The request could not be answered`                   | `request.failed`, reason `responder`                                        |
| A responder's answer doesn't fit the operation                                                                                       | `Receiver`, `The request could not be answered`                   | `request.failed`, reason `response`                                         |
| Something fails that the script didn't cause                                                                                         | `Receiver`, `The request could not be answered`                   | `request.failed`, reason `internal`, with the error in the system log       |
| The client goes away first                                                                                                           | Nothing is sent                                                   | `request.cancelled`                                                         |

A request that isn't a SOAP call is answered as HTTP, before it is read: `405`, with `Allow`, for a method other than `POST`; `413` for a body larger than `maxBodySize`; and `415` for a media type that isn't one of a version served at the path. Each gives `request.rejected`, with the reason `method`, `size` or `media-type`.

#### Handlers of a SoapListener

One step of answering a call, as an [HttpListener](#handler)'s handler is, without `Validators`: the WSDL checks every request message. It calls a workflow or an agent, if it has a call, keeps values in `vars`, and answers with the first of its responders whose condition holds. It takes an id in the listener's `Handlers`, where a route refers to it by that id, and may take one in a route. A handler's id is the `handler` of the call's [events](#soaplistener-events).

| Attribute | Value                                                                                      | Expression |
| --------- | ------------------------------------------------------------------------------------------ | ---------- |
| `store`   | An object: values to add to `vars`, for the handler's responders and the handlers after it | Per call   |

| Entry        | Holds                                                                                                                        | Required               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `Workflow`   | The call of a workflow: `Workflow(@id)`, with its `params` below it. Its result is `workflow`                                | At most one of the two |
| `Agent`      | The call of an agent: `Agent(@id)`, with its `params` below it. Its result is `agent`                                        | At most one of the two |
| `Responders` | [Responder](#responders-of-a-soaplistener) blocks, tried in order; `Responder(@id)` is the listener's responder with that id | Yes, at least one      |

A handler runs as a [GrpcListener's handler](#handlers-of-a-grpclistener) does: its call, then its `store`, then its `Responders`. When none of its responders answers, the next handler runs, with what its `store` kept in `vars`, and sees `workflow` and `agent` as undefined; when the last handler doesn't answer, the call is answered with the `Receiver` fault (`request.failed`, reason `responder`). A handler without a call only runs its `store` and tries its responders, such as `check-user` above, which refuses a call without a username token.

#### Responders of a SoapListener

The answer to a call, given when its `condition` holds: the response message, or a fault. In a [handler](#handlers-of-a-soaplistener)'s `Responders`, its id is optional; in the listener's own, it is required: it names the fault it replaces, or is how a handler reuses it, as `Responder(@id)`.

| Entry         | Value                                                                                                                                                                                                                                                                        | Required               | Default           | Expression |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ----------------- | ---------- |
| `condition`   | `true` or `false`: whether it answers. Without it, it always does                                                                                                                                                                                                            |                        |                   | Per call   |
| `body`        | The response message: by the local names of its elements, such as `orderId = {{ workflow.orderId }}` below it, or one expression for all of it. It must fit the operation's output. A one-way operation's is answered `202`, without a body                                  | At most one of the two | The empty message | Per call   |
| `fault`       | The fault it answers with, in place of a message: `name`, one of the operation's, with its `detail`, a value of its element; or `code`, `subcodes`, `reason`, `lang`, `role`, `node` and `detail`, XML, for one the WSDL doesn't declare ([Faults of SOAP](#faults-of-soap)) | At most one of the two |                   | Per call   |
| `headers`     | An object: SOAP header blocks to send, by local name, which must fit those the binding declares for the operation's output                                                                                                                                                   |                        |                   | Per call   |
| `httpHeaders` | An object of texts, numbers or booleans: HTTP headers to send, by name. `Content-Type` and `Content-Length` are the listener's                                                                                                                                               |                        |                   | Per call   |

A responder of the listener whose id is one of these replaces the fault the listener gives itself; a handler reuses any other, as `Responder(@id)`:

| Id                 | Replaces                                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sender`           | `Sender`: a call whose XML, envelope, operation, action, header blocks, message, WS-Security or WS-Addressing can't be taken                                     |
| `receiver`         | `Receiver`, `The request could not be answered`: a mistake in the script, a run or a store that failed, no handler answering, or a fault the script didn't cause |
| `not-implemented`  | `Receiver`, `Not implemented`: no route serves the operation                                                                                                     |
| `must-understand`  | `MustUnderstand`: a header block the call must understand isn't                                                                                                  |
| `version-mismatch` | `VersionMismatch`: a call of another version than the endpoint's                                                                                                 |

One answers when its `condition` holds, or it has none, and reads `problems`, a list of what was wrong with the call, each with its path. Its `fault`'s fields take the place of those of the fault it replaces, whose code, subcodes and reason it keeps unless it gives its own; without a `body`, it answers with a fault, if only that one. The faults of a call refused before any handler runs, `sender`, `must-understand` and `version-mismatch`, carry no header blocks, and can't name one of the operation's faults before the operation is known. One that fails, or whose answer doesn't fit, leaves the plain `Receiver` fault, with `request.failed` and its id. It reads what a handler's responders read, but `request` is `null` for a call refused before any handler runs, and `workflow`, `agent` and `vars` are there only once the handlers gave them.

```text
SoapListener(orders)
  …
  Responders
    Responder(sender)
      fault
        reason = "The request isn't a valid order"
```

### TestSuite

The root block of a test file, `<name>.test.tess`, which `tessere test` checks as a block of the script's `Service`: its references are to the script's definitions, and its expressions read the script's `Config`. A `TestSuite` can hold suites of its own, at any depth, as Jest's `describe` does. A nested suite takes an id, which the report names it by and `--only` can name; the file's own takes none. [Manifest](../packages/components/test/manifest.yaml)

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

| Call            | Entry    | Value                                                                                                                                          | Expression |
| --------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `Workflow(@id)` | `params` | The workflow's parameters, checked against its `Params`                                                                                        | At start   |
|                 | `step`   | String: the id of one of its steps, at any depth, to run that step only                                                                        | —          |
|                 | `state`  | The values the steps before `step` would have stored, by their ids                                                                             | At start   |
|                 | `item`   | For a `step` inside a [CollectionStep](#collectionstep): the item its run is for, checked against the collection's `Item`. `null` if not given | At start   |
|                 | `index`  | For a `step` inside a [CollectionStep](#collectionstep): the item's position, a whole number from 0. `0` if not given                          | —          |
| `Agent(@id)`    | `params` | The agent's parameters, checked against its `Params`                                                                                           | At start   |
| `Listener(@id)` | `event`  | Required: the event, of the shape its listener type takes, checked against it ([Testing a listener](testing.md#testing-a-listener))            | At start   |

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

## Log records

A record, as the `json` format of a [ConsoleSink](#consolesink) writes it:

| Field       | What it holds                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `timestamp` | When the record was written, ISO 8601 in UTC                                                                                                                       |
| `level`     | `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR` or `FATAL`                                                                                                               |
| `stream`    | `system`, the system log, or `app`, the app log                                                                                                                    |
| `message`   | A message for people                                                                                                                                               |
| `event`     | For an app record: the event's `name`, the `type` that declares it, and its `data`, if any. For a system record: its details                                       |
| `component` | The id of the block that reported the record, if known                                                                                                             |
| `session`   | The request the record belongs to: `id`, which is unique to the request, and beside it what the listener's `Session` gave                                          |
| `workflow`  | The workflow the record belongs to: its `id`; `stepId`, the step that was running; and `index`, in a [CollectionStep](#collectionstep)'s run, the item's position  |
| `trace`     | While [telemetry](#telemetry) is on, the trace of the code that wrote the record: its `id`, the `spanId` of the span that was current, and whether it is `sampled` |

A field that doesn't apply is left out, such as `workflow` outside a workflow.

An app record's level is its event's ([Events](#events)). It is written if that level is at or above the level that applies where the event was emitted, which is the first of:

1. the `logLevel` of the step that is running;
2. the `logLevel` of the workflow;
3. the `Logger` block's `level`;
4. the system log's level, `LOG_LEVEL`.

App records go to the `Logger` block's `Sinks`, or without them to the system log's. System records go to the sinks the distribution sets, from `LOG_LEVEL`; a script can't change them.

A `Logger`'s [layout](#logger) replaces these fields by its own, for app records.

### Records about sinks

The logger reports on its sinks in the system log, with records whose `event` has a `name`. Each names the sink by its class, as `sink`, such as `OpenTelemetrySink`, and the logs it delivers, as `streams`:

| Event             | Level   | When                                                                    | Further data                                                             |
| ----------------- | ------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `sink.failed`     | `warn`  | A sink couldn't deliver records. It tries again, so nothing is lost yet | `error`; `failures`, since the last report; `held`, the records it keeps |
| `records.dropped` | `error` | A sink dropped records, which are lost                                  | `count`, and `dropped`, by level                                         |
| `sink.recovered`  | `info`  | A sink whose failure was reported delivers again                        | `duration`, in milliseconds; `failures`, since the last report           |

They go to the system log's other sinks, or to stderr when there is no other, as for a `ConsoleSink` that is the system log's only sink. `sink.failed` and `records.dropped` come at most once a minute for each sink, with the counts of what happened since. When the service stops, its sinks have 5 seconds to deliver what they hold, and what they haven't delivered by then is reported on stderr.

## Events

The events the blocks of the Standard Distribution emit, which the logger writes as app records. Each event's level is fixed by the component. A client that follows a run, through a [Stream](#stream) or a `Progress` block, gets an event only where the script names it, and only with its **public** fields, marked in bold below; the others are only logged.

### HttpListener events

A request that matches a route first gives `request.received`. Every request the listener handles then ends in exactly one of the outcomes below it. All outcomes have `method`, `path`, `statusCode`, and `duration`, in milliseconds. The path is without its query string, which can hold secrets. `workflow` stands for `agent` where the handler called an agent.

| Event                 | Level   | When                                                                                                       | Further data                                                                                                                                                                                                                                 |
| --------------------- | ------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`    | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`                                       | `route`, if the request matches one; `method`, `path`, `error`. Comes first. No `statusCode` or `duration`                                                                                                                                   |
| `request.received`    | `debug` | A request matched a route, before its handlers run                                                         | `route`. No `statusCode` or `duration`                                                                                                                                                                                                       |
| `request.completed`   | `info`  | A handler's responder answered the request                                                                 | `route`; `handler` and `responder`, if they have ids; `workflow` or `agent`, what that handler called, if it called one                                                                                                                      |
| `request.unmatched`   | `info`  | No route matches the path (404), or only with another method (405)                                         | `allow`, the list of methods, for a 405; `responder`, if one replaced the response. No `route`                                                                                                                                               |
| `request.malformed`   | `info`  | The body can't be read: not valid JSON (400), too large (413) or of a type the listener doesn't read (415) | `error`; `responder`, if one replaced the response. No `route`                                                                                                                                                                               |
| `request.rejected`    | `info`  | A validator refused the request, and its responder answered                                                | `route`; `handler`, `validator` and `responder`, if they have ids; `reason`: `validation`; `problems`                                                                                                                                        |
| `request.failed`      | `error` | The request was answered with a 500                                                                        | `reason`: `mapping`, `parameters`, `validator`, `workflow`, `agent`, `store`, `responder` or `internal`; `problems`, for `parameters`; and as far as they apply `route`, `handler`, `validator`, `workflow` or `agent`, `responder`, `error` |
| `request.cancelled`   | `info`  | The client of a stream went away before its run ended; reported when the run has ended                     | `route`, `handler`, `workflow` or `agent`. No `statusCode`                                                                                                                                                                                   |
| `stream.event.failed` | `warn`  | An expression of a `Stream`'s `Event` block failed; nothing was sent for that event                        | `route`; `form`, the block's id; `event`, the event's name; `error`. No `statusCode` or `duration`                                                                                                                                           |

`request.completed`, `request.rejected` and `request.failed` have `streamed: true` when the response had started as a stream.

For `request.rejected`: a [Validator](#validator) refused the request and its responder answered, with the status it chose. `problems` is each problem's `in`, `name`, `path`, `code` and `message`, and empty when it was the validator's `condition` that didn't hold.

For `request.failed`: the reasons `mapping` and `parameters` are mistakes in the script, not in the request, which its author has to fix. With reason `mapping`, a handler's `params` couldn't be evaluated, and `error` says why. With reason `parameters`, the workflow or agent rejected the parameters its handler gave: it hasn't started, so it reports nothing, and `problems` holds what it found, each with `path`, `code` and `message`, such as `{ "path": "wait", "code": "type", "message": "wait must be an integer" }`, or the `rule`, `path` and `error` of a rule that doesn't hold. With reason `validator`, a validator's `condition` couldn't be evaluated, and `validator` and `error` say which and why. With reason `workflow`, `workflow` names the workflow, which reports the error itself, in `workflow.failed`. The exception is a rule of its `Params` that can't be evaluated: the workflow hasn't started then, and nothing reports the error ([Rules](#rules)). With reason `agent`, `agent` names the agent, which reports the error itself, in `agent.failed`. With reason `store`, a handler's `store` failed, and `error` says why. With reason `responder`, no handler answered, or a responder failed, and `responder` and `error` say which and why. With reason `internal`, something failed that the script didn't cause, and the error is in the system log. It has no `route` when the failure happened while the response was sent.

### OpenApiListener events

The [HttpListener events](#httplistener-events), each with `operation`, the operationId, beside `route`. `path` is the path as requested, so it includes the `basePath`. The differences per request:

| Event               | Level   | When                                                                                         | Further data                                                                                                                                                                       |
| ------------------- | ------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request.rejected`  | `info`  | The request doesn't match its operation (400, or 415 for its media type)                     | `route`, `operation`; `reason`: `validation`; `problems`, each with `in`, `name`, `path`, `code` and `message`; `responder`, if `bad-request` or `unsupported-media-type` answered |
| `request.unmatched` | `info`  | Also: the request is for an operation that no route implements (501)                         | `operation`, if it has an operationId, and no `route`; `responder`, if `not-implemented` answered. Its `request.received` has no `route` either                                    |
| `request.malformed` | `info`  | The body can't be read (400, `Malformed request body`), or is too large (413)                | `error`. No `route` or `operation`                                                                                                                                                 |
| `response.invalid`  | `error` | A responder's response doesn't match the document; the request was answered with 500 instead | `route`, `operation`; `handler`, `workflow` or `agent`, and `responder`, if they have ids; `status`, the status of the response that was refused; `problems`; `statusCode`, 500    |

`request.failed` keeps the reasons `mapping` and `parameters` of an `HttpListener`. No event has `validator`, and `request.failed` never has the reason `validator`.

When the service starts, before the listener listens, in this order: the warnings, in the order of the document's paths, then `operations.checked`:

| Event                     | Level  | When                                                                                   | Data                                                                                                                                                                                                                                                                        |
| ------------------------- | ------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operation.unsupported`   | `warn` | An operation's method is `HEAD`, `OPTIONS` or `TRACE`, which isn't served              | `operation`, if it has an operationId; `method`, `path`                                                                                                                                                                                                                     |
| `operation.unsupported`   | `warn` | An operation's request body documents media types other than JSON and `text/plain`     | `operation`, `method`, `path`; `mediaTypes`, those it doesn't read, which are answered with 415                                                                                                                                                                             |
| `operation.unimplemented` | `warn` | No route implements an operation the listener serves                                   | `operation`; or `method` and `path` for one without an operationId, which no route can implement                                                                                                                                                                            |
| `response.unanswered`     | `warn` | No responder of a route gives a response its operation documents, other than `default` | `route`, `operation`; `status`, the documented response in lower case, such as `404` or `4xx`; `builtIn: true` and `responder`, when only the listener's own response gives it, without the body the document describes: the id a listener-level responder needs to give it |
| `operations.checked`      | `info` | The document was read, and the script matches it                                       | `operations`, all those of the document; `routes`; `unimplemented`, the operations it serves that have no route                                                                                                                                                             |

### Workflow events

The workflow emits its own events and those of its steps. Each record has the workflow's id as its `component`, and `workflow`, with the workflow's `id` and, for a step's event, its `stepId`, and in a collection's run, its `index`. `duration` is in milliseconds, to a tenth. A run gives them in this order:

- `workflow.started`; then, for each step in turn, `step.skipped`, or `step.started` and `step.completed`; then `workflow.completed`, also when a `HaltStep` ended the run.
- A step that fails gives `step.failed` in place of `step.completed`, and `workflow.failed` follows. A step whose condition fails gives `step.failed` without a `step.started`.
- The steps of a [BundleStep](#bundlestep) come between the bundle's `step.started` and its `step.completed`, in any order for a concurrent one. A bundle around a step that failed emits `step.failed` too.
- What the runs of a [CollectionStep](#collectionstep) emit comes between the collection's `step.started` and its `step.completed`, in any order when its `concurrency` is above 1, with the item's position as `workflow.index`. The step inside it emits no events of its own.
- A [WorkflowStep](#workflowstep) has the other workflow's events, under that workflow's id, between its own.
- A workflow that rejects its parameters hasn't started, and emits nothing: its caller's event says so.

| Event                | Level   | When                                                                                            | Data                                                                                                                                                                                                                                                                              |
| -------------------- | ------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow.started`   | `debug` | The workflow started                                                                            | `params`, with defaults applied                                                                                                                                                                                                                                                   |
| `workflow.completed` | `debug` | The workflow gave its result, a halt's too                                                      | `result`, **`duration`**                                                                                                                                                                                                                                                          |
| `workflow.failed`    | `error` | The workflow failed                                                                             | **`step`**, the innermost step that failed, if one did; `error`, with its `message` and, if it has one, its **`code`** ([Errors of a workflow](#errors-of-a-workflow)); **`duration`**                                                                                            |
| `step.started`       | `debug` | A step started                                                                                  | **`type`**, the step's type; for a [SwitchStep](#switchstep), **`case`**, the case it runs                                                                                                                                                                                        |
| `step.completed`     | `debug` | A step ended                                                                                    | `output`, what it stored, left out for a step that stores nothing, without what a `Result` marks `sensitive`: the step's own, the workflow's for a step that ended it, and that of the workflow or the agent the step ran; **`duration`**; **`halted`**, if it ended the workflow |
| `step.failed`        | `warn`  | A step failed                                                                                   | `error`, with its `message` and, if it has one, its **`code`**; **`duration`**; for a [CollectionStep](#collectionstep) whose run failed, **`index`**, the item's position                                                                                                        |
| `step.skipped`       | `debug` | A step's condition gave `false`, so it didn't run. It has no `step.started` or `step.completed` | **`type`**, the step's type                                                                                                                                                                                                                                                       |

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

A call of a tool ends in exactly one of `tool.completed`, `tool.rejected` and `tool.failed`. The other requests, such as `initialize` and `tools/list`, emit no event. None of the fields is public.

| Event                   | Level | When                                                                                     | Data                                                                                                                                                                                                                                                                                         |
| ----------------------- | ----- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`      | warn  | The `Session` failed for a request, or gave an `id`. The request is handled all the same | `error`                                                                                                                                                                                                                                                                                      |
| `tool.completed`        | info  | A tool gave its result                                                                   | `tool`, `duration`                                                                                                                                                                                                                                                                           |
| `tool.rejected`         | info  | A call was refused, and the client told why                                              | `tool`; `reason`: `unknown`, no such tool, `mapping`, the tool's `params` gave no value or failed, or `parameters`, the workflow or agent rejected the arguments; `problems`: for `mapping` a list of messages, for `parameters` a list of `{ path, code, message }`, for `unknown` left out |
| `tool.failed`           | error | The workflow or agent failed. The client is told only that the tool failed               | `tool`, `error`, `duration`                                                                                                                                                                                                                                                                  |
| `progress.event.failed` | warn  | An expression of an `Event` block of a `Progress` failed. Nothing was sent for the event | `tool`; `form`, the block's id; `event`, the event's name; `error`                                                                                                                                                                                                                           |

### ScheduleListener events

Each time a schedule is due ends in exactly one of `run.completed`, `run.failed` and `run.skipped`. All of them have `schedule`, the schedule's id, and `time`, when it was due; those of a run have `workflow` or `agent`, what it runs. None is public: no client follows a scheduled run.

| Event              | Level   | When                                                                                                                                          | Further data                                                                                                                                                       |
| ------------------ | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session.unmapped` | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`                                                                          | `error`, and no `time`. Comes first                                                                                                                                |
| `run.started`      | `debug` | A schedule was due, and its run starts                                                                                                        | `delay`: milliseconds after it was due                                                                                                                             |
| `run.completed`    | `info`  | The workflow or agent finished                                                                                                                | `duration`, in milliseconds                                                                                                                                        |
| `run.skipped`      | `warn`  | The schedule was due while its last run was still going, with `overlap = "skip"`                                                              |                                                                                                                                                                    |
| `run.failed`       | `error` | Its parameters couldn't be mapped, or the workflow or agent rejected them; the workflow or agent failed; or something the script didn't cause | `reason`: `mapping`, `parameters`, `workflow`, `agent` or `internal`; `error`, for `mapping`; `problems`, for `parameters`; `duration`, for `workflow` and `agent` |

A schedule's parameters come from the script and its config, so parameters that can't be mapped, with reason `mapping`, or that the workflow or agent rejects, with reason `parameters`, are a mistake in the script (LSN-009). The workflow or agent hasn't started, so the event says what is wrong: the mapping's `error`, or the `problems`, each with a `path` and a `message`. With reason `workflow` or `agent`, the workflow or agent reports the error itself, in `workflow.failed` or `agent.failed`. With reason `internal`, the error is in the system log.

### FilesystemListener events

Each change a watcher handles ends in exactly one of `run.completed` and `run.failed`. All of them have `watcher`, the watcher's id, and `path`, the file's path relative to the root; those of a run have `event`, the kind of change, and `workflow` or `agent`, what it runs. None is public: no client follows the run.

| Event              | Level   | When                                                                                                                                          | Further data                                                                                                                                                       |
| ------------------ | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session.unmapped` | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`                                                                          | `error`. Comes first                                                                                                                                               |
| `run.started`      | `debug` | A change matched a watcher, and its run starts                                                                                                |                                                                                                                                                                    |
| `run.completed`    | `info`  | The workflow or agent finished                                                                                                                | `duration`, in milliseconds                                                                                                                                        |
| `run.failed`       | `error` | Its parameters couldn't be mapped, or the workflow or agent rejected them; the workflow or agent failed; or something the script didn't cause | `reason`: `mapping`, `parameters`, `workflow`, `agent` or `internal`; `error`, for `mapping`; `problems`, for `parameters`; `duration`, for `workflow` and `agent` |

As for a schedule, a watcher's parameters come from the script and the change, not from a client, so parameters that can't be mapped, or that the workflow or agent rejects, are a mistake in the script, and the event says what is wrong: the mapping's `error`, or the `problems`, each with a `path` and a `message`. With reason `internal`, the error is in the system log.

A run's events come in this order: `session.unmapped`, if the mapping failed; `run.started`; the events of the workflow or agent; and one of the two that end it. A change that no watcher handles has no event at all.

### KafkaListener events

Each message ends in exactly one of `message.skipped`, `message.completed`, `message.rejected` and `message.failed`, but for one still waiting to run again when the service stops, which ends in none. All of them have `topic`, `partition` and `offset`, and those of a message a route took have `route`, and `workflow` or `agent`, what it runs. None holds a key, a value or a header, which are the message's data, and none is public: no client follows the run.

| Event               | Level   | When                                                                                               | Further data                                                                                                                                                  |
| ------------------- | ------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`                               | `error`. Comes first                                                                                                                                          |
| `message.received`  | `debug` | A route took the message, before its parameters are mapped                                         |                                                                                                                                                               |
| `message.skipped`   | `debug` | No route took it, and it is committed                                                              |                                                                                                                                                               |
| `message.completed` | `info`  | Its workflow or agent finished, and it is committed                                                | `attempts`: how many times it ran; `duration`, in milliseconds                                                                                                |
| `message.retried`   | `warn`  | Its workflow or agent failed, and runs again after `delay` milliseconds, while its partition waits | `reason`: `workflow`, `agent`, or `internal` for a fault the script didn't cause; `attempt`: the one that failed, from 1; `delay`                             |
| `message.rejected`  | `error` | It can't be handled as it is                                                                       | `reason`: `format`, `condition`, `mapping` or `parameters`; `problems`; `action`: `stop`, `skip` or `dead-letter`; `deadLetter`: the topic, for `dead-letter` |
| `message.failed`    | `error` | Its workflow or agent failed for the last time, under `skip` or `dead-letter`                      | `reason`: `workflow` or `agent`; `attempts`; `action`: `skip` or `dead-letter`; `deadLetter`; `duration`                                                      |

A workflow or agent that fails reports its own error, in `workflow.failed` or `agent.failed`: the listener's events say which message it was, and what happens to it. With the reason `internal`, the error is in the system log. `problems` is a list: for `format`, `condition` and `mapping`, one string, what went wrong; for `parameters`, what the workflow found wrong, each with a `path` and a `message`. A message's events come in this order: `session.unmapped`, if the mapping failed; `message.received`, once a route took it, so not for a message rejected for its format or its condition; the events of each run of its workflow or agent, with a `message.retried` after each that runs again; and one of the events that end it. A message handled again after a fault the script didn't cause starts again from the first.

### AmqpListener events

Each message ends in exactly one of `message.unmatched`, `message.completed`, `message.requeued`, `message.rejected` and `message.failed`, but for one still waiting to run again when the service stops, which is released, and ends in none. All of them have `address`, and `messageId` for a message that has one; those of a message a route took have `route`, and `workflow` or `agent`. None holds a body, a property or an annotation.

| Event               | Level   | When                                                                                                 | Further data                                                                                                                      |
| ------------------- | ------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`                                 | `error`. Comes first                                                                                                              |
| `message.received`  | `debug` | A route took the message, before its parameters are mapped                                           | `deliveryCount`: how many of its deliveries failed before                                                                         |
| `message.unmatched` | `warn`  | No route took it, and it is rejected                                                                 |                                                                                                                                   |
| `message.completed` | `info`  | Its workflow or agent finished, and it is accepted                                                   | `attempts`: how many times it ran; `duration`, in milliseconds                                                                    |
| `message.retried`   | `warn`  | Its workflow or agent failed, and runs again after `delay` milliseconds, while the listener holds it | `reason`: `workflow`, `agent`, or `internal` for a fault the script didn't cause; `attempt`: the one that failed, from 1; `delay` |
| `message.requeued`  | `warn`  | Its workflow or agent failed, under `requeue`, and it went back to the broker                        | `reason`: `workflow` or `agent`; `duration`                                                                                       |
| `message.rejected`  | `error` | It can't be handled as it is                                                                         | `reason`: `format`, `condition`, `mapping` or `parameters`; `problems`; `action`: `reject` or `skip`                              |
| `message.failed`    | `error` | Its workflow or agent failed for the last time, under `reject` or `skip`                             | `reason`: `workflow` or `agent`; `attempts`; `action`: `reject` or `skip`; `duration`                                             |

A workflow or agent that fails reports its own error, in `workflow.failed` or `agent.failed`: the listener's events say which message it was, and what happens to it. With the reason `internal`, the error is in the system log. `problems` is a list: for `format`, `condition` and `mapping`, one string, the error; for `parameters`, what the workflow found wrong, each with a `path` and a `message`.

### GrpcListener events

Each call that reaches the listener ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed` and `request.cancelled`, with its `duration`, in milliseconds, from when it arrived, and, but for `request.cancelled`, its `code`, the name of the status it was answered with. All of them have `method`, as `<package>.<Service>/<Method>`, and those of a call a route serves have `route`. But for `request.received`, which comes before any handler runs, those have `handler`, the id of the handler that answered, or that was running, if it has one, and `workflow` or `agent`, what that handler called, if it called one. `responder` is the id of the responder that answered, if it has one. None holds a message or metadata, and none is public: no client follows a run.

| Event               | Level   | When                                                                                                   | Further data                                                                                                                                                                                                                                                                                          |
| ------------------- | ------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`. The call is handled all the same | `error`. Comes first                                                                                                                                                                                                                                                                                  |
| `request.received`  | `debug` | A route took the call, before its handlers run                                                         |                                                                                                                                                                                                                                                                                                       |
| `request.completed` | `info`  | A handler's responder answered, with any status                                                        | `handler` and `responder`, if they have ids; `workflow` or `agent`; `code`, `duration`                                                                                                                                                                                                                |
| `request.unmatched` | `info`  | No route serves the method, and it was answered `UNIMPLEMENTED`                                        | `responder`, `code`, `duration`                                                                                                                                                                                                                                                                       |
| `request.rejected`  | `info`  | The request message can't be read, and it was answered `INVALID_ARGUMENT`                              | `reason`: `decoding`; `problems`; `responder`, `code`, `duration`                                                                                                                                                                                                                                     |
| `request.failed`    | `error` | It was answered `INTERNAL`                                                                             | `reason`: `mapping`, `parameters`, `workflow`, `agent`, `store`, `responder`, `response` or `internal`; `error`, when the mapping, a store or a responder failed; `problems`, for `parameters` and `response`; as far as they apply `handler`, `workflow` or `agent`, `responder`; `code`, `duration` |
| `request.cancelled` | `info`  | The client went away, or the deadline passed, before it was answered. Nothing was sent                 | `handler`, `workflow` or `agent`, of the handler that was running; `duration`                                                                                                                                                                                                                         |

A workflow or agent that fails reports its own error, in `workflow.failed` or `agent.failed`; with the reason `internal`, the error is in the system log. `problems` is a list: for `decoding` and `response`, what doesn't fit, each with its path; for `parameters`, what the workflow or agent found wrong, each with a `path` and a `message`. The reasons `mapping` and `parameters` are mistakes in the script, not in the call: a handler's `params` failed, or gave parameters its workflow or agent doesn't take. A call of the health service, of reflection, or of a service the listener doesn't serve, which gRPC answers itself, gives no event.

### GraphqlListener events

Each request that reaches the listener ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed`, `request.cancelled` and, with `graphiql`, `graphiql.served`, with its `duration`, in milliseconds, from when it arrived, and, but for `request.cancelled`, its `status`, the HTTP status it was answered with. Those of a request whose operation is known have `operation`, `query` or `mutation`, and `operationName`, if it has one. None holds the document, a variable, an argument, a header or a field's value, and none is public: no client follows a run.

| Event                 | Level   | When                                                                                                      | Further data                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | ------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`    | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`. The request is handled all the same | `error`. Comes first                                                                                                                                                                                                                                                                                                                                                                                  |
| `request.received`    | `debug` | The request's operation is known, before its fields are resolved                                          |                                                                                                                                                                                                                                                                                                                                                                                                       |
| `request.completed`   | `info`  | The operation ran, and the request was answered with its response, `200` or `294`                         | `errors`, how many errors the response has; `status`, `duration`                                                                                                                                                                                                                                                                                                                                      |
| `request.unmatched`   | `info`  | The request was to another path, and was answered `404`                                                   | `method`; `path`, without its query string; `status`, `duration`                                                                                                                                                                                                                                                                                                                                      |
| `request.rejected`    | `info`  | The request was refused before its operation ran ([GraphqlListener](#graphqllistener) lists the statuses) | `reason`: `method`, `accept`, `media-type`, `size`, `body`, `parameters`, `syntax`, `validation`, `operation` or `variables`; `problems`, the errors' messages, as the client got them; `status`, `duration`                                                                                                                                                                                          |
| `request.failed`      | `error` | It was answered `500`, for a fault the script didn't cause, whose error is in the system log              | `status`, `duration`                                                                                                                                                                                                                                                                                                                                                                                  |
| `request.cancelled`   | `info`  | The client went away before the request was answered. Nothing was sent                                    | `duration`                                                                                                                                                                                                                                                                                                                                                                                            |
| `field.failed`        | `error` | A field failed, and is `null`, with the error `Internal error`, or that of the error that replaces it     | `field`, its coordinate, such as `Order.customer`; `path`, where it is in the response, such as `orders[2].customer`; as far as they apply `handler`, `workflow` or `agent`, and `errorId`, the error whose expressions failed, or the listener's error that answered; `reason`: `mapping`, `parameters`, `workflow`, `agent`, `store`, `error`, `value`, `data` or `internal`; `error` or `problems` |
| `field.unimplemented` | `warn`  | When the listener starts, for each field of `Query` or `Mutation` without a resolver                      | `field`                                                                                                                                                                                                                                                                                                                                                                                               |
| `graphiql.served`     | `debug` | With `graphiql`, a browser opened the listener's path, and got GraphiQL's page                            | `status`, `duration`                                                                                                                                                                                                                                                                                                                                                                                  |

A request's errors, those of fields that failed and of errors that answered, are in its response, which the client gets; `request.completed` counts them, and each field that failed has its `field.failed`. A workflow or agent that fails reports its own error, in `workflow.failed` or `agent.failed`; with the reason `internal`, the error is in the system log. `problems` is a list: for `data`, where in the value, and what it should be; for `parameters`, what the workflow or agent found wrong, each with a `path` and a `message`. The reasons `mapping` and `parameters` are mistakes in the script, not in the request.

### SoapListener events

Each request that reaches the listener ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed`, `request.cancelled` and `wsdl.served`, with its `duration`, in milliseconds, from when it arrived, and, but for `request.cancelled`, its HTTP `status`, and `fault`, the fault's code, such as `Sender`, for a fault. Those of a call have `endpoint`, `operation` and `version` once they are known, and those of a call a route serves have `route`. But for `request.received`, which comes before any handler runs, those have `handler`, the id of the handler that answered, or that was running, if it has one, and `workflow` or `agent`, what that handler called, if it called one. `responder` is the id of the responder that answered, if it has one. None holds a message, a header block, a password or a fault's detail, and none is public: no client follows a run.

| Event                     | Level   | When                                                                                                                                         | Further data                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`        | `warn`  | The listener's `Session` failed, didn't give an object, or gave `id`. The call is handled all the same                                       | `error`. Comes first                                                                                                                                                                                                                                                                                             |
| `request.received`        | `debug` | A route took the call, its message read, before its handlers run                                                                             |                                                                                                                                                                                                                                                                                                                  |
| `request.completed`       | `info`  | A handler's responder answered, with a message or a fault                                                                                    | `handler` and `responder`, if they have ids; `workflow` or `agent`; `status`, `fault`, `duration`                                                                                                                                                                                                                |
| `request.unmatched`       | `info`  | No route serves the operation, and it was answered `Not implemented`; or the request is at a path the listener doesn't serve, answered `404` | `path`, for a path; `responder`, `status`, `fault`, `duration`                                                                                                                                                                                                                                                   |
| `request.rejected`        | `info`  | It was answered with a `Sender`, `MustUnderstand` or `VersionMismatch` fault of the listener's own, or `405`, `413` or `415`                 | `reason`: `method`, `media-type`, `size`, `xml`, `envelope`, `version`, `must-understand`, `operation`, `action`, `message`, `header`, `security` or `addressing`; `problems`; `route`, once the operation is known; `responder`, `status`, `fault`, `duration`                                                  |
| `request.failed`          | `error` | It was answered with the `Receiver` fault, `The request could not be answered`                                                               | `reason`: `mapping`, `parameters`, `workflow`, `agent`, `store`, `responder`, `response` or `internal`; `error`, when the mapping, a store or a responder failed; `problems`, for `parameters` and `response`; as far as they apply `handler`, `workflow` or `agent`, `responder`; `status`, `fault`, `duration` |
| `request.cancelled`       | `info`  | The client went away before it was answered. Nothing was sent                                                                                | `handler`, `workflow` or `agent`, of the handler that was running; `duration`                                                                                                                                                                                                                                    |
| `operation.unimplemented` | `warn`  | When the listener starts, for each operation of an endpoint it serves that no route serves                                                   | `endpoint`, `operation`                                                                                                                                                                                                                                                                                          |
| `wsdl.served`             | `debug` | With `publishWsdl`, the WSDL, or a file it imports, was published                                                                            | `document`, what was asked for, such as `wsdl` or `xsd=1`; `status`, `duration`                                                                                                                                                                                                                                  |

A workflow or agent that fails reports its own error, in `workflow.failed` or `agent.failed`; with the reason `internal`, the error is in the system log. `problems` is a list: for `request.rejected` and `response`, what doesn't fit, each with its path, such as `PlaceOrder/item[2]/quantity`, never a value of the call; for `parameters`, what the workflow or agent found wrong, each with a `path` and a `message`. The reasons `mapping` and `parameters` are mistakes in the script, not in the call: a handler's `params` failed, or gave parameters its workflow or agent doesn't take.

### AssertStep events

| Event              | Level   | When                                    | Data                                                                                                                                                                                                  |
| ------------------ | ------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assertion.failed` | `error` | The step's condition gave a falsy value | `message`, the step's, if it gives one; `condition`, with its `expression`, its `location` in the script as `file:line:column`, and the `value` it gave, as text; `data`, the step's, if it gives any |

### LogStep events

| Event            | Level              | When         | Data              |
| ---------------- | ------------------ | ------------ | ----------------- |
| `outcome.logged` | The step's `level` | The step ran | The step's `data` |

### HttpConnector events

Each call ends in exactly one `call.completed` or `call.failed`, after one `call.retried` for each attempt that failed before it. The `url` is `baseUrl` and the `path`, without a query string, which can hold secrets, also one written in the `path`. `attempt` is the attempt that failed, from 1. `duration` is in milliseconds, from the first attempt, with the waits between attempts. `error` is the reason, as text.

| Event            | Level   | When                                 | Data                                      |
| ---------------- | ------- | ------------------------------------ | ----------------------------------------- |
| `call.completed` | `debug` | The other system answered            | `method`, `url`, `statusCode`, `duration` |
| `call.retried`   | `info`  | A call failed and is tried again     | `method`, `url`, `attempt`, `error`       |
| `call.failed`    | `warn`  | A call failed for good, or timed out | `method`, `url`, `error`, `duration`      |

The events hold neither headers nor bodies, and none of their fields is public: a client that follows a run gets at most their message. What a step stores of a response, its headers and its body, is in the step's own `step.completed`, at `debug` ([Workflow events](#workflow-events)): give the step a `Result` that marks as `sensitive` what must not be logged.

### OpenApiConnector events

The events of an [HttpConnector](#httpconnector-events), with the `operationId` of an operation that has one, and its own. The `url` is the base URL and the path as the document writes it, such as `/stock/{item}`: without the values of its parameters, which can be personal data, and without the query string.

| Event              | Level   | When                                                  | Data                                                     |
| ------------------ | ------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `document.checked` | `info`  | The document was read, when the service starts        | `version`, `operations`                                  |
| `call.completed`   | `debug` | The other system answered                             | `operationId`, `method`, `url`, `statusCode`, `duration` |
| `call.retried`     | `info`  | A call failed and is tried again                      | `operationId`, `method`, `url`, `attempt`, `error`       |
| `call.failed`      | `warn`  | A call failed for good, or timed out                  | `operationId`, `method`, `url`, `error`, `duration`      |
| `call.rejected`    | `warn`  | A request doesn't match the document, and wasn't sent | `operationId`, `method`, `url`, `problems`               |

`document.checked` is emitted once, when the service starts: `version` is `3.0` or `3.1`, and `operations` how many operations the document has. `operationId` is absent for an operation that has none. `attempt` is the attempt that failed, from 1. A request that doesn't match the document emits only `call.rejected`, without a `duration`: no call was made, so no `call.failed` follows. Each of `problems` has `in`, `name` for a parameter or a header, `path`, `code` and `message`, which shows no value; the `pointer` and the details, such as `limit`, are only in the error's `errors`.

### McpConnector events

None holds a call's arguments or result, and the `url` is without its query string, which can hold secrets. `operation` is `tools/list` or `tools/call`, and `tool` is left out for a listing.

`tools.listed` is emitted when the server was asked for its tools, not when a listing that is still kept was used. A call's `duration` includes opening the connection, for the first call and for one after a connection failed. `error` is the reason as text: the server's message, or, for a server that can't be reached, `fetch failed`. A request that is refused before it is sent, for want of a tool or for `arguments` that aren't an object, emits none of these: its step's `step.failed` says why.

| Event            | Level   | When                                              | Data                                     |
| ---------------- | ------- | ------------------------------------------------- | ---------------------------------------- |
| `tools.listed`   | `debug` | The server's tools were listed                    | `url`, `count`, `duration`               |
| `call.completed` | `debug` | A tool was called                                 | `tool`, `isError`, `duration`            |
| `call.retried`   | `info`  | A call got no answer and is tried again           | `operation`, `tool`, `attempt`, `error`  |
| `call.failed`    | `warn`  | A listing or a call failed for good, or timed out | `operation`, `tool`, `error`, `duration` |

### FilesystemConnector events

One for each operation. None holds what a file contains, and paths are relative to the root, which is never named.

| Event            | Level   | When                                                                                                                 | Data                                                                                                                                                                                       |
| ---------------- | ------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `call.completed` | `debug` | An operation finished                                                                                                | `operation`; `path`, cleaned up: the `from` of a move or copy, `.` for the root; `to`, for a move or copy; `bytes`, read by a `read`, written by a `write`, copied by a `copy`; `duration` |
| `call.refused`   | `warn`  | A path wasn't one it takes, left the root, or led out through a link; or a change was asked of a read-only connector | `operation`; `path`: the request's `path`, or `from`, as given, cut short after 200 characters, also when it was `to` or a `pattern` that was refused; `reason`                            |
| `call.failed`    | `warn`  | The request wasn't valid, or the operation failed                                                                    | `operation`, if it named one; `path`, as for `call.refused`; `code`; `error`, the message; `duration`                                                                                      |

| `reason`            | The step's code      |
| ------------------- | -------------------- |
| `invalid-path`      | `FS_INVALID_REQUEST` |
| `outside-root`      | `FS_OUTSIDE_ROOT`    |
| `link-outside-root` | `FS_OUTSIDE_ROOT`    |
| `read-only`         | `FS_READ_ONLY`       |

A path that leaves the root, `outside-root`, or leads out of it, `link-outside-root`, may be an attempt to get out: watch for `call.refused` in the app log.

The workflow's own events do hold what a file contains: at `debug`, the `step.completed` of a `read` has the value the step stored, with the file's `content`. To keep it out of the log, give the step a `Result` that marks it `sensitive`:

```text
ConnectorStep(order)
  connector = @files
  options
    operation = "read"
    path = {{ params.path }}
    format = "json"
  Result
    path: string
    content:
      sensitive = true
      additionalProperties = true
      id: string
    size: integer
    modified: string
```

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

### Neo4jConnector events

One for each query and retry, and for each warning of Neo4j's when it checks a query. None holds the value of a parameter or a record; the Cypher of a step is part of the script, not data.

| Event             | Level   | When                                                                    | Data                                                                                                       |
| ----------------- | ------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `queries.checked` | `debug` | Neo4j checked the queries, when the service started                     | `count`, `duration`                                                                                        |
| `query.warned`    | `warn`  | Neo4j warned of a query when it checked it, such as of an unknown label | `query`, the query's id, or `cypher`, cut short at 200 characters; `notification`, Neo4j's code; `message` |
| `call.completed`  | `debug` | A query completed                                                       | `query` or `cypher`, `rowCount`, `duration`                                                                |
| `call.retried`    | `info`  | A query failed in a way that is safe to repeat, and is tried again      | `query` or `cypher`, `attempt`, `neo4jCode`, `error`                                                       |
| `call.failed`     | `warn`  | A query failed                                                          | `query` or `cypher`, `code`, `neo4jCode`, `error`, `duration`                                              |

### RedisConnector events

One for each step's command, and each retry. Each names the command, which is part of the script; none holds a key, a field or a value, which can hold data.

| Event            | Level   | When                                                                 | Data                                                                                               |
| ---------------- | ------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `call.completed` | `debug` | A command ran                                                        | `command`, `duration`                                                                              |
| `call.retried`   | `info`  | A command failed in a way that is safe to repeat, and is tried again | `command`, `attempt`, from 1, `redisError`: Redis's word for the error, such as `LOADING`; `error` |
| `call.failed`    | `warn`  | A command failed, or took longer than `timeout`                      | `command`, `code`, `redisError`, `error`, `duration`                                               |

### KafkaConnector events

One for each step that sends. None holds a key, a value or a header.

| Event            | Level   | When                                                 | Data                                                                                                                |
| ---------------- | ------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `call.completed` | `debug` | Kafka has the step's messages                        | `topic`; `partition` and `offset`, of the first message; `count`, how many the step sent; `duration`                |
| `call.failed`    | `warn`  | A step's send failed, or Kafka didn't answer in time | `topic`, `code`, `kafkaError`: Kafka's name for what went wrong, such as `NOT_ENOUGH_REPLICAS`; `error`; `duration` |

### AmqpConnector events

One for each step that sends. None holds a body, a property or an annotation.

| Event            | Level   | When                                                         | Data                                                                                                                          |
| ---------------- | ------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `call.completed` | `debug` | The broker has the step's messages                           | `address`; `messageId`, of the first message; `count`, how many the step sent; `duration`                                     |
| `call.failed`    | `warn`  | A step's send failed, or the broker didn't settle it in time | `address`, `code`, `condition`: AMQP's name for what went wrong, such as `amqp:not-found`, if it has one; `error`; `duration` |

### GrpcConnector events

One for each step that calls, with `method`, as the step names it, and `duration`, in milliseconds, from the first attempt, with the waits between attempts. None holds a message or metadata.

| Event            | Level   | When                                                                          | Data                                                                                                                                        |
| ---------------- | ------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `call.completed` | `debug` | The server answered the call, with any status                                 | `code`, the status it ended with, such as `OK` or `NOT_FOUND`; `attempts`, how many times it was called, when more than once                |
| `call.failed`    | `warn`  | The call got no answer, or its request couldn't be made, or its response read | `code`, the connector's, such as `GRPC_UNAVAILABLE`; `status`, the status it ended with, such as `UNAVAILABLE`, when it was called; `error` |

### GraphqlConnector events

The [HttpConnector's events](#httpconnector-events), `call.completed`, `call.retried` and `call.failed`, for each call it sends, each with `query`, the id of the connector's query the step sent, if it sent one, `operation`, `query` or `mutation`, and `operationName`, if it has one, before the HttpConnector's data. Their `url` is the `endpoint` without its query string, which can hold secrets. And one of its own:

| Event           | Level  | When                                                                                        | Data                                                                                             |
| --------------- | ------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `call.rejected` | `warn` | A request it didn't send, since it isn't one it can send, as `GRAPHQL_INVALID_REQUEST` says | `query` and `operationName`, if the step gave them; `problems`, what is wrong, each naming where |

None holds a variable, a header or a value of the response, and none of their fields is public.

### SoapConnector events

One for each step that calls, with `operation`, as the step names it, and one for each retry. None holds a message, a header block, a password or a fault's detail, and none of their fields is public.

| Event            | Level   | When                                                                                         | Data                                                                                                                                                                                                                                     |
| ---------------- | ------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `call.completed` | `debug` | The server answered, with the response, a fault, or an answer of HTTP, which the step stores | `status`, the HTTP status; `fault`, the fault's code, when it answered with one; `attempts`, how many times it was called, when more than once; `ignored`, the paths of what the answer held that its schema doesn't declare; `duration` |
| `call.retried`   | `info`  | A call that got no answer is tried again                                                     | `attempt`, the one that failed, from 1; `error`                                                                                                                                                                                          |
| `call.failed`    | `warn`  | The call got no answer, or its request couldn't be made, or its answer read                  | `code`, the connector's, such as `SOAP_UNAVAILABLE`; `error`; `duration`                                                                                                                                                                 |

The other blocks of the Standard Distribution emit no events of their own.

## Telemetry

With `TESSERE_TELEMETRY=true`, the Standard Distribution records traces and metrics with OpenTelemetry, and exports them over OTLP. It is configured by OpenTelemetry's variables, read from the environment, and the `.env` file:

| Variable                                                                                                          | What it sets                                                                                                                                           | Default                           |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `OTEL_SERVICE_NAME`                                                                                               | The service's name                                                                                                                                     | The `Service`'s `title`           |
| `OTEL_RESOURCE_ATTRIBUTES`                                                                                        | More attributes of the service, such as `deployment.environment.name=production`                                                                       |                                   |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                                                                     | Where OTLP goes, with `/v1/traces`, `/v1/metrics` and `/v1/logs`                                                                                       | `http://localhost:4318`           |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `…_METRICS_…`, `…_LOGS_…`                                                   | Where one signal goes, as a whole URL                                                                                                                  |                                   |
| `OTEL_EXPORTER_OTLP_PROTOCOL`, and `…_TRACES_PROTOCOL` and so on                                                  | `http/protobuf` or `http/json`                                                                                                                         | `http/protobuf`                   |
| `OTEL_EXPORTER_OTLP_HEADERS`                                                                                      | Headers of each export, as `name=value,…`, such as a backend's key                                                                                     |                                   |
| `OTEL_EXPORTER_OTLP_TIMEOUT`                                                                                      | Milliseconds an export may take, its retries included                                                                                                  | `10000`                           |
| `OTEL_EXPORTER_OTLP_COMPRESSION`                                                                                  | `gzip` or `none`                                                                                                                                       | `none`                            |
| `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`                                             | `otlp`, `console` or `none`, for each signal                                                                                                           | `otlp`                            |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG`                                                                  | `always_on`, `always_off`, `traceidratio`, `parentbased_always_on`, `parentbased_always_off` or `parentbased_traceidratio`, with the ratio from 0 to 1 | `parentbased_always_on`           |
| `OTEL_PROPAGATORS`                                                                                                | `tracecontext`, `baggage` or `none`                                                                                                                    | `tracecontext`                    |
| `OTEL_METRIC_EXPORT_INTERVAL`                                                                                     | Milliseconds between exports of metrics                                                                                                                | `60000`                           |
| `OTEL_BSP_SCHEDULE_DELAY`, `OTEL_BSP_MAX_QUEUE_SIZE`, `OTEL_BSP_MAX_EXPORT_BATCH_SIZE`, `OTEL_BSP_EXPORT_TIMEOUT` | How spans are batched                                                                                                                                  | `5000`, `2048`, `512` and `30000` |
| `OTEL_BLRP_SCHEDULE_DELAY`, `OTEL_BLRP_MAX_QUEUE_SIZE`, `OTEL_BLRP_MAX_EXPORT_BATCH_SIZE`                         | How log records are batched, an [OpenTelemetrySink](#opentelemetrysink)'s among them                                                                   | `1000`, `2048` and `512`          |
| `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT`, `OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT`                                            | How long an attribute's value may be, and how many a span keeps                                                                                        | No limit, and `128`               |
| `OTEL_SDK_DISABLED`                                                                                               | `true` keeps telemetry off, whatever `TESSERE_TELEMETRY` says                                                                                          | `false`                           |

A value that can't be used, such as a sampler the service doesn't have, is written to the system log as a warning, and the default is used. gRPC isn't available. Every span, metric and record carries the service's `service.name`, `service.version` (the `Service`'s `version`), `service.instance.id`, a new one each time a process starts, `telemetry.distro.name` and `telemetry.distro.version`, the distribution's, `tessere.worker` on several workers, and the host's and the process's attributes.

### Spans

| Block                                                                                         | Span                                                                                                                                                                                                     | Kind     |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| [HttpListener](#httplistener), [OpenApiListener](#openapilistener)                            | A request, named for its method and route, `GET /orders/{id}`, or its method alone when it matches no route                                                                                              | Server   |
| [McpListener](#mcplistener)                                                                   | A request, `tools/call <tool>` or `tools/list`                                                                                                                                                           | Server   |
| [ScheduleListener](#schedulelistener)                                                         | A run, `schedule <id>`, which starts a trace of its own                                                                                                                                                  | Internal |
| [FilesystemListener](#filesystemlistener)                                                     | A run, `watch <id>` for its watcher, which starts a trace of its own                                                                                                                                     | Internal |
| [KafkaListener](#kafkalistener)                                                               | A message a route took, `process <topic>`, which continues the trace its producer sent                                                                                                                   | Consumer |
| [AmqpListener](#amqplistener)                                                                 | A message a route took, `process <address>`, which continues the trace its publisher sent                                                                                                                | Consumer |
| [GrpcListener](#grpclistener)                                                                 | A call, named for its method, `shop.v1.Orders/PlaceOrder`, which continues the trace its caller sent                                                                                                     | Server   |
| [GraphqlListener](#graphqllistener)                                                           | A request, named for its operation, `query Order`, or its type alone for one without a name, `mutation`; `POST /graphql` until its operation is known                                                    | Server   |
| [SoapListener](#soaplistener)                                                                 | A call, named for its service and operation, `OrderService/PlaceOrder`, or its service alone until its operation is known, which continues the trace its caller sent                                     | Server   |
| [Workflow](#workflow)                                                                         | A run, `workflow <id>`, and each step that runs, `step <id>`, with `code.file.path` and `code.line.number`; each run of a [CollectionStep](#collectionstep), `step <id> item`, with `tessere.step.index` | Internal |
| [Agent](#agent)                                                                               | A run, `invoke_agent <id>`, and each tool it calls, `execute_tool <tool>`                                                                                                                                | Internal |
| [AnthropicModel](#anthropicmodel), [OpenAIModel](#openaimodel), [BedrockModel](#bedrockmodel) | A call, `chat <model>`, with the tokens it used                                                                                                                                                          | Client   |
| [HttpConnector](#httpconnector), [OpenApiConnector](#openapiconnector)                        | Each attempt of a call, named for its method, `GET`, and for an OpenApiConnector the path's template, `GET /orders/{id}`                                                                                 | Client   |
| [McpConnector](#mcpconnector)                                                                 | Each attempt, `tools/call <tool>` or `tools/list`                                                                                                                                                        | Client   |
| [PostgresConnector](#postgresconnector), [MysqlConnector](#mysqlconnector)                    | Each attempt of a statement, its operation and the query's id, `SELECT order-by-id`                                                                                                                      | Client   |
| [MongodbConnector](#mongodbconnector)                                                         | Each attempt of an operation, with its collection, `find orders`                                                                                                                                         | Client   |
| [Neo4jConnector](#neo4jconnector)                                                             | Each attempt of a query, its operation and the query's id, `MATCH customer`                                                                                                                              | Client   |
| [RedisConnector](#redisconnector)                                                             | Each attempt of a command, named for it, `HGETALL`, with the database's number, never a key                                                                                                              | Client   |
| [FilesystemConnector](#filesystemconnector)                                                   | Each operation, `fs <operation>`                                                                                                                                                                         | Internal |
| [KafkaConnector](#kafkaconnector)                                                             | Each step's send, `send <topic>`                                                                                                                                                                         | Producer |
| [AmqpConnector](#amqpconnector)                                                               | Each step's send, `send <address>`                                                                                                                                                                       | Producer |
| [GrpcConnector](#grpcconnector)                                                               | Each attempt of a call, named for its method, `stock.v1.Inventory/GetStock`                                                                                                                              | Client   |
| [GraphqlConnector](#graphqlconnector)                                                         | Each attempt of a call, as an HttpConnector's, named for its method and the endpoint's path, `POST /graphql`, with the operation's type and name                                                         | Client   |
| [SoapConnector](#soapconnector)                                                               | Each attempt of a call, named for its service and operation, `CustomerService/GetCustomer`                                                                                                               | Client   |

Every span carries `tessere.component.type` and, for a block with an id, `tessere.component.id`. A span that failed has the status of an error and `error.type`, the error's code; a request answered with a 5xx fails its span, one answered with a 4xx doesn't, a gRPC call fails it with a status that is the server's error ([Status codes of gRPC](#status-codes-of-grpc)), a SOAP call with a `Receiver` fault, a SoapConnector's attempt with any fault, and a GraphQL request with a field that failed with `INTERNAL_SERVER_ERROR`. A request continues the trace of its `traceparent` header, or for an MCP request of the `traceparent` in its `_meta`, a Kafka message that of its `traceparent` header, a gRPC call that of its `traceparent` metadata, and a SOAP call that of its `traceparent` header. The HttpConnector, OpenApiConnector, GraphqlConnector and McpConnector carry the trace on to the systems they call, the KafkaConnector in the headers of each message it sends, the GrpcConnector in the metadata of each call, and the SoapConnector in the HTTP headers of each call. The attributes of each span, and the conventions it follows, are in its component's SPEC. Those of agents, models and MCP follow conventions of OpenTelemetry's that are still in development, and may change with them.

### Metrics

| Metric                                                                  | What it measures                                                                                                                 | Unit                        |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `http.server.request.duration`                                          | Requests to an HTTP, OpenAPI or GraphQL listener                                                                                 | `s`                         |
| `http.server.active_requests`                                           | Requests in progress                                                                                                             | `{request}`                 |
| `http.client.request.duration`                                          | Attempts of an HttpConnector's, an OpenApiConnector's or a GraphqlConnector's calls                                              | `s`                         |
| `mcp.server.operation.duration`, `mcp.client.operation.duration`        | Requests to an McpListener, and an McpConnector's attempts                                                                       | `s`                         |
| `db.client.operation.duration`                                          | Attempts of a PostgresConnector's, a MysqlConnector's, a MongodbConnector's, a Neo4jConnector's or a RedisConnector's operations | `s`                         |
| `db.client.connection.wait_time`                                        | The time an attempt waited for a connection of a PostgresConnector's or a MysqlConnector's pool                                  | `s`                         |
| `db.client.connection.count`, `db.client.connection.pending_requests`   | A PostgresConnector's connections, idle or used, and the requests waiting for one                                                | `{connection}`, `{request}` |
| `gen_ai.client.operation.duration`, `gen_ai.client.token.usage`         | Calls to a model, and the tokens they used, as input and output                                                                  | `s`, `{token}`              |
| `tessere.workflow.duration`                                             | Runs of a workflow, with their outcome                                                                                           | `s`                         |
| `tessere.agent.duration`                                                | Runs of an agent                                                                                                                 | `s`                         |
| `tessere.listener.run.duration`                                         | Runs of a ScheduleListener or a FilesystemListener                                                                               | `s`                         |
| `messaging.process.duration`                                            | Messages a KafkaListener's or an AmqpListener's routes took, with their outcome                                                  | `s`                         |
| `messaging.client.operation.duration`, `messaging.client.sent.messages` | A KafkaConnector's or an AmqpConnector's sends, and the messages they sent                                                       | `s`, `{message}`            |
| `rpc.server.call.duration`, `rpc.client.call.duration`                  | Calls to a GrpcListener or a SoapListener, and a GrpcConnector's or a SoapConnector's attempts, with their status                | `s`                         |
| `tessere.schedule.runs.skipped`                                         | Times a schedule was due and didn't run, because a run was still going or it was missed                                          | `{run}`                     |

Durations are measured in milliseconds, as everything in Tessere is, and exported in seconds, as OpenTelemetry's conventions measure them. A metric's attributes are few, so that its series stay few: ids of the script's blocks, methods, routes, topics, addresses, status codes and outcomes, never a session or a value of a request.

## Diagnostics

`tessere validate` and `tessere run` print each problem they find in a script:

```
index.tess:30:24: error DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'gret'. Available: greet
```

That is the file, line and column, counted from 1; the severity, `error` or `warning`; the code; and a message, often with the alternatives. A problem in an imported file also names the files that imported it, each on a line `imported from <file>`. Errors stop a script from running, and warnings don't: a script with only warnings is valid. Problems are not listed in the order of their lines.

A problem found while the files are read stops the check: a `DSL_SYNTAX`, a `DSL_IMPORT` or a `DSL_INVALID_EXPRESSION` is then the only problem reported, and the rest of the script is checked once it is fixed.

| Code                       | Severity | Raised when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DSL_SCRIPT_NOT_FOUND`     | Error    | The script can't be read, such as one whose path leads to no file, or to a folder. It has no line and column to point at: the message names the file by its full path, as the path given resolves from the working folder, and says why, as in `Cannot read the script /home/me/shop/src/index.tess: no such file or directory`                                                                                                                                                                               |
| `DSL_SYNTAX`               | Error    | The text doesn't match the grammar: wrong indentation, a brace, two entries on a line, a word that isn't quoted, an invalid number, a string, expression or placeholder that isn't closed                                                                                                                                                                                                                                                                                                                     |
| `DSL_IMPORT`               | Error    | An imported file can't be read, or holds no blocks; an import's path is absolute or leaves the project root; a file is imported in a cycle; the main file doesn't hold exactly one block. A problem of an import is reported where the import is written                                                                                                                                                                                                                                                      |
| `DSL_INVALID_EXPRESSION`   | Error    | An expression names an engine the distribution doesn't have, or the engine rejects what is in it                                                                                                                                                                                                                                                                                                                                                                                                              |
| `DSL_UNKNOWN_TYPE`         | Error    | A block's type doesn't exist where it is written: not in the distribution, or only inside another block, as `Route` is; or the root block isn't `Service`                                                                                                                                                                                                                                                                                                                                                     |
| `DSL_TYPE_NOT_ACCEPTED`    | Error    | A block's type exists but isn't accepted where it is written. The message lists the types that are                                                                                                                                                                                                                                                                                                                                                                                                            |
| `DSL_ID_REQUIRED`          | Error    | A block needs an id and has none; takes none and has one; must be written with a reference, as `Workflow(@id)`, and isn't; or a collection, such as `Routes`, is given an id                                                                                                                                                                                                                                                                                                                                  |
| `DSL_UNKNOWN_ATTRIBUTE`    | Error    | An attribute, child block or collection isn't declared by the block's type; an entry is written in the wrong form, such as a child block as an attribute; a block is written in a block that holds only attributes, such as a listener's `Config`; an attribute is written in a collection; blocks that go directly in a block, such as `Service`'s definitions, are written in a collection; a property, `name: type`, or a `- ` item is written outside a schema                                            |
| `DSL_MISSING_REQUIRED`     | Error    | A required attribute, child block, collection or key of an object is missing; a block or an object gives none of the entries it needs one of, such as a validator without a part or a `condition`; `Service` has no listener; a call leaves out a required parameter; a schema has no type                                                                                                                                                                                                                    |
| `DSL_INVALID_VALUE`        | Error    | A value doesn't match what its attribute accepts: its type, its allowed values, its range, length or pattern, or the number of items of a list or of blocks of a collection; an object has a key its attribute doesn't declare; a literal is written where a reference is expected; a call gives a parameter its workflow doesn't have, or a literal the parameter doesn't accept; the path of a file is absolute, leaves the project root, or is a data URL that can't be decoded; a block has a reserved id |
| `DSL_DUPLICATE_NAME`       | Error    | A name appears twice in a block, a key twice in an object, or a property twice in a schema                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `DSL_DUPLICATE_ID`         | Error    | An id is used twice where it must be unique: among the service's definitions, among the blocks of one collection, among the steps of a workflow at any depth, or among the rules of a `Params`                                                                                                                                                                                                                                                                                                                |
| `DSL_UNRESOLVED_REFERENCE` | Error    | A reference names no definition, or one of the wrong kind; an alias, such as `Handler(@id)`, finds no block of its type with that id around it; a query isn't one of the step's connector. The message lists what is available                                                                                                                                                                                                                                                                                |
| `DSL_REFERENCE_CYCLE`      | Error    | Definitions refer to each other in a cycle, such as two agents that are each other's tools, or two workflows that call each other                                                                                                                                                                                                                                                                                                                                                                             |
| `DSL_EXCLUSIVE`            | Error    | A block, or an object, gives more than one of the entries it takes only one of, such as a handler's `Workflow` and `Agent`                                                                                                                                                                                                                                                                                                                                                                                    |
| `DSL_UNKNOWN_EVENT`        | Error    | A name in a `Stream`'s or `Progress`'s `events`, or an `Event`'s `on`, matches no event a block declares                                                                                                                                                                                                                                                                                                                                                                                                      |
| `DSL_FILE_NOT_FOUND`       | Error    | The file of a `%file(...)%`, `%json(...)%` or `%yaml(...)%` can't be read, such as one that doesn't exist, or a directory                                                                                                                                                                                                                                                                                                                                                                                     |
| `DSL_INVALID_FILE`         | Error    | The file of a `%json(...)%` or `%yaml(...)%` isn't valid JSON or YAML. The message says what is wrong, and where in the file                                                                                                                                                                                                                                                                                                                                                                                  |
| `DSL_NOT_ALLOWED`          | Error    | A reference, placeholder or expression appears where it isn't allowed; a file gives a value that must be known when the script is validated; an expression in a workflow can give a different value on every run; an object uses the reserved key `"$__value__"`; an alias has entries of its own, stands outside a collection, or is inside the block it stands for; a `TestSuite` is written in a script instead of a test file                                                                             |
| `DSL_UNKNOWN_NAME`         | Error    | An expression uses a name that isn't in scope. The message lists the names that are                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `DSL_UNKNOWN_CONFIG_KEY`   | Error    | An expression reads a key of `config` that isn't defined, or in `Config`, isn't defined above it                                                                                                                                                                                                                                                                                                                                                                                                              |
| `DSL_UNKNOWN_PROPERTY`     | Error    | An expression reads a property that the schema of what it reads doesn't declare, such as `params.nmae`, or a rule's `when` or `path` names a parameter that `Params` doesn't declare                                                                                                                                                                                                                                                                                                                          |
| `DSL_NO_EFFECT`            | Warning  | An entry has no effect: a rule's `when` that names a parameter always given, or a block that is never reached because one above it always matches first, such as a responder after one without a condition, or a handler of a route after one that calls a workflow or an agent                                                                                                                                                                                                                               |
| `DSL_SHADOWED_ID`          | Warning  | A block has the type and id of a definition that an alias in its place would stand for, such as `Handler(check-token)` in a route whose listener has a handler `check-token`: it is a new block, and that definition doesn't run there. For a block that holds nothing, an editor offers the alias, `Handler(@check-token)`, as its fix                                                                                                                                                                       |
| `DSL_EXPRESSION_WARNING`   | Warning  | An expression's engine reports a warning, such as a body without a `return`                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### Diagnostics of an HTTP listener

What `tessere validate` reports for the mistakes made most in an [HttpListener](#httplistener):

| Mistake                                                                                                                                                                       | Diagnostic                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An `HttpListener` or a `Route` without an id; a block of the listener's `Handlers`, `Validators` or `Responders` without one; an `Event` without one                          | `DSL_ID_REQUIRED`: `Route needs an id, as in Route(my-id)`                                                                                                                     |
| A `Stream` with an id                                                                                                                                                         | `DSL_ID_REQUIRED`: `Stream does not take an id`                                                                                                                                |
| `Workflow` or `Workflow(name)` in a handler, without `@`                                                                                                                      | `DSL_ID_REQUIRED`: `Workflow refers to a workflow by its id, as in Workflow(@my-id)`                                                                                           |
| No `Config`, `port`, `Routes`, `method`, `path` or `Handlers`; a handler without `Responders`; a validator without a `Responder`; an `Event` without `on`                     | `DSL_MISSING_REQUIRED`                                                                                                                                                         |
| A validator with neither a part nor a `condition`                                                                                                                             | `DSL_MISSING_REQUIRED`: `Validator needs at least one of: Body, Query, Headers, Path, condition`                                                                               |
| `Routes`, a route's `Handlers` or a handler's `Responders` without a block                                                                                                    | `DSL_INVALID_VALUE`: `'Routes' needs at least 1 entry`                                                                                                                         |
| A `port`, `drainTimeout`, `keepAlive` or `statusCode` out of range, a `method` that isn't one of the five, a `path` that doesn't start with `/`, a header written as a number | `DSL_INVALID_VALUE`                                                                                                                                                            |
| An attribute or entry the block doesn't have, such as a `condition` in a validator's `Responder`, or a `Stream` in a handler instead of in its call                           | `DSL_UNKNOWN_ATTRIBUTE`, with the ones available                                                                                                                               |
| An expression as `statusCode`                                                                                                                                                 | `DSL_NOT_ALLOWED`: `An expression is not allowed in 'statusCode'`                                                                                                              |
| Entries below `Handler(@id)`, `Validator(@id)` or `Responder(@id)`                                                                                                            | `DSL_NOT_ALLOWED`: `Handler(@h) stands for the definition it refers to, so it cannot have a body of its own`                                                                   |
| `Handler(check-token)` in a route, without `@`, where the listener has a handler `check-token`                                                                                | `DSL_SHADOWED_ID`, a warning: `Handler(check-token) is a new Handler, which holds nothing, not HttpListener(api)'s Handler 'check-token': did you mean Handler(@check-token)?` |
| A reference to an id that the listener's collection of that type doesn't have; `Workflow(@id)` of an agent, or `Agent(@id)` of a workflow                                     | `DSL_UNRESOLVED_REFERENCE`: `No Handler here has the id 'nope'. Available: h`                                                                                                  |
| Two blocks with one id in the listener's `Handlers`, `Validators` or `Responders`; two routes, or two `Event` blocks of a `Stream`, with one id                               | `DSL_DUPLICATE_ID`                                                                                                                                                             |
| Both a `Workflow` and an `Agent` in a handler                                                                                                                                 | `DSL_EXCLUSIVE`: `Handler takes only one of Workflow, Agent, not Workflow and Agent`                                                                                           |
| Two `Workflow` calls in a handler                                                                                                                                             | `DSL_DUPLICATE_NAME`: `'Workflow' appears more than once in Handler`                                                                                                           |
| A handler of a route after one that calls a workflow or an agent, which answers every request                                                                                 | `DSL_NO_EFFECT`, a warning: `Handler(late) is never reached: Handler(@check) above it has a Workflow, so no Handler after it runs`                                             |
| A key of `params` that isn't a parameter, or a literal of the wrong type                                                                                                      | `DSL_INVALID_VALUE`: `'nmae' is not one of the Params of @echo. Available: name, count, tags`                                                                                  |
| A required parameter without a default that `params` doesn't give                                                                                                             | `DSL_MISSING_REQUIRED`: `'name' is required by the Params of @echo`                                                                                                            |
| A responder that reads a key the `Result` of its handler's call doesn't declare                                                                                               | `DSL_UNKNOWN_PROPERTY`: `'workflow.fonud' reads 'fonud', which workflow doesn't have. Available: found, order`                                                                 |
| A name that isn't in scope, such as `errors` outside a validator's `Responder`, or `session` in `Session`                                                                     | `DSL_UNKNOWN_NAME`: `The name 'errors' is not available here. Available: config, request, session, workflow, agent, vars`                                                      |
| A name in `events`, or an `Event`'s `on`, that no block declares as an event                                                                                                  | `DSL_UNKNOWN_EVENT`: `'events' names 'nope.event', which no type declares as an event`                                                                                         |
| An `Event` with the id of one of the stream's own events                                                                                                                      | `DSL_INVALID_VALUE`: `Event cannot have the id 'result', which is reserved: start, text, partial, retry, result, error, nested-text, nested-partial, nested-retry`             |
| A dot in an id, as in `Event(my.event)`                                                                                                                                       | `DSL_SYNTAX`                                                                                                                                                                   |
| A responder after one without a `condition`, or with `condition = true`; an `Event` whose events the blocks above it always take                                              | `DSL_NO_EFFECT`, a warning: `Responder(second) is never reached: Responder(first) above it has no condition, so it always matches first`                                       |

Not found by `tessere validate`, and reported when the service starts, which then fails: two routes with the same method and path, and a path that isn't valid ([Route](#route)). Not reported at all: a `Session` attribute named `id`, text other than `.` or `-` directly after a path parameter, a `Path` part that doesn't declare every parameter of its route, and a `Headers` property written with capitals.

### Problems at start

Validation never reads the environment. So some problems only show when the service starts: an environment variable or a secret that isn't set; a value from the environment, a file or an expression that doesn't fit what its block expects; a value in a format a block requires, such as an author's email address. They name the block and its place in the script:

```
Cannot evaluate config.greeting in Config at index.tess:13:3: The environment variable 'GREETING', read at index.tess:15:16, is not set
Cannot build HttpListener 'api' at index.tess:19:5: Config.port must be an integer, not 'abc'
```
