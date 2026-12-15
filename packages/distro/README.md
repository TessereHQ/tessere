# @tessere/distro

The base of every Tessere distribution. It gives a distribution the `tessere` command, which is the same for all of them, and, in it, the `distro` commands, which set a distribution up and keep its `services.yaml` in step with its `package.json`, so that you choose the components it offers by installing them.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. A distribution is an npm package that depends on this package and on the components it offers, and provides the `tessere` command, under that name or one of its own; [Building a distribution](../../docs/distro.md) explains it in full. The Standard Distribution, [`@tessere/tessere`](../tessere), is one.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

A distribution depends on it as a dependency, not as a devDependency: its bin runs the `tessere` command, and a distribution's image installs no devDependencies. `tessere distro init` adds it; to add it by hand:

```bash
npm install @tessere/distro
```

Requires Node.js 24 or later.

## Usage

The `distro` commands are part of the `tessere` command of every distribution, so you set up a distribution with the command of any other, such as the Standard Distribution's, in a package of its own:

```bash
mkdir acme-tessere && cd acme-tessere
npm init -y
npm pkg set "name=@acme/tessere"
npx @tessere/tessere distro init
npm install
```

With the Standard Distribution installed globally, `tessere distro init` does the same. Afterwards, use the distribution's own command, such as `node bin/tessere.js distro update`, or `npx tessere`, which runs the package's own bin. Either way, the `distro` commands are those of the `@tessere/distro` that the distribution installs.

`init` adds the bare minimum to the package's dependencies, `@tessere/distro` and the components every script needs (`service`, `config`, `workflow`, `logger`, `sink-console`, `expression-javascript` and `test`), a bin named `tessere`, and writes `bin/tessere.js`, a `services.yaml` that wires them, and a `Dockerfile` that builds the distribution's image from its package. It never changes what is there already, with three exceptions:

- It changes the type `commonjs`, which `npm init` writes, to `module`, since the bin is an ES module. It refuses a package of that type that has `.js` files of its own, since the type decides how Node.js runs them.
- It moves `@tessere/distro` to the dependencies if it is a devDependency.
- It widens the range that `npm install` saves within major 0, such as `^0.6.0`, which admits 0.6.x only, to `>=0.6.0 <1.0.0`.

To give the distribution's command a name of its own, so that it can be installed beside the Standard Distribution, name its bin before you run `init`, which then writes that file, adds no `tessere`, and makes the command the entrypoint of the `Dockerfile`:

```bash
npm pkg set "bin.acme=bin/acme.js"
npx @tessere/tessere distro init
```

Then use that command: `node bin/acme.js distro update`. The rest of this README calls the command `tessere` whatever its name.

Then choose the components: install the ones the distribution offers, your own among them, uninstall the ones it doesn't, and bring `services.yaml` in step:

```bash
npm install @tessere/listener-http @tessere/connector-postgres
node bin/tessere.js distro update
npm install
```

`update` changes only what follows from the dependencies: the `components` it lists, `root` and `testRoot`, and the shared services that packages declare, such as an expression engine, which it adds with the package and removes without it. Everything else in `services.yaml`, such as where the system log goes, is yours to change, and `update` keeps it as you write it, comments included. It refuses a change that would leave the definition broken, such as removing the package of the default expression engine, and checks that the new definition loads before it writes it. In `package.json`, it widens the range `npm install` saves for a Tessere package within major 0, such as `^0.2.1`, to `>=0.2.1 <1.0.0`, so that the distribution gets every later release of the major; the last `npm install` brings `package-lock.json` in step with it. Commit `services.yaml`: it is part of the distribution's source.

In CI, check that the two are in step:

```bash
node bin/tessere.js distro check
```

It exits with 1, and lists what `update` would change, if they aren't, if a range of a Tessere package admits only one minor of major 0, or if the definition doesn't load.

| Command         | Does                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `distro init`   | Sets up a distribution in a package: its dependencies, its bin, `services.yaml` and `Dockerfile`         |
| `distro update` | Brings `services.yaml` in step with the dependencies in `package.json`                                   |
| `distro check`  | Fails if `services.yaml` isn't in step with `package.json`, a range admits one minor, or it doesn't load |

Each works on the folder `--dir` (`-d`) names, the working folder by default, whichever distribution's command runs it, and reads no `.env` file. Global options are `--quiet`, `--nocolor`, `--version` and `--help`.

Only `dependencies` count: a component that is a devDependency isn't wired, since a distribution's image installs no devDependencies, and `update` warns about it, as it does about `@tessere/distro` as a devDependency. `update` and `check` also warn about a component that leaves a type or an entry of its manifest without a `description`, which editors and `tessere export components --type` show to the authors of scripts.

## The tessere command

The bin that `init` writes runs the `tessere` command of this package with the distribution. Its help calls the command by the bin's name:

```js
#!/usr/bin/env node
// The tessere command of this distribution: @tessere/distro's, given this
// package, its name and version, and the services.yaml beside it.
import { fileURLToPath } from 'node:url';
import { main, readDistribution } from '@tessere/distro';

process.exitCode = await main(readDistribution(fileURLToPath(new URL('..', import.meta.url))));
```

`main` parses the command line and runs the command, and resolves with the exit code:

| Command             | Does                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `validate`          | Checks a script and reports its problems                                                           |
| `run`               | Starts the service a script describes, or runs the app it describes once                           |
| `debug`             | Runs a script as `run` does, for a debugger to attach to                                           |
| `bundle`            | Writes a script as one file, with its imports and files included                                   |
| `test`              | Runs the tests of a path                                                                           |
| `export components` | Lists the types that scripts can use in the distribution, or shows one of them                     |
| `export skills`     | Writes a skill from which a coding agent learns to write the distribution's scripts, or updates it |

`export` is a group of commands: `tessere export` lists its two.

`tessere export skills --target .claude/skills/tessere` writes the skill in the [Agent Skills](https://agentskills.io) format to that folder: what is the same for every distribution, what the distribution's own blocks and helpers are, and the chapters of its packages. Run it again after an update of the distribution. It replaces only what it wrote there itself. A component gives a chapter, and so does the distribution's own package, by naming a Markdown file in its `package.json`, as `"tessere": { "skill": "skill/chapter.markdown" }`; [the manifest SPEC](../system/manifest/SPEC.md#1-component-manifests) says how it is written.

`tessere --version` prints the distribution's name and version, and the system log names them when a service starts. The name is the package's, unless the distribution's `services.yaml` gives one to show, such as `name: Acme Distribution`, which `tessere --version`, the help and `tessere export components` show instead. The command runs scripts on the runtime engine of [`@tessere/runtime`](../runtime), which you can use directly to run scripts from your own code. [Building a distribution](../../docs/distro.md) has the whole package, and its image.

## License

[Apache-2.0](LICENSE)
