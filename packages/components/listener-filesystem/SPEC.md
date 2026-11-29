# @tessere/listener-filesystem specification

This document specifies the filesystem listener, which starts workflows and agents when files are created, changed or deleted in a directory. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the proposal](../../../docs/proposals/filesystem.md), a draft. Its requirements get ids, under the prefix `LFS-`, when it is accepted; until then, this document describes what is implemented.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016):

| Script type                           | Export               | Kind       | Constructed as                                                                                                         |
| ------------------------------------- | -------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| `FilesystemListener`                  | `FilesystemListener` | `listener` | `(id, description, enabled, Config, Session, @Logger, $events)`, then `setWatchers(Watchers)`                          |
| `FilesystemListener/Watcher`          | `Watcher`            | `route`    | `(id, description, paths, ignore, on, existing, enabled, Workflow, Agent)`, with exactly one of `Workflow` and `Agent` |
| `FilesystemListener/Watcher/Workflow` | `WorkflowCall`       | `call`     | `(id, params)`, with the id of the workflow it calls (DSL-107)                                                         |
| `FilesystemListener/Watcher/Agent`    | `AgentCall`          | `call`     | `(id, params)`, with the id of the agent it calls (DSL-107)                                                            |

The listener's `enabled` and `Config` hold `root`, which is required, `createRoot` (false), `settle` (2000 milliseconds), `poll` (0), `concurrency` (4) and `drainTimeout` (10000 milliseconds). These, and a watcher's `enabled`, are expressions evaluated at instantiation. `Session` and `params` are run-time values, each one `IResolver` (CORE-037). `Session` has `file` in scope, and a watcher's call `file` and `session`, with `config` in both (DSL-092).

Its type declares `workers: one` ([the draft proposal for workers](../../../docs/proposals/workers.md)): in a service that runs on several workers, it runs in the first only, since each would otherwise see every change.

## 2. Behavior

- **The root** is resolved when the listener is built, with the `Sandbox` of [`@tessere/connector-filesystem`](../connector-filesystem/SPEC.md), so that its paths are ones the connector takes. A root that doesn't exist, unless `createRoot` is set, and one that isn't a directory fail the build.
- **Patterns.** A `Watcher` refuses, when it is built:
  - a pattern that isn't relative, or that has a `..` part, a `\` or a NUL, by the sandbox's rules of paths;
  - a pattern that starts with `!`, or that names only the root;
  - a kind of change that isn't `created`, `changed` or `deleted`;
  - a call that isn't exactly one of a workflow and an agent.

  Patterns are matched with `path.matchesGlob`, in which a name that starts with a dot is matched only by a pattern that names the dot.

- **What is watched.** `start` watches, for the enabled watchers, the directory part of each pattern, up to its first part with a wildcard, or the file itself for a pattern without one. None is inside another. A path that exists must not resolve elsewhere, through a link; one that doesn't exist yet is watched for.
- **Watching** (`FileWatcher`) is done with [chokidar](https://github.com/paulmillr/chokidar) 6. It watches without following links, waits for a file's size to stay the same for `settle` milliseconds (`awaitWriteFinish`), and polls every `poll` milliseconds when `poll` isn't 0. `FileWatcher` reports only regular files: it looks at each entry itself (`lstat`), since chokidar reports a link as what it points to. It reports a deletion only for a file it reported before, and a file it has seen as `changed`, but only when its size or modification time differs from those it last reported: chokidar can send a change for a write that `FileWatcher` has already seen, when chokidar looked at the file before the write and `FileWatcher` after it. It reports changes one after another, in the order chokidar gives them. The files found before chokidar is ready are reported as `existing`, and `start` resolves once they have been. Unless it polls, `FileWatcher` looks at the files once more a second after that (`RESCAN`), and a second after a directory appears, since on macOS the system starts sending notifications a moment after it is asked to, and starts again when a directory is added to those watched, and a change in that moment is never sent. Directories that appear while it is going to look are looked at a second after that look, so it looks at most once a second. A watched path where it finds a directory that chokidar did not report, or a watched file that chokidar did not report, appeared without chokidar noticing, so chokidar may not be watching it: it is watched afresh (`unwatch`, then `add`), and looked at once more a second later. It reports what it finds as chokidar's changes would be, so nothing reported already is reported again: a file deleted that it reported, then each file new or changed, once it has settled, not as `existing`.
- **Matching.** The first watcher, in order, that is enabled, takes the kind of change, matches the path with one of its `paths` and with none of its `ignore`, and, for an `existing` file, has `existing`, handles the change (LSN-003). A change that no watcher handles is left out. It is not an event of the listener, so there is nothing to reject (LSN-004).
- **Order** (`Queue`). The changes to one path are handled one after another, in order. A `changed` that is waiting, and a `changed` of the same watcher that comes after it, are merged into the later one. At most `concurrency` changes are handled at once. The others wait, in the order their paths first came.
- **Each change** is handled in an execution of its own (LSN-007), started with the `execute` of the `ListenerContext`, with `file` holding `watcher`, `event`, `path`, `name`, `dir`, `ext`, `size` and `modified` (both left out for `deleted`) and `time`, and with the session mapping (EXC-004). In it, the listener emits `session.unmapped` if the runtime reports that the mapping failed. It then emits `run.started`, maps the call's `params` from the execution's values, starts the workflow or agent through the `WorkflowResolver`, sets the result on the execution as `workflow` or `agent`, and emits `run.completed`.
- **Outcomes.** Parameters that cannot be mapped, and a `WorkflowParamsError`, end the change with `run.rejected`, at `error`, with the reason `mapping` or `parameters` and the problems. A workflow or agent that fails ends it with `run.failed`, with the reason `workflow` or `agent`; it reports its own error. Anything else that fails is written to the system log, with its stack, and ends the change with `run.failed`, with the reason `internal`. A change for which no execution can be started is written to the system log only.
- **Turned off.** A listener whose `enabled` is false starts, writes so to the system log, and watches nothing. A watcher whose `enabled` is false matches nothing, and is still checked when built.
- **Starting and stopping.** `start` writes the root, the paths watched and the watchers to the system log. It rejects when the listener is already started, two of its watchers have the same id, a path it watches leads through a link, or watching cannot start. `stop` closes the watcher, drops the changes waiting and writes how many to the system log, then lets the runs in flight finish (LSN-002), for up to `drainTimeout` milliseconds. After that it warns, naming the paths whose runs are still going, and resolves. A run cannot be cancelled yet (WF-007). A listener that stopped can be started again. An error of watching, such as the system's limit of watched directories, is written to the system log, with its code.
- **Events**: `session.unmapped` (warn), `run.started` (debug), `run.completed` (info), `run.rejected` (error) and `run.failed` (error), as the manifest declares them, with the watcher's id, the kind of change, the path, and the `workflow` or `agent` it runs. None of their fields is public (CORE-039): no client follows a run.

## 3. Debugging

To be specified (CORE-011, DBG-011): each change a watcher handles is the listener's debug point, before the workflow starts, exposing `file` and the mapped parameters.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

- **A run** is in a span that starts a trace of its own, since nothing calls it, named for its watcher, `watch <id>`, with `tessere.watcher.id`, `tessere.file.event` (`created`, `changed` or `deleted`), `tessere.session.id` and `tessere.outcome`. The file's path is not on it, since a name can be personal data. A run that fails, or whose parameters can't be mapped or are refused, fails the span.
- **`tessere.listener.run.duration`**, a histogram of the duration of each run, with `tessere.component.id`, `tessere.watcher.id` and `tessere.outcome`.

## Status

Implemented as above. The listener, `Watcher` and `Queue` are tested with a stand-in file watcher and stand-in executions. `FileWatcher` is tested with chokidar on real directories: files there when it starts, created, changed and deleted, renamed into place, written in parts, links to files and directories outside the root, a directory that appears later, one file, and polling; and with a stand-in for chokidar, which sends it the changes of a file seen again as it was, and of one deleted and created again, and none for the changes it finds when it looks once more, after starting and after a directory appears, or for a watched path that appeared, which it then watches afresh. The tests with chokidar don't look once more, so that they test the notifications. The runtime runs it end to end for [examples/hello-files](../../../examples/hello-files/index.tess). Not yet done: coordination between the instances of a service, catching up on changes made while it was stopped, a root for each watcher, changes to directories, checking patterns when the script is validated, and debug points; see the [proposal's open questions](../../../docs/proposals/filesystem.md#14-open-questions).

`FilesystemListener` implements `IInjectable`: `inject` handles one change, which the first watcher that handles it runs, without the queue, without being started and without looking at the files, and gives the watcher and the run's outcome, or nothing for a change no watcher handles. Its root is opened when it starts, rather than when it is built, so that building it touches nothing ([the draft proposal for testing scripts](../../../docs/proposals/testing.md)).
