# Proposal: the Redis connector

Status: draft, 2026-12-03. Implemented, and unit tested without Redis, with the real client against a stand-in for Redis's server that speaks its protocol, RESP, and end to end, in `packages/qa`, with a script of its own against a Redis of the test's own that keeps its keys in memory. By hand, it first ran against Redis 8 on 2026-12-15; `npm run test:systems redis` tests it against Redis end to end (NFR-024). The specification's requirements wait for the proposal to be accepted (section 13).

This proposal adds `@tessere/connector-redis`, which provides `RedisConnector`: a connector that runs one Redis command for each step that uses it, on keys whose shape the script fixes, with the values a run gives sent only as values. It follows the principles of [the Postgres connector](postgres.md) and [the MongoDB connector](mongodb.md), and uses the declared request of the Postgres proposal (CONN-008) without changing the platform. Reading from Redis as messages arrive, from a stream or a channel, is a listener's work, and a proposal of its own (section 12).

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 13 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Using Redis from a workflow](#2-using-redis-from-a-workflow)
3. [Commands](#3-commands)
4. [Keys](#4-keys)
5. [Values](#5-values)
6. [Why data can't change a command](#6-why-data-cant-change-a-command)
7. [What a step gets](#7-what-a-step-gets)
8. [The connector](#8-the-connector)
9. [Failures](#9-failures)
10. [Changes to existing packages](#10-changes-to-existing-packages)
11. [Alternatives considered](#11-alternatives-considered)
12. [Open questions](#12-open-questions)
13. [Accepting the proposal](#13-accepting-the-proposal)

## 1. Summary

- **`RedisConnector`**, for Redis 6.2 or later and the servers that speak its protocol, such as Valkey, through Redis's own client for Node.js, [`@redis/client`](https://github.com/redis/node-redis), the core of node-redis: MIT, written in JavaScript, with no dependencies. Its example runs Redis 8.
- **One command for each step**, among 37 of strings, counters, expiry, hashes, lists, sets, sorted sets, Pub/Sub and streams, named as Redis names them: `command = "HGETALL"`. The command, and the options that change what it does, such as `condition = "NX"`, are written in the script and are never an expression, and `tessere validate` checks them against the connector's request.
- **Keys of a fixed shape**: a key is a text written in the script, or a list of parts, `key = ["cart", {{ params.customer }}]`, which the connector joins with `:`. A part a run gives can't add a `:` of its own, so data never reaches a key of another shape (section 4). `keyPrefix` puts every key of a connector under one prefix, such as `shop:`.
- **Values that stay values**: each value a run gives is one argument of the command, written as text or as JSON (`format`), never an option, a key or a command (section 6).
- **One response**, `{ value }`: Redis's answer as JSON data, the same for every command (section 7).
- **Safe by default**: a timeout for each attempt, retries only when nothing can have run, or for a read, `readOnly`, a limit on the items a step gets, and events and errors that never hold a key or a value.

## 2. Using Redis from a workflow

A connector names the server. A password, or a `url` that holds one, comes from a secret:

```text
Config
  redis
    url = %env(REDIS_URL, "redis://127.0.0.1:6379")%
    password = %secret(REDIS_PASSWORD)%

RedisConnector(cache)
  Config
    url = {{ config.redis.url }}
    password = {{ config.redis.password }}
    keyPrefix = "shop:"
```

A step names its command, its key and what the command takes. A customer's cart is a hash of products and quantities, kept for a day after it last changed:

```text
ConnectorStep(add)
  connector = @cache
  options
    command = "HINCRBY"
    key = ["cart", {{ params.customer }}]
    field = {{ params.product }}
    by = {{ params.quantity }}

ConnectorStep(keep)
  connector = @cache
  options
    command = "PEXPIRE"
    key = ["cart", {{ params.customer }}]
    ttl = 86400000

ConnectorStep(cart)
  connector = @cache
  options
    command = "HGETALL"
    key = ["cart", {{ params.customer }}]
```

The key of customer `42` is `shop:cart:42`. `{{ steps.add.value }}` is the product's new quantity, and `{{ steps.cart.value }}` an object of products and quantities, as texts, since Redis keeps text. With `format = "json"`, a value is kept as its JSON, and read back as the data it was:

```text
ConnectorStep(remember)
  connector = @cache
  options
    command = "SET"
    key = ["session", {{ params.session }}]
    value = {{ params.user }}
    ttl = 1800000
    format = "json"
```

## 3. Commands

Each command is Redis's own, with the arguments the connector writes from the request. A step gives `key`, or `channel` for `PUBLISH`, and what its command takes; a field the command doesn't take is refused.

| Command       | Takes                                                                                     | Gives                                                                  | Writes |
| ------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------ |
| `GET`         | `key`                                                                                     | The value, or `null`                                                   |        |
| `SET`         | `key`, `value`; `ttl`, `condition`                                                        | `true`, or `false` when `condition` isn't met                          | Yes    |
| `DEL`         | `key`                                                                                     | `1` when the key was removed, else `0`                                 | Yes    |
| `EXISTS`      | `key`                                                                                     | `1` when the key exists, else `0`                                      |        |
| `PEXPIRE`     | `key`, `ttl`                                                                              | `true`, or `false` when there is no key                                | Yes    |
| `PERSIST`     | `key`                                                                                     | `true` when the key had a `ttl`, which it no longer has                | Yes    |
| `PTTL`        | `key`                                                                                     | Milliseconds left; `-1` for a key without a `ttl`, `-2` for no key     |        |
| `INCRBY`      | `key`; `by`, a whole number, `1` if not given                                             | The new value                                                          | Yes    |
| `INCRBYFLOAT` | `key`; `by`, `1` if not given                                                             | The new value                                                          | Yes    |
| `HGET`        | `key`, `field`                                                                            | The field's value, or `null`                                           |        |
| `HMGET`       | `key`, `fields`, a list of names                                                          | Their values, in order, `null` for a field that isn't there            |        |
| `HGETALL`     | `key`                                                                                     | An object of the fields and their values, `{}` when there is no key    |        |
| `HSET`        | `key`, `fields`, an object of names and values                                            | How many fields it added                                               | Yes    |
| `HDEL`        | `key`, `fields`, a list of names                                                          | How many fields it removed                                             | Yes    |
| `HEXISTS`     | `key`, `field`                                                                            | `true` or `false`                                                      |        |
| `HINCRBY`     | `key`, `field`; `by`, a whole number, `1` if not given                                    | The field's new value                                                  | Yes    |
| `HLEN`        | `key`                                                                                     | How many fields                                                        |        |
| `LPUSH`       | `key`, `values`                                                                           | The list's length                                                      | Yes    |
| `RPUSH`       | `key`, `values`                                                                           | The list's length                                                      | Yes    |
| `LPOP`        | `key`; `count`                                                                            | The value, or `null`; with `count`, a list of up to `count`, or `null` | Yes    |
| `RPOP`        | `key`; `count`                                                                            | As `LPOP`, from the end                                                | Yes    |
| `LRANGE`      | `key`; `start`, `0`, and `stop`, `-1`, if not given                                       | The values from `start` to `stop`, both included                       |        |
| `LTRIM`       | `key`, `start`, `stop`                                                                    | `true`                                                                 | Yes    |
| `LLEN`        | `key`                                                                                     | The list's length                                                      |        |
| `SADD`        | `key`, `values`                                                                           | How many it added                                                      | Yes    |
| `SREM`        | `key`, `values`                                                                           | How many it removed                                                    | Yes    |
| `SISMEMBER`   | `key`, `value`                                                                            | `true` or `false`                                                      |        |
| `SMEMBERS`    | `key`                                                                                     | The members, in no order                                               |        |
| `SCARD`       | `key`                                                                                     | How many members                                                       |        |
| `ZADD`        | `key`, `members`, a list of `value` and `score`; `condition`                              | How many it added                                                      | Yes    |
| `ZINCRBY`     | `key`, `value`; `by`, `1` if not given                                                    | The member's new score                                                 | Yes    |
| `ZSCORE`      | `key`, `value`                                                                            | The member's score, or `null`                                          |        |
| `ZREM`        | `key`, `values`                                                                           | How many it removed                                                    | Yes    |
| `ZRANGE`      | `key`; `start` and `stop`, or `min`, `max`, `offset` and `count`; `reverse`, `withScores` | The members in order of score, or `{ value, score }` with `withScores` |        |
| `ZCARD`       | `key`                                                                                     | How many members                                                       |        |
| `PUBLISH`     | `channel`, `value`                                                                        | How many subscribers received it                                       | Yes    |
| `XADD`        | `key`, `fields`, an object of names and values; `maxLength`                               | The new entry's id, such as `1764770400000-0`                          | Yes    |

- **Times** are milliseconds (NFR-014), so the connector sends the commands of milliseconds: `SET` with `PX`, `PEXPIRE` and `PTTL`. `ttl` is a whole number, 1 or more.
- **`condition`**, `NX` or `XX`, is Redis's own: `NX` sets only a key, or adds only a member, that isn't there yet, and `XX` only one that is.
- **`ZRANGE`** takes members by their place, from `start` to `stop`, both included and counted from 0, or from the end with negative numbers; or, with `min` or `max`, by score, from `min` to `max`, both included, skipping `offset` and taking at most `count`. `reverse` takes them from the highest score. A leaderboard's top ten is `start = 0`, `stop = 9`, `reverse = true` and `withScores = true`.
- **`XADD`** adds an entry to a stream, with an id Redis gives. `maxLength` keeps the stream to about that many entries, as `MAXLEN ~` does.
- **`PUBLISH`** sends a message to whoever subscribes to the channel now, and to nobody else: Pub/Sub keeps nothing. A stream keeps its entries for readers that come later.
- **Not commands of the connector**: those that block, such as `BLPOP` and `XREAD`, which are a listener's; `EVAL` and `FUNCTION`, which run code; and those that reach every key or the server itself, such as `KEYS`, `SCAN`, `FLUSHALL` and `CONFIG`. Section 12 lists what could come next.

## 4. Keys

A key names where the data is. Redis has no tables: by custom, the parts of a key are joined with `:`, such as `cart:42`, so that a key's shape says what it holds. The connector keeps that shape fixed by the script:

- **A key written as a text**, `key = "visits"`, is a literal, and is sent as it is. It can't be an expression.
- **A key written as a list** is made of parts: `key = ["cart", {{ params.customer }}]`. The list is written in the script, so the number of parts is fixed; each part may be an expression. A part is a text that isn't empty, or a number, which is written as its JSON.
- **A part a run gives can't add a `:`**. In every part, `%` is written `%25` and `:` is written `%3A`, as a URL does, so that customer `"1:items"` has the key `cart:1%3Aitems`, never `cart:1:items`, which is another shape. A part written in the script can't hold either character, which `tessere validate` checks, so writing them changes nothing there.
- **`keyPrefix`**, a text of the connector, such as `shop:`, comes before every key, as it is. It lets services, or environments, share one Redis without sharing keys.
- **A channel** of `PUBLISH` is written as a key is, without `keyPrefix`, since a channel isn't a key: subscribers name it whole.

Within a key, the fields of a hash and the members of a set or a sorted set are data, as the values are: a field's name can come from a run, as a product's id does in the cart of section 2, but never the key it is in.

## 5. Values

Redis keeps text. `format`, written in the script, says how a step's values are written to it, and read from it:

- **`text`**, the default: a text is sent as it is; a number or a boolean as its JSON, such as `42` or `true`. Anything else, such as an object, a list or `null`, is refused, with `REDIS_INVALID_VALUE`. What Redis gives back is text, so a count kept with `INCRBY` and read with `GET` is `"42"`.
- **`json`**: every value is sent as its JSON, which must be data: text, a finite number, a boolean, `null`, a list or an object of them. What Redis gives back is read as JSON, and a value that isn't JSON fails with `REDIS_INVALID_VALUE`. Members of sets and sorted sets are compared by their JSON, so `{ "a": 1, "b": 2 }` and `{ "b": 2, "a": 1 }` are two members.

`format` applies to the values of `value`, `values`, `members`, and the values of `fields` for `HSET` and `XADD`, and to the values Redis gives back. It never applies to keys, channels, the names of fields, or the numbers of a command, such as `ttl`, `by`, `count`, `start`, `stop`, `min`, `max` and scores, which are numbers whatever the format, and are checked as numbers before anything is sent.

What Redis answers with a number, such as a counter or a length, is a number. A whole number beyond 2^53 can't be given exactly in JSON, and fails with `REDIS_INVALID_VALUE`, whose message says, for a command that writes, that Redis made the change.

## 6. Why data can't change a command

Redis's protocol sends each argument of a command apart, with its length, so a value is never parsed: there is no text to inject into, as SQL has. What remains are the places where a value would choose what a command does, and the connector closes each of them:

- **The command** is a literal, from the connector's 37: a value can't make `GET` a `DEL`, nor reach a command that runs code, such as `EVAL`, or that reaches every key, such as `FLUSHALL`.
- **Options are the connector's to write.** `SET`'s `PX` and `NX`, `ZRANGE`'s `BYSCORE`, `REV`, `LIMIT` and `WITHSCORES`, and `XADD`'s `MAXLEN ~` come from fields of the request, whose values are checked first, and those that change what a command does, `condition`, `reverse`, `withScores` and `format`, are literals. A value is only ever sent where Redis reads a value, so a value of `"NX"` is the text `NX`.
- **Keys keep their shape** (section 4): data can add to a part, but not add a part, so it can't reach a key of another shape. With `keyPrefix`, it can't reach a key outside the prefix.
- **Lists stay lists of values.** `values`, `fields` and `members` may come from a run, and give the command as many values as they hold, each one argument. None of them is a key, so a list a run gives never reaches more keys.

## 7. What a step gets

A step stores `{ value }`, Redis's answer as section 3 gives it:

- a value, as `format` says: a text, or for `json` the data it was;
- `null` where Redis has no value: a key, a field or a member that isn't there, or an empty list that `LPOP` can't take from;
- a number, for a count, a length, a counter, a time or a score;
- `true` or `false`, for `SET`, `PEXPIRE`, `PERSIST`, `HEXISTS` and `SISMEMBER`, and `true` for `LTRIM`;
- a list, for `HMGET`, `LPOP` and `RPOP` with `count`, `LRANGE`, `SMEMBERS` and `ZRANGE`; with `withScores`, a list of `{ value, score }`;
- an object, for `HGETALL`;
- a text, the id of the entry, for `XADD`.

**Answers, not failures**, since a workflow can't catch a step that fails yet ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)): a key that isn't there gives `null`, `0` or `{}`, as Redis says; a `SET` with `NX` of a key that exists gives `false`, which is how a workflow takes a lock or does something once; and a `PUBLISH` that nobody hears gives `0`.

**At most `maxItems`**, 1000 by default: a list or an object of more items fails the step with `REDIS_TOO_MANY_ITEMS`, rather than store all of it in the run. `LPOP` and `RPOP`, which take what they give, refuse a `count` of more than `maxItems` before anything is sent, so that nothing is taken and lost. `ZRANGE` by score asks Redis for no more than `maxItems + 1` members when it gives no `count` of its own.

## 8. The connector

| Setting      | Default | Meaning                                                                                                     |
| ------------ | ------- | ----------------------------------------------------------------------------------------------------------- |
| `url`        |         | Required. Where Redis is: `redis://host:6379`, or `rediss://host:6380` for TLS, with a database as `/2`     |
| `user`       |         | The user it signs in as, for Redis's ACLs, when the url doesn't say                                         |
| `password`   |         | Its password, or Redis's `requirepass` alone, when the url doesn't say                                      |
| `database`   | `0`     | The number of the database, when the url doesn't say                                                        |
| `tlsCa`      |         | The certificate of the authority to trust, in PEM, for a `rediss://` url                                    |
| `keyPrefix`  |         | A text before every key, such as `shop:`                                                                    |
| `readOnly`   | `false` | Whether the connector refuses every command that writes                                                     |
| `timeout`    | `30000` | Milliseconds an attempt of a command may take, waiting for a connection included                            |
| `maxItems`   | `1000`  | Items a step may get, in a list or an object                                                                |
| `retryCount` | `0`     | How many times a command that failed in a way that is safe to repeat is tried again                         |
| `retryDelay` | `0`     | Milliseconds to wait before each retry                                                                      |
| `verify`     | `true`  | Whether it connects when the service starts, so that a server it can't reach, or a password, stop the start |

- **The url** is Redis's own, which services often get whole, as `REDIS_URL`, so it may hold the user and password, and then it is a secret as a whole; `user` or `password` beside such a url is an error, as `database` is beside a url that names one. A url with options after `?` is refused: each option of the connection is a setting. Errors never name the url.
- **One connection.** Redis runs a connection's commands in order, and a client sends the next without waiting for the last, so one connection serves every step: the connector keeps one, and doesn't need a pool, since none of its commands blocks. It speaks RESP2, which every server that speaks Redis's protocol knows, and names itself `node-redis(tessere)` to `CLIENT LIST`.
- **When the service starts**, the connector connects, signs in, selects its database, and sends `PING`, within `timeout`, so that a server it can't reach, or credentials Redis refuses, stop the start, naming the connector. With `verify = false`, it connects without waiting, and keeps trying.
- **A connection lost** is made again, after 50 milliseconds, then twice as long each time, up to 2 seconds, for as long as it takes. While there is none, a command waits, for no more than its `timeout`. The first error of an outage is written to the system log as a warning, and the connection that ends it as information.
- **The timeout** (CONN-002) bounds each attempt, from the moment the connector asks the client to the reply. A command that never left fails with `REDIS_CONNECTION` if there was no connection, or `REDIS_TIMEOUT` if it waited behind others; one that left and got no reply fails with `REDIS_TIMEOUT`, and its reply, if it comes, is dropped. Redis may have run it.
- **Retries** are off by default (CONN-003). With `retryCount`, a command is tried again only when it can't have run: when it never left; and when Redis refused it before running it, as it does while it loads its data (`LOADING`), while a script runs (`BUSY`), and when it asks to try again (`TRYAGAIN`, `MASTERDOWN`). A read is also tried again when the connection was lost, or the reply didn't come, before it. A write that timed out is never tried again, since Redis may have run it: `INCRBY` would count twice.
- **`readOnly`** refuses every command that writes, before anything is sent, with `REDIS_READ_ONLY`, `PUBLISH` among them. A user of Redis's ACLs that may only read, such as `+@read`, is Redis's own guard, and the documentation recommends one.
- **Each command is atomic**, as every Redis command is: `HSET` of several fields, or `LPUSH` of several values, happens all at once or not at all. Two steps are two commands, with other clients' commands between them.
- **Closing** (CONN-005): `close()` waits for the replies of the commands that left, and ends the connection.
- **Events**, none of which holds a key, a field or a value:

| Event            | Level | When                                             | Data                                                 |
| ---------------- | ----- | ------------------------------------------------ | ---------------------------------------------------- |
| `call.completed` | debug | A command completed                              | `command`, `duration`                                |
| `call.retried`   | info  | A command failed in a way that is safe to repeat | `command`, `attempt`, `redisError`, `error`          |
| `call.failed`    | warn  | A command failed                                 | `command`, `code`, `redisError`, `error`, `duration` |

`redisError` is the first word of Redis's error, such as `WRONGTYPE`, `NOPERM` or `OOM`, as Redis's documentation names them; `code` is the connector's, as for the other connectors. The command is part of the script, so every event names it; a key can hold data, such as a customer's email in `session:ann@example.com`, so none does.

## 9. Failures

| Code                    | When                                                                                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REDIS_INVALID_REQUEST` | The request isn't one the connector can send: a command it doesn't know, a field the command doesn't take or needs, or a number that isn't one, such as a `ttl` of 0 |
| `REDIS_INVALID_VALUE`   | A part of a key, a field or a value can't be written as its format says, a value Redis gives isn't JSON, or a number can't be given exactly                          |
| `REDIS_READ_ONLY`       | A command that writes, on a `readOnly` connector                                                                                                                     |
| `REDIS_WRONG_TYPE`      | The key holds a value of another type, such as `HGET` of a list (`WRONGTYPE`)                                                                                        |
| `REDIS_PERMISSION`      | The user may not run the command, or reach the key (`NOPERM`), or the credentials were refused (`WRONGPASS`, `NOAUTH`)                                               |
| `REDIS_CONNECTION`      | Redis couldn't be reached, or the connection was lost before the reply                                                                                               |
| `REDIS_TIMEOUT`         | The attempt took longer than `timeout`                                                                                                                               |
| `REDIS_TOO_MANY_ITEMS`  | A reply of more than `maxItems` items, or a `count` of more                                                                                                          |
| `REDIS_ERROR`           | Anything else, such as a value that isn't a whole number for `INCRBY`, or Redis out of memory (`OOM`), with `redisError`                                             |

**No data in errors.** Redis's errors rarely hold data, but some quote what they were given, as `ERR unknown command 'x', with args beginning with: 'cart:42'` does. So every quoted text of Redis's message is left out, as `'…'`, and the connector's own messages name the command and the field, such as `the value of HSET`, never a key or a value.

## 10. Changes to existing packages

| Package                    | Change                                                                                                                                                    | Files                                                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/connector-redis` | Implemented, in place of its scaffold                                                                                                                     | `packages/components/connector-redis`                                                                                                                                                                                                   |
| `@tessere/tessere`         | The Standard Distribution includes it                                                                                                                     | `services.yaml`, `package.json`, `tsconfig.json`, `README.md`                                                                                                                                                                           |
| `@tessere/qa`              | A test that runs a script on the connector end to end, and the connector in the script its validation tests check                                         | `services.yaml`, `package.json`, `tsconfig.json`, `src/Redis.test.ts`, `src/Scripts.test.ts`                                                                                                                                            |
| Examples                   | `hello-redis`, with its Compose file and its tests; the extended example keeps its stock levels in Redis for a minute                                     | `examples/hello-redis`, `examples/extended`                                                                                                                                                                                             |
| Documentation              | The Reference, the User Guide, the Tutorial, Testing scripts, the internals, the logger SPEC's events, and the lists of packages, connectors and examples | `docs/reference.md`, `docs/user-guide.md`, `docs/tutorial.md`, `docs/testing.md`, `docs/internals.md`, `docs/README.md`, `packages/components/logger/SPEC.md`, `packages/components/SPEC.md`, `SPEC.md`, `README.md`, `CONTRIBUTING.md` |
| Proposals                  | `connector-redis` is no longer a placeholder that stays private                                                                                           | `docs/proposals/release.md`                                                                                                                                                                                                             |

Nothing changes in the platform. A declared request (CONN-008) can already hold a list whose items are expressions while the list itself is a literal, which is what a key of parts is, and a literal that can't be an expression, which `command` is. The scaffold's manifest gave the connector `description` and `@Logger`; it takes them as the other connectors do, with its emitter, `$events`, and its telemetry.

Two rules of the platform shape the manifest. The builder passes a setting's declared default as if the script gave it (CORE-016), so `database` declares none: a url can name the database too, and the connector refuses both. And a step's request gets the defaults its type declares in the same way, so no field of the request declares one, since a command refuses a field it doesn't take, and `offset = 0` would make every `ZRANGE` one by score. The descriptions say what the connector takes when a field isn't given.

## 11. Alternatives considered

- **A command as text**, `"HSET cart:{{ id }} total 3"`, as `redis-cli` takes it. The shortest to write, but the connector would split the text after the run filled it in, so a value with a space would become two arguments: the injection that RESP exists to rule out.
- **A list of arguments**, `args = ["HINCRBY", ...]`, which would cover every command Redis has. A value could then stand where Redis reads an option, as a `SET`'s fourth argument does, or a key, and the connector couldn't tell which, nor whether a command writes, nor how to read its reply.
- **A key as an expression**, `key = "cart:{{ params.customer }}"`. The connector would get the key whole, unable to tell which part the run gave, so a customer of `"1:items"` would reach another shape of key. The permission of an expression holds for everything in it (DSL-092), so the list of parts is what lets the script fix the shape.
- **Refusing a `:` in a part**, rather than writing it as `%3A`. Simpler, but a value with a `:`, such as a time, an IPv6 address or a URL, could never be part of a key.
- **Tessere's own names for commands**, `get` or `increment`. Redis's names are those of its documentation, of `redis-cli` and of every client, so that what a step does can be looked up.
- **The client's methods for each command**, such as `hGetAll`, in place of `sendCommand`. Each reads its reply its own way, which differs between RESP2 and RESP3; the connector reads every reply in one place, as section 7 says.
- **RESP3**, which gives maps and doubles their own types. RESP2 is what every server that speaks Redis's protocol knows, including those that know no other, and the connector reads replies itself.
- **[ioredis](https://github.com/redis/ioredis)**, MIT and widely used, with Cluster and Sentinel of its own. `@redis/client` is the client Redis documents first, has no dependencies, and can time out a command that has left, so that its late reply is dropped.

## 12. Open questions

- **The Redis listener.** `@tessere/listener-redis` would start a workflow for each message Redis holds or carries, and is a proposal of its own, for milestone v1.1 ([#219](https://github.com/TessereHQ/tessere/issues/219)): the entries of a stream, read by a consumer group with `XREADGROUP`, acknowledged with `XACK` once the workflow ends, and claimed again with `XAUTOCLAIM` from a consumer that stopped, which is at least once, as the Kafka listener is; the messages of Pub/Sub channels, which Redis keeps for nobody, so at most once; and keyspace notifications, such as a key that expired. It would take the connector's settings to connect, and `XADD` and `PUBLISH` are what it would read.
- **Cluster and Sentinel**, which `@redis/client` supports with clients of their own. A cluster also needs the keys of one command in one slot, which a hash tag, `{...}`, in a part decides.
- **Transactions and scripts.** `MULTI` with several commands of a step, or a Lua script written in the script, as the SQL of a query is, with keys and values as parameters, would let a step do more than one command at once.
- **Commands on several keys**, such as `MGET`, and `DEL` of several keys, whose number a run gives. The shape of each key would still be fixed, with one part a list.
- **More commands**: `GETEX` and `GETDEL`, `HEXPIRE` for the fields of a hash (Redis 7.4), `ZRANK`, `ZRANGE` by text (`BYLEX`), and reading a large hash or set in pages with `HSCAN` and `SSCAN`.
- **Binary values**, as a `base64` format, as the Kafka connector has.
- **End-to-end tests against Redis itself.** Answered: `npm run test:systems redis` runs them, with scripts of their own (NFR-018, NFR-024).
- **The memory of agents.** [The draft proposal for agents' memory](ai-agent-memory.md) keeps conversations in a `RedisConnector`, under its `keyPrefix`, with keys that expire.
- The open questions of [the Postgres proposal](postgres.md#15-open-questions) that apply to every connector: commands as tools for agents, declared responses, and health (CONN-006).

## 13. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `CRD-`, is added to the [connector-redis SPEC](../../packages/components/connector-redis/SPEC.md), as `CMG-` is for MongoDB. It covers the connector's settings and its url; the commands, what each takes and gives, and which write; keys and their parts; formats and values; what a step gets and `maxItems`; the connection, the timeout, retries and closing; the failures, their codes and what their messages leave out; and the events.
- CONN-007 names `RedisConnector` among the Standard Distribution's connectors.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the connector's.
- Appendix C notes that a key's shape is fixed when a script is written, and that a value a run gives is only ever sent where Redis reads a value.
- The open questions of section 12 become open questions of the specification, the Redis listener among them.
