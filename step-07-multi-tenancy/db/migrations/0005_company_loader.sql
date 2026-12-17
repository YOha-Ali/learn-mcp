-- Migration 0005: a loader that copies the cleaned sample data into one company.
--
-- load_company_from_staging('some_org_id') fills the five tables for that
-- company from staging.*_2nf. It refuses to run twice for the same company.
-- The migration runs it once for a company called 'demo'; scripts/seed-company.mjs
-- runs it for your own company so your signed-in account sees the data.

create or replace function public.load_company_from_staging(p_org text)
returns void
language plpgsql
as $fn$
begin
  if p_org is null or btrim(p_org) = '' then
    raise exception 'a company id is required';
  end if;
  if exists (select 1 from public.customers where org_id = p_org) then
    raise exception 'company % already has data, nothing was loaded', p_org;
  end if;

  insert into public.categories (org_id, name)
  select p_org, s.category
  from (select distinct category from staging.products_2nf) s
  order by s.category;

  -- one row per customer; the most recent order decides their current city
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

select public.load_company_from_staging('demo');
