# @tessere/connector-redis

Redis connector component for Tessere: runs one Redis command for each step, on keys whose shape the script fixes, with values that stay values.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/redis.md).

## Usage

A `RedisConnector` connects to Redis 6.2 or later, or a server that speaks its protocol, such as Valkey. Each `ConnectorStep` that uses it names a command, as Redis names it, the key, and what the command takes, in its `options`:

```text
RedisConnector(cache)
  Config
    url = %env(REDIS_URL, "redis://127.0.0.1:6379")%
    keyPrefix = "shop:"

Workflow(add-to-cart)
  …
  Steps
    ConnectorStep(add)
      connector = @cache
      options
        command = "HINCRBY"
        key = ["cart", {{ params.customer }}]
        field = {{ params.product }}
        by = {{ params.quantity }}
```

A key is a text, or a list of parts, which the connector joins with `:`: the key of customer 42 is `shop:cart:42`. A part a run gives can't add a part of its own, since `:` in it is written `%3A`. The step stores Redis's answer as `value`: here, the product's new quantity. [examples/hello-redis](../../../examples/hello-redis/index.tess) is a small service to try, with a Redis of its own in Docker.

## The connector

| Entry               | Default | Meaning                                                                                              |
| ------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `description`       |         | A description                                                                                        |
| `Config.url`        |         | Required: `redis://host:6379`, or `rediss://host:6380` for TLS, with a database as `/2`              |
| `Config.user`       |         | The user it signs in as, for Redis's ACLs, when the url doesn't say                                  |
| `Config.password`   |         | Its password, or Redis's `requirepass` alone, when the url doesn't say                               |
| `Config.database`   | `0`     | The number of the database, when the url doesn't say                                                 |
| `Config.tlsCa`      |         | The certificate of the authority to trust, in PEM, for a `rediss://` url                             |
| `Config.keyPrefix`  |         | A text before every key, such as `shop:`                                                             |
| `Config.readOnly`   | `false` | Whether it refuses every command that writes                                                         |
| `Config.timeout`    | `30000` | Milliseconds an attempt of a command may take, waiting for a connection included                     |
| `Config.maxItems`   | `1000`  | Items a step may get, in a list or an object                                                         |
| `Config.retryCount` | `0`     | How many times a command that failed in a way that is safe to repeat is tried again                  |
| `Config.retryDelay` | `0`     | Milliseconds to wait before each retry                                                               |
| `Config.verify`     | `true`  | Whether it connects when the service starts, so that a server it can't reach, or a password, stop it |

## A step's options

| Field                                           | Meaning                                                                                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `command`                                       | Required: one of 37 commands, such as `GET`, `SET`, `HGETALL`, `LPUSH`, `ZRANGE`, `PUBLISH` or `XADD` |
| `key`, `channel`                                | A text, or a list of parts. `channel` is for `PUBLISH`, and has no `keyPrefix`                        |
| `value`, `values`                               | One value, or a list of them                                                                          |
| `field`, `fields`                               | A field of a hash; a list of names, or for `HSET` and `XADD`, an object of names and values           |
| `members`                                       | The members of `ZADD`, each `value` and `score`                                                       |
| `ttl`                                           | Milliseconds a key lives, for `SET` and `PEXPIRE`                                                     |
| `condition`                                     | `NX` or `XX`, for `SET` and `ZADD`                                                                    |
| `by`, `count`, `start`, `stop`                  | How much to add; how many to take; where a range starts and stops, both included                      |
| `min`, `max`, `offset`, `reverse`, `withScores` | `ZRANGE` by score, from the highest score, and with each score                                        |
| `maxLength`                                     | The entries `XADD` keeps a stream to, about                                                           |
| `format`                                        | `text`, the default, or `json`, which writes every value as its JSON and reads it back as data        |

The [Reference](../../../docs/reference.md#redisconnector) lists what each command takes and gives. A step that fails, fails with one of the codes `REDIS_INVALID_REQUEST`, `REDIS_INVALID_VALUE`, `REDIS_READ_ONLY`, `REDIS_WRONG_TYPE`, `REDIS_PERMISSION`, `REDIS_CONNECTION`, `REDIS_TIMEOUT`, `REDIS_TOO_MANY_ITEMS` and `REDIS_ERROR`.

## Events

| Event            | Level | When                                              |
| ---------------- | ----- | ------------------------------------------------- |
| `call.completed` | debug | A command ran                                     |
| `call.retried`   | info  | A command failed in a way that is safe to repeat  |
| `call.failed`    | warn  | A command failed, or took longer than the timeout |

None holds a key, a field or a value. The [Reference](../../../docs/reference.md#redisconnector-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-redis
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
