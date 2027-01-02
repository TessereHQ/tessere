---
description: >-
  Read it before you write a step that queries or changes another system's GraphQL API: the documents and the API's
  schema, variables that are missing or null, errors in an answer that came with the status 200, what fails the step,
  what is tried again, and how to mock an answer in a test.
---

# Calling a GraphQL API

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type GraphqlConnector` lists its settings, what a step's `options` take, and what the step stores. This one borrows books from other libraries:

```tess
GraphqlConnector(union)
  Config
    endpoint = {{ config.union_url }}
    // The API's schema, against which documents and variables are checked.
    schema = %file("union.graphql")%
    // For each attempt, and only a query gets a second one.
    timeout = 5_000
    retryCount = 1
    // Sent with each call.
    headers
      authorization = "Bearer {{ config.union_token }}"
  Queries
    Query(find-title)
      document = "query FindTitle($isbn: ID!) { title(isbn: $isbn) { name holdings { library available } } }"
    Query(request-loan)
      document = "mutation RequestLoan($input: LoanInput!) { requestLoan(input: $input) { number } }"
```

```tess
ConnectorStep(found)
  connector = @union
  options
    query = @find-title
    variables
      isbn = {{ params.isbn }}

// An answer with errors is stored like any other. The log shows them
// only at debug.
LogStep(errors)
  condition = {{ state.found.errors.length > 0 }}
  level = "warn"
  message = "The union catalogue answered with errors"
  data
    errors = {{ state.found.errors }}

HaltStep(unavailable)
  condition = {{ state.found.errors.length > 0 }}
  resolver
    outcome = "unavailable"

HaltStep(unknown)
  condition = {{ state.found.data.title === null }}
  resolver
    outcome = "unknown-title"
// ...
ConnectorStep(loan)
  connector = @union
  options
    query = @request-loan
    variables
      input
        reference = {{ params.id }}
        isbn = {{ params.isbn }}
        library = {{ state.holding.library }}
        // Left out when undefined: the API's default holds then.
        weeks = {{ params.weeks }}
        note = {{ params.note }}

DataStep(result)
  resolver = {{
    const { data, errors } = state.loan
    if (errors.length > 0) {
      // The codes are the API's own.
      const refused = errors[0].extensions?.code === "LOAN_REFUSED"
      return { outcome: refused ? "refused" : "unavailable" }
    }
    return { outcome: "requested", number: data.requestLoan.number, library: state.holding.library }
  }}
```

## Documents and the schema

- **Only starting the service checks the documents.** `validate` doesn't read them, and a test with a mock passes with a field that the API doesn't have. So give the `schema`, write each document as a `Query`, and start the service once: that needs no answer from the API. A step's own `document` is only checked when it is first sent.
- The `schema` is the API's SDL, and not the JSON that introspection gives. The connector doesn't fetch it: turn that JSON into SDL, or ask the user for it. The types that your documents use are enough. Without a `schema`, only the syntax is checked before a document is sent.
- A directive that the SDL uses and doesn't declare, such as `@key`, stops the start. Add its `directive` line to your copy.
- A document can't be an expression: what changes goes in `variables`. A long one is a file, `%file("find-title.graphql")%`, which holds the fragments that it uses, since it doesn't see those of another `Query`.

## Variables

- **`undefined` is left out,** so that a default holds, and **`null` is sent,** which a mutation may take as an order to clear the value.
- **Nothing is converted.** `"5"` for an Int fails the step with `GRAPHQL_INVALID_REQUEST`, before anything is sent. A scalar of the API's own, such as `Date`, isn't checked.
- **Nothing reports a misspelt name of an optional variable:** the API ignores it.

## The answer

- **Errors don't fail the step,** whatever the status, which is often 200. Check `errors` before you read `data`, which is `null` when the API refused the whole request.
- **There may be both:** a field that failed is `null` in `data`, and the `path` of its error names it. If the rest is of use, decide by the `path`.
- **The step fails, and the workflow with it,** when nothing answers, with `GRAPHQL_CALL_FAILED`, and when the answer isn't GraphQL's, with `GRAPHQL_INVALID_RESPONSE`: the page of a gateway, or a 401 such as `{"message":"Bad credentials"}`. No step can turn that into an `outcome`.
- **A mutation that failed this way may have been done.** So give it an id that stays the same when the caller tries again, if the API takes one, as `reference` here.
- `retryCount` tries a query again when nothing answers, or when the answer says it is JSON but can't be parsed. It doesn't after any other answer, such as a 429 or a 503 that can be read. It never tries a mutation again.
- Write the `endpoint` that answers itself: a redirect with 301 or 302 turns the `POST` into a `GET`, and the step fails.

## What it doesn't do

There are no subscriptions, uploads, batches or persisted queries. Nothing follows a cursor to the end, as no step repeats until `hasNextPage` is false, and a workflow can't call itself: ask for the largest page that the API gives, and tell the user what is beyond it.

## In tests

```tess
Connector(@union)
  Call
    request
      query = @request-loan
    response
      data
        requestLoan = null
      errors
        - message = "This reader has too many loans"
          path = ["requestLoan"]
          extensions
            code = "LOAN_REFUSED"
```

- **A mock compares nothing with the schema,** neither the variables nor the `data`. So take the names in `data` from the document, and give the `variables` in the `request` of at least one test of each query.
- For a call that fails, give an `error` with its `code`, such as `GRAPHQL_CALL_FAILED`.
