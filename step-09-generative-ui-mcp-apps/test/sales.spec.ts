import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc, type Who } from "./helpers";
import { asOwner, loadCompany, resetAndMigrate } from "./testdb";

// These tests run against a real Postgres (the Neon test branch), through the
// restricted connector role, not a mock: a mock cannot catch a wrong SQL
// statement or a row-level security policy.

const acme: Who = { userId: "user_a", orgId: "org_acme", role: "member" };
const nobody: Who = { userId: "user_n", orgId: "org_nodata", role: "member" };

beforeAll(async () => {
  await resetAndMigrate();
  await loadCompany("org_acme");
}, 180_000);

describe("the migrations", () => {
  it("create the company tables (the five sales tables and step 8's two for policies), each with an org_id", async () => {
    const rows = await asOwner<{ table_name: string }>(
      `select table_name from information_schema.columns
       where table_schema = 'public' and column_name = 'org_id' order by table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual([
      "categories",
      "customers",
      "order_items",
      "orders",
      "policy_documents",
      "policy_passages",
      "products",
    ]);
  });

  it("move every spreadsheet line into the 3NF tables", async () => {
    const [counts] = await asOwner<Record<string, number>>(
      `select (select count(*) from orders where org_id = 'demo')::int as orders,
              (select count(*) from order_items where org_id = 'demo')::int as items,
              (select count(*) from customers where org_id = 'demo')::int as customers,
              (select count(*) from products where org_id = 'demo')::int as products,
              (select count(*) from categories where org_id = 'demo')::int as categories`,
      [],
      "demo",
    );
    expect(counts).toEqual({ orders: 183, items: 376, customers: 12, products: 14, categories: 4 });
  });

  it("keep one current city per customer and the city of each order", async () => {
    const [customer] = await asOwner<{ city: string }>(
      "select city from customers where org_id = 'demo' and email = 'buying@lahoretraders.example'",
      [],
      "demo",
    );
    expect(customer.city).toBe("Islamabad");
    const cities = await asOwner<{ ship_city: string }>(
      `select distinct o.ship_city from orders o join customers c on c.org_id = o.org_id and c.id = o.customer_id
       where o.org_id = 'demo' and c.email = 'buying@lahoretraders.example' order by 1`,
      [],
      "demo",
    );
    expect(cities.map((c) => c.ship_city)).toEqual(["Islamabad", "Lahore"]);
  });

  it("refuse bad rows: a negative quantity, a duplicate email, a blank name", async () => {
    await expect(
      asOwner("update order_items set quantity = -1 where org_id = 'demo' and ctid = (select ctid from order_items where org_id = 'demo' limit 1)", [], "demo"),
    ).rejects.toThrow(/check/i);
    await expect(
      asOwner("insert into customers (org_id, name, email) values ('demo', 'Copy', 'orders@karachifoods.example')", [], "demo"),
    ).rejects.toThrow(/unique|duplicate/i);
    await expect(
      asOwner("insert into customers (org_id, name, email) values ('demo', '   ', 'blank@example.com')", [], "demo"),
    ).rejects.toThrow(/check/i);
  });

  it("let two companies use the same customer email", async () => {
    await asOwner("insert into customers (org_id, name, email) values ('org_x', 'Shared', 'same@example.com')", [], "org_x");
    await asOwner("insert into customers (org_id, name, email) values ('org_y', 'Shared', 'same@example.com')", [], "org_y");
  });

  it("refuse a row that points at another company's row", async () => {
    const [{ id }] = await asOwner<{ id: number }>("select id::int as id from customers where org_id = 'org_x' limit 1", [], "org_x");
    await expect(
      asOwner(
        "insert into orders (org_id, order_ref, customer_id, order_date) values ('org_y', 'CROSS-1', $1, '2025-01-01')",
        [id],
        "org_y",
      ),
    ).rejects.toThrow(/foreign key/i);
  });

  it("refuse to load a company twice", async () => {
    await expect(loadCompany("org_acme")).rejects.toThrow(/already has data/);
  });
});

describe("the sales tools from step 5", () => {
  it("describe_schema lists the five tables, their keys and this company's row counts", async () => {
    const reply = await callTool(acme, "describe_schema", {});
    const out = reply.result.structuredContent;
    const tables = new Set((out.columns as { table_name: string }[]).map((c) => c.table_name));
    expect([...tables].sort()).toEqual(["categories", "customers", "order_items", "orders", "products"]);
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
    }
    const revenue = await callTool(acme, "answer_business_question", { question: "monthly_revenue" });
    const total = (revenue.result.structuredContent.rows as { revenue: number }[]).reduce((t, r) => t + r.revenue, 0);
    expect(total).toBeCloseTo(1871867.5, 1);
  });

  it("shows a company with no data nothing", async () => {
    const reply = await callTool(nobody, "answer_business_question", { question: "monthly_revenue" });
    expect(reply.result.structuredContent.rows).toEqual([]);
    const schema = await callTool(nobody, "describe_schema", {});
    const counts = schema.result.structuredContent.row_counts as { rows: number }[];
    expect(counts.every((c) => c.rows === 0)).toBe(true);
  });

  it("does not add the demo company's rows to another company's totals", async () => {
    const reply = await callTool(acme, "answer_business_question", { question: "average_order_value" });
    expect(reply.result.structuredContent.rows[0].orders).toBe(183);
  });

  it("compare_designs shows what the flat spreadsheet gets wrong", async () => {
    const reply = await callTool(acme, "compare_designs", { question: "revenue_by_city" });
    const out = reply.result.structuredContent;
    expect(out.unreadable_rows).toBe(6);
    expect(out.normalized_total).toBeGreaterThan(out.flat_total);
  });
});

describe("list_orders", () => {
  it("returns the newest orders first, one page at a time, with a cursor", async () => {
    const first = await callTool(acme, "list_orders", { limit: 5 });
    const page1 = first.result.structuredContent.orders as { id: number; order_date: string }[];
    expect(page1).toHaveLength(5);
    expect(first.result.structuredContent.next_cursor).toBeTruthy();
    for (let i = 1; i < page1.length; i++) expect(page1[i - 1].order_date >= page1[i].order_date).toBe(true);

    const second = await callTool(acme, "list_orders", { limit: 5, cursor: first.result.structuredContent.next_cursor });
    const page2 = second.result.structuredContent.orders as { id: number; order_date: string }[];
    expect(page2).toHaveLength(5);
    const seen = new Set(page1.map((o) => o.id));
    expect(page2.some((o) => seen.has(o.id))).toBe(false);
    expect(page2[0].order_date <= page1[page1.length - 1].order_date).toBe(true);
  });

  it("reaches the end: the last page has no cursor", async () => {
    const all = await callTool(acme, "list_orders", { limit: 50 });
    let cursor: string | null = all.result.structuredContent.next_cursor;
    let count = (all.result.structuredContent.orders as unknown[]).length;
    for (let guard = 0; cursor && guard < 10; guard++) {
      const next = await callTool(acme, "list_orders", { limit: 50, cursor });
      count += (next.result.structuredContent.orders as unknown[]).length;
      cursor = next.result.structuredContent.next_cursor;
    }
    expect(count).toBe(183);
  });

  it("filters by customer, by product and by date range", async () => {
    const byCustomer = await callTool(acme, "list_orders", { customer: "Karachi Foods", limit: 50 });
    const rows = byCustomer.result.structuredContent.orders as { customer: string }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((o) => o.customer === "Karachi Foods")).toBe(true);

    const byProduct = await callTool(acme, "list_orders", { product: "laminating", limit: 50 });
    expect(byProduct.result.structuredContent.orders).toHaveLength(1);

    const december = await callTool(acme, "list_orders", { from: "2025-12-01", to: "2025-12-31", limit: 50 });
    const dec = december.result.structuredContent.orders as { order_date: string }[];
    expect(dec.length).toBeGreaterThan(0);
    expect(dec.every((o) => o.order_date >= "2025-12-01" && o.order_date <= "2025-12-31")).toBe(true);
  });

  it("refuses a bad cursor, a bad date, an oversized page and an upside-down range", async () => {
    expect((await callTool(acme, "list_orders", { cursor: "not-a-cursor" })).result.isError).toBe(true);
    expect((await rpc(acme, "tools/call", { name: "list_orders", arguments: { from: "yesterday" } }, 1)).result.isError).toBe(true);
    expect((await rpc(acme, "tools/call", { name: "list_orders", arguments: { limit: 51 } }, 2)).result.isError).toBe(true);
    expect((await callTool(acme, "list_orders", { from: "2025-12-01", to: "2025-01-01" })).result.isError).toBe(true);
  });
});

describe("get_sales_summary", () => {
  it("groups by month, product and customer", async () => {
    const months = await callTool(acme, "get_sales_summary", { group_by: "month", limit: 50 });
    const m = months.result.structuredContent.rows as { label: string; revenue: number }[];
    expect(m.length).toBeGreaterThan(6);
    expect(m.map((r) => r.label)).toEqual([...m.map((r) => r.label)].sort());
    expect(m.reduce((t, r) => t + r.revenue, 0)).toBeCloseTo(1871867.5, 1);

    const products = await callTool(acme, "get_sales_summary", { group_by: "product", limit: 3 });
    const p = products.result.structuredContent.rows as { revenue: number }[];
    expect(p).toHaveLength(3);
    expect(p[0].revenue >= p[1].revenue && p[1].revenue >= p[2].revenue).toBe(true);

    const customers = await callTool(acme, "get_sales_summary", { group_by: "customer", limit: 50 });
    expect(customers.result.structuredContent.rows).toHaveLength(12);
  });

  it("respects a date range", async () => {
    const reply = await callTool(acme, "get_sales_summary", { group_by: "month", from: "2025-03-01", to: "2025-03-31" });
    const rows = reply.result.structuredContent.rows as { label: string }[];
    expect(rows.map((r) => r.label)).toEqual(["2025-03"]);
  });

  it("refuses an unknown grouping and an oversized limit", async () => {
    expect((await rpc(acme, "tools/call", { name: "get_sales_summary", arguments: { group_by: "region" } }, 1)).result.isError).toBe(true);
    expect((await rpc(acme, "tools/call", { name: "get_sales_summary", arguments: { group_by: "month", limit: 500 } }, 2)).result.isError).toBe(true);
  });
});

describe("create_order", () => {
  const email = "orders@karachifoods.example";

  it("creates an order at the current list prices and records who created it", async () => {
    const reply = await callTool(acme, "create_order", {
      customer_email: email,
      items: [
        { product_name: "A4 Paper Ream", quantity: 2 },
        { product_name: "Notebook A5", quantity: 1 },
      ],
    });
    expect(reply.result.isError).toBeFalsy();
    const out = reply.result.structuredContent;
    expect(out.total).toBe(2140); // 2 x 980 + 1 x 180

    const rows = await asOwner<{ unit_price: string; quantity: number; created_by: string }>(
      `select oi.unit_price::text as unit_price, oi.quantity, o.created_by
       from orders o join order_items oi on oi.org_id = o.org_id and oi.order_id = o.id
       where o.org_id = 'org_acme' and o.order_ref = $1 order by oi.unit_price desc`,
      [out.order_ref],
      "org_acme",
    );
    expect(rows.map((r) => r.unit_price)).toEqual(["980.00", "180.00"]);
    expect(rows.every((r) => r.created_by === "user_a")).toBe(true);

    const newest = await callTool(acme, "list_orders", { limit: 1 });
    expect(newest.result.structuredContent.orders[0].order_ref).toBe(out.order_ref);
  });

  it("creates nothing when a product is unknown, and says which", async () => {
    const [{ before }] = await asOwner<{ before: number }>("select count(*)::int as before from orders where org_id = 'org_acme'", [], "org_acme");
    const reply = await callTool(acme, "create_order", {
      customer_email: email,
      items: [{ product_name: "A4 Paper Ream", quantity: 1 }, { product_name: "Imaginary Gadget", quantity: 1 }],
    });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("Imaginary Gadget");
    const [{ after }] = await asOwner<{ after: number }>("select count(*)::int as after from orders where org_id = 'org_acme'", [], "org_acme");
    expect(after).toBe(before);
  });

  it("refuses an unknown customer, a repeated product, a zero quantity and too many items", async () => {
    const unknown = await callTool(acme, "create_order", { customer_email: "nobody@nowhere.example", items: [{ product_name: "Notebook A5", quantity: 1 }] });
    expect(unknown.result.isError).toBe(true);
    const twice = await callTool(acme, "create_order", {
      customer_email: email,
      items: [{ product_name: "Notebook A5", quantity: 1 }, { product_name: "Notebook A5", quantity: 2 }],
    });
    expect(twice.result.isError).toBe(true);
    const zero = await rpc(acme, "tools/call", { name: "create_order", arguments: { customer_email: email, items: [{ product_name: "Notebook A5", quantity: 0 }] } }, 1);
    expect(zero.result.isError).toBe(true);
    const many = await rpc(
      acme,
      "tools/call",
      { name: "create_order", arguments: { customer_email: email, items: Array.from({ length: 21 }, (_, i) => ({ product_name: `P${i}`, quantity: 1 })) } },
      2,
    );
    expect(many.result.isError).toBe(true);
  });

  it("is declared as a write tool that is not destructive", async () => {
    const listed = await rpc(acme, "tools/list", {}, 1);
    const tools = Object.fromEntries(listed.result.tools.map((t: { name: string }) => [t.name, t]));
    expect(tools.create_order.annotations.readOnlyHint).toBe(false);
    expect(tools.create_order.annotations.destructiveHint).toBe(false);
    for (const name of ["list_orders", "get_sales_summary", "describe_schema", "answer_business_question", "compare_designs"]) {
      expect(tools[name].annotations.readOnlyHint, name).toBe(true);
    }
  });
});
