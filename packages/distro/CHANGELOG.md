# @tessere/distro

## 0.9.1

### Patch Changes

- [#611](https://github.com/TessereHQ/tessere/pull/611) [`57861c2`](https://github.com/TessereHQ/tessere/commit/57861c2585016d8d4a89b38b2f3d3c902ca9db42) Thanks [@northern](https://github.com/northern)! - The `Dockerfile` that `tessere distro init` writes leaves npm, whose own packages have known vulnerabilities, corepack and yarn out of the image. `init` keeps a `Dockerfile` that is there, so add the `RUN rm -rf` of its last stage to one you have.

## 0.9.0

### Minor Changes

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - The agent skill that `tessere export skills` writes documents `Telemetry`, the block of Tessere's whose values go on a block's span as `tessere.telemetry.<name>`, beside `Config` and a listener's session, and says that every span of a run carries the session's values without naming them.

## 0.8.0

### Minor Changes

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - **Breaking:** A distribution's `services.yaml` can no longer mount a `util` helper named `std`, which is Tessere's own: the service definition doesn't load, and `tessere distro check` refuses it. Give such a helper another name. Every expression engine that takes helpers now has `util`, also one the distribution mounts nothing on, so an expression there can no longer declare a variable named `util` of its own.

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - Expressions find Tessere's own helpers on `util.std`, in every distribution and every engine, also one that the distribution mounts no helpers on: `util.std.url.encode(text)` and `util.std.url.decode(text)` percent-encode a value for a URL and decode it, as `encodeURIComponent` and `decodeURIComponent` do, `util.std.url.query(object)` gives an encoded query string, without `undefined` and `null` values and with a key for each item of a list, and `util.std.base64.encode(text)` and `util.std.base64.decode(text)` give the Base64 of text and the text again. Malformed text fails the expression with a clear error. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#545](https://github.com/TessereHQ/tessere/pull/545) [`008d8ea`](https://github.com/TessereHQ/tessere/commit/008d8eab5a9484860cc8d5e470a56c7d6cecea67) Thanks [@northern](https://github.com/northern)! - Expressions can hash text and sign it with Tessere's own helpers, in every distribution and every engine: `util.std.hash.sha256(text)`, and `sha512`, `sha1` and `md5`, gives the digest of the text's UTF-8 bytes, and `util.std.hmac.sha256(key, text)`, and `sha512`, its HMAC with a key, such as a signature an API asks for. Both give lower-case hex, or Base64 with `"base64"` or `"base64url"` as their last argument. An HMAC's key is text, or bytes written in hex or Base64 when its last argument is `{ key: "hex" }`, `{ key: "base64" }` or `{ key: "base64url" }`, with `encoding` beside it, for a secret given in Base64, or a key that is another HMAC, as AWS SigV4 chains them: `util.std.hmac.sha256(util.std.hmac.sha256(k, a), b, { key: "hex" })`. A key or text that isn't a string, a key that isn't valid in its encoding, or another encoding or option, fails the expression with a clear error. `sha1` and `md5` are for systems that ask for them, not for security. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#549](https://github.com/TessereHQ/tessere/pull/549) [`7250068`](https://github.com/TessereHQ/tessere/commit/7250068a77ebddda3abc1a02ea3dc909ecb9bc5c) Thanks [@northern](https://github.com/northern)! - Expressions work with dates and times with Tessere's own helpers, in every distribution and every engine, so a distribution needs no date library of its own: `util.std.date` takes a date as ISO 8601 text, epoch milliseconds or a `Date`, such as a database's driver gives, and gives ISO text of the same kind, a plain date, a plain time, a plain date-time, an instant or a date-time in a time zone. It adds and subtracts durations, given as `P1D` or `{ days: 1 }`, across summer time, counts the whole units between two dates with `diff` and gives the duration with `between`, compares with `compare`, `isBefore`, `isAfter` and `isSame`, moves to the start or end of a unit, rounds and sets fields, converts between time zones and kinds, gives the parts of a date, such as its day of the week and ISO week, and epoch milliseconds, writes a date with the tokens of Day.js, as `util.std.date.format(time, "YYYY-MM-DD HH:mm", "Europe/Amsterdam")`, or for a locale with `formatLocale`. There is no current time. Text that isn't a date, such as `2026-02-30`, an unknown time zone, unit or token, and a value a function can't take fail the expression with a clear error; `isValid` asks first. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

- [#471](https://github.com/TessereHQ/tessere/pull/471) [`b49fad1`](https://github.com/TessereHQ/tessere/commit/b49fad14dbbfe7347abdb40be877592f54800c5e) Thanks [@northern](https://github.com/northern)! - **Breaking:** The commands of a distribution's maintainer are now part of the `tessere` command of every distribution: `tessere distro init`, `tessere distro update` and `tessere distro check`, with `--dir` as before, and the `tessere-distro` command is gone. Set a distribution up with `npx @tessere/tessere distro init`, with no need to install `@tessere/distro` first, and keep it in step with its own command, such as `node bin/tessere.js distro update`.

### Patch Changes

- [#482](https://github.com/TessereHQ/tessere/pull/482) [`7e8b9a8`](https://github.com/TessereHQ/tessere/commit/7e8b9a8ed5d3dad081fe719882f8d24af5560166) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` prints the `**` of code in a type's documentation, such as the glob `inbox/**/*.csv`, instead of dropping them or taking them for bold.

- [#473](https://github.com/TessereHQ/tessere/pull/473) [`03f82da`](https://github.com/TessereHQ/tessere/commit/03f82da29ec1ed5bd5819a8d2dae264de8c4f5af) Thanks [@northern](https://github.com/northern)! - `tessere distro init` refuses a `package.json` without a name or a version, which the distribution's command needs to run, and says how to set them, instead of setting up a distribution that can't start.

## 0.7.0

### Minor Changes

- [#377](https://github.com/TessereHQ/tessere/pull/377) [`fd6c006`](https://github.com/TessereHQ/tessere/commit/fd6c0066a98c42d03b916144a6311fb71101d5d0) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` shows what a connector's `options` take and what its step stores, such as with `--type HttpConnector`, and the event a test gives a listener, or a command of an app, and its reply.

- [#377](https://github.com/TessereHQ/tessere/pull/377) [`fd6c006`](https://github.com/TessereHQ/tessere/commit/fd6c0066a98c42d03b916144a6311fb71101d5d0) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` shows a type nested in another by its path, such as `--type HttpListener.Handler`, and says which other types have the name it is given.

- [#385](https://github.com/TessereHQ/tessere/pull/385) [`a6593bd`](https://github.com/TessereHQ/tessere/commit/a6593bd1a5f2e6659481caddf44997cece7a9c79) Thanks [@northern](https://github.com/northern)! - A distribution can have a command of its own name: name its bin before `tessere-distro init`, as `npm pkg set "bin.acme=bin/acme.js"`, and `init` writes that file and a `Dockerfile` that starts `acme`, and adds no `tessere` beside it. A bin given as a path is no longer refused.

- [#470](https://github.com/TessereHQ/tessere/pull/470) [`06419cc`](https://github.com/TessereHQ/tessere/commit/06419cc030e78a96ff42a2c3d2bbf0b0467657bf) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere components` is now `tessere export components`, with the same options, `--type` and `--json`, and so for every distribution's command, such as `tessere-cli export components`: change the scripts and the CI jobs that call `components`, which is now an unknown command. `tessere export` lists the commands that export the distribution.

- [#379](https://github.com/TessereHQ/tessere/pull/379) [`7bca3b4`](https://github.com/TessereHQ/tessere/commit/7bca3b454c802921fc6c69f49e51328802d5d704) Thanks [@northern](https://github.com/northern)! - `tessere export skills --target .claude/skills/tessere` writes a skill from which a coding agent, such as Claude Code, learns to write scripts for the distribution: the language, the distribution's own blocks and helpers, and the chapters that its component packages have. Run it again after an update, and it replaces what it wrote before and keeps what you added.

### Patch Changes

- [#385](https://github.com/TessereHQ/tessere/pull/385) [`a6593bd`](https://github.com/TessereHQ/tessere/commit/a6593bd1a5f2e6659481caddf44997cece7a9c79) Thanks [@northern](https://github.com/northern)! - `tessere-distro init` works on the package that `npm init -y` writes, whose type is `commonjs`: it changes the type to `module`, and says so, instead of refusing. It still refuses a `commonjs` package that has `.js` files of its own, and names the first.

## 0.6.0

### Minor Changes

- [#343](https://github.com/TessereHQ/tessere/pull/343) [`119ec12`](https://github.com/TessereHQ/tessere/commit/119ec12894b3a990585951b9a47f9052dfecd2bc) Thanks [@northern](https://github.com/northern)! - `tessere run` and `tessere debug` run a command-line app once, with the command line after `--`, and exit with its exit code. The command's help names it after the distribution's bin, such as `tessere-cli`, and `tessere-distro update` sets the root to `App` for a distribution that depends on `@tessere/app` and not on `@tessere/service`.

## 0.5.0

### Minor Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere-distro init` writes `root: Service`, and depends on `@tessere/service` in place of `@tessere/project`. A distribution that wires `@tessere/project` replaces it with `@tessere/service` in its `package.json`, writes `root: Service` in its `services.yaml`, and runs `tessere-distro update`.

## 0.4.0

### Minor Changes

- [#310](https://github.com/TessereHQ/tessere/pull/310) [`8278e2a`](https://github.com/TessereHQ/tessere/commit/8278e2a0de791e3224f0cb7dcd022ba6376a6b04) Thanks [@northern](https://github.com/northern)! - A distribution can give itself a name to show people, as `name` in its `services.yaml`, such as `name: Acme Distribution`. Its `tessere` command shows it in place of the package's name in its help, with `--version` and in `tessere components`.

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - `tessere-distro init` mounts one helper on the JavaScript engine in `services.yaml`, `util.uuid()`, from Node.js and marked as varying, with comments on how to mount your own, from Node.js, a package or a file of the distribution's. `update` refuses to add a service whose arguments need one the distribution doesn't have, such as the CoffeeScript engine without the JavaScript engine, and says which.

## 0.3.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.

## 0.2.0

### Minor Changes

- [#299](https://github.com/TessereHQ/tessere/pull/299) [`188e444`](https://github.com/TessereHQ/tessere/commit/188e44435afe2d8c761cc1d8dd319ff49774511a) Thanks [@northern](https://github.com/northern)! - `tessere-distro init` and `update` widen the range `npm install` saves for a Tessere package within major 0, such as `^0.3.1`, which admits 0.3.x only, to `>=0.3.1 <1.0.0`, so that a distribution gets every later release of the major; `check` fails on such a range.
