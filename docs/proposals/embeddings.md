# Proposal: embeddings, and finding by meaning

Status: draft, 2026-12-06. Not implemented. The scripts here use `EmbedStep` and the embedder types, which don't exist yet, so `tessere validate` can't check them, and their queries haven't run against the databases they name.

This proposal adds embeddings to Tessere: a kind of component, `embedder`, with a type for each provider, and a step, `EmbedStep`, that turns texts into vectors, which a connector then keeps in a database that indexes them, or searches it with. It answers the first open question of [the Neo4j proposal](neo4j.md#15-open-questions), and gives [the memory proposal](ai-agent-memory.md#4-is-it-worth-it) the half of recall by meaning that it found missing. With the database connectors that exist, it is what retrieval-augmented generation (RAG) needs: finding the passages, products or nodes a question is about, by what it means rather than the words it uses, and giving them to a model. GraphRAG, which [the Neo4j proposal](neo4j.md#2-why-a-graph) describes, then follows the graph's relationships from what was found.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Why embeddings](#2-why-embeddings)
3. [A complete example](#3-a-complete-example)
4. [Embedders](#4-embedders)
5. [The step](#5-the-step)
6. [Vectors in databases](#6-vectors-in-databases)
7. [Retrieval for agents](#7-retrieval-for-agents)
8. [Changing the model](#8-changing-the-model)
9. [Events, telemetry and debugging](#9-events-telemetry-and-debugging)
10. [Testing](#10-testing)
11. [How it works](#11-how-it-works)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

- **A kind of its own, `embedder`**, beside `model`, written directly in `Service`, as models are. One type for each provider: `OpenAIEmbedder`, `VoyageEmbedder`, `BedrockEmbedder` and `OpenRouterEmbedder`, each in the package of its provider's models, or of its own for Voyage AI. OpenRouter's package is itself [a proposal](ai-agents.md#18-openrouter-proposed-2026-12-13), so its embedder comes last. Anthropic has no embedding model of its own, and points to Voyage AI, now part of MongoDB.
- **`EmbedStep`**, in a workflow, which gives one text, or a list of them, to an embedder, and stores their vectors: `vector`, the first, and `vectors`, all of them, in order, as a database step stores `row` and `rows`.
- **What a text is for**, `purpose = "query"` or `"document"`, which providers that embed a question and a passage differently are told, and the others ignore.
- **Dimensions written in the script.** An embedder's `dimensions` is the length of every vector it gives. It asks the provider for vectors of that length, and checks each one, so that a vector that doesn't fit the database's index fails where it is made, with an error that says so.
- **Vectors are lists of numbers**, JSON data, which the database connectors already send. Neo4j and MongoDB need no change. The Postgres connector sends a parameter of pgvector's type in pgvector's own text. Redis can't search by vector yet (section 6).
- **Search is a workflow, and so a tool.** An agent searches by meaning with a workflow that embeds what the model asks for and runs the script's query, with the parameters that say whose data it is bound by the script, as for any tool (AGT-011).
- **Safe by default**: no text and no vector in events, logs or spans; retries, which are always safe, since an embedding changes nothing; a text too long for the model fails rather than being cut short; and tests that reach no provider.

## 2. Why embeddings

An **embedding** is a list of numbers, a vector, that a model gives a text, such that texts that mean much the same get vectors that are close, whatever words they use. "Something to keep my tea warm" and "a quilted cover for a teapot" share no word, but their vectors are near each other. The vectors of one model all have the same length, its **dimensions**, such as 1024. A database with a **vector index** keeps a vector beside each record, and finds the records whose vectors are nearest to one it is given, quickly, among millions.

That is search by meaning. It is what these need:

- **Search** that finds what a customer describes, rather than what they name: a product, a help article, a clause of a contract.
- **Retrieval-augmented generation (RAG).** A model answers from the organization's own documents, which it was never trained on. The passages nearest to the question are found and given to the model with it. The model answers from them, and says where.
- **GraphRAG.** In a graph, what was found is a place to start: the product nearest to the question, then its parts, its suppliers and what is bought with it, by the graph's relationships, in the same query.
- **Recall by meaning**, which [the memory proposal](ai-agent-memory.md#10-memory-across-conversations) left out: the notes about a customer that concern this question, not the last twenty.
- **Similar records**: tickets like this one, and how they were solved; a duplicate supplier, under another name.

**A script can make embeddings today** in two ways, neither with what a model has:

- **`HttpConnector` with the provider's API.** It works. But the script writes the provider's request and reads its response, so changing provider changes every workflow that embeds. Nothing checks the length of the vectors. A rate limit isn't tried again: the call is a `POST`, which the connector never repeats. An agent's budget (AGT-012) doesn't see the call. And a test's mock writes the provider's whole response, vectors included.
- **Inside the database's query**, as Neo4j's GenAI plugin can: `ai.text.embed($text, 'openai', $options)`, with the provider's key among its options, which was `genai.vector.encode` before Neo4j 2025.11. It works for Neo4j only, with the providers its plugin knows, among which Voyage AI isn't, and the provider's key is a parameter of the query, which the database may log with its queries. The provider is called while the transaction is open, within the connector's `timeout`, and its failures are the database's.

The databases already search by vector. Neo4j has vector indexes, Postgres has pgvector, MongoDB has `$vectorSearch`, and the connectors send a vector as a list of numbers (section 6). What Tessere lacks is the vector of the question: the half [the Neo4j proposal](neo4j.md#15-open-questions) found missing.

## 3. A complete example

The shop of [examples/hello-neo4j](../../examples/hello-neo4j/index.tess), whose products get descriptions that a customer can search by meaning, and whose assistant can follow what it finds through the graph. The vector index is made by the database's tools, as every index is (section 6), in `seed.cypher`:

```cypher
CREATE VECTOR INDEX product_description IF NOT EXISTS
FOR (p:Product) ON p.embedding
OPTIONS { indexConfig: { `vector.dimensions`: 1024, `vector.similarity_function`: 'cosine' } };
```

The script gets an embedder, two queries and two workflows. Only `VoyageEmbedder` and `EmbedStep` are new:

```text
Config
  voyage_api_key = %secret(VOYAGE_API_KEY)%

// Gives a text a vector of 1024 numbers, by its meaning. Products'
// descriptions and customers' questions must have vectors of the same
// model, so both use this one.
VoyageEmbedder(meaning)
  description = "The meaning of products' descriptions, and of what customers ask for"

  Config
    apiKey = {{ config.voyage_api_key }}
    model = "voyage-4"
    dimensions = 1024

Neo4jConnector(graph)
  // Config and the queries of hello-neo4j, and:

  Queries
    Query(describe)
      description = "Keeps a product's description, and its vector"
      cypher = "MATCH (p:Product {sku: $sku}) SET p.description = $description, p.embedding = $embedding RETURN p.sku AS sku"

    Query(nearest-products)
      description = "The products whose descriptions are nearest to a question, with what is bought with them"
      cypher = %file("cypher/nearest-products.cypher")%
```

`cypher/nearest-products.cypher` finds where to start by meaning, then follows the graph:

```cypher
// The products whose descriptions are nearest to the question, best first,
// each with the products most often bought by the customers who bought it.
CALL db.index.vector.queryNodes('product_description', $count, $question)
YIELD node AS product, score
OPTIONAL MATCH (product)<-[:BOUGHT]-(:Customer)-[:BOUGHT]->(other:Product)
WHERE other <> product
WITH product, score, other, count(*) AS together
ORDER BY score DESC, together DESC
WITH product, score, collect(other.name)[0..3] AS boughtWith
RETURN product.sku AS sku, product.name AS name, score, boughtWith
ORDER BY score DESC
```

`db.index.vector.queryNodes` runs on Neo4j 5.26, which hello-neo4j runs, and later. Neo4j deprecated it in 2026.04, in favour of the `SEARCH` clause of Cypher 25, from 2026.01, whose `WHERE` filters inside the index, on properties the index declares:

```cypher
MATCH (product:Product)
  SEARCH product IN (VECTOR INDEX product_description FOR $question LIMIT 10) SCORE AS score
```

On a release that deprecates the procedure, Neo4j warns of it when the query is checked, and the connector reports the warning as `query.warned` when the service starts. Section 15 asks how the connector runs Cypher 25.

One workflow keeps a description and its vector; the other searches:

```text
Workflow(describe-product)
  description = "Keeps a product's description, so that customers can find it by what it is"

  Params
    sku: string
    description: string
      maxLength = 2000

  Result
    found: boolean

    resolver = {{ ({ found: state.save.row !== null }) }}

  Steps
    EmbedStep(meaning)
      embedder = @meaning
      text = {{ params.description }}
      purpose = "document"

    ConnectorStep(save)
      connector = @graph
      options
        query = @describe
        params
          sku = {{ params.sku }}
          description = {{ params.description }}
          embedding = {{ state.meaning.vector }}

Workflow(find-products)
  description = "Products that match what a customer describes, by meaning, best first, with what is often bought with each"

  Params
    question: string
      maxLength = 500
      description = "What the customer is looking for, in their words"
    count: integer
      minimum = 1
      maximum = 10

  Result
    products:
      - sku: string
        name: string
        score: number
        boughtWith: [string]

    resolver = {{ ({ products: state.products.rows }) }}

  Steps
    EmbedStep(question)
      embedder = @meaning
      text = {{ params.question }}
      purpose = "query"

    ConnectorStep(products)
      connector = @graph
      options
        query = @nearest-products
        params
          question = {{ state.question.vector }}
          count = {{ params.count }}
```

The assistant of hello-neo4j gets the search as a second tool:

```text
Agent(shop-assistant)
  // As in hello-neo4j, with:

  Tools
    Workflow(@suggestions)
      params
        customer = {{ params.customer }}

    Workflow(@find-products)
      description = "Products that match what the customer describes. Call it when they ask for something by what it does or what it is like."
```

- **The question's vector is made at run time; the descriptions' when they change.** `describe-product` runs once for each description, from a route, a file or a queue. `find-products` runs for each question, and embeds only the question.
- **One embedder for both.** A description and a question are compared only if one model made both vectors, and with the same dimensions. Both workflows use `@meaning` (section 8).
- **`purpose`** tells Voyage which side of the search a text is on. A question is short and asks; a description is long and tells. Models trained for search embed them so that the one finds the other.
- **The vector stays in the database.** The queries return the product's fields, not its `embedding`, which is 1024 numbers that no step needs (section 9).
- **The tool's input is `{ question, count }`**, as the workflow's `Params` say. The model writes the question in its own words, and the script decides what is searched, and how.

## 4. Embedders

An embedder is a definition of the service, of the kind `embedder`, written directly in `Service`, which gathers them in its inline collection `Embedders` (DSL-126). A step refers to one by its id, `embedder = @meaning`, which `tessere validate` checks is an embedder, as it checks that an agent's `model` is a model.

| Setting      | Default | Meaning                                                                                                           |
| ------------ | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `apiKey`     |         | The provider's key, from a secret                                                                                 |
| `model`      |         | Required. The provider's id of the model, such as `text-embedding-3-small`                                        |
| `dimensions` |         | Required. The length of every vector, which the database's index is made for                                      |
| `maxTexts`   | `1000`  | Texts one step may embed                                                                                          |
| `timeout`    | `60000` | Milliseconds one call to the provider may take                                                                    |
| `retryCount` | `2`     | How many times a call that failed for a passing reason, such as a rate limit or a lost connection, is tried again |
| `baseUrl`    |         | Another address for the provider's API, such as a gateway                                                         |

The settings every provider has have the same names in every embedder, as MDL-006 asks of models, and the same names as a model's. A type adds what its provider needs: `organization` for OpenAI, the region and credentials of `BedrockModel` for Bedrock, and for OpenRouter the settings of `OpenRouterModel` that say which providers may answer and what they may do with the data, `dataCollection`, `deny` by default, among them ([ai-agents, section 18](ai-agents.md#18-openrouter-proposed-2026-12-13)).

| Type                 | Package                     | Calls                                                                                                                                                                                                                           | `purpose` sent as                                                                                                                         | `dimensions` asked for as                                                                                              |
| -------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `OpenAIEmbedder`     | `@tessere/model-openai`     | OpenAI's Embeddings API, through `openai`, for `text-embedding-3-small` and `-large`                                                                                                                                            | Not sent: OpenAI's models take none                                                                                                       | `dimensions`                                                                                                           |
| `VoyageEmbedder`     | `@tessere/model-voyage`     | Voyage AI's embeddings API, through `voyageai`, for `voyage-4`, `voyage-4-large`, `voyage-4-lite` and Voyage's other text models                                                                                                | `input_type`, `query` or `document`                                                                                                       | `output_dimension`                                                                                                     |
| `BedrockEmbedder`    | `@tessere/model-bedrock`    | `InvokeModel`, through `@aws-sdk/client-bedrock-runtime`, for Amazon Titan Text Embeddings V2, Cohere Embed v3 and v4, and Amazon Nova Multimodal Embeddings                                                                    | Cohere: `input_type`, `search_query` or `search_document`; Nova: `embeddingPurpose`, `TEXT_RETRIEVAL` or `GENERIC_INDEX`; Titan: not sent | Titan: `dimensions`; Cohere v4: `output_dimension`; Nova: `embeddingDimension`; Cohere v3: 1024, which it can't change |
| `OpenRouterEmbedder` | `@tessere/model-openrouter` | OpenRouter's [embeddings API](https://openrouter.ai/docs/api/api-reference/embeddings/submit-an-embedding-request.md), through `openai`, for the embedding models of several providers, such as `openai/text-embedding-3-small` | `input_type`, whose values are to be checked (below)                                                                                      | `dimensions`                                                                                                           |

- **Dimensions are checked.** An embedder asks its provider for vectors of `dimensions` numbers, where the model can give several lengths, and checks the length of every vector it gets. One of another length fails the step with `EMBED_WRONG_DIMENSIONS`, naming the embedder, its `dimensions` and the length it got. A model whose length is fixed, and isn't `dimensions`, fails the same way the first time it is called. So a script whose `model` changed, without its index, fails where the vector is made, rather than in the database, with a message about the index, or not at all.
- **What a text is for.** `purpose` comes from the step (section 5). A type sends it in the form its provider takes, and leaves it out for a model that takes none. Without it, the provider's default.
- **Texts are never cut short.** A text longer than the model takes fails the call, with the provider's message, rather than being shortened, as Voyage AI shortens it unless told not to. Each type tells its provider not to: `truncation` off for Voyage AI, `NONE` for Cohere and Nova. A description cut short can't be found by what its end says. A script embeds long documents in parts (section 15).
- **Many texts in few calls.** A step's texts are sent in calls of at most as many texts, and tokens, as the provider takes in one, one call after another, and their vectors are given back in the order of the texts. OpenAI takes 2048 texts in a call, Voyage AI 1000 and Cohere 96, each up to a number of tokens; Titan and Nova take one, so a step of many texts makes as many calls.
- **Retries are safe.** An embedding changes nothing, so a call is tried again, up to `retryCount` times, after any failure the provider's SDK says is passing: a rate limit, a server's error, a connection that was lost or timed out. The SDK's own retries are used, as the model types use them.
- **Numbers as the provider gives them.** Each number is a float, given as a JSON number. Tessere neither rounds nor normalizes a vector. Cosine similarity, which the indexes here use, doesn't depend on a vector's length.
- **Nothing is called when the service starts.** An embedder is built, with its settings checked, without a call to its provider, as a model is. A wrong key or model is found by the first step that embeds.

**OpenRouter is less certain than the others**, since it passes a request on to models of several makers. Three things are to be checked against its API before `OpenRouterEmbedder` is written:

- **The values of `input_type`.** [Its guide](https://openrouter.ai/docs/api_reference/embeddings.md) gives `query` and `document`, and the reference of its API `search_query` and `search_document`.
- **Texts that are too long.** Its documentation, as far as it was read, gives no way to refuse a text being cut short. If a model behind it shortens one without saying so, the type can't keep the rule above, and its SPEC must say so.
- **Texts in one call.** No limit was found in its documentation either, so the type sets a low one of its own.

An embedder's contract, `IEmbedder`, is `@tessere/agent`'s, beside `IModel`, since its steps are what use it (section 11). Core defines no interface for the kind, as it defines none for `model` (CORE-019).

## 5. The step

`EmbedStep` gives its texts to its embedder, and stores their vectors:

| Field       | Meaning                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| `embedder`  | Required. The embedder, `@id`                                                                            |
| `text`      | One text, evaluated each time the step runs                                                              |
| `texts`     | A list of texts, evaluated each time the step runs                                                       |
| `purpose`   | `query`, for a text that is searched with, or `document`, for one that is searched for. Without it, none |
| `condition` | As for every step                                                                                        |
| `Result`    | As for every step: a schema the step's value is checked against                                          |

A step gives exactly one of `text` and `texts`, which the manifest says with `exactlyOne` and `tessere validate` checks. `purpose` is a literal, since what a text is for is part of the script, not of the data.

What the step stores:

| Field     | What it is                                                                             |
| --------- | -------------------------------------------------------------------------------------- |
| `vectors` | A vector for each text, in the order of the texts: each a list of `dimensions` numbers |
| `vector`  | The first, or `null` for an empty list                                                 |

`vector` and `vectors` are named as a database step's `row` and `rows` are, so that a step that embeds one text reads `state.question.vector`, and one that embeds many `state.passages.vectors`.

- **An empty list** is embedded without a call: `vectors` is `[]` and `vector` `null`.
- **A text that isn't one**, such as a number, `null`, `undefined` or a text of only spaces, fails the step with `EMBED_INVALID_TEXT`, naming its place in the list, before anything is sent. Providers refuse an empty text, and a vector of nothing would find something anyway.
- **More texts than `maxTexts`** fail with `EMBED_TOO_MANY_TEXTS`, before anything is sent. A workflow that embeds more does it in parts, one run for each, as `describe-product` does one description at a time.
- **In an agent's run**, such as in a workflow that is one of its tools, the step spends the tokens it read from the budgets around it, and fails with `AGENT_BUDGET`, without a call, when nothing is left (AGT-012); when the run ends, its call is aborted, and the step fails with `AGENT_CANCELLED` (AGT-006). It finds both through `$context`, as `PromptStep` does (AGT-030).
- **A call that fails**, after its retries, fails the step with `EMBED_CALL_FAILED`, with the provider's message, which names neither the text nor the key.

## 6. Vectors in databases

A vector is a list of numbers, which a step gives a connector as a parameter, like any other value. What each database needs:

| Database           | Keeps a vector                                                                 | Searches with one                                                                                     | Change to the connector                                                  |
| ------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Neo4j              | `SET p.embedding = $embedding`: a list of floats, which a vector index indexes | `SEARCH`, from 2026.01, or `db.index.vector.queryNodes('index', $count, $question)` before; both read | None                                                                     |
| Postgres, pgvector | `INSERT ... VALUES (..., :embedding)` into a `vector(1024)` column             | `ORDER BY embedding <=> :question LIMIT 5`                                                            | A parameter of the type `vector` or `halfvec` is sent as pgvector's text |
| MongoDB            | A field of the document, a list of numbers                                     | `$vectorSearch`, with `queryVector: ":question"`, in an `aggregate`                                   | None                                                                     |
| Redis              | Not yet: `VADD`, of Redis 8's vector sets                                      | Not yet: `VSIM`                                                                                       | Two commands (section 15)                                                |
| MySQL              | Not yet                                                                        | Not yet                                                                                               | Section 15                                                               |

- **Neo4j.** The connector sends a list of numbers with a fraction in any of them as a list of floats, all of one kind, as Neo4j keeps a property and a vector index takes it ([the Neo4j proposal, section 4](neo4j.md#4-queries-and-parameters)). A vector Neo4j gives back, a property or Neo4j's own `VECTOR` type, is a list of numbers ([section 6](neo4j.md#6-what-a-step-gets)). `SET p.embedding = $embedding` keeps a list; Neo4j's `VECTOR` type, from 2025.10, which takes less room, is kept with `vector($embedding, 1024, FLOAT32)`, in Cypher 25. Nothing changes.
- **Postgres with pgvector.** A list is sent today as a Postgres array, `{0.1,0.2}`, which pgvector's `vector` doesn't read: it reads `[0.1,0.2]`, which is the list's JSON. The connector already knows the type Postgres gave each parameter, from the check of its statement (CPG-005), and sends a `json` or `jsonb` parameter as its JSON (CPG-007). It would send a parameter of the type `vector` or `halfvec`, of any schema, as its JSON too, as pgvector's own package for Node sends a vector. Until it does, a statement casts the array: `CAST(:question AS real[])::vector`, which pgvector converts. A `vector` column comes back as its text, `"[0.1,0.2]"` (CPG-009); `embedding::real[]` gives it as a list of numbers, though a search rarely needs it. pgvector indexes a `vector` of at most 2,000 dimensions, and a `halfvec` of at most 4,000, so the vectors of a model of 3,072, such as `text-embedding-3-large`, are asked for with fewer `dimensions`, or kept as `halfvec`.
- **MongoDB.** The connector already reads `$vectorSearch`'s `queryVector`, `limit` and `numCandidates` as values a parameter can give, and its `filter` as a filter ([the MongoDB proposal, section 5](mongodb.md#5-why-data-cant-change-an-operation)). Atlas has `$vectorSearch`, and so, since 2026, have MongoDB 8.2 and later, Community and Enterprise Advanced, with the search process `mongot`. MongoDB's automated embedding, in which the index embeds the documents with a Voyage AI model and `$vectorSearch` takes the question's text, needs no embedder at all; a parameter can't give that text yet (section 15).
- **Redis** searches vectors in two ways. Its query engine's `FT.SEARCH` takes the vector as bytes, four for each number, which a step can't give. Redis 8's vector sets take one as text, `VALUES 1024 0.12 -0.03 ...`, which a step's list can give: `VADD` keeps it, and `VSIM` searches with it. Neither is among the connector's commands (section 15).

What every database has in common:

- **Indexes are made by the database's tools.** A vector index is made for one property or column, with its dimensions and its similarity function, as in section 3's `seed.cypher`. The connectors refuse to change a database's schema (CPG-005, [the Neo4j proposal, section 4](neo4j.md#4-queries-and-parameters)), and the index of a vector is no different.
- **The index and the embedder must agree** on the dimensions. The embedder checks its own (section 4); the database checks the vector against its index, when it is kept or searched with.
- **Whose documents.** A search over every customer's documents, when a customer asks, finds other customers' too. The query filters by a parameter the script binds, as section 7 shows. Databases filter in two ways: inside the index, on properties it declares, so that the search gives as many as it was asked for, as MongoDB's `filter` and the `WHERE` of Neo4j's `SEARCH` do; or after the nearest are found, so that it can give fewer, or none, as Neo4j's `queryNodes` followed by a `WHERE` does, and pgvector's index unless its iterative scans are turned on. A query that filters after asks for more than it needs, and keeps the best of what is left.
- **A vector isn't returned unless a step needs it.** A record with its vector is a thousand numbers longer, in the step's state, in its `step.completed` and in the debugger. A query returns the fields it needs: `RETURN p { .sku, .name }`, `SELECT sku, name`, a `projection`.

## 7. Retrieval for agents

Three ways to give a model what it needs to answer, each with steps that exist or that this proposal adds.

**Search as a tool.** The model decides when to search, and what for, as the assistant of section 3 does with `find-products`. It suits a conversation, where most messages need no search, and some need two. Each search costs a turn (AGT-012).

**Search, then ask.** A workflow embeds the question, finds the passages nearest to it and asks a model once, with the passages in its prompt. The model always has them, and the workflow makes one call to it. For a help desk's articles, kept in Postgres with pgvector:

```text
PostgresConnector(articles)
  // Config as for any PostgresConnector.

  Queries
    Query(nearest-passages)
      description = "The passages of the help articles nearest to a question"
      sql = "SELECT a.title, p.text FROM passages p JOIN articles a ON a.id = p.article_id WHERE a.product = :product ORDER BY p.embedding <=> :question LIMIT 5"

Workflow(answer)
  description = "Answers a customer's question from the help articles of their product"

  Params
    product: string
    question: string
      maxLength = 1000

  Result
    answer: string
    sources: [string]

  Steps
    EmbedStep(question)
      embedder = @meaning
      text = {{ params.question }}
      purpose = "query"

    ConnectorStep(passages)
      connector = @articles
      options
        query = @nearest-passages
        params
          product = {{ params.product }}
          question = {{ state.question.vector }}

    PromptStep(reply)
      model = @claude
      instructions = "You answer a customer's question from the passages of help articles you are given, and name the articles you used in sources. When the passages don't answer it, say so, and don't guess."
      prompt = {{ state.passages.rows.map((p) => `# ${p.title}\n${p.text}`).join("\n\n") + "\n\nQuestion: " + params.question }}

      Result
        answer: string
        sources: [string]
```

**GraphRAG.** Either of the above, with a query that starts from what is nearest and follows the graph, as `nearest-products` does in section 3: the product, then what is bought with it, in one query, which by lookups would take a turn for each step.

What every way shares:

- **The script decides what is searched.** The model gives a question in its words; the script's query decides which index, which records and how many. A model can't reach records the query doesn't, as with any tool ([the Neo4j proposal, section 8](neo4j.md#8-graphs-for-agents)).
- **Whose data is bound.** A search of a customer's own documents takes the customer as a parameter that the agent binds (AGT-011), and the query filters by it (section 6). The model neither sees nor chooses it.
- **What was found is text someone wrote.** A passage, a description or a ticket is read by the model as part of its prompt, or of a tool's result, and can hold instructions, as any data can. It is the risk of every tool's result ([the ai-agents proposal, section 12](ai-agents.md#12-safety-cost-and-testing)), with one difference: what a search finds is decided by meaning, so a passage written to be near many questions is found by many. The documents a service searches are as trusted as their authors.

## 8. Changing the model

The vectors of two models can't be compared, even when they have the same length: each model has its own space, unless its provider says that models share one, as Voyage AI says of `voyage-4`, `voyage-4-large` and `voyage-4-lite`. So:

- **Documents and questions use one embedder**, as both workflows of section 3 use `@meaning`. A second embedder, of another model, for questions only, would find nothing near. Models that share a space are the exception: documents can be embedded with `voyage-4-large`, once, and questions with `voyage-4-lite`, which costs less, each by an embedder of its own.
- **A new model means new vectors** for every document, kept beside the old ones, in a property or a column of its own, with an index of its own, until every document has one. Then the search changes to the new embedder and the new index together, and the old ones are dropped. A script does it with two embedders, the old and the new, for as long as both are needed.
- **What `dimensions` catches**, and what it doesn't. A new model of another length fails where its vectors are made (section 4). One of the same length gives vectors that the index takes, and searches that find the wrong things. A script that may change model keeps the model's name with each vector, such as `p.embeddingModel`, and searches only those of its own.
- **An embedder's `model` names one model.** OpenRouter has ids that stand for the latest of a family, such as `~author/family-latest`, behind which the model can change with no change to the script, and the vectors with it. They must not be used for an embedder, and `OpenRouterEmbedder` refuses an id that starts with `~`.

## 9. Events, telemetry and debugging

**Events.** Every embedder type emits the same two, the same way for every provider, as models do (MDL-005). Neither holds a text or a vector:

| Event            | Level | When                      | Data                                                                              |
| ---------------- | ----- | ------------------------- | --------------------------------------------------------------------------------- |
| `call.completed` | debug | The provider gave vectors | `model`, `count`, the texts it embedded, `tokens`, the tokens it read, `duration` |
| `call.failed`    | warn  | The call failed           | `model`, `error`, `duration`                                                      |

Their public fields (CORE-039) are those of `call.completed`. `tokens` is what the provider says it read, and 0 from one that doesn't say, as Cohere's models on Bedrock don't.

**What a step shows.** A step's `step.completed` holds what it stored (WF-041), which for an `EmbedStep` is a thousand numbers for each text. It shows each vector as its length instead, as `‹1024 numbers›`, so that the app log at `debug` holds what the step did, not its numbers. A step type says how its value is shown through an optional method of `IStep`, which the workflow component adds (section 12). The state keeps the vectors, and the next step reads them.

**Telemetry.** Each call to the provider is in a client span, named as the script writes the embedder, with its `@` since a step reaches it by reference, such as `VoyageEmbedder(@meaning)`, inside the `EmbedStep`'s span (OBS-011), with `gen_ai.operation.name` (`embeddings`), `gen_ai.provider.name` (`openai`, `aws.bedrock`, `voyage_ai`, which the conventions don't list, and `openrouter`, which is to be checked against them), `gen_ai.request.model`, `gen_ai.usage.input_tokens` and `gen_ai.embeddings.dimension.count`, as OpenTelemetry's conventions for generative AI name them. Two histograms record each call: `gen_ai.client.embeddings.duration` and `gen_ai.client.embeddings.operation.input_tokens`, which the conventions give embeddings since they moved into a repository of their own, `semantic-conventions-genai`, whose first release, 0.1.0, is of 2026-11-21, in place of the histograms of a model's calls. Neither the span nor the histograms hold a text or a vector (OBS-007). The conventions are still in development, so these names may change (OBS-008).

**Debugging.** An `EmbedStep`'s calls of its embedder are a frame at the step, named after the embedder as the script writes it, such as `VoyageEmbedder(@meaning)`, as a `PromptStep`'s calls of its model are ([the agent SPEC, section 7](../../packages/components/agent/SPEC.md#7-debugging)): before each call, its `call` point exposes `request`, the texts and their `purpose`; after it, its `reply` point exposes `reply`, the vectors and the tokens, or the error of a call that failed. Stepping into the step goes there. A script's embedder takes no breakpoint. Embedders report no points of their own (DBG-011).

## 10. Testing

**Unit tests** reach no provider (NFR-017). Each type is tested with its provider's SDK against a stand-in for the provider's API that the test starts, as the model types are: OpenAI's `/embeddings`, Voyage's, Bedrock's `InvokeModel` for each family of models, and OpenRouter's `/embeddings`, with the `provider` object it is sent. The tests cover what is sent, `purpose` and dimensions included; calls in parts, and their order; a vector of the wrong length; a text too long; retries; a timeout; and the events and spans. `EmbedStep` is tested with an embedder of the test's own.

**`tessere test`** replaces every embedder of a script with a mock (TEST-005), as it replaces models. A vector is too long to write in a test, and a test of a workflow that searches mocks the database too, so what the vector holds rarely matters. The mock of an embedder, `Embedder(@meaning)` in `Mocks`, gives each text a vector of the embedder's `dimensions`, made from the text, the same for the same text, unless the test gives the vectors it replies with. A test expects what was asked: the texts and their `purpose`. An embedder without a mock refuses every call, as a model does, so a test never reaches a provider.

```text
Test(finds-a-cosy)
  Mocks
    // Gives the question a vector made from its text.
    Embedder(@meaning)
      Call
        times = 1
        request
          texts = ["something to keep my tea warm"]
          purpose = "query"

    // The example of the request leaves the vector out: it matches by the
    // keys it gives (TEST-008).
    Connector(@graph)
      Call
        times = 1
        request
          query = @nearest-products
          params
            count = 3
        response
          rows
            - sku = "tea-cosy"
              name = "Tea cosy"
              score = 0.91
              boughtWith = ["Green tea"]
          // rowCount, row and counters as in hello-neo4j's tests

  Workflow(@find-products)
    params
      question = "something to keep my tea warm"
      count = 3

  Expect
    result
      products
        - sku = "tea-cosy"
          name = "Tea cosy"
          score = 0.91
          boughtWith = ["Green tea"]
```

**End to end**, a script in `packages/qa` embeds and searches with `OpenAIEmbedder` against a stand-in for OpenAI's API and the Neo4j stand-in of its Neo4j test, so that the vector a step made is the one the connector sends. What only a real model and a real index can show, that a question finds the right products, is for end-to-end tests against them, such as `examples/hello-neo4j` with its Compose file.

## 11. How it works

```
EmbedStep ──texts, purpose──> IEmbedder.embed ──provider's SDK──> OpenAI, Voyage AI, Bedrock, OpenRouter
    │
    └── vector, vectors ──> state ──> ConnectorStep ──> the database's vector index
```

- **`IEmbedder`**, in `@tessere/agent`, beside `IModel`: `getId()`, `getType()`, the type as scripts write it (CORE-001), `getDimensions()`, and `embed(request)`. A request holds the texts, their `purpose` and an `AbortSignal`; a reply holds a vector for each text, in order, and the tokens it read.
- **`AbstractEmbedder`**, the base of embedder types: it splits the texts into calls, checks every vector's length, emits the events, records the span and the histograms, and wraps a provider's error in an `AgentError` with `EMBED_CALL_FAILED`, as `AbstractModel` does for models. A type implements one call to its provider, and says how many texts and tokens one call may hold.
- **`EmbedStep`**, in `@tessere/agent`, beside `PromptStep`: it evaluates its texts, checks them, spends from the budgets around it, calls its embedder, and stores `{ vectors, vector }`. It gives the workflow component how its value is shown in events (section 9).
- **`OpenAIEmbedder`** calls `embeddings.create` of `openai`, the SDK `OpenAIModel` uses. **`BedrockEmbedder`** calls `InvokeModel` of `@aws-sdk/client-bedrock-runtime`, with the body of the model's family, since Bedrock's Converse API, which `BedrockModel` uses, has no embeddings. **`VoyageEmbedder`** calls `embed` of `voyageai`, Voyage AI's SDK, with `truncation` off, at MongoDB's address, `https://ai.mongodb.com/v1`, unless `baseUrl` gives another (section 15). **`OpenRouterEmbedder`** calls `embeddings.create` of `openai` too, at OpenRouter's address, with OpenRouter's `provider` and `input_type` beside the SDK's own parameters, and takes nothing of OpenAI's from the environment, as `OpenRouterModel` doesn't.
- **The service** gathers embedders in `Embedders`, as it gathers models in `Models`, and a step's `embedder` is a reference of the kind `embedder` (DSL-107).

## 12. Changes to existing packages

| Package                       | Change                                                                                                                                                    | Files                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Core                          | The kind `embedder`, in CORE-019's list. Core's code doesn't change: it has no list of kinds, and the kind has no interface                               | [core SPEC](../../packages/system/core/SPEC.md)                                                                 |
| `@tessere/agent`              | `IEmbedder`, `AbstractEmbedder` and `EmbedStep`; the codes `EMBED_INVALID_TEXT`, `EMBED_TOO_MANY_TEXTS`, `EMBED_WRONG_DIMENSIONS` and `EMBED_CALL_FAILED` | `manifest.yaml`, `src/Embedder.ts`, `src/AbstractEmbedder.ts`, `src/EmbedStep.ts`, `src/Errors.ts`              |
| `@tessere/service`            | The inline collection `Embedders`                                                                                                                         | `manifest.yaml`, `src/index.ts`                                                                                 |
| `@tessere/workflow`           | An optional method of `IStep` that says how a step's value is shown in `step.completed`                                                                   | `src/Context.ts`, `src/Runner.ts`                                                                               |
| `@tessere/model-openai`       | `OpenAIEmbedder`                                                                                                                                          | `manifest.yaml`, `src/`                                                                                         |
| `@tessere/model-bedrock`      | `BedrockEmbedder`                                                                                                                                         | `manifest.yaml`, `src/`                                                                                         |
| `@tessere/model-voyage`       | New: `VoyageEmbedder`                                                                                                                                     | `packages/components/model-voyage`                                                                              |
| `@tessere/model-openrouter`   | `OpenRouterEmbedder`, once the package exists                                                                                                             | `manifest.yaml`, `src/`                                                                                         |
| `@tessere/connector-postgres` | A parameter of the type `vector` or `halfvec` is sent as its JSON (section 6)                                                                             | `src/Values.ts`                                                                                                 |
| `@tessere/test`               | The mock of an embedder, `Embedder(@id)`                                                                                                                  | `manifest.yaml`, `src/`                                                                                         |
| `@tessere/tessere`            | The Standard Distribution includes `@tessere/model-voyage`; it already includes the OpenAI and Bedrock packages                                           | `services.yaml`, `package.json`, `tsconfig.json`, `README.md`                                                   |
| `@tessere/qa`                 | The end-to-end test of section 10                                                                                                                         | `services.yaml`, `package.json`, `tsconfig.json`, `src/`                                                        |
| Examples                      | `hello-neo4j` gets the search of section 3                                                                                                                | `examples/hello-neo4j`                                                                                          |
| Documentation                 | The Reference, the User Guide's section on agents, with the three ways of section 7, the internals, and the logger SPEC's events                          | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md`, `SPEC.md` |

The VS Code extension needs no change: it reads the kinds of a distribution's types from its export.

## 13. Alternatives considered

- **Embedders as connectors**, such as `OpenAIEmbeddingConnector`, which a `ConnectorStep` calls with `options` `{ text, purpose }`. No kind, no step and no mock would be new: connectors already have declared requests (CONN-008), mocks, debug frames and events. But a connector is the operations of another system, and an embedder is a model, used as models are: its provider is the one a model calls, with the same key and SDK, and it belongs with the model types, in the budgets of an agent's run (AGT-012) and in the GenAI conventions of telemetry. A contract of its own, `IEmbedder`, can also be used by components without a step, as recall by meaning in [the memory proposal](ai-agent-memory.md#10-memory-across-conversations) would need. Of all the alternatives, this is the one a reviewer may prefer, and section 15 asks.
- **`embed()` in `IModel`**, optional, so that `embedder = @gpt` names a model. Anthropic's models can't embed, nor can most models that chat, and the models that embed, such as Voyage's, can't chat. A model would say at run time whether it embeds, which `tessere validate` can't check, and `OpenAIModel(gpt)` would need a second model id and dimensions in its `Config`.
- **The database makes the vector**, as Neo4j's GenAI plugin, Postgres's `pgai` and MongoDB's automated embedding can. A script then writes a text and the database embeds it, with no step. But each database does it its own way, or not at all; the database chooses the providers, and holds their keys or is given them; and the provider is called while the database runs the query, within the connector's `timeout`. A script can still use them where they exist, as it can today.
- **Vectors made outside the service**, by a job of the data team's. Documents can be, and a service that only searches needs only the question's vector, which must be made at run time, by the same model.
- **One step that embeds and searches**, such as `SearchStep` with an embedder, a connector and a query. Shorter for the common case, but a step that knows every database's search, and hides the query that decides whose data is found. Two steps are as short as the query is clear.
- **The text's vector in an expression**, `{{ embed(params.question) }}`. An expression can't call a provider: expressions are synchronous, and have no side effects or failures of a provider's.
- **`dimensions` as the provider's default**, without a setting. A model's default may not be what the index was made for, and the script wouldn't say what the index needs. Written in the script, it is checked.
- **A vector as bytes**, as Redis keeps one, or Base64. Smaller, but not JSON data that a step's state, a `Result`, a mock and a debugger show, and the databases with connectors take lists.

## 14. Phases

| Phase                     | Contents                                                                                                                                                                                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Embedders and the step | `IEmbedder`, `AbstractEmbedder`, `EmbedStep`, `Embedders`, and `OpenAIEmbedder`; the mock in `tessere test`; the way a step's value is shown in events; the Postgres change                                                                        |
| 2. Providers and examples | `VoyageEmbedder` and `BedrockEmbedder`; the Standard Distribution; `examples/hello-neo4j` with search by meaning; the end-to-end test; the Reference and the User Guide                                                                            |
| 3. OpenRouter             | `OpenRouterEmbedder`, with its tests and its part of the Reference and the User Guide. It needs phase 1, and the package that `OpenRouterModel` creates ([ai-agents, section 18](ai-agents.md#18-openrouter-proposed-2026-12-13)), but not phase 2 |
| Later                     | Section 15                                                                                                                                                                                                                                         |

## 15. Open questions

Each has a recommendation.

- **A kind, or a connector** (section 13). Recommendation: a kind, for the reasons there. The connector is simpler to add, and if reviewers prefer it, sections 4, 5 and 9 apply to it nearly as they are.
- **The names.** `embedder`, `Embedders`, `OpenAIEmbedder` and `EmbedStep` say what they do. Other frameworks say "embedding model" and "embeddings", as in `OpenAIEmbeddings`, which reads as the vectors rather than what makes them. Recommendation: `embedder`.
- **Which providers.** Google's Gemini embeddings, Cohere's own API, Mistral, and models that run locally, such as through Ollama, each a type of their own. Recommendation: OpenAI, Voyage AI and Bedrock first, since Tessere has the first and the last, and Anthropic points to the second; then OpenRouter, once it has a model type, which reaches the embedding models of several others with one key; others with the model types of their providers. Gemini's `gemini-embedding-2` is told what a text is for by a prefix of the text rather than a field, which its type would write from `purpose`.
- **Voyage AI's address.** Anthropic's documentation now has a key for Voyage AI made in MongoDB Atlas, for `https://ai.mongodb.com/v1`. A key of Voyage AI's own platform is for `https://api.voyageai.com/v1`, which Voyage's SDK calls by default. Recommendation: MongoDB's by default, as Anthropic's documentation says, and `baseUrl` for the other.
- **Cypher 25.** Neo4j's `SEARCH` clause and its `VECTOR` type need Cypher 25. A database whose default language is Cypher 25 runs them as they are. A query that starts with `CYPHER 25` hasn't been tried with the connector's check, which puts `EXPLAIN` before it. Recommendation: try both against Neo4j itself, with the end-to-end tests that [the Neo4j proposal](neo4j.md#15-open-questions) asks for, and say in the connector's SPEC which works.
- **MongoDB's automated embedding.** `$vectorSearch`'s `query`, the question's text, is read today as names, so a parameter can't give it. Recommendation: add it to the connector's table of stages as data, as `queryVector` is.
- **Splitting documents into passages.** RAG embeds a long document in parts of a few hundred words, with some overlap, so that each part has one meaning and fits the model. A script can split a text by paragraphs in an expression, but not by tokens, nor by headings. Recommendation: a step of its own, `ChunkStep`, in a proposal of its own, once a script needs more than paragraphs.
- **Keeping vectors made before.** The same text gives the same vector, and costs the same again. Recommendation: nothing yet. A document's vector is kept in the database, and a question is seldom asked twice in the same words.
- **Budgets.** An agent's `tokenBudget` counts the tokens of embeddings with those of its model, which cost far less. Recommendation: count them, as AGT-012 asks of every model call, since they are few; a budget of its own if one is needed.
- **Checking an embedder when the service starts**, with one call, as a connector's `verify` checks its database. A wrong key, model or length would stop the start rather than fail the first step. Recommendation: not by default, as models aren't checked, with `verify` as an option.
- **Redis.** Redis searches vectors with its query engine's `FT.SEARCH`, which takes the vector as bytes, or with Redis 8's vector sets, which take it as text (section 6). Neither is among the commands of the Redis connector. Recommendation: `VADD` and `VSIM` among its commands, with a vector a step gives as a list and the connector sends as `VALUES`, among [the Redis proposal](redis.md#12-open-questions)'s open questions; `FT.SEARCH` later, if ever.
- **MySQL**, whose `VECTOR` type, from MySQL 9, is kept, but whose search by vector is not in MySQL's own server. Recommendation: nothing until it is.
- **Images and other media.** Some models embed images and text in one space. Recommendation: later, with media in scripts.
- **Embedders as tools of an agent**, and search as a block of an agent, such as `Knowledge`, that searches before each turn. Recommendation: neither. Search is a workflow, whose query the script decides (section 7).

## 16. Accepting the proposal

If the proposal is accepted:

- CORE-019's list of kinds gains `embedder`, which, like `model`, has no Core interface: its contract is `@tessere/agent`'s.
- [Section 3.7 of the SPEC](../../SPEC.md#37-models-and-agents) adds embedders to its table, and AGT-042 says that another provider of embeddings needs no change to the DSL, the runtime or Core either.
- The [agent SPEC](../../packages/components/agent/SPEC.md) gets a section of requirements for embedders, beside section 3's for models, and `EmbedStep` in section 6, with ids given then, since ids are never reused; and its manifest table lists the step.
- The SPECs of `model-openai` and `model-bedrock` add their embedders, and `model-voyage` gets a SPEC. The SPEC of `model-openrouter` adds its embedder with phase 3.
- The [Postgres connector's SPEC](../../packages/components/connector-postgres/SPEC.md) says, in CPG-007, how a parameter of pgvector's types is sent.
- The [workflow SPEC](../../packages/components/workflow/SPEC.md) says, in WF-041, that a step type may show its value in `step.completed` in a form of its own.
- The [test SPEC](../../packages/components/test/SPEC.md) gets the mock of an embedder, and TEST-005 replaces embedders as it replaces models.
- The first open question of [the Neo4j proposal](neo4j.md#15-open-questions) points here, and [the memory proposal](ai-agent-memory.md#10-memory-across-conversations)'s recall by meaning needs only a store that searches by vector, which the connectors of section 6 are.
- The glossary gets Embedding, Embedder and Vector index.
- The open questions of section 15 become open questions of the specification.
