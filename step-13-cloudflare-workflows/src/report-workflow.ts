import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { type ReportOutcome, type ReportParams, runSalesReport, type Steps } from "./report-run";

// The generate_sales_report Workflow (step 13). Cloudflare runs it, saves each
// finished step and resumes it after a crash or a deploy.
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<ReportOutcome> {
    return runSalesReport(event.payload, event.instanceId, step as unknown as Steps);
  }
}
