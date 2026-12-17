import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { adminInAcme, bobInAcme, callTool } from "./helpers";

describe("the admin-only tool", () => {
  beforeAll(async () => {
    // A minimal copy of the two Better Auth tables the tool reads.
    await env.AUTH_DB.prepare('CREATE TABLE IF NOT EXISTS "user" (id TEXT PRIMARY KEY, name TEXT, email TEXT)').run();
    await env.AUTH_DB.prepare(
      "CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, organizationId TEXT, userId TEXT, role TEXT, createdAt TEXT)",
    ).run();
    await env.AUTH_DB.prepare('INSERT OR REPLACE INTO "user" VALUES (?1, ?2, ?3)').bind("user_admin", "Ada Admin", "ada@acme.test").run();
    await env.AUTH_DB.prepare('INSERT OR REPLACE INTO "user" VALUES (?1, ?2, ?3)').bind("user_bob", "Bob Member", "bob@acme.test").run();
    await env.AUTH_DB.prepare('INSERT OR REPLACE INTO "user" VALUES (?1, ?2, ?3)').bind("user_x", "Other Company", "x@other.test").run();
    await env.AUTH_DB.prepare("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)").bind("m1", "org_acme", "user_admin", "admin", "2026-01-01").run();
    await env.AUTH_DB.prepare("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)").bind("m2", "org_acme", "user_bob", "member", "2026-01-02").run();
    await env.AUTH_DB.prepare("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)").bind("m3", "org_other", "user_x", "owner", "2026-01-03").run();
  });

  it("refuses a member with a clear 403-style error", async () => {
    const reply = await callTool(bobInAcme, "list_company_members", {}, 1);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("403");
    expect(JSON.stringify(reply.result)).not.toContain("ada@acme.test");
  });

  it("lets an admin list only their own company's members", async () => {
    const reply = await callTool(adminInAcme, "list_company_members", {}, 1);
    expect(reply.result.isError).toBeFalsy();
    expect(reply.result.structuredContent.total).toBe(2);
    const text = JSON.stringify(reply.result);
    expect(text).toContain("ada@acme.test");
    expect(text).not.toContain("x@other.test");
  });
});
