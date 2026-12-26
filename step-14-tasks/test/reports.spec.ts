import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTotals, emptyTotals, summarize, totalsOf } from "../src/report-math";
import { APPROVAL_EVENT, type ReportParams, runSalesReport, type Steps } from "../src/report-run";
import { callTool, rpc, type Who } from "./helpers";
import { asConnector, asOwner, loadCompany, resetAndMigrate } from "./testdb";

// The yearly sales report: the tools, the steps (driven by a small fake of
// WorkflowStep, so a test can fail a step or change a role between two steps)
// and, at the end, the real Workflow engine.

let people = 0;
async function setRole(userId: string, orgId: string, role: string | null) {
  await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(orgId, userId).run();
  if (role) {
    await env.AUTH_DB.prepare("INSERT INTO member VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(`${orgId}:${userId}`, orgId, userId, role, "2026-01-01")
      .run();
  }
}
async function person(role = "admin", orgId = "org_acme"): Promise<Who> {
  const who = { userId: `user_report_${++people}`, orgId, role };
  await setRole(who.userId, orgId, role);
  return who;
}

const created: Array<{ id: string; params: ReportParams }> = [];
const events: Array<{ id: string; type: string; payload: unknown }> = [];

function fakeWorkflow() {
  vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async (options) => {
    created.push({ id: options!.id!, params: options!.params as ReportParams });
    return undefined as never;
  });
  vi.spyOn(env.SALES_REPORT, "get").mockImplementation(
    async (id) =>
      ({
        status: async () => ({ status: "running" }),
        sendEvent: async (e: { type: string; payload: unknown }) => void events.push({ id, ...e }),
      }) as never,
  );
}

async function start(who: Who, year = 2025) {
  const reply = await callTool(who, "start_sales_report", { year });
  expect(reply.result.isError, reply.result.content[0].text).toBeFalsy();
  return created.at(-1)!;
}

type Options = {
  approval?: { orgId: string; approverId: string } | "timeout";
  beforeStep?: (name: string) => Promise<void>;
  // runs each step's callback twice, as a retry after a lost result would
  twice?: boolean;
  failOnce?: string;
  alwaysFail?: string;
};

function fakeStep(options: Options) {
  const names: string[] = [];
  const step: Steps = {
    async do(name, _config, callback) {
      names.push(name);
      await options.beforeStep?.(name);
      if (name === options.alwaysFail) throw new Error("step failed");
      if (name === options.failOnce) {
        options.failOnce = undefined;
        await callback(); // the work happened, but the result was lost
      }
      if (options.twice) await callback();
      return callback();
    },
    async waitForEvent() {
      names.push("wait");
      await options.beforeStep?.("wait");
      if (!options.approval || options.approval === "timeout") throw new Error("timed out");
      return { payload: options.approval as never };
    },
  };
  return { step, names };
}

const run = (run: { id: string; params: ReportParams }, options: Options) => {
  const fake = fakeStep(options);
  return { names: fake.names, done: runSalesReport(run.params, run.id, fake.step) };
};

const by = (who: Who) => ({ orgId: who.orgId, approverId: who.userId });
const status = async (who: Who, run_id?: string) => (await callTool(who, "get_report_status", run_id ? { run_id } : {})).result;
const stateOf = async (who: Who, id: string) => (await status(who, id)).structuredContent.state;

beforeAll(async () => {
  await resetAndMigrate();
  await loadCompany("org_acme");
  await loadCompany("org_other");
  await env.AUTH_DB.prepare(
    "CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, organizationId TEXT, userId TEXT, role TEXT, createdAt TEXT)",
  ).run();
}, 180_000);

afterEach(() => {
  vi.restoreAllMocks();
  created.length = 0;
  events.length = 0;
});

describe("adding up", () => {
  const line = (id: number, product: string, quantity: number, price_cents: number) => ({
    id, order_date: "2025-03-01", customer: "constructor", product, quantity, price_cents,
  });

  it("counts an order once however many lines it has, in whole cents", () => {
    const t = addTotals(emptyTotals(), totalsOf([line(1, "A", 1, 10), line(1, "B", 2, 10)]));
    addTotals(t, totalsOf([line(2, "A", 1, 20)]));
    const s = summarize(2025, t);
    expect(s).toMatchObject({ orders: 2, units: 4, revenue: 0.5 });
    expect(s.by_month).toEqual([{ label: "2025-03", orders: 2, units: 4, revenue: 0.5 }]);
    expect(s.top_customers[0]).toMatchObject({ label: "constructor", orders: 2 });
    expect(s.top_products.map((p) => [p.label, p.orders])).toEqual([["A", 2], ["B", 1]]);
  });
});

describe("the report tools and steps", () => {
  it("returns a run id at once, with the tenant envelope and no role", async () => {
    fakeWorkflow();
    const who = await person("member");
    const started = await start(who);
    expect(started.params).toEqual({ year: 2025, toYear: 2025, confirmed: false, envelope: { orgId: "org_acme", userId: who.userId, requestId: expect.any(String) } });
    expect((await status(who, started.id)).structuredContent).toMatchObject({ state: "building", finished: false, report: null });
  });

  it("reads the year in pages, matches the database, waits, then publishes on approval", async () => {
    fakeWorkflow();
    const who = await person();
    const started = await start(who);
    let whileWaiting: unknown;
    const { done, names } = run(started, {
      approval: by(who),
      beforeStep: async (name) => {
        if (name === "wait") whileWaiting = (await status(who, started.id)).structuredContent;
      },
    });
    expect(await done).toEqual({ state: "published" });
    expect(names).toEqual(["check the run", "count the orders", "read orders, page 1", "read orders, page 2", "save the report", "wait", "publish"]);
    expect(whileWaiting).toMatchObject({ state: "awaiting_approval", finished: false });

    const [truth] = await asOwner<{ orders: number; units: number; revenue: number }>(
      "select count(distinct o.id)::int as orders, sum(i.quantity)::int as units, sum(i.quantity * i.unit_price)::float8 as revenue from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.id where o.org_id = 'org_acme' and o.order_date between '2025-01-01' and '2025-12-31'",
      [],
      "org_acme",
    );
    expect(truth.orders).toBeGreaterThan(100);
    const result = (await status(who, started.id)).structuredContent;
    expect(result).toMatchObject({ state: "published", finished: true, error: null });
    expect(result.report.orders).toBe(truth.orders);
    expect(result.report.units).toBe(truth.units);
    expect(result.report.revenue).toBeCloseTo(truth.revenue, 2);
    expect(result.report.by_month.reduce((n: number, m: { orders: number }) => n + m.orders, 0)).toBe(truth.orders);
  });

  it("gives the same report when steps run twice or lose their result", async () => {
    fakeWorkflow();
    const who = await person();
    const plain = await start(who);
    await run(plain, { approval: by(who) }).done;
    const repeated = await start(who);
    expect(await run(repeated, { approval: by(who), twice: true, failOnce: "publish" }).done).toEqual({ state: "published" });
    expect((await status(who, repeated.id)).structuredContent.report).toEqual((await status(who, plain.id)).structuredContent.report);
  });

  it("does not publish when the approver is demoted between approval and publish", async () => {
    fakeWorkflow();
    const starter = await person("member");
    const approver = await person("admin");
    const started = await start(starter);
    const { done } = run(started, {
      approval: by(approver),
      beforeStep: async (name) => {
        if (name === "publish") await setRole(approver.userId, "org_acme", "member");
      },
    });
    expect(await done).toEqual({ state: "refused" });
    const result = (await status(starter, started.id)).structuredContent;
    expect(result.state).toBe("refused");
    expect(result.error).toContain("no longer an admin");
  });

  it("does not publish when the starter is removed while it waits", async () => {
    fakeWorkflow();
    const starter = await person("member");
    const approver = await person("admin");
    const started = await start(starter);
    const { done } = run(started, {
      approval: by(approver),
      beforeStep: async (name) => {
        if (name === "publish") await setRole(starter.userId, "org_acme", null);
      },
    });
    expect(await done).toEqual({ state: "refused" });
    expect((await status(approver, started.id)).structuredContent.error).toContain("no longer a member");
  });

  it("saves nothing when the starter is removed before the report is saved", async () => {
    fakeWorkflow();
    const starter = await person("member");
    const started = await start(starter);
    const { done, names } = run(started, {
      approval: by(await person()),
      beforeStep: async (name) => {
        if (name === "save the report") await setRole(starter.userId, "org_acme", null);
      },
    });
    expect(await done).toEqual({ state: "refused" });
    expect(names).not.toContain("wait");
    const [row] = await asOwner("select summary from app.reports where org_id = 'org_acme' and id = $1", [started.id], "org_acme");
    expect(row.summary).toBeNull();
  });

  it("expires when nobody approves, and cannot be approved afterwards", async () => {
    fakeWorkflow();
    const who = await person();
    const started = await start(who);
    expect(await run(started, { approval: "timeout" }).done).toEqual({ state: "expired" });
    expect(await stateOf(who, started.id)).toBe("expired");
    const reply = await callTool(who, "approve_report", { run_id: started.id });
    expect(reply.result.isError).toBe(true);
    expect(events).toEqual([]);
  });

  it("records a failure when a step runs out of retries", async () => {
    fakeWorkflow();
    const who = await person();
    const started = await start(who);
    await expect(run(started, { alwaysFail: "read orders, page 2" }).done).rejects.toThrow("step failed");
    expect(await stateOf(who, started.id)).toBe("failed");
  });

  it("sends the approval only for an admin, to a run that is waiting", async () => {
    fakeWorkflow();
    const member = await person("member");
    const admin = await person("admin");
    const started = await start(member);
    expect((await callTool(admin, "approve_report", { run_id: started.id })).result.isError).toBe(true); // still building
    await asOwner("update app.reports set state = 'awaiting_approval' where org_id = 'org_acme' and id = $1", [started.id], "org_acme");
    const refused = await callTool(member, "approve_report", { run_id: started.id });
    expect(refused.result.content[0].text).toContain("403");
    expect(events).toEqual([]);
    expect((await callTool(admin, "approve_report", { run_id: started.id })).result.isError).toBeFalsy();
    expect(events).toEqual([{ id: started.id, type: APPROVAL_EVENT, payload: by(admin) }]);
  });

  it("says so when the Workflow cannot be started", async () => {
    vi.spyOn(env.SALES_REPORT, "create").mockRejectedValue(new Error("down"));
    const who = await person();
    expect((await callTool(who, "start_sales_report", { year: 2025 })).result.isError).toBe(true);
    expect((await status(who)).structuredContent).toMatchObject({ state: "failed", finished: true });
  });
});

describe("tenant isolation", () => {
  it("refuses another company's admin both the status and the approval", async () => {
    fakeWorkflow();
    const who = await person();
    const stranger = await person("admin", "org_other");
    const started = await start(who);
    await run(started, {
      approval: by(who),
      beforeStep: async (name) => {
        if (name !== "wait") return;
        expect((await status(stranger, started.id)).isError).toBe(true);
        expect((await callTool(stranger, "approve_report", { run_id: started.id })).result.isError).toBe(true);
      },
    }).done;
    expect(events).toEqual([]);
  });

  it("shows a member only their own runs, and an admin the company's", async () => {
    fakeWorkflow();
    const owner = await person("member");
    const started = await start(owner);
    expect((await status(await person("member"), started.id)).isError).toBe(true);
    expect((await status(await person("admin"), started.id)).isError).toBeFalsy();
  });

  it("does nothing for params that name another company or another starter", async () => {
    fakeWorkflow();
    const who = await person();
    const started = await start(who);
    await setRole(who.userId, "org_other", "admin");
    for (const envelope of [{ ...started.params.envelope, orgId: "org_other" }, { ...started.params.envelope, userId: (await person()).userId }]) {
      expect(await run({ id: started.id, params: { ...started.params, envelope } }, { approval: by(who) }).done).toEqual({ state: "unknown" });
    }
    expect(await stateOf(who, started.id)).toBe("building");
  });

  it("does not accept an approval that names another company", async () => {
    fakeWorkflow();
    const who = await person();
    const stranger = await person("admin", "org_other");
    const started = await start(who);
    expect(await run(started, { approval: by(stranger) }).done).toEqual({ state: "refused" });
    // even with a matching approver id in this company, the company must match
    const again = await start(who);
    expect(await run(again, { approval: { orgId: "org_other", approverId: who.userId } }).done).toEqual({ state: "refused" });
  });

  it("is enforced by the database too", async () => {
    fakeWorkflow();
    const started = await start(await person());
    for (const org of ["org_other", null]) {
      expect(await asConnector(org, async (db) => (await db.query("select 1 from app.reports where id = $1", [started.id])).rows)).toEqual([]);
    }
  });
});

describe("the tool list", () => {
  it("takes no company or user as input, and is declared honestly", async () => {
    const tools = Object.fromEntries(
      ((await rpc(await person(), "tools/list", {})).result.tools as Array<{ name: string; inputSchema: { properties?: object }; annotations: Record<string, boolean> }>).map((t) => [t.name, t]),
    );
    expect(Object.keys(tools.start_sales_report.inputSchema.properties ?? {})).toEqual(["year"]);
    expect(Object.keys(tools.get_report_status.inputSchema.properties ?? {})).toEqual(["run_id"]);
    expect(Object.keys(tools.approve_report.inputSchema.properties ?? {})).toEqual(["run_id"]);
    expect(tools.get_report_status.annotations.readOnlyHint).toBe(true);
    expect(tools.start_sales_report.annotations.readOnlyHint).toBe(false);
  });
});

describe("the real Workflow engine", () => {
  it("runs the steps, retries a failed one, takes the approval and publishes", async () => {
    const who = await person();
    const id = crypto.randomUUID();
    await asOwner("insert into app.reports (org_id, id, created_by, year) values ('org_acme', $1, $2, 2025)", [id, who.userId], "org_acme");
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, id);
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read orders, page 1" }, new Error("database asleep"), 1);
      await m.mockEvent({ type: APPROVAL_EVENT, payload: by(who) });
    });
    await env.SALES_REPORT.create({ id, params: { year: 2025, envelope: { orgId: who.orgId, userId: who.userId, requestId: "r1" } } });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({ state: "published" });
    expect(await stateOf(who, id)).toBe("published");
  });

  it("expires through the engine when the wait times out", async () => {
    const who = await person();
    const id = crypto.randomUUID();
    await asOwner("insert into app.reports (org_id, id, created_by, year) values ('org_acme', $1, $2, 2025)", [id, who.userId], "org_acme");
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, id);
    await instance.modify(async (m) => {
      await m.forceEventTimeout({ name: "wait for approval" });
    });
    await env.SALES_REPORT.create({ id, params: { year: 2025, envelope: { orgId: who.orgId, userId: who.userId, requestId: "r2" } } });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({ state: "expired" });
  });
});
