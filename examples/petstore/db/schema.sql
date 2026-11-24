-- The table of examples/petstore. The service doesn't create it: the connector
-- works with a schema that exists. compose.yaml runs this file, then roles.sql
-- and seed.sql, when it creates the database.
CREATE TABLE pets (
  -- int64 in openapi.yaml. Ids stay well below 2^53, so the connector reads
  -- them as numbers.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  -- Optional: a pet without one is sent without tag, not with null.
  tag text
);

-- For findPets with tags.
CREATE INDEX pets_by_tag ON pets (tag, id);
