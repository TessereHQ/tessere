# Tessere documentation

| Document                             | For                      | What it covers                                                                                                                                                                                           |
| ------------------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Tutorial](tutorial.md)              | Anyone new to Tessere    | Build a first service step by step: a route, a workflow, configuration, a check of each request, and tests. Its script is [index.tess](index.tess), with its tests in [index.test.tess](index.test.tess) |
| [User Guide](user-guide.md)          | Script authors           | How to write scripts and run the services they describe                                                                                                                                                  |
| [Testing](testing.md)                | Script authors           | How to write tests for a script, with mocks in place of the systems it calls, run them, and read what they report                                                                                        |
| [Reference](reference.md)            | Script authors           | Every command, block, attribute, event and diagnostic, in detail                                                                                                                                         |
| [Building a distribution](distro.md) | Distribution maintainers | How to set a distribution up, choose its components with `tessere distro`, and publish it as an npm package, an image, or both                                                                           |
| [Internals](internals.md)            | Component developers     | How Tessere is built, and how to write components                                                                                                                                                        |

The [examples](../examples):

- [hello](../examples/hello/index.tess), the smallest service;
- [hello-workflow](../examples/hello-workflow/index.tess), the smallest service that does something: a route whose handler runs a workflow;
- [hello-typescript](../examples/hello-typescript/index.ts), the same service as hello-workflow, wired up in TypeScript with `@tessere/framework`, without a script;
- [hello-agent](../examples/hello-agent/index.tess), the smallest agent, which answers questions with a workflow as its tool, with a chat page that shows the answer as it is written;
- [hello-mcp](../examples/hello-mcp/index.tess), the smallest MCP server, which offers workflows as tools to agents elsewhere;
- [hello-mcp-client](../examples/hello-mcp-client/index.tess), the smallest MCP client, whose workflow and agent use the tools of hello-mcp;
- [hello-openapi](../examples/hello-openapi/index.tess), the smallest service with an OpenAPI document, whose listener checks each request against it;
- [hello-openapi-client](../examples/hello-openapi-client/index.tess), the smallest client of such a service, whose connector checks each request against the document before it sends it;
- [hello-schedule](../examples/hello-schedule/index.tess), the smallest scheduled service, whose workflows run on a timetable of cron expressions;
- [hello-postgres](../examples/hello-postgres/index.tess), [hello-mysql](../examples/hello-mysql/index.tess) and [hello-mongodb](../examples/hello-mongodb/index.tess), the smallest services that read and write a database, each with a `compose.yaml` that starts one;
- [hello-neo4j](../examples/hello-neo4j/index.tess), the smallest service with a graph, which reads a shop's customers, records their purchases and suggests products from what customers like them bought, with an agent whose one tool reads the graph from the customer the script binds, and a `compose.yaml` that starts a Neo4j;
- [hello-redis](../examples/hello-redis/index.tess), the smallest service with Redis, which keeps a shop's carts for a day after they last change, counts the products put in carts in a sorted set, and adds the orders placed to a stream, with a `compose.yaml` that starts a Redis;
- [hello-files](../examples/hello-files/index.tess), the smallest service that handles files, whose workflow turns each order dropped into an inbox into a receipt, and whose routes show that no path can leave its root;
- [hello-kafka](../examples/hello-kafka/index.tess), the smallest service on Kafka, whose HTTP routes send orders to a topic and whose listener reads them back and fulfils them, sending what it can't handle to a dead-letter topic, with a `compose.yaml` that starts a Kafka of one broker;
- [hello-amqp](../examples/hello-amqp/index.tess), the smallest service on an AMQP broker, whose HTTP routes send orders to a RabbitMQ exchange and whose listener reads them back from a queue and fulfils them, rejecting what it can't handle for RabbitMQ to dead-letter, with a `compose.yaml` that starts a RabbitMQ, and a `compose.activemq.yaml` that starts an ActiveMQ;
- [hello-grpc](../examples/hello-grpc/index.tess), the smallest service with gRPC, whose listener serves a catalogue from a `.proto` file and whose HTTP routes call it through its connector, answering a product it doesn't sell with `NOT_FOUND`;
- [hello-graphql](../examples/hello-graphql/index.tess), the smallest service with GraphQL, whose listener serves a catalogue from its schema, with GraphiQL, resolving its queries and a mutation with workflows, and a product's stock with a resolver of its own, and whose HTTP routes ask it through its connector, whose queries are checked against the schema when the service starts;
- [hello-soap](../examples/hello-soap/index.tess), the smallest service with SOAP, whose listener serves a catalogue from a WSDL and the schema it imports, refusing a call without the shop's WS-Security username token, and publishes the WSDL, and whose HTTP routes call it through its connector, answering a product it doesn't sell from the WSDL's fault, with its typed detail;
- [hello-telemetry](../examples/hello-telemetry), the telemetry a service gives out of the box, whose schedule calls the service's own API every few seconds, with logs, traces and metrics sent over OTLP through an OpenTelemetry Collector to Loki, Jaeger and Prometheus, and a `compose.yaml` that starts them with Grafana and a dashboard;
- [logging](../examples/logging), which shows what a service logs, and how a script shapes its app log;
- [tea-shop](../examples/tea-shop), a small shop whose workflows run steps at once and one after another in bundles, call other workflows, and wait, laid out in several files and bundled into one;
- [extended](../examples/extended/index.tess), which shows every feature of the language with a distribution of its own, [services.yaml](../examples/extended/services.yaml). It validates, but uses parts that don't run yet.

The [specification](../SPEC.md) describes the whole design, including what is planned, as requirements.
