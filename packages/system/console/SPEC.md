# @tessere/console specification

This document specifies the console package in detail. It is part of the Tessere specification: read [section 2.6 of the top-level SPEC.md](../../../SPEC.md#26-the-cli-and-console) first, which explains the role of the console, and of the CLI that it serves, in the System. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

`@tessere/console` writes text for people to read in a terminal. It wraps the native console with color tags, quiet mode and a clear separation of output streams. The [CLI](../cli/SPEC.md) uses it for all of its output, and the commands of a CLI definition can use it too.

It is not the logger. The [logger component](../../components/logger/SPEC.md) and its sinks, including [`sink-console`](../../components/sink-console/SPEC.md), deliver the structured log records of a running service. This component formats the output of a command-line tool.

## 1. Role

- **CONS-001** (MUST) The console MUST be a general-purpose component that depends on no other Tessere package, so that it and the CLI can be used outside Tessere (CLI-010).
- **CONS-002** (MUST) The console MUST NOT publish a component manifest: it provides no types to scripts (CORE-016).

## 2. Output streams

Keeping results and everything else on separate streams lets the output of a command be piped or redirected without its logs and errors (CLI-008).

| Method       | Stream | For                                                   |
| ------------ | ------ | ----------------------------------------------------- |
| `write`      | stdout | The results of a command, and help that was asked for |
| `writeLog`   | stderr | Logs, progress, and usage shown after a mistake       |
| `writeError` | stderr | Errors                                                |
| `dump`       | stdout | An object, for debugging                              |

- **CONS-010** (MUST) `write` MUST write to stdout.
- **CONS-011** (MUST) `writeLog` and `writeError` MUST write to stderr. Only `writeError` MUST use the native console's error level, which is reserved for errors.
- **CONS-012** (MUST) `dump` MUST write an object to stdout at full depth, and with color unless color is turned off (CONS-022).
- **CONS-013** (MUST) `write`, `writeLog` and `writeError` MUST accept any number of values, and MUST pass values that are not strings through unchanged.
- **CONS-014** (MUST) A console MAY be given streams of its own, `stdout` and `stderr`, each anything with `write(text)`, such as those an app is run with (CORE-052). It MUST then write to them in place of the process's: each call as one line of text, values that are not strings formatted as the native console formats them, and `dump`'s object as `util.inspect` shows it. Whether a stream can show color MUST be read from its `isTTY`, and a stream without one MUST get plain text, so that a stream that is no terminal, such as a test's, gets no color codes (CONS-021).

## 3. Color tags

Text can be marked up with tags, as in `<success>Done</success>`. The standard tags are:

| Tag           | Appearance                        |
| ------------- | --------------------------------- |
| `<command>`   | Green text                        |
| `<highlight>` | Yellow text                       |
| `<muted>`     | Gray text                         |
| `<error>`     | White text on a red background    |
| `<warning>`   | Black text on a yellow background |
| `<info>`      | White text on a blue background   |
| `<success>`   | White text on a green background  |

- **CONS-020** (MUST) A tag MUST open and close on the same line of a string, and tags MUST NOT be nested. Text in a tag the color map does not name MUST be left as it is, including the tag.
- **CONS-021** (MUST) By default, the color of the text MUST follow what the stream it is written to supports, separately for stdout and stderr, so that redirecting one stream does not put color codes in a file.
- **CONS-022** (MUST) When color is turned off, tags MUST be removed and their text kept.
- **CONS-023** (MUST) A color map given when the console is created MUST replace the standard tags on both streams. On a stream that cannot show color, its functions MUST NOT be called: tags MUST be removed and their text kept, as in CONS-022.

## 4. Quiet mode

- **CONS-030** (MUST) In quiet mode, `write`, `writeLog` and `dump` MUST write nothing. `writeError` MUST still write, so that a failure is never silent.

## 5. Debugging

The console is not a component of a running service and has no debug points (CORE-011).

## Status

`src/` implements this document.
