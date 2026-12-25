import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handleImportMessage, handleQueue } from "../src/consumer";
import type { ImportMessage } from "../src/import-message";
import worker from "../src/index";
import { callTool, rpc, type Who } from "./helpers";
import { asConnector, asOwner, loadCompany, resetAndMigrate } from "./testdb";

// Bulk imports end to end: the tool, the messages it sends, and the consumer
// writing to a real Postgres as the connector role. The queue itself is
// replaced by a spy, so each test decides when, and how often, a message arrives.

const CUSTOMER = "orders@karachifoods.example";
const PRODUCT = "A4 Paper Ream";
const HEADER = "customer_email,product_name,quantity,order_date,ship_city";
const GOOD = `${CUSTOMER},${PRODUCT},2,2025-03-31,Lahore`;

const sent: ImportMessage[] = [];

async function addMember(userId: string, orgId: string, role: string) {
  await env.AUTH_DB.prepare("INSERT OR REPLACE INTO member VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(`${orgId}:${userId}`, orgId, userId, role, "2026-01-01")
    .run();
}

// A fresh admin per test, so the write limit of one test never touches another.
let people = 0;
async function admin(orgId = "org_acme", role = "admin"): Promise<Who> {
  const who = { userId: `user_importer_${++people}`, orgId, role };
  await addMember(who.userId, orgId, role);
  return who;
}

async function startImport(who: Who, lines: string[]) {
  sent.length = 0;
  const reply = await callTool(who, "bulk_import_orders", { csv: [HEADER, ...lines].join("\n") });
  expect(reply.result.isError, reply.result.content[0].text).toBeFalsy();
  return { importId: reply.result.structuredContent.import_id as string, messages: [...sent] };
}

const status = async (who: Who, import_id?: string) =>
  (await callTool(who, "get_import_status", import_id ? { import_id } : {})).result;

const importedOrders = (importId: string, orgId = "org_acme") =>
  asOwner<{ order_ref: string; ship_city: string; order_date: string; created_by: string }>(
    "select order_ref, ship_city, order_date::text as order_date, created_by from orders where org_id = $1 and order_ref like $2 order by id",
    [orgId, `IMP-${importId}-%`],
    orgId,
  );

const orderLines = async (importId: string, orgId = "org_acme") =>
  (
    await asOwner<{ n: number }>(
      "select count(*)::int as n from order_items i join orders o on o.org_id = i.org_id and o.id = i.order_id where o.org_id = $1 and o.order_ref like $2",
      [orgId, `IMP-${importId}-%`],
      orgId,
    )
  )[0].n;

beforeAll(async () => {
  await resetAndMigrate();
  await loadCompany("org_acme");
  await loadCompany("org_other");
  await env.AUTH_DB.prepare(
    "CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, organizationId TEXT, userId TEXT, role TEXT, createdAt TEXT)",
  ).run();
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) sent.push(structuredClone(m.body as ImportMessage));
    return undefined as never;
  });
}, 180_000);

afterEach(() => {
  sent.length = 0;
});

describe("bulk_import_orders", () => {
  it("queues batches of 50 with the tenant envelope and writes no order itself", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, Array(120).fill(GOOD));
    expect(messages.map((m) => m.rows.length)).toEqual([50, 50, 20]);
    expect(messages.flatMap((m) => m.rows.map((r) => r.n))).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
    for (const m of messages) {
      expect(m.importId).toBe(importId);
      expect(m.envelope).toEqual({ orgId: "org_acme", userId: who.userId, requestId: expect.any(String) });
      expect(Object.keys(m.envelope)).not.toContain("role");
    }
    expect(await importedOrders(importId)).toEqual([]);
    expect((await status(who, importId)).structuredContent).toMatchObject({ state: "queued", finished: false, total_rows: 120 });
  });

  it("is refused for a member, and nothing is queued", async () => {
    const who = await admin("org_acme", "member");
    const reply = await callTool(who, "bulk_import_orders", { csv: `${HEADER}\n${GOOD}` });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("403");
    expect(sent).toEqual([]);
  });

  it("refuses a bad header and queues nothing", async () => {
    const reply = await callTool(await admin(), "bulk_import_orders", { csv: "email,product\nx,y" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("Nothing was imported");
    expect(sent).toEqual([]);
  });

  it("says so when the queue cannot be reached, and the import does not wait forever", async () => {
    const who = await admin();
    vi.mocked(env.ORDER_IMPORTS.sendBatch).mockRejectedValueOnce(new Error("queue down"));
    const reply = await callTool(who, "bulk_import_orders", { csv: `${HEADER}\n${GOOD}` });
    expect(reply.result.isError).toBe(true);
    expect((await status(who)).structuredContent).toMatchObject({ state: "refused", finished: true, rows_done: 0 });
  });

  it("takes no company or user as input, and is declared honestly", async () => {
    const tools = (await rpc(await admin(), "tools/list", {})).result.tools as Array<{
      name: string;
      inputSchema: { properties?: Record<string, unknown> };
      annotations: Record<string, boolean>;
    }>;
    const bulk = tools.find((t) => t.name === "bulk_import_orders")!;
    const check = tools.find((t) => t.name === "get_import_status")!;
    expect(Object.keys(bulk.inputSchema.properties ?? {})).toEqual(["csv"]);
    expect(Object.keys(check.inputSchema.properties ?? {})).toEqual(["import_id"]);
    expect(bulk.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false });
    expect(check.annotations.readOnlyHint).toBe(true);
  });
});

describe("the consumer", () => {
  it("imports good rows and records why each bad row failed", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, [
      GOOD,
      `nobody@nowhere.test,${PRODUCT},1,,`,
      `${CUSTOMER},Flying Carpet,1,,`,
      `${CUSTOMER},${PRODUCT},0,,`,
      `${CUSTOMER},${PRODUCT},1,2025-02-30,`,
      `${CUSTOMER},${PRODUCT}`,
      `not-an-email,${PRODUCT},1,,`,
      `${CUSTOMER.toUpperCase()},${PRODUCT},3,,`,
    ]);
    await handleImportMessage(messages[0]);
    const result = (await status(who, importId)).structuredContent;
    expect(result).toMatchObject({ state: "finished", finished: true, total_rows: 8, rows_done: 2, rows_failed: 6, refused_reason: null });
    expect(result.failures.map((f: { row_number: number }) => f.row_number)).toEqual([2, 3, 4, 5, 6, 7]);
    const why = result.failures.map((f: { reason: string }) => f.reason).join(" | ");
    for (const part of ["No customer", "Unknown product", "quantity", "order_date", "Wrong number", "email address"]) expect(why).toContain(part);
    // the file's own text is never repeated back
    expect(why).not.toContain("Flying Carpet");

    const orders = await importedOrders(importId);
    expect(orders.map((o) => o.order_ref)).toEqual([`IMP-${importId}-1`, `IMP-${importId}-8`]);
    expect(orders[0]).toMatchObject({ ship_city: "Lahore", order_date: "2025-03-31", created_by: who.userId });
    expect(await orderLines(importId)).toBe(2);
  });

  it("writes nothing new when the same message is delivered twice, or twice at once", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, Array(60).fill(GOOD));
    await Promise.all([handleImportMessage(messages[0]), handleImportMessage(messages[0])]);
    await handleImportMessage(messages[1]);
    await handleImportMessage(messages[0]);
    await handleImportMessage(messages[1]);
    expect(await importedOrders(importId)).toHaveLength(60);
    expect(await orderLines(importId)).toBe(60);
    expect((await status(who, importId)).structuredContent).toMatchObject({ rows_done: 60, rows_failed: 0, finished: true });
  });

  it("adds no second order even if the row results were lost", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, [GOOD]);
    await handleImportMessage(messages[0]);
    await asOwner("delete from app.import_rows where org_id = 'org_acme' and import_id = $1", [importId], "org_acme");
    await handleImportMessage(messages[0]);
    expect(await importedOrders(importId)).toHaveLength(1);
    expect(await orderLines(importId)).toBe(1);
  });

  it("cannot write into another company, whatever the message says", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, [GOOD]);
    await addMember(who.userId, "org_other", "admin");
    await handleImportMessage({ ...messages[0], envelope: { ...messages[0].envelope, orgId: "org_other" } });
    expect(await importedOrders(importId, "org_other")).toEqual([]);
    expect(await importedOrders(importId, "org_acme")).toEqual([]);
  });

  it("does not act for a different user than the one who started the import", async () => {
    const who = await admin();
    const other = await admin();
    const { importId, messages } = await startImport(who, [GOOD]);
    await handleImportMessage({ ...messages[0], envelope: { ...messages[0].envelope, userId: other.userId } });
    expect(await importedOrders(importId)).toEqual([]);
  });

  it("refuses the remaining batches once the user is removed mid-import", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, Array(120).fill(GOOD));
    await handleImportMessage(messages[0]);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1").bind(who.userId).run();
    await handleImportMessage(messages[1]);
    // even if they are added back, a stopped import stays stopped
    await addMember(who.userId, "org_acme", "admin");
    await handleImportMessage(messages[2]);
    expect(await importedOrders(importId)).toHaveLength(50);
    const result = (await status(who, importId)).structuredContent;
    expect(result).toMatchObject({ state: "refused", finished: true, rows_done: 50, rows_failed: 70 });
    expect(result.refused_reason).toContain("may no longer import");
    expect(result.failures).toHaveLength(20);
    expect(result.failures_not_shown).toBe(50);
  });

  it("refuses the remaining batches once the user is demoted to member", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, Array(60).fill(GOOD));
    await handleImportMessage(messages[0]);
    await addMember(who.userId, "org_acme", "member");
    await handleImportMessage(messages[1]);
    expect(await importedOrders(importId)).toHaveLength(50);
    expect((await status(who, importId)).structuredContent).toMatchObject({ state: "refused", rows_done: 50, rows_failed: 10 });
  });

  it("lets an owner import", async () => {
    const who = await admin("org_acme", "owner");
    const { importId, messages } = await startImport(who, [GOOD]);
    await handleImportMessage(messages[0]);
    expect(await importedOrders(importId)).toHaveLength(1);
  });

  it("never imports a row that was already reported as failed", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, [GOOD]);
    await handleImportMessage(messages[0], true);
    // the same message turns up again on the normal queue
    await handleImportMessage(messages[0]);
    expect(await importedOrders(importId)).toEqual([]);
    expect((await status(who, importId)).structuredContent).toMatchObject({ rows_done: 0, rows_failed: 1 });
  });

  it("drops a message with the wrong shape without throwing", async () => {
    await expect(handleImportMessage({ hello: "world" })).resolves.toBeUndefined();
  });

  it("marks only the unfinished rows failed when a message is dead-lettered", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, Array(60).fill(GOOD));
    await handleImportMessage(messages[0]);
    await handleImportMessage(messages[0], true);
    await handleImportMessage(messages[1], true);
    const result = (await status(who, importId)).structuredContent;
    expect(result).toMatchObject({ state: "finished", finished: true, rows_done: 50, rows_failed: 10 });
    expect(result.failures[0].reason).toContain("after several tries");
    expect(await importedOrders(importId)).toHaveLength(50);
  });
});

describe("the queue handler", () => {
  const fake = (queue: string, bodies: unknown[]) => {
    const messages = bodies.map((body) => ({ body, attempts: 1, ack: vi.fn(), retry: vi.fn() }));
    return { batch: { queue, messages } as unknown as MessageBatch<unknown>, messages };
  };

  it("acknowledges what worked and retries only what threw", async () => {
    const { batch, messages } = fake("learn-mcp-step-13-order-imports", ["ok", "boom", "ok"]);
    await handleQueue(batch, async (body) => {
      if (body === "boom") throw new Error("database unreachable");
    });
    expect(messages.map((m) => [m.ack.mock.calls.length, m.retry.mock.calls.length])).toEqual([[1, 0], [0, 1], [1, 0]]);
    expect(messages[1].retry).toHaveBeenCalledWith({ delaySeconds: 30 });
  });

  it("knows which queue is the dead-letter queue", async () => {
    const seen: boolean[] = [];
    const handle = async (_body: unknown, deadLetter?: boolean) => {
      seen.push(Boolean(deadLetter));
    };
    await handleQueue(fake("learn-mcp-step-13-order-imports", [1]).batch, handle);
    await handleQueue(fake("learn-mcp-step-13-order-imports-dlq", [1]).batch, handle);
    expect(seen).toEqual([false, true]);
  });
});

describe("the Worker's queue() handler", () => {
  const deliver = async (queue: string, body: ImportMessage) => {
    const batch = createMessageBatch(queue, [{ id: "m1", timestamp: new Date(), attempts: 1, body }]);
    const ctx = createExecutionContext();
    await worker.queue!(batch, env, ctx);
    return getQueueResult(batch, ctx);
  };

  it("imports a delivered message and acknowledges it", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, [GOOD]);
    const result = await deliver("learn-mcp-step-13-order-imports", messages[0]);
    expect(result.explicitAcks).toEqual(["m1"]);
    expect(await importedOrders(importId)).toHaveLength(1);
  });

  it("marks rows failed when the message arrives on the dead-letter queue", async () => {
    const who = await admin();
    const { importId, messages } = await startImport(who, [GOOD]);
    const result = await deliver("learn-mcp-step-13-order-imports-dlq", messages[0]);
    expect(result.explicitAcks).toEqual(["m1"]);
    expect(await importedOrders(importId)).toEqual([]);
    expect((await status(who, importId)).structuredContent).toMatchObject({ finished: true, rows_failed: 1 });
  });
});

describe("the database itself", () => {
  it("shows a company none of another company's imports", async () => {
    const who = await admin();
    const { importId } = await startImport(who, [GOOD]);
    const seen = await asConnector("org_other", async (db) => (await db.query("select id from app.imports where id = $1", [importId])).rows);
    expect(seen).toEqual([]);
    const none = await asConnector(null, async (db) => (await db.query("select id from app.imports")).rows);
    expect(none).toEqual([]);
    await expect(
      asConnector("org_other", (db) =>
        db.query("insert into app.imports (org_id, id, created_by, total_rows) values ('org_acme', gen_random_uuid(), 'x', 1)"),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("shows a colleague's import to nobody else", async () => {
    const who = await admin();
    const { importId } = await startImport(who, [GOOD]);
    const reply = await status(await admin(), importId);
    expect(reply.isError).toBe(true);
  });
});
