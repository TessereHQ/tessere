-- The user the service connects as, with only what its workflows need: it
-- reads customers, and reads, adds and updates orders. It can't delete a row
-- or change a table, so a statement that tries fails with MYSQL_PERMISSION.
-- The user compose.yaml names in MYSQL_USER owns the database, and serves the
-- connector's own tests.
CREATE USER 'shop_service'@'%' IDENTIFIED BY 'hello';

GRANT SELECT ON shop.customers TO 'shop_service'@'%';
GRANT SELECT, INSERT, UPDATE ON shop.orders TO 'shop_service'@'%';
