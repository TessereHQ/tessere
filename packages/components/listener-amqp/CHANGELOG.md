# @tessere/listener-amqp

## 0.3.0

### Minor Changes

- [#387](https://github.com/TessereHQ/tessere/pull/387) [`4b683bc`](https://github.com/TessereHQ/tessere/commit/4b683bc065dce8f6f7256b4838d381a89e888051) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes scripts that read queues of RabbitMQ and ActiveMQ and send messages to them, handle what fails or comes twice, and have tests that work.

### Patch Changes

- [#393](https://github.com/TessereHQ/tessere/pull/393) [`c2ba0f5`](https://github.com/TessereHQ/tessere/commit/c2ba0f573b1b0a98788351045611b39fc7164f63) Thanks [@northern](https://github.com/northern)! - A message that an `AmqpListener` handles while the service stops is no longer delivered again once it was handled. The listener used to close its connection before it told the broker how the run ended, so the broker took the message back. Now the broker hears of every run that ends within `drainTimeout`, and only the message of a run that needs longer comes again.

- [#398](https://github.com/TessereHQ/tessere/pull/398) [`36a854f`](https://github.com/TessereHQ/tessere/commit/36a854f197140d22addf5e4542745faa25184b6b) Thanks [@northern](https://github.com/northern)! - An `AmqpListener` that stops no longer has the broker send it the same messages over and over. Each message it gave back came straight back, up to `prefetch` times, and RabbitMQ 4.0 to 4.2 count each time towards a quorum queue's delivery limit, so a few restarts could dead-letter or drop a message that never failed. Now the listener first tells the broker to send nothing more, so each message goes back once.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
