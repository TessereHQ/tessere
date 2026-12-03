// Products a customer may like: those bought by the customers who bought
// what they bought, and that they haven't bought themselves, scored by how
// many of those customers bought each.
MATCH (c:Customer {id: $customer})-[:BOUGHT]->(:Product)<-[:BOUGHT]-(other:Customer)-[:BOUGHT]->(p:Product)
WHERE other <> c AND NOT EXISTS { (c)-[:BOUGHT]->(p) }
RETURN p.sku AS sku, p.name AS name, count(DISTINCT other) AS score
ORDER BY score DESC, sku
LIMIT $limit
