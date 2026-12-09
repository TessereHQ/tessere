# @tessere/debugger-dap

The debug session of Tessere: it pauses the executions of a service run in debug mode, at the breakpoints a debugger sets on a script's definitions, and speaks the [Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/) over TCP to a debugger, such as VS Code's.

> **Tessere is currently in BETA release. Any release may include breaking changes.**

A distribution wires it as its debugger, which the Standard Distribution does:

```yaml
services:
  Debugger:
    class: '@tessere/debugger-dap#DebugAdapter'
    args: [$context]

debugger: '@Debugger'
```

`tessere-distro update` writes this for a distribution that depends on the package. A distribution meant only for production can leave it out: its `tessere debug` then refuses to start.

## Debugging a script

`tessere debug` runs a script as `tessere run` does, in one process, with the session listening on `127.0.0.1:4711`, and waits for a debugger before its listeners start:

```sh
tessere debug --script index.tess
# Waiting for a debugger on 127.0.0.1:4711
```

A debugger then attaches to the port. In VS Code, the Tessere extension launches and attaches for you. With another editor, attach its DAP client to the address.

- **Breakpoints** go on routes, calls, responders, workflows, agents, steps, tests and mocks. A breakpoint can have a condition, an expression as written between `{{ }}` in a script, which pauses where its value is truthy.
- **Stepping** goes from one debug point to the next: over, into a workflow, a step's connector call or a sub-workflow, and out of them.
- **Variables** show what the definition paused at exposes, such as `request`, `params` or `state`, and **Config**, the project's config. The debug console and watches evaluate expressions against them.
- **Failures**, ticked in the Breakpoints view, pauses where a failure is first reported, before it goes on.

Each execution pauses by itself: while one request is paused, the service goes on answering the others.

## Security

Debug mode runs only with `tessere debug`. The session listens on the loopback interface unless `--debug-host` says otherwise. Whoever reaches its port can evaluate expressions in the service, so set `TESSERE_DEBUG_TOKEN` when it listens elsewhere: a debugger then has to give the token as `token` in its launch or attach configuration.

The values of the script's secrets are shown as `‹secret›`, and those a schema marks `sensitive` as `‹sensitive›`. A value derived from a secret, such as a part of it, isn't caught.

Its specification is in [SPEC.md](SPEC.md).

## License

[Apache-2.0](LICENSE)
