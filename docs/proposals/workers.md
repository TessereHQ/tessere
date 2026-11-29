# Proposal: running a service on several workers

Status: draft, 2026-11-29. Phases 1 and 2 are implemented, except checking how a container's CPU limit is counted (section 7). The specification's requirements wait for the proposal to be accepted (section 12).

This proposal lets `tessere run` use more than one CPU core. Today a service runs in one Node.js process, which runs its JavaScript on one thread: however many cores the machine has, the service's own work uses one of them. With this proposal, an operator sets `TESSERE_WORKERS`, and the service runs in that many **workers**. A worker is a process that runs the whole service. The process that `tessere run` started shares the listeners' ports among the workers. By default there is one worker, and a service runs exactly as it does today.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 12 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [What stands in the way](#2-what-stands-in-the-way)
3. [How many workers](#3-how-many-workers)
4. [The primary and its workers](#4-the-primary-and-its-workers)
5. [Listeners that run once](#5-listeners-that-run-once)
6. [What a script reads](#6-what-a-script-reads)
7. [Operating a service on several workers](#7-operating-a-service-on-several-workers)
8. [Changes to existing packages](#8-changes-to-existing-packages)
9. [Alternatives considered](#9-alternatives-considered)
10. [Phases](#10-phases)
11. [Open questions](#11-open-questions)
12. [Accepting the proposal](#12-accepting-the-proposal)

## 1. Summary

Some services do heavy work in JavaScript on each request, such as mapping large bodies, checking them against schemas or evaluating expressions. Such a service is limited by the one core its process uses. More replicas help, but each replica is a container of its own, with its own copy of Node.js and the distribution, and it needs a load balancer in front to share out the requests. On one machine, Node.js can do this itself: its `cluster` module starts several processes from one, and shares the ports they listen on among them.

The proposal adds:

- **`TESSERE_WORKERS`**, and `tessere run --workers`, which set how many workers run:
  - `1`, the default, is one worker, as today;
  - a whole number is that many;
  - `0` is one for each CPU;
  - a percentage, such as `50%`, is that share of the CPUs, rounded down.

  It is never fewer than one.

- **A primary process**, which checks the script once, starts the workers, restarts one that crashes, and stops them all on `SIGTERM` or Ctrl+C.
- **Listeners that run once.** A listener type says in its manifest whether it can run in every worker, as an HTTP listener can, or must run in only one, as a schedule listener must: with four workers, each schedule would otherwise run four times. The runtime starts a listener of the second kind in the first worker only.
- **`process.worker` and `process.workers`**, so that a script can divide what grows with the number of workers, such as the connections its database allows.

No listener's code changes, and no script does. A service that runs today runs the same way on several workers, apart from what section 7 describes.

## 2. What stands in the way

Starting N copies of today's service would mostly work, since the `cluster` module lets every copy listen on the same port. These are the parts that would not work, or would need care:

1. **Listeners that act in every process.**
   - With four workers, each `ScheduleListener` runs each schedule four times, and each `FilesystemListener` handles each file four times.
   - The User Guide's advice for replicas is to turn these listeners off on all but one, with `enabled` read from the environment ([Running schedules on several instances](../user-guide.md#running-schedules-on-several-instances)). That doesn't work for workers, because they share one environment.

   See section 5.

2. **Starting and stopping.**
   - Each copy would report the script's problems.
   - On Ctrl+C every process gets the signal, but in the image, `tini` passes `SIGTERM` only to the process it started.
   - Something has to start the copies, know when all have started, stop them together, and decide what a crash means.

   See section 4.

3. **What grows with every worker.** Each worker has its own connection pools and its own memory, and builds the script itself. Four workers with a `PostgresConnector` at the default `poolSize` of 10 can open 40 connections. Three replicas of that service can open 120, more than PostgreSQL's default `max_connections` of 100. See sections 6 and 7.
4. **Counting CPUs in a container.** `0` and percentages are only as good as the count of CPUs the service may use. In a container, that is its CPU limit, not the host's cores. See section 7.
5. **The log.** No record says which process wrote it, and all the workers write to one stdout. See sections 6 and 7.
6. **State in memory.** The other workers don't see what a worker keeps in memory. Nothing in Tessere relies on such state today, but later features may. See section 7.
7. **Planned features.** A debug session, reloading a script when it changes, and readiness endpoints all assume one process. See section 7.

## 3. How many workers

`tessere run` reads `TESSERE_WORKERS`. The `--workers` option takes its place when given, as in `tessere run --script index.tess --workers 50%`. Both take the same values:

| Value                                           | Workers                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Not set, empty, or `1`                          | One, as today: the service runs in the process `tessere run` started, and no other process |
| A whole number above 0, such as `4`             | That many                                                                                  |
| `0`                                             | One for each CPU                                                                           |
| A percentage from `1%` to `100%`, such as `50%` | That share of the CPUs, rounded down, and at least one                                     |

On four CPUs, `0` gives 4 workers, `50%` gives 2, `75%` gives 3 and `10%` gives 1. On three CPUs, `50%` gives 1. Rounding down keeps the service within the share it was given.

The CPUs are counted with `os.availableParallelism()`, which is what `process.cpus` already gives a script, so the script and the runtime count the same CPUs.

A number above the CPU count is allowed, since someone chose it. The system log then warns that the service runs more workers than it has CPUs. A busy worker already keeps its CPU busy, so workers beyond the CPUs add memory, not speed.

Any other value, such as `-1`, `1.5`, `0%`, `150%` or `auto`, stops `tessere run` before it starts anything. The error names `TESSERE_WORKERS` or `--workers`, and the values it accepts. A mistake in the value never quietly means one worker.

Why this name:

- **The prefix.** A script reads any variable it likes through `%env(NAME)%`, and `WORKERS` is a likely name for a setting of a script's own.
- **Not `MAX_WORKERS`.** The value is how many workers run, not an upper limit.
- **Not `WEB_CONCURRENCY`**, the name Heroku and Render use. Those platforms set it themselves, so a service there would start several workers without anyone asking for them.

Only `tessere run` reads it. `validate`, `bundle` and `test` start no listeners, and work as they do today.

## 4. The primary and its workers

With one worker, nothing changes: `tessere run` checks the script, builds it and starts its listeners in its own process, as it does today. It starts no other process.

With more than one, the process that `tessere run` started becomes the **primary**:

1. It checks the script, and reports its problems once. If the script has errors, it exits with code 1 before any worker starts (RT-003).
2. It starts the workers with Node.js's `cluster` module.
   - Each worker runs the distribution's bin again, with the same arguments and environment, and with `TESSERE_WORKER` set to its number, from 1 to N.
   - A worker builds the script, starts its listeners (section 5), and tells the primary that it started, or why it couldn't.
3. Once every worker has started, the primary writes `The service started` to the system log, with the number of workers. If a worker couldn't start, the primary stops the others and exits with 1, so a service that can't start fails as it does today.

The primary builds nothing and runs no listener. It only starts, watches and stops workers, so little in it can fail.

**Ports.** A listener in a worker listens as it does today, and the `cluster` module makes that one port for all the workers:

- The primary holds the listening socket, and hands each new connection to the next worker in turn. On Windows, the operating system chooses the worker instead.
- If the port is already in use, the listener's start fails in the worker, as it does today.
- A listener given port 0 gets the same port in every worker.

**Stopping.**

- **What the primary does.** On `SIGTERM` or `SIGINT`, it tells every worker to stop.
- **What a worker does.** It stops as a service does today: its listeners stop accepting requests and give those in progress their `drainTimeout`, its connectors close, and its log is flushed.
- **Exiting.** The primary exits with 0 once every worker has stopped.
- **Signals reach different processes.** Ctrl+C in a terminal sends `SIGINT` to every process of the command, workers included. `docker stop` sends `SIGTERM` to the image's first process, which `tini` passes on to the primary alone. So a worker ignores signals itself, and the primary stops all of them in both cases.
- **No orphans.** If the primary goes away and a worker's channel to it closes, the worker exits at once, as the cluster module has it, so no worker is left running on its own.

**Crashes.** A worker that exits while the service runs, other than because the primary stopped it, has crashed.

- The primary writes an error to the system log, with the worker's number and how it exited.
- It then starts a new worker with the same number. A new first worker starts the listeners that run once again.
- If workers crash five times within 60 seconds, the primary stops the others and exits with 1. A new worker that can't start counts as a crash. A service that keeps crashing is the orchestrator's to restart and its alerting's to report; restarting workers forever would hide the problem.

## 5. Listeners that run once

Whether a listener can run in several workers depends on its protocol. The component's author knows the protocol; the script's author may not.

- **Listeners that serve connections**, as the HTTP, OpenAPI and MCP listeners do, get each connection in one worker. N workers serve each request once between them. None of these listeners keeps anything from one request for the next: the MCP listener serves MCP statelessly (LMCP-001).
- **Listeners that act on something every process sees** do it in every worker. Each `ScheduleListener` runs every schedule that is due, and each `FilesystemListener` sees every change.

A listener type declares which it is in its manifest, with `workers`:

```yaml
# packages/components/listener-http/manifest.yaml (excerpt)
types:
  HttpListener:
    kind: listener
    export: HttpListener
    workers: all
```

- `all` means the listener runs in every worker.
- `one` means it runs in the first worker only.
- Without `workers`, a listener type is `one`. A listener whose author hasn't thought about workers is then never run twice; at worst, it runs in one worker when it could run in more.
- Only a type of kind `listener` may declare it.

| Listener                                         | `workers` | Why                                                                      |
| ------------------------------------------------ | --------- | ------------------------------------------------------------------------ |
| `HttpListener`, `OpenApiListener`, `McpListener` | `all`     | Each connection reaches one worker, and nothing is kept between requests |
| `ScheduleListener`                               | `one`     | Every worker would run every schedule                                    |
| `FilesystemListener`                             | `one`     | Every worker would handle every change                                   |

The listeners that are still scaffolds declare it when they are written:

- **A Kafka listener with a consumer group** is `all`, since Kafka shares a topic's partitions among the members of a group.
- **A listener on PostgreSQL's `LISTEN` or on MongoDB's change streams** is `one`, since every connection gets every notification.
- **The MCP listener over stdio**, once it has that transport, is `one` there, since a process has one stdin.

**How the runtime applies it.**

- The first worker starts every listener. The other workers start only the listeners whose type is `all`.
- The runtime reads this from the script's service model and the manifests, which are data (CORE-017). So the primary knows it before it starts a worker, and every worker decides the same way.
- A script with no `all` listener, such as one with only a `ScheduleListener`, gains nothing from more workers. It runs one worker, and the system log warns that it does, and why.

**Replicas are not workers.** Three replicas of a service still run each schedule three times, once in the first worker of each. `enabled` is still how a script runs its schedules on one replica only.

## 6. What a script reads

`process` gains two values, which the Standard Distribution's `ProcessValues` gives:

| Name      | Type    | Value                                                             |
| --------- | ------- | ----------------------------------------------------------------- |
| `worker`  | integer | The worker's number, from 1                                       |
| `workers` | integer | How many workers the service runs: what `TESSERE_WORKERS` came to |

A service that runs one worker is worker 1 of 1. A service of `@tessere/framework` always is.

**Sharing a limit among workers.** A script can divide among its workers what is limited for the whole service, such as the connections a database allows:

```text
Config
  pg
    host = %env(PG_HOST, "localhost")%
    // 40 connections for the service, however many workers it runs.
    pool_size = {{ Math.max(1, Math.floor(40 / process.workers)) }}

PostgresConnector(shop)
  Config
    host = {{ config.pg.host }}
    poolSize = {{ config.pg.pool_size }}
```

**Naming the worker in the app log.** It goes through `Config` and the `Logger` block's `layout`, as anything else from `Config` does:

```text
Config
  worker = {{ process.worker }}

Logger
  layout
    message = {{ log.message }}
    worker = {{ config.worker }}
```

On several workers, the runtime's own records in the system log, of the service starting and stopping, name the worker too. A test pins `worker` and `workers` as it pins any value of `process` ([Pinning process](../testing.md#pinning-process)), so a test gives the same result whatever `TESSERE_WORKERS` is.

## 7. Operating a service on several workers

**Resources.** Each worker is a whole service:

- **Connections.** Each worker has its own connection pool for each connector. Divide the database's connections as section 6 shows.
- **Memory.** `process.memory` is the memory of the whole container, so a script that sizes something by it should divide by `process.workers` too. The container's memory limit has to hold every worker, each needing at least what the service uses alone today.
- **Start-up.** Each worker parses, checks and builds the script, all at the same time. A service takes about as long to start as it does today, but uses N times the CPU while it starts.

**CPUs in a container.**

- **CPU sets.** `os.availableParallelism()` counts the CPUs the process may run on, so it honors a container's `--cpuset-cpus`.
- **CPU limits.** A limit such as `docker run --cpus 2`, or a Kubernetes pod's `limits.cpu`, is a quota of time, not a set of CPUs. Whether `os.availableParallelism()` honors it for the Node.js version in `.nvmrc`, rather than giving the host's cores, is still to be checked in a container. The libuv of that version reads a control group's `cpu.max` and `cpu.cfs_quota_us`, which suggests it does. If it doesn't, Tessere reads the limit from the container's control group itself, for `TESSERE_WORKERS` and `process.cpus` alike. `process.memory` already reads the memory limit this way.
- **No limit at all.** A pod with a CPU request but no limit may use every core of its node. There, `0` starts a worker for each core, so set a number instead.

**The log.**

- Every worker writes its records to the same stdout.
- A record is one line. On Linux, a write of up to 4 KiB (`PIPE_BUF`) reaches a pipe whole, but longer lines from two workers can interleave in a container's log.
- The runtime's own records name the worker (section 6). Other records name the session, which is enough to follow a request, since one worker handles the whole request.
- Writing every record through the primary would rule out interleaving. That is left open (section 11).

**State in memory.**

- The other workers don't see what a worker keeps in memory, just as one replica doesn't see another's. Nothing in Tessere relies on such state across requests today.
- Features that will keep state need to keep it where every replica can read it, and that serves workers too. These features are the built-in durable backend (OQ-3), conversations (OQ-27), following a long run over HTTP (OQ-30), and caches and limits on how often a client may call.
- A listener type that keeps state from one event for the next, which only the process that kept it can use, is `one`.

**Balance.** The primary shares out connections, not requests. A connection that stays open, as with HTTP keep-alive or a stream of server-sent events, stays with its worker. A few clients that send many requests over few connections, as a gateway in front of the service does, can keep some workers busier than others. gRPC will show this most, since its clients keep a single HTTP/2 connection open.

**Planned features.**

- **Debugging.** A debug session (CLI-005, DBG-012) pauses executions at breakpoints and talks to one VS Code, so `tessere debug` runs one worker, whatever `TESSERE_WORKERS` says.
- **Reloading a script when it changes** (CLI-009) becomes the primary's job. It checks the new script, then replaces its workers one at a time.
- **Readiness and liveness endpoints** (RT-006) are the primary's to serve, from what each worker reports.
- **The grace period for stopping** (RT-007) bounds the primary: it kills workers that haven't stopped when the period ends.

## 8. Changes to existing packages

**`@tessere/distro`**

- A new module, `Workers.ts`, with `resolveWorkers(value, cpus)`. It turns the value of `TESSERE_WORKERS` or `--workers` into a count, or throws an error that names where the value came from. Its unit tests cover each row of section 3 and each refused value.
- `RunCommand` gains `--workers`.
  - With one worker, it runs as today.
  - With more, it acts as the primary of section 4, on `node:cluster`. It forks each worker with `TESSERE_WORKER` and `TESSERE_WORKERS` set to its number and the count, exchanges `started`, `failed` and `stop` with the workers over the cluster's channel, and applies the crash limit.
  - In a worker (`cluster.isWorker`), it runs the service with the worker's number, and reports no diagnostics, since the primary already has. It stops on `stop` or `disconnect`.
- `TessereCli.test.ts` runs the bin as a distribution's bin does, with `TESSERE_WORKERS=2` and an HTTP listener on port 0. Its route answers with `config.pid`, read from `process.pid`, which differs per worker. The tests check:
  - requests on new connections reach two processes;
  - `SIGTERM` stops both, and the command exits with 0;
  - a script with only a `ScheduleListener` runs one worker;
  - a worker that is killed is replaced;
  - a worker that can't start stops the service with 1.

**`@tessere/runtime`**

- `Runtime.start` takes the worker, `{ number, count }`, which defaults to 1 of 1. Its records name the worker. A worker other than the first starts only the listeners whose type is `all`. `Processor.start` takes which listeners to start.
- A new method, `Runtime.listeners`, gives each listener of a validated script with the workers it runs in, without building anything. The primary reads it before it forks. `Runtime.log` gives the primary the system log.
- `Runtime.test.ts` checks, on its own test distribution, that worker 2 of 2 starts only the `all` listeners.

**`@tessere/manifest`**

- The meta-schema (CORE-030) allows `workers`, with the value `all` or `one`, on a type of kind `listener`, and nowhere else.

**`@tessere/listener-http`, `@tessere/listener-openapi` and `@tessere/listener-mcp`**

- Their manifests declare `workers: all`.

**`@tessere/config`**

- `ProcessValues` gives `worker` and `workers`. It reads them from `TESSERE_WORKER` and `TESSERE_WORKERS` when both are whole numbers above 0, as the command sets them for every worker, including a service's only worker. Otherwise both are 1.
- This ties the component to the two variables, which its SPEC names.

**The docs**

- The Reference's Environment table gains `TESSERE_WORKERS`, and the User Guide's "Running in production" gains workers. The Standard Distribution's `docker/tessere` passes `TESSERE_WORKERS` on to the container, as it does `LOG_LEVEL`.
- Some examples size "a pool of workers" in `Config`, such as `workers = {{ process.cpus * 2 }}`, in the User Guide, the Reference, Building a distribution and Testing. They would read as if they set the service's workers, so they size a pool of connections with `process.workers` instead.

## 9. Alternatives considered

- **Threads (`worker_threads`) instead of processes.**
  - For: threads share one process, which uses less memory.
  - Against: a thread can't be handed another thread's listening socket, so every listener would have to open its own with `reusePort`, as the next alternative describes. And an error that ends the process, such as running out of memory, would end every worker at once.
- **Processes that each open their own socket with `reusePort`.** The kernel, rather than the primary, would then share out the connections.
  - Against: every listener would have to change to pass the option.
  - Against: Node.js offers it only on some systems, such as Linux and FreeBSD, and not on macOS or Windows.
  - The primary's share of the work is small next to that of a request.
- **Replicas only.** Replicas already work, and still do. But each is a container with its own Node.js and distribution, behind a load balancer. On one machine, workers do the same with less, and they let a container with several CPUs use them.
- **The script decides which listeners run once**, with `process.worker` from section 6, as `enabled = {{ config.first_worker }}`.
  - Against: every script with a schedule would have to remember to do it, and forgetting fails silently, as duplicate runs.
  - Against: whether a listener can run twice is a fact of its protocol, which the component's author knows.
- **Listeners that run once in the primary.** The primary would then build the script and do real work, so a failure in it would take every worker down with it.
- **Stopping the whole service when a worker crashes**, as one process does today.
  - For: it is simpler.
  - Against: one request that crashes a worker would restart the whole container, and drop the requests in progress in every other worker.
  - The crash limit of section 4 still leaves a service that keeps crashing to the orchestrator.

## 10. Phases

| Phase                  | Contents                                                                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Workers             | `TESSERE_WORKERS` and `--workers`; the primary; `workers` in manifests, with HTTP, OpenAPI and MCP declaring `all`; the runtime starting the other listeners in the first worker only; checking the CPU count in a container; the Reference, and the User Guide's "Running in production" |
| 2. What a script reads | `process.worker` and `process.workers`; the worker named in the runtime's records; the docs' examples of `Config` changed to size a pool of connections                                                                                                                                   |
| Later                  | Section 11                                                                                                                                                                                                                                                                                |

## 11. Open questions

- **The crash limit.** Should five crashes within 60 seconds be configurable? Should there be a delay before each restart, so that a worker that crashes at once doesn't restart in a tight loop until it reaches the limit?
- **Logs through the primary.** Workers could send their records to the primary to write, so that no two lines interleave, and each record could name its worker. The cost is a copy of every record over the channel. Alternatively, the logger could add a field naming the process to every record.
- **Other values.** Should there be a negative value, such as `-1` for every CPU but one, as PM2 has?
- **A different default.** Should a distribution's image default to one worker per CPU some day? Not before the memory per worker is known for common scripts.
- **Workers in `@tessere/framework`.** A service wired up in TypeScript runs in one process, and its author can use `cluster` themselves. Should `@tessere/framework` offer the primary too?

## 12. Accepting the proposal

If the proposal is accepted:

- **Section 5.3 of the specification** gains a requirement for `tessere run`: `TESSERE_WORKERS` and `--workers`, the values of section 3, one worker by default, and what is refused.
- **Section 5.5** gains how the primary starts, stops and restarts workers, and the rule that one worker runs as one process does today.
- **Section 3.4** gains a lifecycle requirement: a listener type declares whether it runs in every worker, and the runtime starts a listener that doesn't in one worker only.
- **The manifest SPEC:** CORE-016 lists `workers` among what a manifest declares for a listener type, and the meta-schema of the [manifest SPEC](../../packages/components/manifest/SPEC.md) allows it.
- **The config SPEC:** the table of `process` in the [config SPEC](../../packages/components/config/SPEC.md) adds `worker` and `workers`.
- **The glossary** gains **Worker**: one of the processes on one machine that run a service. An instance, or replica, by contrast, is a copy of the service on a machine or in a container of its own.
- **Open questions:** the questions of section 11 become open questions of the specification.

The requirements get their ids then, since ids are never reused.
