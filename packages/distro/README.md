# @tessere/distro

The tool for building a Tessere distribution: `tessere-distro` sets one up, and keeps its `services.yaml` in step with its `package.json`, so that you choose the components it offers by installing them.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. A distribution is an npm package that depends on [`@tessere/framework`](../framework) and on the components it offers, and provides the `tessere` command; [Building a distribution](../../docs/distro.md) explains it in full.

## Installation

Install it as a devDependency of the distribution, so that it isn't part of the distribution's image:

```bash
npm install --save-dev @tessere/distro
```

Requires Node.js 24 or later.

## Usage

Set up a distribution in a package of its own:

```bash
mkdir acme-tessere && cd acme-tessere
npm init -y
npm install --save-dev @tessere/distro
npx tessere-distro init
npm install
```

`init` adds the bare minimum to the package's dependencies, `@tessere/framework` and the components every script needs (`project`, `config`, `workflow`, `logger`, `sink-console`, `expression-javascript` and `test`), a bin named `tessere`, and writes `bin/tessere.js`, a `services.yaml` that wires them, and a `Dockerfile` that builds the distribution's image from its package. It never changes what is there already.

Then choose the components: install the ones the distribution offers, uninstall the ones it doesn't, and bring `services.yaml` in step:

```bash
npm install @tessere/listener-http @tessere/connector-postgres @acme/connector-mainframe
npx tessere-distro update
```

`update` changes only what follows from the dependencies: the `components` it lists, `root` and `testRoot`, and the shared services that packages declare, such as an expression engine, which it adds with the package and removes without it. Everything else in `services.yaml`, such as where the system log goes, is yours to change, and `update` keeps it as you write it, comments included. It refuses a change that would leave the definition broken, such as removing the package of the default expression engine, and checks that the new definition loads before it writes it. Commit `services.yaml`: it is part of the distribution's source.

In CI, check that the two are in step:

```bash
npx tessere-distro check
```

It exits with 1, and lists what `update` would change, if they aren't, or if the definition doesn't load.

| Command  | Does                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------ |
| `init`   | Sets up a distribution in a package: its dependencies, its bin, `services.yaml` and `Dockerfile` |
| `update` | Brings `services.yaml` in step with the dependencies in `package.json`                           |
| `check`  | Fails if `services.yaml` isn't in step with `package.json`, or doesn't load                      |

Each works on the folder `--dir` names, the working folder by default. Global options are `--quiet`, `--nocolor`, `--version` and `--help`.

Only `dependencies` count: a component that is a devDependency isn't wired, since a distribution's image installs no devDependencies, and `update` warns about it.

## License

[GPL-3.0-only](LICENSE)
