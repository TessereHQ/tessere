---
description: >-
  Read it before you use Redis: the few commands that there are, one for each step, how keys and JSON are written, what
  comes back when nothing is there, expiry, doing something once, limits and locks without a transaction, a cache, and
  what a mock doesn't see.
---

# Redis

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type RedisConnector` lists its commands, and the options that they take.

```tess
RedisConnector(pool)
  Config
    url = {{ config.redis.url }}
    password = {{ config.redis.password }}
    // Before every key, and not before a channel.
    keyPrefix = "pool:"
    // It is 30 seconds without this, also while there is no connection.
    timeout = 2_000
```

```tess
// Sets the key only if it isn't there, with its expiry, in one command.
ConnectorStep(first)
  connector = @pool
  options
    command = "SET"
    key = ["ticket", {{ params.ticket }}]
    value = {{ params.gate }}
    condition = "NX"
    ttl = 86_400_000

// false if the key was there, which isn't a failure.
HaltStep(used)
  condition = {{ !state.first.value }}
  resolver
    outcome = "used"
```

**A step is one command, and nothing holds two together:** there is no `MULTI`, no `EVAL` and no pipeline. Each command is atomic by itself, so choose one that does the whole work, as `SET` with `NX` and a `ttl` here. There is also no `KEYS`, `SCAN`, `MGET`, `GETDEL` or `SUBSCRIBE`, and no command that waits or that reads a stream. To list keys, keep their ids in a set of your own.

## Keys and options

- **A list is the parts of one key,** here `pool:ticket:T-1`, and not several keys: `DEL` with `["a", "b"]` removes `a:b` alone. A key can't be an expression or a template, only a part of it can. A `:` within a part is written `%3A`, so a key that another program writes may differ.
- **`validate` doesn't compare the options with the command.** `INCRBY` with a `ttl`, and `SADD` with a `value`, pass, and fail when they run:
  - `HSET` and `XADD` take `fields`, an object. `HMGET` and `HDEL` take `fields`, a list of names.
  - `LPUSH`, `RPUSH`, `SADD`, `SREM` and `ZREM` take `values`, a list that isn't empty. `SISMEMBER`, `ZSCORE` and `ZINCRBY` take one `value`.
- **An option that is `undefined` counts as left out, without a word:** a `ttl` that you misspelt in `state` gives a key that never expires, and such a `by` adds 1. A `value`, or a part of a key, fails the step, and so does an option that is `null`.
- A `ttl` is in milliseconds, and a number: write `{{ Number(config.ttl) }}` for one from the environment.

## Values

- **Redis keeps text.** With the default `format`, `"text"`, what was written as `5` comes back as `"5"`, also in a hash, and an object, a list or `null` fails the step. The answers of `INCRBY`, `PTTL` and the like are numbers.
- **`format = "json"` writes any data, and must stand on the step that reads it too.** Without it there, `value` is the JSON's text, and a text that isn't JSON fails the step that reads it as such. A key that is `undefined` in an object is left out, as JSON leaves it out; `undefined` in a list, or as a field of `fields` itself, fails the step, naming where, such as `value.items.2` or `fields.note`.

| Command                                   | `value`                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `GET`, `HGET`, `LPOP`, `ZSCORE`           | `null` when there is nothing. A score is a number                      |
| `HGETALL`, `LRANGE`, `SMEMBERS`, `ZRANGE` | `{}` or `[]` when there is nothing. More than 1000 items fail the step |
| `SET`                                     | `true`, or `false` if its `condition` didn't hold                      |
| `HSET`, `SADD`, `ZADD`                    | How many were new: `0` also when it changed what was there             |
| `PTTL`                                    | The milliseconds left, `-1` without an expiry, `-2` without a key      |
| `PEXPIRE`                                 | `true`, or `false` without a key                                       |

## Expiry

**`SET` without a `ttl` takes the expiry away** that the key had. `INCRBY`, `HSET` and the others that change what a key holds keep it, and make a new key without one. `PEXPIRE` is a step of its own, which doesn't run when the workflow fails before it, so that the key stays forever. For an object that expires, write one `SET` with `format = "json"` rather than a hash. A counter makes good what was missed:

```tess
ConnectorStep(tries)
  connector = @pool
  options
    command = "INCRBY"
    key = ["tries", {{ params.card }}]

ConnectorStep(left)
  connector = @pool
  options
    command = "PTTL"
    key = ["tries", {{ params.card }}]

// -1 is a key that never expires: a new one, or one whose PEXPIRE
// was never sent, as after a failure, which this makes good.
ConnectorStep(expiry)
  condition = {{ state.left.value === -1 }}
  connector = @pool
  options
    command = "PEXPIRE"
    key = ["tries", {{ params.card }}]
    ttl = 600_000
```

## Limits, locks and a cache

- **Change first, and look then.** A step that reads a number and another that sets it lose changes when two calls come at once. `INCRBY` gives each call a number of its own: compare that with the limit, and if it is above, take it back with `by = -1`.
- **A lock is `SET` with `NX` and a `ttl`, and `DEL` gives it back.** When a step in between fails, the `DEL` never runs, so the `ttl` is what frees it. Make it longer than the work can take: after it, another call has the lock, and your `DEL` would remove theirs. No command here removes a lock only if it is still yours.
- **As a cache:** `GET`, a `HaltStep` with the value if it isn't `null`, then the slow step, and `SET` with a `ttl`. **But when Redis fails, the workflow fails with it,** and nothing can catch that. Say so if the user expects the service to go on without Redis, and set a short `timeout`.
- `XADD` gives the entry's id, and `maxLength` leaves somewhat more than it says. `PUBLISH` gives how many heard it: a message that nobody hears is gone, and isn't a failure.

## When Redis doesn't answer

- **A write that timed out may have been done,** and no `retryCount` sends it again. A `SET` with `NX` may then give `false` to the caller that tries again, although nobody else was there. So keep an id of the request as the `value`, which a `GET` can compare. `retryCount`, 0 by default, repeats what only reads, and what was never sent.
- The service doesn't start without Redis, unless `verify = false`. Later, the connector connects again by itself, and a step waits for that as long as `timeout`. One that waited for its answer as the connection broke fails at once.
- It speaks to one Redis: there is no Cluster and no Sentinel. `rediss://` is the scheme of TLS.

## Test it

```tess
Connector(@pool)
  Call(tries)
    request
      command = "INCRBY"
      key = ["tries", "C-7"]
    response
      value = 1
  // ...
  Call(expiry)
    times = 1
    request
      command = "PEXPIRE"
      key = ["tries", "C-7"]
      ttl = 600_000
    response
      value = true
```

- The `request` is what the step writes: the `key` with its parts, without the `keyPrefix`.
- **A mock keeps nothing, and takes what the connector refuses,** such as an option that the command doesn't have, or an `undefined`. So give each `request` whole, also its `ttl`, and write a `value` as the table says: `"5"` where Redis gives text.
- For a Redis that doesn't answer, give an `error` with the `code` `REDIS_CONNECTION` or `REDIS_TIMEOUT`.
