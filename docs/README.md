# Tessere documentation

| Document                    | For                                               | What it covers                                                                                                                  |
| --------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [Tutorial](tutorial.md)     | Anyone new to Tessere                             | Run a first service, follow a request through the code, and build a script step by step. Its script is [index.tess](index.tess) |
| [User Guide](user-guide.md) | Script authors                                    | How to write scripts and run the services they describe                                                                         |
| [Reference](reference.md)   | Script authors                                    | Every command, block, attribute, event and diagnostic, in detail                                                                |
| [Internals](internals.md)   | Component developers and distribution maintainers | How Tessere is built, and how to write components and distributions                                                             |

The [examples](../examples):

- [hello](../examples/hello/index.tess), the smallest service that does something;
- [logging](../examples/logging), which shows what a service logs, and how a script shapes its app log;
- [extended](../examples/extended/index.tess), which shows every feature of the language with a distribution of its own, [services.yaml](../examples/extended/services.yaml). It validates, but uses parts that don't run yet.

The [specification](../SPEC.md) describes the whole design, including what is planned, as requirements.
