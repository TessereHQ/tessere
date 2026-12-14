---
description: >-
  Read it before you write a script, and when the tessere command isn't there: installing it with npm or Docker, where
  an id and the time come from, what the helpers on util are for and where they go wrong without a word, HTML, and when
  to use the CLI Distribution instead.
---

# The Standard Distribution

Its scripts are services, which wait for requests, messages or times. A tool that somebody runs in a terminal, and that ends, is an app: a script of the CLI Distribution, `@tessere/tessere-cli`, with the command `tessere-cli`. Neither command runs the other's scripts.

## Install the command

Ask the user which of these they want, and wait for the answer:

```bash
# npm, with Node.js 24 or later: node_modules/.bin/tessere, in the project. With -g, tessere everywhere.
npm install @tessere/tessere

# Docker: a script, ./tessere, that runs each command in the image.
curl -fsSL -o tessere https://raw.githubusercontent.com/TessereHQ/tessere/main/packages/tessere/docker/tessere
chmod +x tessere
```

- **Kafka, with npm.** Kafka's client downloads its binary in an install script, which npm 12 runs only when it is allowed. Without it, only a service with a Kafka block doesn't start, and its error says what to run. With `-g`, add `--allow-scripts=@confluentinc/kafka-javascript`.
- **Docker sees** the environment, and the home folder and the current one at their own paths. A file elsewhere, such as in `/tmp`, isn't there, unless you set `TESSERE_DOCKER_OPTS="-v /tmp/shop:/tmp/shop"`.
- **A service's port,** with Docker, is the machine's own on Linux, and a database on the machine is at `localhost`. In Docker Desktop, unless its host networking is on, run the service with `TESSERE_NETWORK=bridge TESSERE_DOCKER_OPTS="-p 8080:8080"`, and the database is at `host.docker.internal`.

## Ids and the time

A workflow can make neither: `validate` refuses `util.uuid()` in its steps, and the current time is nowhere. Whatever starts the workflow passes them:

```tess
Schedule(remind)
  cron = "0 7 * * *"
  Workflow(@remind-customers)
    params
      // A workflow can make neither.
      batch = {{ util.uuid() }}
      today = {{ schedule.date }}
```

An HTTP request doesn't say when it came. Let the client send the time, or a database set it, with `now()`. In `Config`, `util.uuid()` gives one id for as long as the service runs.

## The helpers on util

```tess
DataStep(late)
  resolver = {{
    const late = state.unpaid.data
      .map((invoice) => ({ ...invoice, due: util.date(invoice.sent_on).add(config.days_to_pay, "day") }))
      .filter((invoice) => invoice.due.isBefore(util.date(params.today)))
    return Object.entries(util.lodash.groupBy(late, "customer")).map(([customer, invoices]) => ({
      customer,
      invoices: invoices.map((invoice) => invoice.number),
      // Text: the date itself would be refused by the Result.
      since: util.lodash.minBy(invoices, "due").due.format("YYYY-MM-DD"),
      total: util.lodash.round(util.lodash.sumBy(invoices, "amount"), 2)
    }))
  }}
```

- **A `util.date` is an object, not text.** In a result, or in the `params` of a call, a schema refuses it, or its insides come out as JSON. `validate` doesn't see it, and the log shows text all the same. End with `.format("YYYY-MM-DD")` or `.toISOString()`, also in a template.
- **Compare it with another `util.date`,** in `isBefore`, `isSame` and `diff`. They read text in the time zone of the machine, so that a test passes on one and fails on the next. Two dates are never `===`.
- **It is in UTC,** without other time zones: half past midnight on 1 March in Amsterdam is 28 February. It reads ISO text and milliseconds, and makes `Invalid Date` of `31-12-2026` without an error, so let a schema ask for a `date` first.
- **`util.lodash` is for what JavaScript lacks here:** `groupBy`, `keyBy`, `sumBy`, `minBy`, `uniqBy`, `orderBy`, `chunk`, `cloneDeep`, `isEqual`, and `round(1.005, 2)`, which is 1.01 where `Math.round` makes it 1. A list has its own `map`, `filter` and `find`. `set`, `merge` and `assign` can't change what an expression is given, and don't say so: start from a new object, `util.lodash.merge({}, params, more)`. There is no `util.lodash(list)`.
- **`util.jsonpath(data, "$..sku")`** finds a key at any depth. It gives a list, also of one match, and `[]` for a query with a mistake.
- **`util.base64.encode`** takes only text, so `JSON.stringify` an object first. A connector that logs in encodes the user and the password together:

```tess
headers
  authorization = "Basic {{ util.base64.encode(config.user + ':' + config.password) }}"
```

## HTML, and the other engines

`(mus){{ }}` is a Mustache template, for HTML and other documents:

```tess
html = (mus){{
  <p>Dear {{item.customer}}, you owe us {{item.total}} euros, since {{item.since}}:</p>
  <ul>{{#item.invoices}}<li>{{.}}</li>{{/item.invoices}}</ul>
}}
```

It escapes what `{{x}}` gives, and not `{{{x}}}`. It can't compute and has no `util`, so compute in a step before it. A misspelt path in it leaves a gap, which nothing reports. `(pour){{ }}` is CoffeeScript, with the same helpers: use it only where the user does.
