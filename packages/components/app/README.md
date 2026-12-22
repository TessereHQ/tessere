# @tessere/app

App component for Tessere: `App`, the root of a script that describes a command-line app. Each `Command` maps a command line to a workflow or an agent, and writes what it gives to the terminal, with an exit code.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through [`@tessere/tessere-cli`](../../tessere-cli), the CLI Distribution, or a distribution of your own whose root is `App`, by writing its types in a Tessere script.

## Usage

```text
App
  name = "Tea shop support"
  // What users type.
  command = "teashop"
  version = "1.0.0"

  Command(quote)
    description = "What shipping a parcel to a country costs"

    Arguments
      Argument(country)
        description = "Where the parcel goes"
        directives = ["-c", "--country"]

    Options
      Option(weight)
        description = "Kilograms"
        default = "1"

    Workflow(@quote-shipping)
      params
        country = {{ command.arguments.country }}
        weight = {{ Number(command.options.weight) }}

    Outputs
      Output(unknown)
        condition = {{ !workflow.found }}
        stderr = {{ `No quote for ${command.arguments.country}` }}
        exitCode = 3
      Output(text)
        stdout = {{ `€${workflow.cost.toFixed(2)}` }}

  Workflow(quote-shipping)
    ...
```

```bash
tessere-cli run --script teashop.tess -- quote --country NL --weight 2.5
# €9.85
```

## The app

`name` is for people to read, and `command` the word users type, which the help shows. `version` is what `--version` shows. `Config`, `Logger`, `Models`, `Connectors`, `Workflows`, `Agents` and `Schemas` are a `Service`'s. In place of `Listeners`, an app has `Commands`, at least one. Its `Options` are taken by every command, after the built-in `--quiet`, `--nocolor`, `--version` and `--help`, and its `Outputs` are those that commands reuse, as `Output(@id)`, and `Output(failed)`.

## Commands

A command's id is the word that selects it, whatever its case, and its `description` what the help says of it. It calls exactly one workflow or agent, whose `params` read `command`:

- `command.name`, the command's name;
- `command.arguments`, by name, which every line that runs the command must give;
- `command.options`, by name, the app's and the command's, with their `default` when the line doesn't give them.

An argument or an option has a `description`, and a `type`: `value`, the default, which takes the text after its directive, `switch`, which takes none, and is `true` or `false`, or `enum`, which takes one of its `values`. Its `directives` default to `--<id>`. Values are text, or `true` and `false`: convert them in `params`, as `Number(command.options.weight)`.

A command may also have a `Session` mapping, which reads `command`, as a listener's reads its event, and `traced`, the names of its values that also go on the span of the run, as `tessere.session.<name>`, while telemetry is on, such as `traced = ["country"]`. Name only what a trace is found by, never personal data. Written as a map, as `traced` with `country = {{ command.arguments.country }}` below it, it puts values of your own on the span instead, as `tessere.traced.<name>`, which read what the command's outputs read, once the run is done. While the operator captures `params` or `results`, the span of a run that failed also carries what its line gave, and what it wrote. While the operator captures `conditions`, the span of an output that failed also carries what its condition read.

## Outputs

A command writes the first of its `Outputs` whose `condition` holds, or that has none: its `stdout`, its `stderr`, and its `exitCode`, 0 by default. Text is written as it is, with color tags such as `<error>` shown on a terminal and removed elsewhere; anything else as JSON. A command with no output that holds writes nothing, and exits with 0. `--quiet` leaves stdout empty.

When a command fails, it writes its `Output(failed)`, or else the app's, with the failure as `error`: its `message`, and its `code` and `problems` when it has them. Without one, it writes `teashop quote: <message>` to stderr, and exits with 1. A line the app can't read, such as one without a required argument, shows the command's help, and exits with 1.

## Events

The app emits `command.started`, `command.completed`, with the output it wrote and its exit code, `command.failed`, with the reason (`mapping`, `parameters`, `workflow`, `agent`, `output` or `internal`), `command.rejected`, for a line it can't read, and `session.unmapped`.

See [SPEC.md](SPEC.md) for the full specification, and [the proposal](../../../docs/proposals/app.md) for what comes next.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/app
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
