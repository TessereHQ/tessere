# @tessere/listener-filesystem

Filesystem listener component for Tessere: starts workflows and agents when files are created, changed or deleted in a directory.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/filesystem.md).

## Usage

A `FilesystemListener` watches a directory, its root, which can be anywhere on the host, such as a mounted volume or `/tmp`. Each `Watcher` is one kind of file it reacts to: patterns relative to the root, and the workflow or agent to run for each change.

```text
FilesystemListener(orders)
  Config
    root = %env(ORDERS_DIR, "/var/spool/orders")%

  Watchers
    Watcher(new-orders)
      paths = ["inbox/*.json", "inbox/**/*.csv"]
      on = ["created"]
      existing = true

      Workflow(@import-order)
        params
          path = {{ file.path }}
          name = {{ file.name }}

    Watcher(prices)
      paths = ["config/prices.yaml"]
      Workflow(@reload-prices)
```

The listener says what changed; a workflow reads the file, if it needs to, with a [`FilesystemConnector`](../connector-filesystem/README.md) whose root is the same. `file.path` is relative to the root, so the connector takes it as it is. Nobody waits for the run, so there are no responders: how each one ended is written to the app log, as `run.completed` or `run.failed`. [examples/hello-files](../../../examples/hello-files/index.tess) is a small service to try.

## The listener

| Entry                 | Default | Meaning                                                                                                                                                                                                                         |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`         |         | A description                                                                                                                                                                                                                   |
| `enabled`             | `true`  | Whether it watches anything. Evaluated when the service starts                                                                                                                                                                  |
| `Config.root`         |         | Required: the directory it watches. Absolute, or relative to the working directory                                                                                                                                              |
| `Config.createRoot`   | `false` | Whether to create the root when it doesn't exist                                                                                                                                                                                |
| `Config.settle`       | `2000`  | Milliseconds a file's size must stay the same before a change counts; 0 for at once                                                                                                                                             |
| `Config.poll`         | `0`     | Milliseconds between looks at the files, for shares that send no notifications; 0 to use them                                                                                                                                   |
| `Config.concurrency`  | `4`     | How many runs happen at the same time                                                                                                                                                                                           |
| `Config.drainTimeout` | `10000` | Milliseconds that runs in flight get to finish when the service stops                                                                                                                                                           |
| `Session`             |         | Attributes of each run's session, from `file`                                                                                                                                                                                   |
| `traced`              |         | Names of `Session` values that also go on the span of each run, as `tessere.session.<name>`, while telemetry is on; or a map of values for it, as `tessere.traced.<name>`, such as `kind = {{ file.ext }}`. Never personal data |
| `Watchers`            |         | Required: one or more `Watcher` blocks                                                                                                                                                                                          |

## A watcher

| Entry                           | Default              | Meaning                                                                                                   |
| ------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------- |
| `description`                   |                      | A description                                                                                             |
| `paths`                         |                      | Required: patterns of the files it matches, relative to the root                                          |
| `ignore`                        |                      | Patterns of the files it leaves out                                                                       |
| `on`                            | `[created, changed]` | The kinds of change it takes: `created`, `changed` and `deleted`                                          |
| `existing`                      | `false`              | Whether the files there when the listener starts are `created`                                            |
| `enabled`                       | `true`               | Whether it matches anything. Evaluated when the service starts                                            |
| `Workflow(@id)` or `Agent(@id)` |                      | Required, exactly one: what it runs, with `params`                                                        |
| `traced`                        |                      | A map of values for the watcher's span, as `tessere.traced.<name>`, which also read `workflow` or `agent` |

The first watcher, in order, whose `paths` match a file, whose `ignore` doesn't, and whose `on` takes the change, handles it. A call's `params` read `config`, `file` and `session`. `Session` reads `config` and `file`.

### Patterns

| Pattern              | Matches                                                |
| -------------------- | ------------------------------------------------------ |
| `config/prices.yaml` | That one file                                          |
| `inbox/*.json`       | The JSON files directly in `inbox/`                    |
| `inbox/**/*.csv`     | The CSV files in `inbox/` and every directory below it |
| `inbox/*.{json,csv}` | Either                                                 |
| `**`                 | Any file under the root                                |

A name that starts with a dot is matched only by a pattern that names the dot, such as `inbox/.*`, so the temporary files that programs write before renaming them into place are left out. Patterns can't be absolute, and can't hold `..` or `\`: the service doesn't start with one.

### What a run reads

| `file.`    | Value                                                               |
| ---------- | ------------------------------------------------------------------- |
| `watcher`  | The id of the watcher that handles it                               |
| `event`    | `created`, `changed` or `deleted`                                   |
| `path`     | Relative to the root: `inbox/order-7.json`                          |
| `name`     | `order-7.json`                                                      |
| `dir`      | `inbox`, or `.` for a file in the root                              |
| `ext`      | `.json`, or empty                                                   |
| `size`     | Bytes, when the change was seen. Not given for `deleted`            |
| `modified` | When it was last modified, ISO 8601 in UTC. Not given for `deleted` |
| `time`     | When the listener saw the change, ISO 8601 in UTC                   |

## How changes are handled

- **Files still being written** aren't handled until their size has stayed the same for `settle` milliseconds, also those there when the listener starts, which it doesn't wait for to start. A file that is renamed into place whole, as the connector writes them, needs no wait: when every writer does that, `settle = 0` handles files at once.
- **The changes to one file** are handled in order, one after another. A `changed` that is waiting absorbs any later `changed`.
- **At most `concurrency` runs** happen at once; the rest wait, in the order they were seen.
- **A move** within the root is `deleted` at its old path and `created` at its new one. A file renamed over another, as an editor's save may be, is `changed`. A file removed and written again is `deleted` and then `created` once the listener has seen it go. One replaced faster than that, by a program that removes and writes it at once or an editor's save that moves the old file away first, may be one `changed`, so a watcher that must not miss a replaced file takes `changed` too. An editor's temporary files, such as `orders.csv~`, are reported as any other file: `ignore = ["**/*~"]` leaves them out.
- **Links** are not reported, and linked directories are not looked into, so nothing outside the root is seen. A watched directory that is a link stops the service from starting.
- **While the service is stopped**, nothing is seen. With `existing = true`, the files there when it starts are handled, so an inbox whose workflow moves each file out once it is done works across restarts.
- **Loops.** A workflow that writes where its own watcher looks is started again by what it writes. Watch `inbox/`, and write to `outbox/` or `done/`.
- **Network shares** and directories Docker Desktop shares from the host often send no notifications. Set `poll`, such as `1000`.

## Running more than one instance

Every instance that watches a shared directory sees every change, so each file is handled once by each. Watch on one instance, and turn the listener off on the others:

```text
Config
  watch_files = %env(WATCH_FILES, "true")%

FilesystemListener(orders)
  enabled = {{ config.watch_files }}
  …
```

Workers are not instances: a service that runs on several workers, with `TESSERE_WORKERS`, watches in its first worker only, by itself, so that each file is handled once on each instance.

## Events

| Event              | Level | When                                                                                                                               |
| ------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped` | warn  | The `Session` failed, didn't give an object, or gave `id`                                                                          |
| `run.started`      | debug | A change matched a watcher, and its run starts                                                                                     |
| `run.completed`    | info  | The workflow or agent finished                                                                                                     |
| `run.failed`       | error | Its parameters couldn't be mapped, or the workflow or agent rejected them, mistakes in the script; or the workflow or agent failed |

Each change ends in exactly one of `run.completed` and `run.failed`. The [Reference](../../../docs/reference.md#filesystemlistener-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-filesystem
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
