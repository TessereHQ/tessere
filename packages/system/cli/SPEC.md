# @tessere/cli specification

This document specifies the CLI in detail. It is part of the Tessere specification: read [section 2.6 of the top-level SPEC.md](../../../SPEC.md#26-the-cli-and-console) first, which explains the CLI's role in the System, and [section 5.3](../../../SPEC.md#53-the-tessere-command) for the `tessere` command built with it. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The CLI will be specified here as it is designed.

The CLI is a general-purpose component (CLI-010). It knows how to parse a command line and run commands, but not which commands exist or what they do: those come from a **CLI definition** that its user provides. In Tessere, `@tessere/distro` holds the CLI definition for the `tessere` command, which every distribution runs (RT-014).

## 1. CLI definition

To be specified: how a definition declares its commands, their arguments and options, and the TypeScript code that runs each command; and how the CLI is started with a definition.

## 2. Parsing and running commands

To be specified: command-line parsing, help and usage output, how errors in the command line are reported, and exit codes.

## 3. Output

The CLI writes all of its output through [`@tessere/console`](../console/SPEC.md), so that it keeps stdout for results and writes logs and progress to stderr (CLI-008). Help that was asked for is the result of the command, on stdout. An unknown command or invalid arguments are errors, on stderr, along with the usage shown after them.

To be specified: what the CLI offers commands for writing results and logs.

## 4. Dependencies

The CLI depends on no Tessere package other than [`@tessere/console`](../console/SPEC.md), which is general-purpose too, so that it can be used outside Tessere (CLI-010). Whether it implements any Core interface, such as using `ILogger` for logs, is to be specified.

## Status

`src/` contains the `Interpreter`, which parses a command line against a program definition and displays help. Running a definition's commands, exit codes and the rest of [sections 1 and 2](#1-cli-definition) are to be specified.
