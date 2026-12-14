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
