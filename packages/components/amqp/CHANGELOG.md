# @tessere/amqp

## 0.2.2

### Patch Changes

- [#525](https://github.com/TessereHQ/tessere/pull/525) [`a258ace`](https://github.com/TessereHQ/tessere/commit/a258ace925bdd181498abf1bee52268c16c90506) Thanks [@northern](https://github.com/northern)! - An AMQP address that the user has no right to, which RabbitMQ refuses by ending the session, now fails a step or an `AmqpListener`'s start at once with `AMQP_NOT_AUTHORIZED`, rather than with `AMQP_TIMEOUT` after the whole timeout, and the connection is no longer opened again and again; the links to other addresses on that session are attached again, and that address's later refusals no longer interrupt them.

## 0.2.1

### Patch Changes

- [#393](https://github.com/TessereHQ/tessere/pull/393) [`c2ba0f5`](https://github.com/TessereHQ/tessere/commit/c2ba0f573b1b0a98788351045611b39fc7164f63) Thanks [@northern](https://github.com/northern)! - A message that an `AmqpListener` handles while the service stops is no longer delivered again once it was handled. The listener used to close its connection before it told the broker how the run ended, so the broker took the message back. Now the broker hears of every run that ends within `drainTimeout`, and only the message of a run that needs longer comes again.

- [#398](https://github.com/TessereHQ/tessere/pull/398) [`36a854f`](https://github.com/TessereHQ/tessere/commit/36a854f197140d22addf5e4542745faa25184b6b) Thanks [@northern](https://github.com/northern)! - An `AmqpListener` that stops no longer has the broker send it the same messages over and over. Each message it gave back came straight back, up to `prefetch` times, and RabbitMQ 4.0 to 4.2 count each time towards a quorum queue's delivery limit, so a few restarts could dead-letter or drop a message that never failed. Now the listener first tells the broker to send nothing more, so each message goes back once.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
