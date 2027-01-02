# @tessere/tessere

## 0.10.1

### Patch Changes

- [#616](https://github.com/TessereHQ/tessere/pull/616) [`9fa741e`](https://github.com/TessereHQ/tessere/commit/9fa741ea959a571290156e8e5824b4753d25a331) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `jsonpath-plus` to `^11.3.1`.

- [#620](https://github.com/TessereHQ/tessere/pull/620) [`25384e6`](https://github.com/TessereHQ/tessere/commit/25384e6239e42b1a3f65a23ba894e604e90e2fc3) Thanks [@northern](https://github.com/northern)! - The package's README is now Tessere's own: what Tessere offers, how to install it with Docker or npm, and a first example.

- Released with:
  - `@tessere/connector-graphql` 0.4.1
  - `@tessere/connector-grpc` 0.4.1
  - `@tessere/connector-mongodb` 0.4.1
  - `@tessere/connector-postgres` 0.4.1
  - `@tessere/connector-soap` 0.4.1
  - `@tessere/listener-schedule` 0.6.1
  - `@tessere/manifest` 0.5.1
  - `@tessere/model-anthropic` 0.5.2
  - `@tessere/model-bedrock` 0.4.2
  - `@tessere/model-openai` 0.5.2
  - `@tessere/openapi` 0.3.1

## 0.10.0

### Minor Changes

- Released with:
  - `@tessere/connector-mcp` 0.5.1
  - `@tessere/distro` 0.9.1
  - `@tessere/expression-javascript` 0.4.2
  - `@tessere/listener-mcp` 0.5.1
  - `@tessere/listener-schedule` 0.6.0
  - `@tessere/model-anthropic` 0.5.1
  - `@tessere/model-bedrock` 0.4.1
  - `@tessere/model-openai` 0.5.1

### Patch Changes

- [#611](https://github.com/TessereHQ/tessere/pull/611) [`57861c2`](https://github.com/TessereHQ/tessere/commit/57861c2585016d8d4a89b38b2f3d3c902ca9db42) Thanks [@northern](https://github.com/northern)! - The Docker image is built on the latest release of Node.js 24, with its security fixes, and no longer has npm, whose own packages have known vulnerabilities, corepack or yarn. An image built on it that needs npm packages installs them in a build stage of its own, from `node:24-slim`, and copies them in.

## 0.9.0

### Minor Changes

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - `TESSERE_TELEMETRY_CAPTURE` and `TESSERE_TELEMETRY_CAPTURE_WHEN` reach the telemetry engine, so that an operator can capture the parameters, results and outputs of workflows and steps on their spans, off by default, and only on spans that failed unless `TESSERE_TELEMETRY_CAPTURE_WHEN` is `always`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - `TESSERE_TELEMETRY_CAPTURE` takes `calls`, to capture what the connectors send and get back on their spans, such as URLs, bodies, statements' parameters, messages and files' requests, and `TESSERE_TELEMETRY_CAPTURE_HEADERS` reaches the telemetry engine, to name the headers it captures.

- Released with:
  - `@tessere/agent` 0.5.0
  - `@tessere/connector-amqp` 0.4.0
  - `@tessere/connector-filesystem` 0.4.0
  - `@tessere/connector-graphql` 0.4.0
  - `@tessere/connector-grpc` 0.4.0
  - `@tessere/connector-http` 0.4.0
  - `@tessere/connector-kafka` 0.4.0
  - `@tessere/connector-mcp` 0.5.0
  - `@tessere/connector-mongodb` 0.4.0
  - `@tessere/connector-mysql` 0.4.0
  - `@tessere/connector-neo4j` 0.4.0
  - `@tessere/connector-openapi` 0.5.0
  - `@tessere/connector-postgres` 0.4.0
  - `@tessere/connector-redis` 0.4.0
  - `@tessere/connector-soap` 0.4.0
  - `@tessere/core` 0.7.0
  - `@tessere/debugger-dap` 0.2.3
  - `@tessere/distro` 0.9.0
  - `@tessere/dsl` 0.6.0
  - `@tessere/graphql` 0.3.0
  - `@tessere/grpc` 0.2.3
  - `@tessere/listener-amqp` 0.5.0
  - `@tessere/listener-filesystem` 0.5.0
  - `@tessere/listener-graphql` 0.5.0
  - `@tessere/listener-grpc` 0.5.0
  - `@tessere/listener-http` 0.5.0
  - `@tessere/listener-kafka` 0.5.0
  - `@tessere/listener-mcp` 0.5.0
  - `@tessere/listener-openapi` 0.5.0
  - `@tessere/listener-schedule` 0.5.0
  - `@tessere/listener-soap` 0.5.0
  - `@tessere/logger` 0.3.1
  - `@tessere/manifest` 0.5.0
  - `@tessere/model-anthropic` 0.5.0
  - `@tessere/model-bedrock` 0.4.0
  - `@tessere/model-openai` 0.5.0
  - `@tessere/runtime` 0.8.0
  - `@tessere/schema` 0.4.0
  - `@tessere/sink-otel` 0.4.0
  - `@tessere/soap` 0.2.3
  - `@tessere/telemetry-otel` 0.3.0
  - `@tessere/test` 0.5.0
  - `@tessere/workflow` 0.4.0

## 0.8.0

### Minor Changes

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - **Breaking:** `util.base64` is gone: write `util.std.base64.encode(text)` and `util.std.base64.decode(text)`, Tessere's own, which work as it did, in every distribution and every engine. `@tessere/tessere/util` and `@tessere/tessere-cli/util` no longer export `base64`.

- [#549](https://github.com/TessereHQ/tessere/pull/549) [`7250068`](https://github.com/TessereHQ/tessere/commit/7250068a77ebddda3abc1a02ea3dc909ecb9bc5c) Thanks [@northern](https://github.com/northern)! - **Breaking:** `util.date` and Day.js are gone: work with dates with `util.std.date`, Tessere's own, in every distribution and every engine, which gives ISO text rather than a date object. `util.date(day).add(30, "day").format("YYYY-MM-DD")` is `util.std.date.add(day, { days: 30 })`, `a.isBefore(b)` is `util.std.date.isBefore(a, b)`, and `format` takes the same tokens: `util.std.date.format(time, "D MMM YYYY")`. Text that isn't a date now fails the expression, rather than giving `Invalid Date`, and text without an offset is a plain date or date-time, rather than one in UTC. Text with an offset, such as `2026-12-19T10:30:00+01:00`, is now written in its own offset, where `util.date` converted it to UTC: pass `"UTC"` as `format`'s time zone, `util.std.date.format(time, "HH:mm", "UTC")`, or convert it with `util.std.date.toInstant(time)`, which writes it in UTC, `2026-12-19T09:30:00Z`. A letter of a pattern that is no token, which Day.js wrote as it is, now fails the expression: put it in brackets, `"HH:mm [UTC]"`. `@tessere/tessere/util` and `@tessere/tessere-cli/util` no longer export `date`.

- Released with:
  - `@tessere/agent` 0.4.0
  - `@tessere/amqp` 0.2.2
  - `@tessere/cli` 0.5.0
  - `@tessere/connector-amqp` 0.3.1
  - `@tessere/connector-filesystem` 0.3.1
  - `@tessere/connector-grpc` 0.3.1
  - `@tessere/connector-http` 0.3.1
  - `@tessere/connector-kafka` 0.3.1
  - `@tessere/connector-mcp` 0.4.0
  - `@tessere/connector-mongodb` 0.3.1
  - `@tessere/connector-mysql` 0.3.1
  - `@tessere/connector-neo4j` 0.3.1
  - `@tessere/connector-openapi` 0.4.0
  - `@tessere/connector-redis` 0.3.1
  - `@tessere/connector-soap` 0.3.1
  - `@tessere/core` 0.6.0
  - `@tessere/distro` 0.8.0
  - `@tessere/dsl` 0.5.0
  - `@tessere/expression-javascript` 0.4.1
  - `@tessere/expression-mustache` 0.4.1
  - `@tessere/grpc` 0.2.2
  - `@tessere/kafka` 0.2.2
  - `@tessere/listener-amqp` 0.4.0
  - `@tessere/listener-filesystem` 0.4.0
  - `@tessere/listener-graphql` 0.4.0
  - `@tessere/listener-grpc` 0.4.0
  - `@tessere/listener-http` 0.4.0
  - `@tessere/listener-kafka` 0.4.0
  - `@tessere/listener-mcp` 0.4.0
  - `@tessere/listener-openapi` 0.4.0
  - `@tessere/listener-schedule` 0.4.0
  - `@tessere/listener-soap` 0.4.0
  - `@tessere/logger` 0.3.0
  - `@tessere/manifest` 0.4.0
  - `@tessere/model-anthropic` 0.4.0
  - `@tessere/model-bedrock` 0.3.1
  - `@tessere/model-openai` 0.4.0
  - `@tessere/openapi` 0.3.0
  - `@tessere/runtime` 0.7.0
  - `@tessere/schema` 0.3.0
  - `@tessere/sink-otel` 0.3.0
  - `@tessere/soap` 0.2.2
  - `@tessere/telemetry-otel` 0.2.1
  - `@tessere/test` 0.4.1
  - `@tessere/workflow` 0.3.1

### Patch Changes

- [#519](https://github.com/TessereHQ/tessere/pull/519) [`d2d4406`](https://github.com/TessereHQ/tessere/commit/d2d4406331217405e3caeb818720a7a4ce5572e4) Thanks [@northern](https://github.com/northern)! - A `Date` in the value of a step, or in a workflow's result, such as the timestamp of a database's row, is now its ISO text, such as `2026-03-01T10:00:00.000Z`, as the Reference says, at any depth, with a `Result` or without, so that a `Result` that asks for `date-time` takes it. The steps after it read that text from `state`, which `util.std.date` takes as it is, as `util.std.date.add(state.<id>, { days: 1 })`. Any other value with a `toJSON` method, such as a date that a helper of the distribution's own gives, is stored as what that method gives, such as a `URL` as its text, except binary data, such as a `Buffer`, which stays as it is. Any other object that isn't a plain one is now stored as a plain object of its own enumerable properties, as JSON writes it, so an `Error`, a `Map`, a `Set` or a `RegExp` is `{}`: `state.<id>.message` of a step that gave an `Error` is gone.

## 0.7.0

### Minor Changes

- [#363](https://github.com/TessereHQ/tessere/pull/363) [`9f4ab28`](https://github.com/TessereHQ/tessere/commit/9f4ab283963408e20cf348bcb6d8b868e2a67559) Thanks [@northern](https://github.com/northern)! - **Breaking:** The step `CollectionStep` is now `ForEachStep`: write `ForEachStep(users)` where a script wrote `CollectionStep(users)`. Its settings, and what it does, are the same. Its events, spans and debug frames give its type as `ForEachStep`.

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - `util.lodash`, `util.jsonpath`, `util.date` and `util.base64` have a description, with an example, in the skill for coding agents and in `export components --json`, as `util.uuid` had.

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - The skill that `tessere export skills` and `tessere-cli export skills` write for coding agents has a chapter of the distribution's own: how to install the command with npm or Docker, what the helpers on `util` are for and where they go wrong, where a workflow gets an id and the time from, and which scripts belong to the other distribution.

- Released with:
  - `@tessere/agent` 0.3.0
  - `@tessere/amqp` 0.2.1
  - `@tessere/cli` 0.4.0
  - `@tessere/connector-amqp` 0.3.0
  - `@tessere/connector-filesystem` 0.3.0
  - `@tessere/connector-graphql` 0.3.0
  - `@tessere/connector-grpc` 0.3.0
  - `@tessere/connector-http` 0.3.0
  - `@tessere/connector-kafka` 0.3.0
  - `@tessere/connector-mcp` 0.3.0
  - `@tessere/connector-mongodb` 0.3.0
  - `@tessere/connector-mysql` 0.3.0
  - `@tessere/connector-neo4j` 0.3.0
  - `@tessere/connector-openapi` 0.3.0
  - `@tessere/connector-postgres` 0.3.0
  - `@tessere/connector-redis` 0.3.0
  - `@tessere/connector-soap` 0.3.0
  - `@tessere/distro` 0.7.0
  - `@tessere/dsl` 0.4.0
  - `@tessere/expression-coffeescript` 0.4.0
  - `@tessere/expression-javascript` 0.4.0
  - `@tessere/expression-mustache` 0.4.0
  - `@tessere/grpc` 0.2.1
  - `@tessere/kafka` 0.2.1
  - `@tessere/listener-amqp` 0.3.0
  - `@tessere/listener-filesystem` 0.3.0
  - `@tessere/listener-graphql` 0.3.0
  - `@tessere/listener-grpc` 0.3.0
  - `@tessere/listener-http` 0.3.0
  - `@tessere/listener-kafka` 0.3.0
  - `@tessere/listener-mcp` 0.3.0
  - `@tessere/listener-openapi` 0.3.0
  - `@tessere/listener-schedule` 0.3.0
  - `@tessere/listener-soap` 0.3.0
  - `@tessere/manifest` 0.3.0
  - `@tessere/model-anthropic` 0.3.0
  - `@tessere/model-bedrock` 0.3.0
  - `@tessere/model-openai` 0.3.0
  - `@tessere/runtime` 0.6.0
  - `@tessere/service` 0.4.0
  - `@tessere/test` 0.4.0
  - `@tessere/workflow` 0.3.0

### Patch Changes

- [#410](https://github.com/TessereHQ/tessere/pull/410) [`6231e30`](https://github.com/TessereHQ/tessere/commit/6231e30a9037a4bb8619c65aa38625a851cd8831) Thanks [@northern](https://github.com/northern)! - The skill no longer says that nothing reports a misspelt name in a Mustache template: the Mustache and CoffeeScript engines now have chapters of their own, which say what `validate` checks.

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
