// The graph of examples/hello-neo4j: a shop's customers, its products, and
// what each customer bought. compose.yaml runs it once Neo4j is ready.
CREATE CONSTRAINT customer_id IF NOT EXISTS FOR (c:Customer) REQUIRE c.id IS UNIQUE;
CREATE CONSTRAINT product_sku IF NOT EXISTS FOR (p:Product) REQUIRE p.sku IS UNIQUE;

MERGE (ann:Customer {id: 'ann'}) SET ann.name = 'Ann', ann.since = date('2024-05-01')
MERGE (bob:Customer {id: 'bob'}) SET bob.name = 'Bob', bob.since = date('2024-10-03')
MERGE (cat:Customer {id: 'cat'}) SET cat.name = 'Cat', cat.since = date('2025-01-17')
MERGE (tea:Product {sku: 'green-tea'}) SET tea.name = 'Green tea'
MERGE (pot:Product {sku: 'teapot'}) SET pot.name = 'Teapot'
MERGE (cup:Product {sku: 'cup'}) SET cup.name = 'Cup'
MERGE (cosy:Product {sku: 'tea-cosy'}) SET cosy.name = 'Tea cosy'
MERGE (ann)-[:BOUGHT {times: 2}]->(tea)
MERGE (bob)-[:BOUGHT {times: 1}]->(tea)
MERGE (bob)-[:BOUGHT {times: 1}]->(pot)
MERGE (bob)-[:BOUGHT {times: 2}]->(cup)
MERGE (cat)-[:BOUGHT {times: 3}]->(tea)
MERGE (cat)-[:BOUGHT {times: 1}]->(cup)
MERGE (cat)-[:BOUGHT {times: 1}]->(cosy);
