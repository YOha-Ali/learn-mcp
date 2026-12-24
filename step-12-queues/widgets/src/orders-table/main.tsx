import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import type { ListOrdersInput, ListOrdersOutput, OrderRow } from "../shared/types";
import { callTool, useWidget } from "../shared/useWidget";
import { ErrorNote, money, Shell } from "../shared/ui";

// The orders table for list_orders. Customer names, cities and references come
// from the database, so they are untrusted: React shows them as text, and this
// file never builds HTML from them.
function OrdersTable() {
  const { app, error, input, result, context } = useWidget<ListOrdersInput, ListOrdersOutput>("orders-table");
  const [rows, setRows] = useState<OrderRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // A new tool result replaces whatever was on screen.
  useEffect(() => {
    if (!result?.data) return;
    setRows(result.data.orders);
    setNext(result.data.next_cursor);
    setProblem(null);
  }, [result]);

  // The next page is a normal tool call through the host. The server finds the
  // company from the token, so the cursor never carries one.
  async function loadMore() {
    if (!app || !next || busy) return;
    setBusy(true);
    setProblem(null);
    const { cursor: _old, ...filters } = input ?? {};
    const outcome = await callTool<ListOrdersOutput>(app, "list_orders", { ...filters, limit: input?.limit ?? 20, cursor: next });
    setBusy(false);
    if (!outcome.ok) return setProblem(outcome.message);
    setRows((previous) => [...previous, ...outcome.data.orders]);
    setNext(outcome.data.next_cursor);
  }

  const filters = [
    input?.from && `from ${input.from}`,
    input?.to && `to ${input.to}`,
    input?.customer && `customer "${input.customer}"`,
    input?.product && `product "${input.product}"`,
  ].filter(Boolean);

  return (
    <Shell context={context}>
      <h1>Orders</h1>
      {error ? (
        <ErrorNote>This screen could not connect to the chat: {error.message}</ErrorNote>
      ) : !result ? (
        <p className="muted" role="status">Loading orders…</p>
      ) : result.isError || !result.data ? (
        <ErrorNote>{result.text || "The orders could not be loaded."}</ErrorNote>
      ) : rows.length === 0 ? (
        <p className="msg" role="status">No orders match.</p>
      ) : (
        <>
          <p className="sub" role="status">
            {rows.length} order{rows.length === 1 ? "" : "s"}, newest first
            {next ? ", more available" : ""}
            {filters.length > 0 ? ` · ${filters.join(", ")}` : ""}
          </p>
          <div className="scroll" role="region" aria-label="Orders table" tabIndex={0}>
            <table>
              <caption className="sr-only">Your company's orders, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Date</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Ship to</th>
                  <th scope="col" className="num">Items</th>
                  <th scope="col" className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id}>
                    <th scope="row">{o.order_ref}</th>
                    <td>{o.order_date}</td>
                    <td>{o.customer}</td>
                    <td>{o.ship_city ?? "—"}</td>
                    <td className="num">{o.items}</td>
                    <td className="num">{money(o.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            {next && (
              <button type="button" onClick={loadMore} disabled={busy}>
                {busy ? "Loading…" : "Next page"}
              </button>
            )}
          </div>
          {problem && <ErrorNote>{problem}</ErrorNote>}
        </>
      )}
    </Shell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
