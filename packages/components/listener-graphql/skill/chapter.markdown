---
description: >-
  Read it before you write or change a GraphQL API: which fields need a resolver, how arguments and results fit their
  types, errors that a client can act on, what null does to the fields around it, checking who asks, what clients can't
  do here, and how to test a query.
---

# GraphQL services

`tessere export components --type GraphqlListener` lists what the listener takes, and `--type GraphqlListener.Query`, `.Type.Field`, `.Handler` and `.Error` its parts. The schema is a file beside the script, which you write. This is from a public library's catalogue:

```graphql
type Query {
  book(isbn: ID!): Book
  books(search: String, kind: Kind, first: Int! = 20): [Book!]!
}
# ...
type Mutation {
  reserve(isbn: ID!): Reservation
}
```

```tess
GraphqlListener(catalogue)
  Config
    port = {{ config.port }}
    schema = %file("catalogue.graphql")%
    introspection = {{ config.introspection === "true" }}

  Queries
    // Without a value, the field gets the workflow's result.
    Query(book)
      Workflow(@find-book)
        params
          isbn = {{ args.isbn }}
    Query(books)
      Handlers
        Handler
          Errors
            Error
              condition = {{ args.first < 1 || args.first > 100 }}
              message = "first is from 1 to 100"
              code = "BAD_USER_INPUT"
      Workflow(@list-books)
        params
          // Clients send null for what they leave empty.
          search = {{ args.search ?? undefined }}
          kind = {{ args.kind ?? undefined }}
          first = {{ args.first }}

  Mutations
    Mutation(reserve)
      Handlers
        Handler(@reader)
      Workflow(@reserve-book)
        params
          isbn = {{ args.isbn }}
          reader = {{ vars.reader.name }}
      // The first whose condition holds answers instead of the value.
      Errors
        Error
          condition = {{ workflow.outcome === "unknown-book" }}
          message = "The library has no book {{ args.isbn }}"
          code = "NOT_FOUND"
        // ...
      value = {{ workflow.reservation }}

  Resolvers
    Type(Book)
      Field(available)
        Workflow(@count-available)
          params
            isbn = {{ parent.isbn }}
```

## Which field runs what

A resolver runs its `Handlers`, then its call, then its `Errors`, and then gives its `value`.

- **Every field of `Query` and `Mutation` needs a resolver.** One without answers `Not implemented`, and only a warning in the log says so when the service starts.
- **Any other field reads the property of its name** from the object above it. If that isn't there, as after a misspelling, the field is `null` without a word, or fails if its type has a `!`. A property that the schema doesn't have is never sent, so the workflow may give more, such as a key that a `Field` reads from `parent`.
- **A `Field` runs once for each object, all at once:** a list of 100 books calls `count-available` 100 times, and nothing here batches them. If the workflow that gives the list can give the property too, let it.
- `vars` and `workflow` belong to one field. The fields below it only get its value, as `parent`.

## Arguments

The listener checks them against the schema first, and answers 422 if they don't fit. What is left to you:

- **An optional argument may be `null`,** which `Params` refuse, also inside an input object. Write `?? undefined`, or `nullable = true` in the `Params`.
- **What `Params` refuse is an `Internal error`,** as a mistake of the script. So check in a handler what the schema can't say, such as a range or a pattern.
- **An `ID` is always text,** also when the client sends `12`, so it equals no number in your data. An Int has 32 bits: larger numbers are an ID or a String.
- A `scalar Date` of your own takes anything, in arguments and in results.

## Values and null

- **Nothing is converted.** `"5"` for an Int, a text that isn't in the enum, or one value for a list fails the field. A union or an interface needs `__typename` in the object.
- **`null` in a field with a `!` makes the object around it `null`,** and so on up to `data`. Here, one bad item loses the whole list of `books`, and an error in `books` loses the answer to `book` in the same query too. So leave the `!` off each field that may end with an error, as on `reserve`.

## Errors

- **The status doesn't say what went wrong,** and there is no 401 or 404 for a field. An answer with errors has the status 294 for a client whose `accept` header names `application/graphql-response+json`, and 200 for any other. Clients tell errors apart by `code`, such as `UNAUTHENTICATED`, `FORBIDDEN`, `BAD_USER_INPUT` or `NOT_FOUND`, so give each `Error` one. Its `condition` holds always if you write it in quotes.
- **Whatever fails is `Internal error`** to the client, and the reason is only in the log, in `field.failed`. An `Error(internal)` in the listener's own `Errors` replaces it for every field, for example with `reference = {{ session.id }}` in its `extensions`, which each log record of the request has, and its span. While telemetry is on, every span of the request's run holds the values of the listener's `Session`, each as `tessere.session.<name>`: keep credentials and personal data out of it. Written as a map, `traced` puts values of your own on the span, as `tessere.traced.<name>`, such as `client = {{ request.headers["x-client"] }}`, and a `Query`, `Mutation` or `Field` takes one for its field's span, such as `order = {{ args.id }}`. Neither reads `vars`, `authorization`, `cookie` or a header like them, which `validate` refuses.

## Who asks

```tess
Handlers
  Handler(reader)
    Workflow(@find-reader)
      params
        card = {{ request.headers["x-library-card"] }}
    store
      reader = {{ workflow.reader }}
    Errors
      Error
        condition = {{ workflow.reader === null }}
        message = "Send a valid card in x-library-card"
        code = "UNAUTHENTICATED"
```

- **A handler runs only where a resolver names it,** as `Handler(@reader)`, so a resolver that doesn't is open to everybody. One request that asks for three fields that do runs it three times.
- **Protect the field that holds the secret,** not only the query above it: each path to a book leads to all its fields. A `Field` takes `Handlers` too.

## What clients can't do

- There is only `POST` with JSON: no `GET`, subscriptions, `@defer`, batches, persisted queries or uploads. Federation's directives, such as `@key`, stop the start unless the schema declares them.
- **Introspection is off,** so tools that read the schema get a 422: `introspection = true` lets them. `graphiql = true` turns it on too, and shows GraphiQL to a browser that opens the path. Take both from the environment, as above, and leave them off in production.
- A query deeper than 10 fields is refused, unless you set `maxDepth`. Nothing limits how long it takes, and only the size of a request, 1 MiB, how many fields it asks for. So give each list a limit, as `first` has.
- The listener needs a port of its own, speaks no TLS, and sends no CORS headers. If a page from another origin needs it, say that a gateway must add them. A health check is a `POST` of `{ __typename }`.

## In tests

```tess
Test(needs-a-card)
  Listener(@catalogue)
    event
      query = "mutation { reserve(isbn: \"9780141441146\") { place } }"
  Expect
    reply
      status = 294
      data
        reserve = null
      errors
        - message = "Send a valid card in x-library-card"
          extensions
            code = "UNAUTHENTICATED"
```

- **`validate` doesn't read the schema.** A mistake in it, or a resolver for a field that it doesn't have, shows in a test of the listener, or when the service starts. Query every field in at least one test, with each value that you expect: a misspelt property is `null`, which no status shows.
