# @tessere/connector-neo4j

Neo4j connector component for Tessere: runs Cypher against a Neo4j graph, with the Cypher fixed in the script and the values sent apart from it.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

## Usage

Declare a `Neo4jConnector` once, directly in `Service`, with where Neo4j is and the queries the service runs:

```text
Config
  neo4j
    uri = %env(NEO4J_URI, "neo4j://localhost:7687")%
    user = %env(NEO4J_USER, "neo4j")%
    password = %secret(NEO4J_PASSWORD)%

Neo4jConnector(graph)
  Config
    uri = {{ config.neo4j.uri }}
    user = {{ config.neo4j.user }}
    password = {{ config.neo4j.password }}

  Queries
    Query(customer)
      cypher = "MATCH (c:Customer {id: $id}) RETURN c.id AS id, c.name AS name"

    Query(also-bought)
      cypher = %file("cypher/also-bought.cypher")%
```

A `ConnectorStep`'s `options` name one of the connector's queries, or give Cypher of the step's own, and give the values of its parameters by name:

```text
ConnectorStep(customer)
  connector = @graph
  options
    query = @customer
    params
      id = {{ params.id }}

ConnectorStep(orders)
  connector = @graph
  options
    cypher = "MATCH (:Customer {id: $id})-[:PLACED]->(o:Order) RETURN o.id AS id, o.total AS total"
    params
      id = {{ params.id }}
```

The step stores `rows`, as objects keyed by the names its `RETURN` gives; `rowCount`; `row`, the first row or `null`; and `counters`, what the query changed: `nodesCreated`, `nodesDeleted`, `relationshipsCreated`, `relationshipsDeleted`, `propertiesSet`, `labelsAdded` and `labelsRemoved`. [examples/hello-neo4j](../../../examples/hello-neo4j/index.tess) is a small service to try, with an agent whose tool reads the graph.

## Cypher and parameters

- **A parameter** is written `$name`, as Cypher writes it, and `params` gives its value under that name. `params` must give exactly the names the query uses; `null` is Cypher's `null`, and `undefined` is refused, so write an optional value as `{{ params.status ?? null }}`. `$name` inside a string, a name in backticks or a comment is not a parameter. Positional parameters, `$0`, are refused.
- **One query in each text.** A query chains as many clauses as it needs, and runs in one transaction. A `;` at the end is left out; one anywhere else is refused.
- **Refused before anything is sent**: labels and relationship types from a value, `$(...)`, `$any(...)` and `$all(...)`; `LOAD CSV`; and `CALL { ... } IN TRANSACTIONS`.
- **Only reading and writing.** A query that changes the graph's schema, such as `CREATE INDEX`, is refused when Neo4j checks it.
- **`query = @customer`** refers to a query of the step's own connector, which `tessere validate` checks.

## Safety

- **No Cypher injection.** A query's `cypher`, and a step's, is a string or a file of the project, never an expression: `tessere validate` refuses `cypher = {{ ... }}` and templates. The values in `params` go to Neo4j apart from the Cypher, and no label or relationship type comes from a value.
- **Checked by Neo4j.** When the service starts, Neo4j plans every query, with `EXPLAIN`, without running it. A misspelt clause stops the start, naming the query and the line and column of its Cypher. What Neo4j warns of, such as a label no node has, is reported as `query.warned`, and the service starts. A `database` that Neo4j doesn't have stops the start too, with or without queries. Cypher in a step is checked the first time it runs. `verify = false` starts the service without the check.
- **A step that fails has changed nothing.** Each query runs in a transaction of its own, committed once its records are read and converted. The one exception is a connection lost while the commit is under way, whose outcome isn't known: the step fails with `NEO4J_CONNECTION`.
- **Reads go to readers.** What Neo4j planned as a read runs in a transaction that reads, which a cluster gives to a reader, and a connector reads what it wrote before, through the bookmarks of its commits. `readOnly = true` refuses every query that writes before it is sent, and runs the others as reads.
- **Nothing silently wrong.** An integer beyond 2^53 fails with `NEO4J_UNSAFE_NUMBER`, rather than be rounded; return it as text, with `toString()`. Times keep their offset, and are never shifted.
- **No data in errors or events.** They give Neo4j's message and code, with each quoted value written `'…'` or `"…"`, other than in the messages of a query that isn't valid, which quote the query.

## Values

| Neo4j                                          | JSON                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| Integer                                        | A number, when it is within 2^53                                          |
| Float, String, Boolean, List, Map              | As they are                                                               |
| Node                                           | `{ elementId, labels, properties }`                                       |
| Relationship                                   | `{ elementId, type, start, end, properties }`, `start` and `end` by id    |
| Path                                           | `{ nodes, relationships }`                                                |
| Date, Time, LocalTime, DateTime, LocalDateTime | ISO 8601 text; a zoned DateTime keeps its offset, without the zone's name |
| Duration                                       | ISO 8601 text, `P1M14DT16H12M0.5S`                                        |
| Point                                          | `{ srid, x, y }`, with `z` for 3D                                         |
| ByteArray                                      | Base64 text                                                               |

A whole number in `params` is sent as an integer, any other as a float, and a list of numbers with any fraction as floats. A date is given as text, which the query converts, as `date($day)`.

## Config

| Setting                    | Default   | Meaning                                                                                                                                             |
| -------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uri`                      |           | Where Neo4j is: `neo4j://host:7687` for a cluster, `bolt://host:7687` for one server; `+s` for TLS, `+ssc` for TLS without checking the certificate |
| `user`, `password`         |           | Whom it signs in as; without either, it signs in as nobody                                                                                          |
| `database`                 |           | The database; without it, the user's home database                                                                                                  |
| `readOnly`                 | `false`   | Whether the connector refuses every query that writes                                                                                               |
| `poolSize`                 | `10`      | How many connections it keeps at most to each server                                                                                                |
| `timeout`                  | `30000`   | Milliseconds an attempt may take: waiting for a connection, and running its query                                                                   |
| `maxRows`                  | `1000`    | Records a step may get; a query that gives more fails, without reading the rest                                                                     |
| `retryCount`, `retryDelay` | `0`, `0`  | Retries, only of what can't have changed anything                                                                                                   |
| `verify`                   | `true`    | Whether Neo4j checks every query when the service starts                                                                                            |
| `applicationName`          | `tessere` | The name the connections give, which `SHOW TRANSACTIONS` shows                                                                                      |

The `uri` holds no user, password, path or options. A query is tried again only when Neo4j rolled it back as transient, such as a deadlock, when a cluster's leader changed, or when a connection couldn't be had or was lost before the commit, or during the commit of a read. A query that timed out is not tried again.

## Failures

A step that fails has one of these codes: `NEO4J_INVALID_REQUEST`, `NEO4J_INVALID_QUERY`, `NEO4J_INVALID_VALUE`, `NEO4J_CONSTRAINT`, `NEO4J_CONFLICT`, `NEO4J_READ_ONLY`, `NEO4J_PERMISSION`, `NEO4J_CONNECTION`, `NEO4J_TIMEOUT`, `NEO4J_TOO_MANY_ROWS`, `NEO4J_UNSAFE_NUMBER` and `NEO4J_ERROR`. The [Reference](../../../docs/reference.md#neo4jconnector) says when each happens.

## Events

| Event             | Level | When                                                |
| ----------------- | ----- | --------------------------------------------------- |
| `queries.checked` | debug | Neo4j checked the queries, when the service started |
| `query.warned`    | warn  | Neo4j warned of a query when it checked it          |
| `call.completed`  | debug | A query completed                                   |
| `call.retried`    | info  | A query failed in a way that is safe to repeat      |
| `call.failed`     | warn  | A query failed                                      |

None holds the value of a parameter or a record.

## Testing

The tests need no Neo4j. They run the connector with the real driver, `neo4j-driver-lite`, against a stand-in for Neo4j's server of the test's own that speaks Bolt 5.8 ([src/Neo4jConnector.test.ts](src/Neo4jConnector.test.ts)), and read Cypher and every type of value on their own.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-neo4j
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
