import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import type { CreateOrderOutput, FormInput, FormOptionsOutput } from "../shared/types";
import { callTool, useWidget } from "../shared/useWidget";
import { ErrorNote, money, Shell } from "../shared/ui";

type Line = { key: number; product: string; quantity: string };
const MAX_LINES = 20;

// The order form. The tool that opens it (open_order_form) sends the company's
// customers and products. Pressing the button calls create_order through the
// host. The server checks the company, the customer and every product again and
// prices each line itself, so nothing here is trusted: it only saves typing.
function OrderForm() {
  const { app, error, input, result, context } = useWidget<FormInput, FormOptionsOutput>("order-form");
  const nextKey = useRef(2);
  const [customer, setCustomer] = useState("");
  const [date, setDate] = useState("");
  const [city, setCity] = useState("");
  const [lines, setLines] = useState<Line[]>([{ key: 1, product: "", quantity: "1" }]);
  const [status, setStatus] = useState<"idle" | "submitting" | "done">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateOrderOutput | null>(null);

  const options = result?.data ?? null;

  // Pre-select the customer the model named, but only if that customer exists.
  useEffect(() => {
    const wanted = input?.customer_email?.trim().toLowerCase();
    if (options && wanted && options.customers.some((c) => c.email === wanted)) setCustomer(wanted);
  }, [options, input]);

  const priceOf = useMemo(() => new Map((options?.products ?? []).map((p) => [p.name, p.list_price])), [options]);
  const chosen = new Set(lines.map((l) => l.product).filter(Boolean));
  const estimate = lines.reduce((sum, l) => {
    const qty = Number(l.quantity);
    return sum + (priceOf.has(l.product) && Number.isInteger(qty) && qty > 0 ? (priceOf.get(l.product) ?? 0) * qty : 0);
  }, 0);

  const update = (key: number, patch: Partial<Line>) =>
    setLines((previous) => previous.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  // The same rules the server applies, so most mistakes are caught before the call.
  function check(): string | null {
    if (!customer) return "Choose a customer.";
    for (const [n, l] of lines.entries()) {
      const qty = Number(l.quantity);
      if (!l.product) return `Line ${n + 1}: choose a product.`;
      if (!Number.isInteger(qty) || qty < 1 || qty > 1000) return `Line ${n + 1}: the quantity must be a whole number from 1 to 1000.`;
    }
    return null;
  }

  // Not a <form> submit: a host's sandbox may lack "allow-forms", and then the
  // browser blocks a submit button before any code runs. A plain click handler
  // always works, and Enter in a field is handled below.
  async function submit() {
    // One click, one order: create_order makes a NEW order on every call.
    if (!app || status !== "idle") return;
    const mistake = check();
    if (mistake) return setProblem(mistake);
    setProblem(null);
    setStatus("submitting");
    const outcome = await callTool<CreateOrderOutput>(app, "create_order", {
      customer_email: customer,
      items: lines.map((l) => ({ product_name: l.product, quantity: Number(l.quantity) })),
      ...(date ? { order_date: date } : {}),
      ...(city.trim() ? { ship_city: city.trim() } : {}),
    });
    if (!outcome.ok) {
      setStatus("idle");
      return setProblem(outcome.message);
    }
    setCreated(outcome.data);
    setStatus("done");
    // Tell the model quietly, so its next answer knows the order exists. Some
    // hosts do not support this, and the order is saved either way.
    app
      .updateModelContext({
        content: [{ type: "text", text: `The user created order ${outcome.data.order_ref} from the order form (total ${outcome.data.total}).` }],
      })
      .catch(() => undefined);
  }

  function again() {
    setCreated(null);
    setProblem(null);
    setLines([{ key: nextKey.current++, product: "", quantity: "1" }]);
    setStatus("idle");
  }

  return (
    <Shell context={context}>
      <h1>New order</h1>
      {error ? (
        <ErrorNote>This screen could not connect to the chat: {error.message}</ErrorNote>
      ) : !result ? (
        <p className="muted" role="status">Loading the form…</p>
      ) : result.isError || !options ? (
        <ErrorNote>{result.text || "The form could not be loaded."}</ErrorNote>
      ) : status === "done" && created ? (
        <>
          <p className="msg success" role="status">
            Order {created.order_ref} created for {created.customer_email} on {created.order_date}. Total {money(created.total)}.
          </p>
          <div className="scroll">
            <table>
              <caption className="sr-only">Lines of the new order</caption>
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col" className="num">Quantity</th>
                  <th scope="col" className="num">Unit price</th>
                </tr>
              </thead>
              <tbody>
                {created.items.map((i) => (
                  <tr key={i.product}>
                    <th scope="row">{i.product}</th>
                    <td className="num">{i.quantity}</td>
                    <td className="num">{money(i.unit_price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <button type="button" onClick={again}>Create another order</button>
          </div>
        </>
      ) : (
        <div
          role="group"
          aria-label="New order"
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              void submit();
            }
          }}
        >
          <div className="row">
            <label htmlFor="customer">Customer</label>
            <select id="customer" value={customer} onChange={(e) => setCustomer(e.target.value)} required>
              <option value="">Choose a customer…</option>
              {options.customers.map((c) => (
                <option key={c.email} value={c.email}>{c.name} ({c.email})</option>
              ))}
            </select>
          </div>
          {options.customers_truncated && <p className="sub">Only the first {options.customers.length} customers are listed.</p>}

          <fieldset style={{ border: 0, padding: 0, margin: "12px 0 0" }}>
            <legend className="sub">Products</legend>
            {lines.map((l, n) => (
              <div className="row" key={l.key}>
                <label className="sr-only" htmlFor={`product-${l.key}`}>Product for line {n + 1}</label>
                <select id={`product-${l.key}`} value={l.product} onChange={(e) => update(l.key, { product: e.target.value })}>
                  <option value="">Choose a product…</option>
                  {options.products
                    .filter((p) => p.name === l.product || !chosen.has(p.name))
                    .map((p) => (
                      <option key={p.name} value={p.name}>{p.name} ({money(p.list_price)})</option>
                    ))}
                </select>
                <label className="sr-only" htmlFor={`qty-${l.key}`}>Quantity for line {n + 1}</label>
                <input id={`qty-${l.key}`} type="number" inputMode="numeric" min={1} max={1000} step={1} style={{ width: 90 }} value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} />
                {lines.length > 1 && (
                  <button type="button" aria-label={`Remove line ${n + 1}`} onClick={() => setLines((previous) => previous.filter((x) => x.key !== l.key))}>
                    Remove
                  </button>
                )}
              </div>
            ))}
            {options.products_truncated && <p className="sub">Only the first {options.products.length} products are listed.</p>}
            <div className="row">
              <button type="button" disabled={lines.length >= MAX_LINES || chosen.size >= options.products.length} onClick={() => setLines((previous) => [...previous, { key: nextKey.current++, product: "", quantity: "1" }])}>
                Add a product
              </button>
            </div>
          </fieldset>

          <div className="row">
            <label htmlFor="date">Order date (optional)</label>
            <input id="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            <label htmlFor="city">Ship to (optional)</label>
            <input id="city" type="text" maxLength={100} value={city} onChange={(e) => setCity(e.target.value)} placeholder="The customer's city" />
          </div>

          <p className="sub" style={{ marginTop: 12 }} role="status">
            Estimated total at list prices: {money(estimate)}. The server prices the order when you create it.
          </p>
          <div className="row">
            <button type="button" className="primary" disabled={status === "submitting"} onClick={() => void submit()}>
              {status === "submitting" ? "Creating…" : "Create order"}
            </button>
          </div>
          {problem && <ErrorNote>{problem}</ErrorNote>}
        </div>
      )}
    </Shell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
