# Proposal: apps, scripts that run as commands

Status: accepted, 2026-12-12, and implemented in its first two phases, an app ([#324](https://github.com/TessereHQ/tessere/issues/324)) and testing apps ([#325](https://github.com/TessereHQ/tessere/issues/325)), with the CLI Distribution, [`@tessere/tessere-cli`](../../packages/tessere-cli), which publishes apps' components as an npm package and an image, and whose command, `tessere-cli`, runs them. The specification now holds its requirements: APP-001 to APP-017 in the [app SPEC](../../packages/components/app/SPEC.md); CORE-052, with CORE-019, CORE-024, CORE-038 and CORE-048 amended, in the [core SPEC](../../packages/system/core/SPEC.md); CLI-012 and CLI-013 in the [CLI SPEC](../../packages/system/cli/SPEC.md); CONS-014 in the [console SPEC](../../packages/system/console/SPEC.md); DIST-013 and DIST-014, with CLI-002 and CLI-005 amended, in [SPEC.md](../../SPEC.md#5-distributions); the app's events in the [logger SPEC](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components); a test's `Command` call, with TEST-006 and TEST-007 amended, in the [test SPEC](../../packages/components/test/SPEC.md); and the open questions of section 16 as [OQ-79](../../SPEC.md#oq-79-several-roots) to [OQ-92](../../SPEC.md#oq-92-a-command-that-serves), but for standard input and following a run, which phase 4 takes up. Phases 3 to 5 are still to come.

This proposal adds a second root to Tessere: `App`, the root of a script that is a command-line app. A `Service` holds listeners and runs until it is stopped. An `App` holds commands, and runs once for each command line: it reads the line's arguments and options, runs a workflow or an agent with them, prints the result, and exits with a code. A new component, `@tessere/app`, provides it. An app's command line is what the `tessere` command's is: a definition of `@tessere/cli`, with its commands, arguments, options and help, written in a script rather than in TypeScript. A distribution that names `App` as its root (CORE-023) builds command-line tools, as the Standard Distribution builds services, and an app can be shipped as a command of its own, as the `tessere` command is.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 17 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Why apps](#2-why-apps)
3. [A complete example](#3-a-complete-example)
4. [The app](#4-the-app)
5. [Commands](#5-commands)
6. [Output and exit codes](#6-output-and-exit-codes)
7. [Help and version](#7-help-and-version)
8. [Running an app](#8-running-an-app)
9. [Shipping an app](#9-shipping-an-app)
10. [Building an app distribution](#10-building-an-app-distribution)
11. [Testing and debugging](#11-testing-and-debugging)
12. [How it works](#12-how-it-works)
13. [Changes to existing packages](#13-changes-to-existing-packages)
14. [Alternatives considered](#14-alternatives-considered)
15. [Phases](#15-phases)
16. [Open questions](#16-open-questions)
17. [Accepting the proposal](#17-accepting-the-proposal)

## 1. Summary

The proposal adds:

- **`App`**: a root block like `Service`, with the same definitions (`Config`, `Logger`, models, connectors, workflows, agents and named schemas), but with `Commands` where a service has `Listeners`. It has a `command`, the name users type, and options that every command takes.
- **`Command`**: one thing the app does, such as `teashop quote --country NL --weight 2.5`. Its `Arguments` and `Options` are the parameters of a `@tessere/cli` definition, as the `tessere` command's `--script` and `--root` are: each with its directives, such as `-w` and `--weight`, its type, `value`, `switch` or `enum`, its example and its default. It maps them to the `params` of exactly one workflow or agent, and chooses what to print from the result with its `Outputs`.
- **Output and exit codes**: an `Output` writes to stdout or stderr and sets the exit code: 0 when the command completed, 1 when it failed or its line was wrong, as the `tessere` command answers, and any code the script chooses for an outcome of its own, such as 3 for a customer that doesn't exist.
- **Help and version**: `@tessere/cli` reads an app's line and writes its help as it does the `tessere` command's, with the same built-in options, `--quiet`, `--nocolor`, `--version` and `--help`.
- **Running and shipping**: `tessere run --script app.tess -- quote --country NL` runs an app once. `tessere package` writes an npm package whose bin is the app, so that `npm install -g` gives users a `teashop` command, as installing a distribution gives them `tessere`.
- **App distributions**: a distribution still has exactly one root. One whose `services.yaml` names `root: App` builds apps. The Standard Distribution stays a distribution for services.

Workflows, agents, connectors, models, schemas, expressions and the DSL don't change: an app's workflows are workflows, and a file of them can be imported by a service's script and by an app's alike. Nor does what `@tessere/cli` reads and writes: the steps with which the `tessere` command answers a line move into it, so that the `tessere` command and every app answer theirs the same way. Core gains the contract of a root that runs once, `IApp`, and two kinds, `app` and `command`. The runtime engine gains `invoke`, which runs an app once, beside `start`, which starts a service.

## 2. Why apps

**The root is the distribution's choice.** A script's root block is whatever type the distribution names as its `root` (CORE-023, DSL-072), and the DSL knows no types of its own (DSL-020). Renaming `Project` to `Service` changed manifests, classes, tests and documents, but no rule of the DSL, which finds a root's `Config` by its kind and checks the ids of its definitions across the root, whatever the root is. Nothing ties Tessere to services but the one root type that exists.

**Not all integration work is a service.** Much of what a team integrates is run once, by a person or a pipeline:

- an operator's or support engineer's task, such as looking up a customer across three systems, or reissuing an invoice;
- a data fix, a migration or a bulk import;
- a step of a CI pipeline, such as checking a contract or seeding a test environment;
- a report run by hand;
- a question for an agent, asked from the terminal.

Today, such work is either a route of a service, which someone has to run, secure and call with `curl`, or a script in another language that calls the same systems again. In the second case, the integration lives twice, and the copy that runs from a terminal is out of reach of the people who own the behavior (G1, G2), and of Tessere's validation, tests and debugger.

**An app reuses everything.** Its connectors, workflows, agents, schemas, tests, debugging and telemetry are those of a service. What differs is only what starts a workflow and what happens to its result: a command line rather than an event, and text and an exit code rather than a reply.

**The parts exist.** The `tessere` command is a CLI definition, written in TypeScript in `@tessere/distro`, read by `@tessere/cli` and written out through `@tessere/console`. Both are general-purpose system packages (CLI-010, CONS-001). An app is a CLI definition written in a script instead, with the same commands, arguments, options, directives and help, each of whose commands runs a workflow. Its users meet the command line they know from `tessere`.

**It stays back-end work.** NG5 excludes front-end applications. An app has no user interface beyond the text it prints, and asks nothing while it runs (section 16): it is a back-end task run by hand. Section 17 changes NG5's wording to say so.

## 3. A complete example

`teashop` is a support tool for the tea shop of `examples/tea-shop`: it quotes shipping, shows a customer, and asks the shop's assistant. Its workflows and agent are imported from files that a service's script could import too.

```hcl
App
  name = "Tea shop support"
  // The name users type: in the help's usage lines, and as the bin of its
  // package.
  command = "teashop"
  description = "Answers the questions support gets about shipping and customers."
  version = "1.0.0"

  Config
    api = %env(TEASHOP_API, "https://api.teashop.example")%
    token = %secret(TEASHOP_TOKEN)%
    // Only ask needs it. Every run reads the whole Config, so it has a
    // default (section 16).
    openai_api_key = %env(OPENAI_API_KEY, "")%

  // Options every command takes, beside the built-in --quiet, --nocolor,
  // --version and --help.
  Options
    Option(json)
      description = "Print the result as JSON"
      type = "switch"
      directives = ["-j", "--json"]

  HttpConnector(shop)
    Config
      baseUrl = {{ config.api }}
      headers
        Authorization = "Bearer {{ config.token }}"

  Command(quote)
    description = "What shipping a parcel to a country costs"

    // Arguments are required on the command line, options are not.
    Arguments
      Argument(country)
        description = "Where the parcel goes"
        type = "enum"
        values = ["NL", "DE", "BE", "FR"]
        example = "--country NL"

    Options
      Option(weight)
        description = "Kilograms"
        directives = ["-w", "--weight"]
        default = "1"

    Workflow(@quote-shipping)
      params
        country = {{ command.arguments.country }}
        // The command line gives text, and the workflow takes a number.
        weight = {{ Number(command.options.weight) }}

    // The first output whose condition holds is written.
    Outputs
      Output(json)
        condition = {{ command.options.json }}
        stdout = {{ workflow }}
      Output(text)
        stdout = {{ `Shipping ${workflow.weight} kg to ${workflow.country}: €${workflow.cost.toFixed(2)}` }}

  Command(customer)
    description = "What the shop knows about a customer"

    Arguments
      Argument(id)
        description = "The customer's id"
        directives = ["-i", "--id"]
        example = "--id c-042"

    Workflow(@customer-overview)
      params
        customerId = {{ command.arguments.id }}

    Outputs
      Output(unknown)
        condition = {{ !workflow.found }}
        stderr = {{ `<error>No customer ${command.arguments.id}</error>` }}
        exitCode = 3
      Output(json)
        condition = {{ command.options.json }}
        stdout = {{ workflow }}
      Output(found)
        stdout = {{
          const lines = [`${workflow.name} (${workflow.country})`]
          for (const order of workflow.orders ?? []) {
            lines.push(`  order ${order.id}: €${order.total.toFixed(2)}`)
          }
          return lines.join('\n')
        }}

  Command(ask)
    description = "Asks the shop's assistant a question"

    Arguments
      Argument(question)
        description = "The question"
        example = "--question 'Can I send tea to Norway?'"

    Agent(@shipping-assistant)
      params
        question = {{ command.arguments.question }}

    Outputs
      Output(answer)
        stdout = {{ agent.answer }}

  OpenAIModel(assistant-model)
    Config
      apiKey = {{ config.openai_api_key }}
      model = "gpt-6-luna"

  import "workflows/quote-shipping.tess"
  import "workflows/customer-overview.tess"
  import "agents/shipping-assistant.tess"
```

In a terminal, once the app is installed (section 9). The help and the answer to a wrong line are what `@tessere/cli` writes today for this definition:

```console
$ teashop --help
Tea shop support version 1.0.0

Usage:
  teashop <command> [arguments] [options]

Available commands:
  quote                          What shipping a parcel to a country costs
  customer                       What the shop knows about a customer
  ask                            Asks the shop's assistant a question

Global options:
  -q, --quiet                    Only show errors
  -c, --nocolor                  Do not use colors
  -v, --version                  Show the name and version of the app
  -h, --help                     Show this help
  -j, --json                     Print the result as JSON

$ teashop quote --country NL -w 2.5
Shipping 2.5 kg to NL: €9.85

$ teashop quote --country UK
Tea shop support version 1.0.0

Missing or invalid arguments for command: quote

Example:
  quote --country NL

Usage:
  teashop quote [arguments] [options]

Arguments (required):
  --country                      Where the parcel goes Possible values: NL, DE, BE, FR

Options:
  -w, --weight                   Kilograms

Global options:
  -q, --quiet                    Only show errors
  -c, --nocolor                  Do not use colors
  -v, --version                  Show the name and version of the app
  -h, --help                     Show this help
  -j, --json                     Print the result as JSON

$ echo $?
1

$ teashop customer --id c-999
No customer c-999
$ echo $?
3

$ teashop customer --id c-042 --json | jq .loyalty.tier
"gold"
```

## 4. The app

Each entry of `App` becomes part of the CLI definition that `@tessere/cli` reads the app's line with, its `Program`, or part of the app itself:

| Entry                                                | Meaning                                                                                                                                                            | In the CLI definition |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| `name`                                               | Required. The app's name for people: the title of its help and of `--version`, and the name telemetry gives it, as a service's `name` is                           | `title`               |
| `command`                                            | Required. The name users type, lower case, digits and `-`, such as `teashop`: in its usage lines, and as the bin of its package (section 9)                        | `name`                |
| `version`                                            | Required. In its help and `--version`, and its package's version                                                                                                   | `version`             |
| `description`, `authors`, `license`                  | As a service's. A package that `tessere package` writes takes them for its `package.json`                                                                          |                       |
| `Config`, `Logger`                                   | As a service's: the config that expressions read, the only block that reads the environment, and the app log's settings                                            |                       |
| `Options`                                            | `Option(id)` blocks: the options every command takes, after the built-in ones (section 7)                                                                          | `options`             |
| Models, connectors, workflows, agents, named schemas | Written directly in `App`, as in `Service` (DSL-126), and the same types                                                                                           |                       |
| Commands                                             | `Command(id)` blocks, written directly in `App`, at least one                                                                                                      | `commands`            |
| `Outputs`                                            | `Output(failed)` replaces the default output of a command that failed, for every command; any other output is one that commands reuse as `Output(@id)` (section 6) |                       |

- **Ids** of commands are definitions of the root, as listeners and workflows are, so they are unique across the app, whatever their kind (DSL-061), and a test refers to one as `@quote` (section 11).
- **Global options** are read like a command's own, in `command.options`, and may be written before or after the command's name, as the `tessere` command's are.
- **What is not there**: listeners, ports, workers and health endpoints. An app that also has to serve requests is a service, or two scripts that import the same workflows (section 16).

## 5. Commands

| Entry                           | Meaning                                                                                                                 | In the CLI definition |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Its id                          | The command's name on the command line, such as `quote`                                                                 | `name`                |
| `description`                   | Required. Shown in the app's help                                                                                       | `description`         |
| `Arguments`                     | `Argument(id)` blocks: what the command line must give                                                                  | `arguments`           |
| `Options`                       | `Option(id)` blocks: what it may give                                                                                   | `options`             |
| `Session`                       | The session mapping (EXC-004), from `command`                                                                           |                       |
| `Workflow(@id)` or `Agent(@id)` | Exactly one: what the command runs, with its `params`, mapped from `command`                                            |                       |
| `Outputs`                       | `Output` blocks, or `Output(@id)` for one of the app's, of which the first whose condition holds is written (section 6) |                       |

**Arguments and options** are the parameters of the CLI definition, with the same entries. An `Argument` is required on the command line, and an `Option` is not, as the `tessere` command's `--script` is required and its `--root` is not:

| Entry         | Meaning                                                                                                                                                           | In the CLI definition |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Its id        | The name its value has in `command.arguments` or `command.options`                                                                                                | `name`                |
| `description` | Required. Shown in the help                                                                                                                                       | `description`         |
| `type`        | `value`, the default: the text that follows it, as `--weight 2.5`. `switch`: `true` when it is given, as `--json`. `enum`: one of its `values`, as `--country NL` | `type`                |
| `directives`  | How it is written, such as `["-w", "--weight"]`: a letter after `-`, or a word after `--`. Without it, `--` and its id, as `--country`                            | `directives`          |
| `values`      | Required for an `enum`, and only there: the texts it takes, which the help lists                                                                                  | `values`              |
| `example`     | How it is written, for the help's example of the command. Without it, its first directive and its id, as `--country <country>`                                    | `example`             |
| `default`     | Only for an `Option`: its value when the line doesn't give it. A switch's is `false`                                                                              | `default`             |

- **As the CLI reads them.** A `value` or an `enum` takes the word after its directive, which can't be empty or start with `-`; an `enum`'s must be one of its `values`; a directive given twice is refused. A directive the command doesn't know is ignored, as the `tessere` command ignores one (section 16).
- **Directives are unique**, among a command's arguments and options, the app's options and the built-in ones (section 7). `@tessere/app` refuses an app whose directives meet, naming both blocks, when the app is built; `tessere validate` can't check it yet (section 16).
- **Values are text.** The CLI gives text for a `value` and an `enum`, and `true` or `false` for a `switch`. The call's `params` convert what a workflow takes otherwise, as `Number(command.options.weight)` does in section 3, and the workflow's `Params` check what they give (WF-002).
- **What expressions read.** The call's `params`, the `Session` and the outputs read `command`, beside `config`. `params` and the outputs also read `session`, and the outputs read the call's result as `workflow` or `agent`:

| Key         | Value                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------- |
| `name`      | The command's id, such as `quote`                                                        |
| `arguments` | Its arguments, by id                                                                     |
| `options`   | Its options and the app's, by id, with their defaults; not the built-in ones (section 7) |
| `input`     | What standard input gave, for a command that reads it (section 16; phase 4)              |

- **Whose mistake.** A line the CLI can't read, such as an unknown command, a missing argument, or a value that isn't among an `enum`'s, gets the CLI's help on stderr and exit code 1, before anything runs (section 7), as a wrong line to the `tessere` command does. What the line gives then reaches the workflow through the script's mapping. A mapping that fails is the script's mistake (LSN-009): the app writes the `failed` output, saying that the command failed, and the error goes to the app log. Parameters that the workflow or agent rejects, such as a weight its `Params` don't allow, came from what the user typed, so the `failed` output lists their problems, for the user to correct the line.

## 6. Output and exit codes

A command's result goes to stdout, and everything else to stderr, so that its output can be piped and redirected without its logs and errors (CLI-008).

| Entry       | Meaning                                                                             |
| ----------- | ----------------------------------------------------------------------------------- |
| `condition` | When the output is written. Without one, always                                     |
| `stdout`    | What to write to standard output                                                    |
| `stderr`    | What to write to standard error                                                     |
| `exitCode`  | The process's exit code, from 0 to 125. Without one, 0, or 1 for an output `failed` |

- **What is written.** The app writes through `@tessere/console`, as the `tessere` command does: `stdout` with its `write`, and `stderr` with its `writeError`. A text is written as it is, with a line break after it unless it ends with one. Anything else is written as JSON, indented by two spaces. `null`, or a value that is left out, writes nothing. A text may use the console's color tags, such as `<error>…</error>`, which are shown in color on a terminal, and removed when the stream is redirected or with `--nocolor` (CONS-021, CONS-022). With `--quiet`, only `stderr` is written, as the console's quiet mode writes only errors (CONS-030).
- **Which output.** When the call completes, the first of the command's outputs whose condition holds, other than `failed`, is written. When none holds, nothing is written, and the exit code is 0. When the call fails, the command's `Output(failed)` is written, or else the app's, or else the default.
- **The default output** of a command that failed writes the app's command, the command's name and a message to stderr, as `teashop quote: <message>`, and exits with 1. For parameters that the workflow or agent rejected, the message lists their problems; for a failed workflow or agent, it is the error's message; otherwise, it says only that the command failed, and the error is in the app log, or for an error that the script didn't cause in the system log, so that no internal detail reaches the terminal (RSP-002). `Output(failed)` in the app's `Outputs` replaces it, as an HTTP listener's script replaces its default responses (LHTTP-015). It reads `error`, with its `message`, its `code` and its `problems`.

The exit codes, as shells and CI read them:

| Code     | When                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0        | The command completed, and its output gives no other; or help or the version was asked for                                                                          |
| 1        | The line was wrong, as for the `tessere` command; the call failed; its parameters couldn't be mapped or were rejected; or, for `tessere run`, the script has errors |
| 2 to 125 | An output's `exitCode`, for an outcome of the script's own                                                                                                          |
| 130, 143 | The run was stopped by `SIGINT` or `SIGTERM`, as 128 plus the signal's number                                                                                       |

**Stopping.** A first `SIGINT` or `SIGTERM`, such as Ctrl+C, aborts the run's signal, which an agent's model calls already take. Since a workflow can't be cancelled yet (WF-007), the app closes the connectors, and exits with 130 or 143, at most two seconds after the signal. A second signal exits at once.

**Events.** Each run ends in exactly one of `command.completed`, `command.rejected` and `command.failed`. None of their fields is public (CORE-039), since no client follows the run, and none holds an argument or an option, whose values may be personal or secret:

| Event               | Level | When                                                                                                                    | Data                                                                                                                                                                  |
| ------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The session mapping failed, didn't give an object, or gave `id`                                                         | `command`, `error`. Comes first                                                                                                                                       |
| `command.started`   | debug | The line was read, and the command's call starts                                                                        | `command`, `workflow` or `agent`                                                                                                                                      |
| `command.completed` | info  | The call completed, and its output was written                                                                          | `command`, `workflow` or `agent`, `output`, `exitCode`, `duration`                                                                                                    |
| `command.rejected`  | info  | The CLI couldn't read the line                                                                                          | `command`, when the line named one                                                                                                                                    |
| `command.failed`    | error | The parameters couldn't be mapped, or were rejected; the workflow or agent failed; or something the script didn't cause | `command`, `workflow` or `agent`, `exitCode`; `reason`: `mapping`, `parameters`, `workflow`, `agent` or `internal`; `error`; `problems`, for `parameters`; `duration` |

## 7. Help and version

An app's help is the CLI's, written from its definition, so it can't drift from what the app does, and it looks like the `tessere` command's:

- **The built-in options.** Every app takes the `tessere` command's global options, before its own: `-q` and `--quiet`, which writes only errors; `-c` and `--nocolor`, which writes without color; `-v` and `--version`; and `-h` and `--help`. An app can't give their directives to options of its own.
- **Asked for.** `teashop`, alone, or with `--help`, writes the app's help to stdout: its title and version, its usage, its commands with their descriptions, and its global options, as in section 3. `--help` after a command's name writes the app's help too, as it does for the `tessere` command. `--version` writes the app's `name` and `version`, as `Tea shop support 1.0.0`. Both exit with 0.
- **After a mistake.** An unknown command writes the app's help, after `Unknown command`; a missing or invalid argument or option writes the command's help, after `Missing or invalid arguments for command`: its example, from its arguments' `example`, its usage, its arguments, its options and the global options, each option with its directives, its description and, for an `enum`, its values. Both go to stderr, since they are not a result (CLI-008), and exit with 1.
- **When.** Help and version are answered before the command's call runs. From phase 3, they are answered before the app's `Config` is evaluated, so that they work without its settings, such as `TEASHOP_TOKEN` (section 8).

## 8. Running an app

The `tessere` command of an app distribution is the toolchain of the people who write its apps, as it is for services: `validate`, `bundle`, `test` and `export` are unchanged. `run` and `debug` run an app once, with the line after `--`:

```console
$ tessere run --script teashop.tess -- quote --country NL --weight 2.5
Shipping 2.5 kg to NL: €9.85
```

`run` and `debug` read their own options only before `--`, so that an app's `-v` or `--script`, after it, is the app's. The command exits with the app's exit code. For a script that has errors, it writes the diagnostics and exits with 1, as it does for a service. `--workers` and `--watch` are refused for an app, and `TESSERE_WORKERS` is ignored: an app runs once, in one process.

**A run.** For each command line, the runtime engine:

1. loads the distribution, and validates the script against it (RT-015);
2. builds the app, which has `@tessere/cli` read the line. A line the CLI can't read gets its help and ends there, and so do `--help` and `--version`;
3. runs the command in an execution of its own (EXC-001, EXC-003), whose values add `command`, with the session that its `Session` gives (EXC-004), so that each record of the run names one session (OBS-002);
4. writes the output, closes the connectors (CONN-005), flushes the telemetry and the logs, and exits with the code.

**Building less** (phase 3). Phase 1 builds the whole app, as a service is built. Phase 3 builds it in a build session (FW-018), so that the app reads the line before its `Config` is evaluated, and builds only what the command reaches: its call's workflow or agent, and what those use. `--help` then works without the app's settings, and `quote` doesn't build the model that `ask` uses.

**Logs** go to stderr, so that stdout holds only output. Where they go, and from which level, is the distribution's choice, as for a service: the distribution that `tessere distro init --app` writes sends them to stderr from `warn` (section 10), so that a command that goes well writes only its output. An app's `Logger` block configures its app log, as a service's does (LOG-028).

**Settings.** Every run evaluates the whole `Config`, as every start of a service does, so a placeholder that isn't set and has no default fails every command, naming it (DSL-052), even one that never reads it. A setting only some commands need gets a default, as `openai_api_key` does in section 3, until section 16's question is settled.

**`.env`.** The `tessere` command reads a `.env` file in the working folder before it runs a command, as it does for a service: it is a tool for development. A packaged app never reads one, since its users run it in folders of their own, where a `.env` file is not meant for it.

## 9. Shipping an app

An app reaches its users the way a distribution reaches its own: as an npm package with a bin, or as an image.

**As a package.** `tessere package` validates the script and writes a package whose bin is the app:

```console
$ tessere package --script teashop.tess --target dist/teashop
$ npm install -g ./dist/teashop      # or: npm publish dist/teashop
$ teashop quote --country NL
```

```
dist/teashop/
  package.json     name, version, description, license and author from the App
  bin/teashop.js   the bin, named after its command
  teashop.tess     the script, bundled into one file (CLI-011, DSL-125)
```

```js
#!/usr/bin/env node
// teashop: a Tessere app, on the distribution @acme/tessere-cli.
import { invoke } from '@tessere/distro';
import { distribution } from '@acme/tessere-cli';

process.exitCode = await invoke(distribution, new URL('../teashop.tess', import.meta.url));
```

- The package depends on the distribution the `tessere` command runs on, with a range of its version within its major (VER-004), and on `@tessere/distro`. `--name` gives the package another name, such as `@acme/teashop`; without it, the package is named after the app's `command`.
- `invoke(distribution, script, args)`, from `@tessere/distro`, runs the app once, with the process's own arguments when none are given, and resolves with its exit code. It reads no `.env` file.
- A distribution exports itself, as `distribution` from its package's main module, as the Standard Distribution already does, so that an app's bin imports it. `tessere distro init` gives a new distribution that export (section 10).

**As an image.** An app distribution's image runs an app as the Standard Distribution's runs a service (RT-002), with the app's line as the container's arguments:

```dockerfile
FROM ghcr.io/acme/tessere-cli:1
COPY ./teashop /app/script
ENTRYPOINT ["tessere", "run", "--script", "/app/script/index.tess", "--"]
```

```console
$ docker run --rm -e TEASHOP_TOKEN acme/teashop quote --country NL
```

**Start-up time.** A service starts once; an app starts on every command, and people wait for it. Measured on this repository's `examples/hello`, with Node 24 on a workstation, `tessere validate` takes about 1.3 s on the Standard Distribution, which wires 35 component packages, and about 0.4 s on a distribution of 8 of them. Importing the runtime alone takes about 0.1 s, and `tessere export components --json`, which reads the Standard Distribution's manifests without importing their modules, about 0.5 s. Most of the time goes to importing every component's module when the distribution is loaded (`loadComponent` in `@tessere/runtime`), whether the script uses it or not. Phase 3 makes three changes, so that an app's start-up grows with what its command uses rather than with what its distribution offers:

- The service locator imports a package's module the first time one of its types is built, not when the distribution loads. `tessere run` and `tessere test` of services gain from it too.
- A run builds only what its command reaches, as a test builds only what its call uses (FW-018, section 8).
- An app distribution wires only the components its apps need.

## 10. Building an app distribution

A distribution still names exactly one root (CORE-023). An app distribution is built as any other (DIST-001, DIST-006), with `@tessere/app` among its components and `root: App`:

```yaml
# services.yaml of an app distribution (excerpt)
name: Acme Command Line
root: App
testRoot: TestSuite

components:
  - '@tessere/app'
  - '@tessere/config'
  - '@tessere/workflow'
  - '@tessere/connector-http'
  - '@tessere/agent'
  - '@tessere/model-openai'
  - '@tessere/test'

services:
  # An app's stdout is its output, so the logs go to stderr (CLI-008).
  SystemConsole:
    class: '@tessere/sink-console#ConsoleSink'
    args: ['Writes the system log to stderr.', true, 'stderr', 'pretty']
  Logger:
    class: '@tessere/logger#Logger'
    args: ['%env(LOG_LEVEL)%', $context, ['@SystemConsole']]
```

- **`tessere distro init --app`** sets one up: the bare minimum of DIST-008 with `@tessere/app` in place of `@tessere/service`, the logs on stderr from `warn`, and a main module that exports `distribution` (section 9). `init` without `--app` gains the same export.
- **`tessere distro update`** sets `root: App` when the distribution depends on `@tessere/app` and not on `@tessere/service`, as it sets `root: Service` today. A distribution that depends on both keeps the root its maintainer wrote.
- **The components are the same.** Every connector, model, workflow and step type works in an app as in a service. Listener types, which only a service's `Listeners` accept, have no place in an app, so an app distribution leaves them out.
- **The Standard Distribution doesn't change.** It builds services. Whether a distribution could offer both roots is open (section 16).
- **The VS Code extension** needs no change to check an app's scripts: it reads the root type from the distribution's export (DIST-005), whatever it is.

## 11. Testing and debugging

**Tests.** `tessere test` runs an app's test files as it runs a service's: each test file is checked as a block of the app's root (DSL-133), and each test builds only what its call uses, with its mocks in place (TEST-005). `@tessere/test` gains a call, `Command(@id)`, which runs one command with its `args`, as a user would write them after the command's name. `Expect`'s `reply` checks what the command gave: its `exitCode`, its `stdout` and its `stderr`:

```hcl
TestSuite
  description = "The support tool's commands"

  env
    TEASHOP_TOKEN = "unused"

  Test(quotes-in-text)
    Command(@quote)
      args = ["--country", "NL", "--weight", "2"]

    Mocks
      Workflow(@quote-shipping)
        Call
          times = 1
          params
            country = "NL"
            weight = 2
          result
            country = "NL"
            weight = 2
            cost = 8.5

    Expect
      reply
        exitCode = 0
        stdout = "Shipping 2 kg to NL: €8.50\n"

  Test(refuses-another-country)
    Command(@quote)
      args = ["--country", "UK"]

    Expect
      reply
        exitCode = 1
```

A command implements `IInjectable` (CORE-048), the contract through which a test gives a listener one event: the event is the command line, and the reply is the exit code and what was written. So `@tessere/test` depends on Core alone for it, as it does for listeners, and a test runs without a terminal: the app writes to the streams its invocation gives it (section 12).

**Debugging.** `tessere debug --script teashop.tess -- quote --country NL` runs one command in debug mode (DBG-008), in one process (DBG-015), and waits for a debugger to set its breakpoints before the command runs, unless `--no-wait`. The run's thread is named after the app and the command, such as `teashop quote`, without the values of the line, which may be personal or secret. `@tessere/app` reports two debug points, as a listener reports its event and its reply (CORE-011, DBG-011):

| Point       | At                                       | Exposes                                                      |
| ----------- | ---------------------------------------- | ------------------------------------------------------------ |
| The command | `Command(quote)`, once its line is read  | `command`, and the `params` mapped from it                   |
| Its output  | The `Output` written, or the default one | The result or the error, the exit code, and the text written |

The VS Code extension's launch configuration takes the command line as `args`, and **Tessere: Debug Script** asks for one when the script's root is an app (EXT-002).

## 12. How it works

```
command line ──> tessere run, or an app's bin ──> Runtime.invoke ──> App.run ──> @tessere/cli reads the line
                                                                                  │
                         stdout, stderr, exit code <── Output <── Workflow or Agent <── Command ──execute({ command })
```

- **Core** gains `IApp`, the contract of a root that runs once: its name, its config, its connectors and its workflows, as `IService` gives them, and `run(context, invocation)`, which runs one command line and resolves with its exit code. The context is the `ListenerContext` that a listener is started with (LSN-001): the workflow resolver, the config, and `execute`, which starts the run's execution (EXC-003). The invocation holds the arguments, standard input as a function that reads it to its end, stdout and stderr as functions that write text and say whether they are a terminal, and a signal that is aborted on `SIGINT` or `SIGTERM`, so that Core has no type of Node.js's. What `IService` and `IApp` share becomes `IRoot`, which `IService` extends without change. Core gains the kinds `app` and `command` (CORE-019). `command` has no Core interface, since its contract is that of `@tessere/app`, which accepts it, as a route's is its listener's.
- **`@tessere/cli`** reads and writes as it does today. What changes is where the steps of answering a line live. `main` in `@tessere/distro` takes them today, one by one, with the `Interpreter`: the global options, `--version`, help that was asked for, an unknown command, parameters that can't be read, and the exit code of each. They move into `@tessere/cli`, as a runner of a definition, which the `tessere` command and every app use, so that both answer a line the same way, and a change to one is a change to both. The runner gives the command its parameters and its global options, and takes its exit code. The CLI SPEC's sections 1 and 2, still to be specified, specify the definition and the runner as they are.
- **`@tessere/console`** can be given the streams it writes to, beside the process's own, with whether each is a terminal, which decides its color (CONS-021). An app writes to its invocation's streams, so that a test captures what it writes.
- **`@tessere/app`**, a component like `@tessere/service`, provides `App`, `Command`, `Argument`, `Option`, `Output` and the calls. `App` turns its blocks into a CLI definition: its `name` as the definition's `title`, its `command` as its `name`, its `version`, the built-in options and its own as its `options`, and each command, with its arguments and options as the CLI's `Argument` and `Option`, with their defaults filled in. It has the CLI's runner read the line, with a console on its invocation's streams; runs the command's call through the workflow resolver, in an execution of its own; and writes the output. It depends on Core, the CLI and the console, all system packages, and on no other component. From phase 3, `App` is given its `Config` and its commands as builders, so that it reads the line before it builds them: a new manifest keyword marks the children that a constructor receives so, on the build session the runtime already has (FW-018).
- **The runtime engine** gains `Runtime.invoke(script, invocation)`, beside `Runtime.start`: it validates the script, builds the app, starts the telemetry, and in debug mode the debug session, calls `run`, then closes what `start` and `close` close for a service, and resolves with the diagnostics and the exit code. `start` refuses a root that is an app, and `invoke` one that is a service, each saying which command runs it.
- **`@tessere/distro`**: `main` answers its line with the CLI's runner. `run` and `debug` tell an app from a service by the kind of the distribution's root type, `app` or `service`, before they build anything, and give the app the line after `--`, which they take off before the CLI reads theirs. It adds `package`, `invoke` for an app's bin, and `init --app`.
- **`@tessere/framework`** runs an `App` created with `new`, as it runs a `Service`, so that a developer can do with an app in TypeScript what a distribution does with a script (FW-009).

## 13. Changes to existing packages

| Package              | Change                                                                                                                                               | Files                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `@tessere/app`       | New                                                                                                                                                  | `packages/components/app`                                                                                              |
| `@tessere/core`      | `IRoot` and `IApp`, with the invocation's types; the kinds `app` and `command`                                                                       | `src/Service.ts`, a new `src/App.ts`, `SPEC.md`                                                                        |
| `@tessere/cli`       | A runner of a definition's line: the steps `main` of `@tessere/distro` takes today. What it reads and writes doesn't change                          | `src/index.ts`, `SPEC.md`                                                                                              |
| `@tessere/console`   | Streams of its own to write to                                                                                                                       | `src/index.ts`, `SPEC.md`                                                                                              |
| `@tessere/manifest`  | A keyword for children that a constructor receives as builders (phase 3)                                                                             | `src/`, `SPEC.md`                                                                                                      |
| `@tessere/runtime`   | `Runtime.invoke`; importing a package's module when one of its types is first built; building children on demand                                     | `src/Runtime.ts`, `src/ServiceLocator.ts`, `SPEC.md`                                                                   |
| `@tessere/distro`    | `main` on the CLI's runner; `run` and `debug` of an app; `package`; `invoke`; `init --app`, and the `distribution` export; `update` sets `root: App` | `src/TessereCli.ts`, `src/Distro.ts`, `src/Templates.ts`, `SPEC.md`                                                    |
| `@tessere/test`      | The `Command` call; `reply` of a command                                                                                                             | `manifest.yaml`, `src/Calls.ts`, `SPEC.md`                                                                             |
| `@tessere/framework` | Running an `App`                                                                                                                                     | `src/`, `SPEC.md`                                                                                                      |
| VS Code extension    | `args` in the launch configuration; asking for a command line                                                                                        | `packages/vscode`                                                                                                      |
| End-to-end tests     | An app distribution of the tests' own, beside the one `packages/qa` has (NFR-019)                                                                    | `packages/qa`                                                                                                          |
| Examples             | `hello-app`, the smallest app, with a `services.yaml` of its own, which the `examples` step of `npm run lint` validates it against                   | `examples/hello-app`                                                                                                   |
| Documentation        | The Reference, the User Guide, building an app distribution, the Internals and the logger SPEC's events                                              | `docs/reference.md`, `docs/user-guide.md`, `docs/distro.md`, `docs/internals.md`, `packages/components/logger/SPEC.md` |

## 14. Alternatives considered

- **A command-line listener in a `Service`**, `CliListener`. No change to Core or the runtime, but a service starts its listeners and runs until it is stopped, and none of what that brings fits a run of a command: draining (LSN-002), workers, health endpoints (RT-006) and graceful shutdown (FW-005). A service may also hold several listeners, and what `teashop quote` means beside an HTTP listener is not clear. The help, the version and the exit code belong to the app, not to one of its listeners.
- **A service that runs once**, such as `Service` with `mode = "once"`. One root type fewer, but the root's contract would no longer tell the runtime how to run it (CORE-038), every requirement on services would need an exception for it, and a service's `Listeners` would be required in one mode and refused in the other.
- **Commands on workflows**, such as a `command = "quote"` attribute of a workflow. Shorter, but a workflow is independent of the protocol that starts it (WF-009), and a command line is one; and one workflow may serve several commands, or a command and a route.
- **Arguments and options in the schema language**, written as a workflow's `Params` are, with typed values, positional arguments and lists, on a parser of their own such as Node.js's `util.parseArgs`. An earlier draft of this proposal did so. It would type the values on the command line, but give an app a command line unlike the `tessere` command's, read and written by other code, and need a keyword the schema language doesn't have for one-letter names. Following `@tessere/cli` keeps one command line across Tessere; what it lacks is section 16's, for the CLI to gain, and the `tessere` command with it.
- **A parser library**, such as commander or yargs. Mature, but the `tessere` command is built on `@tessere/cli` (CLI-010), and two parsers would read the command lines of one product differently and write their help differently.
- **A CLI definition in YAML**, beside the script. Familiar from many tools, but nothing in it could be checked against the workflows it starts (DSL-012), and it would split one app across two languages.
- **Every distribution is both**, with several roots. Section 16 keeps it as a question: with one root, an app distribution changes nothing that exists, not CORE-023, DSL-072, the export or the extension, and can be tried before the Standard Distribution takes it on.

## 15. Phases

| Phase                           | Contents                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The app and one command line | `IRoot`, `IApp` and the kinds; the CLI's runner, on which the `tessere` command runs too; the console's own streams; `@tessere/app` with `App`, `Command`, `Argument`, `Option`, `Output`, the exit codes and the events; `Runtime.invoke`; `tessere run` and `tessere debug` of an app, with its debug points; `tessere distro update`; `examples/hello-app`; end-to-end tests; the Reference, the User Guide and the logger SPEC |
| 2. Testing apps                 | The `Command` call of `@tessere/test`, and `reply` of a command                                                                                                                                                                                                                                                                                                                                                                    |
| 3. Shipping apps                | `tessere package`, `invoke`, `tessere distro init --app` and the `distribution` export; importing modules when first used; building only what a command reaches, and help without the app's settings; the image; building an app distribution in `docs/distro.md`                                                                                                                                                                  |
| 4. More of a run                | Standard input, as `command.input`; following a run in the terminal, with `Stream` (RSP-004); cancelling a run on a signal                                                                                                                                                                                                                                                                                                         |
| 5. Apps from TypeScript         | Running an `App` with `@tessere/framework`                                                                                                                                                                                                                                                                                                                                                                                         |
| Later                           | Section 16                                                                                                                                                                                                                                                                                                                                                                                                                         |

## 16. Open questions

- **Several roots.** Should a distribution be able to name more than one root, so that the Standard Distribution builds services and apps, and a script's first block says which it is? `Dsl.isMainFile` already tells a main file by the type of its first block. It would change CORE-023, DSL-072, the export's `root`, `tessere distro update` and the extension.
- **What the CLI could read.** An app reads what `@tessere/cli` reads, which is what the `tessere` command needs. Each of these would be a change to the CLI, which the `tessere` command would get too:
  - refusing a directive the command doesn't know, rather than ignoring it, so that a mistyped `--wieght` is an error and not the default weight;
  - saying which argument or option is wrong, rather than only that one is;
  - a command's help when it is asked for, as `teashop quote --help`;
  - an exit code of its own for a wrong line, such as 2, as many tools give;
  - positional arguments, as `teashop quote NL`, values written `--weight=2.5`, and options given more than once, as a list;
  - typed values, such as numbers, checked before the workflow sees them;
  - commands within commands, as `teashop customer show`.
- **Checking directives when the script is validated.** `tessere validate` doesn't run components' code (CORE-017), so it can't see two blocks whose directives meet; the app refuses them when it is built. A manifest keyword for values that are unique across blocks could let the DSL check them.
- **Settings only some commands need.** Every run evaluates the whole `Config`, so a secret that only `ask` needs must be set for `quote` too (section 8). Could a placeholder that isn't set fail only the commands whose expressions reach it? The DSL knows what each expression reads, and the build of section 8 knows what a command reaches.
- **Standard input.** How a command says it reads standard input, and in which form: text, JSON or lines, as `stdin = "json"`, read into `command.input`. A command that doesn't say must never wait for input.
- **Asking while it runs.** Prompts, confirmations and passwords would make an app interactive, which NG5 and a workflow's parameters, which are fixed when it starts (WF-002), both rule out today. A confirmation could be a `--yes` switch and a condition.
- **Following a run.** Agent text as the model writes it, and the events a script names, written to the terminal while the run goes on, with the progress contracts the HTTP and MCP listeners use (CORE-043, RSP-004). To stdout or stderr?
- **Formats of output.** Tables, YAML, and a convention such as an `--output` option that every command of an app gets for free.
- **Shell completion**, for bash, zsh and fish, written from the definition.
- **Files of settings.** An app's users may want a file of their own, such as `~/.config/teashop/config.yaml`. The `Config` reads only the environment, and files relative to the project root (DSL-123).
- **Quiet by default.** A failed command reports itself twice on a terminal: in its output, for the user, and as `command.failed`, `workflow.failed` and the like in the app log, for whoever collects it. Should an app's app log be off until its `Logger` or a variable turns it on?
- **Exit codes from errors.** Could an error's `code` (CORE-004) choose the exit code, without an output for each?
- **A precompiled script.** A packaged app is valid when it is packaged, but every run parses and validates it again. Could a package carry its service model, if the distribution is the same version?
- **Scripts as executables.** A script whose first line is `#!/usr/bin/env -S tessere run --script` would run as `./teashop.tess quote --country NL`, if the DSL skipped such a line, and `run` took the arguments after the script as the app's.
- **One file to install.** Node.js's single executable applications could give an app as one file, without Node.js installed, if they can hold the distribution's packages and native modules.
- **A command that serves.** `teashop serve`, which starts listeners and runs until it is stopped, would make an app a service too. Until then, two scripts import the same workflows.

## 17. Accepting the proposal

If the proposal is accepted:

- [Section 1](../../SPEC.md#1-overview) says that scripts describe services and apps: G1 and the vision name command-line apps, NG5 says that an app is back-end work, and the table of packages adds `@tessere/app`. [Section 2.3](../../SPEC.md#23-request-flow) says that a command starts a workflow as a listener does.
- In [the core SPEC](../../packages/system/core/SPEC.md), CORE-019 adds the kinds `app` and `command`; CORE-038 requires the root to implement `IService` or `IApp`, and defines `IRoot`; CORE-048 names commands beside listeners; and new requirements define `IApp` and its invocation, and the debug points of a command in section 5.
- [Section 2.6](../../SPEC.md#26-the-cli-and-console) and [the CLI SPEC](../../packages/system/cli/SPEC.md) specify the CLI definition and its runner as `CLI-` requirements, as they behave today, since apps rely on them now; [the console SPEC](../../packages/system/console/SPEC.md) adds the streams a console is given.
- [Section 4.8](../../SPEC.md#48-the-runtime-engine) adds `Runtime.invoke`, and how a run builds only what its command reaches; [the runtime SPEC](../../packages/runtime/SPEC.md) says when a package's module is imported, and [the manifest SPEC](../../packages/system/manifest/SPEC.md) adds the keyword for children built on demand.
- [Section 5.3](../../SPEC.md#53-the-tessere-command): CLI-002 and CLI-005 say how `run` and `debug` run an app, and a new `CLI-` requirement specifies `tessere package`. [Section 5.4](../../SPEC.md#54-building-a-distribution) describes app distributions, and [the distro SPEC](../../packages/distro/SPEC.md) `invoke`, `init --app` and the `distribution` export.
- A new section of requirements, `APP-`, is added to the SPEC of `@tessere/app`: the app and its entries, commands, arguments and options and the CLI definition they make, `command`, whose mistake a problem is, outputs, the default output, exit codes, stopping, the built-in options, the events and the debug points. The [test SPEC](../../packages/components/test/SPEC.md) adds the `Command` call, the [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the app's, and DSL-092's table of what expressions read adds `command`.
- Requirements get their ids then, since ids are never reused. The open questions of section 16 become open questions of the specification.
