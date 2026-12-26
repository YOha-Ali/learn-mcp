import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CONFIRM_EVENT, type ReportParams, runSalesReport, type Steps } from "../src/report-run";
import { CONFIRM_KEY } from "../src/report-tasks";
import { callTool, rpcRaw, type Who } from "./helpers";
import { asOwner, loadCompany, resetAndMigrate } from "./testdb";

// Step 14: the report as an MCP task. The Workflow binding is faked here, so a
// test can see what was terminated and can change a role while a run waits.

const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} }, elicitation: { form: {} } };

let people = 0;
async function setRole(userId: string, orgId: string, role: string | null) {
  await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(orgId, userId).run();
  if (role) {
    await env.AUTH_DB.prepare("INSERT INTO member VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(`${orgId}:${userId}`, orgId, userId, role, "2026-01-01")
      .run();
  }
}
async function person(role = "member", orgId = "org_acme"): Promise<Who> {
  const who = { userId: `user_task_${++people}`, orgId, role };
  await setRole(who.userId, orgId, role);
  return who;
}

const created: Array<{ id: string; params: ReportParams }> = [];
const events: Array<{ id: string; type: string; payload: unknown }> = [];
const terminated: string[] = [];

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
        terminate: async () => void terminated.push(id),
      }) as never,
  );
}

const modern = (who: Who, method: string, params: Record<string, unknown>, capabilities: Record<string, unknown> = TASKS) =>
  rpcRaw(who, method, params, 1, "2026-07-28", capabilities);

const generate = (who: Who, args: Record<string, unknown>, capabilities?: Record<string, unknown>) =>
  modern(who, "tools/call", { name: "generate_sales_report", arguments: args }, capabilities);

async function startTask(who: Who, args: Record<string, unknown> = { from_year: 2025 }) {
  const reply = await generate(who, args);
  expect(reply.result?.resultType, JSON.stringify(reply)).toBe("task");
  return { taskId: reply.result.taskId as string, params: created.at(-1)!.params };
}

const getTask = async (who: Who, taskId: string) => (await modern(who, "tasks/get", { taskId })).result;
const confirm = (who: Who, taskId: string, yes: boolean) =>
  modern(who, "tasks/update", { taskId, inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm: yes } } } });

// Runs the report steps. The confirmation wait calls `answer`, which plays the
// client, and then hands the Workflow the event the server sent.
function steps(taskId: string, answer?: () => Promise<void>): { step: Steps; names: string[] } {
  const names: string[] = [];
  const step: Steps = {
    async do(name, _config, callback) {
      names.push(name);
      return callback();
    },
    async waitForEvent(name) {
      if (name === "wait for approval") throw new Error("timed out");
      await answer?.();
      const event = events.find((e) => e.id === taskId && e.type === CONFIRM_EVENT);
      if (!event) throw new Error("timed out");
      return { payload: event.payload as never };
    },
  };
  return { step, names };
}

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
  terminated.length = 0;
});

describe("starting and following a task", () => {
  it("returns a handle at once, then the finished report", async () => {
    fakeWorkflow();
    const who = await person();
    const { taskId, params } = await startTask(who);
    expect(await getTask(who, taskId)).toMatchObject({ status: "working", taskId });
    await runSalesReport(params, taskId, steps(taskId).step);
    const task = await getTask(who, taskId);
    expect(task.status).toBe("completed");
    expect(task.result.structuredContent).toMatchObject({ run_id: taskId, year: 2025 });
    expect(task.result.structuredContent.report.orders).toBeGreaterThan(100);
  });

  it("falls back to a run id for a client without Tasks", async () => {
    fakeWorkflow();
    const reply = await callTool(await person(), "generate_sales_report", { from_year: 2025 });
    expect(reply.result.resultType).not.toBe("task");
    expect(reply.result.structuredContent.run_id).toBe(created[0].id);
  });

  it("asks such a client to confirm a long report before starting it", async () => {
    fakeWorkflow();
    const who = await person();
    const asked = await callTool(who, "generate_sales_report", { from_year: 2024, to_year: 2025 });
    expect(asked.result.isError).toBe(true);
    expect(created).toEqual([]);
    await callTool(who, "generate_sales_report", { from_year: 2024, to_year: 2025, confirm: true });
    expect(created[0].params).toMatchObject({ year: 2024, toYear: 2025, confirmed: true });
  });
});

describe("a report over more than one year", () => {
  const long = { from_year: 2024, to_year: 2025 };

  it("waits in input_required, and goes on when the user confirms", async () => {
    fakeWorkflow();
    const who = await person();
    const { taskId, params } = await startTask(who, long);
    const outcome = await runSalesReport(
      params,
      taskId,
      steps(taskId, async () => {
        const task = await getTask(who, taskId);
        expect(task.status).toBe("input_required");
        expect(task.inputRequests[CONFIRM_KEY].params.message).toContain("orders");
        await confirm(who, taskId, true);
      }).step,
    );
    expect(outcome).toEqual({ state: "expired" }); // built; nobody approved it
    expect((await getTask(who, taskId)).status).toBe("completed");
  });

  it("is cancelled when the user says no", async () => {
    fakeWorkflow();
    const who = await person();
    const { taskId, params } = await startTask(who, long);
    const run = steps(taskId, async () => void (await confirm(who, taskId, false)));
    expect(await runSalesReport(params, taskId, run.step)).toEqual({ state: "cancelled" });
    expect((await getTask(who, taskId)).status).toBe("cancelled");
  });

  it("is cancelled with a reason when the user was removed while it waited", async () => {
    fakeWorkflow();
    const who = await person();
    const { taskId, params } = await startTask(who, long);
    const run = steps(taskId, async () => {
      await confirm(who, taskId, true); // answered while still a member
      await setRole(who.userId, who.orgId, null); // then removed
    });
    expect(await runSalesReport(params, taskId, run.step)).toEqual({ state: "cancelled" });
    const [row] = await asOwner("select state, reason, summary from app.reports where id = $1", [taskId], "org_acme");
    expect(row).toMatchObject({ state: "cancelled", summary: null });
    expect(row.reason).toContain("removed from the company");
    expect(run.names.filter((n) => n.startsWith("read orders"))).toEqual([]);
  });
});

describe("cancelling", () => {
  it("terminates the Workflow run, and nothing is saved afterwards", async () => {
    fakeWorkflow();
    const who = await person();
    const { taskId, params } = await startTask(who);
    expect((await modern(who, "tasks/cancel", { taskId })).error).toBeUndefined();
    expect(terminated).toEqual([taskId]);
    expect((await getTask(who, taskId)).status).toBe("cancelled");
    await runSalesReport(params, taskId, steps(taskId).step);
    const [row] = await asOwner("select state, summary from app.reports where id = $1", [taskId], "org_acme");
    expect(row).toEqual({ state: "cancelled", summary: null });
  });
});

describe("tenant isolation", () => {
  it("answers another company, and another member, as if the task did not exist", async () => {
    fakeWorkflow();
    const owner = await person();
    const { taskId } = await startTask(owner, { from_year: 2024, to_year: 2025 });
    for (const stranger of [await person("admin", "org_other"), await person("member")]) {
      for (const reply of [
        await modern(stranger, "tasks/get", { taskId }),
        await modern(stranger, "tasks/cancel", { taskId }),
        await confirm(stranger, taskId, true),
      ]) {
        expect(reply.error?.code, JSON.stringify(reply)).toBe(-32602);
      }
    }
    expect(terminated).toEqual([]);
    expect(events).toEqual([]);
    expect((await getTask(owner, taskId)).status).not.toBe("cancelled");
  });
});
