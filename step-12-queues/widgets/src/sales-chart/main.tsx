import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import type { GroupBy, SummaryInput, SummaryOutput, SummaryRow } from "../shared/types";
import { callTool, useWidget } from "../shared/useWidget";
import { ErrorNote, money, Shell } from "../shared/ui";

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "month", label: "By month" },
  { id: "product", label: "By product" },
  { id: "customer", label: "By customer" },
];

// The sales chart for get_sales_summary: one bar per row, with the numbers
// written out beside it, so no meaning depends on colour or on seeing the bar.
// It is an ordinary table underneath, so a screen reader and the keyboard work.
function SalesChart() {
  const { app, error, input, result, context } = useWidget<SummaryInput, SummaryOutput>("sales-chart");
  const [groupBy, setGroupBy] = useState<GroupBy>("month");
  const [rows, setRows] = useState<SummaryRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!result?.data) return;
    setGroupBy(result.data.group_by);
    setRows(result.data.rows);
    setProblem(null);
  }, [result]);

  // Switching the grouping asks the server again, through the host.
  async function regroup(next: GroupBy) {
    if (!app || busy || next === groupBy) return;
    setBusy(true);
    setProblem(null);
    const outcome = await callTool<SummaryOutput>(app, "get_sales_summary", {
      group_by: next,
      ...(input?.from ? { from: input.from } : {}),
      ...(input?.to ? { to: input.to } : {}),
      limit: input?.limit ?? 12,
    });
    setBusy(false);
    if (!outcome.ok) return setProblem(outcome.message);
    setGroupBy(outcome.data.group_by);
    setRows(outcome.data.rows);
  }

  const max = Math.max(0, ...rows.map((r) => r.revenue));
  const total = rows.reduce((sum, r) => sum + r.revenue, 0);
  const range = [input?.from && `from ${input.from}`, input?.to && `to ${input.to}`].filter(Boolean).join(" ");

  return (
    <Shell context={context}>
      <h1>Sales</h1>
      {error ? (
        <ErrorNote>This screen could not connect to the chat: {error.message}</ErrorNote>
      ) : !result ? (
        <p className="muted" role="status">Loading the chart…</p>
      ) : result.isError || !result.data ? (
        <ErrorNote>{result.text || "The sales summary could not be loaded."}</ErrorNote>
      ) : (
        <>
          <div className="row" role="group" aria-label="Group the totals">
            {GROUPS.map((g) => (
              <button key={g.id} type="button" aria-pressed={groupBy === g.id} disabled={busy} onClick={() => regroup(g.id)}>
                {g.label}
              </button>
            ))}
          </div>
          {rows.length === 0 ? (
            <p className="msg" role="status">No sales in that range.</p>
          ) : (
            <>
              <p className="sub" role="status">
                Revenue {money(total)} across {rows.length} {groupBy}
                {rows.length === 1 ? "" : "s"}
                {range ? ` · ${range}` : ""}
              </p>
              <div className="scroll" role="region" aria-label="Sales chart" tabIndex={0}>
                <table>
                  <caption className="sr-only">Revenue, orders and units {GROUPS.find((g) => g.id === groupBy)?.label.toLowerCase()}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{groupBy === "month" ? "Month" : groupBy === "product" ? "Product" : "Customer"}</th>
                      <th scope="col">Revenue</th>
                      <th scope="col" className="num">Orders</th>
                      <th scope="col" className="num">Units</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.label}>
                        <th scope="row">{r.label}</th>
                        <td style={{ minWidth: 190 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <div aria-hidden="true" style={{ flex: 1, background: "var(--w-bg-alt)", borderRadius: 4, height: 12 }}>
                              <div style={{ width: `${max > 0 ? (r.revenue / max) * 100 : 0}%`, height: "100%", background: "var(--w-accent)", borderRadius: 4 }} />
                            </div>
                            <span className="num" style={{ minWidth: 78 }}>{money(r.revenue)}</span>
                          </div>
                        </td>
                        <td className="num">{r.orders}</td>
                        <td className="num">{r.units}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {problem && <ErrorNote>{problem}</ErrorNote>}
        </>
      )}
    </Shell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
