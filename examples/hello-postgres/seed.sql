-- Rows to read and change. Orders 1 to 3 are the ones index.http and the
-- script's comment use: order 1 is open, so it can be cancelled once.
INSERT INTO customers (name, email) VALUES
  ('Ann Jansen', 'ann@example.com'),
  ('Bob de Vries', 'bob@example.com'),
  ('Chloé Martin', 'chloe@example.com'),
  ('Dmitri Ivanov', 'dmitri@example.com'),
  ('Eva Müller', 'eva@example.com'),
  ('Farid Haddad', 'farid@example.com');

INSERT INTO orders (customer_id, status, total, created_at) VALUES
  (1, 'open', 12.50, now() - interval '2 hours'),
  (1, 'paid', 30.00, now() - interval '3 days'),
  (2, 'open', 7.25, now() - interval '1 day'),
  (2, 'cancelled', 54.90, now() - interval '9 days'),
  (3, 'paid', 129.00, now() - interval '12 days'),
  (3, 'paid', 18.40, now() - interval '5 days'),
  (3, 'open', 64.75, now() - interval '30 minutes'),
  (4, 'paid', 9.99, now() - interval '20 days'),
  (4, 'open', 245.00, now() - interval '6 hours'),
  (5, 'cancelled', 15.00, now() - interval '15 days'),
  (5, 'paid', 72.30, now() - interval '2 days'),
  (6, 'open', 3.50, now() - interval '10 minutes');
