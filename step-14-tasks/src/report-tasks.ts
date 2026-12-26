import { ProtocolError, ProtocolErrorCode, type InputResponses } from "@modelcontextprotocol/server";
import type { CreateTaskParams, DetailedTask, Task, TaskAccess, TaskStore } from "@modelcontextprotocol/server/ext/tasks";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { REPORTS } from "./queries";
import { CONFIRM_EVENT, type ConfirmPayload, REMOVED_WAITING } from "./report-run";
import { describeRun, findRun, NOT_STARTED, progressLine, type Run, startRun, years } from "./report-view";
import { currentRole, type TenantContext } from "./tenant";

// The MCP Tasks face of the report Workflow (step 14). The SDK's TasksExtension
// serves tasks/get, tasks/update and tasks/cancel and calls this store.
//
// The store keeps nothing in memory: the task id is the run id and the Workflow
// instance id, and every answer is read from the database, so any copy of the
// Worker can answer. A store is made for one request and one caller, and every
// method looks only for that person's run in that person's company. A foreign
// task and a missing one look exactly the same.

export const CONFIRM_KEY = "confirm_large_report";
export const POLL_MS = 3_000;

// Who a task belongs to. The SDK's default would use the OAuth client id, which
// many users share, so it is named here from the verified company and user.
export const taskPrincipal = (caller: TenantContext) => JSON.stringify([caller.orgId, caller.userId]);

const answer = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.object({ confirm: z.boolean().optional() }).optional(),
});

const contextShape = z.object({ year: z.number().int(), toYear: z.number().int() });

export class ReportTaskStore implements TaskStore {
  constructor(private readonly caller: TenantContext) {}

  private async mine(taskId: string, access?: TaskAccess) {
    if (access?.principal !== taskPrincipal(this.caller)) return undefined;
    if (!z.uuid().safeParse(taskId).success) return undefined;
    return findRun(this.caller, taskId, this.caller.userId);
  }

  async create({ context }: CreateTaskParams): Promise<Task> {
    const { year, toYear } = contextShape.parse(context);
    const taskId = crypto.randomUUID();
    if (!(await startRun(this.caller, taskId, year, toYear, false))) {
      throw new ProtocolError(ProtocolErrorCode.InternalError, NOT_STARTED);
    }
    const now = new Date().toISOString();
    return { taskId, status: "working", createdAt: now, lastUpdatedAt: now, ttlMs: null, pollIntervalMs: POLL_MS };
  }

  async get(taskId: string, access?: TaskAccess): Promise<DetailedTask | undefined> {
    const run = await this.mine(taskId, access);
    return run && toTask(run);
  }

  async update(taskId: string, inputResponses: InputResponses, access?: TaskAccess): Promise<boolean> {
    const run = await this.mine(taskId, access);
    if (!run) return false;
    // A late or repeated answer changes nothing.
    if (run.state !== "awaiting_confirmation" || !Object.hasOwn(inputResponses, CONFIRM_KEY)) return true;
    const parsed = answer.safeParse(inputResponses[CONFIRM_KEY]);
    if (!parsed.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `inputResponses["${CONFIRM_KEY}"] is not a form answer`);

    // Authority at run time: still a member at the moment the answer arrives?
    if ((await currentRole(this.caller.orgId, this.caller.userId)) === null) {
      await this.stop(run.id, REMOVED_WAITING);
      return true;
    }
    const payload: ConfirmPayload = {
      orgId: this.caller.orgId,
      userId: this.caller.userId,
      confirmed: parsed.data.action === "accept" && parsed.data.content?.confirm === true,
    };
    const instance = await env.SALES_REPORT.get(run.id);
    await instance.sendEvent({ type: CONFIRM_EVENT, payload });
    return true;
  }

  async cancel(taskId: string, access?: TaskAccess): Promise<boolean> {
    const run = await this.mine(taskId, access);
    if (!run) return false;
    // Cancelling a finished task is allowed and does nothing.
    if (toTask(run).status === "working" || toTask(run).status === "input_required") {
      await this.stop(run.id, "Cancelled by the user.");
    }
    return true;
  }

  // The row first: every later write names the states it may change, so nothing
  // can be saved or published after this. Then the Workflow run is ended.
  private async stop(runId: string, reason: string) {
    await forTenant(this.caller, (db) => db.query(REPORTS.end, [this.caller.orgId, runId, "cancelled", reason]), { write: true });
    try {
      await (await env.SALES_REPORT.get(runId)).terminate();
    } catch (error) {
      console.error("could not terminate the report run:", error instanceof Error ? error.message : String(error));
    }
  }
}

// The run's state as a task. A task is finished once the report is built:
// approving and publishing it stays with approve_report.
export function toTask(run: Run): DetailedTask {
  const base = {
    taskId: run.id,
    createdAt: run.created_at.toISOString(),
    lastUpdatedAt: run.updated_at.toISOString(),
    ttlMs: null,
    pollIntervalMs: POLL_MS,
  };
  if (run.summary) return { ...base, status: "completed", statusMessage: `Report built: ${run.state}.`, result: describeRun(run) };
  if (run.state === "building") return { ...base, status: "working", statusMessage: progressLine(run) };
  if (run.state === "awaiting_confirmation") {
    const size = `This report covers ${years(run)}: ${run.order_count} orders, more than one year. Build it?`;
    return {
      ...base,
      status: "input_required",
      statusMessage: size,
      inputRequests: {
        [CONFIRM_KEY]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: size,
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "boolean", title: "Yes, build this large report" } },
              required: ["confirm"],
            },
          },
        },
      },
    };
  }
  if (run.state === "failed") {
    const message = run.reason ?? "The report failed.";
    return { ...base, status: "failed", statusMessage: message, error: { code: ProtocolErrorCode.InternalError, message } };
  }
  return { ...base, status: "cancelled", statusMessage: run.reason ?? "Cancelled." };
}
