---
description: >-
  Read it before you read or write a Neo4j graph: Cypher and its parameters, the misspelt label that nothing refuses,
  whole numbers, dates and nodes, how to know what a query changed, two calls at once, deadlocks, and what a mock needs.
---

# Neo4j

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type Neo4jConnector` lists its settings, and what a step sends and stores.

```tess
Neo4jConnector(trails)
  Config
    uri = {{ config.neo4j.uri }}
    user = {{ config.neo4j.user }}
    password = {{ config.neo4j.password }}
    // Somebody waits for the answer. It is 30 seconds without this.
    timeout = 5_000
    // Only for what changed nothing, such as a deadlock. It is 0 without this.
    retryCount = 2
    retryDelay = 100
  Queries
    // Names for the columns, and no nodes. date() is today, in UTC.
    Query(find-way)
      cypher = "MATCH (a:Hut {id: $from}), (b:Hut {id: $to}) WHERE a <> b MATCH p = shortestPath((a)-[:TRAIL*..20]-(b)) WHERE all(t IN relationships(p) WHERE t.closed IS NULL OR t.closed < date()) RETURN [h IN nodes(p) | h.name] AS huts, reduce(km = 0.0, t IN relationships(p) | km + t.km) AS km"
```

```tess
ConnectorStep(way)
  connector = @trails
  options
    query = @find-way
    params
      from = {{ params.from }}
      to = {{ params.to }}

// Finding nothing isn't a failure: row is null.
HaltStep(none)
  condition = {{ state.way.row === null }}
  resolver
    outcome = "no-way"
```

A step gives a `query`, or `cypher` of its own. Longer Cypher goes in a file: `cypher = %file("cypher/find-way.cypher")%`.

## What is checked, and when

- **`validate` reads no Cypher.** Neo4j plans each `Query` when the script starts, and a misspelt word, or a function that the server lacks, such as one of APOC, stops it there. The `cypher` of a step is checked when it first runs.
- **A misspelt label, relationship type or property stops nothing:** the query finds nothing. The start only logs a warning, `query.warned`, and on an empty graph it also warns of names that are right. So start the script once on a graph with data, and read the log.
- **Nothing starts without Neo4j,** or with a `database` that Neo4j doesn't have, with or without `Queries`. With `verify = false` it does, and each query is checked at its first run.
- Refused are a second statement after a `;`, `LOAD CSV`, `CALL { ... } IN TRANSACTIONS`, and every change of an index or a constraint. Leave those to the project's own migrations, and say which ones the script expects.

## Values

- **Cypher is never an expression.** Its values are parameters, written `$name`, and `params` gives exactly the names that it uses. One too few, one too many or an `undefined` fails the step when it runs: write `{{ params.closed ?? null }}`.
- **A parameter can't be** a label, a relationship type, the `name` of `h.name`, or the length of a path, as in `*1..$n`. Write a `Query` for each.
- **Nothing is converted, and nothing fails.** `{id: $id}` with `"7"`, as it comes from a URL, doesn't find the node whose id is the number 7, and a date compared with text finds none: write `date($day)` and `datetime($at)`.
- **A comparison with a property that isn't there is `null`,** neither true nor false, and spreads: `none(t IN ts WHERE t.closed >= date())` is `null` when one trail has no `closed`, and the query finds nothing. Write `t.closed IS NULL OR t.closed < date()`, as above.
- **A whole number arrives as an integer, and any other as a float.** So `LIMIT $count` works, but `$km / 2` is 3 for 7, and 3.75 for 7.5. Write `toFloat($km)` where a property is a float. An integer beyond 2^53 travels as text: `toInteger($serial)`, and `toString(h.serial)` on its way back, without which the step fails.
- An object as a property, and a list with a `null` in it, fail the step. `SET h += $changes` sets each key of an object as a property, and removes those that are `null`, so let `Params` say which keys there may be.
- A workflow has no clock and no chance, so let Cypher use `datetime()`, which is in UTC, and `randomUUID()`.

## What a step stores

`rows`, the first of them as `row`, `rowCount`, and `counters`, what the query changed.

- **A whole node is `{ elementId, labels, properties }`:** after `RETURN h`, the name is `row.h.properties.name`. Return what you need, as `h { .id, .name } AS hut`. Without `AS`, `RETURN h.name` is stored as `row["h.name"]`.
- A relationship has `type`, `properties`, and `start` and `end`, the `elementId` of its nodes. A path has `nodes` and `relationships`. Never keep an `elementId`, which Neo4j may use again: give nodes an id of your own.
- A date is text such as `2026-03-16`, a `datetime` has its offset, as `2026-03-16T09:30:00Z`, and a `localdatetime` has none, which a schema's `date-time` refuses. A point is `{ srid, x, y }`, with the longitude as `x`.
- A ByteArray comes as Base64 text. `params` can't give bytes.
- More than 1000 rows fail the step, rather than be cut off: use `LIMIT`, or raise `maxRows`.

## Changes

**Each step is a transaction of its own.** When a later step fails, what an earlier one changed stays. So put changes that belong together in one query, with as many clauses as they need.

```tess
// MERGE on the id alone, and the rest only for a new hut.
Query(add-hut)
  cypher = "MERGE (h:Hut {id: $id}) ON CREATE SET h.name = $name, h.free = $beds, h.at = point({longitude: $lon, latitude: $lat})"
// 12 km would be an integer, and a date a text, without the functions.
Query(set-trail)
  cypher = "MATCH (a:Hut {id: $from}), (b:Hut {id: $to}) MERGE (a)-[t:TRAIL]-(b) SET t.km = toFloat($km), t.closed = date($closed) RETURN t.km AS km"
```

- **A `MATCH` that finds nothing ends the query without a failure,** as for an unknown hut here, and no trail is made. So let a change return something, and check `row`.
- `{{ state.trail.counters.relationshipsCreated === 1 }}` tells whether `MERGE` made the trail, as `nodesCreated` does for a node. `propertiesSet` also counts a value that was the same before.
- **`MERGE` without a constraint can make two nodes when two calls come at once.** It needs one that makes the id unique.
- **One query isn't enough to look first and change then.** Unlike an `UPDATE` in SQL, `WHERE h.free >= $beds SET h.free = h.free - $beds` can let two calls at once book the same bed, since both read before either has locked the node. Any `SET` on the node locks it until the query ends, so begin with one:

```tess
// The first SET locks the hut, so that only one booking at a time reads
// how many beds are free.
Query(book-beds)
  cypher = "MATCH (h:Hut {id: $hut}) SET h.lock = true REMOVE h.lock WITH h WHERE h.free >= $beds SET h.free = h.free - $beds RETURN h.free AS free"
```

## What fails the step

A constraint that refuses a change, a timeout, a deadlock and a Neo4j that doesn't answer fail the step, and the workflow with it. Nothing can catch that, so where you expect a clash, write `MERGE` and not `CREATE`, and let `counters` tell.

**Nothing is tried again unless you set `retryCount`,** unlike with the driver's `executeWrite`. It repeats only what can't have changed anything, such as a query that Neo4j stopped as a deadlock, so it is safe for changes too. Set it where calls at once change the same nodes.

## The connection

`neo4j+s://` is the scheme of TLS, as for Aura. The `uri` can't hold the user, the password or the `database`, and the password comes from a `%secret(NAME)%`. `readOnly = true` refuses what writes, but only when it runs, also for a `Query`.

## Test it

```tess
Connector(@trails)
  Call
    times = 1
    request
      query = @set-trail
      params
        from = "blue-tarn"
        to = "long-moor"
        km = 12
        closed = null
    response
      rows
        - km = 12
      rowCount = 1
      row
        km = 12
      counters = {{ ({ ...fixtures.unchanged, relationshipsCreated: 1, propertiesSet: 1 }) }}
```

A `response` needs `rows`, `rowCount`, `row` and all seven `counters`, also for a read. Keep those once, each 0, in the `fixtures` of the suite, here as `unchanged`.

**A mock runs no Cypher.** A misspelt label, a name in `params` that the query doesn't use, and a node where the step really gets `{ elementId, labels, properties }` all pass. So give the `request` with all its `params`, and tell the user that the Cypher itself is untested, unless you ran the script against a Neo4j. An `error` has the `code` `NEO4J_CONSTRAINT`, `NEO4J_CONFLICT` for a deadlock, `NEO4J_TIMEOUT` or `NEO4J_CONNECTION`.
