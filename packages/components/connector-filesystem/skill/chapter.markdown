---
description: >-
  Read it before you read, write, move or list files: which options each operation takes, what an answer is and what
  fails the step, text, JSON and bytes, paths that come from data, files that nobody sees half written, and what a mock
  doesn't show.
---

# Reading and writing files

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type FilesystemConnector` lists its settings, every option and everything that a step may store, but not which operation takes which.

```tess
FilesystemConnector(orders)
  Config
    root = {{ config.files }}
    // A file of orders is small: a larger one is a mistake.
    maxReadSize = 1_000_000
    timeout = 10_000
```

- **Every path is relative to the root, and none leaves it.** A path that starts with `..`, an absolute one and a link that leads out fail the step with `FS_OUTSIDE_ROOT`. A `..` further on, as in `inbox/../done`, and a `\` fail it too, with `FS_INVALID_REQUEST`. So a name from a file, a request or a model may go into a path, though it may name any file in the root.
- **A relative `root` is relative to the folder that the service runs in,** not to the script. `"."` gives every step the project, its `.env` too: give the files a folder of their own, absolute, from the environment.
- The root must exist, or the service doesn't start, unless `createRoot = true`.

## The operations

| `operation`    | Takes, the default first                                                                                 | Stores                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `read`         | `path`; `format`: `"text"`, `"json"` or `"base64"`                                                       | `path`, `content`, `size`, `modified`                                       |
| `write`        | `path`, `content`; `format`; `mode`: `"overwrite"`, `"create"` or `"append"`; `createDirectories = true` | `path`, `size`, `created`                                                   |
| `list`         | `path`, the root; `pattern = "*"`; `type`: `"any"`, `"file"` or `"directory"`; `limit = 1000`            | `path`, `entries`, `truncated`                                              |
| `stat`         | `path`                                                                                                   | `path`, `exists`, and of what exists `type`, `modified` and a file's `size` |
| `move`, `copy` | `from`, `to`; `overwrite = false`                                                                        | `from`, `to`, and of a copy `size`                                          |
| `delete`       | `path`; `recursive = false`                                                                              | `path`, `deleted`                                                           |
| `mkdir`        | `path`                                                                                                   | `path`, `created`                                                           |

- **An option that the operation doesn't take fails the step,** and neither `validate` nor a test with a mock sees it. An option whose value is `undefined` is left out, so one step can pass `{{ params.mode }}` through for several operations.
- **Three operations answer rather than fail:** `stat` gives `exists = false` for what isn't there, `delete` gives `deleted = false`, and `mkdir` of a folder that is there gives `created = false`. A `read`, `move`, `copy` or `list` of what isn't there fails the step. So ask with `stat`, and let a `condition` decide:

```tess
// An answer, not a failure: exists is false for a file that isn't there.
ConnectorStep(handled)
  connector = @orders
  options
    operation = "stat"
    path = "done/{{ params.name }}"

// to is the file's new path, not a folder.
ConnectorStep(set_aside)
  condition = {{ state.handled.exists }}
  connector = @orders
  options
    operation = "move"
    from = "inbox/{{ params.name }}"
    to = "rejected/{{ params.name }}"
    overwrite = true
```

## Text, JSON and bytes

- **`read` gives text, as UTF-8.** A file in another encoding, such as Windows-1252 from Excel, reads its `é` as `�`: ask for UTF-8. The text keeps the byte order mark that Excel writes before the first column's name, and Windows' `\r`. `line.trim()` takes both off.
- `format = "json"` gives the parsed data, and fails the step for a file that isn't JSON. `"base64"` gives the bytes, for a file that isn't text.
- **`write` writes text as it is, and anything else as JSON,** with two spaces and a newline, `null` too. With `format = "text"` it takes only text, and without `content` it fails.
- What a step reads is held in memory, and in `state`. A file larger than `maxReadSize`, 10 MiB by default, fails the step.

## Writing, moving and listing

```tess
// An object is written as JSON. Written under a hidden name, then
// renamed: whoever reads the outbox sees the whole file or none.
ConnectorStep(summary)
  connector = @orders
  options
    operation = "write"
    path = "outbox/{{ params.name }}.json"
    content
      file = {{ params.name }}
      received = {{ params.received }}
      orders = {{ state.lines.map((line) => line.order) }}
      total = {{ state.total }}

// Without overwrite, it fails rather than replace a file in done.
ConnectorStep(done)
  connector = @orders
  options
    operation = "move"
    from = "inbox/{{ params.name }}"
    to = "done/{{ params.name }}"
```

- **`write` replaces a file unless `mode = "create"`,** and `move` and `copy` replace none unless `overwrite = true`. Both fail the step otherwise, with `FS_EXISTS`. A listener on the folder sees the file appear whole, and never the hidden name. `append` adds to the file where it is, so a reader may see a part. Where the file system has no hard links, as on some shares, `create` and a `move` or `copy` without `overwrite` write the file in place too.
- **`to = "done"` doesn't move into the folder:** it fails, since `done` is a folder. A `write`, a `move` and a `copy` create the folders their path needs. They take only files.
- `delete` takes a folder that is empty, or any with `recursive = true`, never the root.
- `list` gives the entries below `path` whose paths from there match the `pattern`: `*.csv` those in it, `**/*.csv` those below it too. Case counts on Linux, and on macOS and Windows only where a part of the pattern has no wildcard. Each entry's `path` starts at the root, as `inbox/monday.csv`, so give it to the next step as it is. They are sorted by name, capitals first, without hidden names or links, and `truncated` is `true` when there were more than `limit`, at most 10000.

## When it fails

The step fails, and the workflow with it, with a `code`: `FS_NOT_FOUND`, `FS_EXISTS`, `FS_NOT_A_FILE`, `FS_NOT_A_DIRECTORY`, `FS_NOT_EMPTY`, `FS_TOO_LARGE`, `FS_INVALID_CONTENT` for a file that isn't JSON, `FS_INVALID_REQUEST` for options that don't fit or a path with a `..` inside or a `\`, `FS_OUTSIDE_ROOT` for one that leaves the root, `FS_READ_ONLY` for a change with `readOnly = true`, `FS_TIMEOUT` after `timeout`, 30 seconds by default, and `FS_IO` for what the system refuses, such as a file without permission. Nothing is tried again. The log has each in `call.failed`, and a path or a change that was refused in `call.refused`.

## In tests

```tess
Call(summary)
  times = 1
  request
    operation = "write"
    path = "outbox/monday.csv.json"
    content
      file = "monday.csv"
      received = "2026-12-14T08:00:00.000Z"
      orders = ["A1", "A2"]
      total = 14.5
  response
    path = "outbox/monday.csv.json"
    size = 112
    created = true
```

- **The `request` is what the step's options write:** its paths as written, and `content` the value, not the text of the file. The `response` has the keys of its operation, in the table above. Give a `read` a `content` such as `"\uFEFForder,customer,amount\r\n..."`, as the partner writes it.
- A failure is an `error`, with the connector's `code`, such as `FS_EXISTS` for the `move` to done.
- **No test touches a file,** so none shows a root that doesn't exist, a path that leaves it, an option that its operation doesn't take, an encoding, or a file that is there already. Run the service once on a folder of your own, or say that you didn't.
