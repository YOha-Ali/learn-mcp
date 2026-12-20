-- Migration 0008: row-level security (RLS).
--
-- Until now the only thing keeping one company out of another's rows was the
-- "where org_id = $1" in every query. One forgotten filter would leak data.
-- RLS moves that rule into the database: a policy decides which rows a
-- connection can see or change, whatever the query says.
--
-- The rule: a row is visible only when its org_id equals the setting
-- app.tenant_id, which the Worker sets for each transaction from the verified
-- token (see forTenant in src/db.ts).
--   * USING      limits which existing rows can be read, updated or deleted.
--   * WITH CHECK limits what a row may look like when it is written, so a
--                connection cannot insert a row for another company.
--   * nullif(..., '') turns an empty setting into null. With no company set,
--     "org_id = null" is never true, so the connection sees nothing (it fails
--     closed). Without nullif, a reset setting would read as '' and could
--     insert rows whose org_id is ''.
--   * FORCE applies the policy to the table's owner too, so a migration script
--     cannot read or write another company's rows by accident.

-- The loader now names its company first, because FORCE applies to it as well.
-- It is NOT security definer: it runs with the caller's own rights. Nobody but
-- the migration user may call it (see the revokes below).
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

  insert into public.products (org_id, category_id, name, list_price)
  select p_org, c.id, p.product_name, p.list_price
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

-- Functions can be run by everyone unless told otherwise. If the connector could
-- run the loader, it could write rows into any company it names.
revoke execute on function public.load_company_from_staging(text) from public;
revoke execute on function public.load_company_from_staging(text) from stockroom_connector;

do $$
declare
  t text;
begin
  foreach t in array array['categories', 'customers', 'products', 'orders', 'order_items'] loop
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
