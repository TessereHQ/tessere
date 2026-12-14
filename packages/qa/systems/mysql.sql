-- What Mysql.test.ts starts with. MySQL's own client runs this file, and reads
-- it as latin1 unless it is told otherwise.
SET NAMES utf8mb4;

CREATE DATABASE systems;
USE systems;

-- Reads and writes rows, and can't change a table.
CREATE USER 'tester'@'%' IDENTIFIED BY 'systems-test';
GRANT SELECT, INSERT, UPDATE, DELETE ON systems.* TO 'tester'@'%';

-- For the test of a user's first sign-in, and no other: MySQL remembers the
-- password of a user who signed in.
CREATE USER 'newcomer'@'%' IDENTIFIED BY 'systems-test';
GRANT SELECT ON systems.* TO 'newcomer'@'%';

-- The tables of the script.
CREATE TABLE rooms (
  id int AUTO_INCREMENT PRIMARY KEY,
  name varchar(40) NOT NULL UNIQUE,
  instruments json NOT NULL,
  price decimal(6, 2) NOT NULL
);
CREATE TABLE lessons (
  id int AUTO_INCREMENT PRIMARY KEY,
  room_id int NOT NULL,
  pupil varchar(40) NOT NULL,
  day date NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms (id)
);

-- For writes, transactions and locks: each test uses names of its own.
CREATE TABLE counters (
  id int AUTO_INCREMENT PRIMARY KEY,
  name varchar(40) NOT NULL UNIQUE,
  n int NOT NULL DEFAULT 0
);

-- A column of each type.
CREATE TABLE kinds (
  id int AUTO_INCREMENT PRIMARY KEY,
  yes tinyint(1),
  bits bit(1),
  price decimal(20, 2),
  big bigint,
  f float,
  d double,
  made year,
  day date,
  at datetime(3),
  stamp timestamp(3) NULL,
  clock time,
  kind enum('a', 'b'),
  short varchar(3),
  note text,
  data json,
  uid binary(16),
  raw_bytes blob
);
