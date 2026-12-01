-- The role the service connects as, with only what its workflows need: it
-- reads, adds and deletes pets. It can't change a pet or a table, so a
-- statement that tries fails with PG_PERMISSION. The owner of the table, the
-- role compose.yaml names in POSTGRES_USER, only runs these files.
CREATE ROLE petstore_service LOGIN PASSWORD 'hello';

GRANT USAGE ON SCHEMA public TO petstore_service;
-- An identity column takes its ids from its sequence without a grant of its
-- own, so INSERT is enough to add a pet.
GRANT SELECT, INSERT, DELETE ON pets TO petstore_service;
