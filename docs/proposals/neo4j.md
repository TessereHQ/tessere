# Proposal: the Neo4j connector

Status: draft, 2026-12-04. Implemented, and unit tested without Neo4j, with the real driver against a stand-in for Neo4j's server that speaks its protocol, Bolt, and end to end, in `packages/qa`, with a script of its own against a Neo4j of the test's own that keeps a small graph in memory. By hand, it first ran against Neo4j 5.26 on 2026-12-15; `npm run test:systems neo4j` tests it against Neo4j end to end (NFR-024). The specification's requirements wait for the proposal to be accepted (section 16).

This proposal adds `@tessere/connector-neo4j`, which provides `Neo4jConnector`: a connector that runs Cypher queries against a Neo4j graph, with the Cypher fixed when a script is written and the values a run gives sent apart from it, as parameters. It is the Postgres connector for a graph database. It follows the principles of [the Postgres connector](postgres.md), and uses what that proposal added to the platform, declared requests and references into a connector, without changing either. What is new is how Cypher writes its parameters and labels, how a graph's values become JSON, and how the members of a cluster share reads and writes. Section 8 shows what the connector gives agents, which is the reason to propose it now.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Why a graph](#2-why-a-graph)
3. [Reading and writing a graph](#3-reading-and-writing-a-graph)
4. [Queries and parameters](#4-queries-and-parameters)
5. [Why data can't change a query](#5-why-data-cant-change-a-query)
6. [What a step gets](#6-what-a-step-gets)
7. [Checked by Neo4j](#7-checked-by-neo4j)
8. [Graphs for agents](#8-graphs-for-agents)
9. [The connector](#9-the-connector)
10. [Failures](#10-failures)
11. [How it works](#11-how-it-works)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

- **`Neo4jConnector`**, with `Query` blocks, for Neo4j 5.26, the long-term support release of Neo4j 5, or later, Neo4j's cloud service, Aura, included. It uses Neo4j's own driver for JavaScript, [`neo4j-driver`](https://github.com/neo4j/neo4j-javascript-driver), which is Apache-2.0, written in JavaScript, and has no native code.
- **Cypher written in the script**: the `cypher` of a `Query`, or of a step's `options`, is a string literal or a file of the project, never an expression. A step names a query of its connector, `query = @also-bought`, and `tessere validate` checks it, as it checks a step's SQL.
- **Parameters as Cypher writes them**, `$customer`, given by name in `params`, and sent apart from the query, in a message of their own in Neo4j's protocol, Bolt. Labels and relationship types are always part of the query's text: Cypher's labels taken from a value, `$(...)`, are refused.
- **Checked by Neo4j when the service starts**: `EXPLAIN` has Neo4j plan every query without running it, so a query it can't run stops the start. The plan also says whether a query reads or writes. A read goes to a reader of a cluster, and on a `readOnly` connector a write is refused before it is sent.
- **One response**, `{ rows, rowCount, row, counters }`, with nodes, relationships, paths, numbers and times as JSON data, and numbers never rounded.
- **Tools for agents**: workflows whose queries the script fixes, with the parameters that choose whose data it is bound to the caller (section 8). An agent reads the graph without writing Cypher.
- **Safe by default**: one transaction for each step, a time limit Neo4j enforces itself, retries only of what can't have changed anything, at most `maxRows` rows, and no data in errors or events.

## 2. Why a graph

A graph database keeps things and the relationships between them, each relationship with a type, a direction and properties of its own. It answers questions about how things connect, to a depth that isn't known in advance:

- the products bought by customers who bought what this customer bought;
- the orders that a late supplier's parts reach, through products, assemblies and shipments;
- the services an outage reaches, through what each depends on;
- accounts that share a device, an address or a card, as fraud rings do;
- the records of several systems that describe one customer, and how they are linked.

In SQL, each step along a relationship is a join, and a path of unknown length is a recursive query. In Cypher, Neo4j's query language, it is a pattern: `(c:Customer)-[:BOUGHT]->(p:Product)`, or `(s:Service)-[:DEPENDS_ON*1..5]->(d:Database)` for up to five steps. Neo4j is the most widely used graph database. Cypher is also spoken, as openCypher, by other graph databases, and GQL, the ISO standard for graph queries, grew from it.

**For agents**, a graph is a better source of tools than most tables:

- **One call for a question about connections.** An agent's tools are the service's workflows (AGT-010), and each tool call costs a turn: the model reads the result and asks again, with everything so far (AGT-012). A question three relationships deep, answered by three lookups, takes three turns. A workflow whose query follows the path takes one.
- **Facts with their context.** A knowledge graph, such as products with their parts and suppliers, or policies with the cases they cover, gives the model the facts a question needs and how they relate. That is what GraphRAG builds on. Its other half, finding where to start in the graph by meaning, needs embeddings, which Tessere doesn't have yet (section 15).
- **What an agent learns.** [The proposal for agents' memory](ai-agent-memory.md#10-memory-across-conversations) leaves memory across conversations to workflows that read and write the service's own data. A graph keeps what is learnt linked to the customer, the products and the cases it is about.

**A script can reach Neo4j today** in two ways, neither with the guarantees of the database connectors:

- **`HttpConnector` with Neo4j's Query API**, which takes a query and its parameters in the body of a request. The body can be an expression, so nothing keeps a value out of the Cypher; values come back in Neo4j's own typed JSON; and nothing is checked when the service starts.
- **`McpConnector` with Neo4j's MCP server**, whose tools take Cypher that the model writes, from what it reads, a customer's message included. `include` can keep the agent to the tool that reads, but the tools of a connector can't be bound ([the memory proposal, section 10](ai-agent-memory.md#10-memory-across-conversations)), so the script can't keep the model to one customer's part of the graph.

## 3. Reading and writing a graph

A connector names the database, and holds the queries the service runs. The password comes from a secret:

```text
Config
  neo4j
    uri = %env(NEO4J_URI, "neo4j://localhost:7687")%
    user = %env(NEO4J_USER, "shop_service")%
    password = %secret(NEO4J_PASSWORD)%

Neo4jConnector(graph)
  description = "Customers, products and what they bought"

  Config
    uri = {{ config.neo4j.uri }}
    user = {{ config.neo4j.user }}
    password = {{ config.neo4j.password }}
    database = "shop"

  Queries
    Query(customer)
      description = "A customer, by their id"
      cypher = "MATCH (c:Customer {id: $id}) RETURN c.id AS id, c.name AS name"

    Query(also-bought)
      description = "Products bought by customers who bought what this customer bought"
      cypher = %file("cypher/also-bought.cypher")%

    Query(add-purchase)
      cypher = "MATCH (c:Customer {id: $customer}) MATCH (p:Product {sku: $sku}) MERGE (c)-[b:BOUGHT]->(p) ON CREATE SET b.at = datetime() RETURN b.at AS at"
```

`Queries` and `Query` are written as the Postgres connector's are ([its proposal](postgres.md#2-reading-and-writing-a-database)). A long query reads better in a file of the project, `cypher/also-bought.cypher`:

```cypher
MATCH (c:Customer {id: $customer})-[:BOUGHT]->(:Product)<-[:BOUGHT]-(other:Customer)-[:BOUGHT]->(p:Product)
WHERE other <> c AND NOT EXISTS { (c)-[:BOUGHT]->(p) }
RETURN p.sku AS sku, p.name AS name, count(DISTINCT other) AS score
ORDER BY score DESC
LIMIT $limit
```

A `ConnectorStep` runs one query: one of its connector's, or Cypher of its own, with the values of its parameters:

```text
Steps
  ConnectorStep(suggestions)
    connector = @graph
    options
      query = @also-bought
      params
        customer = {{ params.customer }}
        limit = {{ params.limit }}

  ConnectorStep(orders)
    connector = @graph
    options
      cypher = "MATCH (:Customer {id: $customer})-[:PLACED]->(o:Order) RETURN o.id AS id, o.status AS status, o.total AS total ORDER BY o.placedAt DESC LIMIT 20"
      params
        customer = {{ params.customer }}
```

Each step stores the query's records as `rows`, objects keyed by the names its `RETURN` gives, and `rowCount`, `row` and `counters` (section 6). The suggestions are `state.suggestions.rows`, each `{ sku, name, score }`, and `score`, a count, is a number.

## 4. Queries and parameters

- **Cypher's own parameters.** A parameter is written `$name`, as Cypher writes it, and its value is given under that name in `params`. The SQL connectors' `:name` can't be used, since in Cypher `:` comes before a label, as in `(c:Customer)`. The keys of `params` must be exactly the names the query uses: a missing key, one the query doesn't use, and a value that is `undefined` fail the step with `NEO4J_INVALID_REQUEST`. `null` is a value. A name used twice is one parameter. Positional parameters, `$0`, are refused, so that a query never depends on the order of its values.
- **Where a parameter is.** The connector reads the text once, and finds `$name` outside strings (`'...'` and `"..."`), names in backticks and comments (`//` and `/* */`). A text that holds a quote or a comment that isn't closed is refused.
- **One query in each text.** A Cypher query chains as many clauses as it needs, reads and writes alike, and runs in one transaction, so a step makes several related changes at once with one query. A `;` outside strings and comments is refused, except at the end, where it is left out, so that a query copied from Neo4j's Browser runs as it is.
- **Refused when the text is read**, before anything is sent, with `NEO4J_INVALID_QUERY`:
  - **labels and relationship types taken from a value**, `$(...)`, `$any(...)` and `$all(...)`, which recent releases of Neo4j added. A label is to a graph what a table is to a database, and data must not choose it (section 5);
  - **`LOAD CSV`**, which reads a file of Neo4j's host, or any URL it is given;
  - **`CALL { ... } IN TRANSACTIONS`**, which commits as it goes, so a step that fails would have changed part of the graph. Neo4j itself refuses it inside a transaction, and the connector says so sooner.
- **Only reading and writing data.** Neo4j plans every query when it is checked, and says what kind it is (section 7). A query that reads, writes, or both, is run. A schema command, such as `CREATE INDEX` or `CREATE CONSTRAINT`, and an administration command, such as `CREATE USER`, are refused when they are checked: a service's indexes and users are for the tools that manage its database.
- **Numbers sent.** JSON has one kind of number, and Cypher two. A whole number, within 2^53, is sent as an `INTEGER`, and any other as a `FLOAT`, so that `LIMIT $limit` takes `10`, as Cypher requires an integer there. A list of numbers is sent as a list of one kind: of integers when each is whole, of floats otherwise, so that it can be kept as a property, which Neo4j allows only for lists of one kind, and given to a vector index. A property that must be a float, such as a price of `20`, is written so in the query: `SET p.price = toFloat($price)`.
- **Other values sent.** A text, a boolean and `null` are Cypher's own; a list is a `LIST`, and an object a `MAP`, each of its values sent as here. JSON has no dates, so a date is a text, which the query converts: `date($day)`, `datetime($at)`.
- **Writing Cypher in a string.** A string literal follows the rules of JavaScript's (DSL-053), so Cypher's single quotes need no escape inside double quotes: `"MATCH (o:Order {status: 'open'}) RETURN o.id AS id"`.

## 5. Why data can't change a query

Injection happens when a value from outside, such as a request's parameter, becomes part of the text of a query. The connector makes it impossible, as the Postgres connector does for SQL ([its proposal](postgres.md#4-why-sql-injection-cant-happen)):

- **The Cypher is fixed when the script is written.** The connector's manifest declares `cypher`, a `Query`'s and a request's, as a plain string, without `x-tessere.expression`, so `tessere validate` refuses an expression or a template in it (DSL-092), and `%env(...)%` and `%secret(...)%`. It takes a string literal or `%file(...)%`.
- **Values are sent apart from the Cypher.** Bolt sends a query's text and its parameters as separate fields of one message, and Neo4j reads each parameter as a value, never as Cypher.
- **Labels and relationship types can't come from data.** They are part of the text, and the forms that would take them from a value are refused (section 4). So a value can't reach nodes of another label, as `:Customer` might become `:Employee`, nor follow relationships of another type.

What the guarantee doesn't cover is what the script's author writes. Script authors are trusted (NFR-003):

- **A map a run gives**, as in `SET c += $changes` or `CREATE (c:Customer $customer)`, sets every property the map holds. The workflow's `Params` decide which those can be.
- **A property a run names**, `c[$field]`, reads or sets the property of that name.
- **A procedure that runs text as Cypher**, such as APOC's `apoc.cypher.run` or `apoc.periodic.iterate`, runs a parameter it is given as Cypher. The documentation says never to give them one.

What a service can do to the graph is decided by the user it signs in as. Neo4j Enterprise Edition and Aura have roles and privileges, down to labels and properties, and the documentation recommends a user that may do only what the service needs. Neo4j Community Edition has no roles, and every user may do everything, so there `readOnly` (section 9) is the guard for a service that only reads.

## 6. What a step gets

| Field      | What it is                                                                                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rows`     | The records the query returned, as objects keyed by the names of its `RETURN`, in order                                                                                       |
| `rowCount` | How many records it returned                                                                                                                                                  |
| `row`      | The first record, or `null`                                                                                                                                                   |
| `counters` | What the query changed: `nodesCreated`, `nodesDeleted`, `relationshipsCreated`, `relationshipsDeleted`, `propertiesSet`, `labelsAdded` and `labelsRemoved`, each 0 for a read |

`rows` and `row` are named as the SQL connectors' are, rather than `records`, as Neo4j names them, so that a workflow reads `state.customer.row` whatever the database. Cypher itself refuses two columns of the same name.

What a step stores is data that can be written as JSON: it is logged, checked against the step's `Result` and read by expressions. Each value is given as follows:

| Neo4j type                 | Value                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `INTEGER`                  | A number, when it is within 2^53; otherwise the step fails with `NEO4J_UNSAFE_NUMBER`                                                   |
| `FLOAT`                    | A number; `NaN` and the infinities fail with `NEO4J_UNSAFE_NUMBER`                                                                      |
| `STRING`, `BOOLEAN`        | As they are                                                                                                                             |
| `LIST`, `MAP`              | A list, an object, each of its values given as here                                                                                     |
| `NODE`                     | `{ elementId, labels, properties }`                                                                                                     |
| `RELATIONSHIP`             | `{ elementId, type, start, end, properties }`, with the `elementId` of the nodes it starts and ends at                                  |
| `PATH`                     | `{ nodes, relationships }`, in the order of the path                                                                                    |
| `DATE`                     | `"2026-12-04"`                                                                                                                          |
| `LOCAL TIME`, `ZONED TIME` | `"10:00:00.123"`, `"10:00:00.123+01:00"`                                                                                                |
| `LOCAL DATETIME`           | `"2026-12-04T10:00:00.123"`, without a time zone, as stored                                                                             |
| `ZONED DATETIME`           | `"2026-12-04T10:00:00.123+01:00"`, ISO 8601 with its offset, `Z` for UTC. The name of a zone, which Neo4j may keep besides, is left out |
| `DURATION`                 | ISO 8601, such as `"P1M14DT16H12M"`                                                                                                     |
| `POINT`                    | `{ srid, x, y }`, or `{ srid, x, y, z }`; for WGS 84, `x` is the longitude and `y` the latitude                                         |
| `ByteArray`                | Its bytes in Base64                                                                                                                     |
| `NULL`                     | `null`                                                                                                                                  |

- **Numbers are never rounded.** Neo4j's integers have 64 bits, and the driver gives them as its own objects, or rounded if asked to. The connector reads them exactly and gives a number only when it is one exactly; otherwise the step fails, naming the column. The query gives such a number as text, `toString(n.serial)`, to get its digits.
- **Times are never shifted.** They are read from their fields, never through a JavaScript `Date`, which would put a local time in the time zone of the host. A zoned time keeps its offset, rather than being turned into UTC, since the offset is part of what Neo4j keeps.
- **A node whole, or what is needed.** `RETURN c` gives the node, with its labels and every property; `RETURN c { .id, .name } AS customer`, a map projection, gives only those properties, as a plain object. The documentation recommends the second, which also keeps properties a step doesn't need, which can be personal data, out of the run. An `elementId` names a node or a relationship only while it exists, and Neo4j may give it to another later, so a script keeps a key of the data's own, such as a customer's `id`.
- **At most `maxRows` records**, 1000 by default. The connector pulls at most `maxRows` + 1, and a query that gives more fails with `NEO4J_TOO_MANY_ROWS`, rolled back, without the rest being read. A query that may give many says how many it needs, with `LIMIT`, or lets Neo4j aggregate, with `count` or `collect`.

## 7. Checked by Neo4j

A query can be valid Cypher and still be wrong for the graph. The connector asks Neo4j, as the Postgres connector asks Postgres ([its proposal](postgres.md#6-checked-by-postgres)):

- **When the service starts**, with `verify`, as by default, the connector signs in, and has Neo4j plan every query of every `Query` with `EXPLAIN`, which runs nothing. A query Neo4j refuses stops the service from starting, with an error that names the query, where it is in the script, Neo4j's message, and the line and column it points at.
- **What it learns.** The plan says whether the query reads (`r`), reads and writes (`rw`), writes (`w`), or changes the schema (`s`). The connector refuses the last, and anything Neo4j doesn't plan as one of these, such as an administration command (section 4). The others decide how the query runs: a read in a transaction that reads, which a cluster sends to a reader, and the rest in one that writes (section 9).
- **Warnings, not failures.** A graph has no schema that every node must follow, so a misspelt label is not an error in Cypher: `MATCH (c:Custmer)` finds nothing. Neo4j warns of a label, a relationship type or a property key that no node or relationship has. The connector reports each warning Neo4j gives of a query as `query.warned`, naming the query, except that a parameter has no value, which every query with parameters gets from `EXPLAIN`, but doesn't stop the start, since a graph that is still empty, and a service that makes the first nodes of a label itself, would otherwise never start. [Section 15](#15-open-questions) asks whether a connector should be able to make them failures.
- **Cypher in a step** is checked in the same way the first time the step runs, and the connector keeps what it learnt by the query's text, as for SQL in a step.
- **Without `verify`**, `verify = false`, the service starts while Neo4j can't be reached, and every query is checked the first time it runs.

## 8. Graphs for agents

An agent's tools are the service's workflows, and a workflow that runs a fixed query is a tool whose every call the script's author has read. The suggestions of section 3, for a shop's assistant that knows which customer it serves:

```text
AnthropicModel(claude)
  Config
    apiKey = {{ config.anthropic_api_key }}
    model = "claude-opus-5-5"

Agent(shop-assistant)
  description = "Helps a signed-in customer find products"
  model = @claude
  instructions = "You help a customer of the shop find products. Use suggestions for anything you recommend, and recommend only what it gives."
  prompt = {{ params.question }}

  Params
    customer: string
    question: string

  Result
    answer: string

  Tools
    Workflow(@suggestions)
      description = "Products this customer may like, from what customers like them bought. Call it when they ask for ideas."
      params
        customer = {{ params.customer }}

Workflow(suggestions)
  description = "Products a customer may like, best first"

  Params
    customer: string
    limit: integer
      minimum = 1
      maximum = 20

  Result
    products:
      - sku: string
        name: string
        score: integer

    resolver = {{ ({ products: state.suggestions.rows }) }}

  Steps
    ConnectorStep(suggestions)
      connector = @graph
      options
        query = @also-bought
        params
          customer = {{ params.customer }}
          limit = {{ params.limit }}
```

- **The model chooses only what the script leaves it.** The agent binds `customer` (AGT-011), so the model neither sees nor chooses it, and the tool's input is `{ limit }`, between 1 and 20, as the workflow's `Params` say. Whatever a message asks, the query reads the graph from this customer.
- **The query is the script's.** The model can't write Cypher, nor reach a label, a relationship type or a query the script doesn't have. A tool that writes, such as one that records what the customer liked, is a workflow with its own query, bound in the same way.
- **One turn for the path.** The query follows customer, products, other customers and their products in one call, which by lookups would take a turn for each step.

[OQ-37](../../SPEC.md#oq-37-queries-as-tools-for-agents) asks whether a database connector should offer its queries as tools itself, `Connector(@graph)` with `include = ["also-bought"]`, without a workflow around each. A query would then need a description and declared parameters ([OQ-38](../../SPEC.md#oq-38-the-parameters-of-a-query)), and the tools of a connector a way to be bound. Until then, the workflow is the tool, and this connector needs nothing more for agents.

## 9. The connector

| Setting           | Default   | Meaning                                                                                                                                   |
| ----------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `uri`             |           | Required. Where Neo4j is: `neo4j://host:7687`, which finds the members of a cluster, or `bolt://host:7687`, one server; with `+s` for TLS |
| `user`            |           | The user it signs in as                                                                                                                   |
| `password`        |           | Its password                                                                                                                              |
| `database`        |           | The database; without it, the user's home database                                                                                        |
| `readOnly`        | `false`   | Whether the connector refuses every query that writes                                                                                     |
| `poolSize`        | `10`      | How many connections the connector keeps at most to each server                                                                           |
| `timeout`         | `30000`   | Milliseconds an attempt may take, waiting for a connection included                                                                       |
| `maxRows`         | `1000`    | Records a step may get                                                                                                                    |
| `retryCount`      | `0`       | How many times a query that failed in a way that is safe to repeat is tried again                                                         |
| `retryDelay`      | `0`       | Milliseconds to wait before each retry                                                                                                    |
| `verify`          | `true`    | Whether it signs in, and every `Query` is checked, when the service starts                                                                |
| `applicationName` | `tessere` | The name its connections and transactions give, which `SHOW TRANSACTIONS` lists                                                           |

- **The URI** is Neo4j's own. Its scheme is `neo4j` or `bolt`, with `+s` for TLS that checks the server's certificate, as Aura's `neo4j+s://` URIs do, or `+ssc` for TLS that doesn't, for a server whose certificate is its own. A URI with a user, a password or options after `?` is refused: each is a setting. Like every setting of a connector, each may be an expression evaluated when the service starts, and the password a secret (CONN-004).
- **One driver** for each connector, which keeps its own pool of connections, and, for `neo4j://`, finds which members of a cluster read and which write, and finds them again when that changes.
- **One transaction for each step.** A step's query runs in a transaction of its own, which is committed only once its records have been read and converted, so a step that fails has changed nothing. The one exception is a connection that is lost while the commit is under way, whose outcome the connector can't know; the step then fails with `NEO4J_CONNECTION`, saying so. Each transaction carries `applicationName` and the query's id as its metadata, for those who look at what runs on the database.
- **Readers and writers.** A query Neo4j planned as a read runs in a transaction that reads, which a cluster sends to one of its readers, and any other in one that writes, which goes to the member that takes the database's writes.
- **Reading what it wrote.** The connector's transactions share their bookmarks, so a step reads the writes of the connector's earlier steps, also on a reader that must first catch up with them. Another instance of the service may read from a reader that hasn't caught up yet.
- **`readOnly`** refuses a query that Neo4j planned as one that writes, with `NEO4J_READ_ONLY`, before it is sent, and runs every transaction as one that reads, in which Neo4j itself refuses a write.
- **The timeout** (CONN-002) bounds each attempt, from the moment it asks for a connection. The transaction is given the time that is left as its time limit, which Neo4j enforces itself, so that it stops the query and rolls it back rather than let it run on after the connector has stopped waiting. Each gives `NEO4J_TIMEOUT`.
- **Retries** are off by default (CONN-003). The driver's own retries of transaction functions are not used, since they also retry a commit whose outcome isn't known: a write could happen twice. With `retryCount`, a query is tried again only when it can't have changed anything:
  - a connection that could not be had;
  - an error that Neo4j classes as transient, `Neo.TransientError.*`, which rolled the transaction back, such as a deadlock;
  - a member of a cluster that no longer takes the database's writes, after which the driver finds the one that does;
  - a connection lost before the commit, which ended the transaction with it; and for a read, one lost at any time.

  A query that timed out is not tried again, since trying again would add to the load that made it slow.

- **Closing** (CONN-005): `close()` closes the driver, and its connections, once.
- **Telemetry.** Each attempt is in a client span, named for its first clause and its query's id, `MATCH also-bought`, with `db.system.name` (`neo4j`), `db.namespace`, `db.operation.name`, `db.query.text`, the query with `$name` in place of each value, `server.address` and `server.port`, as [the Postgres connector's](../../packages/components/connector-postgres/SPEC.md#telemetry) are.
- **Events**, none of which holds the value of a parameter or a record:

| Event             | Level | When                                              | Data                                                                                      |
| ----------------- | ----- | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `queries.checked` | debug | The queries were checked when the service started | `count`, `duration`                                                                       |
| `query.warned`    | warn  | Neo4j warned about a query when it was checked    | `query` or `cypher`, Neo4j's `notification` code, and its message                         |
| `call.completed`  | debug | A query completed                                 | `query`, the query's id, or `cypher`, cut short at 200 characters; `rowCount`, `duration` |
| `call.retried`    | info  | A query failed in a way that is safe to repeat    | `query` or `cypher`, `attempt`, `neo4jCode`, `error`                                      |
| `call.failed`     | warn  | A query failed                                    | `query` or `cypher`, `code`, `neo4jCode`, `error`, `duration`                             |

The Cypher of a step is part of the script, not data, so the events may name it.

## 10. Failures

A step that fails has one of these codes:

| Code                    | When                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEO4J_INVALID_REQUEST` | `params` misses a name the query uses, has one it doesn't use, gives `undefined` for one, or isn't an object                                                              |
| `NEO4J_INVALID_QUERY`   | Neo4j refuses the query, for its syntax or its meaning; or it is of a kind the connector doesn't run, or uses what section 4 refuses                                      |
| `NEO4J_INVALID_VALUE`   | A value doesn't fit where it is used, such as a negative `LIMIT`, or a list of texts and numbers kept as a property; or a value can't be sent, such as an infinite number |
| `NEO4J_CONSTRAINT`      | A constraint refused a change: a unique, existence, key or type constraint, naming it                                                                                     |
| `NEO4J_CONFLICT`        | The transaction conflicted with another, as a deadlock, and retries didn't help                                                                                           |
| `NEO4J_READ_ONLY`       | A query that writes, on a `readOnly` connector                                                                                                                            |
| `NEO4J_PERMISSION`      | The user may not do it                                                                                                                                                    |
| `NEO4J_CONNECTION`      | Neo4j can't be reached, refused the credentials, or the connection was lost                                                                                               |
| `NEO4J_TIMEOUT`         | The attempt took longer than `timeout`                                                                                                                                    |
| `NEO4J_TOO_MANY_ROWS`   | The query gave more than `maxRows` records                                                                                                                                |
| `NEO4J_UNSAFE_NUMBER`   | An integer beyond 2^53, or a float that isn't finite                                                                                                                      |
| `NEO4J_ERROR`           | Anything else, with Neo4j's code                                                                                                                                          |

The error gives Neo4j's code, `neo4jCode`, such as `Neo.ClientError.Schema.ConstraintValidationFailed`, and from servers that give one its GQL status, `gqlStatus`. Neo4j's messages quote values, as in `Node(42) already exists with label Customer and property email = 'ann@example.com'`, so every quoted text of its message is written `'…'` or `"…"`. The one exception is the message of a query that isn't valid, a syntax or semantic error, which quotes the query, not data, and says where it is wrong. Labels, relationship types and property keys, which are written in the script, stay. So neither the error nor the events hold data the service was given.

**Answers, not failures**, since a workflow can't catch a step that fails yet ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)): a lookup that finds nothing gives `row = null`; `MERGE` makes a node or a relationship only when it isn't there yet, rather than fail on a unique constraint; and `OPTIONAL MATCH` gives `null` for a part of a pattern that isn't there.

## 11. How it works

```
ConnectorStep ──options──> Neo4jConnector.do ──neo4j-driver (Bolt)──> Neo4j
                                  │
                           Neo4jQuery  (one per Query, checked when the service starts)
```

- **`Cypher`** reads a query's text once: it finds the parameters, outside strings, names in backticks and comments, and refuses what section 4 refuses.
- **`Neo4jQuery`** is the script type `Neo4jConnector/Query`, of the kind `query`. It reads its Cypher when it is built, so that an error in it names its place in the script.
- **`Values`** converts what a step gives to what the driver sends, and what Neo4j gives back to JSON data (section 6).
- **`Neo4jConnector`** is built with its `Config`, its queries and its events. A call of its manifest, which the runtime awaits while the service starts, signs in and checks the queries (section 7). `do(request)` opens a session in the mode of its query, begins a transaction with its time limit and metadata, runs the query, reads at most `maxRows` + 1 records, converts them, and commits. `close()` closes the driver.
- **The driver** is `neo4j-driver`, or `neo4j-driver-lite`, the same driver without its reactive API and the RxJS it needs. Its integers are read as `BigInt`, so that none is rounded before the connector sees it, and its own retries of transaction functions are not used (section 9).
- **Tests** need no Neo4j, as the other database connectors' don't (NFR-017). They run the real driver against a stand-in for Neo4j's server that the tests start: a server that speaks Bolt 5's handshake, its messages and their encoding, PackStream, and answers each query as the test scripts it. It answers `ROUTE` too, so that `neo4j://` is tested, with its readers and writers. Bolt is a larger protocol than Redis's, and the stand-in is the largest part of the work. What only Neo4j can show, how it runs Cypher, is for end-to-end tests against Neo4j itself (section 15).

## 12. Changes to existing packages

| Package                    | Change                                                                                                           | Files                                                                                                                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@tessere/connector-neo4j` | New: its manifest, with its request and its response, which a test's mock of it is checked against (TEST-009)    | `packages/components/connector-neo4j`                                                                                                                                                            |
| The repository             | The package among the root's `references`, and its dependency in the lockfile                                    | `tsconfig.json`, `package-lock.json`                                                                                                                                                             |
| `@tessere/tessere`         | The Standard Distribution includes it                                                                            | `services.yaml`, `package.json`, `tsconfig.json`, `README.md`                                                                                                                                    |
| `@tessere/qa`              | A test that runs a script of its own on the connector end to end, against a stand-in of the test's own           | `services.yaml`, `package.json`, `tsconfig.json`, `src/Neo4j.test.ts`, `src/Scripts.test.ts`                                                                                                     |
| Examples                   | `hello-neo4j`: a shop's graph, with its Compose file and tests, and the assistant of section 8                   | `examples/hello-neo4j`                                                                                                                                                                           |
| Documentation              | The Reference, the User Guide, the internals, the logger SPEC's events, and the lists of packages and connectors | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `docs/README.md`, `packages/components/logger/SPEC.md`, `packages/components/SPEC.md`, `SPEC.md`, `README.md`, `CONTRIBUTING.md` |
| Proposals                  | The number of packages a release publishes                                                                       | `docs/proposals/release.md`                                                                                                                                                                      |

Nothing changes in the platform: the declared request and the reference into a connector of [the Postgres proposal](postgres.md#9-declared-requests) serve as they are. The connector's request is the Postgres connector's, with `cypher` in place of `sql`:

```yaml
request:
  type: object
  properties:
    query:
      description: A query of the step's connector
      x-tessere: { reference: query, within: connector }
    cypher:
      type: string
      minLength: 1
      description: The query, when it isn't one of the connector's queries
    params:
      type: object
      description: The values of the query's parameters, by name
      x-tessere: { expression: runtime }
  additionalProperties: false
  x-tessere: { exactlyOne: [query, cypher] }
```

## 13. Alternatives considered

- **Neo4j's MCP server, through `McpConnector`**, which works today. The model writes the Cypher, from what it reads, and the script can't bind the tools to one customer (section 2). It suits exploring a graph by hand, not a service.
- **Neo4j's Query API, through `HttpConnector`**, which also works today. The query is in the body of a request, which can be an expression, so nothing keeps data out of it, and nothing is checked before it runs.
- **`:name` for parameters**, as the SQL connectors write them, so that every database connector writes them alike. In Cypher, `:` comes before a label, so `(c:Customer)` would hold a parameter, and the connector would have to translate a text that Neo4j's own tools don't read.
- **Operations without Cypher**, such as `operation = "merge"`, `label = "Customer"`, `properties = { ... }`. Shorter for one node, but a second, weaker query language, without patterns, which are why a graph is used; and its labels could come from data. This is [OQ-41](../../SPEC.md#oq-41-operations-on-tables), for graphs.
- **Labels from data, checked against a list**, so that `$(...)` could be used with labels the script names. The list would be a second place to keep in step with the queries, for what a query can already do with `WHERE c:Gold OR c:Silver`, or one query for each label.
- **The driver's transaction functions**, `executeRead` and `executeWrite`, which retry for up to 30 seconds. They retry a commit whose outcome isn't known, and run past `timeout`; the connector keeps the choice of what to retry, as CONN-003 asks.
- **Numbers as the driver sends them**, every one a `FLOAT`. `LIMIT $limit` would refuse `10.0`, and a count of `3` would be kept as `3.0`.
- **Integers as the driver gives them**, its own `Integer` objects, which aren't JSON, or rounded numbers, which are silently wrong.
- **Results as a graph**, with each node and relationship once, as Neo4j's Browser shows them. One shape for every query is simpler for a workflow; a query that needs a graph returns its paths.
- **A connector for every database that speaks Bolt.** Memgraph and Amazon Neptune speak Bolt, but differ in Cypher, in `EXPLAIN` and in what a plan says, which is what the connector's checks rely on. Section 15 lists them.
- **A step type of the connector's own**, such as `CypherStep`, for the reasons [the Postgres proposal](postgres.md#13-alternatives-considered) gives.

## 14. Phases

| Phase                        | Contents                                                                                                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The connector             | `Cypher`, `Values`, `Neo4jQuery` and `Neo4jConnector`, tested with the real driver against a stand-in that speaks Bolt (section 11)                                                                |
| 2. Distribution and examples | The Standard Distribution includes the connector; `examples/hello-neo4j`, with the assistant of section 8; the end-to-end test in `packages/qa`; the Reference, the User Guide and the logger SPEC |
| Later                        | Section 15                                                                                                                                                                                         |

## 15. Open questions

- **Embeddings, and finding by meaning.** GraphRAG finds where to start in a graph by meaning, with a vector index, then follows relationships from there. Neo4j's vector indexes take a list of numbers, which the connector already sends (section 4), but Tessere can't make one: `IModel` has no embeddings, as [the memory proposal](ai-agent-memory.md#4-is-it-worth-it) notes. Embeddings are a proposal of their own, which every database that searches by vector would use, Postgres with pgvector and MongoDB among them. Until then, Neo4j's GenAI plugin can make an embedding inside a query, with a provider's key as a parameter.
- **Queries as tools for agents** ([OQ-37](../../SPEC.md#oq-37-queries-as-tools-for-agents)), with declared parameters ([OQ-38](../../SPEC.md#oq-38-the-parameters-of-a-query)) and tools of a connector that can be bound (section 8). A graph's queries are among the most useful an agent could have.
- **Warnings as failures.** A setting, or a list of labels, by which a label or a property that no node has stops the start, for a graph whose labels are known (section 7).
- **The Neo4j listener**, which would start a workflow for each change to the graph, through Neo4j's change data capture, which Enterprise Edition and Aura have. A proposal of its own.
- **Several queries in one transaction**, and transactions across steps ([OQ-42](../../SPEC.md#oq-42-transactions-across-steps)). One query does most of what several statements would.
- **Procedures that run text as Cypher**, such as APOC's: should the connector refuse a call of them (section 5)?
- **The certificate of an authority of the organization's own**, for TLS. The driver reads one from files rather than taking it as text, as the other connectors' `tlsCa` and `sslCa` do.
- **Other ways to sign in** ([OQ-46](../../SPEC.md#oq-46-signing-in-without-a-password)): Neo4j takes a bearer token, such as one of single sign-on.
- **Other databases that speak Bolt**, such as Memgraph and Amazon Neptune (section 13).
- **The Standard Distribution.** The proposal includes the connector, as it includes the other databases; the driver is JavaScript, and adds little to the image. Graphs are less common than tables, so a reviewer may prefer to leave it to the distributions that need it (NG1).
- **End-to-end tests against Neo4j itself.** Answered: `npm run test:systems neo4j` runs them, with scripts of their own (NFR-018, NFR-024).
- The open questions of [the Postgres proposal](postgres.md#15-open-questions) that apply to every database connector: declared responses, large results, health (CONN-006) and changes to the database's schema.

## 16. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `CNJ-`, is added to the connector-neo4j SPEC, as `CPG-` is for Postgres. It covers the connector's settings and its URI; queries, their Cypher and its parameters, and what is refused; the request of a step; the checks of Neo4j, the kinds of query and their warnings; transactions, readers, writers and bookmarks; values and their types, `maxRows` and exact numbers; the timeout, retries and closing; the failures, their codes and what their messages leave out; and the events.
- CONN-007 names `Neo4jConnector` among the Standard Distribution's connectors, and section 1.4 lists the package.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the connector's.
- Appendix C notes that Cypher is fixed when a script is written, that values are sent apart from it, and that labels and relationship types never come from data.
- The open questions of section 15 become open questions of the specification.
