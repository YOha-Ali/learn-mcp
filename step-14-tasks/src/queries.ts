// The ten business questions. Each one is a fixed SQL text that takes exactly
// one parameter, $1 = the company id. The model picks a question by name; it
// never writes or edits SQL.

const items = `
  from orders o
  join order_items oi on oi.org_id = o.org_id and oi.order_id = o.id`;

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue for each month",
    sql: `select to_char(date_trunc('month', o.order_date), 'YYYY-MM') as month,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          ${items}
          where o.org_id = $1
          group by 1 order by 1`,
  },
  top_products: {
    title: "The five products that earned the most",
    sql: `select p.name as product, sum(oi.quantity)::int as units,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from order_items oi
          join products p on p.org_id = oi.org_id and p.id = oi.product_id
          where oi.org_id = $1
          group by p.name order by revenue desc, p.name limit 5`,
  },
  best_customers: {
    title: "The five customers who spent the most",
    sql: `select c.name as customer, count(distinct o.id)::int as orders,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          ${items}
          join customers c on c.org_id = o.org_id and c.id = o.customer_id
          where o.org_id = $1
          group by c.name order by revenue desc, c.name limit 5`,
  },
  revenue_by_category: {
    title: "Revenue for each product category",
    sql: `select cat.name as category,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from order_items oi
          join products p on p.org_id = oi.org_id and p.id = oi.product_id
          join categories cat on cat.org_id = p.org_id and cat.id = p.category_id
          where oi.org_id = $1
          group by cat.name order by revenue desc, cat.name`,
  },
  orders_per_month: {
    title: "How many orders came in each month",
    sql: `select to_char(date_trunc('month', o.order_date), 'YYYY-MM') as month,
                 count(*)::int as orders
          from orders o
          where o.org_id = $1
          group by 1 order by 1`,
  },
  average_order_value: {
    title: "The average value of an order",
    sql: `select count(*)::int as orders,
                 round(avg(t.total), 2)::float8 as average_order_value
          from (select o.id, sum(oi.quantity * oi.unit_price) as total
                ${items}
                where o.org_id = $1
                group by o.id) t`,
  },
  revenue_by_city: {
    title: "Revenue for each customer city (the customer's current city)",
    sql: `select c.city as city,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          ${items}
          join customers c on c.org_id = o.org_id and c.id = o.customer_id
          where o.org_id = $1
          group by c.city order by revenue desc, c.city`,
  },
  products_never_sold: {
    title: "Products that have never been sold",
    sql: `select p.name as product, p.list_price::float8 as list_price
          from products p
          where p.org_id = $1
            and not exists (select 1 from order_items oi
                            where oi.org_id = p.org_id and oi.product_id = p.id)
          order by p.name`,
  },
  repeat_customers: {
    title: "Customers who ordered more than once",
    sql: `select c.name as customer, count(*)::int as orders
          from orders o
          join customers c on c.org_id = o.org_id and c.id = o.customer_id
          where o.org_id = $1
          group by c.name having count(*) > 1
          order by orders desc, c.name`,
  },
  discounted_sales: {
    title: "Sales made below the list price",
    sql: `select count(*)::int as discounted_lines,
                 round(coalesce(sum(oi.quantity * (p.list_price - oi.unit_price)), 0), 2)::float8 as discount_given
          from order_items oi
          join products p on p.org_id = oi.org_id and p.id = oi.product_id
          where oi.org_id = $1 and oi.unit_price < p.list_price`,
  },
} as const;

export type QuestionId = keyof typeof QUESTIONS;
export const QUESTION_IDS = Object.keys(QUESTIONS) as [QuestionId, ...QuestionId[]];

// ---------------------------------------------------------------------------
// compare_designs: the same question asked of the flat spreadsheet table.
// staging.flat_sales is the shared sample spreadsheet, not company data.
// Its cells are text, and a few hold several values ("2; 1"), so the flat
// queries can only count the rows whose quantity and price are plain numbers.
// ---------------------------------------------------------------------------

const CLEAN = `quantity ~ '^[0-9]+$' and unit_price ~ '^[0-9]+([.][0-9]+)?$'`;
const LINE_TOTAL = `quantity::int * unit_price::numeric`;

export const COMPARABLE = {
  monthly_revenue: `select left(order_date, 7) as month,
                           round(sum(${LINE_TOTAL}), 2)::float8 as revenue
                    from staging.flat_sales where ${CLEAN}
                    group by 1 order by 1`,
  revenue_by_category: `select category, round(sum(${LINE_TOTAL}), 2)::float8 as revenue
                        from staging.flat_sales where ${CLEAN}
                        group by category order by revenue desc, category`,
  top_products: `select product_name as product, sum(quantity::int)::int as units,
                        round(sum(${LINE_TOTAL}), 2)::float8 as revenue
                 from staging.flat_sales where ${CLEAN}
                 group by product_name order by revenue desc, product_name limit 5`,
  revenue_by_city: `select customer_city as city, round(sum(${LINE_TOTAL}), 2)::float8 as revenue
                    from staging.flat_sales where ${CLEAN}
                    group by customer_city order by revenue desc, customer_city`,
} as const;

export type ComparableId = keyof typeof COMPARABLE;
export const COMPARABLE_IDS = Object.keys(COMPARABLE) as [ComparableId, ...ComparableId[]];

export const ANOMALIES = {
  customers_with_several_cities: `select customer_email as email,
         count(distinct customer_city)::int as cities,
         string_agg(distinct customer_city, ', ') as city_list
       from staging.flat_sales
       group by customer_email
       having count(distinct customer_city) > 1`,
  unreadable_rows: `select count(*)::int as rows from staging.flat_sales where not (${CLEAN})`,
  products_with_several_prices: `select product_name as product,
         count(distinct unit_price)::int as prices
       from staging.flat_sales where ${CLEAN}
       group by product_name having count(distinct unit_price) > 1
       order by prices desc, product_name limit 5`,
} as const;

// ---------------------------------------------------------------------------
// describe_schema
// ---------------------------------------------------------------------------

export const TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;

export const SCHEMA_COLUMNS = `select table_name, column_name, data_type, is_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = any($1)
  order by table_name, ordinal_position`;

export const SCHEMA_KEYS = `select tc.table_name, tc.constraint_type,
         string_agg(kcu.column_name, ', ' order by kcu.ordinal_position) as columns
  from information_schema.table_constraints tc
  join information_schema.key_column_usage kcu
    on kcu.constraint_schema = tc.constraint_schema
   and kcu.constraint_name = tc.constraint_name
   and kcu.table_name = tc.table_name
  where tc.table_schema = 'public' and tc.table_name = any($1)
    and tc.constraint_type in ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
  group by tc.table_name, tc.constraint_name, tc.constraint_type
  order by tc.table_name, tc.constraint_type, columns`;

export const ROW_COUNTS = `select 'categories' as table_name, count(*)::int as rows from categories where org_id = $1
  union all select 'customers', count(*)::int from customers where org_id = $1
  union all select 'products', count(*)::int from products where org_id = $1
  union all select 'orders', count(*)::int from orders where org_id = $1
  union all select 'order_items', count(*)::int from order_items where org_id = $1`;

// ---------------------------------------------------------------------------
// Step 6: the queries behind list_orders, get_sales_summary and create_order.
// Every one takes the company id as $1 and filters on it, even though row-level
// security would hide other companies' rows anyway: two locks are better than
// one, and test/querycheck.ts fails the build if a query forgets this.
// All values arrive as bound parameters; nothing is pasted into the SQL text.
// ---------------------------------------------------------------------------

// $1 company, $2 from, $3 to, $4 customer text, $5 product text,
// $6 cursor date, $7 cursor id, $8 row limit
export const LIST_ORDERS = `select o.id::int as id, o.order_ref, o.order_date::text as order_date,
         c.name as customer, o.ship_city,
         sum(oi.quantity * oi.unit_price)::float8 as total, count(*)::int as items
  from orders o
  join customers c on c.org_id = o.org_id and c.id = o.customer_id
  join order_items oi on oi.org_id = o.org_id and oi.order_id = o.id
  where o.org_id = $1
    and ($2::date is null or o.order_date >= $2::date)
    and ($3::date is null or o.order_date <= $3::date)
    and ($4::text is null or position(lower($4::text) in lower(c.name)) > 0)
    and ($5::text is null or exists (
          select 1 from order_items x
          join products px on px.org_id = x.org_id and px.id = x.product_id
          where x.org_id = o.org_id and x.order_id = o.id
            and position(lower($5::text) in lower(px.name)) > 0))
    and ($6::date is null or (o.order_date, o.id) < ($6::date, $7::bigint))
  group by o.org_id, o.id, o.order_ref, o.order_date, c.name, o.ship_city
  order by o.order_date desc, o.id desc
  limit $8`;

// $1 company, $2 from, $3 to, $4 row limit
const SUMMARY_FILTER = `where o.org_id = $1
    and ($2::date is null or o.order_date >= $2::date)
    and ($3::date is null or o.order_date <= $3::date)`;

export const SUMMARY = {
  month: `select to_char(date_trunc('month', o.order_date), 'YYYY-MM') as label,
         count(distinct o.id)::int as orders, sum(oi.quantity)::int as units,
         round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
  from orders o
  join order_items oi on oi.org_id = o.org_id and oi.order_id = o.id
  ${SUMMARY_FILTER}
  group by 1 order by 1 limit $4`,
  product: `select p.name as label,
         count(distinct o.id)::int as orders, sum(oi.quantity)::int as units,
         round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
  from orders o
  join order_items oi on oi.org_id = o.org_id and oi.order_id = o.id
  join products p on p.org_id = oi.org_id and p.id = oi.product_id
  ${SUMMARY_FILTER}
  group by p.name order by revenue desc, p.name limit $4`,
  customer: `select c.name as label,
         count(distinct o.id)::int as orders, sum(oi.quantity)::int as units,
         round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
  from orders o
  join order_items oi on oi.org_id = o.org_id and oi.order_id = o.id
  join customers c on c.org_id = o.org_id and c.id = o.customer_id
  ${SUMMARY_FILTER}
  group by c.name order by revenue desc, c.name limit $4`,
} as const;

export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;

export const CREATE_ORDER = {
  customer: `select id::int as id, city from customers where org_id = $1 and email = $2`,
  products: `select id::int as id, name, list_price::float8 as list_price
             from products where org_id = $1 and name = any($2::text[])`,
  // $1 company, $2 order ref, $3 customer id, $4 date (or null = today),
  // $5 ship city (or null = the customer's city), $6 the signed-in user
  order: `insert into orders (org_id, order_ref, customer_id, order_date, ship_city, created_by)
          values ($1, $2, $3::bigint, coalesce($4::date, current_date), $5, $6)
          returning id::int as id, order_date::text as order_date`,
  // $1 company, $2 order id, then three parallel lists, one entry per item
  items: `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
          select $1::text, $2::bigint, t.product_id, t.quantity, t.unit_price
          from unnest($3::bigint[], $4::int[], $5::numeric[]) as t(product_id, quantity, unit_price)`,
  // $1 company, $2 order ref: the order a submitted draft already made (step 11)
  byRef: `select id::int as id from orders where org_id = $1 and order_ref = $2`,
} as const;

// One order with its lines. $1 company, $2 order id
export const GET_ORDER = `select o.id::int as id, o.order_ref, o.order_date::text as order_date,
         c.name as customer, o.ship_city, p.name as product, oi.quantity, oi.unit_price::float8 as unit_price
  from orders o
  join customers c on c.org_id = o.org_id and c.id = o.customer_id
  join order_items oi on oi.org_id = o.org_id and oi.order_id = o.id
  join products p on p.org_id = oi.org_id and p.id = oi.product_id
  where o.org_id = $1 and o.id = $2::bigint
  order by p.name`;

// The choices on the order form (step 9). $1 company, $2 row limit. Both lists
// are capped, so a company with thousands of products cannot send a huge result
// into the chat. The form only saves typing: create_order checks every value again.
export const FORM_OPTION_LIMIT = 200;
export const FORM_OPTIONS = {
  customers: `select email, name, city from customers where org_id = $1 order by name, email limit $2`,
  products: `select name, list_price::float8 as list_price from products where org_id = $1 order by name limit $2`,
} as const;

// Bulk imports (step 12). $1 is always the company.
export const IMPORTS = {
  // $2 import id, $3 the signed-in user, $4 number of rows
  create: `insert into app.imports (org_id, id, created_by, total_rows) values ($1, $2::uuid, $3, $4::int)`,
  // Locked until the transaction ends, so two deliveries of one message take turns.
  lock: `select created_by, total_rows, refused_reason from app.imports
         where org_id = $1 and id = $2::uuid for update`,
  refuse: `update app.imports set refused_reason = coalesce(refused_reason, $3) where org_id = $1 and id = $2::uuid`,
  // $3 row numbers
  recorded: `select row_number from app.import_rows
             where org_id = $1 and import_id = $2::uuid and row_number = any($3::int[])`,
  // $3 row numbers, $4 outcomes, $5 reasons (parallel lists)
  record: `insert into app.import_rows (org_id, import_id, row_number, outcome, reason)
           select $1, $2::uuid, t.row_number, t.outcome, t.reason
           from unnest($3::int[], $4::text[], $5::text[]) as t(row_number, outcome, reason)
           on conflict (org_id, import_id, row_number) do nothing`,
  customers: `select id::int as id, email, city from customers where org_id = $1 and email = any($2::text[])`,
  // $2 order refs, $3 customer ids, $4 dates (or null = today), $5 cities, $6 the user
  orders: `insert into orders (org_id, order_ref, customer_id, order_date, ship_city, created_by)
           select $1, t.order_ref, t.customer_id, coalesce(t.order_date, current_date), t.ship_city, $6
           from unnest($2::text[], $3::bigint[], $4::date[], $5::text[]) as t(order_ref, customer_id, order_date, ship_city)
           on conflict (org_id, order_ref) do nothing
           returning id::int as id, order_ref`,
  // $2 order ids, $3 product ids, $4 quantities, $5 unit prices
  items: `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
          select $1, t.order_id, t.product_id, t.quantity, t.unit_price
          from unnest($2::bigint[], $3::bigint[], $4::int[], $5::numeric[]) as t(order_id, product_id, quantity, unit_price)`,
  // $2 the signed-in user, $3 import id (or null = the newest one)
  status: `select i.id::text as id, i.total_rows, i.refused_reason,
             (select count(*)::int from app.import_rows r where r.org_id = $1 and r.import_id = i.id and r.outcome = 'done') as done,
             (select count(*)::int from app.import_rows r where r.org_id = $1 and r.import_id = i.id and r.outcome = 'failed') as failed
           from app.imports i
           where i.org_id = $1 and i.created_by = $2 and ($3::uuid is null or i.id = $3::uuid)
           order by i.created_at desc limit 1`,
  // $2 import id, $3 row limit
  failures: `select row_number, reason from app.import_rows
             where org_id = $1 and import_id = $2::uuid and outcome = 'failed'
             order by row_number limit $3`,
} as const;

// Yearly sales reports (step 13). $1 is always the company.
const REPORT_COLUMNS = `id::text as id, created_by, created_at, updated_at, year, coalesce(to_year, year) as to_year, state, step, reason,
               summary, approved_by, order_count, pages_done`;

export const REPORTS = {
  // $2 run id, $3 the signed-in user, $4 first year, $5 last year
  create: `insert into app.reports (org_id, id, created_by, year, to_year) values ($1, $2::uuid, $3, $4::int, $5::int)`,
  // $2 run id
  get: `select ${REPORT_COLUMNS} from app.reports where org_id = $1 and id = $2::uuid`,
  // $2 user id (null = any member's, for admins), $3 run id (null = the newest)
  find: `select ${REPORT_COLUMNS}
         from app.reports
         where org_id = $1 and ($2::text is null or created_by = $2) and ($3::uuid is null or id = $3::uuid)
         order by created_at desc limit 1`,
  // $2 first day, $3 the day after the last one
  count: `select count(*)::int as orders from orders where org_id = $1 and order_date >= $2::date and order_date < $3::date`,
  // $3 number of orders
  measured: `update app.reports set order_count = $3::int, updated_at = now() where org_id = $1 and id = $2::uuid and state = 'building'`,
  ask: `update app.reports set state = 'awaiting_confirmation', step = 'waiting for confirmation', updated_at = now()
        where org_id = $1 and id = $2::uuid and state = 'building'`,
  confirmed: `update app.reports set state = 'building', step = 'confirmed', updated_at = now()
              where org_id = $1 and id = $2::uuid and state = 'awaiting_confirmation'`,
  // Only a run that is still being built moves on. $3 step name, $4 pages read before it
  step: `update app.reports set step = $3, pages_done = $4::int, updated_at = now()
         where org_id = $1 and id = $2::uuid and state = 'building'`,
  // $3 the report as JSON
  save: `update app.reports set summary = $3::jsonb, state = 'awaiting_approval', step = 'waiting for approval', updated_at = now()
         where org_id = $1 and id = $2::uuid and state = 'building'`,
  // $3 approver. Only a report that waits for approval can be published.
  publish: `update app.reports set state = 'published', step = 'published', approved_by = $3, published_at = now(), updated_at = now()
            where org_id = $1 and id = $2::uuid and state = 'awaiting_approval'`,
  // $3 new state, $4 reason. A finished run is never changed.
  end: `update app.reports set state = $3, step = $3, reason = $4, updated_at = now()
        where org_id = $1 and id = $2::uuid and state in ('building', 'awaiting_confirmation', 'awaiting_approval')`,
  // One page of one year's orders with their lines, after the order ($4 date, $5 id).
  // $2 first day, $3 first day of the next year, $6 page size
  page: `with page as (
           select o.org_id, o.id, o.order_date, o.customer_id from orders o
           where o.org_id = $1 and o.order_date >= $2::date and o.order_date < $3::date
             and ($4::date is null or (o.order_date, o.id) > ($4::date, $5::bigint))
           order by o.order_date, o.id
           limit $6
         )
         select page.id::int as id, page.order_date::text as order_date, c.name as customer,
                p.name as product, oi.quantity::int as quantity, round(oi.unit_price * 100)::int as price_cents
         from page
         join customers c on c.org_id = page.org_id and c.id = page.customer_id
         left join order_items oi on oi.org_id = page.org_id and oi.order_id = page.id
         left join products p on p.org_id = oi.org_id and p.id = oi.product_id
         where page.org_id = $1
         order by page.order_date, page.id`,
} as const;

// Every query that reads or writes company tables, for test/querycheck.ts.
export const COMPANY_QUERIES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(QUESTIONS).map(([k, v]) => [`question:${k}`, v.sql])),
  ROW_COUNTS,
  LIST_ORDERS,
  GET_ORDER,
  "summary:month": SUMMARY.month,
  "summary:product": SUMMARY.product,
  "summary:customer": SUMMARY.customer,
  "create_order:customer": CREATE_ORDER.customer,
  "create_order:products": CREATE_ORDER.products,
  "create_order:order": CREATE_ORDER.order,
  "create_order:items": CREATE_ORDER.items,
  "create_order:by_ref": CREATE_ORDER.byRef,
  "order_form:customers": FORM_OPTIONS.customers,
  "order_form:products": FORM_OPTIONS.products,
  ...Object.fromEntries(Object.entries(IMPORTS).map(([k, v]) => [`import:${k}`, v])),
  ...Object.fromEntries(Object.entries(REPORTS).map(([k, v]) => [`report:${k}`, v])),
};
