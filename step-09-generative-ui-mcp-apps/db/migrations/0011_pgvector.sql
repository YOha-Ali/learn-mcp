-- Migration 0011: search by meaning with pgvector.
--
-- pgvector adds a column type, vector(n), and the distance operators. Here the
-- column type must match the embeddings model: bge-m3 makes 1,024 numbers per
-- text, so every embedding column is vector(1024). A wrong size is refused on
-- insert, not silently cut.
--
-- Passages and embeddings live in the same database, in tables with the company
-- in every key and the same forced row-level security rule as the sales tables.
-- There is no separate vector database and no second copy of anyone's data.

create extension if not exists vector;

-- one row per document a company has (discounts.md, returns.md, ...)
create table policy_documents (
  org_id     text        not null,
  id         bigint      generated always as identity,
  name       text        not null check (name ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  created_at timestamptz not null default now(),
  primary key (org_id, id),
  unique (org_id, name)
);

-- one row per rule: the text, where it came from (document and line), and its
-- embedding. A foreign key that includes org_id means a passage can only belong
-- to a document of the SAME company.
create table policy_passages (
  org_id      text         not null,
  id          bigint       generated always as identity,
  document_id bigint       not null,
  line        integer      not null check (line >= 1),
  content     text         not null check (length(btrim(content)) > 0),
  embedding   vector(1024) not null,
  primary key (org_id, id),
  unique (org_id, document_id, line),
  foreign key (org_id, document_id) references policy_documents (org_id, id) on delete cascade
);

-- products get a plain-English description, and an embedding made from it
alter table products add column description text;
alter table products add column description_embedding vector(1024);

-- The shared sample spreadsheet carries one sentence per product. The loader
-- copies it into each company's own products, and npm run embed fills in the
-- descriptions of companies that were loaded before this migration.
alter table staging.products_2nf add column description text;
update staging.products_2nf s set description = d.description
from (values
  ('Dish Liquid 1L',       'A one litre bottle of liquid detergent for washing dishes by hand in a kitchen.'),
  ('Floor Cleaner 5L',     'A five litre can of concentrated cleaner for mopping floors in shops and offices.'),
  ('Hand Soap 500ml',      'A pump bottle of gentle liquid soap for washing hands in a bathroom.'),
  ('Bubble Wrap Roll',     'A roll of plastic bubble wrap that cushions and protects fragile items inside parcels and boxes.'),
  ('Cardboard Box Large',  'A large flat-packed cardboard box for shipping and storing bulky goods.'),
  ('Packing Tape',         'Strong sticky tape for sealing cartons and parcels before they are shipped.'),
  ('Biscuit Carton',       'A carton of sweet packaged biscuits, sold as a snack for shops and canteens.'),
  ('Chai Tea Box',         'A box of black tea bags for making hot milk tea in an office pantry.'),
  ('Salted Peanuts 1kg',   'A one kilogram bag of roasted salted peanuts, a savoury snack.'),
  ('A4 Paper Ream',        'A ream of 500 sheets of white A4 paper for printers and photocopiers.'),
  ('Ballpoint Pens (box)', 'A box of blue ballpoint pens for writing at a desk.'),
  ('Laminating Pouches',   'Clear plastic pouches that seal documents and cards under heat to keep them waterproof.'),
  ('Notebook A5',          'A small A5 notebook with ruled pages for taking notes and jotting lists.'),
  ('Stapler Heavy Duty',   'A strong metal stapler that fastens thick stacks of paper together.')
) as d(product_name, description)
where s.product_name = d.product_name;

-- the loader now copies the description too (same function as 0008, one column more)
create or replace function public.load_company_from_staging(p_org text)
returns void
language plpgsql
as $fn$
begin
  if p_org is null or btrim(p_org) = '' then
    raise exception 'a company id is required';
  end if;
  perform set_config('app.tenant_id', p_org, true);
  if exists (select 1 from public.customers where org_id = p_org) then
    raise exception 'company % already has data, nothing was loaded', p_org;
  end if;

  insert into public.categories (org_id, name)
  select p_org, s.category
  from (select distinct category from staging.products_2nf) s
  order by s.category;

  insert into public.customers (org_id, name, email, city)
  select distinct on (o.customer_email) p_org, o.customer_name, o.customer_email, o.customer_city
  from staging.orders_2nf o
  order by o.customer_email, o.order_date desc;

  insert into public.products (org_id, category_id, name, list_price, description)
  select p_org, c.id, p.product_name, p.list_price, p.description
  from staging.products_2nf p
  join public.categories c on c.org_id = p_org and c.name = p.category;

  insert into public.orders (org_id, order_ref, customer_id, order_date, ship_city)
  select p_org, o.order_id, cu.id, o.order_date, o.customer_city
  from staging.orders_2nf o
  join public.customers cu on cu.org_id = p_org and cu.email = o.customer_email;

  insert into public.order_items (org_id, order_id, product_id, quantity, unit_price)
  select p_org, ord.id, pr.id, l.quantity, l.unit_price
  from staging.order_lines_2nf l
  join public.orders ord on ord.org_id = p_org and ord.order_ref = l.order_id
  join public.products pr on pr.org_id = p_org and pr.name = l.product_name;
end
$fn$;

-- Same rule as every other company table: a row is visible only when its
-- org_id equals the company set for this transaction, and FORCE applies it to
-- the table's owner too.
do $$
declare
  t text;
begin
  foreach t in array array['policy_documents', 'policy_passages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format(
      'create policy tenant_isolation on public.%I for all to public
         using (org_id = nullif(current_setting(''app.tenant_id'', true), ''''))
         with check (org_id = nullif(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
  end loop;
end
$$;

-- The Worker's role reads and writes passages (add_policy_document replaces a
-- document), and nothing more: no TRUNCATE, no schema changes.
grant select, insert, update, delete on policy_documents, policy_passages to stockroom_connector;
