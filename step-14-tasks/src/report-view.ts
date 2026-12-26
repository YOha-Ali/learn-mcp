import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { REPORTS } from "./queries";
import type { Summary } from "./report-math";
import { PAGE_SIZE, type ReportParams } from "./report-run";
import { tenantEnvelope, type TenantContext } from "./tenant";

// What the plain tools and the task methods share: starting a run, reading one
// and putting it into words. One place, so the two faces never disagree.

export const NOT_STARTED = "The report could not be started. Try again in a moment.";

export type Run = {
  id: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  year: number;
  to_year: number;
  state: string;
  step: string;
  reason: string | null;
  summary: Summary | null;
  approved_by: string | null;
  order_count: number | null;
  pages_done: number;
};

const row = z.object({ label: z.string(), orders: z.number(), units: z.number(), revenue: z.number() });

export const statusShape = z.object({
  run_id: z.string(),
  year: z.number().int(),
  to_year: z.number().int(),
  state: z.enum(["building", "awaiting_confirmation", "awaiting_approval", "published", "refused", "expired", "failed", "cancelled"]),
  current_step: z.string(),
  finished: z.boolean(),
  error: z.string().nullable(),
  order_count: z.number().int().nullable(),
  pages_done: z.number().int(),
  pages_total: z.number().int().nullable(),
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

export const years = (run: Pick<Run, "year" | "to_year">) => (run.to_year > run.year ? `${run.year} to ${run.to_year}` : `${run.year}`);
const pagesTotal = (run: Run) => (run.order_count === null ? null : Math.max(1, Math.ceil(run.order_count / PAGE_SIZE)));

// Records the run, then starts its Workflow under the same id. Throws a database
// error as it is; returns false if the Workflow could not be started.
export async function startRun(caller: TenantContext, runId: string, year: number, toYear: number, confirmed: boolean) {
  await forTenant(caller, (db) => db.query(REPORTS.create, [caller.orgId, runId, caller.userId, year, toYear]), { write: true });
  try {
    const params: ReportParams = { envelope: tenantEnvelope(caller), year, toYear, confirmed };
    await env.SALES_REPORT.create({ id: runId, params });
    return true;
  } catch (error) {
    console.error("could not start the report:", error instanceof Error ? error.message : String(error));
    await forTenant(caller, (db) => db.query(REPORTS.end, [caller.orgId, runId, "failed", NOT_STARTED]), { write: true }).catch(
      () => undefined,
    );
    return false;
  }
}

// The run, only if this person may see it. owner null means any member's run.
export async function findRun(caller: TenantContext, runId: string | null, owner: string | null) {
  const run = (await forTenant(caller, (db) => db.query(REPORTS.find, [caller.orgId, owner, runId]))).rows[0] as Run | undefined;
  if (!run) return undefined;
  // The instance may have died without being able to record why.
  if (["building", "awaiting_confirmation", "awaiting_approval"].includes(run.state)) {
    const instance = await env.SALES_REPORT.get(run.id)
      .then((i) => i.status())
      .catch(() => undefined);
    if (instance?.status === "errored" || instance?.status === "terminated") {
      return { ...run, state: "failed", reason: "The Workflow stopped before it finished. Start a new report." };
    }
  }
  return run;
}

const lines = (title: string, rows: Summary["by_month"]) => [title, ...rows.map((r) => `${r.label} | ${r.orders} orders | ${r.revenue}`)];

// The run as a tool result: a text summary and the structured content.
export function describeRun(run: Run) {
  const { state, reason, summary: report } = run;
  const finished = !["building", "awaiting_confirmation", "awaiting_approval"].includes(state);
  const total = pagesTotal(run);
  const text = [
    `Report ${run.id} for ${years(run)}: ${state} (step: ${run.step}).`,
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
  return {
    content: [{ type: "text" as const, text: text.join("\n") }],
    structuredContent: {
      run_id: run.id,
      year: run.year,
      to_year: run.to_year,
      state,
      current_step: run.step,
      finished,
      error: reason,
      order_count: run.order_count,
      pages_done: report && total !== null ? total : run.pages_done,
      pages_total: total,
      report,
    },
  };
}

// The line a client shows while the task runs.
export function progressLine(run: Run) {
  const total = pagesTotal(run);
  if (run.step.startsWith("reading orders") && total !== null) {
    return `Reading orders: page ${Math.min(run.pages_done + 1, total)} of ${total} (${run.order_count} orders).`;
  }
  return `Report for ${years(run)}: ${run.step}.`;
}
