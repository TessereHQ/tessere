---
description: >-
  Read it before you write a command-line app from nothing, or add a command to one: what goes directly in the root
  block, what a command line may look like, how its text reaches a workflow, which output is written and with which exit
  code, what a failure shows, and how to test a command.
---

# Command-line apps

An app runs once, for one command line, and exits. It has commands, each of which passes what the line gives to a workflow, and writes what that gives. `tessere export components --type App` lists what it takes, and `--type App.Command`, `App.Argument`, `App.Option` and `App.Output` its parts.

```tess
App
  name = "Version numbers"
  // The word that the help shows for the app.
  command = "versions"
  version = "1.0.0"

  Config
    bump = %env(VERSIONS_BUMP, "patch")%
    // ...
  Command(next)
    description = "Prints the version that follows another."
    // Each must be given.
    Arguments
      Argument(from)
        description = "The current version, such as 1.4.2."
        directives = ["-f", "--from"]
    // Each may be.
    Options
      Option(bump)
        description = "The part to raise."
        type = "enum"
        values = ["major", "minor", "patch"]
      // Without directives, it is --times.
      Option(times)
        description = "How many times to raise it."
        default = "1"
    Workflow(@next-version)
      params
        from = {{ command.arguments.from }}
        // undefined when the line doesn't give it.
        bump = {{ command.options.bump ?? config.bump }}
        // The line gives text.
        times = {{ Number(command.options.times) }}
    // The first whose condition holds is written.
    Outputs
      Output(not-a-version)
        condition = {{ !workflow.valid }}
        stderr = "{{ command.arguments.from }} isn't a version, such as 1.4.2"
        exitCode = 2
      Output(@as-json)
      Output(text)
        stdout = {{ workflow.version }}
```

Commands, workflows, connectors and each `Schema(id)` go directly in `App`, in any order, beside its `Config`. Only `Config` reads the environment. **A command and its workflow need different ids,** such as `next` and `next-version`: an app has one definition of each id, whatever its kind.

## The command line

```bash
tessere run --script src/index.tess -- next --from 1.4.2 --bump minor
```

- **What follows `--` is the app's line.** Without `--`, the line is empty: the app shows its help and exits with 0.
- `versions next` works in no shell by itself. Where users should type that, give them a shell script of that name, which runs the line above with `-- "$@"` at its end.
- The command's name comes first, and all options after it, also those of the app: `next --from 1.4.2 --json`.
- **Every value follows its directive,** with a space: `--from=1.4.2` isn't read. There are no positional arguments and no subcommands, and an app doesn't read standard input. For a file, take its path, and let a connector read it.
- **What the app doesn't know, it ignores without a word,** such as `--tiems 3`, `--times=3` or a word too many.
- It refuses a line without an `Argument`, a directive given twice, an empty value, one that starts with `-`, such as `-1`, and one that an `enum` doesn't have. It then writes the command's help to stderr, which doesn't say what was wrong, and exits with 1. No script can change that, so tell the user if they ask for another message or code. A space before the value, `" -1"`, lets it through.
- So a list is one text, `--versions 1.4.2,1.10.0`, which `params` splits.
- `-q`, `-c`, `-v` and `-h` are taken, with `--quiet`, `--nocolor`, `--version` and `--help`. `validate` accepts an option with one of them, and the app then doesn't start. Any test of a command shows it.
- `--help` shows the help of the command it follows, with its options, such as `next --help`, and the app's commands without one.

## From text to parameters

```tess
// Number(undefined) would be refused, as it isn't a number.
count = {{ command.options.count === undefined ? undefined : Number(command.options.count) }}
```

- A `value` and an `enum` give text, and a `switch` gives `true` or `false`. An `Option` without a `default` is `undefined`, and a `default` is text too: it can't be an expression, so read `config` where it is used, as `bump` does above.
- **Nothing checks what is read of `command`:** a misspelt name is `undefined`. An id with a `-` needs brackets, as in `command.options["dry-run"]`.
- A value of the command's `Session` is in each log record of the run, and, while telemetry is on, on every span of it, each as `tessere.session.<name>`. Keep credentials, and personal data you don't want in traces, out of the `Session`. Written as a map, `traced` puts values of your own on the span, as `tessere.traced.<name>`, such as `country = {{ command.arguments.country }}`, which read `command`, `session`, `workflow` or `agent`, and `error`, but never `vars`. A value that reads what the called workflow's `Result` marks `sensitive` is recorded as `‹sensitive›`, which `validate` warns of.
- **Let `Params` check the values.** A command has no checks of its own, and what `Params` refuse reaches the user as the message of a failure, which ends in `times must be at least 1`.

## Outputs

```tess
// Every command takes these.
Options
  Option(json)
    description = "Prints the result as JSON."
    type = "switch"
    directives = ["-j", "--json"]

// Those that commands refer to, and the one for any command that fails.
Outputs
  Output(as-json)
    condition = {{ command.options.json }}
    stdout = {{ workflow }}
  Output(failed)
    stderr = "<error>versions {{ command.name }}:</error> {{ error.message }}"
    exitCode = 3
```

- **The order decides.** An output without a `condition` hides those below it, and so does a `condition` in quotes, which always holds. When none holds, the command writes nothing and exits with 0.
- Text gets a line break at its end, unless it ends with one. `undefined` and `null` write nothing, where `""` writes an empty line. Anything else is written as JSON, indented over several lines: for one line, write `JSON.stringify(workflow)`.
- For a list, `join` the lines: `{{ workflow.versions.join("\n") }}`.
- `<error>`, `<warning>`, `<success>`, `<info>`, `<highlight>`, `<command>` and `<muted>`, each with its closing tag, color text in a terminal. In a file or a pipe the tags are left out, also those that the data happens to hold. JSON keeps them.
- **The exit code** is 0 unless the output gives another, up to 125. Let the workflow say what can go wrong in a property, and write an output with an `exitCode` for it, above the others. The app itself exits with 1 for a line that it refuses, so take 2 or more for what a script should tell apart.

## When a command fails

A step that fails, parameters that are refused and an expression that throws end the command. `Output(failed)`, the command's own or else the app's, then says why. It reads `error.message`, and for parameters that were refused also `error.problems`, a list with a `message` for each, but not `workflow`. Without one, the app writes `versions next: <why>` to stderr and exits with 1.

**The log goes to stderr too,** from warnings up, so that records of the failure follow that message. A test doesn't show them in its `reply`. This leaves them out, unless `LOG_LEVEL` asks for them:

```tess
Config
  // ...
  log_level = %env(LOG_LEVEL, "fatal")%

// Without it, the log of each failure is on stderr too, below the message.
Logger
  level = {{ config.log_level }}
```

A `ConsoleSink` of the app's own needs `output = "stderr"`, or the log is mixed with what the app writes.

A variable that `Config` needs and isn't set stops every line that runs a command, so give it a default if not every command needs it. `--help`, `--version` and an empty line still answer, since what they show reads nothing of `config`.

## Test the line

```tess
Test(refuses-what-is-not-a-version)
  Command(@next)
    args = ["--from", "latest", "--json"]
  Expect
    outcome = "completed"
    reply
      exitCode = 2
      stdout = ""
      stderr = "latest isn't a version, such as 1.4.2\n"
```

`args` is the line after the command's name, as the shell splits it. `stdout` and `stderr` hold the line break at the end, and no color tags. Read JSON with `JSON.parse(reply.stdout)` in a `Check`. Test each output, and a line that gives only the arguments.
