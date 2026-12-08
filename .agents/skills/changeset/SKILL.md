---
name: changeset
description: Review what the current branch changes and bring its changesets up to date, adding, correcting or completing them. Use when asked to write, check or update changesets, before a pull request is opened, or when `npm run changeset:check` fails.
---

# Bring a branch's changesets up to date

A changeset names the packages a change releases, the level of the change in each, and the line for their changelogs. Read "Changesets" in `CONTRIBUTING.md` first: it defines the public surface, the levels and what needs a changeset. Read "Changesets" in `AGENTS.md` too. Set up Node as `AGENTS.md` says before running npm.

1. **Find what the branch changes.** Take the commit where the branch left `origin/main`, or `main` where there is no `origin`: `git merge-base origin/main HEAD`. The changes are `git diff --name-only <base>` and the untracked files, `git ls-files --others --exclude-standard`. Run `npm run changeset:check`, which names the released packages whose published files changed and that no changeset of the branch names.
2. **Read the branch's changesets:** the files of `.changeset/` in that diff, but its `README.md` and `config.json`. Changesets already on `main` belong to other work: leave them.
3. **Classify each change** of a released package's published files, reading its diff (`git diff <base> -- <package path>`), against the surface in `CONTRIBUTING.md`: the script language, the package's exports and types, `manifest.yaml` and `services.yaml`, the commands and their output for programs, log records and events, `engines` and the image's platforms. Each change is:
   - **breaking:** it removes, renames or changes the meaning of something on the surface, makes a setting required, changes a default, adds a method to a Core interface that components implement, or raises `engines.node`. Within major 0 that is `minor`, with a line that starts with `**Breaking:**`;
   - **a feature:** it adds to the surface without changing what is there, or deprecates something that keeps working: `minor`;
   - **a fix:** behavior now matches the specification and the docs, without changing the surface, as a bug fix, a refactoring, or faster code: `patch`;
   - **nothing to release:** a comment, or what isn't published. It needs an empty changeset only if it changed published files and no other changeset of the branch names the package.
4. **Group the changes into changesets:** one changeset for each change, naming each package it changes, so that each change has its own line. A changeset may name several packages when the same line suits them all.
5. **Update the branch's changesets:**
   - add the changesets that are missing, written by hand, with a name that says what the change is, such as `.changeset/listener-http-stream.md`;
   - correct a level or a line that no longer matches what the branch does;
   - leave alone what is right, and keep the author's wording where it is right;
   - when you disagree with a level the author chose, above all on whether a change is breaking, don't change it: say why, and leave it to them;
   - never give `major`, and never name a private package other than the VS Code extension, `tessere`.

   The line is for the package's users: what they can do now, or what works now, in their terms rather than the implementation's, in one sentence where one is enough.

6. **Check:** run `npx prettier --write .changeset`, then `npm run lint changesets` and `npm run changeset:check`.
7. **Report** a table of the branch's changesets, with each package, its level and why, saying which you added, changed or left; then what you left for the author to decide.
