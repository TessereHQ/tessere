# @tessere/kafka

## 0.2.2

### Patch Changes

- [#524](https://github.com/TessereHQ/tessere/pull/524) [`3e639e7`](https://github.com/TessereHQ/tessere/commit/3e639e7f9c1ed7010cd5630155bd950531bc9fd3) Thanks [@northern](https://github.com/northern)! - A Kafka connector or listener whose password Kafka refuses now stops the service's start at once with `KAFKA_AUTHENTICATION`, rather than with `KAFKA_CONNECTION` once its timeout or its retries end.

## 0.2.1

### Patch Changes

- [#391](https://github.com/TessereHQ/tessere/pull/391) [`4af4912`](https://github.com/TessereHQ/tessere/commit/4af4912d19f13b41fe506dd72fbb1fbc8d2492de) Thanks [@northern](https://github.com/northern)! - A `KafkaListener` whose group is new to a topic no longer skips messages after a restart. With `startFrom = "latest"`, the default, the group keeps its place from the moment it first gets a partition, so a message that was being retried when the service stopped, or that came while it was down, is handled at the next start. If Kafka can't say where the group starts, or doesn't take that place, the listener tries again, and the system log says so.

- [#392](https://github.com/TessereHQ/tessere/pull/392) [`dabd21c`](https://github.com/TessereHQ/tessere/commit/dabd21c2664397cee53bdc24913ba6d7b595bf08) Thanks [@northern](https://github.com/northern)! - A `KafkaListener` that stops waits for the runs in progress once, for `drainTimeout` in all, where it could wait twice as long, and commits each message whose run has ended by the time it leaves its group. A message whose run ends later is handled again at the next start, as before. When Kafka doesn't answer, the listener gives its last commit 5 seconds before it goes on to leave its group.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
