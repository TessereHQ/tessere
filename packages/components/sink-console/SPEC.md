# @tessere/sink-console specification

This document specifies the console log sink in detail. It is part of the Tessere specification: read the [logger SPEC](../logger/SPEC.md) first, which describes log records and what every sink must do. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The console sink will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: what the lines of each format hold, and writing to standard output or standard error. Standard output is the container convention for a running service; commands whose standard output carries results write their logs to standard error (CLI-008). Writing to the console does not fail in a way worth retrying, so the console sink does not retry (LOG-011).

### 2.1 Formats

`json` writes data for programs, and `pretty` lines for people. Which of the two a stream needs depends on who reads it, which the sink can tell: a person reads a terminal, and programs read a file, a pipe or a container's log. `auto` chooses by that, so that the same sink suits a developer's terminal and a production container.

- **SCON-005** (MUST) `format` MUST be `json`, `pretty` or `auto`, and `auto` by default. `auto` MUST write as `pretty` when the stream it writes to is a terminal, and as `json` when it is not, decided for that stream alone. A container run with a terminal attached is a terminal, so a distribution that runs in one lets its operator choose the format (RT-016).
- **SCON-006** (MUST) A service definition passes the format to the sink without a manifest checking it, and can read it from an environment variable (CORE-024). The sink MUST therefore read it as the logger reads `LOG_LEVEL`: in any case and with whitespace around it ignored, and `auto` when it is missing or empty. A format the sink does not know MUST fail its creation, with an error that gives the value.

### 2.2 Color

The `pretty` format is for people reading a terminal. It colors each line so that the level and the message stand out from the rest. `color`, which is true by default, turns this off.

- **SCON-001** (MUST) When `color` is true, the `pretty` format MUST color its lines if the stream it writes to can show color, and MUST write plain text if it cannot, such as when the stream is redirected to a file or a pipe. Whether a stream can show color MUST be decided for that stream alone, as for the console (CONS-021), so that redirecting one of them does not put color codes in a file. When `color` is false, the sink MUST write plain text.
- **SCON-002** (MUST) The `json` format MUST NOT be colored, whatever `color` says. Its lines are data (LOG-033), and a stream that is a terminal is not always read by people: a container run with a terminal hands its output, color codes included, to the log collector.
- **SCON-003** (MUST) Color MUST NOT change the text: a colored line, without its color codes, MUST be the line the sink writes without color.
- **SCON-004** (SHOULD) The parts of a line SHOULD have the colors below, so that the level and the message lead and the rest recedes.

| Part                                                 | Color                                                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Time                                                 | Dim                                                                                       |
| Level                                                | `TRACE` dim, `DEBUG` blue, `INFO` green, `WARN` yellow, `ERROR` red, `FATAL` white on red |
| Stream                                               | Dim                                                                                       |
| Message                                              | The terminal's own                                                                        |
| Where the record comes from, as in `(component=...)` | Cyan                                                                                      |
| Event                                                | Dim                                                                                       |

Dim, not gray: some terminal themes, such as Solarized Dark, draw gray in the color of the background, while a terminal that cannot dim text shows it as it is. A level's padding is not colored, so that the background of `FATAL` never runs on under the padding of a shorter level.

## 3. Debugging

The sink reports no debug points (DBG-011): it delivers the records of the app log, and takes no part in an execution's flow, so a script's `ConsoleSink`, of kind `sink`, takes no breakpoint ([section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging)). In debug mode, the debug session writes the records that the app log writes to the debug console, from the level the debugger asks for (DBG-017), and the sink gets them as before, since the session is one more subscriber to events (CORE-041). While an execution is paused, the sink goes on writing the records of the others.

## Status

`ConsoleSink` implements `ILogSink`: it writes each record to stdout or stderr, as one JSON object per line or in a format for reading in a terminal, and writes nothing when it is not enabled. It chooses between the two by whether the stream is a terminal, by default (SCON-005, SCON-006), and colors the format for reading in a terminal as section 2.2 specifies (SCON-001 to SCON-004).
