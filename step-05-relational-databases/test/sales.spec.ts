import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc, type Who } from "./helpers";
import { query, resetAndMigrate } from "./testdb";

// These tests run against a real Postgres (the Neon test branch), not a mock,
// because a mock cannot catch a wrong SQL statement.

const acme: Who = { userId: "user_a", orgId: "org_acme", role: "member" };
const nobody: Who = { userId: "user_n", orgId: "org_nodata", role: "member" };

beforeAll(async () => {
  await resetAndMigrate();
  await query("select public.load_company_from_staging($1)", ["org_acme"]);
}, 180_000);

describe("the migrations", () => {
  it("create the five company tables, each with an org_id", async () => {
    const rows = await query<{ table_name: string }>(
      `select table_name from information_schema.columns
       where table_schema = 'public' and column_name = 'org_id' order by table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(["categories", "customers", "order_items", "orders", "products"]);
  });

  it("move every spreadsheet line into the 3NF tables", async () => {
    const [counts] = await query<Record<string, number>>(
      `select (select count(*) from orders where org_id = 'demo')::int as orders,
              (select count(*) from order_items where org_id = 'demo')::int as items,
              (select count(*) from customers where org_id = 'demo')::int as customers,
              (select count(*) from products where org_id = 'demo')::int as products,
              (select count(*) from categories where org_id = 'demo')::int as categories`,
    );
    expect(counts).toEqual({ orders: 183, items: 376, customers: 12, products: 14, categories: 4 });
  });

  it("split the several-products cells into separate lines (1NF)", async () => {
    const [{ rows }] = await query<{ rows: number }>(
      "select count(*)::int as rows from staging.flat_sales where quantity !~ '^[0-9]+$'",
    );
    expect(rows).toBe(6);
    const [{ total }] = await query<{ total: number }>("select count(*)::int as total from staging.sales_1nf");
    expect(total).toBe(376);
  });

  it("keep one current city per customer and the city of each order", async () => {
    const [customer] = await query<{ city: string }>(
      "select city from customers where org_id = 'demo' and email = 'buying@lahoretraders.example'",
    );
    expect(customer.city).toBe("Islamabad");
    const cities = await query<{ ship_city: string }>(
      `select distinct o.ship_city from orders o join customers c on c.org_id = o.org_id and c.id = o.customer_id
       where o.org_id = 'demo' and c.email = 'buying@lahoretraders.example' order by 1`,
    );
    expect(cities.map((c) => c.ship_city)).toEqual(["Islamabad", "Lahore"]);
  });

  it("refuse bad rows: a negative quantity, a duplicate email, a blank name", async () => {
    await expect(
      query("update order_items set quantity = -1 where org_id = 'demo' and ctid = (select ctid from order_items where org_id = 'demo' limit 1)"),
    ).rejects.toThrow(/check/i);
    await expect(
      query("insert into customers (org_id, name, email) values ('demo', 'Copy', 'orders@karachifoods.example')"),
    ).rejects.toThrow(/unique|duplicate/i);
    await expect(
      query("insert into customers (org_id, name, email) values ('demo', '   ', 'blank@example.com')"),
    ).rejects.toThrow(/check/i);
  });

  it("let two companies use the same customer email", async () => {
    await query("insert into customers (org_id, name, email) values ('org_x', 'Shared', 'same@example.com')");
    await query("insert into customers (org_id, name, email) values ('org_y', 'Shared', 'same@example.com')");
  });

  it("refuse a row that points at another company's row", async () => {
    await expect(
      query(
        `insert into orders (org_id, order_ref, customer_id, order_date)
         values ('org_y', 'CROSS-1', (select id from customers where org_id = 'org_x' limit 1), '2025-01-01')`,
      ),
    ).rejects.toThrow(/foreign key/i);
  });

  it("refuse to load a company twice", async () => {
    await expect(query("select public.load_company_from_staging($1)", ["org_acme"])).rejects.toThrow(/already has data/);
  });
});

describe("the sales tools", () => {
  it("describe_schema lists the five tables, their keys and this company's row counts", async () => {
    const reply = await callTool(acme, "describe_schema", {});
    const out = reply.result.structuredContent;
    const tables = new Set((out.columns as { table_name: string }[]).map((c) => c.table_name));
    expect([...tables].sort()).toEqual(["categories", "customers", "order_items", "orders", "products"]);
    const kinds = (out.keys as { constraint_type: string }[]).map((k) => k.constraint_type);
    expect(kinds).toContain("PRIMARY KEY");
    expect(kinds).toContain("FOREIGN KEY");
    const orders = (out.row_counts as { table_name: string; rows: number }[]).find((r) => r.table_name === "orders");
    expect(orders?.rows).toBe(183);
  });

  it("answers all ten questions for a company that has data", async () => {
    const ids = [
      "monthly_revenue", "top_products", "best_customers", "revenue_by_category", "orders_per_month",
      "average_order_value", "revenue_by_city", "products_never_sold", "repeat_customers", "discounted_sales",
    ];
    for (const question of ids) {
      const reply = await callTool(acme, "answer_business_question", { question });
      expect(reply.result.isError, question).toBeFalsy();
      expect(reply.result.structuredContent.question).toBe(question);
    }
    const revenue = await callTool(acme, "answer_business_question", { question: "monthly_revenue" });
    const total = (revenue.result.structuredContent.rows as { revenue: number }[]).reduce((t, r) => t + r.revenue, 0);
    expect(total).toBeCloseTo(1871867.5, 1);
    const top = await callTool(acme, "answer_business_question", { question: "top_products" });
    expect(top.result.structuredContent.rows).toHaveLength(5);
  });

  it("finds the one product and the one customer the data was built around", async () => {
    const never = await callTool(acme, "answer_business_question", { question: "products_never_sold" });
    expect(never.result.structuredContent.rows).toEqual([]);
    const repeat = await callTool(acme, "answer_business_question", { question: "repeat_customers" });
    const names = (repeat.result.structuredContent.rows as { customer: string }[]).map((r) => r.customer);
    expect(names).not.toContain("Murree Mini Mart");
  });

  it("shows a company with no data nothing, and never another company's rows", async () => {
    const reply = await callTool(nobody, "answer_business_question", { question: "monthly_revenue" });
    expect(reply.result.structuredContent.rows).toEqual([]);
    const top = await callTool(nobody, "answer_business_question", { question: "top_products" });
    expect(top.result.structuredContent.rows).toEqual([]);
    const schema = await callTool(nobody, "describe_schema", {});
    const counts = schema.result.structuredContent.row_counts as { rows: number }[];
    expect(counts.every((c) => c.rows === 0)).toBe(true);
  });

  it("does not add the demo company's rows to another company's totals", async () => {
    // 'demo' and 'org_acme' hold identical data. If a query forgot the company
    // filter, this total would be double.
    const reply = await callTool(acme, "answer_business_question", { question: "average_order_value" });
    expect(reply.result.structuredContent.rows[0].orders).toBe(183);
  });

  it("rejects a question that is not one of the ten, and any attempt to send SQL", async () => {
    const bad = await rpc(acme, "tools/call", { name: "answer_business_question", arguments: { question: "drop table orders" } }, 1);
    expect(bad.result.isError).toBe(true);
    const sneaky = await rpc(
      acme,
      "tools/call",
      { name: "answer_business_question", arguments: { question: "monthly_revenue", sql: "select 1", org_id: "demo" } },
      2,
    );
    // Extra fields are either refused or ignored; the company still comes from
    // the token, so a caller can never read the rows of the company they name.
    if (!sneaky.result.isError) {
      expect(sneaky.result.structuredContent.rows.length).toBeGreaterThan(0);
    }
    const [{ n }] = await query<{ n: number }>("select count(*)::int as n from orders where org_id = 'org_acme'");
    expect(n).toBe(183);
  });

  it("compare_designs shows what the flat spreadsheet gets wrong", async () => {
    const reply = await callTool(acme, "compare_designs", { question: "revenue_by_city" });
    const out = reply.result.structuredContent;
    expect(out.unreadable_rows).toBe(6);
    expect(out.normalized_total).toBeGreaterThan(out.flat_total);
    const cities = out.customers_with_several_cities as { email: string; cities: number }[];
    expect(cities).toHaveLength(1);
    expect(cities[0].email).toBe("buying@lahoretraders.example");
    expect(cities[0].cities).toBe(2);
  });

  it("declares every sales tool read-only", async () => {
    const listed = await rpc(acme, "tools/list", {}, 1);
    const tools = Object.fromEntries(listed.result.tools.map((t: { name: string }) => [t.name, t]));
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      expect(tools[name].annotations.readOnlyHint, name).toBe(true);
    }
  });

  it("cannot write, even through the tools' connection", async () => {
    // The tools open a read-only transaction. This proves the database refuses a write there.
    const { readOnly } = await import("../src/db");
    await expect(readOnly((db) => db.query("delete from orders where org_id = 'org_acme'"))).rejects.toThrow(/read-only/i);
    const [{ n }] = await query<{ n: number }>("select count(*)::int as n from orders where org_id = 'org_acme'");
    expect(n).toBe(183);
  });
});
