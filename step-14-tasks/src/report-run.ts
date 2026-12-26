import type { WorkflowStepConfig } from "cloudflare:workers";
import { forTenant } from "./db";
import { REPORTS } from "./queries";
import { addTotals, emptyTotals, type Line, summarize, type Totals, totalsOf } from "./report-math";
import { currentRole, isAdminRole, lookupPlacement, type Placement, type TenantEnvelope } from "./tenant";

// What the yearly sales report does, step by step (step 13). It is a plain
// function so tests can drive it; src/report-workflow.ts hands it the real
// Workflow step.
//
// Each step.do result is saved. A step that finished is never run again, but a
// step that failed half way IS run again, so every step must be safe to repeat:
//   * a page step only reads,
//   * every write is an UPDATE of this one run that names the state it may
//     change, so doing it twice changes nothing the second time.
//
// Code outside step.do can run again after a restart, so it only adds up
// results that steps already saved.

// toYear is left out for a one-year report. confirmed means a client without
// Tasks already asked the user before starting a long one.
export type ReportParams = { envelope: TenantEnvelope; year: number; toYear?: number; confirmed?: boolean };
export type ConfirmPayload = { orgId: string; userId: string; confirmed: boolean };
export type ApprovalPayload = { orgId: string; approverId: string };
export type ReportOutcome = { state: string };

export const APPROVAL_EVENT = "report-approval";
export const CONFIRM_EVENT = "report-confirmation";
export const APPROVAL_TIMEOUT = "24 hours";
export const PAGE_SIZE = 100;
const MAX_PAGES = 200;

const RETRY: WorkflowStepConfig = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "2 minutes" };

const STARTER_GONE = "Stopped: the person who started this report is no longer a member of the company.";
const APPROVER_GONE = "Not published: the person who approved it is no longer an admin of the company.";
const NO_ANSWER = "Cancelled: nobody confirmed this large report within 24 hours.";
const DECLINED = "Cancelled: the user did not confirm this large report.";
export const REMOVED_WAITING = "Cancelled: the person who started this report was removed from the company while it waited.";
const EXPIRED = "Not published: nobody approved it within 24 hours. Start a new report.";
const FAILED = "The report could not be built after several tries. Start a new one.";
const TOO_BIG = `More than ${MAX_PAGES * PAGE_SIZE} orders in that year, which this report cannot hold.`;

// The part of WorkflowStep the report uses.
export type Steps = {
  do<T>(name: string, config: WorkflowStepConfig, callback: () => Promise<T>): Promise<T>;
  waitForEvent<T>(name: string, options: { type: string; timeout: typeof APPROVAL_TIMEOUT }): Promise<{ payload: T }>;
};

type PageResult = { totals: Totals; next: { date: string; id: number } | null };

export async function runSalesReport(
  params: ReportParams,
  runId: string,
  step: Steps,
  lookup: (orgId: string) => Promise<Placement> = lookupPlacement,
): Promise<ReportOutcome> {
  const { orgId, userId } = params.envelope;
  const { year } = params;
  const toYear = params.toYear ?? year;
  const from = `${year}-01-01`;
  const until = `${toYear + 1}-01-01`;
  const tenant = async () => ({ orgId, ...(await lookup(orgId)) });

  const run = async () => {
    const row = (await forTenant(await tenant(), (db) => db.query(REPORTS.get, [orgId, runId]))).rows[0];
    return row as { created_by: string; state: string } | undefined;
  };
  const end = async (state: "refused" | "expired" | "failed" | "cancelled", reason: string) =>
    void (await forTenant(await tenant(), (db) => db.query(REPORTS.end, [orgId, runId, state, reason]), { write: true }));

  // Row-level security shows only this company's runs, so params naming another
  // company, or another starter, find nothing and nothing is done.
  const first = await step.do("check the run", RETRY, async () => {
    const found = await run();
    if (!found || found.created_by !== userId) return "unknown";
    // Cancelled before it got going: do nothing at all.
    if (found.state !== "building") return found.state;
    if ((await currentRole(orgId, userId)) === null) {
      await end("refused", STARTER_GONE);
      return "refused";
    }
    return "ok";
  });
  if (first !== "ok") return { state: first };

  try {
    await step.do("count the orders", RETRY, async () => {
      const t = await tenant();
      const orders = (await forTenant(t, (db) => db.query(REPORTS.count, [orgId, from, until]))).rows[0] as { orders: number };
      await forTenant(t, (db) => db.query(REPORTS.measured, [orgId, runId, orders.orders]), { write: true });
      return orders.orders;
    });

    // More than one year: stop and ask the person who started it.
    if (toYear > year && !params.confirmed) {
      await step.do("ask for confirmation", RETRY, async () => {
        await forTenant(await tenant(), (db) => db.query(REPORTS.ask, [orgId, runId]), { write: true });
      });
      let answer: ConfirmPayload;
      try {
        answer = (await step.waitForEvent<ConfirmPayload>("wait for confirmation", { type: CONFIRM_EVENT, timeout: APPROVAL_TIMEOUT }))
          .payload;
      } catch {
        await step.do("no answer", RETRY, async () =>
          end("cancelled", (await currentRole(orgId, userId)) === null ? REMOVED_WAITING : NO_ANSWER),
        );
        return { state: "cancelled" };
      }
      const go = await step.do("check the answer", RETRY, async () => {
        // Authority at run time: a day may have passed since the question.
        if ((await currentRole(orgId, userId)) === null) {
          await end("cancelled", REMOVED_WAITING);
          return false;
        }
        if (answer.orgId !== orgId || answer.userId !== userId || answer.confirmed !== true) {
          await end("cancelled", DECLINED);
          return false;
        }
        await forTenant(await tenant(), (db) => db.query(REPORTS.confirmed, [orgId, runId]), { write: true });
        return true;
      });
      if (!go) return { state: "cancelled" };
    }

    const totals = emptyTotals();
    let after: PageResult["next"] = null;
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) {
        await step.do("too many orders", RETRY, () => end("failed", TOO_BIG));
        return { state: "failed" };
      }
      const cursor = after;
      const result: PageResult = await step.do(`read orders, page ${page}`, RETRY, async () => {
        const t = await tenant();
        await forTenant(t, (db) => db.query(REPORTS.step, [orgId, runId, `reading orders, page ${page}`, page - 1]), { write: true });
        const lines = (
          await forTenant(t, (db) =>
            db.query(REPORTS.page, [orgId, from, until, cursor?.date ?? null, cursor?.id ?? null, PAGE_SIZE]),
          )
        ).rows as Line[];
        const orders = new Set(lines.map((l) => l.id)).size;
        const last = lines[lines.length - 1];
        return { totals: totalsOf(lines), next: orders === PAGE_SIZE && last ? { date: last.order_date, id: last.id } : null };
      });
      addTotals(totals, result.totals);
      after = result.next;
      if (!after) break;
    }

    const saved = await step.do("save the report", RETRY, async () => {
      // Authority at run time: the starter may have been removed while it was built.
      if ((await currentRole(orgId, userId)) === null) {
        await end("refused", STARTER_GONE);
        return false;
      }
      await forTenant(
        await tenant(),
        (db) => db.query(REPORTS.save, [orgId, runId, JSON.stringify(summarize(year, totals))]),
        { write: true },
      );
      return true;
    });
    if (!saved) return { state: "refused" };

    // The instance sleeps here, using no CPU, until approve_report sends the event.
    let approval: ApprovalPayload;
    try {
      approval = (await step.waitForEvent<ApprovalPayload>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT }))
        .payload;
    } catch {
      await step.do("expire", RETRY, () => end("expired", EXPIRED));
      return { state: "expired" };
    }

    return await step.do("publish", RETRY, async (): Promise<ReportOutcome> => {
      // Read both roles again NOW: days may have passed since they were checked.
      const approver = approval.orgId === orgId ? await currentRole(orgId, approval.approverId) : null;
      if (approver === null || !isAdminRole(approver)) {
        await end("refused", APPROVER_GONE);
        return { state: "refused" };
      }
      if ((await currentRole(orgId, userId)) === null) {
        await end("refused", STARTER_GONE);
        return { state: "refused" };
      }
      await forTenant(await tenant(), (db) => db.query(REPORTS.publish, [orgId, runId, approval.approverId]), { write: true });
      return { state: "published" };
    });
  } catch (error) {
    // A step used up its retries. Say so on the run, then let the instance fail.
    await step.do("record the failure", RETRY, () => end("failed", FAILED));
    throw error;
  }
}
