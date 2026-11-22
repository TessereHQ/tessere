-- The role the service connects as, with only what its workflows need: it
-- reads customers, and reads, adds and updates orders. It can't delete a row
-- or change a table, so a statement that tries fails with PG_PERMISSION. The
-- owner of the tables, the role compose.yaml names in POSTGRES_USER, only
-- runs these files.
CREATE ROLE shop_service LOGIN PASSWORD 'hello';

GRANT USAGE ON SCHEMA public TO shop_service;
GRANT SELECT ON customers TO shop_service;
GRANT SELECT, INSERT, UPDATE ON orders TO shop_service;
-- For the ids of the orders it adds.
GRANT USAGE ON SEQUENCE orders_id_seq TO shop_service;
