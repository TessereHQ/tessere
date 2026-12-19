# @tessere/core

## 0.6.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A sink's `LogEntry` now gives `layoutFailed`, why the stream's layout failed for the record, so that a sink can tell a layout that failed from one that gives a field of that name. For a stream without a layout, `output` is the record itself, the same object as `record`.

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - `sessionAttributes(session, traced)` gives the attributes of a session for a span: its id, as `tessere.session.id`, and each of its values that `traced` names, as `tessere.session.<name>`, so that a listener of your own puts a `Session`'s values on its spans as Tessere's listeners do.

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - A helper given to `mountUtil` can describe its members by their dotted paths, with `descriptions` on its `UtilEntry`, such as `{ 'url.encode': '…' }`, which the description that `mountUtil` gives carries for the export and an editor.

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - Expressions find Tessere's own helpers on `util.std`, in every distribution and every engine, also one that the distribution mounts no helpers on: `util.std.url.encode(text)` and `util.std.url.decode(text)` percent-encode a value for a URL and decode it, as `encodeURIComponent` and `decodeURIComponent` do, `util.std.url.query(object)` gives an encoded query string, without `undefined` and `null` values and with a key for each item of a list, and `util.std.base64.encode(text)` and `util.std.base64.decode(text)` give the Base64 of text and the text again. Malformed text fails the expression with a clear error. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#545](https://github.com/TessereHQ/tessere/pull/545) [`008d8ea`](https://github.com/TessereHQ/tessere/commit/008d8eab5a9484860cc8d5e470a56c7d6cecea67) Thanks [@northern](https://github.com/northern)! - Expressions can hash text and sign it with Tessere's own helpers, in every distribution and every engine: `util.std.hash.sha256(text)`, and `sha512`, `sha1` and `md5`, gives the digest of the text's UTF-8 bytes, and `util.std.hmac.sha256(key, text)`, and `sha512`, its HMAC with a key, such as a signature an API asks for. Both give lower-case hex, or Base64 with `"base64"` or `"base64url"` as their last argument. An HMAC's key is text, or bytes written in hex or Base64 when its last argument is `{ key: "hex" }`, `{ key: "base64" }` or `{ key: "base64url" }`, with `encoding` beside it, for a secret given in Base64, or a key that is another HMAC, as AWS SigV4 chains them: `util.std.hmac.sha256(util.std.hmac.sha256(k, a), b, { key: "hex" })`. A key or text that isn't a string, a key that isn't valid in its encoding, or another encoding or option, fails the expression with a clear error. `sha1` and `md5` are for systems that ask for them, not for security. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#549](https://github.com/TessereHQ/tessere/pull/549) [`7250068`](https://github.com/TessereHQ/tessere/commit/7250068a77ebddda3abc1a02ea3dc909ecb9bc5c) Thanks [@northern](https://github.com/northern)! - Expressions work with dates and times with Tessere's own helpers, in every distribution and every engine, so a distribution needs no date library of its own: `util.std.date` takes a date as ISO 8601 text, epoch milliseconds or a `Date`, such as a database's driver gives, and gives ISO text of the same kind, a plain date, a plain time, a plain date-time, an instant or a date-time in a time zone. It adds and subtracts durations, given as `P1D` or `{ days: 1 }`, across summer time, counts the whole units between two dates with `diff` and gives the duration with `between`, compares with `compare`, `isBefore`, `isAfter` and `isSame`, moves to the start or end of a unit, rounds and sets fields, converts between time zones and kinds, gives the parts of a date, such as its day of the week and ISO week, and epoch milliseconds, writes a date with the tokens of Day.js, as `util.std.date.format(time, "YYYY-MM-DD HH:mm", "Europe/Amsterdam")`, or for a locale with `formatLocale`. There is no current time. Text that isn't a date, such as `2026-02-30`, an unknown time zone, unit or token, and a value a function can't take fail the expression with a clear error; `isValid` asks first. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

## 0.5.0

### Minor Changes

- [#343](https://github.com/TessereHQ/tessere/pull/343) [`119ec12`](https://github.com/TessereHQ/tessere/commit/119ec12894b3a990585951b9a47f9052dfecd2bc) Thanks [@northern](https://github.com/northern)! - The root of a script can be a command-line app, `IApp`, which runs once for each command line, beside a service, `IService`: both extend `IRoot`, and `isApp` and `isService` tell them apart. Breakpoints go on commands, of kind `command`.

## 0.4.0

### Minor Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** `IProject` is now `IService`, whose `getTitle()` is now `getName()`, and the kind `project` is now `service`.

## 0.3.0

### Minor Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - An expression engine can take helpers that a distribution mounts on it, which its expressions find on `util`: `IExpressionEngine` gains the optional `withUtil` and `util`, and `mountUtil`, `readUtil` and `standInUtil` mount helpers, check what an expression reads of them, and give stand-ins for tools that check expressions without running them.

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - The package's homepage and repository links lead to its new folder in the repository, `packages/system`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
