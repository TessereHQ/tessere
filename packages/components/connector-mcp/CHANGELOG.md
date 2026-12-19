# @tessere/connector-mcp

## 0.4.0

### Minor Changes

- [#507](https://github.com/TessereHQ/tessere/pull/507) [`eaa2663`](https://github.com/TessereHQ/tessere/commit/eaa2663b6c1ee09130242234ed04045134417e49) Thanks [@northern](https://github.com/northern)! - An McpConnector's `call.failed` and `call.retried` events give the HTTP status of a server that answers with an error status, such as a 401, as `status`, and their `error` starts with it, such as `HTTP 401 Unauthorized`, so that a refusal without a body still says what went wrong.

### Patch Changes

- [#516](https://github.com/TessereHQ/tessere/pull/516) [`f0916ce`](https://github.com/TessereHQ/tessere/commit/f0916ce4bfe52bea98a2497caf49a7a9d723b341) Thanks [@northern](https://github.com/northern)! - A call of an `McpConnector` that fails, such as one that runs out of time, whose caller gives up, or that gets an HTTP error status, no longer fails the other calls that use the connection at the same time with `Connection closed`. The connector opens a new connection only when the old one is broken, and the calls still running on it finish first.

- [#495](https://github.com/TessereHQ/tessere/pull/495) [`b5a4735`](https://github.com/TessereHQ/tessere/commit/b5a47352df22578603380ff1b116f4bfe627363e) Thanks [@northern](https://github.com/northern)! - A `timeout` above 60000 now applies: a call to a tool, a listing of the tools and opening the connection wait as long as `timeout` says, instead of failing after 60 seconds.

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@modelcontextprotocol/client` to `^2.5.0`.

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
