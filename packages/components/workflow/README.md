# @tessere/workflow

Workflow component for Tessere.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. Applications usually get it through `@tessere/runtime`.

It provides `Workflow`, which runs its steps in order and returns a result, and the steps `DataStep`, `HaltStep`, `AssertStep`, `DelayStep`, `ConnectorStep`, `LogStep`, `WorkflowStep`, which runs another workflow, and `BundleStep`, which runs steps one after another or all at once and builds one value from theirs. In a script:

```text
Workflow(greet)
  // The parameters and the result, as schemas. A property must be given
  // unless its name ends in ?, or it has a default.
  Params
    name: string
    // Conditions the parameters must meet besides their shape, with the
    // error to report when one doesn't hold.
    Rules
      Rule(not-empty)
        // The parameter the rule is about, reported with its error.
        path = "name"
        condition = {{ params.name.trim() !== "" }}
        error
          message = "name must not be empty"

  Result
    message?: string
    // Builds the result from params and state, the values of the steps by id.
    resolver = {{ ({ message: `${state.greeting}, ${params.name}!` }) }}

  Steps
    DataStep(greeting)
      resolver = {{ config.greeting }}
```

The workflow checks its parameters against `Params` before any step runs, applying their defaults, and then against its `Rules`, and its result against `Result` when it ends. Every workflow in a script has a `Result` with a schema; one whose result isn't checked says `Result: any`. The schema language is described in the [Reference](../../../docs/reference.md#schemas). Without a `resolver`, the result is the value of the last step that produced one; a `HaltStep` that ends the workflow gives the result itself. An `AssertStep` checks something the workflow relies on: when its `condition` gives a falsy value, it writes an error record that says where and why, and fails the workflow as an internal error. Every other step takes a `condition`, and runs only when it gives `true`; a step that is skipped stores `null`. A step that stores a value can give a `Result`, a schema of that value, which the value is checked against when the step has run. A workflow without steps goes straight to its resolver. Its expressions read `config`, `params` and `state` only: whatever a workflow needs from a request reaches it through its parameters.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/workflow
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
