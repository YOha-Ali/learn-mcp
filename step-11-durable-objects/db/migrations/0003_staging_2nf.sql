-- Migration 0003: Second Normal Form (2NF).
--
-- The rule: be in 1NF, and every column that is not part of the key must depend
-- on the WHOLE key, not on just a part of it.
-- The key of staging.sales_1nf is (order_id, product_name). Two groups of
-- columns depend on only half of it:
--   * order_date, customer_name, customer_email, customer_city depend on
--     order_id alone (they are the same on every line of an order)
--   * category depends on product_name alone (the same in every order)
-- Only unit_price and quantity depend on the whole key (this product, in this order).
--
-- The fix: one table per thing.

create table staging.orders_2nf (
  order_id       text primary key,
  order_date     date not null,
  customer_name  text not null,
  customer_email text not null,
  customer_city  text not null
);

insert into staging.orders_2nf
select distinct order_id, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf;

create table staging.products_2nf (
  product_name text primary key,
  category     text not null,
  -- the list price is the highest price this product was ever charged at
  list_price   numeric(10,2) not null
);

insert into staging.products_2nf
select product_name, max(category), max(unit_price)
from staging.sales_1nf
group by product_name;

create table staging.order_lines_2nf (
  order_id     text not null references staging.orders_2nf (order_id),
  product_name text not null references staging.products_2nf (product_name),
  unit_price   numeric(10,2) not null,
  quantity     integer not null,
  primary key (order_id, product_name)
);

insert into staging.order_lines_2nf
select order_id, product_name, unit_price, quantity
from staging.sales_1nf;
