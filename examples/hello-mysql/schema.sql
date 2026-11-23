-- The tables of examples/hello-mysql. The service doesn't create them: the
-- connector works with a schema that exists. compose.yaml runs this file, then
-- roles.sql and seed.sql, in the database shop, when it creates the database.
CREATE TABLE customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(200) NOT NULL UNIQUE
);

CREATE TABLE orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id INT NOT NULL,
  status ENUM('open', 'paid', 'cancelled') NOT NULL DEFAULT 'open',
  total DECIMAL(10, 2) NOT NULL CHECK (total >= 0),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id),
  INDEX orders_by_status (status, id)
);
