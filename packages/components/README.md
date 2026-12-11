# Components

Each folder here is a separately published package named `@tessere/<folder>`: a component, which extends Tessere and which a distribution chooses in its service definition, such as a listener, a connector or a log sink, or a library that the listener and the connector of one protocol share, such as `@tessere/kafka`.

See [SPEC.md](SPEC.md) for the rules that apply to every component, including naming. What Tessere is built from, which every distribution has, such as `@tessere/core` and the DSL, lives in [`packages/system`](../system), outside this folder.
