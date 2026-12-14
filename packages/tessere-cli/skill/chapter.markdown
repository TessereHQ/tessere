---
description: >-
  Read it before you write a script, and when the tessere-cli command isn't there: installing it with npm or Docker,
  where an id and today's date come from, what the helpers on util are for and where they go wrong without a word, and
  when to use the Standard Distribution instead.
---

# The CLI Distribution

Its scripts are apps, which run once for a command line, and end. What keeps running, and answers requests or messages or has a schedule of its own, is a service: a script of the Standard Distribution, `@tessere/tessere`, with the command `tessere`. Neither command runs the other's scripts.

## Install the command

Ask the user which of these they want, and wait for the answer:

```bash
# npm, with Node.js 24 or later: node_modules/.bin/tessere-cli, in the project. With -g, tessere-cli everywhere.
npm install @tessere/tessere-cli

# Docker: the script of the Standard Distribution, ./tessere-cli here, which runs the image that the variable names.
curl -fsSL -o tessere-cli https://raw.githubusercontent.com/TessereHQ/tessere/main/packages/tessere/docker/tessere
chmod +x tessere-cli
export TESSERE_IMAGE=ghcr.io/tesserehq/tessere-cli:latest
```

- **Docker needs the variable each time:** without it, the script runs the Standard Distribution, which refuses an app. Where your shell doesn't keep it, write it before the command, `TESSERE_IMAGE=ghcr.io/tesserehq/tessere-cli:latest ./tessere-cli test --path .`.
- **Docker sees** the environment, and the home folder and the current one at their own paths. A file elsewhere, such as in `/tmp`, isn't there, unless you set `TESSERE_DOCKER_OPTS="-v /tmp/shop:/tmp/shop"`. On Linux, a database on the machine is at `localhost`, and in Docker Desktop, unless its host networking is on, at `host.docker.internal`, with `TESSERE_NETWORK=bridge`.
- **Kafka, with npm.** Kafka's client downloads its binary in an install script, which npm 12 runs only when it is allowed. Without it, only an app with a Kafka block doesn't start, for any of its commands, and its error says what to run. With `-g`, add `--allow-scripts=@confluentinc/kafka-javascript`.

## Ids and the time

A workflow can make neither: `validate` refuses `util.uuid()` in its steps, and the current time is nowhere, also not in a command. Make ids in the `params` of the command's call, and take the time as an argument:

```tess
Workflow(@make-vouchers)
  params
    // A workflow can make neither an id nor the time.
    ids = {{ util.lodash.times(Number(command.options.count), () => util.uuid()) }}
    day = {{ command.arguments.day }}
    months = {{ Number(command.options.months) }}
```

```bash
tessere-cli run --script src/index.tess -- make --day "$(date +%F)" --count 3
```

## The helpers on util

```tess
DataStep(until)
  resolver = {{ util.date(params.day).add(params.months, "month").subtract(1, "day").format("YYYY-MM-DD") }}
```

- **A `util.date` is an object, not text.** In a result, or in the `params` of a call, a schema refuses it, or its insides come out as JSON. `validate` doesn't see it, and the log shows text all the same. End with `.format("YYYY-MM-DD")` or `.toISOString()`, also in a template.
- **Compare it with another `util.date`,** in `isBefore`, `isSame` and `diff`. They read text in the time zone of the machine, so that a test passes on one and fails on the next. Two dates are never `===`.
- **It is in UTC,** without other time zones: half past midnight on 1 March in Amsterdam is 28 February. It reads ISO text and milliseconds, and makes `Invalid Date` of `31-12-2026` without an error, so let a schema ask for a `date` first.
- **`util.lodash` is for what JavaScript lacks here:** `groupBy`, `keyBy`, `sumBy`, `minBy`, `uniqBy`, `orderBy`, `times`, `chunk`, `cloneDeep`, `isEqual`, and `round(1.005, 2)`, which is 1.01 where `Math.round` makes it 1. A list has its own `map`, `filter` and `find`. `set`, `merge` and `assign` can't change what an expression is given, and don't say so: start from a new object, `util.lodash.merge({}, params, more)`. There is no `util.lodash(list)`.
- **`util.jsonpath(data, "$..sku")`** finds a key at any depth. It gives a list, also of one match, and `[]` for a query with a mistake.
- **`util.base64.encode`** takes only text, so `JSON.stringify` an object first. A connector that logs in encodes the user and the password together: `"Basic {{ util.base64.encode(config.user + ':' + config.password) }}"`.

## The other engines

`(mus){{ }}` is a Mustache template, for an HTML file or mail. It isn't for a terminal: it writes `&` as `&amp;`, unless the name is in three braces, and keeps the indentation of the script. It can't compute and has no `util`, so compute in a step before it. `(pour){{ }}` is CoffeeScript, with the same helpers: use it only where the user does.
