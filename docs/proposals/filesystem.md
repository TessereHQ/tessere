# Proposal: the filesystem listener and connector

Status: draft, 2026-11-22. Phases 1 to 3 are implemented; the specification's requirements wait for the proposal to be accepted (section 15).

This proposal lets services work with files. Two new components are designed together:

- `@tessere/listener-filesystem` provides `FilesystemListener`, which watches a directory and runs a workflow or agent for each file that is created, changed or deleted in it.
- `@tessere/connector-filesystem` provides `FilesystemConnector`, which reads and writes files for workflows.

Both are confined to a root directory that the script's author names, and that nothing they do can leave. They meet the SHOULD parts of LSN-006 and CONN-007, which ask the Standard Distribution for further listeners and connectors.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 15 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Watching files](#2-watching-files)
3. [What a run reads](#3-what-a-run-reads)
4. [When a change is an event](#4-when-a-change-is-an-event)
5. [The listener](#5-the-listener)
6. [Reading and writing files](#6-reading-and-writing-files)
7. [The operations](#7-the-operations)
8. [The sandbox](#8-the-sandbox)
9. [The connector](#9-the-connector)
10. [How it works](#10-how-it-works)
11. [Changes to existing packages](#11-changes-to-existing-packages)
12. [Alternatives considered](#12-alternatives-considered)
13. [Phases](#13-phases)
14. [Open questions](#14-open-questions)
15. [Accepting the proposal](#15-accepting-the-proposal)

## 1. Summary

Much of enterprise integration still happens through files:

- a partner drops orders as CSV files over SFTP;
- a nightly export lands in a share;
- a mainframe writes a batch for the next system to pick up;
- an operator edits a price list that a service must reload.

Today a script can do none of this. A service can't notice that a file has arrived, and a workflow can't read or write one, so the work happens outside the script, in a cron job, a shell script or a separate integration tool, where the people who own the service's behavior can't read, review or validate it (G1, G2).

The proposal adds:

- **`FilesystemListener`**: a listener whose `Watchers` say which files it reacts to: one file, a pattern such as `inbox/*.csv`, files in a directory and its sub-directories (`inbox/**/*.json`), or any file. Each change runs the watcher's one workflow or agent, with what changed as `file`.
- **`FilesystemConnector`**: a connector whose `ConnectorStep`s read, write, list, inspect, move, copy and delete files.
- **A sandbox**: each component has a `root`, any directory the author chooses, such as `/var/spool/orders` or `/tmp/exports`. Paths are relative to it, and none can leave it, whether by `..`, by an absolute path or through a symbolic link. A path that comes from a request, from a file's contents or from a model is safe to pass to the connector.
- **Paths that fit together**: the listener gives paths relative to its root, and the connector takes paths relative to its own. A workflow that a change starts passes `file.path` to a connector with the same root, and never sees where the root is on the host.

Core and the runtime don't change: `ListenerContext` and `IConnector` give the components all they need.

## 2. Watching files

```hcl
FilesystemListener(orders) {
  Config {
    root = %env(ORDERS_DIR, "/var/spool/orders")%
    settle = 2000
  }

  Session {
    file = {{ file.path }}
  }

  Watchers [
    Watcher(new-orders) {
      description = "Orders that partners drop"
      paths = ["inbox/*.json", "inbox/**/*.csv"]
      ignore = ["inbox/drafts/**"]
      on = ["created"]
      existing = true

      Workflow(@import-order) {
        params = {
          path = {{ file.path }}
          name = {{ file.name }}
        }
      }
    }

    Watcher(prices) {
      paths = ["config/prices.yaml"]
      on = ["created", "changed"]
      Workflow(@reload-prices)
    }
  ]
}
```

- **A root the author names.** `root` is a directory anywhere on the host: a mounted volume, a share, `/tmp`. It needn't have anything to do with the project's directory. The listener sees nothing outside it.
- **Patterns, relative to the root.** `paths` lists globs: a file's path (`config/prices.yaml`), `*` for any name in one directory, `**` for any number of directories, `?`, `[abc]` and `{json,csv}`. Any file in the root is `["**"]`. `ignore` lists patterns to leave out.
- **The kinds of change.** `on` lists those the watcher takes: `created`, `changed` and `deleted`. Without it, `created` and `changed`.
- **One call per watcher.** A watcher runs exactly one workflow or agent, as a schedule does. A job of several steps is a workflow, which can run others with `WorkflowStep`s.

## 3. What a run reads

`params` and `Session` read `file`, beside `config`; `params` reads `session` too:

| Key        | Value                                                                                  |
| ---------- | -------------------------------------------------------------------------------------- |
| `watcher`  | The watcher's id                                                                       |
| `event`    | `created`, `changed` or `deleted`                                                      |
| `path`     | The file's path relative to the root, with `/` between its parts: `inbox/order-7.json` |
| `name`     | The file's name: `order-7.json`                                                        |
| `dir`      | Its directory, relative to the root: `inbox`, or `.` for the root itself               |
| `ext`      | Its extension, with the dot: `.json`, or empty                                         |
| `size`     | Its size in bytes, when the change was seen. Not given for `deleted`                   |
| `modified` | When it was last modified, ISO 8601 in UTC. Not given for `deleted`                    |
| `time`     | When the listener saw the change, ISO 8601 in UTC                                      |

A workflow can't read the clock (DSL-102), so `time` is how it learns when the change happened.

The listener doesn't read the file: a workflow reads it, if it needs to, with the connector. So a large file isn't loaded for a workflow that only moves it, and reading stays where the sandbox is.

## 4. When a change is an event

- **Matching.** The first watcher, in the order the script gives them, whose `paths` match a file's path, whose `ignore` doesn't, and whose `on` takes the kind of change, handles it (LSN-003). A change that no watcher matches isn't an event of the listener: it is left out where it is seen, as a schedule that isn't due is, so there is nothing to reject (LSN-004).
- **Hidden files.** A name that starts with a dot is matched only by a pattern that names the dot, such as `inbox/.*`. Temporary files, which programs that write files atomically name that way, including the connector, are left out.
- **Finished files.** `created` and `changed` wait until the file's size has stayed the same for `settle` milliseconds, 2000 by default. So a file that is still being written, such as a large upload, is not handled until it is complete. A file renamed into place waits too. But a program that writes a file under a temporary name and then renames it, as the connector does, never shows a partial file, so a directory whose writers all do that can set `settle = 0` and have its files handled at once.
- **Files that were already there.** With `existing = true`, each file that matches the watcher when the listener starts is `created`. Without it, only what changes after the start is seen.
- **While the service is stopped.** Changes made while the service isn't running are not seen. `existing = true`, and a workflow that moves each file it has handled out of the watched paths, make an inbox that works across restarts: what is still in it is what still needs handling.
- **Moves and renames.** A file moved within the root is `deleted` at its old path and `created` at its new one, for the watchers that match each. A program that replaces a file by writing a new one and renaming it over the old one, as many editors do, makes a `changed`.
- **Links.** A symbolic link is not a file the listener reports, and it doesn't look through linked directories. So nothing outside the root can reach a workflow through a link.
- **One at a time per file.** The changes to one path are handled in the order they happened, one after another. A `changed` that is waiting absorbs any later `changed` to the same path, since the workflow reads the file as it is when it runs.
- **How many at once.** At most `concurrency` runs, 4 by default, happen at the same time across the listener. The changes beyond that wait, in the order they were seen. A drop of a thousand files runs the workflow a thousand times, four at a time.
- **Loops.** A workflow that writes into the paths its own watcher matches is started again by what it writes. The documentation shows the pattern that avoids it: watch `inbox/`, and write to `outbox/` and `done/`.
- **Turned off.** `enabled = false` on the listener makes it watch nothing; on a watcher, it makes that watcher match nothing.

## 5. The listener

| Entry                                       | Default              | Meaning                                                                                              |
| ------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| `enabled`                                   | `true`               | Whether it watches anything, evaluated when the service starts                                       |
| `Config.root`                               |                      | Required: the directory it watches                                                                   |
| `Config.createRoot`                         | `false`              | Whether to create the root when it doesn't exist                                                     |
| `Config.settle`                             | `2000`               | Milliseconds a file's size must stay the same before it counts as written; 0 for at once             |
| `Config.poll`                               | `0`                  | Milliseconds between looks at the files, for a filesystem that sends no notifications; 0 to use them |
| `Config.concurrency`                        | `4`                  | How many runs happen at the same time                                                                |
| `Config.drainTimeout`                       | `10000`              | Milliseconds to let runs in flight finish when the service stops                                     |
| `Session`                                   |                      | The session mapping, from `file`                                                                     |
| `Watchers`                                  |                      | Required, at least one                                                                               |
| A watcher's `paths`                         |                      | Required: patterns relative to the root                                                              |
| A watcher's `ignore`                        |                      | Patterns to leave out                                                                                |
| A watcher's `on`                            | `[created, changed]` | The kinds of change it takes                                                                         |
| A watcher's `existing`                      | `false`              | Whether files there when the listener starts are `created`                                           |
| A watcher's `enabled`                       | `true`               | Whether it matches anything, evaluated when the service starts                                       |
| A watcher's `Workflow(@id)` or `Agent(@id)` |                      | Exactly one, with `params`                                                                           |

- **A root that must exist.** A root that doesn't exist, or isn't a directory, stops the service from starting, with an error that names the listener and its place in the script. A typo in a mounted path then fails the start, rather than watching an empty directory in the container. `createRoot = true` creates it instead, for a directory the service owns, such as one under `/tmp`.
- **Patterns are checked when the service starts.** An absolute pattern, one with `..` or `\`, and one that starts with `!` are refused. A pattern whose directory part has no wildcards, such as `inbox/` in `inbox/*.json`, is watched from that directory, not from the whole root. A directory that doesn't exist yet is watched for. A directory it watches that is a link stops the service from starting, since the listener follows no link: watch where it points.
- **Network filesystems.** Shares mounted over NFS or SMB, and directories that Docker Desktop shares from the host, often send no notifications of changes. `poll = 1000` looks at the files every second instead, which costs more.
- **Starting and stopping.** `start` resolves once the listener has looked through the files it watches. The system log's `The filesystem listener started` gives the root, the watchers and the directories it watches. `stop` stops watching and drops the changes that haven't started, which the system log counts. It then lets the runs in flight finish, for up to `drainTimeout` milliseconds (LSN-002). A run can't be cancelled yet (WF-007), so after the timeout the listener names the files whose runs are still going, and stops.
- **When watching fails**, such as when the host's limit on watched directories (Linux's `fs.inotify.max_user_watches`) is reached, the error is in the system log.
- **Each change** is handled in an execution of its own (LSN-007). The listener reports a failed session mapping first, as `session.unmapped`; maps the call's `params`; runs the workflow or agent through the workflow resolver; and keeps its result as `workflow` or `agent`.
- **Events**, at most one of `info` or above for each change. None is public, since no client follows the run:

| Event              | Level | When                                                                                                                                          | Data                                                                                                                                                                                                                  |
| ------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped` | warn  | The session mapping failed, didn't give an object, or gave `id`                                                                               | `watcher`, `path`, `error`. Comes first                                                                                                                                                                               |
| `run.started`      | debug | A change matched a watcher, and its run starts                                                                                                | `watcher`, `event`, `path`, `workflow` or `agent`                                                                                                                                                                     |
| `run.completed`    | info  | The workflow or agent finished                                                                                                                | `watcher`, `event`, `path`, `workflow` or `agent`, `duration`                                                                                                                                                         |
| `run.failed`       | error | The parameters couldn't be mapped, or the workflow or agent rejected them; the workflow or agent failed; or something the script didn't cause | `watcher`, `event`, `path`, `workflow` or `agent`; `reason`: `mapping`, `parameters`, `workflow`, `agent` or `internal`; `error`, for `mapping`; `problems`, for `parameters`; `duration`, for `workflow` and `agent` |

As for the schedule listener, the parameters come from the script, not from a client, so parameters that can't be mapped, or that the workflow or agent rejects, are the script's mistake, and fail the run (LSN-009).

## 6. Reading and writing files

```hcl
FilesystemConnector(files) {
  Config {
    root = %env(ORDERS_DIR, "/var/spool/orders")%
  }
}
```

A `ConnectorStep`'s `options` name the operation and its arguments. The steps of `import-order`, which the watcher of section 2 runs with the file's `path` and `name`:

```hcl
Steps [
  ConnectorStep(order) {
    connector = @files
    options = {
      operation = "read"
      path = {{ params.path }}
      format = "json"
    }
  }

  ConnectorStep(receipt) {
    connector = @files
    options = {
      operation = "write"
      path = {{ `outbox/${params.name}` }}
      content = {{ { order: state.order.content.id, total: state.order.content.total } }}
    }
  }

  ConnectorStep(archive) {
    connector = @files
    options = {
      operation = "move"
      from = {{ params.path }}
      to = {{ `done/${params.name}` }}
      overwrite = true
    }
  }
]
```

Each step stores what the connector gives, such as a read's `content`, which the steps after it read as `state.order.content`.

## 7. The operations

| Operation | Request                                                                                                          | Gives                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `read`    | `path`; `format`: `text` (UTF-8), `json` or `base64`                                                             | `{ path, content, size, modified }`                                    |
| `write`   | `path`, `content`; `format`; `mode`: `overwrite`, `create` or `append`; `createDirectories`                      | `{ path, size, created }`                                              |
| `list`    | `path` (a directory, the root by default); `pattern` (`*`); `type`: `file`, `directory` or `any`; `limit` (1000) | `{ path, entries: [{ path, name, type, size, modified }], truncated }` |
| `stat`    | `path`                                                                                                           | `{ path, exists, type, size, modified }`                               |
| `move`    | `from`, `to`; `overwrite` (`false`)                                                                              | `{ from, to }`                                                         |
| `copy`    | `from`, `to`; `overwrite` (`false`)                                                                              | `{ from, to, size }`                                                   |
| `delete`  | `path`; `recursive` (`false`)                                                                                    | `{ path, deleted }`                                                    |
| `mkdir`   | `path`                                                                                                           | `{ path, created }`                                                    |

- **Paths** given back are relative to the root, as the request gave them, cleaned up: `./inbox//a.json` is `inbox/a.json`. `size` is in bytes, and `modified` is ISO 8601 in UTC.
- **Formats.** `text` reads and writes UTF-8. `json` reads the file as JSON, and writes `content` as JSON. `base64` gives and takes the bytes as Base64, for files that aren't text. `write` without a format writes a string as text and anything else as JSON.
- **Atomic writes.** `write`, `copy` and `move` never leave a file half written where a reader could see it. `overwrite` and `create` write a file with a hidden name beside the target, then rename it into place. A listener, the connector's own or any other program, sees the whole file or nothing. `append` adds to the file as it is, so it isn't atomic.
- **Never replacing by accident.** `create` fails if the file exists. `move` and `copy` fail if the target exists, unless `overwrite = true`. Neither check can be overtaken by another writer between the check and the write.
- **Directories.** `write`, `move` and `copy` create the directories a target needs, unless `createDirectories = false` for a write. `move` and `copy` take files, not directories. `delete` takes a directory that is empty, or any directory with `recursive = true`, but never the root itself.
- **Listing.** `pattern` is matched against each entry's path below the listed directory: `*.csv` for its CSV files, `**/*.csv` for those in its sub-directories too. Hidden names are left out unless the pattern names the dot, as for the listener. Links are left out too. Entries come sorted, and at most `limit` of them, up to 10000. When there were more, `truncated` is true.
- **Answers, not failures.** A workflow can't catch a failed step, so asking about a file answers rather than fails. `stat` of a path that doesn't exist gives `exists: false`; `delete` of one gives `deleted: false`; `mkdir` of a directory that exists gives `created: false`. A workflow that needs to know whether a file is there asks with `stat`, and puts a `condition` on the steps after it.
- **Failures.** Everything else that goes wrong fails the step, with a code:

| Code                 | When                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `FS_INVALID_REQUEST` | The request isn't one: an unknown operation, a missing path, or a value of the wrong type |
| `FS_OUTSIDE_ROOT`    | The path leaves the root, or leads out of it through a link (section 8)                   |
| `FS_READ_ONLY`       | A write, move, copy, delete or `mkdir` on a read-only connector                           |
| `FS_NOT_FOUND`       | The file, or the directory a write needs without `createDirectories`, doesn't exist       |
| `FS_EXISTS`          | The target exists, and the operation may not replace it                                   |
| `FS_NOT_A_FILE`      | A file was needed, and the path is a directory, a device, a pipe or a socket              |
| `FS_NOT_A_DIRECTORY` | A directory was needed, and the path, or a directory in it, is a file                     |
| `FS_NOT_EMPTY`       | A directory to delete has files in it, and `recursive` isn't set                          |
| `FS_TOO_LARGE`       | The file to read is larger than `maxReadSize`                                             |
| `FS_INVALID_CONTENT` | The file isn't valid JSON for `json`, or the content doesn't fit its format               |
| `FS_TIMEOUT`         | The operation took longer than `timeout`                                                  |
| `FS_IO`              | The system refused or failed, such as for permissions or a full disk                      |

A failure's message names the path relative to the root and what went wrong, and never where the root is on the host.

## 8. The sandbox

The root is where the connector's files are, and the only place they can be. The rules are the same for the listener's patterns and the connector's paths:

1. **The root is resolved once**, when the service starts, to where it really is, through any links in it. It must be a directory, which `createRoot = true` creates. It can be anywhere the author chooses.
2. **A path is relative to the root**, with `/` between its parts. `.` parts and repeated slashes are cleaned up. These are refused, before anything is looked at:
   - an absolute path, `/etc/passwd` or `C:\data`;
   - a path with a `..` part, even one that would stay inside, such as `a/../b`;
   - a `\`, so that a path means the same on every system;
   - a NUL character;
   - an empty path, except for `list`, for which it is the root.
3. **Links are followed only inside the root.** Each path is resolved to where it really is, through any links on the way, before it is used. A path that is resolved to a place outside the root is refused with `FS_OUTSIDE_ROOT`. So is a path that doesn't exist yet when its nearest directory that does is outside. The connector then opens the file it resolved without following a link, where the system allows it (`O_NOFOLLOW`), so that a link put in its place in the meantime isn't followed. The connector never makes links; `list` leaves them out and doesn't look through them; `delete` of a link deletes the link, not what it points to.
4. **Only files and directories.** Devices, pipes and sockets are refused, so a read can't hang on a pipe that no one writes to.
5. **The root itself** can't be deleted, moved or written over.
6. **Nothing tells where the root is.** Responses, errors and events give paths relative to the root. The system log, which operators read, names the root.
7. **A refusal is an event**: `call.refused`, at `warn`, with the path that was refused, so that an operator can see attempts to get out.

What the sandbox doesn't do, and what does it instead:

- **Script authors are trusted** (NFR-003). The author chooses the root, and could choose `/`. The sandbox protects against paths that come from data, such as a request's parameters, a file's contents or a model's answer, and against mistakes. It doesn't protect against the script.
- **Other programs that change the root while the connector works in it.** Between resolving a path and opening it, another program that can write inside the root could swap a directory on the way for a link. `O_NOFOLLOW` covers the file itself but not the directories before it, and Node offers no way to resolve a path that can't be raced (Linux's `openat2` with `RESOLVE_BENEATH`). The documentation says to give such programs no write access to the root, or to run the service with only the access it needs, as the Standard Distribution's image does (RT-004).
- **Hard links.** A hard link inside the root to a file outside it is the file itself, and can't be told from any other. Only someone who can write in both places can make one.
- **Windows** has no `O_NOFOLLOW`, so there the connector relies on resolving paths alone.

## 9. The connector

| Setting       | Default    | Meaning                                                                        |
| ------------- | ---------- | ------------------------------------------------------------------------------ |
| `root`        |            | Required: the directory the connector works in                                 |
| `createRoot`  | `false`    | Whether to create the root when it doesn't exist                               |
| `readOnly`    | `false`    | Whether it refuses everything but `read`, `list` and `stat`, as `FS_READ_ONLY` |
| `maxReadSize` | `10485760` | Bytes a read may give, 10 MiB: a step's value is held in memory                |
| `timeout`     | `30000`    | Milliseconds an operation may take before it fails                             |

- **`root`**, like every setting, may be an expression evaluated when the service starts, such as `%env(EXPORT_DIR)%`. A relative path is relative to the directory the service runs in, as in Node.
- **No retries.** Most errors of a local filesystem, such as a missing file, permissions or a full disk, are the same when tried again, so the connector tries nothing again (CONN-003 is a SHOULD), and the timeout bounds each operation (CONN-002). A filesystem that is slow to answer, such as a share, fails the step with `FS_TIMEOUT`; the system can't cancel the operation itself, which may still finish.
- **Nothing to close** (CONN-005). The connector keeps no file open between operations.
- **Events**, none of which holds what a file contains:

| Event            | Level | When                                                        | Data                                                                                              |
| ---------------- | ----- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `call.completed` | debug | An operation finished                                       | `operation`, `path`, `to` for a move or copy, `bytes` read or written, `duration`                 |
| `call.refused`   | warn  | A path was refused by the sandbox, or a write was read-only | `operation`, `path`, `reason`: `invalid-path`, `outside-root`, `link-outside-root` or `read-only` |
| `call.failed`    | warn  | An operation failed for any other reason                    | `operation`, `path`, `code`, `error`, `duration`                                                  |

## 10. How it works

```
chokidar ──add, change, unlink──> FileWatcher ──regular files only──> FilesystemListener ──Queue──> execute({ file }) ──> Workflow or Agent
                                                                                                                         │
                                                       FilesystemConnector <──ConnectorStep──────────────────────────────┘
                                                              │
                                                           Sandbox ──realpath, O_NOFOLLOW──> files under the root
```

- **`Sandbox`**, in `@tessere/connector-filesystem`, holds the rules of section 8: it resolves the root, checks and cleans up a path, resolves it through links and refuses it when it leads out, and creates the directories a write needs one at a time, checking each. The listener uses it for its root and patterns, so that a path the listener gives is one the connector takes.
- **`FileWatcher`** wraps [chokidar](https://github.com/paulmillr/chokidar), version 6: MIT, ESM, with one dependency of its own. Chokidar watches directories through the system's notifications (inotify on Linux), waits for a file's size to settle (`awaitWriteFinish`), polls when asked to, and turns an editor's write-and-rename into one change. `FileWatcher` gives the listener only regular files, by looking at each entry itself (`lstat`), since chokidar reports a link as what it points to. It reports a deletion only for a file it saw before, and it marks what it found when it started.
- **`Watcher`** is the script type `FilesystemListener/Watcher`. Its patterns are checked when it is built, so that an error names it and its place in the script. It matches paths with Node's own `path.matchesGlob`, which also decides what the listener watches: the directory part of each pattern.
- **`Queue`** keeps the changes in order for each path, lets a waiting `changed` absorb the next, and runs at most `concurrency` at once.
- **`WorkflowCall` and `AgentCall`** are a watcher's calls, as the schedule listener's are.

## 11. Changes to existing packages

| Package                         | Change                                                                                          | Files                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `@tessere/connector-filesystem` | New                                                                                             | `packages/components/connector-filesystem`                                                           |
| `@tessere/listener-filesystem`  | New                                                                                             | `packages/components/listener-filesystem`                                                            |
| `@tessere/tessere`              | The Standard Distribution includes both                                                         | `services.yaml`, `package.json`, `tsconfig.json`                                                     |
| Examples                        | `hello-files`, the smallest service that handles files; the extended example uses every feature | `examples/hello-files`, `examples/extended`                                                          |
| Documentation                   | The Reference, the User Guide, the Internals and the logger SPEC's events                       | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md` |

## 12. Alternatives considered

- **Node's `fs.watch` alone.** No dependency, and Node 24 watches directories recursively on Linux. But its events don't say whether a file was created, changed or deleted, it reports a file several times while it is written, it has no way to wait for a file to be complete, and it can't poll a share that sends no notifications. These are what chokidar adds, and what are hard to get right.
- **`@parcel/watcher`.** Fast, and used by editors, but a native module: the Standard Distribution's image would need a binary for each platform, and `npm run test:packages` would need to install one.
- **Chokidar's own patterns.** Chokidar dropped globs in version 4. Node's `path.matchesGlob` is built in and stable in Node 24, which the packages require, so the listener and the connector's `list` match patterns the same way, without a dependency.
- **Version 5 of chokidar.** It has been in use for a year, while version 6, from October 2026, is a rewrite. Both watch the same way on Linux, where services run. The listener uses chokidar only through `FileWatcher`, whose tests run on real directories, so going back to version 5 would be a change to one file.
- **A listener that reads the file**, and gives its contents in `file`. Shorter for the common case, but it would load every file, however large, for workflows that only move or check it, and it would put reading in two places with two sets of rules. Reading with the connector keeps one sandbox, and lets the workflow choose the format.
- **One component for both**, or a listener that names its connector, `connector = @files`, to share its root. Fewer settings, but it ties the listener to one connector type, where a script may want the listener to watch a directory that a read-only connector reads. The roots are two settings, which a script usually gives from one config value.
- **A root relative to the project.** `%file(...)%` reads files relative to the script. But the files a service works on belong to where it runs, not to its source: a mounted volume, a share, `/tmp`. So a root is a path on the host, as an operator would give it.
- **A leading `/` for the root**, as in a chroot, so that `/inbox/a.json` would mean `inbox/a.json`. It reads well, but `/etc/passwd` would then quietly mean `etc/passwd` under the root, where a reader expects the host's file. Refusing absolute paths is plainer.
- **Allowing `..` that stays inside**, as in `a/../b`. Correct, but nothing needs it, and a path that has none is easier to check, and to explain.
- **A read of a missing file that gives `exists: false`**, as `stat` does. It would let a workflow go on without a separate `stat`, but every read would then need a check, and a workflow that forgets one would carry on with nothing. A file that a change reports, or a route names, is expected to be there; when it isn't, the step fails.
- **Retries.** The errors that a retry can cure on a local filesystem, such as `EBUSY` on Windows, are rare, while those it can't, such as a missing file, are common. Section 14 keeps the question open for shares.

## 13. Phases

| Phase                        | Contents                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The connector             | `Sandbox` and `FilesystemConnector`, with tests on real directories, links and pipes                                                        |
| 2. The listener              | `FilesystemListener`, `Watcher`, `FileWatcher`, `Queue`, `WorkflowCall` and `AgentCall`, with their tests                                   |
| 3. Distribution and examples | The Standard Distribution includes both; `examples/hello-files` and the extended example; the Reference, the User Guide and the logger SPEC |
| Later                        | Section 14                                                                                                                                  |

## 14. Open questions

- **Files as tools for agents.** The connector could be a tool provider (`IToolProvider`), as the MCP connector is, so that an agent could read and write files in its root: `Connector(@files) { include = ["read", "list"] }`. A model's arguments would pass through the sandbox, as a request's do. What the tools are called, which are offered by default, and whether writes need approval (OQ-28) are open.
- **Several instances.** Every instance of a service that watches a shared directory sees every change, so each file is handled once by each instance. A workflow that first moves a file to a directory of its own, such as `processing/`, claims it, since only one move can succeed. The others fail with `FS_NOT_FOUND`, which ends their runs with `run.failed`. Should a move that loses be an answer instead, or should instances agree through a lock (as section 11 of the schedule listener's proposal asks)?
- **Catching up.** Changes made while the service was stopped are seen only as the files that are there, with `existing = true`. Deletions, and files that changed and changed back, are lost. Keeping what the listener last saw would need storage that outlives the service (OQ-3).
- **A root for each watcher**, rather than for the listener, as a schedule's time zone can be its own. Until then, a service that watches unrelated directories has a listener for each.
- **Directories as changes**, such as a directory that appears, for programs that deliver a batch as a directory with a marker file. A watcher on the marker file covers it today.
- **Large files and other formats.** A read gives the whole file, up to `maxReadSize`. Reading a file in parts, and formats such as CSV, lines of JSON and YAML, would let a workflow handle files that don't fit in a step's value.
- **Retries**, for shares whose errors are transient.
- **Locks**, so that two runs, or a run and another program, don't write the same file at the same time.
- **Health** (CONN-006): a connector whose root is gone, such as an unmounted share, could report it.
- **Checking patterns when the script is validated.** `tessere validate` doesn't run components' code (CORE-017), so a pattern with `..` is refused only when the service starts. A format of the schema language for relative paths could check it sooner.
- **Checksums**, so that a workflow can tell a file that changed from one that was only touched.
- **`O_NOFOLLOW` on Windows**, and resolving paths there in a way that can't be raced.

## 15. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `LFS-`, is added to the [listener-filesystem SPEC](../../packages/components/listener-filesystem/SPEC.md). It covers the root and the patterns, and what is refused; matching and the kinds of change; hidden files; `settle`, `existing` and polling; links; the order of changes to a path and `concurrency`; the `file` value; how each change is run and how it ends; starting and draining; and the events.
- A new section of requirements, `CFS-`, is added to the [connector-filesystem SPEC](../../packages/components/connector-filesystem/SPEC.md). It covers the operations, their requests and what they give; formats; atomic writes; answers and failures, with their codes; the sandbox's rules and its limits; `readOnly`, `maxReadSize` and the timeout; and the events. Ids are given to both sections then, since ids are never reused.
- LSN-006 names `FilesystemListener` among the Standard Distribution's listeners, and CONN-007 `FilesystemConnector` among its connectors. The roadmap's P4 notes them, and section 1.4 lists the packages.
- LSN-004 says that a listener whose events are filtered where they are seen, such as by a schedule or a watcher, has no events that match no route.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds both components' events, and DSL-092's table of what expressions read adds `file`.
- Appendix C notes the sandbox, and that paths from data are safe to give the connector.
- The open questions of section 14 become open questions of the specification.
