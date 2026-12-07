# Tea shop example

A small tea shop that shows how workflow steps fit together: `BundleStep`, run one after another and all at once, `CollectionStep`, which runs a step for each item of a list, `WorkflowStep`, `DelayStep`, `HaltStep` and `DataStep`, a `condition` that skips a step, and a step's `Result`, which checks what it stores. The [Reference](../../docs/reference.md#bundlestep) describes each step.

The service needs nothing else to run, because it brings its own other systems. Its script is split into files, laid out as a project:

```
tea-shop/
└── src/
    ├── index.tess                   the main file, which imports the others
    ├── data/shop.yaml               the shop's data
    ├── connector/                   the connector to the shop's other systems
    ├── listener/                    the shop, and the stand-ins for its other systems
    └── workflow/
        ├── web/                     the workflows the shop runs
        └── backend/                 the workflows the stand-ins run
```

`src/index.tess` imports the other `.tess` files and reads its data with `%yaml("data/shop.yaml")%`. Paths are relative to the file that holds them, and can't leave the project root, which is by default the directory of the main file. Everything is in `src/`, so the commands need no `--root`.

The script runs two HTTP listeners:

- **`shop`**, on `PORT` (8080), is what clients call.
- **`systems`**, on `PORT` + 1 (8081), stands in for the shop's other systems: a customer database, an order history, a loyalty programme, a payment provider and a supplier.

The shop's workflows reach the stand-ins only through the `backend` connector, over HTTP, as they would reach real ones: pointing its `baseUrl` at the real systems would change nothing else. Each stand-in waits before it answers, as long as [src/data/shop.yaml](src/data/shop.yaml) says, with a `DelayStep`, so that running calls at once makes a difference you can time. You can call them directly too:

```bash
curl localhost:8081/customers/grace
# {"name":"Grace Hopper","country":"US"}
```

## Run it

```bash
tessere run --script examples/tea-shop/src/index.tess
```

Then call it from another terminal, or with the RESTClient file [index.http](index.http).

## Bundle it

You don't need to bundle the script to run it. To deploy it as one file:

```bash
tessere bundle --script examples/tea-shop/src/index.tess --target examples/tea-shop/dist
tessere run --script examples/tea-shop/dist/index.tess
```

`dist/index.tess` is the whole script in one file. Each `import` is replaced by the file it names, with its comments, and `data/shop.yaml` is embedded as a data URL, `%yaml("data:application/yaml;base64,…")%`. It reads no other files, and runs wherever you copy it. It is the same service: edit the files in `src/` and bundle again. `dist/` is ignored by Git.

## Test it

```bash
tessere test --path examples/tea-shop
```

Some of the files in `src/` have a test file beside them, named after them: `workflow/web/quote-shipping.test.tess` tests `workflow/web/quote-shipping.tess`. That file isn't a script on its own, since `src/index.tess` imports it, so `tessere test` checks its test file against `src/index.tess`, the main file nearest to it that imports it. No test reaches the stand-in systems: a mock answers in place of the `backend` connector. `--path` can also name a directory below, or one test file:

```bash
tessere test --path examples/tea-shop/src/workflow
tessere test --path examples/tea-shop/src/workflow/web/quote-shipping.test.tess
```

[Testing Tessere scripts](../../docs/testing.md) explains each of these tests, and [how a test file's script is found](../../docs/testing.md#test-files-in-a-project).

## 1. Ask three systems at once

```bash
curl -w ' %{time_total}s\n' localhost:8080/customers/ada
# {"found":true,"customerId":"ada","name":"Ada Lovelace","country":"NL","orders":[…],"loyalty":{"tier":"gold","discount":0.1}} 0.31s
```

The `customer-overview` workflow puts three `ConnectorStep`s in a `BundleStep` with `concurrent = true`. They start together, and the bundle waits for all of them, so the answer takes about 300 ms, the time of the slowest system, not 900 ms. Remove `concurrent = true` and call it again to see the difference.

The bundle's `resolver` combines the three responses, which it reads as `state.profile`, `state.orders` and `state.loyalty`. The steps after the bundle read only what the resolver gives, as `state.sources`. A `HaltStep` then ends the workflow with `found: false` for a customer the shop doesn't know, which the route answers with a 404:

```bash
curl localhost:8080/customers/nobody
# 404 {"found":false,"customerId":"nobody"}
```

## 2. One workflow, two callers

```bash
curl 'localhost:8080/shipping/US?weight=2'
# {"country":"US","weight":2,"cost":22.95}
```

`quote-shipping` is an ordinary workflow, which this route runs. The checkout runs it too, with a `WorkflowStep`, and gets its result as `state.shipping`. The DSL checks the keys the step gives it against its `Params`.

## 3. Check out

```bash
curl -X POST localhost:8080/checkout -H 'content-type: application/json' \
  -d '{"customerId":"ada","items":[{"sku":"tea","quantity":2},{"sku":"pot","quantity":1}]}'
# 201 {"customer":"Ada Lovelace","lines":[…],"subtotal":29,"discount":2.9,"shipping":6.65,"total":32.75,
#      "payment":{"id":"pay-ada-3275","status":"settled","waited":250}}
```

The `checkout` workflow uses all of the steps:

1. **`BundleStep(lookup)`**, concurrent, looks up the customer and prices the basket at the same time, since neither needs the other. Inside it:
   - **`WorkflowStep(customer)`** runs `customer-overview`, which asks its three systems at once in turn. Bundles nest, and so do workflows.
   - **`BundleStep(basket)`** runs its steps one after another, the default, so each reads the ones before it: `lines` prices each item, `subtotal` and `weight` add them up. Its resolver gives the three of them as one value.
2. **`HaltStep(unknown-customer)`** ends the workflow if the customer wasn't found.
3. **`WorkflowStep(shipping)`** runs `quote-shipping` for the customer's country and the basket's weight.
4. **`DataStep(total)`** applies the customer's loyalty discount and adds the shipping.
5. **`ConnectorStep(payment)`** charges the customer. The payment provider answers `pending` for 20 euros or more, with how long to wait before asking again. The step's `Result` says which parts of the answer the workflow reads, and checks them as they arrive: a `status` other than `pending` or `settled` fails this step, with `WORKFLOW_STEP_INVALID_RESULT`.
6. **`DelayStep(backoff)`** waits that long. Its duration is computed, from `state.payment`, and it stores the number of milliseconds it waited, which the result reports as `waited`.
7. **`ConnectorStep(confirmation)`** asks whether the payment has settled.

The last two steps have a `condition`: they run only while the payment is `pending`. A smaller payment settles at once, so both are skipped, and their values are `null`. The result's resolver reads `state.backoff ?? 0`, and takes the status from `state.payment` when there is no `state.confirmation`:

```bash
curl -X POST localhost:8080/checkout -H 'content-type: application/json' \
  -d '{"customerId":"ada","items":[{"sku":"tea","quantity":1}]}'
# 201 {"customer":"Ada Lovelace","lines":[…],"subtotal":4.5,"discount":0.45,"shipping":5.2,"total":9.25,
#      "payment":{"id":"pay-ada-925","status":"settled","waited":0}}
```

The workflow's `Result` gives the shape of what it returns, as every workflow's does. A halt's result is checked against it too, so its properties are all optional, to fit both the order and the errors. Its `resolver` reads `state.lookup`, the bundle's value. The values inside the bundles, such as `state.lines` or `state.customer`, aren't there: they belong to the bundles.

A basket with an item the shop doesn't sell stops in the `HaltStep` inside `basket`. A halt in a bundle ends the whole workflow, and the bundle's resolver doesn't run:

```bash
curl -X POST localhost:8080/checkout -H 'content-type: application/json' \
  -d '{"customerId":"ada","items":[{"sku":"tea","quantity":2},{"sku":"mug","quantity":1}]}'
# 422 {"error":"unknown-item","skus":["mug"]}
```

## 4. Restock

```bash
curl -w ' %{time_total}s\n' -X POST localhost:8080/restock -H 'content-type: application/json' \
  -d '{"items":[{"sku":"tea","quantity":12},{"sku":"mug","quantity":4},{"sku":"pot","quantity":2},{"sku":"cups","quantity":6}]}'
# 201 {"orders":[{"sku":"tea","quantity":12,"orderId":"po-tea-12"},{"sku":"pot","quantity":2,"orderId":"po-pot-2"},
#      {"sku":"cups","quantity":6,"orderId":"po-cups-6"}],"unknown":["mug"]} 0.41s
```

The `restock` workflow orders stock from the supplier, which takes an order for one product at a time. Its `CollectionStep(orders)` runs one step for each item of `params.items`, and stores the list of what the runs gave as `state.orders`, in the order of the items, whichever run ended first:

- **`concurrency = 2`** lets two orders be in flight at once. The supplier takes 200 ms to answer, so the three orders take about 400 ms: the third starts as soon as one of the first two is answered. One at a time, the default, they take about 600 ms, and three at a time about 200 ms. A limit keeps a long list from sending the supplier every order at once.
- **The step it runs** has no id, since its values are the collection's. Here it is a `BundleStep`, which runs two steps for each item, `order` and `ordered`, and whose `resolver` gives the item's value. Each run reads the item as `item`, and its position in the list, from 0, as `index`. Only the step inside the collection reads them.
- **`Item: @restock-item`** is the schema of each item, which the workflow's `Params` shares. The list is checked against it before any order is placed, and `tessere validate` checks what the steps read of `item`.
- **A skipped item gives `null`.** The bundle's `condition` skips an item the shop doesn't sell, such as `mug`, and `null` takes its place in `state.orders`. The positions in `state.orders` are those of `params.items`, so the result's `resolver` finds the skipped items by their position.

The records of each run have its position as `workflow.index`, beside the step that wrote them. The runs overlap, so their records can come in any order:

```text
… INFO  app    Ordered 12 of Earl Grey, item 1 of 4 (component=ordered session.id=cbff… workflow.id=restock workflow.stepId=ordered workflow.index=0) {"name":"outcome.logged","type":"LogStep"}
… INFO  app    Ordered 2 of Teapot, item 3 of 4 (component=ordered session.id=cbff… workflow.id=restock workflow.stepId=ordered workflow.index=2) {"name":"outcome.logged","type":"LogStep"}
```

[restock.test.tess](src/workflow/web/restock.test.tess) tests the workflow with a mock in place of the supplier, and the step `order` on its own, with the `item` and the `index` that a run would give it.

## Things to try

- Give a step inside `basket` the id of a step outside it, such as `total`. `tessere validate` reports `DSL_DUPLICATE_ID`: the steps of a workflow share one `state`, so their ids must differ at any depth.
- Raise the latencies in `src/data/shop.yaml`, and bundle again if you run `dist/index.tess`, and see how the time of `/customers/ada` follows the slowest system, and that of `/checkout` adds up its steps.
- Make `backend-pay`, in [src/workflow/backend/backend-pay.tess](src/workflow/backend/backend-pay.tess), answer `status: "failed"`. The checkout fails at `payment`, whose `Result` doesn't allow that status, with `WORKFLOW_STEP_INVALID_RESULT` in the app log, and the shop answers 500.
- Give `backoff`'s condition `{{ state.payment.data }}` in place of the comparison. The checkout then fails with `WORKFLOW_INVALID_CONDITION`: a condition must give `true` or `false`.
- Set `LOG_LEVEL=debug` to see each step start and end, or be skipped, in the app log, with the steps inside the bundles named by their own ids.
- Change `restock`'s `concurrency` to `1` or `3`, and time `/restock` again.
- Write `item.skuu` in place of `item.sku` in `restock`. `tessere validate` reports `DSL_UNKNOWN_PROPERTY`, since `Item` says what an item holds. Give the `CollectionStep` itself a `condition` that reads `index`, and it reports `DSL_UNKNOWN_NAME`: only the step inside the collection reads `item` and `index`.
