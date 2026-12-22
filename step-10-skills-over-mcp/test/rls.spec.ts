import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { COMPANY_QUERIES } from "../src/queries";
import { callTool, type Who } from "./helpers";
import { findUnscopedQueries } from "./querycheck";
import { asConnector, asOwner, loadCompany, ownerUrl, resetAndMigrate } from "./testdb";
import { Client as PgClient } from "pg";

// Row-level security and role tests, on a real Postgres, as the restricted
// connector role (never as the owner).

const A = "org_a";
const B = "org_b";
const TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;
// Step 8 adds two more tables under the same rule.
const POLICY_TABLES = ["policy_documents", "policy_passages"] as const;

type Ids = { category: number; customer: number; product: number; order: number };
let idsB: Ids;

beforeAll(async () => {
  await resetAndMigrate();
  await loadCompany(A);
  await loadCompany(B);
  const [row] = await asOwner<Ids>(
    `select (select id::int from categories where org_id = $1 limit 1) as category,
            (select id::int from customers  where org_id = $1 limit 1) as customer,
            (select id::int from products   where org_id = $1 limit 1) as product,
            (select id::int from orders     where org_id = $1 limit 1) as "order"`,
    [B],
    B,
  );
  idsB = row;
}, 240_000);

// ---------------------------------------------------------------------------
// The data matrix. Acting as company A, try every table against company B's
// rows. It returns a list of problems; an empty list means every cell passed.
// `client` must already be inside a transaction as the connector role.
// ---------------------------------------------------------------------------
async function runMatrix(client: Client): Promise<string[]> {
  const problems: string[] = [];
  const setTenant = (org: string) => client.query("select set_config('app.tenant_id', $1, true)", [org]);

  const inserts: Record<(typeof TABLES)[number], [string, unknown[]]> = {
    categories: ["insert into categories (org_id, name) values ($1, 'matrix')", [B]],
    customers: ["insert into customers (org_id, name, email) values ($1, 'Matrix', 'matrix@matrix.test')", [B]],
    products: ["insert into products (org_id, category_id, name, list_price) values ($1, $2, 'Matrix', 1)", [B, idsB.category]],
    orders: ["insert into orders (org_id, order_ref, customer_id, order_date) values ($1, 'MATRIX', $2, '2025-01-01')", [B, idsB.customer]],
    order_items: ["insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, 1, 1)", [B, idsB.order, idsB.product]],
  };

  await setTenant(A);
  for (const table of TABLES) {
    // 1. cannot read the other company's rows
    const other = await client.query(`select count(*)::int as n from ${table} where org_id <> $1`, [A]);
    if (other.rows[0].n > 0) problems.push(`${table}: reads ${other.rows[0].n} row(s) of another company`);

    // 2. a positive control: it CAN read its own rows (a tool that ran outside
    //    the company would see nothing, and this is what notices)
    const own = await client.query(`select count(*)::int as n from ${table} where org_id = $1`, [A]);
    if (own.rows[0].n === 0) problems.push(`${table}: cannot see its own rows`);

    // 3. cannot insert a row for the other company
    await client.query("savepoint attempt");
    try {
      await client.query(...inserts[table]);
      problems.push(`${table}: inserted a row for another company`);
    } catch (error) {
      if (!/row-level security/i.test(String(error))) problems.push(`${table}: insert failed for another reason: ${String(error).slice(0, 80)}`);
    }
    await client.query("rollback to savepoint attempt");

    // 4. cannot change or delete the other company's rows (they are invisible: 0 rows,
    //    or the database refuses the change outright)
    for (const [verb, sql] of [
      ["updated", `update ${table} set org_id = org_id where org_id = $1`],
      ["deleted", `delete from ${table} where org_id = $1`],
    ] as const) {
      await client.query("savepoint attempt");
      try {
        const done = await client.query(sql, [B]);
        if ((done.rowCount ?? 0) > 0) problems.push(`${table}: ${verb} ${done.rowCount} row(s) of another company`);
      } catch (error) {
        if (!/row-level security/i.test(String(error))) problems.push(`${table}: ${verb} failed for another reason: ${String(error).slice(0, 80)}`);
      }
      await client.query("rollback to savepoint attempt");
    }
  }

  // 5. with no company named at all, every table looks empty (fails closed)
  await setTenant("");
  for (const table of TABLES) {
    const all = await client.query(`select count(*)::int as n from ${table}`);
    if (all.rows[0].n > 0) problems.push(`${table}: shows ${all.rows[0].n} row(s) when no company is set`);
  }
  return problems;
}

// The same matrix, but on a database where a policy was broken on purpose
// (inside a transaction that is rolled back, so nothing is really changed).
async function matrixWithBrokenPolicy(breakIt: string): Promise<string[]> {
  const client = new PgClient({ connectionString: ownerUrl() });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    await client.query("begin");
    await client.query(breakIt); // as the owner
    await client.query("set local role stockroom_connector"); // then work as the connector
    return await runMatrix(client);
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.end();
  }
}

describe("the connector role", () => {
  it("cannot bypass row-level security and has no superuser powers", async () => {
    const [role] = await asOwner<{ rolbypassrls: boolean; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean }>(
      "select rolbypassrls, rolsuper, rolcreatedb, rolcreaterole from pg_roles where rolname = 'stockroom_connector'",
    );
    expect(role).toEqual({ rolbypassrls: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false });
  });

  it("cannot create or drop tables, and was never given TRUNCATE", async () => {
    await expect(asConnector(A, (c) => c.query("create table sneaky (id int)"))).rejects.toThrow(/permission denied/i);
    await expect(asConnector(A, (c) => c.query("drop table orders"))).rejects.toThrow(/must be owner|permission denied/i);
    await expect(asConnector(A, (c) => c.query("truncate order_items"))).rejects.toThrow(/permission denied/i);
    const [grants] = await asOwner<{ truncate: boolean; references: boolean; select: boolean; insert: boolean }>(
      `select has_table_privilege('stockroom_connector', 'public.orders', 'TRUNCATE') as truncate,
              has_table_privilege('stockroom_connector', 'public.orders', 'REFERENCES') as "references",
              has_table_privilege('stockroom_connector', 'public.orders', 'SELECT') as "select",
              has_table_privilege('stockroom_connector', 'public.orders', 'INSERT') as "insert"`,
    );
    expect(grants).toEqual({ truncate: false, references: false, select: true, insert: true });
  });

  it("cannot call the loader function, which could write into any company", async () => {
    const [{ can }] = await asOwner<{ can: boolean }>(
      "select has_function_privilege('stockroom_connector', 'public.load_company_from_staging(text)', 'EXECUTE') as can",
    );
    expect(can).toBe(false);
    await expect(asConnector(A, (c) => c.query("select public.load_company_from_staging('org_zzz')"))).rejects.toThrow(/permission denied/i);
  });

  it("is not a security definer anywhere: no function runs with its owner's rights", async () => {
    const rows = await asOwner<{ proname: string }>(
      "select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef",
    );
    expect(rows).toEqual([]);
  });
});

describe("the policies", () => {
  it("are enabled and forced on all seven company tables", async () => {
    const rows = await asOwner<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relname, relrowsecurity, relforcerowsecurity from pg_class
       where relname = any($1) and relnamespace = 'public'::regnamespace order by relname`,
      [[...TABLES, ...POLICY_TABLES]],
    );
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
  });

  it("each have both a USING and a WITH CHECK rule", async () => {
    const rows = await asOwner<{ tablename: string; qual: string | null; with_check: string | null }>(
      "select tablename, qual, with_check from pg_policies where schemaname = 'public' order by tablename",
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual([...TABLES, ...POLICY_TABLES].sort());
    expect(rows.every((r) => r.qual && r.with_check)).toBe(true);
  });
});

describe("the data matrix", () => {
  it("passes on the real policies: no cell leaks", async () => {
    const problems = await asConnector(A, (client) => runMatrix(client));
    expect(problems).toEqual([]);
  });

  // Planted bug 1: an INSERT policy that checks nothing. The matrix must catch it.
  it("CATCHES a policy whose WITH CHECK was loosened to true", async () => {
    const problems = await matrixWithBrokenPolicy("alter policy tenant_isolation on orders with check (true)");
    expect(problems.some((p) => p.startsWith("orders: inserted a row for another company"))).toBe(true);
  });

  // Planted bug 2: a read policy that lets everything through. The matrix must catch it.
  it("CATCHES a policy whose USING was loosened to true", async () => {
    const problems = await matrixWithBrokenPolicy("alter policy tenant_isolation on customers using (true)");
    expect(problems.some((p) => p.startsWith("customers: reads"))).toBe(true);
  });

  // A query that forgets to name the company sees nothing, and the matrix's
  // "can it see its own rows" control is what notices.
  it("CATCHES a query that runs outside forTenant: it sees nothing", async () => {
    const seen = await asConnector(null, async (client) => (await client.query("select count(*)::int as n from orders")).rows[0].n);
    expect(seen).toBe(0);
  });
});

describe("what the matrix cannot catch, and the query check that does", () => {
  // Planted bug 3: a query with no "org_id = $1". Row-level security still hides
  // other companies' rows, so the result is correct and the matrix stays green.
  const forgetful = "select count(*)::int as orders from orders";

  it("a query with no company filter still returns only the company's rows, so the matrix cannot see the bug", async () => {
    const own = await asConnector(A, async (client) => (await client.query(forgetful)).rows[0].orders);
    expect(own).toBe(183);
  });

  it("the query check flags it", () => {
    expect(findUnscopedQueries({ forgetful })).toEqual(["forgetful"]);
  });

  it("the query check passes every real query", () => {
    expect(findUnscopedQueries(COMPANY_QUERIES)).toEqual([]);
  });
});

describe("through the tools", () => {
  const whoA: Who = { userId: "user_a", orgId: A, role: "member" };
  const whoB: Who = { userId: "user_b", orgId: B, role: "member" };

  it("company B never sees an order that company A creates", async () => {
    const made = await callTool(whoA, "create_order", {
      customer_email: "orders@karachifoods.example",
      items: [{ product_name: "Notebook A5", quantity: 3 }],
    });
    expect(made.result.isError).toBeFalsy();
    const ref = made.result.structuredContent.order_ref;

    const listedByB = await callTool(whoB, "list_orders", { limit: 50 });
    expect(JSON.stringify(listedByB.result.structuredContent)).not.toContain(ref);
    const listedByA = await callTool(whoA, "list_orders", { limit: 1 });
    expect(listedByA.result.structuredContent.orders[0].order_ref).toBe(ref);
  });

  it("company A cannot create an order for a customer that only company B has", async () => {
    await asOwner("insert into customers (org_id, name, email) values ($1, 'Only B', 'only-b@example.com')", [B], B);
    const reply = await callTool(whoA, "create_order", {
      customer_email: "only-b@example.com",
      items: [{ product_name: "Notebook A5", quantity: 1 }],
    });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("No customer");
  });

  it("answers about a missing and about a foreign customer the same way", async () => {
    const foreign = await callTool(whoA, "create_order", { customer_email: "only-b@example.com", items: [{ product_name: "Notebook A5", quantity: 1 }] });
    const missing = await callTool(whoA, "create_order", { customer_email: "nobody@nowhere.example", items: [{ product_name: "Notebook A5", quantity: 1 }] });
    expect(foreign.result.content[0].text).toBe(missing.result.content[0].text);
  });

  it("a company's summary counts only its own rows", async () => {
    const [{ n }] = await asOwner<{ n: number }>("select count(*)::int as n from order_items where org_id = $1", [B], B);
    const summary = await callTool(whoB, "get_sales_summary", { group_by: "customer", limit: 50 });
    const orders = (summary.result.structuredContent.rows as { orders: number }[]).reduce((t, r) => t + r.orders, 0);
    expect(orders).toBeGreaterThan(0);
    expect(n).toBe(376); // B's own item count is untouched by A's new order
  });
});
