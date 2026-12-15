Live server: https://learn-mcp-step-06.yoha.workers.dev/mcp

# Step 06: Production Data Tools on Neon: Hyperdrive, Writes and Row-Level Security

## What I built

The Step 05 server, hardened and given real work to do:

- **Hyperdrive** sits between the Worker and Neon. The Worker's connection string is only a local address; the real database password never reaches the Worker. Query caching is off, because order data must be live.
- **Two database roles.** `neondb_owner` runs migrations only. The Worker connects as `stockroom_connector`, created by a migration with `NOBYPASSRLS`, with SELECT, INSERT, UPDATE and DELETE on the five company tables and nothing else: no CREATE, no DROP, no TRUNCATE, no REFERENCES, and no right to call the company loader. Its password is not in git: `scripts/set-connector-password.mjs` sets it from `.dev.vars`.
- **Row-level security** (migration 0008) is enabled and forced on all five tables, with a `USING` and a `WITH CHECK` rule on each: a row is visible only when its `org_id` equals `app.tenant_id`.
- **`forTenant(companyId, run, { write })`** in `src/db.ts` opens one transaction, sets `app.tenant_id` for that transaction only (`set_config(..., true)`), runs the work, and commits or rolls back. Reads use a `READ ONLY` transaction. The company id comes from the verified token, never from a tool argument.
- **Three new tools:** `list_orders` (filters and cursor pagination), `get_sales_summary` (by month, product or customer) and `create_order` (one transaction for the order and all its items). The Step 05 tools now run inside `forTenant` too.

## How the pieces fit

1. The token gives the company and user (step 4); the role is read from D1 on every request.
2. `forTenant` names that company for the transaction.
3. Every query also filters `org_id = $1`.
4. The database then applies the policy. So there are two locks, and a forgotten filter is no longer a leak.

## Decisions

- **Why a separate role.** Roles made in the Neon console join `neon_superuser`, which has `BYPASSRLS`, so row-level security would not apply to them. A role made with SQL does not bypass it, which is the whole point of making this one in a migration.
- **Why `FORCE` row-level security.** Without it the table's owner skips the policies. With it, even a migration script has to name a company, so the loader sets `app.tenant_id` first.
- **Why `nullif(..., '')`.** After a transaction ends, a reset setting reads as an empty string, not null. Without `nullif`, a row with `org_id = ''` would pass the check. With it, no company set means no rows: the database fails closed.
- **Why the loader is not `SECURITY DEFINER`, and why the connector cannot run it.** Functions can be run by everyone unless told otherwise. If the connector could run the loader, it could write rows into any company it names. I revoked execute from `public` and from the connector, and a test checks it.
- **Why Hyperdrive uses Neon's direct host, not the `-pooler` one.** Hyperdrive already pools connections; stacking it on Neon's pooler is two poolers.
- **Why `create_order` takes the price from the product table.** The model never chooses a price. The unit price is copied from the product's current list price into the order line, which is the same reason `unit_price` is stored on `order_items` (step 5).
- **Why `created_by`.** Each order records which signed-in user created it (migration 0007). Orders loaded from the sample spreadsheet have none.

## What each check catches

| Check | What it catches | What it cannot catch |
| --- | --- | --- |
| Data matrix (`test/rls.spec.ts`): as company A, try every table against company B's rows | Policies that are missing or too loose (read, insert, update, delete), a table without RLS, a query that names no company (it sees nothing) | A query with no `org_id` filter, because RLS still hides the other rows |
| Planted bug 1: `WITH CHECK (true)` on `orders` | Caught: the matrix inserts an order for another company | |
| Planted bug 2: `USING (true)` on `customers` | Caught: the matrix reads another company's customers | |
| Planted bug 3: a query with no `org_id = $1` | Not caught by the matrix: the result is correct anyway | Caught by `test/querycheck.ts`, which fails if a company query has no company filter |
| Role tests | A role that can bypass RLS, create or drop tables, truncate, or call the loader | |
| Policy tests | RLS not enabled or not forced, or a policy without a `WITH CHECK` | |

## Tests

`npm test` runs against a real Postgres (the Neon `test` branch, which the tests wipe) as the restricted connector role. The database test files run one at a time because they rebuild the same branch.

## Security notes

- The tools take no SQL, table or company from the model. Filters are bound parameters; `get_sales_summary` picks one of three fixed queries by name.
- Not found looks the same as not yours: an unknown customer and another company's customer get the same answer.
- Logs record the error message only, never rows or values.
- Neon branches: `production` (the root), `step-05`, `step-06` and `step-06-dev`, each of them kept, plus `test` for the tests. None of the ones I rely on expires.

## What I saw in ChatGPT

Connected the deployed `learn-mcp-step-06` (`/mcp`) endpoint as a custom MCP server in ChatGPT (`YOha MCP step-06`) and verified all three production tools:

- get_sales_summary: Asked "What was our revenue each month?" — ChatGPT called `get_sales_summary` and returned a concise monthly breakdown from January 2025 through December 2026 without overflowing context.
- list_orders: Asked "List my five most recent orders" — ChatGPT paginated the latest 5 orders (`limit: 5`), showing order IDs, references, dates, cities, and totals (`Karachi Foods`, `Indus Stationers`, `Peshawar Pack`, `Faisalabad Fresh`, `Multan Mills`), and immediately reflected newly created orders at the top when re-queried.
- create_order: Asked "Create an order for orders@karachifoods.example with 2 A4 Paper Ream" — ChatGPT called `create_order`, which atomically inserted Order `#551` (`WEB-MXODFYOA-9873F3`) with 2 × `980` (`1,960` total) inside a tenant-scoped transaction and confirmed the write.

## Practice

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B, 11 A, 12 D, 13 D, 14 B, 15 C

## Reflection

I learned how to pair Cloudflare Hyperdrive (with query caching off and a least-privilege `NOBYPASSRLS` connector role) with forced PostgreSQL row-level security (`set_config('app.tenant_id', $1, true)` per transaction) and data-matrix plus query-level leak tests.
Designing row-level security was the hardest part because Neon console roles come with `BYPASSRLS` by default, so I created the connector role in a SQL migration, added `FORCE ROW LEVEL SECURITY`, blocked empty tenant values with `nullif`, and revoked `EXECUTE` on the loader function from the connector role.
Next on my own, I will explore deeper multi-tenant patterns in Step 07 and practice designing automated security and regression checks across complex SQL queries.