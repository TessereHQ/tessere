# Proposal: validators in the HTTP listener

Status: draft, 2026-11-27. Phases 1 and 2 are implemented; the specification's requirements wait for the proposal to be accepted (section 14). What is implemented is described in the [listener-http SPEC](../../packages/components/listener-http/SPEC.md#validators). Building it settled these details:

- `@tessere/validator-jsonschema` is removed: nothing needed it. It left the distributions, the build and the specification's tables of packages with it.
- A query parameter, a path parameter or a header that a part declares is checked as a value of its own, so that a problem names it as the client wrote it: `x-request-id must be a UUID`. One the part doesn't declare is reported as `sort is not a parameter`, with the code `unknown`.
- A `Query`, `Headers` or `Path` whose schema isn't an object, such as a map, is checked as a whole, with the values of a map converted. Its errors have no `name`.
- A validator's responder has a class of its own, `ValidatorResponder`, an `HttpResponder` without a condition.

This proposal lets a script check an HTTP request in the listener, before a handler calls its workflow or agent. A handler gets `Validators`. Each `Validator` states what a request must look like, and holds the `Responder` that answers when the request doesn't pass. It brings back, in a new form, what LHTTP-007 asked of routes until it was withdrawn.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 14 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Why validators again](#2-why-validators-again)
3. [A validator](#3-a-validator)
4. [Checking the request's shape](#4-checking-the-requests-shape)
5. [Conditions](#5-conditions)
6. [When a validator fails](#6-when-a-validator-fails)
7. [Where validators run](#7-where-validators-run)
8. [Events](#8-events)
9. [How it works](#9-how-it-works)
10. [Changes to existing packages](#10-changes-to-existing-packages)
11. [Alternatives considered](#11-alternatives-considered)
12. [Phases](#12-phases)
13. [Open questions](#13-open-questions)
14. [Accepting the proposal](#14-accepting-the-proposal)

## 1. Summary

An HTTP API has a contract with its clients: which headers a request must carry, what its body looks like, which values go together. Today a script can't state that contract in the listener. It has two ways around it, and neither is the API's own (section 2): a workflow's `Params`, which state what the workflow needs from any caller, and a handler whose responder answers when a condition says the request is wrong.

The proposal adds:

- **`Validator`**: a block in a handler's `Validators`, checked before the handler calls anything. It states the shape of a part of the request, in a block named after the part: `Body`, `Query`, `Headers` or `Path`. It can also give a `condition`, for what a shape can't say.
- **Its `Responder`**: every validator holds the response to a request that doesn't pass it. The responder reads `errors`, what the shape check found wrong, in the form the OpenAPI listener already gives its responders.
- **Reuse**: the listener's `Validators` hold validators with an id, which a handler refers to as `Validator(@id)`, as it does to the listener's handlers and responders.
- **Values of the right type**: query, path and header values arrive as text. A validator converts them to the types its schemas give, and the handlers read them so.
- **An outcome of its own**: a request that a validator refuses ends as `request.rejected`, with the reason `validation`.

Workflows don't change, and stay free of HTTP (WF-009). Core and the runtime don't change either. The manifest and the DSL gain one keyword (section 9).

## 2. Why validators again

**What was withdrawn.** Until 18 November 2026, a route had `Validators`. Each was called with the request's body and answered true or false, and a false one made the listener reply 400 (LHTTP-007). The only type was `JsonSchemaValidator`, a placeholder that accepted every request. When routes got handlers, the requirement was withdrawn: "A route's handlers do that work now, each with a workflow that can reject the request (LHTTP-012)."

**What a script does today.** Three things check a request. Each falls short as the API's contract:

| Today                                              | How it checks                                                                                                                         | Where it falls short                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A workflow's `Params` and `Rules` (WF-002, WF-045) | The handler maps the request to the workflow's parameters, and the workflow rejects those that don't match. The listener answered 400 | It is the workflow's contract with every caller, a schedule and an MCP client included. It sees only what the handler maps, and every rejection got the same 400. Since then, parameters a workflow rejects are the script's mistake, answered with 500 (LSN-009), and no longer check a request at all |
| A handler that only responds (LHTTP-012)           | A first handler has a responder whose condition holds when the request is wrong. When it doesn't hold, the next handler runs          | The condition says what is wrong rather than what is required, and can't state a shape. The log records the refusal as `request.completed`, as it does a request that was answered                                                                                                                      |
| The OpenAPI listener                               | Every request is checked against the document, before the route's handlers                                                            | It needs an OpenAPI document                                                                                                                                                                                                                                                                            |

This is a check written as a handler today:

```text
Handler
  Responders
    Responder
      condition = {{ !(request.body?.until > request.body?.from) }}
      statusCode = 422
      body
        error = "until must be after from"
```

**Two contracts.** `Params` say what a workflow needs, whoever calls it. A validator says what this API accepts from an HTTP client. The two often differ: an API can require a header the workflow never sees, name its fields differently, or be stricter than the workflow it calls. A validator keeps the API's contract in the listener, so that an author who wants the two apart can write them apart, and nothing of HTTP has to reach a workflow (WF-009). A script that checks everything in `Params` works as it does today.

## 3. A validator

```text
HttpListener(api)
  Config
    port = 8080

  // Written once, with an id, and checked where a handler refers to it.
  Validators
    Validator(valid-request-id)
      Headers
        x-request-id: uuid

      Responder
        statusCode = 400
        body
          error = "Invalid request ID"

  Routes
    Route(book)
      method = "POST"
      path = "/bookings"

      Handlers
        Handler
          Validators
            Validator(@valid-request-id)

            Validator
              Body
                from: date
                until: date

              Responder
                statusCode = 422
                body
                  message = "The booking is not valid"
                  errors = {{ errors }}

            Validator
              condition = {{ request.body.until > request.body.from }}

              Responder
                statusCode = 422
                body
                  error = "until must be after from"

          Workflow(@book)
            params
              from = {{ request.body.from }}
              until = {{ request.body.until }}

          Responders
            Responder
              statusCode = 201
              body = {{ workflow }}
```

- **Before the call.** A handler's validators are checked in the order they are written, before the handler maps the parameters of its `Workflow` or `Agent`. The first one the request doesn't pass answers with its `Responder`. Nothing else of the route runs.
- **A shape.** `Headers` and `Body` are schemas, in the notation of a workflow's `Params` ([DSL SPEC, section 13](../../packages/components/dsl/SPEC.md#13-schemas)). `x-request-id: uuid` says that the header is required and holds a UUID.
- **A condition.** The third validator states what a shape can't: that one value comes after another. It is checked only when the two before it passed, so it can rely on `from` and `until` being dates.
- **A response for each.** Every validator says what a client gets when the request doesn't pass it. The second one sends the client what is wrong, from `errors`.
- **Written once.** `valid-request-id` is in the listener's `Validators`, and the handler refers to it. Any other handler of the listener can too.

A validator takes these entries. It must give at least one part or a `condition`, and it may give both:

| Entry                              | Required                            | Meaning                                                        |
| ---------------------------------- | ----------------------------------- | -------------------------------------------------------------- |
| An id, `Validator(name)`           | Only in the listener's `Validators` | The name a handler refers to, and the name in the log          |
| `Body`, `Query`, `Headers`, `Path` | No                                  | The shape of that part of the request (section 4)              |
| `condition`                        | No                                  | An expression that holds for a request that passes (section 5) |
| `Responder`                        | Yes                                 | The response to a request that doesn't pass (section 6)        |

## 4. Checking the request's shape

Each block names the part of the request it checks:

| Block     | Checks            | Its values arrive as                                   | A key the schema doesn't declare         |
| --------- | ----------------- | ------------------------------------------------------ | ---------------------------------------- |
| `Body`    | `request.body`    | A JSON value, a text, or `null` without a body         | Refused, unless the schema is opened     |
| `Query`   | `request.query`   | A text, or a list of texts for a parameter given twice | Refused, unless the schema is opened     |
| `Headers` | `request.headers` | A text, or a list of texts for a header given twice    | Accepted                                 |
| `Path`    | `request.params`  | A text                                                 | Refused: the route's path names them all |

- **The schema language of scripts.** A part is a schema block, as a workflow's `Params` are (DSL-115): the same types, keywords and formats, and `@name` for one of the project's named schemas, as in `Body: @booking`. `tessere validate` checks it as it checks any schema. The same engine checks the values (SCH-032), so a validator and a workflow agree on what a `date` or an `email` is.
- **Every problem.** A validator checks all of its parts, and reports every problem it finds, not the first (SCH-030).
- **Closed, except for headers.** An object accepts only the properties it declares (SCH-006), and `additionalProperties = true` opens it. That holds for `Body`, `Query` and `Path`. `Headers` accepts the headers it doesn't declare without saying so, since every client sends headers a script doesn't know, such as `host` and `user-agent`.
- **Header names in lower case.** A header is declared by its lower-case name, as `request.headers` has it (LHTTP-004).
- **No body.** A request without a body has `null` for it, which a `Body` refuses unless its schema is `nullable`.

### Text becomes the type the schema gives

Query parameters, path parameters and headers are text. The schema engine never converts a value (SCH-031): it leaves that to the listener, which knows the protocol. Without conversion, `page: integer` refuses `?page=2`, because `"2"` is not an integer.

So for `Query`, `Path` and `Headers`, a validator converts a text where its property's schema asks for a number, an integer or a boolean, when the text is written exactly as JSON writes that value: `"2"`, `"1.5"`, `"true"`. This is the rule a component's configuration already follows (FW-003). Nothing else is converted, so `" 2"`, `"0x1F"` and `"yes"` stay text, and are refused as values of the wrong type. A body is never converted, since JSON has types of its own.

A parameter or a header given more than once is a list. A property declared as a list, such as `tag: [string]`, takes a single value as a list of one. Any other property refuses a list.

### What the handlers read afterwards

When a request passes a validator, `request` holds what the validator made of it: the converted values, and the defaults its schemas give.

```text
Handler
  Validators
    Validator
      Query
        page: integer = 1
        size: integer = 20
          maximum = 100

      Responder
        body
          message = "page and size must be whole numbers, and size at most 100"

  Workflow(@list-bookings)
    params
      page = {{ request.query.page }}
      size = {{ request.query.size }}
```

For `GET /bookings?page=2`, the workflow gets `page` as the number 2 and `size` as 20. Without this, the request would pass the validator and the workflow would still be given `"2"`, which its own `page: integer` rejects.

Only what a part declares changes. The `Session` mapping reads the request as it came in, since it runs first (LHTTP-011). The OpenAPI listener treats the parameters its document declares the same way.

## 5. Conditions

A `condition` states what a shape can't: that two values agree, or that a value fits something an earlier handler stored.

- **What it reads.** The execution's values, as every expression of a handler does: `config`, `request`, `session`, `workflow`, `agent` and `vars` (LHTTP-005).
- **When it holds.** A request passes when the condition gives a truthy value, as a responder's condition matches (LHTTP-008).
- **After the shape.** In a validator that also gives parts, the condition is checked only when the parts pass, and reads the converted request. A condition can so rely on the shape, as a `Rule` of `Params` relies on the parameters' schema (WF-045).
- **A condition that can't be evaluated** is a mistake in the script, not in the request: the listener answers 500, and the request ends as `request.failed`. A condition that reads `request.body.until` fails this way for a request without a body. State the shape first, in the same validator or in one before it, or write `request.body?.until`.
- **Not for what needs other data.** Whether a token is valid, or an item is in stock, is a question for a system. A handler asks it by calling a workflow, as today, and answers from its result.

## 6. When a validator fails

**Its `Responder` answers.** Every validator has exactly one, and a validator without one is an error when the script is validated. A validator so always says, at the place it is written, what a client gets.

Inside a validator, a `Responder` takes `statusCode`, `headers` and `body`, as any responder of the listener does, with two differences:

- **No `condition`.** The validator decides whether the responder answers.
- **400 without a `statusCode`.** Any other responder answers 200 when it sets no status (LHTTP-008), which would turn a forgotten `statusCode` into a success.

**It reads `errors`.** Besides the execution's values, the responder reads `errors`: what the validator's parts found wrong. It is a list with one entry for each value that is wrong:

| Key        | Contents                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| `in`       | Where the value is: `body`, `query`, `header` or `path`                                                       |
| `name`     | The parameter or the header, such as `x-request-id`. Absent for the body                                      |
| `path`     | Where the value is inside the parameter or the body, as an expression reads it: `items[0].quantity`, or empty |
| `pointer`  | The same as a JSON Pointer (RFC 6901), with the parameter's name first: `/items/0/quantity`                   |
| `problems` | The problems of the value, each with a `code`, such as `required`, `type` or `format`, and a `message`        |

This is the form the OpenAPI listener gives its responders ([its proposal, section 6](openapi-listener.md#6-errors)), so a response written for one listener works in the other. The codes and the messages are the schema engine's, and a message never shows the value (SCH-030). For the `Body` of section 3 and the body `{ "from": "2026-12-01", "until": "tomorrow", "note": "window seat" }`, `errors` is:

```json
[
  {
    "in": "body",
    "path": "until",
    "pointer": "/until",
    "problems": [{ "code": "format", "message": "until must be a date" }]
  },
  {
    "in": "body",
    "path": "note",
    "pointer": "/note",
    "problems": [{ "code": "unknown", "message": "note is not a property. Available: from, until" }]
  }
]
```

`errors` is undefined when it is the `condition` that doesn't hold: a condition gives true or false, with nothing to list.

**A responder that fails,** such as one whose `body` can't be evaluated, makes the listener answer 500, as a handler's responder does (LHTTP-006).

**One response for several validators.** A validator's `Responder` can't be a reference to one of the listener's, `Responder(@id)`: a reference of that kind stands only in a collection (DSL-106). There are two ways to share a response. Put the responder in a file and import it into each validator (DSL-080). Or share the whole validator, with `Validator(@id)`.

## 7. Where validators run

A handler does its work in steps (LHTTP-012). Validators become the first:

1. **Check the handler's validators, in order.** The first one the request doesn't pass answers, and the request ends.
2. Map the parameters of the handler's call.
3. Run the workflow or the agent, and keep its result.
4. Evaluate `store`.
5. Try the responders.

- **A refused request starts nothing.** The handler's call doesn't run, nor do the handlers after it. A call with a `Stream` hasn't started its stream yet, so the client gets the validator's response as it is (LHTTP-017).
- **Later handlers.** A route's handlers run in order, so the validators of a second handler are checked after the first handler has run. A handler that calls a workflow answers the request (LHTTP-012), so the handlers before it call nothing, and its validators read only what those stored, as `vars`.
- **Reusable validators.** The listener's `Validators` hold validators that each need an id (DSL-109). None is checked unless a handler refers to it, as `Validator(@id)` (DSL-106), exactly as the listener's `Handlers` and `Responders` work (LHTTP-013).
- **Requests that match no route** reach no handler, so no validator checks them. The listener answers them itself, with 404 or 405.

**Checks that several routes share.** Each is a validator of the listener, which the handler that answers refers to, in each route that needs it. A handler that held only validators, and handed a request that passed over to the next handler, gave a set of checks a name; every handler now has at least one responder (LHTTP-012), so the validators move to the handler that answers:

```text
HttpListener(api)
  Validators
    Validator(valid-request-id)
      // ...
    Validator(known-tenant)
      // ...

  Routes
    Route(book)
      method = "POST"
      path = "/bookings"

      Handlers
        Handler
          Validators
            Validator(@valid-request-id)
            Validator(@known-tenant)
          Workflow(@book)
          // ...
```

## 8. Events

Each request still ends in exactly one outcome.

| Event              | Level | When                                                        | What it adds                                                                                                        |
| ------------------ | ----- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `request.rejected` | info  | A validator refused the request, and its responder answered | The reason `validation`; the `validator`, if it has an id; the `handler`; the `statusCode` sent; and the `problems` |
| `request.failed`   | error | A validator's condition couldn't be evaluated               | The reason `validator`, with the `validator`, the `handler` and the `error`                                         |
| `request.failed`   | error | A validator's responder failed                              | The reason `responder`, as for a handler's responder                                                                |

- **`validation` is the OpenAPI listener's reason too,** for a request that doesn't match its document. Its `problems` have the same fields here: each problem's `in`, `name`, `path`, `code` and `message`.
- **A refusal is the client's mistake,** so it is logged at `info`.
- **Any status.** `request.rejected` is described today as answered with a 400. A validator's responder chooses its status, so the event gives the one that was sent.

## 9. How it works

```
Handler ──validators, in order──> Validator ──passes──> the handler's call, store and responders
                                      │
                                      └──doesn't──> its Responder, with errors ──> request.rejected
```

- **`Validator`** is a new class of `@tessere/listener-http`, the script type `HttpListener/Validator`, of the kind `validator`, which Core already defines (CORE-019). It is built with its id, its parts, its condition, its responder and the distribution's formats (`$formats`, SCH-021). Given a request and the execution's values, it says that the request passes, with the request to go on with, or that it doesn't, with the errors.
- **The parts** are schema blocks: the manifest marks each with `x-tessere.schema`, as a step's `Result` is marked, so the DSL reads and checks them with no change. The validator checks values with `checkValue` of `@tessere/schema`, which also applies the defaults. `@tessere/listener-http` gains that package as a dependency.
- **Conversion** is a function of the listener's own, a few lines, with the rule of FW-003. It is in `Parts.ts`, beside `checkPart`, which checks one part and gives its errors.
- **`Responder`, inside a validator,** is a type nested in `Validator`, so that the name means it there (DSL-070). It has no `condition`. Its class, `ValidatorResponder`, is an `HttpResponder` built without one. Its property in the manifest puts `errors` in scope.
- **`Handler`** takes its validators as one more argument. `HttpListener` checks them at the start of `runHandler`. Setting `request` and `errors` on the execution, and answering with a responder, is what it already does for the check of a route that the OpenAPI listener gives it. `CheckError`, the type of an entry of `errors`, is in [src/Http.ts](../../packages/components/listener-http/src/Http.ts) already.
- **At least one.** A validator needs a part or a condition. The manifest can say that a block gives exactly one of some entries, or at most one (`exactlyOne`, `atMostOne`, CORE-018), but not that it gives at least one. The proposal adds `atLeastOne`, which the DSL checks as it checks the other two (DSL-112), so that `tessere validate` reports a validator that checks nothing.

A sketch of the manifest's new type:

```yaml
Validator:
  kind: validator
  export: Validator
  id: optional
  schema:
    type: object
    properties:
      Body: { x-tessere: { schema: true } }
      Query: { x-tessere: { schema: true } }
      Headers: { x-tessere: { schema: true } }
      Path: { x-tessere: { schema: true } }
      condition: { x-tessere: { expression: runtime } }
      Responder: { x-tessere: { component: { type: Responder }, scope: [errors] } }
    required: [Responder]
    additionalProperties: false
    x-tessere: { atLeastOne: [Body, Query, Headers, Path, condition] }
  construct:
    args: [$id, Body, Query, Headers, Path, condition, Responder, $formats]
```

## 10. Changes to existing packages

| Package                         | Change                                                                                                                                                   | Files                                                                                                                                                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@tessere/listener-http`        | `Validator`; a handler's and the listener's `Validators`; the new reasons of its events; a dependency on `@tessere/schema`                               | `manifest.yaml`, `src/Validator.ts`, `src/Parts.ts`, `src/Handler.ts`, `src/HttpListener.ts`, `package.json`, `tsconfig.json`, `SPEC.md`, `README.md`                                                                                                                    |
| `@tessere/manifest`             | `atLeastOne`, checked on an instance's values                                                                                                            | `src/Manifest.ts`, `src/Schema.ts`, `SPEC.md`                                                                                                                                                                                                                            |
| `@tessere/dsl`                  | `atLeastOne`, checked and reported as `exactlyOne` is                                                                                                    | `src/Validator.ts`, `SPEC.md`                                                                                                                                                                                                                                            |
| `@tessere/validator-jsonschema` | Removed. Two proposals decided that it goes unless something needs it ([schemas](schemas.md), [OpenAPI listener](openapi-listener.md)), and nothing does | `packages/components/validator-jsonschema`; the `services.yaml` of the Standard Distribution, `packages/qa` and `examples/extended`; the `package.json` and `tsconfig.json` of the Standard Distribution and `packages/qa`; the root `tsconfig.json`; `scripts/test.mjs` |
| `@tessere/listener-openapi`     | None to its types: its handlers take no validators (section 13). The test that compares its manifest with the HTTP listener's says so                    | `manifest.yaml`, `src/Manifest.test.ts`                                                                                                                                                                                                                                  |
| `packages/qa`                   | An end-to-end test of a route with validators (NFR-019)                                                                                                  | `packages/qa`                                                                                                                                                                                                                                                            |
| Examples                        | The extended example uses validators                                                                                                                     | `examples/extended`                                                                                                                                                                                                                                                      |
| Documentation                   | The Reference, the User Guide, the Internals and the logger SPEC's events                                                                                | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md`                                                                                                                                                                     |

## 11. Alternatives considered

- **Handlers only, as today.** A first handler can already refuse a request (section 2). It needs no new concept, but it can't state a shape, its conditions are written the wrong way round, and the log can't tell a refusal from an answer.
- **`Params` and `Rules` only.** They check what a workflow receives, for every caller, which is their strength. But they are the workflow's contract. An API's own rules would have to go into the workflow, and a header it doesn't need would have to be mapped to a parameter only to be checked.
- **JSON Schema,** as the withdrawn `JsonSchemaValidator` took it, and as the first sketch of this proposal wrote it: `schema = {{ type = "integer" ... }}`. Scripts would have two schema languages, which the [schema proposal](schemas.md) set out to prevent, and `{{ }}` holds an expression, not data.
- **A `value` and one schema,** as in `value = {{ request.body.age }}` with a schema below it. It can check any value. But the listener then doesn't know which part of the request it checks, so it can't convert text, can't leave headers open, and can't say where a problem is. The expression can also fail.
- **An optional `Responder`,** with the listener's 400 answering when a validator has none, which a `bad-request` responder replaces (LHTTP-015). It gives one response format for all validators. But a validator would no longer say what a client gets, and a reader would have to look for it elsewhere.
- **A `Responders` collection,** as a handler has. A reference to one of the listener's responders would work in it, and so would conditions. It costs a level of indentation in every validator, for a choice between responses that a validator rarely has to make.
- **The response on the validator itself,** as `statusCode`, `headers` and `body`. The shortest form. But two types would then hold the attributes of a response, and each would have to be kept in step with the other.
- **`rule` for the check.** Every other expression that gives true or false is a `condition`, and `Rule` is already a block of `Params`.
- **Validators on the route,** as before the withdrawal, or on the listener, for every route. A handler is where a script says what happens to a request, in order. The handler that answers refers to the listener's validators by id, which gives several routes the same checks (section 7), without a second place to look for them.
- **Collecting the failures of all validators** into one response. Each validator has a response of its own, so only one can answer. A validator that checks several parts already reports all their problems.
- **Helpers for formats,** such as a function that says whether a text is a UUID. The schema language's formats check these (SCH-020), and a distribution adds its own (SCH-021).

## 12. Phases

| Phase                         | Contents                                                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Validators                 | `Validator` with parts, conversion, `condition` and its `Responder`; `errors`; reusable validators; the events; `atLeastOne`; their tests           |
| 2. Examples and documentation | The extended example; the Reference, the User Guide, the Internals and the logger SPEC; an end-to-end test; `@tessere/validator-jsonschema` removed |
| When accepted                 | The requirements of section 14                                                                                                                      |
| Later                         | Section 13                                                                                                                                          |

## 13. Open questions

- **Checking what expressions read of `request`.** The DSL checks what an expression reads of `workflow` against the workflow's `Result` (DSL-122). With a `Body`, it could check `request.body.nmae` the same way. It needs a rule for which validator's schema applies, since a handler can have several.
- **The OpenAPI listener.** Its document checks the shape of every request, so it takes no validators here. Should its handlers take validators with a `condition` only, for what a document can't say?
- **Parameters a workflow rejects.** The [schema proposal](schemas.md) decided that the listener's 400 would present the errors of the rules that don't hold, which was never built. Should those reach a `bad-request` responder as `errors`, in the form of section 6?
- **Validators for every route.** A check that every request must pass, such as a request id, is written in each route, through a shared handler (section 7). Should the listener take validators that apply to all of its routes, and would they also check a request that matches no route?
- **Header names written in upper case.** `X-Request-Id: uuid` never matches, since header names are lower case (LHTTP-004). `tessere validate` can't say so today: a manifest can't constrain the names of a schema's properties.
- **Unknown query parameters.** `Query` refuses a parameter it doesn't declare, as the schema language closes every object. Clients and proxies add parameters of their own more often than they add body fields. Should `Query` be open without saying so, as `Headers` is?
- **Cookies.** `request` has no cookies in the HTTP listener, so there is no `Cookies` part. The OpenAPI listener reads them.
- **A validator in several places.** One validator can be referred to by many handlers. How a debugger shows it is open for every reused definition ([OQ-18](../../SPEC.md#oq-18-reusing-definitions)).

## 14. Accepting the proposal

If the proposal is accepted:

- New requirements are added to the [listener-http SPEC](../../packages/components/listener-http/SPEC.md), from LHTTP-021 on: a handler's validators and when they are checked, the parts and what each checks, conversion, what `request` holds afterwards, conditions, the required responder with its status and `errors`, reuse, and the events. They get their ids then, since ids are never reused. LHTTP-007 stays withdrawn, and its note points to them.
- LHTTP-012 gets the validators as the first step of a handler. LHTTP-006 says that a validator's condition that can't be evaluated is answered with 500. The table of types in section 1 of that SPEC gains `HttpListener/Validator` and its `Responder`.
- CORE-018 and DSL-112 gain `atLeastOne`. DSL-092's table of what expressions read adds `errors` for a validator's responder.
- The [logger SPEC](../../packages/components/logger/SPEC.md) describes the reasons `validation` and `validator` of the HTTP listener's events without referring to a draft.
- [OQ-2](../../SPEC.md#oq-2-expression-language) says that validating data from outside is "the job of the route's validators and of the author": it names the handler's validators instead. [OQ-23](../../SPEC.md#oq-23-ids-of-nested-definitions) notes that validators take an optional id, which the listener's own require.
- The open questions of section 13 become open questions of the specification.
