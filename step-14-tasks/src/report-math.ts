// Adding up a sales report (step 13). Money is counted in whole cents, so
// adding many pages never drifts. No database here.

export type Line = { id: number; order_date: string; customer: string; product: string | null; quantity: number | null; price_cents: number | null };

type Bucket = { orders: number; units: number; cents: number };
export type Totals = {
  orders: number;
  units: number;
  cents: number;
  month: Record<string, Bucket>;
  product: Record<string, Bucket>;
  customer: Record<string, Bucket>;
};

export const emptyTotals = (): Totals => ({ orders: 0, units: 0, cents: 0, month: {}, product: {}, customer: {} });

// Object.hasOwn, so a product named "constructor" is just a name.
function bucket(map: Record<string, Bucket>, key: string): Bucket {
  if (!Object.hasOwn(map, key)) map[key] = { orders: 0, units: 0, cents: 0 };
  return map[key];
}

// The lines of one page. All lines of an order are on the same page.
export function totalsOf(lines: Line[]): Totals {
  const totals = emptyTotals();
  const seen = new Set<string>();
  const count = (b: Bucket, key: string) => {
    if (!seen.has(key)) {
      seen.add(key);
      b.orders++;
    }
  };
  for (const line of lines) {
    const units = line.quantity ?? 0;
    const cents = units * (line.price_cents ?? 0);
    const month = bucket(totals.month, line.order_date.slice(0, 7));
    const customer = bucket(totals.customer, line.customer);
    const buckets: Array<[Bucket, string]> = [[month, `m${line.id}`], [customer, `c${line.id}`]];
    if (line.product !== null) buckets.push([bucket(totals.product, line.product), `p${line.id}:${line.product}`]);
    for (const [b, key] of buckets) {
      b.units += units;
      b.cents += cents;
      count(b, key);
    }
    totals.units += units;
    totals.cents += cents;
    if (!seen.has(`t${line.id}`)) {
      seen.add(`t${line.id}`);
      totals.orders++;
    }
  }
  return totals;
}

export function addTotals(into: Totals, more: Totals): Totals {
  into.orders += more.orders;
  into.units += more.units;
  into.cents += more.cents;
  for (const part of ["month", "product", "customer"] as const) {
    for (const [key, b] of Object.entries(more[part])) {
      const target = bucket(into[part], key);
      target.orders += b.orders;
      target.units += b.units;
      target.cents += b.cents;
    }
  }
  return into;
}

const TOP = 10;
export type Row = { label: string; orders: number; units: number; revenue: number };
export type Summary = { year: number; orders: number; units: number; revenue: number; by_month: Row[]; top_products: Row[]; top_customers: Row[] };

const rows = (map: Record<string, Bucket>): Row[] =>
  Object.entries(map).map(([label, b]) => ({ label, orders: b.orders, units: b.units, revenue: b.cents / 100 }));
const top = (map: Record<string, Bucket>) =>
  rows(map).sort((a, b) => b.revenue - a.revenue || a.label.localeCompare(b.label)).slice(0, TOP);

export function summarize(year: number, t: Totals): Summary {
  return {
    year,
    orders: t.orders,
    units: t.units,
    revenue: t.cents / 100,
    by_month: rows(t.month).sort((a, b) => a.label.localeCompare(b.label)),
    top_products: top(t.product),
    top_customers: top(t.customer),
  };
}
