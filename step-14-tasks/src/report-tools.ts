import { type McpServer, ProtocolError, type ServerContext } from "@modelcontextprotocol/server";
import { declaresTasksExtension, type TasksExtension } from "@modelcontextprotocol/server/ext/tasks";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { limited } from "./limits";
import { REPORTS } from "./queries";
import { APPROVAL_EVENT, type ApprovalPayload } from "./report-run";
import { describeRun, findRun, NOT_STARTED, startRun, statusShape } from "./report-view";
import { ok, reply, unavailable } from "./replies";
import type { TenantContext } from "./tenant";
import { WIDGET_URIS } from "./widgets";

// The report tools. generate_sales_report is the task-based one (step 14); the
// three step 13 tools stay for clients without Tasks. A run belongs to a
// company: a member sees the runs they started, an admin sees the company's.

const year = z.number().int().min(2000).max(2100);

// The client capabilities travel with every 2026-07-28 request. An empty
// elicitation object means form mode.
function canShowForm(ctx: ServerContext) {
  const meta = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const elicitation = (meta?.["io.modelcontextprotocol/clientCapabilities"] as { elicitation?: Record<string, unknown> } | undefined)
    ?.elicitation;
  return !!elicitation && (Object.keys(elicitation).length === 0 || "form" in elicitation);
}

const NOT_FOUND = "No such report run that you can see in this company.";

export function registerReportTools(server: McpServer, caller: TenantContext, tasks: TasksExtension) {
  server.registerTool(
    "generate_sales_report",
    {
      annotations: { title: "Generate a sales report", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGET_URIS.taskStatus }, "ui/resourceUri": WIDGET_URIS.taskStatus },
      description:
        "Build the sales report for a calendar year, or several years (totals by month, product and customer). Use this whenever the user asks for a yearly or multi-year report. It runs in the background: a client with MCP Tasks tracks it itself, otherwise follow the returned run_id with get_report_status. A report over more than one year must be confirmed by the user first. Do not call it again to check progress, because that starts another report.",
      inputSchema: z.object({
        from_year: year.describe("The first calendar year, for example 2025"),
        to_year: year.optional().describe("The last calendar year. Leave out for a single year"),
        confirm: z
          .boolean()
          .optional()
          .describe("Only after the user has agreed to a report over more than one year, when this tool asked you to"),
      }),
    },
    limited(caller, async ({ from_year, to_year, confirm }, ctx: ServerContext) => {
      const toYear = to_year ?? from_year;
      if (toYear < from_year) return reply("to_year must not be before from_year.", true);
      try {
        const long = toYear > from_year;
        // A task can ask the user itself, but only if the client can show a form.
        if (declaresTasksExtension(ctx) && (!long || canShowForm(ctx))) {
          return await tasks.create(ctx, { context: { year: from_year, toYear } });
        }
        if (long && confirm !== true) {
          const [first, until] = [`${from_year}-01-01`, `${toYear + 1}-01-01`];
          const size = (await forTenant(caller, (db) => db.query(REPORTS.count, [caller.orgId, first, until]))).rows[0] as { orders: number };
          return reply(
            `Nothing was started. This report covers ${from_year} to ${toYear}: ${size.orders} orders, more than one year. Ask the user to confirm, and only if they agree call generate_sales_report again with confirm: true.`,
            true,
          );
        }
        const runId = crypto.randomUUID();
        if (!(await startRun(caller, runId, from_year, toYear, confirm === true))) return reply(NOT_STARTED, true);
        return ok(`Started the sales report as run ${runId}. Call get_report_status with this run_id to follow it.`, {
          run_id: runId,
          year: from_year,
          to_year: toYear,
        });
      } catch (error) {
        if (error instanceof ProtocolError) return reply(error.message, true);
        return unavailable(error);
      }
    }),
  );

  server.registerTool(
    "start_sales_report",
    {
      annotations: { title: "Start a yearly sales report", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      outputSchema: z.object({ run_id: z.string(), year: z.number().int() }),
      description:
        "Start building the sales report for one calendar year (totals by month, product and customer). It runs in the background and returns a run_id straight away: call get_report_status to follow it. When built, the report waits for a company admin or owner to approve it before it is published. Do not call this again to check progress, because that starts another report.",
      inputSchema: z.object({ year: year.describe("The calendar year, for example 2025") }),
    },
    limited(caller, async ({ year }) => {
      const runId = crypto.randomUUID();
      try {
        if (!(await startRun(caller, runId, year, year, false))) return reply(NOT_STARTED, true);
      } catch (error) {
        return unavailable(error);
      }
      return ok(`Started the ${year} sales report as run ${runId}. Call get_report_status with this run_id to follow it.`, {
        run_id: runId,
        year,
      });
    }),
  );

  // The run, only if this person may see it.
  const find = (runId: string | null) => findRun(caller, runId, caller.isAdmin ? null : caller.userId);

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
        return describeRun(run);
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
