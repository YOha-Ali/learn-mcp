-- Migration 0002: First Normal Form (1NF).
--
-- The rule: every cell holds ONE value, and every row can be told apart by a key.
-- What breaks it in staging.flat_sales: product_name, category, unit_price and
-- quantity sometimes hold several values in one cell ("A; B; C"), so a query
-- cannot add up or group them.
--
-- The fix: one row per order line. unnest() takes the four text lists apart
-- together, position by position, and returns one row per position.

create table staging.sales_1nf (
  order_id       text          not null,
  order_date     date          not null,
  customer_name  text          not null,
  customer_email text          not null,
  customer_city  text          not null,
  product_name   text          not null,
  category       text          not null,
  unit_price     numeric(10,2) not null,
  quantity       integer       not null,
  -- an order contains each product at most once, so these two columns are the key
  primary key (order_id, product_name)
);

insert into staging.sales_1nf
select
  f.order_id,
  f.order_date::date,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  btrim(p.product_name),
  btrim(p.category),
  btrim(p.unit_price)::numeric(10,2),
  btrim(p.quantity)::integer
from staging.flat_sales f
cross join lateral unnest(
  string_to_array(f.product_name, ';'),
  string_to_array(f.category, ';'),
  string_to_array(f.unit_price, ';'),
  string_to_array(f.quantity, ';')
) as p(product_name, category, unit_price, quantity);
