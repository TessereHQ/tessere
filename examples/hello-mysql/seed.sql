-- Rows to read and change. Orders 1 to 3 are the ones index.http and the
-- script's comment use: order 1 is open, so it can be cancelled once.

-- This file is UTF-8. The client that MySQL's image runs it with would read
-- it as latin1.
SET NAMES utf8mb4;

INSERT INTO customers (name, email) VALUES
  ('Ann Jansen', 'ann@example.com'),
  ('Bob de Vries', 'bob@example.com'),
  ('Chloé Martin', 'chloe@example.com'),
  ('Dmitri Ivanov', 'dmitri@example.com'),
  ('Eva Müller', 'eva@example.com'),
  ('Farid Haddad', 'farid@example.com');

INSERT INTO orders (customer_id, status, total, created_at) VALUES
  (1, 'open', 12.50, NOW() - INTERVAL 2 HOUR),
  (1, 'paid', 30.00, NOW() - INTERVAL 3 DAY),
  (2, 'open', 7.25, NOW() - INTERVAL 1 DAY),
  (2, 'cancelled', 54.90, NOW() - INTERVAL 9 DAY),
  (3, 'paid', 129.00, NOW() - INTERVAL 12 DAY),
  (3, 'paid', 18.40, NOW() - INTERVAL 5 DAY),
  (3, 'open', 64.75, NOW() - INTERVAL 30 MINUTE),
  (4, 'paid', 9.99, NOW() - INTERVAL 20 DAY),
  (4, 'open', 245.00, NOW() - INTERVAL 6 HOUR),
  (5, 'cancelled', 15.00, NOW() - INTERVAL 15 DAY),
  (5, 'paid', 72.30, NOW() - INTERVAL 2 DAY),
  (6, 'open', 3.50, NOW() - INTERVAL 10 MINUTE);
