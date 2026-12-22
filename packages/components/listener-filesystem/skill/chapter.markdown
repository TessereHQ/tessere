---
description: >-
  Read it before you write a service that handles files dropped in a folder: which files a watcher takes, a file that
  is still being written, files that came while the service was down, what runs twice or never, marking a file as done,
  several instances, and how to test a watcher.
---

# Handling files in a folder

`tessere export components --type FilesystemListener` lists what the listener takes, and `--type FilesystemListener.Watcher` what a watcher does. This one imports the CSV files of orders that a partner drops in an inbox:

```tess
FilesystemListener(partner)
  // Every instance of the service would handle every file.
  enabled = {{ config.watch === "true" }}
  // Each record of a run names its file.
  Session
    file = {{ file.path }}
  Config
    root = {{ config.files }}
    // Handled once its size has stayed the same for 5 seconds.
    settle = 5_000
  Watchers
    Watcher(orders)
      // Directly in the inbox: not in a folder of it, and not a hidden
      // file or order.csv.part.
      paths = ["inbox/*.{csv,CSV}"]
      // changed too: a file renamed over one that is still here, as after
      // a run that failed, is changed.
      on = ["created", "changed"]
      // Also those that came while the service was down.
      existing = true
      Workflow(@import-orders)
        params
          path = {{ file.path }}
          name = {{ file.name }}
          // The workflow has no clock.
          received = {{ file.time }}
```

## Which files a watcher takes

`file` has `path`, from the root, such as `inbox/monday.csv`, `name`, `dir`, `ext` (`.csv`), `event`, `size` in bytes and `modified`, the file's own time, both left out for `deleted`, `time`, when the listener saw it, in UTC, and `watcher`. Nothing checks the names that you read of it: the `Params` refuse `file.pth`, and the run fails.

- **A change runs the first watcher that takes it,** by its `paths`, `ignore` and `on`. A change that none takes leaves no record, not even at `debug`.
- **A pattern matches the whole path from the root:** `inbox/*.csv` takes neither `inbox/2026/a.csv`, `inbox/.a.csv` nor `inbox/a.csv.part`. `inbox/**` takes every file below the inbox but hidden ones, and `inbox` or `inbox/` alone takes none.
- **Case counts on Linux, as in Docker.** On macOS and Windows, a part with a wildcard ignores it: `inbox/*.csv` takes `inbox/A.CSV` there, in a test too, and not in production. Write both, as above.
- `paths`, `ignore`, `on` and `existing` take no expression. A folder from the environment goes in `root`.
- A pattern with `..` or `\`, or one that starts with `/` or `!`, passes `validate`, and stops the service from starting. Put what to leave out in `ignore`.
- **The listener follows no link.** A file that is a link is left out, and a folder that a pattern names, such as `inbox`, may not be one: the service doesn't start. The root may be a link.

## New, changed, and still being written

`created` is a file that appears, also one renamed or moved into the folder, `changed` one written again, also when another is renamed over it, and `deleted` one removed or moved away. A file removed and written again is `deleted` and then `created` once the listener has seen it go, but one replaced faster than that, by a program that removes and writes it at once or an editor that moves the old one away first, may be one `changed`: a watcher that must not miss a replaced file takes `changed` too. An editor's temporary files, such as `orders.csv~`, are files too: leave them out with the pattern or `ignore`. `on` is `created` and `changed` unless you say otherwise.

- **A file is handled once its size has stayed the same for `settle`,** 2 seconds by default. A writer that pauses longer, as a slow upload may, gets a run for half the file, as `created`, and one for the rest, as `changed`.
- **Files that are there when the service starts settle too:** one that is still being written is handled once it has settled, after the service has started, as `created` for a watcher with `existing`, and as `changed`, for the rest of its write, for one without.
- **So ask the partner to upload under another name,** such as `monday.csv.part` or a hidden one, and to rename the file when it is whole. The rename is a `created` of the whole file, and the pattern leaves the other name out.
- A file that arrives and goes away before it has settled is never handled. One that was there when the service started is `deleted`.

## Once, twice or never

**The listener remembers nothing.** Without `existing = true`, a file that came while the service was down is never handled, nor one that changed meanwhile. With it, every file that a pattern takes is handled at each start. So the workflow moves each file that it has handled to where no pattern takes it, with a connector that can.

- **Move it last.** A run that fails leaves its file where it is, and nothing tries it again until the next start. A file that the partner sends again, renamed over it, is `changed`: without `changed` in `on`, it waits for that start too. A file whose run stopped halfway is handled again at the next start, from the first step, so let each step bear that.
- **A file moved to a folder that a pattern takes is handled again there:** `**/*.csv` takes `done/monday.csv` too. With `deleted` in `on`, the move starts a run of its own.
- A file of the same name that comes after the first was moved is handled again.
- The runs of one file wait for each other, and at most `concurrency` run at once, 4 by default. When the service stops, the changes still waiting are dropped, and the runs that have started get `drainTimeout`, 10 seconds. Then the service closes its connectors: a run that still goes fails at its next call of one that holds a connection, such as a database's. Reading and moving files goes on.
- **Each instance of the service handles each file,** so two of them read it twice, and one fails at the move. Let `enabled` turn the listener off on all instances but one, as above.

## Folders

- **A relative `root` is relative to the folder that the service runs in,** not to the script, as `%file()%` and imports are. Give an absolute one from the environment.
- The root must exist, or the service doesn't start, unless `createRoot = true`. A folder below it, such as the inbox, may come later.
- A share, such as NFS or SMB, sends no notifications. There, `poll` looks at the files every so many milliseconds.

## When a run fails

The listener writes `run.failed`, with the file's `path` and a `reason`. Each record of the run has the `Session` above, but its span doesn't: a span has the session's id, and only the values that `traced` names, as `traced = ["batch"]`, while telemetry is on. Leave `file` out of it, since a file's name can be personal data. Written as a map, `traced` puts values of your own on the span instead, as `tessere.traced.<name>`, such as `kind = {{ file.ext }}`, and a `Watcher` takes one for its own span, which reads `workflow` too, such as `order = {{ workflow.orderId }}`. A workflow that failed writes `workflow.failed` too, with the error. One whose `Params` refused what the `params` gave wrote nothing: `run.failed` has the `problems`. Nothing else happens: the next change runs as usual. What the workflow gives goes nowhere, since nobody waits for it: only a test sees it.

## In tests

```tess
Listener(@partner)
  event
    event = "created"
    path = "inbox/monday.csv"
    size = 47
    modified = "2026-12-14T07:59:58.000Z"
    // When the listener saw it, which the workflow gets as received.
    time = "2026-12-14T08:00:00.000Z"
Expect
  reply
    watcher = "orders"
    outcome = "completed"
    result
      file = "monday.csv"
      orders = 2
      total = 14.5
```

- **The change goes to the watchers as you write it.** No file is looked at, so the root needn't exist, and nothing settles. `size` and `modified` are left out unless you give them, and `time` is now.
- **A change that no watcher takes has a reply without a `watcher`.** Test the paths that a pattern must not take, such as a folder of the inbox, `.part`, and the folder that files are moved to:

```tess
Test(moved-to-done)
  Listener(@partner)
    event
      event = "created"
      path = "done/monday.csv"
  Expect
    Check(no-watcher)
      value = {{ reply.watcher }}
      defined = false
```

- A test fails for a pattern that stops the service, as a start does. It doesn't show a root that doesn't exist, a file that is still being written, or what a start does with the files that are there: run the service on a folder of your own, and drop files in it.
