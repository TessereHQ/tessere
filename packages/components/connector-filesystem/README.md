# @tessere/connector-filesystem

Filesystem connector component for Tessere: reads and writes files inside a root directory that no path can leave.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/filesystem.md).

## Usage

Declare a `FilesystemConnector` once, directly in `Service`, with its root: a directory anywhere on the host, such as a mounted volume or `/tmp`.

```text
Config
  orders_dir = %env(ORDERS_DIR, "/var/spool/orders")%

FilesystemConnector(files)
  Config
    root = {{ config.orders_dir }}
```

A `ConnectorStep`'s `options` name the operation and give its arguments. Paths are relative to the root:

```text
ConnectorStep(order)
  connector = @files
  options
    operation = "read"
    path = {{ params.path }}
    format = "json"
```

The step stores what the operation gives, so the steps after it read the order as `state.order.content`. [examples/hello-files](../../../examples/hello-files/index.tess) is a small service to try, with a `FilesystemListener` that runs a workflow for each file dropped into an inbox.

## Operations

| Operation | Request                                                                                                            | Gives                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `read`    | `path`; `format`: `text` (UTF-8, the default), `json` or `base64`                                                  | `{ path, content, size, modified }`                                    |
| `write`   | `path`, `content`; `format`; `mode`: `overwrite` (the default), `create` or `append`; `createDirectories` (`true`) | `{ path, size, created }`                                              |
| `list`    | `path` (the root by default); `pattern` (`*`); `type`: `file`, `directory` or `any`; `limit` (1000, at most 10000) | `{ path, entries: [{ path, name, type, size, modified }], truncated }` |
| `stat`    | `path`                                                                                                             | `{ path, exists, type, size, modified }`                               |
| `move`    | `from`, `to`; `overwrite` (`false`)                                                                                | `{ from, to }`                                                         |
| `copy`    | `from`, `to`; `overwrite` (`false`)                                                                                | `{ from, to, size }`                                                   |
| `delete`  | `path`; `recursive` (`false`)                                                                                      | `{ path, deleted }`                                                    |
| `mkdir`   | `path`                                                                                                             | `{ path, created }`                                                    |

- **Paths** given back are relative to the root, cleaned up: `./inbox//a.json` is `inbox/a.json`. `size` is in bytes, `modified` is ISO 8601 in UTC.
- **`write` without a format** writes a string as text, and anything else as JSON.
- **Atomic writes.** `write`, `copy` and `move` never leave a half-written file where a reader can see it: the file is written under a hidden name beside its target, then renamed into place. `append` adds to the file where it is.
- **Never replacing by accident.** `create` fails if the file exists; `move` and `copy` fail if the target exists, unless `overwrite = true`.
- **Directories** a target needs are created, unless `createDirectories = false` for a write. `move` and `copy` take files only. `delete` takes an empty directory, or any with `recursive = true`, but never the root.
- **Listing.** `pattern` is matched against each entry's path below the listed directory: `*.csv`, or `**/*.csv` to go into sub-directories. Hidden names are left out unless the pattern names the dot, and links are left out. Entries come sorted by name.
- **Answers rather than failures.** A step can't be caught, so asking about a file answers: `stat` of a missing path gives `exists: false`, `delete` of one `deleted: false`, and `mkdir` of a directory that exists `created: false`. Check with `stat`, and put a `condition` on the steps after it.

## The sandbox

The root is the only place the connector works in:

- **Paths are relative to the root.** An absolute path, a path with a `..` part, a `\` and a NUL are refused before anything is looked at.
- **Links are followed only inside the root.** A path is resolved through any links on its way before it is used, and refused if it leads outside. The file it resolved is then opened without following a link, where the system allows it.
- **Only files and directories.** Pipes, devices and sockets are refused.
- **Nothing tells where the root is.** Errors and events give paths relative to the root.

So a path that comes from data, such as a request's parameter, a file's contents or a model's answer, is safe to give the connector. A refusal fails the step with `FS_OUTSIDE_ROOT` or `FS_INVALID_REQUEST`, and is written to the app log as `call.refused`, at `warn`.

The sandbox protects against paths, not against the script, whose author chooses the root, nor against another program that can rewrite directories inside the root while the connector works there. Give such programs no write access to the root.

## Config

| Setting       | Default    | Meaning                                                                             |
| ------------- | ---------- | ----------------------------------------------------------------------------------- |
| `root`        |            | Required: the directory it works in. Absolute, or relative to the working directory |
| `createRoot`  | `false`    | Whether to create the root when it doesn't exist                                    |
| `readOnly`    | `false`    | Whether to refuse everything but `read`, `list` and `stat`                          |
| `maxReadSize` | `10485760` | Bytes a read may give                                                               |
| `timeout`     | `30000`    | Milliseconds an operation may take                                                  |

A root that doesn't exist stops the service from starting, unless `createRoot = true`, so that a mistake in a mounted path is found at once.

## Failures

A step that fails has one of these codes: `FS_INVALID_REQUEST`, `FS_OUTSIDE_ROOT`, `FS_READ_ONLY`, `FS_NOT_FOUND`, `FS_EXISTS`, `FS_NOT_A_FILE`, `FS_NOT_A_DIRECTORY`, `FS_NOT_EMPTY`, `FS_TOO_LARGE`, `FS_INVALID_CONTENT`, `FS_TIMEOUT` and `FS_IO`. The [Reference](../../../docs/reference.md#filesystemconnector) says when each happens.

## Events

| Event            | Level | When                                                         |
| ---------------- | ----- | ------------------------------------------------------------ |
| `call.completed` | debug | An operation finished                                        |
| `call.refused`   | warn  | A path was refused by the sandbox, or a change was read-only |
| `call.failed`    | warn  | An operation failed for any other reason                     |

None holds what a file contains.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-filesystem
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
