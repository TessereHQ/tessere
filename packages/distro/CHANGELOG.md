# @tessere/distro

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
