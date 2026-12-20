-- Migration 0004: Third Normal Form (3NF), as the real, company-owned tables.
--
-- The rule: be in 2NF, and no non-key column may depend on another non-key
-- column. What breaks it in staging.orders_2nf: customer_name and customer_city
-- depend on customer_email, which is not the key (order_id is). That is a
-- chain: order -> customer -> name and city. Change a customer's city and you
-- must change it on every one of their orders.
--
-- The fix: customers get their own table. Categories get their own table too,
-- so a category name lives in exactly one place.
--
-- Every table starts with org_id (the company from step 4) and every key and
-- every foreign key includes it. A foreign key such as
--   (org_id, customer_id) references customers (org_id, id)
-- means an order can only point at a customer of the SAME company: the
-- database itself refuses a row that points at another company's row.
--
-- unit_price on order_items is a COPY of the price on purpose: the price
-- charged on that day must not change when the list price changes later.
-- The city on an order (ship_city) is a fact about that order, not about the
-- customer, so it is not a 3NF violation; customers.city is their current city.

create table categories (
  org_id text   not null,
  id     bigint generated always as identity,
  name   text   not null check (length(btrim(name)) > 0),
  primary key (org_id, id),
  unique (org_id, name)
);

create table customers (
  org_id text   not null,
  id     bigint generated always as identity,
  name   text   not null check (length(btrim(name)) > 0),
  email  text   not null check (position('@' in email) > 1),
  city   text,
  primary key (org_id, id),
  unique (org_id, email)
);

create table products (
  org_id      text          not null,
  id          bigint        generated always as identity,
  category_id bigint        not null,
  name        text          not null check (length(btrim(name)) > 0),
  list_price  numeric(10,2) not null check (list_price >= 0),
  primary key (org_id, id),
  unique (org_id, name),
  foreign key (org_id, category_id) references categories (org_id, id)
);

create table orders (
  org_id      text   not null,
  id          bigint generated always as identity,
  order_ref   text   not null,
  customer_id bigint not null,
  order_date  date   not null,
  ship_city   text,
  primary key (org_id, id),
  unique (org_id, order_ref),
  foreign key (org_id, customer_id) references customers (org_id, id)
);

create table order_items (
  org_id     text          not null,
  order_id   bigint        not null,
  product_id bigint        not null,
  quantity   integer       not null check (quantity > 0),
  unit_price numeric(10,2) not null check (unit_price >= 0),
  primary key (org_id, order_id, product_id),
  foreign key (org_id, order_id)   references orders (org_id, id),
  foreign key (org_id, product_id) references products (org_id, id)
);

create index orders_org_date_idx on orders (org_id, order_date);
create index order_items_product_idx on order_items (org_id, product_id);
