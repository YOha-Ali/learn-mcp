import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { lookupPlacement } from "../../src/tenant";
import { callTool, type Who } from "../helpers";
import { asConnector, asOwner, enterpriseTestUrl, loadCompany, ownerUrl, resetAndMigrate } from "../testdb";

const SMALL = "org_small";
const BIG = "org_big";
const big: Who = { userId: "user_b", orgId: BIG, role: "member", tier: "enterprise", database: "HYPERDRIVE_ENTERPRISE" };
let dedicated: string;

const orders = async (org: string, url: string) =>
  (await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [org], org, url))[0].n;

beforeAll(async () => {
  await resetAndMigrate();
  dedicated = await enterpriseTestUrl();
  await resetAndMigrate(dedicated, "HYPERDRIVE_ENTERPRISE");
  await loadCompany(SMALL);
  await loadCompany(BIG, dedicated);
  await asOwner(
    "insert into control.tenants (org_id, tier, db_binding) values ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')",
    [BIG],
    BIG,
  );
}, 300_000);

describe("the tenant router", () => {
  it("places a company by its row, and on the shared tier without one", async () => {
    expect(await lookupPlacement(BIG)).toEqual({ tier: "enterprise", database: "HYPERDRIVE_ENTERPRISE" });
    expect(await lookupPlacement(SMALL)).toEqual({ tier: "shared", database: "HYPERDRIVE" });
  });

  it("does not let the Worker's role change a company's tier", async () => {
    await expect(asConnector(BIG, (c) => c.query("update control.tenants set tier = 'shared'"))).rejects.toThrow(
      /permission denied/i,
    );
  });

  it("keeps each company's rows in its own database only", async () => {
    expect(await orders(BIG, ownerUrl())).toBe(0);
    expect(await orders(SMALL, dedicated)).toBe(0);
    expect(await orders(BIG, dedicated)).toBeGreaterThan(0);
  });

  it("writes an enterprise company's order to its dedicated database", async () => {
    const made = await callTool(big, "create_order", {
      customer_email: "orders@karachifoods.example",
      items: [{ product_name: "Notebook A5", quantity: 1 }],
    });
    expect(made.result.isError).toBeFalsy();
    const ref = made.result.structuredContent.order_ref;
    const find = "select count(*)::int as n from orders where order_ref = $1";
    expect((await asOwner<{ n: number }>(find, [ref], BIG, dedicated))[0].n).toBe(1);
    expect((await asOwner<{ n: number }>(find, [ref], BIG))[0].n).toBe(0);
  });

  it("fails closed when a company's database binding is missing", async () => {
    await expect(forTenant({ orgId: BIG, database: "HYPERDRIVE_MISSING" }, async () => 1)).rejects.toThrow(/missing/);
  });
});
