# @tessere/expression-javascript

## 0.4.2

### Patch Changes

- [#594](https://github.com/TessereHQ/tessere/pull/594) [`ec91e78`](https://github.com/TessereHQ/tessere/commit/ec91e78e8560874652031c7bfcb2a94455d8b2ab) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@babel/core` to `^8.1.9`.

## 0.4.1

### Patch Changes

- [#483](https://github.com/TessereHQ/tessere/pull/483) [`1ffbf2e`](https://github.com/TessereHQ/tessere/commit/1ffbf2ec2d76a20f3cf41437dcdd1ca5279c9057) Thanks [@northern](https://github.com/northern)! - `validate` no longer warns that a JavaScript expression has no return statement when its body only throws, such as `{{ throw "x" }}`, or when each of its paths ends in a `throw`.

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - Expressions find Tessere's own helpers on `util.std`, in every distribution and every engine, also one that the distribution mounts no helpers on: `util.std.url.encode(text)` and `util.std.url.decode(text)` percent-encode a value for a URL and decode it, as `encodeURIComponent` and `decodeURIComponent` do, `util.std.url.query(object)` gives an encoded query string, without `undefined` and `null` values and with a key for each item of a list, and `util.std.base64.encode(text)` and `util.std.base64.decode(text)` give the Base64 of text and the text again. Malformed text fails the expression with a clear error. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#545](https://github.com/TessereHQ/tessere/pull/545) [`008d8ea`](https://github.com/TessereHQ/tessere/commit/008d8eab5a9484860cc8d5e470a56c7d6cecea67) Thanks [@northern](https://github.com/northern)! - Expressions can hash text and sign it with Tessere's own helpers, in every distribution and every engine: `util.std.hash.sha256(text)`, and `sha512`, `sha1` and `md5`, gives the digest of the text's UTF-8 bytes, and `util.std.hmac.sha256(key, text)`, and `sha512`, its HMAC with a key, such as a signature an API asks for. Both give lower-case hex, or Base64 with `"base64"` or `"base64url"` as their last argument. An HMAC's key is text, or bytes written in hex or Base64 when its last argument is `{ key: "hex" }`, `{ key: "base64" }` or `{ key: "base64url" }`, with `encoding` beside it, for a secret given in Base64, or a key that is another HMAC, as AWS SigV4 chains them: `util.std.hmac.sha256(util.std.hmac.sha256(k, a), b, { key: "hex" })`. A key or text that isn't a string, a key that isn't valid in its encoding, or another encoding or option, fails the expression with a clear error. `sha1` and `md5` are for systems that ask for them, not for security. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#549](https://github.com/TessereHQ/tessere/pull/549) [`7250068`](https://github.com/TessereHQ/tessere/commit/7250068a77ebddda3abc1a02ea3dc909ecb9bc5c) Thanks [@northern](https://github.com/northern)! - Expressions work with dates and times with Tessere's own helpers, in every distribution and every engine, so a distribution needs no date library of its own: `util.std.date` takes a date as ISO 8601 text, epoch milliseconds or a `Date`, such as a database's driver gives, and gives ISO text of the same kind, a plain date, a plain time, a plain date-time, an instant or a date-time in a time zone. It adds and subtracts durations, given as `P1D` or `{ days: 1 }`, across summer time, counts the whole units between two dates with `diff` and gives the duration with `between`, compares with `compare`, `isBefore`, `isAfter` and `isSame`, moves to the start or end of a unit, rounds and sets fields, converts between time zones and kinds, gives the parts of a date, such as its day of the week and ISO week, and epoch milliseconds, writes a date with the tokens of Day.js, as `util.std.date.format(time, "YYYY-MM-DD HH:mm", "Europe/Amsterdam")`, or for a locale with `formatLocale`. There is no current time. Text that isn't a date, such as `2026-02-30`, an unknown time zone, unit or token, and a value a function can't take fail the expression with a clear error; `isValid` asks first. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@babel/core` to `^8.1.8`.

## 0.4.0

### Minor Changes

- [#379](https://github.com/TessereHQ/tessere/pull/379) [`7bca3b4`](https://github.com/TessereHQ/tessere/commit/7bca3b454c802921fc6c69f49e51328802d5d704) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes services, workflows, expressions and tests that work.

### Patch Changes

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - The package's chapter for coding agents warns that `key in object` and `object[key]` also find inherited names such as `constructor`, and says how to look up a key that a client sent.

## 0.3.0

### Minor Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - **Breaking:** `util` holds only the helpers that the distribution mounts on the engine, given with `withUtil`, and an engine without any gives its expressions no `util`. A distribution that wants what `util` held mounts helpers of its own, as the Standard Distribution does: `lodash`, `jsonpath`, `date`, `base64` and `uuid`. An expression that calls a helper that isn't mounted is an error, which lists those that are, and one that can reach a helper marked `varies` is refused in a workflow's steps. `HELPER_NAMES` is gone: an engine's `names` gives the names it gives every expression.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
