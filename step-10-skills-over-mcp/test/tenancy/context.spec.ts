import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveTenant, tenantEnvelope, tenantKey, tenantObjectName, callerFrom } from "../../src/tenant";
import { callTool, rpc, type Who } from "../helpers";

const run = (sql: string, ...values: string[]) => env.AUTH_DB.prepare(sql).bind(...values).run();

// These tests need no Postgres, so every company is placed on the shared tier.
const shared = async () => ({ tier: "shared" as const, database: "HYPERDRIVE" });

const ada: Who = { userId: "user_ada", orgId: "org_a", role: "admin" };

beforeAll(async () => {
  await env.AUTH_DB.prepare('CREATE TABLE IF NOT EXISTS "user" (id TEXT PRIMARY KEY, name TEXT, email TEXT)').run();
  await env.AUTH_DB.prepare(
    "CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, organizationId TEXT, userId TEXT, role TEXT, createdAt TEXT)",
  ).run();
  await run('INSERT OR REPLACE INTO "user" VALUES (?1, ?2, ?3)', "user_ada", "Ada", "ada@a.test");
  await run('INSERT OR REPLACE INTO "user" VALUES (?1, ?2, ?3)', "user_ben", "Ben", "ben@b.test");
  await run("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)", "m_ada", "org_a", "user_ada", "admin", "2026-01-01");
  await run("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)", "m_ben", "org_b", "user_ben", "owner", "2026-01-02");
});

describe("the tenant context", () => {
  it("is refused for a company the user does not belong to", async () => {
    expect(await resolveTenant("user_ada", "org_b", shared)).toBeNull();
  });

  it("follows the database: a demoted admin, then a removed member", async () => {
    await run("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)", "m_tmp", "org_b", "user_ada", "admin", "2026-01-03");
    expect((await resolveTenant("user_ada", "org_b", shared))?.role).toBe("admin");

    await run("UPDATE member SET role = 'member' WHERE id = ?1", "m_tmp");
    const demoted = await resolveTenant("user_ada", "org_b", shared);
    expect(demoted?.role).toBe("member");
    const reply = await callTool(demoted!, "list_company_members", {});
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("403");

    await run("DELETE FROM member WHERE id = ?1", "m_tmp");
    expect(await resolveTenant("user_ada", "org_b", shared)).toBeNull();
  });

  it("ignores a tool argument that names another company", async () => {
    const reply = await callTool(ada, "list_company_members", { org_id: "org_b", orgId: "org_b" });
    const text = JSON.stringify(reply.result);
    expect(text).toContain("ada@a.test");
    expect(text).not.toContain("ben@b.test");
  });

  it("has no tool that takes a company or user id", async () => {
    const reply = await rpc(ada, "tools/list", {});
    for (const tool of reply.result.tools) {
      for (const name of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(name, tool.name).not.toMatch(/^(org|organi[sz]ation|company|tenant|user)_?id$/i);
      }
    }
  });
});

describe("tenant-scoped names", () => {
  const ctx = callerFrom({ token: "t", clientId: "c", scopes: [], extra: { userId: "u1", orgId: "o1", role: "member" } });

  it("start with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:o1:settings");
    expect(tenantObjectName(ctx)).toBe("org:o1:user:u1");
    expect(tenantEnvelope(ctx)).toEqual({ orgId: "o1", userId: "u1", requestId: ctx.requestId });
  });

  it("refuse parts that could change which company a key belongs to", () => {
    expect(() => tenantKey(ctx, "a:b")).toThrow();
    expect(() => tenantKey(ctx)).toThrow();
    expect(() => tenantKey({ orgId: "o1:o2" }, "settings")).toThrow();
  });
});
