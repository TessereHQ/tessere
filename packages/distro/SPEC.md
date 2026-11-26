# @tessere/distro specification

This document specifies `@tessere/distro`, the tool for building distributions. It is part of the Tessere specification: read [section 5.4 of the top-level SPEC.md](../../SPEC.md#54-distributions) first, which explains what a distribution is, and [the Core SPEC, section 8](../core/SPEC.md#8-service-definition), which specifies the service definition. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

## 1. Purpose

A distribution chooses its components twice: as dependencies in its `package.json`, which decide what is installed with it, and in its service definition, `services.yaml`, which decides what scripts can use (DIST-001). The two must agree, since the service locator resolves each package the definition names from the distribution's folder. `@tessere/distro` makes `package.json` the place where the choice is made: its `tessere-distro` command sets a distribution up, and brings the parts of `services.yaml` that follow from the dependencies in step with them. A distribution's maintainer installs it as a devDependency, so that it isn't part of the distribution's image, and runs it apart from the distribution's own `tessere` command, which DSL authors use.

`@tessere/distro` depends on the framework, which it loads a definition with. Nothing depends on it, except distributions, as a devDependency.

## 2. Setting a distribution up

- **DIST-008** (MUST) `tessere-distro init` MUST set up a distribution in a folder that holds a `package.json`, without changing anything that is there: a dependency, a field or a file that exists is kept. It MUST add:
  - to `dependencies`, the bare minimum: `@tessere/framework`, `@tessere/project`, `@tessere/config`, `@tessere/workflow`, `@tessere/logger`, `@tessere/sink-console`, `@tessere/expression-javascript` and `@tessere/test`, each with a range of the tool's own version (VER-004, VER-008), and `@tessere/distro` to `devDependencies`;
  - `"type": "module"`, a bin named `tessere`, `./bin/tessere.js`, `files` that include `bin` and `services.yaml`, and `engines.node`;
  - the files `bin/tessere.js`, which runs the framework's `tessere` command with the distribution that `readDistribution` reads from the package (RT-014); `services.yaml`, which wires the bare minimum, with the system log on stdout (RT-016); and the `Dockerfile` of the Standard Distribution, which has nothing particular to it (RT-001).

  It MUST refuse a folder without a `package.json`, a package of type `commonjs`, and a bin given as a path.

## 3. Keeping services.yaml in step

`tessere-distro update` reads the distribution's `dependencies`, not its devDependencies, resolves each from its folder, and reads the manifest of each that is a Tessere package: one whose `package.json` names `tessere.manifest` (CORE-016). Then it brings these parts of `services.yaml` in step:

- `components` lists every Tessere package whose manifest declares at least one type. Entries that are there keep their place and their form, such as `{ package, exclude }`; a new one comes after them, in the order of `package.json`; one whose package is no longer a dependency is removed.
- `root` is set to `Project` if it is missing and a component provides it. A `root` no component provides is an error. `testRoot` is set to `TestSuite` if it is missing and a component provides it, and removed when none does.
- A shared service that a dependency declares in its manifest (CORE-044) and that `services` doesn't have is added, as `<package>#<export>` with its `args` and `scope`. If it is an expression engine, it is registered under its indicator, unless another engine has it, and becomes the default if there is none; if it is a subscriber, it is added to `events.subscribers`. A service that is there is never changed.
- A shared service whose `class` names a package that is no longer a dependency is removed, with its entries in `expressions.engines` and `events.subscribers`.

Everything else in the file is the maintainer's, and kept as it is written, comments included.

- **DIST-009** (MUST) `tessere-distro update` MUST bring the parts of a distribution's `services.yaml` listed above in step with its `dependencies`, and MUST keep the rest of the file as it is written. It MUST NOT write a definition that would refer to a removed service, remove the default expression engine, have no shared service named `Logger`, which the runtime engine writes the system log through, or that doesn't load in the service locator, and MUST say why. It MUST refuse when a dependency isn't installed. It MUST NOT rewrite a definition that is in step, and SHOULD warn about a Tessere component that is a devDependency, which isn't wired.
- **DIST-010** (MUST) `tessere-distro check` MUST fail when `update` would change the definition, listing the changes, or when the definition doesn't load, without changing anything, so that CI can check a distribution.

## Status

`init`, `update` and `check` are implemented, in [src/Distro.ts](src/Distro.ts), with the command in [src/Cli.ts](src/Cli.ts). The expression engines declare their shared services in their manifests (CORE-044); no other package declares one yet, so the logger and the system log's sink are the ones `init` writes. The Standard Distribution has `@tessere/distro` as a devDependency, as every distribution does, and the `distributions` step of `npm run lint` runs `check` on it. Not yet done: declarations for the system log's sinks and the logger, so that `update` can wire them too, and creating a distribution without a `package.json`.
