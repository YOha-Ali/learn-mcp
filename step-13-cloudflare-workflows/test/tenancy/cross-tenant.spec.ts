import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantKey } from "../../src/tenant";
import { callTool, type Who } from "../helpers";
import { asConnector, asOwner, enterpriseTestUrl, loadCompany, ownerUrl, resetAndMigrate } from "../testdb";

// Company A acts, and tries to reach company B (enterprise, its own database)
// and company C (shared, the SAME database as A). Every attempt must fail.

const A = "org_a";
const B = "org_b";
const C = "org_c";
const asA: Who = { userId: "user_a", orgId: A, role: "admin" };
const asB: Who = { userId: "user_b", orgId: B, role: "admin", tier: "enterprise", database: "HYPERDRIVE_ENTERPRISE" };
const asC: Who = { userId: "user_c", orgId: C, role: "admin" };

let orderOfC: number;

const addOrder = async (who: Who, customer: string, url: string) => {
  await asOwner("insert into customers (org_id, name, email) values ($1, $2, 'secret@x.test')", [who.orgId, customer], who.orgId, url);
  const made = await callTool(who, "create_order", {
    customer_email: "secret@x.test",
    items: [{ product_name: "Notebook A5", quantity: 7 }],
  });
  expect(made.result.isError, JSON.stringify(made.result)).toBeFalsy();
  return made.result.structuredContent.order_id as number;
};

beforeAll(async () => {
  await resetAndMigrate();
  const dedicated = await enterpriseTestUrl();
  await resetAndMigrate(dedicated, "HYPERDRIVE_ENTERPRISE");
  await loadCompany(A);
  await loadCompany(C);
  await loadCompany(B, dedicated);
  await addOrder(asB, "Only Big Ltd", dedicated);
  orderOfC = await addOrder(asC, "Only C Ltd", ownerUrl());
}, 300_000);

const leaked = (value: unknown) => /Only Big Ltd|Only C Ltd/.test(JSON.stringify(value));

describe("company A cannot reach another company", () => {
  it.each([
    ["describe_schema", {}],
    ["answer_business_question", { question: "best_customers" }],
    ["compare_designs", { question: "revenue_by_city" }],
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer: "Only" }],
    ["get_sales_summary", { group_by: "customer", limit: 50 }],
    ["open_order_form", {}],
    ["get_company_settings", {}],
  ])("through %s %j", async (tool, args) => {
    const reply = await callTool(asA, tool as string, args as Record<string, unknown>);
    expect(reply.result.isError, JSON.stringify(reply.result)).toBeFalsy();
    expect(leaked(reply.result)).toBe(false);
  });

  it("through the order form, which does list each company's own customers (the check is not vacuous)", async () => {
    const forC = await callTool(asC, "open_order_form", {});
    expect(JSON.stringify(forC.result.structuredContent)).toContain("secret@x.test");
    const forB = await callTool(asB, "open_order_form", {});
    expect(leaked(forB.result)).toBe(true);
    expect(JSON.stringify(forB.result)).not.toContain("Only C Ltd");
  });

  it("by guessing another company's order id in the same database", async () => {
    const own = await callTool(asC, "get_order", { order_id: orderOfC });
    expect(leaked(own.result)).toBe(true); // the id is real
    const guess = await callTool(asA, "get_order", { order_id: orderOfC });
    const nothing = await callTool(asA, "get_order", { order_id: 999_999_999 });
    expect(guess.result.isError).toBe(true);
    expect(guess.result.content[0].text).toBe(nothing.result.content[0].text);
  });

  it("by ordering for another company's customer", async () => {
    const reply = await callTool(asA, "create_order", {
      customer_email: "secret@x.test",
      items: [{ product_name: "Notebook A5", quantity: 1 }],
    });
    expect(reply.result.content[0].text).toContain("No customer");
  });

  it("with a query that has no WHERE clause", async () => {
    const names = await asConnector(A, async (c) => (await c.query("select name from customers")).rows);
    expect(names.length).toBeGreaterThan(0);
    expect(leaked(names)).toBe(false);
  });

  it("through the settings cache or table", async () => {
    await callTool(asC, "update_company_settings", { currency: "usd", sales_threshold: 5000 });
    await callTool(asC, "get_company_settings", {}); // fills C's cache entry
    const mine = await callTool(asA, "get_company_settings", {});
    expect(mine.result.structuredContent).toEqual({ currency: "PKR", fiscal_year_start: 1, sales_threshold: 0 });
    expect(await env.SETTINGS_KV.get(tenantKey({ orgId: A }, "settings"))).not.toContain("USD");
    const rows = await asConnector(A, async (c) => (await c.query("select * from app.company_settings")).rows);
    expect(rows).toEqual([]);
  });

  it("and sees its own new settings at once after changing them", async () => {
    await callTool(asA, "get_company_settings", {});
    await callTool(asA, "update_company_settings", { fiscal_year_start: 7 });
    const after = await callTool(asA, "get_company_settings", {});
    expect(after.result.structuredContent.fiscal_year_start).toBe(7);
  });
});

describe("roles", () => {
  it("do not let a member change settings", async () => {
    const reply = await callTool({ ...asA, role: "member" }, "update_company_settings", { currency: "EUR" });
    expect(reply.result.content[0].text).toContain("403");
  });
});
