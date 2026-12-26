// The shapes the server's tools return in structuredContent, as the widgets
// read them. They mirror the Zod output schemas in src/server.ts. A widget
// treats everything in them as untrusted text: it only ever shows it as text.

export type OrderRow = {
  id: number;
  order_ref: string;
  order_date: string;
  customer: string;
  ship_city: string | null;
  total: number;
  items: number;
};
export type ListOrdersInput = {
  from?: string;
  to?: string;
  customer?: string;
  product?: string;
  limit?: number;
  cursor?: string;
};
export type ListOrdersOutput = { orders: OrderRow[]; next_cursor: string | null };

export type GroupBy = "month" | "product" | "customer";
export type SummaryRow = { label: string; orders: number; units: number; revenue: number };
export type SummaryInput = { group_by?: GroupBy; from?: string; to?: string; limit?: number };
export type SummaryOutput = { group_by: GroupBy; rows: SummaryRow[] };

export type FormCustomer = { email: string; name: string; city: string | null };
export type FormProduct = { name: string; list_price: number };
export type FormInput = { customer_email?: string };
export type FormOptionsOutput = {
  customers: FormCustomer[];
  products: FormProduct[];
  customers_truncated: boolean;
  products_truncated: boolean;
};

export type CreateOrderOutput = {
  order_id: number;
  order_ref: string;
  order_date: string;
  customer_email: string;
  total: number;
  items: { product: string; quantity: number; unit_price: number }[];
};

export type ReportStatus = {
  run_id: string;
  year: number;
  to_year: number;
  state: string;
  current_step: string;
  finished: boolean;
  error: string | null;
  order_count: number | null;
  pages_done: number;
  pages_total: number | null;
  report: { orders: number; units: number; revenue: number; by_month: SummaryRow[]; top_products: SummaryRow[]; top_customers: SummaryRow[] } | null;
};
