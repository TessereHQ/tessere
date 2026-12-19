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
  resolver = {{ util.std.date.subtract(util.std.date.add(params.day, { months: params.months }), { days: 1 }) }}
```

- **`util.std.date`, Tessere's own, gives text of the kind it is given.** A plain date stays one, `2026-06-14`, which a schema that asks for a `date` takes, and plain dates and plain date-times sort as text. A date-time, such as what `fromEpoch` gives, is refused where a `date` is asked for: `util.std.date.toPlainDate(time, "Europe/Amsterdam")` gives its day. Instants don't sort as text, since a fraction of a second is written only as far as it goes, and offsets differ: compare them, and zoned date-times, with `util.std.date.compare`, `isBefore` and `isSame`, which take two moments as the instants they are, whatever their time zones.
- **A moment's day is its time zone's:** half past midnight on 1 March in Amsterdam, `2026-03-01T00:30:00+01:00`, is 28 February in UTC. Text that isn't a date, such as `31-12-2026` or `2026-02-30`, fails the expression, so let a schema ask for a `date` first, or ask `util.std.date.isValid(text)`.
- **`util.lodash` is for what JavaScript lacks here:** `groupBy`, `keyBy`, `sumBy`, `minBy`, `uniqBy`, `orderBy`, `times`, `chunk`, `cloneDeep`, `isEqual`, and `round(1.005, 2)`, which is 1.01 where `Math.round` makes it 1. A list has its own `map`, `filter` and `find`. `set`, `merge` and `assign` can't change what an expression is given, and don't say so: start from a new object, `util.lodash.merge({}, params, more)`. There is no `util.lodash(list)`.
- **`util.jsonpath(data, "$..sku")`** finds a key at any depth. It gives a list, also of one match, and `[]` for a query with a mistake.
- **`util.std.base64.encode`**, Tessere's own, takes only text, so `JSON.stringify` an object first. A connector that logs in encodes the user and the password together: `"Basic {{ util.std.base64.encode(config.user + ':' + config.password) }}"`.

## The other engines

`(mus){{ }}` is a Mustache template, for an HTML file or mail rather than a terminal. `(pour){{ }}` is CoffeeScript, with the same helpers as JavaScript: use it only where the user does.
