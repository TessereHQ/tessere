---
description: >-
  Read it before you write a service from nothing, add a listener to one, or split one into files: what goes directly
  in the root block, how an event becomes a call of a workflow, what stops a service from starting, and the layout of a
  project that grows.
---

# Services

A service waits for events, such as requests, messages or times, and answers each by running a workflow. `tessere export components --type Service` lists what it takes.

```tess
Service
  name = "Group visits"
  version = "1.0.0"

  Config
    port = %env(PORT, "8080")%
    most_visitors = 40
  // ...
  import "./workflow/plan-visit.tess"
```

## What it holds

- **Everything is directly in it**, in any order: its `Config`, connectors, listeners, workflows and each `Schema(id)`. No collection holds them, as `Steps` does in a workflow.
- **It needs a listener.** Without one, `validate` fails, also for a script that so far has only workflows. Choose the listener first: `tessere export components` lists them, and `--type <Listener>` shows what each takes.
- **One id, one definition.** `Workflow(orders)` and `Schema(orders)` can't be in one service, though their kinds differ. The errors that this gives are mostly about what refers to them, so look for a duplicate id first.
- **Only `Config` reads the environment.** Another block's own `Config`, such as a listener's, reads `config`: `port = {{ config.port }}`. A block that expects a number takes the text `"8080"` there.

## From an event to a workflow

A listener has routes, handlers or schedules of its own, which call a workflow and turn its result into a reply:

```tess
Workflow(@plan-visit)
  params
    visitors = {{ request.body.visitors }}
```

- **Each listener has its own blocks for this,** with the names that it puts in scope, such as `request`. Look them up by their path, as `tessere export components --type <Listener>.Handler`: without the path, `--type Handler` shows another block.
- **A workflow doesn't see the event.** Pass all it needs in `params`.
- **Check what comes from outside in the listener.** What a workflow's `Params` refuse is the script's mistake, which the caller gets as an internal error, not as an error of its own.
- **Let the workflow say what happened,** in a property such as `outcome`, and let the listener turn that into a status. Then another listener, a step and a test can call it too:

```tess
Workflow(plan-visit)
  Params
    visitors: integer
  Result
    outcome: "planned" | "too-many"
    guides?: integer
  Steps
    HaltStep(too_many)
      condition = {{ params.visitors > config.most_visitors }}
      resolver
        outcome = "too-many"
    DataStep(plan)
      resolver
        outcome = "planned"
        guides = {{ Math.ceil(params.visitors / 15) }}
```

## What only a start shows

`validate` and `test` don't read the environment or open a connection, so run the service once. It stops, and says why, when:

- a variable of `%env(NAME)%` without a default, or of `%secret(NAME)%`, isn't set. One that is empty counts as set;
- a value from the environment isn't what a block expects: `Config.port must be an integer, not 'abc'`;
- a listener can't start, such as on a port that is taken.

## As it grows

```console
src/
├── index.tess                    Service, with its Config and the imports
├── index.test.tess
├── data/prices.yaml              read in Config, as prices = %yaml("data/prices.yaml")%
├── connector/ticketing.tess
├── listener/web.tess
├── listener/web.test.tess
└── workflow/
    ├── plan-visit.tess
    └── plan-visit.test.tess      runs against index.tess, which imports plan-visit.tess
```

- An `import` can also stand in a collection, such as the routes of a listener.
- An imported file isn't a script: `validate` takes `src/index.tess` only, and `run` too.
- Paths are relative to the file that holds them, and can't leave the folder of `index.tess`, unless every command gets `--root <folder>`.
