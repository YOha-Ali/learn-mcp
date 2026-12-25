import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { limited } from "./limits";
import { REPORTS } from "./queries";
import type { Summary } from "./report-math";
import { APPROVAL_EVENT, type ApprovalPayload, type ReportParams } from "./report-run";
import { ok, reply, unavailable } from "./replies";
import { tenantEnvelope, type TenantContext } from "./tenant";

// The three tools that drive the report Workflow (step 13). A run belongs to a
// company: a member sees the runs they started, an admin sees the company's.

const NOT_STARTED = "The report could not be started. Try again in a moment.";
const NOT_FOUND = "No such report run that you can see in this company.";

type Run = {
  id: string;
  created_by: string;
  year: number;
  state: string;
  step: string;
  reason: string | null;
  summary: Summary | null;
  approved_by: string | null;
};

const row = z.object({ label: z.string(), orders: z.number(), units: z.number(), revenue: z.number() });
const statusShape = z.object({
  run_id: z.string(),
  year: z.number().int(),
  state: z.enum(["building", "awaiting_approval", "published", "refused", "expired", "failed"]),
  current_step: z.string(),
  finished: z.boolean(),
  error: z.string().nullable(),
  report: z
    .object({
      year: z.number().int(),
      orders: z.number(),
      units: z.number(),
      revenue: z.number(),
      by_month: z.array(row),
      top_products: z.array(row),
      top_customers: z.array(row),
    })
    .nullable(),
});

const lines = (title: string, rows: Summary["by_month"]) => [title, ...rows.map((r) => `${r.label} | ${r.orders} orders | ${r.revenue}`)];

export function registerReportTools(server: McpServer, caller: TenantContext) {
  server.registerTool(
    "start_sales_report",
    {
      annotations: { title: "Start a yearly sales report", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      outputSchema: z.object({ run_id: z.string(), year: z.number().int() }),
      description:
        "Start building the sales report for one calendar year (totals by month, product and customer). It runs in the background and returns a run_id straight away: call get_report_status to follow it. When built, the report waits for a company admin or owner to approve it before it is published. Do not call this again to check progress, because that starts another report.",
      inputSchema: z.object({ year: z.number().int().min(2000).max(2100).describe("The calendar year, for example 2025") }),
    },
    limited(caller, async ({ year }) => {
      const runId = crypto.randomUUID();
      try {
        await forTenant(caller, (db) => db.query(REPORTS.create, [caller.orgId, runId, caller.userId, year]), { write: true });
      } catch (error) {
        return unavailable(error);
      }
      try {
        const params: ReportParams = { envelope: tenantEnvelope(caller), year };
        await env.SALES_REPORT.create({ id: runId, params });
      } catch (error) {
        console.error("could not start the report:", error instanceof Error ? error.message : String(error));
        await forTenant(caller, (db) => db.query(REPORTS.end, [caller.orgId, runId, "failed", NOT_STARTED]), { write: true }).catch(
          () => undefined,
        );
        return reply(NOT_STARTED, true);
      }
      return ok(`Started the ${year} sales report as run ${runId}. Call get_report_status with this run_id to follow it.`, {
        run_id: runId,
        year,
      });
    }),
  );

  // The run, only if this person may see it.
  const find = async (runId: string | null) => {
    const owner = caller.isAdmin ? null : caller.userId;
    return (await forTenant(caller, (db) => db.query(REPORTS.find, [caller.orgId, owner, runId]))).rows[0] as Run | undefined;
  };

  server.registerTool(
    "get_report_status",
    {
      annotations: { title: "Check a sales report", readOnlyHint: true, openWorldHint: false },
      outputSchema: statusShape,
      description:
        "Show where a yearly sales report run is: its current step, any error, and the report itself once it is built. state 'awaiting_approval' means it is built but not published until an admin calls approve_report. Members see the runs they started; admins and owners see the company's. Leave out run_id for the newest. If it is still building, wait a few seconds before asking again.",
      inputSchema: z.object({ run_id: z.uuid().optional().describe("The id start_sales_report returned") }),
    },
    async ({ run_id }) => {
      try {
        const run = await find(run_id ?? null);
        if (!run) return reply(NOT_FOUND, true);
        let { state, reason } = run;
        // The instance may have died without being able to record why.
        if (state === "building" || state === "awaiting_approval") {
          const instance = await env.SALES_REPORT.get(run.id)
            .then((i) => i.status())
            .catch(() => undefined);
          if (instance?.status === "errored" || instance?.status === "terminated") {
            state = "failed";
            reason = "The Workflow stopped before it finished. Start a new report.";
          }
        }
        const finished = state !== "building" && state !== "awaiting_approval";
        const report = run.summary;
        const text = [
          `Report ${run.id} for ${run.year}: ${state} (step: ${run.step}).`,
          ...(reason ? [reason] : []),
          ...(state === "awaiting_approval" ? ["Waiting for an admin or owner to approve it with approve_report."] : []),
          ...(report
            ? [
                `Orders ${report.orders}, units ${report.units}, revenue ${report.revenue}.`,
                ...lines("By month:", report.by_month),
                ...lines("Top products:", report.top_products),
                ...lines("Top customers:", report.top_customers),
              ]
            : []),
        ];
        return ok(text.join("\n"), {
          run_id: run.id,
          year: run.year,
          state,
          current_step: run.step,
          finished,
          error: reason,
          report,
        });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "approve_report",
    {
      annotations: { title: "Approve and publish a sales report", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      outputSchema: z.object({ run_id: z.string(), approval_sent: z.boolean() }),
      description:
        "Approve a built sales report so it is published. Only company admins and owners may use this, and only when the user asks to approve it: show them the report from get_report_status first. It sends the approval to the waiting run; call get_report_status afterwards to confirm it was published.",
      inputSchema: z.object({ run_id: z.uuid().describe("The run to approve") }),
    },
    limited(caller, async ({ run_id }) => {
      if (!caller.isAdmin) return reply("403: only company admins and owners can approve a report.", true);
      try {
        const run = await find(run_id);
        if (!run) return reply(NOT_FOUND, true);
        if (run.state === "published") return ok("This report is already published.", { run_id: run.id, approval_sent: false });
        if (run.state !== "awaiting_approval") {
          return reply(`This report cannot be approved: it is ${run.state}. Only a report that is awaiting_approval can be.`, true);
        }
        const payload: ApprovalPayload = { orgId: caller.orgId, approverId: caller.userId };
        const instance = await env.SALES_REPORT.get(run.id);
        await instance.sendEvent({ type: APPROVAL_EVENT, payload });
        return ok("Approval sent. Call get_report_status in a few seconds to confirm it was published.", {
          run_id: run.id,
          approval_sent: true,
        });
      } catch (error) {
        return unavailable(error);
      }
    }),
  );
}
