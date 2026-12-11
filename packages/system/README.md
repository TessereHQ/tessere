# System

Each folder here is a separately published package named `@tessere/<folder>`: a system package, which Tessere is built from and which every distribution has. `@tessere/core` defines how Tessere works, `@tessere/dsl`, `@tessere/manifest` and `@tessere/schema` read scripts and what they are checked against, and `@tessere/cli` and `@tessere/console` run the `tessere` command.

A system package depends only on other system packages, never on a component, the runtime or a distribution (SYS-001). See [section 2 of the SPEC](../../SPEC.md#2-system). What extends Tessere, and which a distribution chooses, lives in [`packages/components`](../components).
