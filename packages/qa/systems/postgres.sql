-- What Postgres.test.ts starts with. psql runs this file, as the superuser, in
-- the database postgres.

CREATE ROLE tester LOGIN PASSWORD 'systems-test';
CREATE DATABASE systems;
\connect systems

-- The table of the script.
CREATE TABLE tickets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seat text NOT NULL UNIQUE,
  price numeric(6, 2) NOT NULL,
  holder jsonb NOT NULL,
  sold_at timestamptz NOT NULL DEFAULT now()
);

-- For writes and locks: each test uses names of its own.
CREATE TABLE counters (name text PRIMARY KEY, n int NOT NULL DEFAULT 0);

GRANT SELECT, INSERT, UPDATE, DELETE ON tickets, counters TO tester;

-- A table that tester has no rights on.
CREATE TABLE takings (day date PRIMARY KEY, total numeric(10, 2) NOT NULL);
