# @tessere/cli specification

This document specifies the CLI in detail. It is part of the Tessere specification: read [section 2.6 of the top-level SPEC.md](../../../SPEC.md#26-the-cli-and-console) first, which explains the CLI's role in the System, and [section 5.3](../../../SPEC.md#53-the-tessere-command) for the `tessere` command built with it. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The CLI is a general-purpose component (CLI-010). It knows how to parse a command line and run commands, but not which commands exist or what they do: those come from a **CLI definition** that its user provides. In Tessere, `@tessere/distro` holds the CLI definition for the `tessere` command, which every distribution runs (RT-014), and `@tessere/app` builds one from each app's script, whose commands it runs (APP-002).

## 1. CLI definition

A definition, a `Program`, is data: its `title` and `version`, which the help's banner and `--version` show; its `name`, the command users type, which the usage lines show; its global `options`, which every command takes; and its `commands`, which are commands and groups of commands (CLI-015). A command has a `name`, the word that selects it, a `description`, its required `arguments` and its `options`; a group has a `name` and a `description`, and its own `commands`. An argument or an option has a `name`, the key of its value, a `description`, a `type`, its `directives`, such as `-n` and `--name`, an `example`, which the help of a command shows after its name, and, for an enum, its `values`; an option has a `default`, its value when the line doesn't give it. The types are:

- **`value`**: the directive takes the next item of the line as its text, which must be there, must not start with `-`, and must not be empty.
- **`switch`**: the directive alone, which gives `true`.
- **`enum`**: the directive takes the next item, which must be one of `values`.

The code that runs each command is the user's: the definition only describes the line. A definition that gives a group arguments or options, or a command commands, doesn't compile.

## 2. Parsing and running commands

The first item of a line names a command or a group, whatever its case, and in a group, the next item names one of its commands, and so on down to a command (CLI-015). Each parameter is found by the first of its directives that the line holds, anywhere after the command; a directive given twice is a mistake. The line's items that no parameter takes are ignored. The global options are read from the line without the words that name the command, and the command's arguments and options from the same, so a global option may come anywhere.

- **CLI-012** (MUST) The CLI MUST run a definition for a line, as `runProgram(program, args, run, options)`, and resolve with the exit code: with `--version`, it MUST write the title and the version, and give 0; with no line, the general help, and 0; with `--help`, the help of what the line names, the program, a group (CLI-015) or a command, with its description, on stdout, and 0, so that after an item that names nothing, `--help` gives the help of what comes before it; with a command it doesn't have, `Unknown command`, the help of the program or the group it was looked for in, as a mistake (section 3), and 1, which an empty item does too, without the error; with a line whose global options, or whose command's arguments or options, can't be read, such as a missing argument, a value that is missing or not one of an enum's values, or a directive given twice, the command's help, as a mistake, and 1. Otherwise, it MUST run the command with the line's values, `run`, whose exit code it gives, and MUST write an error that `run` throws, and give 1. The console it writes through MUST be made from the line's global options, by the user if it gives `options.console`, so that `--quiet` and `--nocolor` apply, and the CLI MUST tell the user's `options.rejected` of each line it refuses, with the command, if it found one, before it writes the help. It MUST give `run` the command's path (CLI-015) with its values.
- **CLI-013** (MUST) The CLI MUST give the global options that a program built on it has before its own, as `standardOptions(subject)`, so that every program built on it, the `tessere` command and each app alike, takes them: `-q` and `--quiet`, which writes only errors; `-c` and `--nocolor`, which writes without color; `-v` and `--version`, which shows the name and the version of the subject; and `-h` and `--help`, which shows the help.
- **CLI-015** (MUST) A group MUST hold commands and other groups, and MUST NOT take arguments or options of its own: its commands take them. A definition that gives a group arguments or options, or a command commands, MUST NOT compile. The CLI MUST follow a line from its first item through the groups it names, matching each name whatever its case, to a command, to an item that names nothing there, or to the end of the line. A group MUST answer the rest of the line as the program answers a line (CLI-012): with nothing after it, the group's help, and 0; with an item that names none of its commands, `Unknown command`, with the words of the line up to that item, such as `export foo`, the group's help, as a mistake, and 1. The help of a command MUST call it by its path, such as `export skills`. Since a name is unique only within its group, `run` MUST be given the command's path: the names of its groups and its own, as the definition writes them.

## 3. Output

The CLI writes all of its output through [`@tessere/console`](../console/SPEC.md), so that it keeps stdout for results and writes logs and progress to stderr (CLI-008). Help that was asked for is the result of the command, on stdout. An unknown command, in the program or in a group, or invalid arguments are errors, on stderr, along with the usage shown after them.

To be specified: what the CLI offers commands for writing results and logs.

## 4. Dependencies

The CLI depends on no Tessere package other than [`@tessere/console`](../console/SPEC.md), which is general-purpose too, so that it can be used outside Tessere (CLI-010). Whether it implements any Core interface, such as using `ILogger` for logs, is to be specified.

## Status

`src/` contains the `Interpreter`, which parses a command line against a program definition and displays help, `runProgram`, which runs a definition for a line (CLI-012), `standardOptions` (CLI-013), and groups of commands, which `getSelection` follows (CLI-015). The `tessere` command of `@tessere/distro` and the apps of `@tessere/app` run through them. Not yet specified: positional arguments, `--name=value`, bundled short options, repeated options and refusing an option the definition doesn't have, which [the proposal for apps](../../../docs/proposals/app.md#12-how-it-works) suggests with Node.js's `util.parseArgs`.
