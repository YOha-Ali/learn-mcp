/// <reference types="vite/client" />
import { beforeAll, describe, expect, it } from "vitest";
import { WIDGET_URIS } from "../src/widgets";
import { callTool, rpc, type Who } from "./helpers";
import { asOwner, loadCompany, resetAndMigrate } from "./testdb";

// Step 9: the screens (widgets). The first groups need no database: they check
// what the server announces and serves. The last group runs against Postgres,
// through the restricted connector role, like the other data tests.

const member: Who = { userId: "user_w", orgId: "org_acme", role: "member" };
const otherCompany: Who = { userId: "user_o", orgId: "org_other", role: "member" };
const emptyCompany: Who = { userId: "user_e", orgId: "org_nodata", role: "member" };
const bulkCompany: Who = { userId: "user_b", orgId: "org_bulk", role: "member" };

// The widgets' own source files, read as text (a Worker has no file system).
const sources = import.meta.glob("../widgets/src/**/*.{ts,tsx,css,html}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const codeFiles = Object.entries(sources).filter(([name]) => /\.(ts|tsx)$/.test(name));

const SCREENS = [
  ["list_orders", WIDGET_URIS.ordersTable],
  ["get_sales_summary", WIDGET_URIS.salesChart],
  ["open_order_form", WIDGET_URIS.orderForm],
  ["generate_sales_report", WIDGET_URIS.taskStatus],
] as const;

describe("the server announces its screens", () => {
  it.each(SCREENS)("links %s to %s", async (tool, uri) => {
    const { result } = await rpc(member, "tools/list", {});
    const found = result.tools.find((t: { name: string }) => t.name === tool);
    expect(found, `${tool} is missing from tools/list`).toBeDefined();
    expect(found._meta.ui.resourceUri).toBe(uri);
    // The older key some clients still read.
    expect(found._meta["ui/resourceUri"]).toBe(uri);
  });

  it("lists the four ui:// resources with the MCP Apps type", async () => {
    const { result } = await rpc(member, "resources/list", {});
    const uis = result.resources.filter((r: { uri: string }) => r.uri.startsWith("ui://"));
    expect(uis.map((r: { uri: string }) => r.uri).sort()).toEqual(Object.values(WIDGET_URIS).sort());
    for (const r of uis) expect(r.mimeType).toBe("text/html;profile=mcp-app");
  });

  it("keeps a screen's description saying which question it answers", async () => {
    const { result } = await rpc(member, "tools/list", {});
    const byName = new Map(result.tools.map((t: { name: string; description: string }) => [t.name, t.description]));
    expect(byName.get("list_orders")).toMatch(/table/i);
    expect(byName.get("get_sales_summary")).toMatch(/chart/i);
    expect(byName.get("open_order_form")).toMatch(/form/i);
    // The tool that makes the order tells the model when to open the form instead.
    expect(byName.get("create_order")).toContain("open_order_form");
  });
});

describe("each screen is one self-contained page", () => {
  it.each(Object.values(WIDGET_URIS))("serves %s", async (uri) => {
    const { result } = await rpc(member, "resources/read", { uri });
    const [content] = result.contents;
    expect(content.mimeType).toBe("text/html;profile=mcp-app");
    const html: string = content.text;
    expect(html.toLowerCase().startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('id="root"');
    // Nothing is loaded from outside: the sandbox would block it, and a blank
    // widget is the result. React, the SDK and the styles are all inline.
    expect(html).not.toMatch(/<script[^>]+\bsrc\s*=/i);
    expect(html).not.toMatch(/<link[^>]+rel\s*=\s*["']?stylesheet/i);
    expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']https?:/i);
    expect(html.length).toBeLessThan(1_000_000);
    // No outside domain is declared, so the sandbox's block-everything default holds.
    expect(content._meta.ui.csp?.connectDomains ?? []).toEqual([]);
    expect(content._meta.ui.csp?.resourceDomains ?? []).toEqual([]);
  });

  it("holds no company data", async () => {
    const a = (await rpc(member, "resources/read", { uri: WIDGET_URIS.ordersTable })).result.contents[0].text;
    const b = (await rpc(otherCompany, "resources/read", { uri: WIDGET_URIS.ordersTable })).result.contents[0].text;
    expect(a).toBe(b);
  });
});

describe("the widgets' own code", () => {
  it("found the widget sources", () => {
    expect(codeFiles.length).toBeGreaterThanOrEqual(6);
  });

  // Customer names and cities are untrusted text. These patterns would turn
  // them into running code, or reach outside the sandbox, or tie the widget to one client.
  it.each([
    ["dangerouslySetInnerHTML", /dangerouslySetInnerHTML/],
    ["innerHTML or outerHTML", /\b(?:inner|outer)HTML\b/],
    ["insertAdjacentHTML", /insertAdjacentHTML/],
    ["eval", /\beval\s*\(/],
    ["new Function", /new\s+Function\s*\(/],
    ["document.write", /document\.write/],
    ["fetch to an outside address", /\bfetch\s*\(/],
    ["XMLHttpRequest", /XMLHttpRequest/],
    ["ChatGPT-only window.openai", /window\.openai/],
  ])("never uses %s", (_name, pattern) => {
    const offenders = codeFiles.filter(([, text]) => pattern.test(text)).map(([name]) => name);
    expect(offenders).toEqual([]);
  });

  it("calls back only tools that exist and take no company or user", async () => {
    const called = new Set<string>();
    for (const [, text] of codeFiles) {
      for (const m of text.matchAll(/callTool(?:<[^>]*>)?\(\s*app\s*,\s*"([a-z_]+)"/g)) called.add(m[1]);
    }
    expect([...called].sort()).toEqual(["create_order", "get_sales_summary", "list_orders"]);

    const { result } = await rpc(member, "tools/list", {});
    for (const name of called) {
      const tool = result.tools.find((t: { name: string }) => t.name === name);
      expect(tool, `${name} is missing`).toBeDefined();
      const inputs = Object.keys(tool.inputSchema.properties ?? {});
      expect(inputs.filter((k) => /org|company|tenant|user/i.test(k))).toEqual([]);
    }
  });
});

describe("the tools still answer without a screen, and the screens get the data they read", () => {
  beforeAll(async () => {
    await resetAndMigrate();
    await loadCompany("org_acme");
    await loadCompany("org_other");
    // A customer only org_other has: it must never show up for org_acme.
    await asOwner(
      "insert into customers (org_id, name, email) values ('org_other', 'Only Other Ltd', 'only-other@x.test')",
      [],
      "org_other",
    );
    // More customers than the form's cap, for org_bulk.
    await asOwner(
      "insert into customers (org_id, name, email) select 'org_bulk', 'Bulk ' || g, 'bulk' || g || '@x.test' from generate_series(1, 205) g",
      [],
      "org_bulk",
    );
  }, 180_000);

  it("list_orders: a text summary, plus the fields the orders table reads", async () => {
    const { result } = await callTool(member, "list_orders", { limit: 3 });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text.length).toBeGreaterThan(0);
    expect(result.structuredContent.orders).toHaveLength(3);
    for (const order of result.structuredContent.orders) {
      expect(Object.keys(order).sort()).toEqual(["customer", "id", "items", "order_date", "order_ref", "ship_city", "total"]);
    }
    expect(typeof result.structuredContent.next_cursor).toBe("string");
  });

  it("list_orders: the next page (what the Next page button asks for) continues where the first ended", async () => {
    const first = (await callTool(member, "list_orders", { limit: 2 })).result.structuredContent;
    const second = (await callTool(member, "list_orders", { limit: 2, cursor: first.next_cursor })).result.structuredContent;
    const firstIds = first.orders.map((o: { id: number }) => o.id);
    expect(second.orders.length).toBeGreaterThan(0);
    for (const o of second.orders) expect(firstIds).not.toContain(o.id);
  });

  it.each(["month", "product", "customer"])("get_sales_summary by %s: a text summary, plus the fields the chart reads", async (group_by) => {
    const { result } = await callTool(member, "get_sales_summary", { group_by });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text.length).toBeGreaterThan(0);
    expect(result.structuredContent.group_by).toBe(group_by);
    expect(result.structuredContent.rows.length).toBeGreaterThan(0);
    for (const row of result.structuredContent.rows) {
      expect(Object.keys(row).sort()).toEqual(["label", "orders", "revenue", "units"]);
    }
  });

  it("open_order_form: lists the company's customers and products, and says what is on screen", async () => {
    const { result } = await callTool(member, "open_order_form", {});
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("order form is on screen");
    const { customers, products, customers_truncated, products_truncated } = result.structuredContent;
    expect(customers.length).toBeGreaterThan(0);
    expect(products.length).toBeGreaterThan(0);
    expect(customers_truncated).toBe(false);
    expect(products_truncated).toBe(false);
    expect(Object.keys(customers[0]).sort()).toEqual(["city", "email", "name"]);
    expect(Object.keys(products[0]).sort()).toEqual(["list_price", "name"]);
    // What the form offers is exactly what create_order accepts.
    const made = await callTool(member, "create_order", {
      customer_email: customers[0].email,
      items: [{ product_name: products[0].name, quantity: 1 }],
    });
    expect(made.result.isError, JSON.stringify(made.result)).toBeFalsy();
  });

  it("open_order_form: never offers another company's customers", async () => {
    const mine = (await callTool(member, "open_order_form", {})).result;
    expect(JSON.stringify(mine)).not.toContain("Only Other Ltd");
    const theirs = (await callTool(otherCompany, "open_order_form", {})).result;
    expect(JSON.stringify(theirs.structuredContent)).toContain("only-other@x.test");
  });

  it("open_order_form: a company with no data gets an empty form, not an error", async () => {
    const { result } = await callTool(emptyCompany, "open_order_form", {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.customers).toEqual([]);
    expect(result.structuredContent.products).toEqual([]);
  });

  it("open_order_form: caps each list and says so", async () => {
    const { result } = await callTool(bulkCompany, "open_order_form", {});
    expect(result.structuredContent.customers).toHaveLength(200);
    expect(result.structuredContent.customers_truncated).toBe(true);
    expect(result.structuredContent.products_truncated).toBe(false);
  });

  it("a screen's callback to create_order is checked like any call: another company's customer is refused", async () => {
    const reply = await callTool(member, "create_order", {
      customer_email: "only-other@x.test",
      items: [{ product_name: "Notebook A5", quantity: 1 }],
    });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("No customer");
  });
});
