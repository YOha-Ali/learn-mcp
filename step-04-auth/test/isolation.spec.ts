import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  adminInAcme,
  aliceInAcme,
  aliceInOther,
  bobInAcme,
  callTool,
  rpc,
  rpcRaw,
} from "./helpers";

type ListedResource = { uri: string };

describe("one person cannot reach another person's notes", () => {
  let aliceNoteId = "";

  beforeAll(async () => {
    const created = await callTool(aliceInAcme, "create_note", { account: "Secret Co", text: "alice only" }, 1);
    aliceNoteId = created.result.structuredContent.id;
  });

  it("another user in the same company does not see the note in list_notes", async () => {
    const listed = await callTool(bobInAcme, "list_notes", {}, 1);
    expect(listed.result.structuredContent.total).toBe(0);
  });

  it("another user cannot read the note by its id (tool)", async () => {
    const reply = await callTool(bobInAcme, "get_note", { id: aliceNoteId }, 1);
    expect(reply.result.isError).toBe(true);
    expect(JSON.stringify(reply.result)).not.toContain("alice only");
  });

  it("another user cannot read the note by its URI (resource)", async () => {
    const read = await rpcRaw(bobInAcme, "resources/read", { uri: `note://${aliceNoteId}` }, 1);
    expect(read.error).toBeDefined();
    expect(JSON.stringify(read)).not.toContain("alice only");
  });

  it("another user's resource list does not include the note", async () => {
    const listed = await rpc(bobInAcme, "resources/list", {}, 1);
    const uris = (listed.result.resources as ListedResource[]).map((r) => r.uri);
    expect(uris).not.toContain(`note://${aliceNoteId}`);
  });

  it("another user cannot delete the note, and it survives", async () => {
    const reply = await callTool(bobInAcme, "delete_note", { id: aliceNoteId }, 1);
    expect(reply.result.isError).toBe(true);
    const still = await callTool(aliceInAcme, "get_note", { id: aliceNoteId }, 2);
    expect(still.result.structuredContent.text).toBe("alice only");
  });

  it("the same user in a different company does not see the note", async () => {
    const listed = await callTool(aliceInOther, "list_notes", {}, 1);
    expect(listed.result.structuredContent.total).toBe(0);
    const reply = await callTool(aliceInOther, "get_note", { id: aliceNoteId }, 2);
    expect(reply.result.isError).toBe(true);
  });
});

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
