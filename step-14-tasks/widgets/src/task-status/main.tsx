import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import type { ReportStatus, SummaryRow } from "../shared/types";
import { callTool, useWidget } from "../shared/useWidget";
import { ErrorNote, money, Shell } from "../shared/ui";

// The screen for generate_sales_report: progress first, then the report. It
// follows the run with get_report_status, a standard tool call through the
// host, so it works whether or not the host supports MCP Tasks.

const WAIT_MS = 3000;

function Rows({ title, rows }: { title: string; rows: SummaryRow[] }) {
  return (
    <div className="scroll" role="region" aria-label={title} tabIndex={0}>
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className="num">Orders</th>
            <th scope="col" className="num">Revenue</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              <td className="num">{r.orders}</td>
              <td className="num">{money(r.revenue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TaskStatus() {
  // The result is either a started run (run_id) or, once a task completed, the
  // whole status. A host may also send only the task handle (taskId).
  const { app, error, result, context } = useWidget<unknown, Partial<ReportStatus> & { taskId?: string }>("task-status");
  const [status, setStatus] = useState<ReportStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const data = result?.data;
  const runId = data?.run_id ?? data?.taskId;

  useEffect(() => {
    if (!app || !runId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function look() {
      const outcome = await callTool<ReportStatus>(app!, "get_report_status", { run_id: runId });
      if (stopped) return;
      if (!outcome.ok) return setProblem(outcome.message);
      setProblem(null);
      setStatus(outcome.data);
      // Nothing changes by itself once the report is built or the run ended.
      if (outcome.data.state === "building" || outcome.data.state === "awaiting_confirmation") timer = setTimeout(look, WAIT_MS);
    }
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [app, runId]);

  const percent = status?.pages_total ? Math.round((status.pages_done / status.pages_total) * 100) : 0;

  return (
    <Shell context={context}>
      <h1>Sales report{status ? ` ${status.year}${status.to_year > status.year ? ` to ${status.to_year}` : ""}` : ""}</h1>
      {error ? (
        <ErrorNote>This screen could not connect to the chat: {error.message}</ErrorNote>
      ) : result && !runId ? (
        <p className="msg" role="status">{result.text}</p>
      ) : !status ? (
        <p className="muted" role="status">Waiting for the report…</p>
      ) : (
        <>
          <p className="sub" role="status">
            {status.state.replace(/_/g, " ")} · {status.current_step}
            {status.order_count !== null ? ` · ${status.order_count} orders` : ""}
          </p>
          {status.state === "building" && (
            <progress value={percent} max={100} aria-label="Report progress" style={{ width: "100%" }}>
              {percent}%
            </progress>
          )}
          {status.error && <ErrorNote>{status.error}</ErrorNote>}
          {status.report && (
            <>
              <p>
                Revenue {money(status.report.revenue)} · {status.report.orders} orders · {status.report.units} units
              </p>
              <Rows title="By month" rows={status.report.by_month} />
              <Rows title="Top products" rows={status.report.top_products} />
              <Rows title="Top customers" rows={status.report.top_customers} />
            </>
          )}
        </>
      )}
      {problem && <ErrorNote>{problem}</ErrorNote>}
    </Shell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
