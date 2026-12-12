# @tessere/distro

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
