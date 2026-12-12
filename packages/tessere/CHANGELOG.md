# @tessere/tessere

## 0.7.0

### Minor Changes

- Released with:
  - `@tessere/dsl` 0.3.3
  - `@tessere/runtime` 0.6.0
  - `@tessere/test` 0.4.0

## 0.6.0

### Minor Changes

- Released with:
  - `@tessere/cli` 0.3.0
  - `@tessere/console` 0.3.0
  - `@tessere/core` 0.5.0
  - `@tessere/distro` 0.6.0
  - `@tessere/runtime` 0.5.0

## 0.5.0

### Minor Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** The system log's records of the service starting and stopping name it as `service`, in place of `project`.

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** A script's root block is now `Service`, in place of `Project`, and its `title` is now `name`: write `Service` and `name = "Shop"` where a script wrote `Project` and `title = "Shop"`.

- Released with:
  - `@tessere/agent` 0.2.2
  - `@tessere/config` 0.2.1
  - `@tessere/connector-amqp` 0.2.1
  - `@tessere/connector-filesystem` 0.2.1
  - `@tessere/connector-graphql` 0.2.1
  - `@tessere/connector-grpc` 0.2.1
  - `@tessere/connector-http` 0.2.1
  - `@tessere/connector-kafka` 0.2.1
  - `@tessere/connector-mcp` 0.2.1
  - `@tessere/connector-mongodb` 0.2.1
  - `@tessere/connector-mysql` 0.2.1
  - `@tessere/connector-neo4j` 0.2.1
  - `@tessere/connector-postgres` 0.2.1
  - `@tessere/connector-redis` 0.2.1
  - `@tessere/connector-soap` 0.2.1
  - `@tessere/core` 0.4.0
  - `@tessere/debugger-dap` 0.2.2
  - `@tessere/distro` 0.5.0
  - `@tessere/dsl` 0.3.2
  - `@tessere/listener-amqp` 0.2.1
  - `@tessere/listener-graphql` 0.2.1
  - `@tessere/listener-grpc` 0.2.1
  - `@tessere/listener-http` 0.2.1
  - `@tessere/listener-kafka` 0.2.1
  - `@tessere/listener-mcp` 0.2.1
  - `@tessere/listener-openapi` 0.2.1
  - `@tessere/listener-soap` 0.2.1
  - `@tessere/logger` 0.2.1
  - `@tessere/model-anthropic` 0.2.2
  - `@tessere/model-bedrock` 0.2.2
  - `@tessere/model-openai` 0.2.1
  - `@tessere/runtime` 0.4.0
  - `@tessere/service` 0.3.0
  - `@tessere/sink-otel` 0.2.1
  - `@tessere/test` 0.3.0

## 0.4.1

### Patch Changes

- Released with:
  - `@tessere/agent` 0.2.1
  - `@tessere/debugger-dap` 0.2.1
  - `@tessere/dsl` 0.3.1
  - `@tessere/soap` 0.2.1

## 0.4.0

### Minor Changes

- [#310](https://github.com/TessereHQ/tessere/pull/310) [`8278e2a`](https://github.com/TessereHQ/tessere/commit/8278e2a0de791e3224f0cb7dcd022ba6376a6b04) Thanks [@northern](https://github.com/northern)! - The `tessere` command calls the Standard Distribution "Tessere Standard Distribution" in its help, with `--version` and in `tessere components`. The system log, telemetry and `tessere components --json` still name it `@tessere/tessere`.

- Released with:
  - `@tessere/cli` 0.2.1
  - `@tessere/console` 0.2.1
  - `@tessere/core` 0.3.0
  - `@tessere/distro` 0.4.0
  - `@tessere/dsl` 0.3.0
  - `@tessere/expression-coffeescript` 0.3.0
  - `@tessere/expression-javascript` 0.3.0
  - `@tessere/expression-mustache` 0.3.0
  - `@tessere/listener-schedule` 0.2.1
  - `@tessere/manifest` 0.2.1
  - `@tessere/model-anthropic` 0.2.1
  - `@tessere/model-bedrock` 0.2.1
  - `@tessere/runtime` 0.3.0
  - `@tessere/schema` 0.2.1

### Patch Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - The JavaScript engine's helpers, `util.lodash`, `util.jsonpath`, `util.date`, `util.base64` and `util.uuid`, are the Standard Distribution's own, which it exports as `@tessere/tessere/util` and mounts by that name in its `services.yaml`, and CoffeeScript runs on its JavaScript engine. Scripts see no change.

## 0.3.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

- Released with:
  - `@tessere/agent` 0.2.0
  - `@tessere/amqp` 0.2.0
  - `@tessere/cli` 0.2.0
  - `@tessere/config` 0.2.0
  - `@tessere/connector-amqp` 0.2.0
  - `@tessere/connector-filesystem` 0.2.0
  - `@tessere/connector-graphql` 0.2.0
  - `@tessere/connector-grpc` 0.2.0
  - `@tessere/connector-http` 0.2.0
  - `@tessere/connector-kafka` 0.2.0
  - `@tessere/connector-mcp` 0.2.0
  - `@tessere/connector-mongodb` 0.2.0
  - `@tessere/connector-mysql` 0.2.0
  - `@tessere/connector-neo4j` 0.2.0
  - `@tessere/connector-openapi` 0.2.0
  - `@tessere/connector-postgres` 0.2.0
  - `@tessere/connector-redis` 0.2.0
  - `@tessere/connector-soap` 0.2.0
  - `@tessere/console` 0.2.0
  - `@tessere/core` 0.2.0
  - `@tessere/debugger-dap` 0.2.0
  - `@tessere/distro` 0.3.0
  - `@tessere/dsl` 0.2.0
  - `@tessere/expression-coffeescript` 0.2.0
  - `@tessere/expression-javascript` 0.2.0
  - `@tessere/expression-mustache` 0.2.0
  - `@tessere/graphql` 0.2.0
  - `@tessere/grpc` 0.2.0
  - `@tessere/kafka` 0.2.0
  - `@tessere/listener-amqp` 0.2.0
  - `@tessere/listener-filesystem` 0.2.0
  - `@tessere/listener-graphql` 0.2.0
  - `@tessere/listener-grpc` 0.2.0
  - `@tessere/listener-http` 0.2.0
  - `@tessere/listener-kafka` 0.2.0
  - `@tessere/listener-mcp` 0.2.0
  - `@tessere/listener-openapi` 0.2.0
  - `@tessere/listener-schedule` 0.2.0
  - `@tessere/listener-soap` 0.2.0
  - `@tessere/logger` 0.2.0
  - `@tessere/manifest` 0.2.0
  - `@tessere/model-anthropic` 0.2.0
  - `@tessere/model-bedrock` 0.2.0
  - `@tessere/model-openai` 0.2.0
  - `@tessere/openapi` 0.2.0
  - `@tessere/project` 0.2.0
  - `@tessere/runtime` 0.2.0
  - `@tessere/schema` 0.2.0
  - `@tessere/sink-console` 0.2.0
  - `@tessere/sink-otel` 0.2.0
  - `@tessere/soap` 0.2.0
  - `@tessere/telemetry-otel` 0.2.0
  - `@tessere/test` 0.2.0
  - `@tessere/workflow` 0.2.0

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.

## 0.2.0

### Minor Changes

- Released with:
  - `@tessere/distro` 0.2.0
