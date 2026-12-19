---
description: >-
  Read it before you write a call of another system's HTTP API: credentials, the query and the body, what to check of
  the answer before you read it, timeouts and retries, what happens when the system doesn't answer, and how to mock it
  in a test.
---

# Calling an HTTP API

A connector is declared once, directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type HttpConnector` lists its settings, what a step's `options` take, and what the step stores.

```tess
HttpConnector(wholesaler)
  Config
    baseUrl = {{ config.wholesaler_url }}
    // For each attempt, so a call takes 10 seconds at most, and the delays.
    timeout = 5_000
    retryCount = 1
    retryDelay = 500
    // Sent with each call.
    headers
      authorization = "Bearer {{ config.wholesaler_token }}"
```

The root block's `Config` takes the token from a `%secret(NAME)%`, and the address from an `%env(NAME, "default")%`, so that you can run the script against a stand-in server of your own.

## A call

```tess
Steps
  ConnectorStep(book)
    connector = @wholesaler
    options
      method = "GET"
      path = "/books"
      // Encoded for you, as a path is not.
      query
        isbn = {{ params.isbn }}

  // A 404 is a response like any other, so the step didn't fail.
  HaltStep(unknown)
    condition = {{ state.book.status === 404 }}
    resolver
      outcome = "unknown-book"

  // Any status but 200 says nothing about the book.
  HaltStep(unavailable)
    condition = {{ state.book.status !== 200 }}
    resolver
      outcome = "unavailable"

  ConnectorStep(order)
    connector = @wholesaler
    options
      method = "POST"
      path = "/orders"
      // For this call, beside the connector's.
      headers
        idempotency-key = {{ params.id }}
      // Sent as JSON, without the note if there is none.
      body
        book = {{ state.book.data.id }}
        copies = {{ params.copies }}
        note = {{ params.note }}

  DataStep(result)
    resolver = {{
      const { status, data } = state.order
      if (status === 201) {
        return { outcome: "ordered", number: data.number, title: state.book.data.title }
      }
      return { outcome: status === 409 ? "sold-out" : "unavailable" }
    }}
```

- **An error status doesn't fail the step.** Check `status` before you read `data`, or the script goes on with `undefined`. Let the workflow give an `outcome` for each answer that its caller must tell apart, and the listener a status for each, such as a 502 for `unavailable`.
- `data` is the parsed JSON, or text for another type of content. An empty body is `""`.
- `headers` have names in lower case, and a value with a comma in it is a list.
- Redirects are followed.

## What is sent

- **`path` goes after `baseUrl` as it is.** With `path = "/books/{{ params.id }}"`, an id such as `1?all=1` or `a/b` calls another address, with your credentials. Put such a value in `query`, or where the API wants it in the path, encode it: `path = "/books/{{ util.std.url.encode(params.id) }}"`. Encoding leaves `..` as it is, so also let a `pattern` refuse what isn't an id where it comes in, such as `pattern = "[A-Za-z0-9_-]+"` in the validator of a route. The whole text must match it.
- **In a `query`, `undefined` and `null` are sent as those words,** and a list as `1,2`: write `page = {{ params.page ?? 1 }}`. In a `body` and in `headers`, what is `undefined` is left out.
- **Give `body` the value itself,** not what `JSON.stringify` gives, which is sent as plain text, or as a JSON string with a JSON `content-type`.
- For a form, give the step the header `content-type = "application/x-www-form-urlencoded"`, and an object as `body`. Any other type needs a text.
- A call's `headers` replace the connector's of the same name, such as `authorization = "Bearer {{ params.token }}"` for a token of the caller's own.
- Calls that don't need each other run at once in a `BundleStep` with `concurrent = true`, and one call for each item of a list in a `ForEachStep` with a `concurrency`.

## When the system doesn't answer

**The step fails, and the workflow with it,** when nothing answers within `timeout`, the connection is refused or lost, or a JSON answer can't be parsed. No step after it runs, so `unavailable` above covers a 503, but not a system that is down: over HTTP, the client then gets a 500. No step can turn that into an `outcome`. If the user wants a 502 there too, the listener has to give it, with a responder in place of its own 500.

- `retryCount` tries such a call again, but never a `POST` or a `PATCH`, which might be done twice. It doesn't try again for an error status, such as a 503.
- `timeout` is 30 seconds unless you set it. It and the retries hold for all calls of a connector, so a call that needs others gets a connector of its own, with the same `baseUrl`.
- The log has the reason, in the event `call.failed`. The error that a test sees only says `Failed to execute HTTP request`.

## In tests

```tess
Connector(@wholesaler)
  Call(order)
    times = 1
    request
      method = "POST"
      path = "/orders"
      headers
        idempotency-key = "7f0c5a52-7c1e-4d64-9d2c-0b1a5a1f3c11"
      body
        book = 81
        copies = 3
    response
      status = 201
      data
        number = "W-1"
```

- **The `request` is what the step's `options` write:** the `path` with or without its first `/` as there, without the `baseUrl`, and without the connector's own `headers`. So no test sees a wrong address or a wrong token: run the script against the real system, or say that you didn't.
- The `response` needs a `status`. Without `data`, the step stores `null` there, of which `state.book.data.id` fails.
- Mock each status that the workflow tells apart, as `response`, and no answer as `error`:

```tess
Call
  error
    message = "Failed to execute HTTP request"
```
