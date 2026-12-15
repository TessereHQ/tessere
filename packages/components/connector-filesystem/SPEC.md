# @tessere/connector-filesystem specification

This document specifies the filesystem connector, which reads and writes files inside a root directory that no path can leave. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the proposal](../../../docs/proposals/filesystem.md), a draft. Its requirements get ids, under the prefix `CFS-`, when it is accepted; until then, this document describes what is implemented.

## 1. Manifest

| Script type           | Export                | Kind        | Constructed as                       |
| --------------------- | --------------------- | ----------- | ------------------------------------ |
| `FilesystemConnector` | `FilesystemConnector` | `connector` | `(id, description, Config, $events)` |

Its `Config` holds `root`, which is required, `createRoot` (false), `readOnly` (false), `maxReadSize` (10485760 bytes) and `timeout` (30000 milliseconds), each an expression evaluated at instantiation. The package also exports `Sandbox`, which [`@tessere/listener-filesystem`](../listener-filesystem/SPEC.md) uses for its root and patterns.

## 2. Behavior

- **The root** is resolved when the connector is built, with `realpath`, relative to the working directory if it is relative. A root that doesn't exist, unless `createRoot` is set, and one that isn't a directory fail the build, naming the root.
- **`do(request)`**, for a `ConnectorStep`, takes `{ operation, ...arguments }`: `read`, `write`, `list`, `stat`, `move`, `copy`, `delete` or `mkdir`, with the arguments, defaults and responses of [the proposal's section 7](../../../docs/proposals/filesystem.md#7-the-operations). A request whose operation is unknown, that has an argument its operation doesn't take, or whose argument is of the wrong type fails with `FS_INVALID_REQUEST` before anything is looked at. An argument whose value is `undefined` counts as left out, whether the operation takes it or not. So does a path that names the root for `read`, `write`, `move`, `copy` and `delete`.
- **Paths** (`Sandbox.normalize`) are relative to the root, with `/` between their parts; `.` parts and repeated slashes are dropped. An absolute path, and a `..` that leaves the root, are refused as `outside-root`. Any other `..`, a `\` and a NUL are refused as `invalid-path`.
- **Resolving** (`Sandbox.locate`). A path is resolved with `realpath` before it is used. A path that exists must resolve inside the root. One that doesn't exist is located by its nearest ancestor that does, which must resolve inside the root, so that the connector doesn't tell what exists outside. Either is refused as `link-outside-root` otherwise. Missing directories are created one at a time, and a directory that something else created meanwhile is used only if it resolves to a directory inside the root.
- **Opening.** A file that is read or appended to is opened at its resolved path with `O_NOFOLLOW` and `O_NONBLOCK`, where the system has them, and checked to be a regular file through its handle. A link found there then (`ELOOP`) is refused as `link-outside-root`. Pipes, devices and sockets are refused as `FS_NOT_A_FILE`.
- **Writing.** `overwrite` and `create` write a temporary file, `.<name>.<random>.tmp`, beside the target with `O_EXCL`, and then commit it. `overwrite` renames it over the target, keeping the permissions of a file it replaces. `create` hard-links it to the target, which fails if something is there (`FS_EXISTS`), or copies it with `COPYFILE_EXCL` where links can't be made. The temporary file is removed either way. `copy` copies through a temporary file in the same way. `move` renames, or, without `overwrite`, hard-links and then unlinks the source; across devices, or where links can't be made, it copies and then deletes. A write through a link that resolves inside the root writes where it points and keeps the link. A link that points nowhere is replaced by the file, rather than written through.
- **Deleting** resolves the path's directory, not the path, so that a link is deleted itself. A directory that isn't empty needs `recursive`, which removes the links inside it, not what they point to.
- **Listing** walks the directory depth first, entries in order of name, as deep as the pattern can reach. It descends into hidden directories only when the pattern names a hidden part. Links, and entries that are neither files nor directories, are left out. Patterns are matched with `path.matchesGlob`.
- **Formats.** `text` is UTF-8. `json` parses a read, without a byte order mark, and writes `content` with `JSON.stringify(content, null, 2)` and a newline. `base64` gives and takes the bytes in Base64. A write without a format writes a string as text and anything else as JSON. Content that doesn't fit its format fails with `FS_INVALID_CONTENT`, or with `FS_INVALID_REQUEST` for a text or Base64 write that isn't given a string.
- **Limits.** A read of a file larger than `maxReadSize` fails with `FS_TOO_LARGE`, checked before it is opened, through its handle, and after it is read. An operation that takes longer than `timeout` fails with `FS_TIMEOUT` (CONN-002); the operation itself isn't cancelled, except a read or write, which is given the signal. Nothing is tried again (CONN-003).
- **Read-only.** With `readOnly`, `write`, `move`, `copy`, `delete` and `mkdir` fail with `FS_READ_ONLY`, as `read-only`.
- **Failures** throw `FilesystemConnectorError`, with its `code`, the connector's `id`, the `operation`, and the `path` as it was given. Its message names the path relative to the root. For errors of the system the connector has no code for, the message gives the system's code, such as `EACCES`, as `FS_IO`, never the system's message, which names the path on the host.
- **Closing** (CONN-005): the connector keeps nothing open between operations, so it has no `close`.
- **Events**: `call.completed` (debug), `call.refused` (warn) and `call.failed` (warn), as the manifest declares them. None holds what a file contains, and the path of `call.refused` is cut short at 200 characters.

## 3. Debugging

The connector reports no debug points of its own (DBG-011): its calls are reported by the code that makes them, a workflow's `ConnectorStep` (WF-040) and an agent's tools, as [section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging) gives connectors, so that it has them without code of its own. Each call runs in a frame named after the connector as scripts write it, such as `FilesystemConnector(orders)`, which its `getType()` gives, with a point before the operation, `call`, exposing the `request`, and one after it, `response`, exposing the `response`, or the `error` of a call that failed. A script's `FilesystemConnector`, of kind `connector`, takes no breakpoint: one on the step that calls it pauses before the step, and step into goes to the call. The connector masks nothing in what the points expose, since its manifest marks nothing `sensitive` (WF-024); the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002).

While an execution is paused at one of these points, the connector is not in the middle of an operation for it, since the points come before and after one: it keeps nothing open between operations, and the other executions read and write files as usual.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

Each operation is in a span, `fs <operation>`, such as `fs read`, with `tessere.file.operation`, or `fs` for a request that names none. Neither a path nor what a file holds is on it. An operation that fails, or is refused, fails the span with the connector's code, such as `FS_OUTSIDE_ROOT`.

## Status

Implemented as above, and tested on real directories: links to files and directories outside the root and inside it, links that point nowhere, pipes, permissions, every operation, format and mode, and the events. The runtime runs it end to end for [examples/hello-files](../../../examples/hello-files/index.tess). Not yet done: tools for agents, health, and `O_NOFOLLOW` on Windows; see the [proposal's open questions](../../../docs/proposals/filesystem.md#14-open-questions). Its manifest declares the request a `ConnectorStep` gives it in `options`: `operation`, which is required, and every argument of every operation, which go with which the connector checks when it runs, each value an expression or a literal, which `tessere validate` checks (CONN-008).

Its manifest declares its `response`, which a test's mock of it is checked against (TEST-009).
