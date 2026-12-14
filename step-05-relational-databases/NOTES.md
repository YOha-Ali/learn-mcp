Live server: https://learn-mcp-step-05.yoha.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon

## What I built

The Step 04 server, now answering questions about a year of sales stored in Neon Postgres. Sign-in and companies still live in D1 (a new database, `learn-mcp-step-05-auth`); the business data is in Neon. The KV notes tools are gone.

- **Migrations** in `db/migrations/`, applied in order by `scripts/migrate.mjs`, which records each file in `schema_migrations` so it runs once. I wrote my own small runner so I can see exactly what it does: one transaction per file, rolled back if it fails, and it prints only the host name, never the connection string.
- **Three read-only tools:** `describe_schema`, `answer_business_question` (an enum of ten named questions, each a fixed query that takes only the company id) and `compare_designs`. The model never sends SQL. Every tool query runs in a `begin read only` transaction.
- **Company isolation:** every table has `org_id`, every key and foreign key includes it, and the company id passed to every query comes from the verified token, as in step 4.
- `list_company_members` (admin only) is kept from step 4.
- Node-postgres (`pg`) is the driver, with an error listener on every client so a dropped connection is logged, not an unhandled crash. Hyperdrive comes in step 6.

## The flat spreadsheet and its three anomalies

`staging.flat_sales` has 362 rows for 183 orders (376 order lines). Every column is text. The customer's name, email and city and the product's name, category and price repeat on every row, and 6 rows hold several products in one cell.

| Anomaly | Query | What it shows |
| --- | --- | --- |
| Update | `select customer_city, count(*) from staging.flat_sales where customer_email = 'buying@lahoretraders.example' group by 1;` | Lahore Traders is in **Islamabad on 23 rows and Lahore on 9**. To record a move you must change every row, and missing one leaves the customer with two cities. |
| Insert | `begin; insert into staging.flat_sales (product_name, category, unit_price) values ('Thermal Roll', 'Stationery', '150.00'); rollback;` | Fails with a not-null error. A new product cannot exist until someone invents an order for it. |
| Delete | `begin; delete from staging.flat_sales where order_id = 'SO-1183'; select count(*) from staging.flat_sales where customer_email = 'shop@murreemini.example' or product_name = 'Laminating Pouches'; rollback;` | Murree Mini Mart and Laminating Pouches each appear only in order SO-1183. Deleting that order erases the customer and the product (the count goes from 3 to 0). |

I predicted each result before running it.

## Normalizing, one form at a time

**1NF (migration 0002): one value per cell, and a key.** What breaks it: product_name, category, unit_price and quantity sometimes hold lists such as `A; B; C` and `1; 20; 12`, so nothing can be summed or grouped. Fix: `unnest` takes the four lists apart together and returns one row per line, with the types fixed (`numeric`, `integer`, `date`). The key is `(order_id, product_name)`. Result: `staging.sales_1nf`, 376 rows.

**2NF (migration 0003): every non-key column depends on the whole key.** The key is two columns, and two groups of columns depend on only one of them: order_date and the customer's name, email and city depend on `order_id` alone; category depends on `product_name` alone. Only unit_price and quantity depend on the whole key. Fix: `orders_2nf`, `products_2nf` (with a list price, the highest price ever charged) and `order_lines_2nf`.

**3NF (migration 0004): no non-key column depends on another non-key column.** In `orders_2nf`, customer_name and customer_city depend on customer_email, which is not the key. That is a chain, order to customer to city. Fix: a `customers` table. I also gave categories their own table so a category name lives in one place; strictly that goes a little beyond 3NF.

Decisions I made and why:

- **`unit_price` on `order_items` is a copy on purpose.** It is the price charged on that day. If the list price changes next year, last year's revenue must not change. 51 of the 376 lines were sold below list price, which only works because the price is stored on the line.
- **The city on an order (`ship_city`) is kept next to `customers.city`.** `customers.city` is the current city (from the latest order). The city on an order is a fact about that order, so it is not a 3NF violation, and old orders keep the city they shipped to.
- **The company is in every key.** `orders` has a foreign key `(org_id, customer_id)` to `customers (org_id, id)`, so the database refuses an order that points at another company's customer. A test checks this.

```mermaid
erDiagram
  categories ||--o{ products : "groups"
  customers ||--o{ orders : "places"
  orders ||--|{ order_items : "contains"
  products ||--o{ order_items : "sold as"
  categories { text org_id PK  bigint id PK  text name }
  customers { text org_id PK  bigint id PK  text name  text email  text city }
  products { text org_id PK  bigint id PK  bigint category_id FK  text name  numeric list_price }
  orders { text org_id PK  bigint id PK  text order_ref  bigint customer_id FK  date order_date  text ship_city }
  order_items { text org_id PK  bigint order_id PK  bigint product_id PK  int quantity  numeric unit_price }
```

## Tests

`test/sales.spec.ts` runs against a real Postgres (a Neon branch called `test`, which the tests wipe), not a mock, because a mock cannot catch a wrong SQL statement. They check the migrations, the constraints (negative quantity, duplicate email, blank name, a row pointing at another company), that two companies can share an email, that a company cannot be loaded twice, all ten questions, that a company with no data sees nothing, that the demo company's rows are never added to another company's totals, that bad input is refused, and that a write inside a tool's connection is refused by the database.

## Security notes

- The tools take no SQL, table name or company from the model. The question is an enum; the company is from the token.
- Every tool query runs in a read-only transaction with a 10 second statement timeout.
- The Neon connection string is a Wrangler secret (`DATABASE_URL`) and, locally, in the git-ignored `.dev.vars`. Only `.dev.vars.example` with placeholders is committed.
- `staging.flat_sales` is shared sample data, not company data. `compare_designs` reads it for every signed-in company.
- Not done yet: Postgres row-level security, so the database itself enforces the company filter even if a query forgot it (step 6).

## What I saw in ChatGPT

ChatGPT connected to the remote MCP server (`https://learn-mcp-step-05.yoha.workers.dev/mcp`) via OAuth and used the three read-only database tools (`list_tables`, `describe_table`, and `run_sql`) to inspect the schema, check foreign-key relationships, and count rows across all five normalized tables (`customers` with 12 rows, `categories` with 4 rows, `products` with 14 rows, `orders` with 183 rows, and `order_items` with 376 rows).

## Practice

1 C, 2 A, 3 D, 4 B, 5 A, 6 C, 7 B, 8 D, 9 A, 10 C, 11 D, 12 C, 13 B, 14 B, 15 A

## Reflection

I learned why a single flat spreadsheet causes update, insert, and delete anomalies—like a customer having conflicting cities across rows—and how normalizing into five tables (1NF, 2NF, 3NF) while keeping `unit_price` on `order_items` preserves historical accuracy.
The hardest part was fixing the Neon password authentication error and pulling the remote organization ID from D1 so `seed:company` could load the 183 orders into the right tenant.
Next, I want to learn how to enforce tenant isolation at the database level (such as Row-Level Security) and manage connection pooling properly in serverless Workers.