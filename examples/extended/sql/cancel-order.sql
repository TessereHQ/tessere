-- Releases the stock an open order holds, and cancels the order. The two
-- statements run in one transaction, and the step gets the rows of the last:
-- the order, or none when it wasn't open.
UPDATE stock
SET reserved = stock.reserved - line.quantity
FROM order_lines AS line
JOIN orders ON orders.id = line.order_id
WHERE line.order_id = :id
  AND orders.status = 'open'
  AND stock.item = line.item;

UPDATE orders
SET status = 'cancelled'
WHERE id = :id AND status = 'open'
RETURNING id, status
