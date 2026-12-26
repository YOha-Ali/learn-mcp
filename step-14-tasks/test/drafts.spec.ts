import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { placeOrder } from "../src/orders";
import { type TenantContext, resolveTenant } from "../src/tenant";
import { callTool, rpc, type Who } from "./helpers";
import { asOwner, loadCompany, resetAndMigrate } from "./testdb";

// The draft-order tools, end to end: through the MCP handler, the person's
// Durable Object, and a real Postgres (the Neon test branch) as the connector role.

const CUSTOMER = "orders@karachifoods.example";
const PRODUCT = "A4 Paper Ream";
const OTHER_PRODUCT = "Notebook A5";

const person = (userId: string, orgId = "org_acme", role = "member"): Who => ({ userId, orgId, role });

const text = (reply: { result: { content: Array<{ text: string }> } }) => reply.result.content[0].text;
const draftOf = (reply: { result: { structuredContent: any } }) => reply.result.structuredContent;

async function draftOrders(orgId = "org_acme"): Promise<Array<{ order_ref: string }>> {
  return asOwner("select order_ref from orders where org_id = $1 and order_ref like 'DRAFT-%' order by id", [orgId], orgId);
}

beforeAll(async () => {
  await resetAndMigrate();
  await loadCompany("org_acme");
  await loadCompany("org_other");
  // A minimal copy of the Better Auth member table (the removal test reads it).
  await env.AUTH_DB.prepare(
    "CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, organizationId TEXT, userId TEXT, role TEXT, createdAt TEXT)",
  ).run();
}, 180_000);

describe("building a draft order over several calls", () => {
  const rep = person("user_rep");

  it("keeps the draft between calls, prices it at today's list price, and shows it", async () => {
    const first = await callTool(rep, "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 2 }] });
    expect(first.result.isError).toBeFalsy();
    expect(draftOf(first).lines).toHaveLength(1);

    // A later call (a new server, as in a new message) adds to the SAME draft.
    const second = await callTool(rep, "add_to_draft", { items: [{ product_name: PRODUCT, quantity: 1 }, { product_name: OTHER_PRODUCT, quantity: 4 }] });
    expect(second.result.isError).toBeFalsy();
    const view = draftOf(await callTool(rep, "view_draft", {}));
    expect(view.draft_id).toBe(draftOf(first).draft_id);
    expect(view.customer_email).toBe(CUSTOMER);
    expect(view.lines.map((l: any) => [l.product_name, l.quantity])).toEqual([[PRODUCT, 3], [OTHER_PRODUCT, 4]]);
    expect(view.lines.every((l: any) => l.known && l.unit_price > 0)).toBe(true);
    expect(view.ready_to_submit).toBe(true);
    const expected = view.lines.reduce((sum: number, l: any) => sum + l.unit_price * l.quantity, 0);
    expect(view.estimated_total).toBeCloseTo(expected, 2);
  });

  it("saves nothing in the company's orders until it is submitted", async () => {
    expect(await draftOrders()).toEqual([]);
  });

  it("submits the draft as one order, then clears the draft", async () => {
    const before = draftOf(await callTool(rep, "view_draft", {}));
    const submitted = await callTool(rep, "submit_draft", {});
    expect(submitted.result.isError, text(submitted)).toBeFalsy();
    const out = submitted.result.structuredContent;
    expect(out.order_ref).toBe(`DRAFT-${before.draft_id}`);
    expect(out.already_submitted).toBe(false);
    expect(out.draft_cleared).toBe(true);
    expect(out.customer_email).toBe(CUSTOMER);
    expect(out.total).toBeCloseTo(before.estimated_total, 2);
    expect(out.items).toHaveLength(2);

    expect((await draftOrders()).map((o) => o.order_ref)).toEqual([out.order_ref]);
    const lines = await asOwner<{ quantity: number }>(
      "select quantity from order_items where org_id = 'org_acme' and order_id = $1 order by quantity",
      [out.order_id],
      "org_acme",
    );
    expect(lines.map((l) => l.quantity)).toEqual([3, 4]);

    const after = draftOf(await callTool(rep, "view_draft", {}));
    expect(after.draft_id).toBeNull();
    expect(after.lines).toEqual([]);
  });

  it("says there is nothing to submit once the draft is gone", async () => {
    const again = await callTool(rep, "submit_draft", {});
    expect(again.result.isError).toBe(true);
    expect(text(again)).toContain("no draft");
  });
});

describe("what the draft holds", () => {
  it("holds names and quantities, never prices: the price is read when it is viewed or submitted", async () => {
    const user = person("user_price");
    await callTool(user, "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 2 }] });
    const before = draftOf(await callTool(user, "view_draft", {})).lines[0].unit_price;
    await asOwner("update products set list_price = list_price + 5 where org_id = 'org_acme' and name = $1", [PRODUCT], "org_acme");
    const after = draftOf(await callTool(user, "view_draft", {})).lines[0].unit_price;
    expect(after).toBeCloseTo(before + 5, 2);
    const submitted = await callTool(user, "submit_draft", {});
    expect(submitted.result.structuredContent.items[0].unit_price).toBeCloseTo(before + 5, 2);
    await asOwner("update products set list_price = list_price - 5 where org_id = 'org_acme' and name = $1", [PRODUCT], "org_acme");
  });

  it("flags an unknown product and an unknown customer before anything is saved", async () => {
    const user = person("user_typo");
    await callTool(user, "add_to_draft", { customer_email: "nobody@nowhere.example", items: [{ product_name: "Gold Pen", quantity: 1 }] });
    const view = draftOf(await callTool(user, "view_draft", {}));
    expect(view.ready_to_submit).toBe(false);
    expect(view.problems.join(" ")).toContain("Gold Pen");
    expect(view.problems.join(" ")).toContain("nobody@nowhere.example");
  });

  it("keeps the draft and saves nothing when submit finds a problem", async () => {
    const user = person("user_typo");
    const countBefore = (await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = 'org_acme'", [], "org_acme"))[0].n;
    const result = await callTool(user, "submit_draft", {});
    expect(result.result.isError).toBe(true);
    expect(text(result)).toContain("draft was kept");
    const countAfter = (await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = 'org_acme'", [], "org_acme"))[0].n;
    expect(countAfter).toBe(countBefore);
    expect(draftOf(await callTool(user, "view_draft", {})).lines).toHaveLength(1);
    // Fix it and it goes through.
    await callTool(user, "add_to_draft", { customer_email: CUSTOMER, remove_products: ["Gold Pen"], items: [{ product_name: PRODUCT, quantity: 1 }] });
    expect((await callTool(user, "submit_draft", {})).result.isError).toBeFalsy();
  });

  it("refuses to submit with no customer or no products", async () => {
    const user = person("user_empty");
    expect(text(await callTool(user, "submit_draft", {}))).toContain("no draft");
    await callTool(user, "add_to_draft", { items: [{ product_name: PRODUCT, quantity: 1 }] });
    expect(text(await callTool(user, "submit_draft", {}))).toContain("no customer");
    await callTool(user, "clear_draft", {});
    await callTool(user, "add_to_draft", { customer_email: CUSTOMER });
    expect(text(await callTool(user, "submit_draft", {}))).toContain("no products");
  });

  it("refuses a change that is empty, a product twice in one call, and a line over the limit", async () => {
    const user = person("user_bad");
    expect((await callTool(user, "add_to_draft", {})).result.isError).toBe(true);
    const twice = await callTool(user, "add_to_draft", { items: [{ product_name: PRODUCT, quantity: 1 }, { product_name: PRODUCT, quantity: 1 }] });
    expect(twice.result.isError).toBe(true);
    const zero = await rpc(user, "tools/call", { name: "add_to_draft", arguments: { items: [{ product_name: PRODUCT, quantity: 0 }] } });
    expect(zero.result.isError).toBe(true);
    await callTool(user, "add_to_draft", { items: [{ product_name: PRODUCT, quantity: 999 }] });
    const over = await callTool(user, "add_to_draft", { items: [{ product_name: PRODUCT, quantity: 2 }] });
    expect(over.result.isError).toBe(true);
    expect(draftOf(await callTool(user, "view_draft", {})).lines[0].quantity).toBe(999);
  });

  it("clear_draft throws the draft away", async () => {
    const user = person("user_clear");
    await callTool(user, "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] });
    expect((await callTool(user, "clear_draft", {})).result.structuredContent.cleared).toBe(true);
    expect((await callTool(user, "clear_draft", {})).result.structuredContent.cleared).toBe(false);
    expect(draftOf(await callTool(user, "view_draft", {})).draft_id).toBeNull();
  });
});

describe("one draft is never saved twice", () => {
  const caller = (userId: string): TenantContext => ({
    userId,
    orgId: "org_acme",
    role: "member",
    isAdmin: false,
    tier: "shared",
    database: "HYPERDRIVE",
    requestId: "test",
  });

  it("returns the order that already exists when the same reference is used again", async () => {
    const input = { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] };
    const first = await placeOrder(caller("user_twice"), input, "DRAFT-twice0001");
    const second = await placeOrder(caller("user_twice"), input, "DRAFT-twice0001");
    expect("ok" in first && first.already_existed).toBe(false);
    expect("ok" in second && second.already_existed).toBe(true);
    expect("ok" in first && "ok" in second && first.ok.order_id === second.ok.order_id).toBe(true);
    const rows = await asOwner("select 1 from orders where org_id = 'org_acme' and order_ref = 'DRAFT-twice0001'", [], "org_acme");
    expect(rows).toHaveLength(1);
  });

  it("makes one order when submit is called twice at the same moment", async () => {
    const user = person("user_double");
    await callTool(user, "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] });
    const draftId = draftOf(await callTool(user, "view_draft", {})).draft_id;
    const [one, two] = await Promise.all([callTool(user, "submit_draft", {}, 1), callTool(user, "submit_draft", {}, 2)]);
    const succeeded = [one, two].filter((r) => !r.result.isError);
    expect(succeeded.length).toBeGreaterThanOrEqual(1);
    const rows = await asOwner("select 1 from orders where org_id = 'org_acme' and order_ref = $1", [`DRAFT-${draftId}`], "org_acme");
    expect(rows).toHaveLength(1);
    expect(draftOf(await callTool(user, "view_draft", {})).draft_id).toBeNull();
  });
});

describe("each person's draft is private", () => {
  it("is not shared with another user in the same company", async () => {
    await callTool(person("user_priv_a"), "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] });
    const other = draftOf(await callTool(person("user_priv_b"), "view_draft", {}));
    expect(other.draft_id).toBeNull();
  });

  it("is not shared with the same user id in another company", async () => {
    await callTool(person("user_shared_id", "org_acme"), "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] });
    const other = draftOf(await callTool(person("user_shared_id", "org_other"), "view_draft", {}));
    expect(other.draft_id).toBeNull();
    expect(draftOf(await callTool(person("user_shared_id", "org_acme"), "view_draft", {})).draft_id).not.toBeNull();
  });

  it("is saved as an order of the person's own company only", async () => {
    const user = person("user_own_org", "org_other");
    await callTool(user, "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] });
    const submitted = await callTool(user, "submit_draft", {});
    expect(submitted.result.isError, text(submitted)).toBeFalsy();
    const ref = submitted.result.structuredContent.order_ref;
    expect(await asOwner("select 1 from orders where org_id = 'org_other' and order_ref = $1", [ref], "org_other")).toHaveLength(1);
    expect(await asOwner("select 1 from orders where org_id = 'org_acme' and order_ref = $1", [ref], "org_acme")).toHaveLength(0);
  });

  it("takes no company or user id as input", async () => {
    const tools = (await rpc(person("user_schema"), "tools/list", {})).result.tools as Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
    for (const name of ["add_to_draft", "view_draft", "clear_draft", "submit_draft"]) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      const props = Object.keys(tool?.inputSchema.properties ?? {});
      expect(props.filter((p) => /org|company|tenant|user|draft_id/i.test(p))).toEqual([]);
    }
  });

  it("is out of reach once the person is no longer a member", async () => {
    await env.AUTH_DB.prepare("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)").bind("mx1", "org_acme", "user_leaver", "member", "2026-01-01").run();
    const lookup = async () => ({ tier: "shared" as const, database: "HYPERDRIVE" });
    expect(await resolveTenant("user_leaver", "org_acme", lookup)).not.toBeNull();
    await callTool(person("user_leaver"), "add_to_draft", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] });
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1").bind("user_leaver").run();
    // The Worker asks this on every request (src/index.ts) and answers 403 before any tool runs.
    expect(await resolveTenant("user_leaver", "org_acme", lookup)).toBeNull();
  });
});

describe("the write limit on the tools", () => {
  const admin = person("user_limit_admin", "org_acme", "admin");

  async function useUpTheLimit(who: Who) {
    for (let i = 0; i < 20; i++) {
      const reply = await callTool(who, "clear_draft", {}, i + 1);
      expect(reply.result.isError, `call ${i + 1}`).toBeFalsy();
    }
  }

  it("allows 20 write calls, then refuses the 21st with a message that says when to try again", async () => {
    await useUpTheLimit(admin);
    const blocked = await callTool(admin, "clear_draft", {}, 21);
    expect(blocked.result.isError).toBe(true);
    expect(text(blocked)).toMatch(/Rate limit: at most 20 changes per minute/);
    expect(text(blocked)).toMatch(/Wait \d+ second/);
    expect(text(blocked)).toContain("Nothing was changed");
  });

  it("applies to every tool that changes data", async () => {
    const countBefore = (await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = 'org_acme'", [], "org_acme"))[0].n;
    const calls: Array<[string, Record<string, unknown>]> = [
      ["create_order", { customer_email: CUSTOMER, items: [{ product_name: PRODUCT, quantity: 1 }] }],
      ["add_to_draft", { items: [{ product_name: PRODUCT, quantity: 1 }] }],
      ["clear_draft", {}],
      ["submit_draft", {}],
      ["update_company_settings", { currency: "PKR" }],
      ["update_company_playbook", { sales_targets: "Reach 1 a month" }],
      ["invite_member", { email: "new@acme.test", role: "member" }],
      ["remove_member", { email: "gone@acme.test" }],
      ["add_policy_document", { name: "returns.md", text: "Returns are accepted within 14 days." }],
      ["bulk_import_orders", { csv: "customer_email,product_name,quantity\na@b.test,Pen,1" }],
      ["start_sales_report", { year: 2025 }],
      ["approve_report", { run_id: "00000000-0000-4000-8000-000000000000" }],
    ];
    for (const [name, args] of calls) {
      const reply = await callTool(admin, name, args);
      expect(reply.result.isError, name).toBe(true);
      expect(text(reply), name).toContain("Rate limit");
    }
    const countAfter = (await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = 'org_acme'", [], "org_acme"))[0].n;
    expect(countAfter).toBe(countBefore);
  });

  it("does not limit reading", async () => {
    expect((await callTool(admin, "view_draft", {})).result.isError).toBeFalsy();
    expect((await callTool(admin, "list_orders", {})).result.isError).toBeFalsy();
    expect((await callTool(admin, "get_company_settings", {})).result.isError).toBeFalsy();
  });

  it("limits one person, not their colleagues or the same user id in another company", async () => {
    expect((await callTool(person("user_limit_colleague"), "clear_draft", {})).result.isError).toBeFalsy();
    expect((await callTool(person("user_limit_admin", "org_other", "admin"), "clear_draft", {})).result.isError).toBeFalsy();
  });

  it("describes the tools with the right annotations", async () => {
    const tools = Object.fromEntries(
      ((await rpc(person("user_notes"), "tools/list", {})).result.tools as Array<{ name: string; annotations: Record<string, boolean> }>).map((t) => [t.name, t.annotations]),
    );
    expect(tools.add_to_draft).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.view_draft.readOnlyHint).toBe(true);
    expect(tools.clear_draft).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    expect(tools.submit_draft).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
  });
});
