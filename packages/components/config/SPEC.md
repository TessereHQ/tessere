# @tessere/config specification

This document specifies the configuration component in detail. It is part of the Tessere specification: read [section 4.5 of the top-level SPEC.md](../../../SPEC.md#45-configuration-and-secrets) first, which holds the requirements on configuration and secrets. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The configuration component will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: how placeholders are resolved when the service starts (DSL-052), how instantiation expressions see the configuration, and how secrets are kept out of logs (FW-007, NFR-002).

### 2.1 `process`

Expressions in `Config` read `process` besides `config`: what the distribution gives about the process that runs the service (CORE-045, DSL-130). The manifest names it in the `instantiationScope` of Config's attributes, so no other block reads it; they read what `Config` makes of it, as `config.<key>`. The values are read when the service starts, so they describe the process as it starts, and a script is validated against their schema without them.

The package provides `ProcessValues`, which implements `IProcessValues`, and declares it in its manifest as the shared service `Process`, with `process: true` (CORE-044), so that `tessere-distro update` wires it in every distribution that depends on the package. It gives these values, each required:

| Name       | Type    | Value                                                                                                                                                               |
| ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pid`      | integer | The id of the process, `process.pid`.                                                                                                                               |
| `arch`     | string  | The CPU architecture Node.js was built for, `process.arch`, such as `x64` or `arm64`.                                                                               |
| `platform` | string  | The operating system, `process.platform`, such as `linux` or `darwin`.                                                                                              |
| `cpus`     | integer | How many CPUs the process may use, `os.availableParallelism()`.                                                                                                     |
| `memory`   | integer | The bytes of memory the process may use: the limit of its control group, such as a container's, if it is below the machine's memory, and otherwise `os.totalmem()`. |
| `hostname` | string  | The machine's host name, `os.hostname()`, which by default is the pod's name in Kubernetes, and the container's short id in Docker.                                 |
| `worker`   | integer | The number of the worker that runs the service, from 1, of a service that runs on several: `TESSERE_WORKER`.                                                        |
| `workers`  | integer | How many workers run the service: `TESSERE_WORKERS`.                                                                                                                |

`worker` and `workers` are what the primary of `tessere run` sets for each worker it starts, in `TESSERE_WORKER` and `TESSERE_WORKERS` ([the distro SPEC](../../distro/SPEC.md#4-the-tessere-command)), when both are whole numbers above 0, written as JSON writes them, and the first is at most the second. Otherwise, as in a process that runs a service on one worker, or one wired up in TypeScript, they are 1 and 1: `TESSERE_WORKERS` alone is what an operator asked for, such as `50%`, not a count.

Its one argument, which a service definition may give, lists the values it gives, as `args: [[pid, cpus]]`; it gives them in the order above. Without it, it gives them all. A name it doesn't have is an error when the service definition is loaded, which names those it has. A distribution that needs other values, such as the region it runs in, names a shared service of its own under `process` instead.

## 3. Debugging

The config reports no debug points (DBG-011): a script's `Config`, of kind `config`, is evaluated once, when the service starts, before any execution, and takes no part in one, so it takes no breakpoint ([section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging)). The debug session shows the service's config beside every point instead, as **Config**, and an expression evaluated in a session reads it as `config`, as the script's expressions do (DBG-005). The values that its `%secret(NAME)%` placeholders resolve to show as `‹secret›` there, as wherever they appear in what the session sends, since the builder gives the session the values of the script's secrets (NFR-002); a value derived from a secret, such as a part of it, isn't caught.

## Status

`Config` holds the service's global config, as the runtime evaluated it, top to bottom (DSL-099). Its expressions read `process`, and `ProcessValues` gives the values of [section 2.1](#21-process) (CORE-045), `worker` and `workers` among them, from [the draft proposal for workers](../../../docs/proposals/workers.md).
