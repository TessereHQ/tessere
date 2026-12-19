# @tessere/listener-mcp

## 0.4.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - **Breaking:** In TypeScript, `new OpenApiListener(...)`, `new McpListener(...)`, `new ScheduleListener(...)` and `new FilesystemListener(...)` now take what may be left out, such as `description`, `session`, `traced`, `telemetry` and `debug`, in one last object, `OpenApiListenerOptions`, `McpListenerOptions`, `ScheduleListenerOptions` and `FilesystemListenerOptions`, as an `HttpListener` takes its own, rather than by position. A schedule listener's `config`, and a filesystem listener's `fileWatcherFactory`, are in it too. Scripts are not affected.

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#500](https://github.com/TessereHQ/tessere/pull/500) [`8aabe17`](https://github.com/TessereHQ/tessere/commit/8aabe176002c2c8f760c3b327a84d25c9944e568) Thanks [@northern](https://github.com/northern)! - A tool whose `Result` is an object with `nullable = true` can be used now: it is listed without an output schema, so that clients take its answers, an object or `null`, instead of refusing every one.

- [#504](https://github.com/TessereHQ/tessere/pull/504) [`9213614`](https://github.com/TessereHQ/tessere/commit/9213614b0af9dcf146c88175abca596f132f8030) Thanks [@northern](https://github.com/northern)! - In a test, the `headers` of an `McpListener`'s event are named in lower case, as over HTTP, so that a `Session` or a tool's `params` that reads `request.headers["x-member-key"]` finds a header written `X-Member-Key`. A header with a list keeps it.

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@modelcontextprotocol/server` to `^2.5.0`.

## 0.3.0

### Minor Changes

- [#409](https://github.com/TessereHQ/tessere/pull/409) [`7655075`](https://github.com/TessereHQ/tessere/commit/76550756a45a721100fa3bc8987351dfbc051b93) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes tools for MCP clients, calls of MCP servers and their tests that work, and knows who may call a tool and what a failure looks like.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
