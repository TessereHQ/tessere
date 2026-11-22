-- The tables of examples/hello-postgres. The service doesn't create them: the
-- connector works with a schema that exists. compose.yaml runs this file, then
-- roles.sql and seed.sql, when it creates the database.
CREATE TABLE customers (
  id serial PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE
);

CREATE TABLE orders (
  id serial PRIMARY KEY,
  customer_id int NOT NULL REFERENCES customers (id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
  total numeric(10, 2) NOT NULL CHECK (total >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX orders_by_status ON orders (status, id DESC);
