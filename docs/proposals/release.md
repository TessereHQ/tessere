# Proposal: releasing Tessere's packages

Status: draft, 2026-11-28; revised 2026-12-08.

This proposal describes how Tessere is versioned and released: its npm packages, the Standard Distribution with its image, and the VS Code extension. It covers which registry the packages are published to; how the version of each package moves; when a change bumps the major, minor or patch number; how a pull request that changes several packages declares what it changes in each; and how the Standard Distribution and the extension, which are made of other packages, follow them. It resolves [OQ-15, versioning minor versions](../../SPEC.md#oq-15-versioning-minor-versions).

It is written for the people who review changes to the [specification](../../SPEC.md), and for the maintainers who will run releases. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted.

The revision of 2026-12-08 makes two changes to the first draft. Each package now has a version of its own within the major, where the first draft released every package in step at one version. And major 0 bumps its numbers as every major does, where VER-008 has the minor play the role of the major before 1.0. Section 14 says why.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [The registry](#3-the-registry)
4. [One major, versions of their own](#4-one-major-versions-of-their-own)
5. [Which number to bump](#5-which-number-to-bump)
6. [From a pull request to a release](#6-from-a-pull-request-to-a-release)
7. [Agents keep the changesets](#7-agents-keep-the-changesets)
8. [The Standard Distribution and its image](#8-the-standard-distribution-and-its-image)
9. [The VS Code extension](#9-the-vs-code-extension)
10. [Packages that aren't ready](#10-packages-that-arent-ready)
11. [Released versions never change](#11-released-versions-never-change)
12. [Changes to the repository](#12-changes-to-the-repository)
13. [The first release](#13-the-first-release)
14. [Alternatives considered](#14-alternatives-considered)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

- **npm, not GitHub Packages.** The packages are published to the public npm registry, under the `@tessere` scope, which the `tessere` npm organization owns. CI publishes them, through npm's trusted publishing, so no npm token is stored anywhere, and every package carries a provenance attestation that ties it to the commit and the workflow run that built it.
- **A version of its own for each package, within one major.** Every package shares the major version (VER-001), and moves its minor and patch numbers only when it changes. A release of one package doesn't release the packages that depend on it. This resolves OQ-15.
- **A feature bumps the minor, anything else the patch.** A release bumps a package once, however many changes it gathers: ten fixes make one patch. Major 0 follows the same rules, with one difference: it promises no compatibility, so a breaking change goes out as a minor, marked as breaking. From 1.0, a breaking change is a new major of every package, and how compatibility within a major is guaranteed is a question of its own, [#284](https://github.com/TessereHQ/tessere/issues/284).
- **Changesets.** A pull request names, in a changeset file, each package it changes, the level of the change in it, and the line for its changelog. Its author is responsible for it. Agents keep it current as they work, and a skill lets anyone have an agent classify a branch's changes. A bot gathers the pending changesets into one "Version Packages" pull request, and merging that pull request releases.
- **The Standard Distribution and the extension follow what they ship.** When a package they contain is released, they are released too, at the highest level among them. The Standard Distribution's version is the one users quote: "Tessere 0.4.2" is `@tessere/tessere@0.4.2` and the image `ghcr.io/tesserehq/tessere:0.4.2`, and installing it installs exactly the versions it was released with.
- **Fix forward.** A published version can never be changed or reused. A faulty release is followed by a fixed one and deprecated, never unpublished.
- **The image's `:latest` becomes the latest release.** Builds of `main` are tagged `:main` and `:sha-<commit>`, and releases are tagged with the Standard Distribution's version.
- **Placeholders stay unpublished.** The 3 placeholder components stay private until they have an implementation.

## 2. Where things stand

- **Packages.** The repository has 59 workspaces that aren't private, every one at version `0.1.0`. Two more workspaces are private and are never published to npm: `packages/qa`, and `packages/vscode`, the VS Code extension, which is packaged as a `.vsix`. Nothing is on the npm registry yet. The `tessere` npm organization exists. 56 `package.json` files declare their dependencies on other `@tessere` packages as `^0`.
- **Publishing.** `npm run publish:packages` ([scripts/package.mjs](../../scripts/package.mjs)) cleans and builds the packages, then runs `npm publish` for each workspace with `--ignore-scripts`. It is run by hand, with a maintainer's credentials. If any version it publishes already exists on the registry, it stops there.
- **The image.** The `publish-image` job of [the CI workflow](../../.github/workflows/ci.yml) pushes `ghcr.io/tesserehq/tessere:latest` and `:sha-<commit>` from each push to `main`. No image of a released version exists yet ([RT-001](../../SPEC.md#52-docker-image) says it SHOULD).
- **New distributions.** `tessere-distro init` adds the bare minimum of packages to a new distribution, each with the range `^<the tool's own version>` ([DIST-008](../../packages/distro/SPEC.md), [Distro.ts](../../packages/distro/src/Distro.ts)).
- **The rules.** [Section 1.7 of the specification](../../SPEC.md#17-versioning), VER-001 to VER-008, says:
  - all packages share a major version, and a new major is released for all of them at once;
  - packages within a major are compatible with one another;
  - within a major, packages release their minor and patch versions independently;
  - before 1.0, the minor number plays the role of the major (VER-008).

  OQ-15 asks whether minor versions should move together too. [CONTRIBUTING](../../CONTRIBUTING.md#planned-setup-work) plans to use Changesets for releases.

- **1.0.** Decided on 2026-12-03 ([#90](https://github.com/TessereHQ/tessere/issues/90)): the major moves to 1 when the issues of the [v1.0 milestone](https://github.com/TessereHQ/tessere/milestone/1) are done, which also sets the date for NFR-001.

## 3. The registry

The packages are published to the public npm registry, `registry.npmjs.org`.

GitHub Packages also hosts npm packages, but it doesn't suit an open-source tool:

- **Installing needs a token.** Its npm registry needs an access token, a personal access token (classic), to install a package, including a public one. `npm install -g @tessere/tessere` would fail for anyone who hadn't created a token and set up an `.npmrc`. The same goes for `npm install` in a custom distribution's project, and for the image build.
- **The scope must be the owner.** A package's scope must be the name of the account or organization that owns the repository, so the packages would have to become `@tesserehq/*`.

npm has none of these limits, and adds:

- **Trusted publishing.** A GitHub Actions workflow publishes with a short-lived token that it gets through OIDC. No npm token is stored in the repository's secrets, or anywhere else. The package's settings name the repository, the workflow and the environment that may publish it.
- **Provenance.** Each version published this way carries an attestation that links its tarball to the commit and the workflow run that built it. npmjs.com shows it, and `npm audit signatures` checks it.
- **The scope is ours.** Only members of the `tessere` organization can publish under `@tessere`.

GitHub's container registry stays the home of the image. A private registry for commercial components, as the [licensing model](../../SPEC.md#oq-6-licensing-model) mentions, is a separate matter that this proposal doesn't affect.

## 4. One major, versions of their own

Every Tessere package shares the major version: Core, the runtime, `framework`, `distro`, every component, the Standard Distribution and the VS Code extension (VER-001). Within the major, each moves its minor and patch numbers on its own, when it changes, as VER-002 already allows. OQ-15's other option, every package at one version released in step, was this proposal's first draft. Section 14 says why it gave way.

- **A package is released when it changes.** A pull request that changes what a package publishes declares the change (section 6), and the next release releases the package. A package that didn't change isn't released, so its version says when it last changed, and how.
- **Dependents don't follow.** A release of a package doesn't release the packages that depend on it: their ranges already admit the new version, and npm installs it. A package raises its range on another only when it needs something the other added, and that is a change of its own, declared like any other (VER-002).
- **Two packages follow what they contain.** The Standard Distribution (section 8) and the VS Code extension (section 9) are made of other packages, and are released whenever one of those is.

**Ranges between packages.** A range on another Tessere package admits every later version within the same major (VER-004). From 1.0 that is the caret: `^1.4.0` admits everything from `1.4.0` up to `2.0.0`. Within major 0 the caret doesn't do that: npm reads `^0.4.0` as `>=0.4.0 <0.5.0`, one minor only. So within major 0, a range is `^0`, which is `>=0.0.0 <1.0.0`, as the packages have today, or `>=0.4.0 <1.0.0` when a package needs `0.4.0` at least. When a dependent is released together with its dependency, Changesets may rewrite its range; the version step (section 6) keeps the ranges of major 0 in these forms.

**New distributions.** `tessere-distro init` writes `^<the tool's own version>` for every package it adds. Once packages have versions of their own, that range can name a version that another package never released: `init` from `@tessere/distro@0.3.1` would write `@tessere/project@^0.3.1` while `project` is at `0.2.0`, and the new distribution would fail to install. So `init` writes the range of the major instead, `^0` now and `^1` from 1.0, and npm installs the latest release of each package within it. The distribution's lockfile then keeps those versions.

## 5. Which number to bump

Semantic versioning needs to know what the public surface is, because a change is breaking only when it changes something on that surface. For Tessere, the surface is everything a script, a distribution or a component written for an earlier release relies on:

- **The script language:** its syntax, the step types, the expression engines and their builtins, and the types and settings that components' manifests declare. From 1.0, a script that validates against a release SHOULD validate and behave the same on later releases of its major (NFR-010).
- **Each package's API:** what its `exports` give, and the types it publishes, the Core interfaces above all.
- **The file formats:** component manifests (`manifest.yaml`) and service wiring (`services.yaml`).
- **The commands:** the commands, options, exit codes and environment variables of `tessere` and `tessere-distro`, and output meant for programs.
- **What a running service emits:** the fields of log records and the data of events, which operators' dashboards and alerts read.
- **Where it runs:** the Node.js versions in `engines`, and the platforms of the image.

What isn't exported or documented is not on the surface: modules reached by a path into `dist/`, the wording of messages meant for people, the layout of the repository, and the tests.

| Change                                                                                                                                                                                                                                                                                                                           | From 1.0                                     | Within major 0                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------ |
| **Breaking.** Removes, renames or changes the meaning of anything on the surface. For example: a script that validated no longer validates, or behaves differently; a setting becomes required; a default changes; a Core interface that components implement gains a method; `engines.node` rises; an image platform is dropped | major, of every package (VER-003): `x+1.0.0` | minor, `0.y+1.0`, marked as breaking |
| **Feature.** Adds to the surface without changing what is there. For example: a component, a step type, an optional setting, an export, a command or option, an expression builtin; or deprecating something that keeps working                                                                                                  | minor                                        | minor                                |
| **Fix.** Makes behavior match the specification and the docs, without changing the surface. For example: a bug fix, faster code, an internal refactoring, or an update of a third-party dependency that changes nothing on the surface                                                                                           | patch                                        | patch                                |
| **No release.** Tests, `examples/`, `docs/`, CI, `scripts/`, `packages/qa`                                                                                                                                                                                                                                                       | —                                            | —                                    |

**One bump per release.** A package's release takes the highest level among the changes it gathers since its last release. `1.2.3` with two fixes becomes `1.2.4`, and with ten fixes too; with a feature as well, it becomes `1.3.0`. The changelog lists every change.

**Major 0.** Major 0 bumps the same numbers for the same changes as any other major. What sets it apart is that it promises no compatibility: a minor release within major 0 may break something, and a script, a distribution or a component written for an earlier `0.y` may need changing. A breaking change still never goes out as a patch, and its changelog entry starts with **Breaking:**, so that users see what they have to change.

**A new major** moves every package to `x+1.0.0` at once, in one release (VER-001, VER-003). The 1.0 release is the first. The `changesets` lint step (section 6) refuses `major` in a changeset, except while a major is being prepared. How a major is prepared is open (section 15).

**Guaranteeing compatibility.** From 1.0, a minor or patch release MUST NOT break anything on the surface (VER-003). Today only the author and the reviewers of a change make sure of that. How to make sure with checks rather than with care is [#284](https://github.com/TessereHQ/tessere/issues/284), a requirement of 1.0.

Some changes need a closer look:

- **Stricter validation.** When a fix makes validation reject scripts it used to accept, it breaks those scripts, even if the specification never allowed them. From 1.0, it is released as a warning, at `tessere validate` and at start-up, in a feature or a fix release. It becomes an error only in the next major. Within major 0 it may become an error in a minor release, marked as breaking, though a warning first is kinder where it costs little.
- **Core interfaces.** A new method on an interface that components implement, such as `IListener` or `IConnector`, is breaking, because a component written for the earlier release no longer implements it. From 1.0 it waits for the next major. Within major 0 it is a minor of Core, marked as breaking, released together with the components that implement the method. A new method on an interface that only Tessere implements and components call, such as `IServiceLocator`, is a feature. An optional method is a feature either way.
- **Third-party dependencies.** A new major of a dependency, such as the `mongodb` driver, is breaking if it changes what users see, such as the database servers it supports or settings that pass through to it. Otherwise it is a fix.
- **Deprecation.** Deprecating something is a feature: the thing keeps working until the next major, and `tessere validate` and start-up warn about it.

## 6. From a pull request to a release

```
pull request + changesets ──merge──▶ main ──▶ Version Packages PR, updated
                                                   │
                                                 merge
                                                   ▼
                          main ──▶ npm, tags, GitHub release, image, Marketplace
```

### Changesets

A changeset is a Markdown file in `.changeset/`. Its front matter names each package the change affects, with the level of the change in that package, and its text is the entry for their changelogs. `npm run changeset` asks for both and writes the file. It can also be written by hand.

A pull request that lets the HTTP listener stream a response, and fixes how the HTTP connector reports a read timeout, adds two changesets, since each change deserves its own line in its own changelog:

```md
---
'@tessere/listener-http': minor
---

A response can be streamed, with `stream`.
```

```md
---
'@tessere/connector-http': patch
---

A read timeout is reported as a timeout, not as a closed connection.
```

One changeset can name several packages when the same line suits all of them. A changeset says `minor` for a feature, and for a breaking change within major 0, and `patch` for anything else (section 5).

**Who writes them.** The pull request's author is responsible for its changesets, as for its tests and docs: the level of the change in each package, and the text. Agents keep them current as they work, and a skill lets anyone have an agent classify a branch's changes (section 7). Reviewers check the levels and the text together with the code.

**What needs a changeset.** Any change to what a package publishes: its `src/` (apart from tests), `manifest.yaml`, `package.json`, `README.md` or `bin/`. Changes that publish nothing don't need one: tests, examples, docs, CI, the scripts and `packages/qa`. A change to published files that shouldn't release, such as a comment, or an update of `devDependencies` alone, adds an empty changeset (`npm run changeset -- --empty`).

**Dependabot.** Dependabot can't write changesets. A workflow adds one to each of its pull requests, with the release bot's token (section 12): `patch` for each package whose `dependencies` it updates, or an empty one when it updates only `devDependencies`. When a new major of a dependency changes what users see (section 5), a maintainer raises the level before merging.

There are two checks:

- **A lint step, `changesets`,** run by `npm run lint`, and so by the pre-commit hook and CI. It refuses a changeset that names an unknown package, or a private one other than the extension (section 9), or a level other than `patch` or `minor`, and `major` while no major is being prepared.
- **`npm run changeset:check`,** run by CI on pull requests, and by the skill of section 7. It compares the branch with the commit where it left `main`, and refuses a pull request that changes the published files of a package without a changeset that names it, unless the pull request adds an empty one. The pre-commit hook doesn't run it, so that the first commits of a piece of work aren't held up.

### The Version Packages pull request

On each push to `main` that leaves changesets pending, a bot ([changesets/action](https://github.com/changesets/action)) opens a pull request titled "chore(release): version packages", or updates the one already open. It runs `npm run version:packages`, which:

1. adds a changeset for the Standard Distribution and one for the extension, each at the highest level among the pending changesets of the packages it contains (sections 8 and 9);
2. runs `changeset version`, which gives each package that a changeset names its next version, one bump at the highest level, adds the entries to its `CHANGELOG.md`, and deletes the changeset files;
3. keeps the ranges of major 0 in their forms (section 4);
4. refreshes the lockfile with the npm of `packageManager`, and formats the changed files.

Changesets is configured without `fixed` or `linked` groups, so each package keeps its own version. A package that depends on a released one isn't released for that alone: Changesets adds a dependent to a release only when the new version leaves the dependent's range, which a release within the major never does.

Its diff is the whole release. When more pull requests are merged, the bot updates it.

### Releasing

Merging the Version Packages pull request releases. CI runs its checks on the merge, as on any push to `main`. When they pass, the release job finds no pending changesets, and packages whose version is not yet published, or not yet tagged. It then:

1. publishes each of them at its new version, dependencies first, and the Standard Distribution with its shrinkwrap (section 8);
2. tags the commit for each package it releases, as `@tessere/<name>@<version>`, and as `vscode@<version>` for the extension;
3. creates one GitHub release, on the Standard Distribution's tag and titled "Tessere `<version>`", whose notes gather the new section of the changelog of each package released with it. A release without the Standard Distribution, which only a change to a package it doesn't ship can bring about, gets a GitHub release on each package's tag instead;
4. lets the image job push the image with the release's tags (section 8), and the Marketplace job publish the extension (section 9).

Nothing else publishes. A maintainer chooses when to release by choosing when to merge the Version Packages pull request.

## 7. Agents keep the changesets

Most changes to Tessere are made by an agent working on a ticket. Classifying a change, package by package, against the surface of section 5 is work that an agent does well, since it reads the changes of each package and the rules together. So agents keep the changesets current, and the author stays responsible for them.

**A rule in AGENTS.md.** [AGENTS.md](../../AGENTS.md), which Claude Code and Codex both read, gains a rule along these lines:

> When a change alters what a package publishes, keep the branch's changesets current as the work goes: one entry for each package it changes, at the level that the rules in CONTRIBUTING give, with a line for the users of that package. When the work reaches further, such as a feature in `workflow` that also adds to `core`, add the new package. Run `npm run changeset:check` before saying the work is done, and say which level you chose for each package, and why.

The rule is about the change, not the ticket, so it applies just as well to work without one.

**A skill, `/changeset`.** Anyone working on a branch, whoever made its changes, can have an agent review them and bring the changesets up to date. The skill:

1. lists the files the branch changes since it left `main`, and maps the published ones to their packages;
2. reads the changes of each package against the surface and the table of section 5, and proposes its level and its changelog line;
3. adds or updates the branch's changesets, keeping what the author wrote: where it would choose another level, it says so rather than changing it;
4. runs `npm run changeset:check`;
5. reports a table of each package, its level, and why.

The reason given for each level is what keeps the author's review short. The skill lives in `.claude/skills/changeset/SKILL.md`, with the same skill for Codex in its own folder. Both are protected paths in this repository, which a maintainer adds. The rule and the skill refer to the rules in CONTRIBUTING rather than repeating them, so that agents, authors and reviewers apply the same ones.

An agent's level is a proposal. The author answers for it, and the reviewers check it, above all whether a change is breaking.

## 8. The Standard Distribution and its image

The Standard Distribution, `@tessere/tessere`, is made of other packages: the 41 it depends on, `@tessere/distro` and the standard components, and the packages they depend on in turn, such as Core, the runtime and the DSL.

- **It is released whenever what it ships is.** A release of any package it ships, or a change of its own, such as to its `services.yaml`, releases the Standard Distribution. A package it doesn't ship, such as `sink-splunk`, doesn't.
- **At the highest level among them.** A feature in any of them is a feature of the distribution, and bumps its minor. Otherwise its patch moves. Within major 0, a breaking change in any of them is a minor of the distribution, marked as breaking.
- **Its version is the one users quote.** "Tessere 0.4.2" is `@tessere/tessere@0.4.2`, its image `ghcr.io/tesserehq/tessere:0.4.2`, the GitHub release "Tessere 0.4.2", and the version that a script's range of distribution versions names (DSL-007). Someone who reports a problem gives that one number, and the distribution's changelog lists the version of each package released with it.
- **A release is a snapshot.** Installing a release of the Standard Distribution installs exactly the versions it was released with, the packages it gets through its dependencies included. Ranges alone don't do that: within major 0, where a minor may break, `^0` would let an installation of an older release pick up a newer, breaking component. So the Standard Distribution is published with an `npm-shrinkwrap.json`, npm's lockfile for a published package, meant for command-line tools, which npm follows when it installs the package. Its image installs from it too.

Custom distributions apply these principles to their own versions as their maintainers choose; `tessere-distro` doesn't impose them.

| Build                                     | Today                      | Proposed                                                  |
| ----------------------------------------- | -------------------------- | --------------------------------------------------------- |
| Each push to `main`                       | `:latest`, `:sha-<commit>` | `:main`, `:sha-<commit>`                                  |
| Each release of the Standard Distribution | —                          | `:<x.y.z>`, `:<x.y>`, from 1.0 also `:<x>`, and `:latest` |

- **`:latest` means the latest release.** It means the same as npm's `latest` dist-tag, and it is what users of [docker/tessere](../../packages/tessere/docker/tessere) get by default. The newest build of `main` is `:main`, and `TESSERE_IMAGE=ghcr.io/tesserehq/tessere:main` selects it.
- **The line tags.** `:0.4` follows the patches of 0.4. Within major 0, where a minor may break, there is no `:0`. From 1.0, `:1` follows the major, and `:1.4` pins a minor. The `FROM ghcr.io/tesserehq/tessere:1.0` of RT-002 keeps working.
- **One build.** The release's image is built in the same workflow run, from the same commit as the packages, after they are published. One push gives both the `main` tags and the release tags.

## 9. The VS Code extension

The extension, `packages/vscode`, is a `.vsix` for the Visual Studio Marketplace rather than an npm package, so it stays private on npm. Its package is named `tessere`.

- **Its version.** It shares the major (VER-001), and moves its minor and patch with its own changes, which changesets that name `tessere` declare. It is the one private package the `changesets` lint step accepts.
- **It follows what it bundles.** Its `.vsix` bundles Core, the DSL, the expression engines, and the Standard Distribution's export (`out/standard.json`), against which it checks scripts when a distribution can't export its own. A feature of the DSL, such as a new step type, is unknown to the extension until it is released again, and until then it would report errors in valid scripts. The Standard Distribution ships everything the extension bundles, so the extension is released with every release of the Standard Distribution, at the distribution's level at least. Its own changes can raise that level.
- **Publishing.** A job of its own, in the same workflow run as the release, publishes the `.vsix` that CI builds with `npm run vsix` to the Marketplace. It uses the Marketplace's trusted publishing from GitHub Actions (`vsce publish --oidc`), so that, as for npm, no token is stored. The Marketplace accepts only `major.minor.patch` versions.
- **Versions in the editor.** The extension warns when a distribution's DSL, or a debugged service's runtime, is of another line than its own (VER-007). From 1.0, a line is a major. Within major 0, which promises no compatibility, the line stays the minor, as `lineOf` in [Exporter.ts](../../packages/vscode/src/Exporter.ts) has it now, since one `0.y` of the DSL may reject what another accepts.

## 10. Packages that aren't ready

3 components contain only placeholder classes for the types in their manifests:

- `listener-mongodb` and `listener-postgres`;
- `sink-splunk`.

Publishing them would put packages on npm whose classes do nothing.

The proposal is to mark them `"private": true` until each has an implementation:

- The organization's scope already reserves their names, so nothing is lost.
- `npm run pack`, `npm run publish:packages`, `npm run test:packages` and the release leave private packages out already.
- Neither the Standard Distribution nor `packages/qa` depends on them.

A component becomes public in the release that first implements it.

## 11. Released versions never change

Once a version of a package is on the npm registry, it is there for good:

- **It can't be overwritten.** Publishing the same `name@version` again is refused.
- **Unpublishing is restricted.** It is allowed within 72 hours of publishing, and after that only under strict conditions, such as having no dependents.
- **Its number is used up.** An unpublished version's number can never be published again.

Tessere never unpublishes. Users' lockfiles, caches, images and other packages may already depend on a release. A faulty release is handled like this instead:

- **Fix forward.** The fix goes out in the next release of the package, usually a patch.
- **Deprecate.** `npm deprecate` marks the faulty version of each package concerned, with a message that names the version to use instead. npm then shows that message to anyone who installs it. The release script does this for several packages at once (`npm run release -- --deprecate <package>@<version> … "<message>"`). A release of the Standard Distribution that ships a faulty version is deprecated with it.
- **The `latest` dist-tag** moves to each new release, so `npm install` never picks a faulty version that a newer release has replaced.

**A release that fails partway**, after publishing some of its packages, can be run again. The release script skips the versions already published, and creates the tags only after every package is published. So the next run of the release job, or a re-run of the same job, completes the release. For the same reason, CI no longer cancels a run on `main` when another push arrives.

Image tags follow the same rule. A version tag, such as `0.3.2`, never moves. The tags of a line, `0.3`, `1` and `latest`, move to each release.

## 12. Changes to the repository

| Area                   | Change                                                                                                                                                                                                                                                 | Files                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Placeholder components | `"private": true` (section 10)                                                                                                                                                                                                                         | 3 `package.json`, [packages/components/SPEC.md](../../packages/components/SPEC.md)                                                                             |
| New distributions      | `init` writes the range of the major (section 4)                                                                                                                                                                                                       | [packages/distro/src/Distro.ts](../../packages/distro/src/Distro.ts) and its tests, [packages/distro/SPEC.md](../../packages/distro/SPEC.md), `docs/distro.md` |
| Changesets             | `@changesets/cli` and `@changesets/changelog-github` as root devDependencies; no `fixed` or `linked` groups; private packages versioned but not tagged                                                                                                 | `.changeset/config.json`, `.changeset/README.md`, `package.json`                                                                                               |
| Versioning             | `npm run version:packages`: the changesets of the Standard Distribution and the extension, `changeset version`, the ranges of major 0, then the lockfile with the pinned npm, then Prettier on what changed                                            | `scripts/version.mjs`                                                                                                                                          |
| Checks                 | The `changesets` lint step, and `npm run changeset:check`, which CI runs on pull requests (section 6)                                                                                                                                                  | `scripts/check-changesets.mjs`, `scripts/lint.mjs`                                                                                                             |
| Agents                 | The rule, and the `/changeset` skill (section 7)                                                                                                                                                                                                       | `AGENTS.md`, `.claude/skills/changeset/SKILL.md` and Codex's copy                                                                                              |
| Dependabot             | A workflow that adds changesets to Dependabot's pull requests (section 6)                                                                                                                                                                              | `.github/workflows/`                                                                                                                                           |
| Releasing              | `npm run release`: does nothing for packages already published and tagged; cleans, builds and publishes the rest, the Standard Distribution with its shrinkwrap; tags; creates the GitHub release; `--dry-run`; `--publish-only`; `--deprecate`        | `scripts/release.mjs`, `scripts/workspace.mjs` (a helper that asks the registry whether a version exists)                                                      |
| CI                     | No cancelling on `main`; `changeset:check` on pull requests; a `release` job (changesets/action, then `npm run release`); release tags for the image; the Marketplace job                                                                              | `.github/workflows/ci.yml`                                                                                                                                     |
| Docs                   | Publishing in CONTRIBUTING: the registry, the table of section 5, changesets, releasing, fixing a release, the setup; the rule and the new commands in AGENTS.md; the image's tags in the User Guide, the README and `docker/tessere`; `init`'s ranges | `CONTRIBUTING.md`, `AGENTS.md`, `docs/user-guide.md`, `README.md`, `packages/tessere/docker/tessere`, `docs/distro.md`                                         |

The release reuses what [scripts/workspace.mjs](../../scripts/workspace.mjs) gives `npm run publish:packages`: `publishable`, `clean`, `build` and `runNpm`. So it publishes the same clean build, with lifecycle scripts off, in the same order, with dependencies first. It doesn't use `changeset publish`, which would create a git tag, and with the action a GitHub release, for every package of each release.

Changelogs stay in the repository and in the GitHub release. They aren't added to the packages: npm doesn't include `CHANGELOG.md` unless `files` names it, so `npm run test:packages` needs no change.

The release job runs with these settings:

- **Its own environment, `npm`.** The packages' trusted publishers name this environment. Its protection rules can say who may run a release.
- **The permissions it needs:** `contents: write` for the tags and the GitHub release, `pull-requests: write` for the bot, and `id-token: write` for trusted publishing.
- **A GitHub App token for the bot.** A pull request opened with the workflow's own `GITHUB_TOKEN` doesn't trigger workflows, so the Version Packages pull request would get no checks, and couldn't pass required ones. The Dependabot workflow pushes its changesets with the same token, so that Dependabot's pull requests are checked again.

The Marketplace job runs in an environment of its own, `marketplace`, which the extension's trusted publishing names, with `id-token: write`.

### Phases

| Phase                              | Contents                                                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Placeholders and `init`         | Section 10, and `init`'s ranges (section 4). Independent of the rest, and needed before anything is published                             |
| 2. Changesets                      | The configuration, `npm run changeset`, `npm run version:packages`, the checks, the rule in AGENTS.md, the skill, the Dependabot workflow |
| 3. Releasing                       | `npm run release`, the shrinkwrap, the `release` job, the image's tags, and the docs                                                      |
| 4. The extension's Marketplace job | Section 9                                                                                                                                 |
| 5. The first release               | Section 13                                                                                                                                |
| Later                              | Section 15                                                                                                                                |

## 13. The first release

The first release is `0.1.0` of every public package, of the Standard Distribution and of the extension, the version they have now. It needs a one-time setup:

1. **The release bot.** Create a GitHub App with write access to contents and pull requests, install it on the repository, and store its ID and private key as repository secrets.
2. **Merge, without publishing.** Merge the changes of section 12 with the repository variable `NPM_PUBLISH` unset. The release job then runs the Version Packages pull request, but never publishes.
3. **Publish 0.1.0 by hand.** A package's trusted publisher can only be set up once the package exists. A maintainer with two-factor authentication runs `npm run release -- --dry-run`, then `npm run release -- --publish-only`, from a clean checkout of `main`. It publishes as the release job would, the Standard Distribution's shrinkwrap included, and leaves the tags and the GitHub release to CI. npm has since added staged publishing, which can create new packages from a workflow. Check before the release whether it removes this step.
4. **Trusted publishers.** For each package, set its trusted publisher: the repository `TessereHQ/tessere`, the workflow `ci.yml`, the environment `npm`. Then set its publishing access to require two-factor authentication and disallow tokens. This can be done on npmjs.com, or with the npm CLI if the pinned version supports it.
5. **The Marketplace.** Create the `tessere` publisher on the Visual Studio Marketplace, and set up trusted publishing for the extension: the repository, the workflow `ci.yml`, the environment `marketplace`.
6. **Turn publishing on.** Set `NPM_PUBLISH=true`. On the next push to `main`, the release job finds no pending changesets, and every package published at `0.1.0` but not tagged. It tags each, and creates the GitHub release "Tessere 0.1.0". The image job pushes `0.1.0`, `0.1` and `latest`, and the Marketplace job publishes the extension's `0.1.0`.

From then on, every release goes through the Version Packages pull request. The packages of `0.1.0` have no provenance, since a maintainer published them, and every later release has it.

## 14. Alternatives considered

- **GitHub Packages.** See section 3.
- **Every package at one version, released in step.** The first draft of this proposal. Users would see one number on every package, VER-001 would hold without checks, and `init` could write one version for every package. But every release would publish every package, changed or not, and a package's version would say nothing about what changed in it. Its benefits are kept in other ways: the one number is the Standard Distribution's, every release of a component still makes a new image (section 8), and `init` writes the range of the major (section 4).
- **Changesets' linked groups.** Packages released together share a number, but unchanged packages are not released, so a package's number can jump from `0.1.0` to `0.1.7`. Users still see many numbers, and a package's number still doesn't say what changed in it.
- **The minor as the major before 1.0**, VER-008 as it stands. A feature would have to go out as a patch, so that the users of a `0.y` get it, and a breaking change in any package would move every package to the next `0.y`. Major 0 bumps as every major does instead, and says plainly that it promises no compatibility.
- **Pull request labels**, such as `listener-http:feat` and `connector-http:chore`. They carry the same information as changesets, and show in the list of pull requests. But they live on GitHub, outside git: anyone with access can change them after the merge, without review. Only people with triage access can set them, so outside contributors and Dependabot would need a maintainer. Two labels for each package make more than a hundred, and every package would get the pull request's title as its line in the changelog. Changesets doesn't read labels, so the release tooling would be our own.
- **Versions from commit messages**, with release-please or semantic-release. The level of a change would come from the title of the squashed commit, so one level would apply to every package a pull request touches. The title's scope doesn't name packages either: `feat(workflow): introduce collection step` (#282) changed 7 packages, among them `core` and `logger`, and `chore(listeners): enhance shutdown` (#274) changed 6, none of them named `listeners`.
- **Changesets drafted by the pre-commit hook.** A hook can find the packages a commit changes, but not the level of the change in each, nor the line for their users. It runs before the commit message exists, and a branch's commits, such as "fix test", aren't what is merged: the squashed pull request is. An agent that reads the changes does better (section 7).
- **A patch per change**, so that `1.2.3` with two fixes becomes `1.2.5`. A version says what kind of change a release holds, not how many; the changelog lists them. `1.2.4` would never exist, which looks like a release that was pulled, and no release tool counts this way.
- **Publishing on each merge to `main`.** There would be no moment when someone decides to release, and a feature spread over several pull requests could ship half done.
- **Manual releases with `npm run publish:packages`.** They depend on a maintainer's machine and token, have no provenance, and need versions, ranges and changelogs edited by hand.
- **Unpublishing a faulty release.** See section 11.

## 15. Open questions

- **The placeholder components.** Keep them private until they work (section 10), or publish them so that their names show on npm?
- **Security fixes that must break something.** From 1.0, may they go out in a minor or a patch, with a note in the release, or must they wait for a major?
- **Fixes for earlier lines.** When `0.4.0` of a package is out, does 0.3 still get fixes? The proposal assumes only the latest line does, at least until 1.0. Backporting would need release branches.
- **Pre-releases.** A `next` dist-tag for release candidates, with Changesets' pre mode, before 1.0. Snapshot versions of each push to `main`, such as `0.0.0-main-<commit>`, could be published under the same tag. The Marketplace has a pre-release channel of its own (`vsce publish --pre-release`), which takes only `major.minor.patch` versions.
- **Preparing a major.** How the release that moves every package to the next major, 1.0 first, is prepared: on a release branch, or with Changesets' pre mode, and how the `changesets` lint step lets `major` through meanwhile.
- **Who releases.** Required reviewers on the `npm` environment, or code owners for the Version Packages pull request.
- **The skill in CI.** Claude Code's GitHub Action could run the skill of section 7 on each pull request, and suggest changesets in a comment, for the pull requests of people who don't work with an agent.
- **Open VSX.** VS Code's forks, such as VSCodium, install extensions from Open VSX rather than the Marketplace. Publishing there too would need a job of its own.

How compatibility within a major is guaranteed from 1.0 is a question of its own, [#284](https://github.com/TessereHQ/tessere/issues/284).

## 16. Accepting the proposal

If the proposal is accepted, the specification changes as follows:

- **[Section 1.7](../../SPEC.md#17-versioning):**
  - the paragraph that refers to OQ-15 says that each package moves its minor and patch numbers on its own;
  - VER-003 applies from 1.0: within major 0, compatibility isn't promised;
  - VER-004 gives the forms of a range: `^x.y.z` from 1.0, and `^0` or `>=0.y.z <1.0.0` within major 0;
  - VER-005 compares the major, 0 included ([#140](https://github.com/TessereHQ/tessere/issues/140));
  - VER-007 compares the major from 1.0, and the minor within major 0 (section 9);
  - VER-008 says that major 0 bumps the same numbers for the same changes as every major, promises no compatibility, and releases a breaking change as a minor, marked as breaking.
- **New requirements in section 1.7,** given ids that nothing cites yet when they are added, since ids are never reused:
  - the public surface, and the level of each kind of change (section 5);
  - a release bumps a package once, at the highest level of its changes (section 5);
  - a change to what a package publishes declares the level of the change in that package (section 6);
  - the Standard Distribution and the extension are released with what they ship, at the highest level among it, and installing a release of the Standard Distribution installs the versions it was released with (sections 8 and 9);
  - published versions never change, and a faulty release is followed by a fixed one and deprecated (section 11);
  - packages are published to the public npm registry under `@tessere`, only from CI, through trusted publishing, with provenance (section 3).
- **OQ-15** is marked resolved.
- **RT-001** says that builds of `main` are tagged `main` and `sha-<commit>`, and that each release of the Standard Distribution MUST be tagged with its version, its line, and `latest`.
- **[DIST-008](../../packages/distro/SPEC.md)** says that `init` gives the packages it adds the range of the tool's major.
- **[packages/components/SPEC.md](../../packages/components/SPEC.md)** says that a component is published once it has an implementation.
- **[packages/vscode/SPEC.md](../../packages/vscode/SPEC.md)** says how the extension is versioned and published (section 9).
- **The guides.** CONTRIBUTING, AGENTS.md, the User Guide, the README and `docs/distro.md` change as section 12 lists. The questions of section 15 become open questions of the specification.

Other proposals that reason with VER-008 as it stands, such as "the change to Core is a new minor version of every package", are left as they were written.
