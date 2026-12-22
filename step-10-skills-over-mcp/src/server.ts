import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import type { McpServerFactory } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { registerCompanyTools } from "./company";
import { registerPolicyTools } from "./policy-tools";
import { forTenant } from "./db";
import { ok, reply, unavailable } from "./replies";
import {
  ANOMALIES,
  COMPARABLE,
  COMPARABLE_IDS,
  CREATE_ORDER,
  FORM_OPTION_LIMIT,
  FORM_OPTIONS,
  GET_ORDER,
  LIST_ORDERS,
  QUESTION_IDS,
  QUESTIONS,
  ROW_COUNTS,
  SCHEMA_COLUMNS,
  SCHEMA_KEYS,
  SUMMARY,
  SUMMARY_GROUPS,
  TABLES,
} from "./queries";
import { registerSkills } from "./skills";
import { callerFrom } from "./tenant";
import { registerWidgetResources, WIDGET_URIS } from "./widgets";

type Row = Record<string, unknown>;

// Rows as plain lines: "value | value | value".
const asLines = (rows: Row[]) => rows.map((r) => Object.values(r).join(" | ")).join("\n");

const sum = (rows: Row[], column: string) =>
  Math.round(rows.reduce((total, r) => total + Number(r[column] ?? 0), 0) * 100) / 100;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2025-03-31")
  .refine((d) => !Number.isNaN(Date.parse(d)), "That is not a real date");

// A cursor says where the last page ended: the date and id of its last order.
// It is opaque to the model. It carries no company or user: the next page is
// always read for the company in the token, whatever the cursor says.
const cursorShape = z.object({ d: isoDate, id: z.number().int().min(1) });
const encodeCursor = (row: { order_date: string; id: number }) =>
  btoa(JSON.stringify({ d: row.order_date, id: row.id }));
function decodeCursor(cursor: string): { d: string; id: number } | null {
  try {
    const parsed = cursorShape.safeParse(JSON.parse(atob(cursor)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const money = (n: number) => Math.round(n * 100) / 100;

const rowsOutput = z.object({
  question: z.string(),
  title: z.string(),
  rows: z.array(z.record(z.string(), z.unknown())),
});
const companyMember = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
});

// Called once per request by createMcpHandler: a new server every time, built
// for the one person who is calling. The company id below comes from the
// verified token (see src/tenant.ts) and is the only value ever passed to a
// query as $1. The model never supplies a company, a table or any SQL.
export const createServer: McpServerFactory = (ctx) => {
  const caller = callerFrom(ctx.authInfo);

  const server = new McpServer({
    name: "learn-mcp-step-10",
    version: "1.0.0",
  });

  server.registerTool(
    "describe_schema",
    {
      annotations: { title: "Describe the sales database", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        columns: z.array(z.record(z.string(), z.unknown())),
        keys: z.array(z.record(z.string(), z.unknown())),
        row_counts: z.array(z.record(z.string(), z.unknown())),
      }),
      description:
        "Show how the company's sales database is organized: the five tables (customers, categories, products, orders, order_items), their columns, their primary, foreign and unique keys, and how many rows the company has in each. Use this first when the user asks how the data is structured, what can be asked, or why the design looks the way it does.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const { columns, keys, counts } = await forTenant(caller, async (db) => ({
          columns: (await db.query(SCHEMA_COLUMNS, [TABLES])).rows as Row[],
          keys: (await db.query(SCHEMA_KEYS, [TABLES])).rows as Row[],
          counts: (await db.query(ROW_COUNTS, [caller.orgId])).rows as Row[],
        }));
        const text = [
          "Tables and columns (table | column | type | nullable):",
          asLines(columns),
          "",
          "Keys (table | kind | columns):",
          asLines(keys),
          "",
          "Rows your company has (table | rows):",
          asLines(counts),
        ].join("\n");
        return ok(text, { columns, keys, row_counts: counts });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      annotations: { title: "Answer a business question", readOnlyHint: true, openWorldHint: false },
      outputSchema: rowsOutput,
      description:
        "Answer one of ten named sales questions for the signed-in company, using a fixed query: monthly_revenue, top_products, best_customers, revenue_by_category, orders_per_month, average_order_value, revenue_by_city, products_never_sold, repeat_customers, discounted_sales. Use this for any question about revenue, products, customers or orders. If the question does not match one of the ten, say so rather than guessing. It only reads data and never changes it.",
      inputSchema: z.object({
        question: z
          .enum(QUESTION_IDS)
          .describe("Which named question to answer, e.g. monthly_revenue or top_products"),
      }),
    },
    async ({ question }) => {
      const chosen = QUESTIONS[question];
      try {
        const rows = (await forTenant(caller, (db) => db.query(chosen.sql, [caller.orgId]))).rows as Row[];
        if (rows.length === 0) {
          return ok(`${chosen.title}: no rows for your company.`, { question, title: chosen.title, rows: [] });
        }
        return ok(`${chosen.title}\n${asLines(rows)}`, { question, title: chosen.title, rows });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      annotations: { title: "Compare the flat spreadsheet with the normalized tables", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        question: z.string(),
        flat: z.array(z.record(z.string(), z.unknown())),
        normalized: z.array(z.record(z.string(), z.unknown())),
        flat_total: z.number(),
        normalized_total: z.number(),
        unreadable_rows: z.number(),
        customers_with_several_cities: z.array(z.record(z.string(), z.unknown())),
        products_with_several_prices: z.array(z.record(z.string(), z.unknown())),
      }),
      description:
        "Ask the same question of the old flat spreadsheet (staging.flat_sales, shared sample data) and of the company's normalized tables, then show the differences and the problems the flat design causes: customers with several cities, products with several prices, and rows whose cells hold several values so they cannot be counted. Use this when the user asks why the spreadsheet gave wrong or different answers, or why normalizing was worth it. Choose from monthly_revenue, revenue_by_category, top_products, revenue_by_city.",
      inputSchema: z.object({
        question: z
          .enum(COMPARABLE_IDS)
          .describe("Which question to run against both designs, e.g. revenue_by_city"),
      }),
    },
    async ({ question }) => {
      try {
        const result = await forTenant(caller, async (db) => ({
          flat: (await db.query(COMPARABLE[question])).rows as Row[],
          normalized: (await db.query(QUESTIONS[question].sql, [caller.orgId])).rows as Row[],
          cities: (await db.query(ANOMALIES.customers_with_several_cities)).rows as Row[],
          prices: (await db.query(ANOMALIES.products_with_several_prices)).rows as Row[],
          unreadable: Number(((await db.query(ANOMALIES.unreadable_rows)).rows[0] as Row).rows),
        }));
        const flatTotal = sum(result.flat, "revenue");
        const normalizedTotal = sum(result.normalized, "revenue");
        const text = [
          `Question: ${question}`,
          "",
          "From the flat spreadsheet (only rows with plain numbers):",
          asLines(result.flat),
          `Total counted: ${flatTotal}`,
          "",
          "From the normalized tables (your company):",
          asLines(result.normalized),
          `Total counted: ${normalizedTotal}`,
          "",
          `Rows the flat table cannot count because a cell holds several values: ${result.unreadable}`,
          "",
          "Customers the flat table shows in more than one city (email | cities | list):",
          asLines(result.cities) || "none",
          "",
          "Products the flat table shows at several prices (product | prices):",
          asLines(result.prices) || "none",
        ].join("\n");
        return ok(text, {
          question,
          flat: result.flat,
          normalized: result.normalized,
          flat_total: flatTotal,
          normalized_total: normalizedTotal,
          unreadable_rows: result.unreadable,
          customers_with_several_cities: result.cities,
          products_with_several_prices: result.prices,
        });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  registerAppTool(
    server,
    "list_orders",
    {
      // Step 9: the result is shown as an orders table (see src/widgets.ts).
      _meta: { ui: { resourceUri: WIDGET_URIS.ordersTable } },
      annotations: { title: "List orders", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        orders: z.array(z.record(z.string(), z.unknown())),
        next_cursor: z.string().nullable(),
      }),
      description:
        "Show your company's orders as an interactive table in the chat, newest first, one page at a time. Each order has its id, reference, date, customer, ship city, total and number of items. Optionally filter by date range (from, to), by part of a customer name, or by part of a product name. The table has its own Next page button, so call this again only for a different filter; without the screen, pass the returned next_cursor back as cursor for the next page. Use it to look at individual orders; for totals, trends and rankings use get_sales_summary.",
      inputSchema: z.object({
        from: isoDate.optional().describe("Only orders on or after this date, e.g. 2025-03-01"),
        to: isoDate.optional().describe("Only orders on or before this date, e.g. 2025-03-31"),
        customer: z.string().trim().min(1).max(100).optional().describe("Part of a customer name, e.g. Karachi"),
        product: z.string().trim().min(1).max(100).optional().describe("Part of a product name, e.g. Paper"),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50"),
        cursor: z.string().max(200).optional().describe("The next_cursor from the previous page"),
      }),
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) return reply("`from` is after `to`. Swap them.", true);
      let after: { d: string; id: number } | null = null;
      if (cursor) {
        after = decodeCursor(cursor);
        if (!after) return reply("That cursor is not valid. Call list_orders again without a cursor.", true);
      }
      try {
        const rows = (
          await forTenant(caller, (db) =>
            db.query(LIST_ORDERS, [caller.orgId, from ?? null, to ?? null, customer ?? null, product ?? null, after?.d ?? null, after?.id ?? null, limit + 1]),
          )
        ).rows as Array<Row & { id: number; order_date: string }>;
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        const nextCursor = rows.length > limit && last ? encodeCursor(last) : null;
        const text =
          page.length === 0
            ? "No orders match."
            : `${page.length} order(s)${nextCursor ? " (more available, use next_cursor)" : ""}:\n${asLines(page)}`;
        return ok(text, { orders: page, next_cursor: nextCursor });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "get_order",
    {
      annotations: { title: "Get one order", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        order: z.record(z.string(), z.unknown()),
        items: z.array(z.record(z.string(), z.unknown())),
      }),
      description:
        "Show one of your company's orders, with its lines, by its numeric order id (as returned by list_orders or create_order).",
      inputSchema: z.object({
        order_id: z.number().int().min(1).max(2_000_000_000).describe("The order id, e.g. 42"),
      }),
    },
    async ({ order_id }) => {
      try {
        const rows = (await forTenant(caller, (db) => db.query(GET_ORDER, [caller.orgId, order_id]))).rows as Row[];
        // Another company's order and one that does not exist get the same answer.
        if (rows.length === 0) return reply("Your company has no order with that id.", true);
        const { id, order_ref, order_date, customer, ship_city } = rows[0];
        const order = { id, order_ref, order_date, customer, ship_city };
        const items = rows.map((r) => ({ product: r.product, quantity: r.quantity, unit_price: r.unit_price }));
        return ok(`Order ${order_ref} | ${order_date} | ${customer}\n${asLines(items)}`, { order, items });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      // Step 9: the result is shown as a sales chart (see src/widgets.ts).
      _meta: { ui: { resourceUri: WIDGET_URIS.salesChart } },
      annotations: { title: "Sales summary", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        group_by: z.string(),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      description:
        "Show your company's sales as a bar chart in the chat: orders, units and revenue, grouped by month, by product or by customer, optionally within a date range. The chart has buttons to switch the grouping. Months come oldest first; products and customers come highest revenue first. Use it for totals, trends and rankings; use list_orders to look at individual orders. For a whole monthly review, the monthly-sales-review skill gives the steps.",
      inputSchema: z.object({
        group_by: z.enum(SUMMARY_GROUPS).describe("Group the totals by month, product or customer"),
        from: isoDate.optional().describe("Only orders on or after this date, e.g. 2025-03-01"),
        to: isoDate.optional().describe("Only orders on or before this date, e.g. 2025-03-31"),
        limit: z.number().int().min(1).max(50).default(12).describe("Rows to return, 1 to 50"),
      }),
    },
    async ({ group_by, from, to, limit }) => {
      if (from && to && from > to) return reply("`from` is after `to`. Swap them.", true);
      try {
        const rows = (
          await forTenant(caller, (db) => db.query(SUMMARY[group_by], [caller.orgId, from ?? null, to ?? null, limit]))
        ).rows as Row[];
        const text = rows.length === 0 ? "No sales in that range." : `Sales by ${group_by} (label | orders | units | revenue):\n${asLines(rows)}`;
        return ok(text, { group_by, rows });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      annotations: {
        title: "Create an order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      outputSchema: z.object({
        order_id: z.number().int(),
        order_ref: z.string(),
        order_date: z.string(),
        customer_email: z.string(),
        total: z.number(),
        items: z.array(z.record(z.string(), z.unknown())),
      }),
      description:
        "Create a new order for one of your company's customers, with one or more products. Identify the customer by email and each product by its exact name. Each item is priced at the product's current list price. Use this only when the user clearly asks to record or place an order and has given the customer and the exact products; if they have not, call open_order_form so they can fill in a form. Every call creates a NEW order, so do not repeat it to check; use list_orders to look. If the customer or a product is not found, nothing is created and the error says what to fix.",
      inputSchema: z.object({
        customer_email: z
          .string()
          .trim()
          .toLowerCase()
          .max(200)
          .refine((v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "Use a full email address")
          .describe("The customer's email, e.g. orders@karachifoods.example"),
        items: z
          .array(
            z.object({
              product_name: z.string().trim().min(1).max(100).describe("The exact product name, e.g. A4 Paper Ream"),
              quantity: z.number().int().min(1).max(1000).describe("How many units, 1 to 1000"),
            }),
          )
          .min(1)
          .max(20)
          .describe("The products on the order, 1 to 20, each product at most once"),
        order_date: isoDate.optional().describe("The order date; leave out for today"),
        ship_city: z.string().trim().min(1).max(100).optional().describe("Ship-to city; leave out to use the customer's city"),
      }),
    },
    async ({ customer_email, items, order_date, ship_city }) => {
      const names = items.map((i) => i.product_name);
      if (new Set(names).size !== names.length) {
        return reply("A product appears twice. List each product once and add the quantities together.", true);
      }
      type Outcome =
        | { error: string }
        | { ok: { order_id: number; order_ref: string; order_date: string; total: number; lines: Row[] } };
      try {
        // One transaction: the order and all its items are saved together, or none are.
        const outcome = await forTenant(
          caller,
          async (db): Promise<Outcome> => {
            const customer = (await db.query(CREATE_ORDER.customer, [caller.orgId, customer_email])).rows[0] as
              | { id: number; city: string | null }
              | undefined;
            if (!customer) return { error: "No customer with that email in your company. Check the email and try again." };

            const found = (await db.query(CREATE_ORDER.products, [caller.orgId, names])).rows as Array<{
              id: number;
              name: string;
              list_price: number;
            }>;
            const byName = new Map(found.map((p) => [p.name, p]));
            const missing = names.filter((n) => !byName.has(n));
            if (missing.length > 0) return { error: `Unknown product(s): ${missing.join(", ")}. Use the exact product names.` };

            const ref = `WEB-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
            const order = (
              await db.query(CREATE_ORDER.order, [caller.orgId, ref, customer.id, order_date ?? null, ship_city ?? customer.city ?? null, caller.userId])
            ).rows[0] as { id: number; order_date: string };

            const products = items.map((i) => byName.get(i.product_name) as { id: number; list_price: number });
            await db.query(CREATE_ORDER.items, [
              caller.orgId,
              order.id,
              products.map((p) => p.id),
              items.map((i) => i.quantity),
              products.map((p) => p.list_price),
            ]);
            const lines = items.map((i, n) => ({
              product: i.product_name,
              quantity: i.quantity,
              unit_price: products[n].list_price,
            }));
            const total = money(lines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0));
            return { ok: { order_id: order.id, order_ref: ref, order_date: order.order_date, total, lines } };
          },
          { write: true },
        );
        if ("error" in outcome) return reply(outcome.error, true);
        const o = outcome.ok;
        return ok(`Created order ${o.order_ref} on ${o.order_date} for ${customer_email}. Total ${o.total}.`, {
          order_id: o.order_id,
          order_ref: o.order_ref,
          order_date: o.order_date,
          customer_email,
          total: o.total,
          items: o.lines,
        });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  // Opens the order form. It only READS the company's customers and products so
  // the form can offer them; the order itself is made by create_order, which the
  // form calls through the host. A hidden tool would not be protected (the server
  // checks every call), so this one is simply a normal, read-only tool.
  registerAppTool(
    server,
    "open_order_form",
    {
      _meta: { ui: { resourceUri: WIDGET_URIS.orderForm } },
      annotations: { title: "Open the order form", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        customers: z.array(z.object({ email: z.string(), name: z.string(), city: z.string().nullable() })),
        products: z.array(z.object({ name: z.string(), list_price: z.number() })),
        customers_truncated: z.boolean(),
        products_truncated: z.boolean(),
      }),
      description:
        "Show an order entry form in the chat, so the user can choose a customer and products and create an order themselves. Use this when the user wants to enter, record or place an order but has not given the customer and the exact products. The user presses Create order in the form, and the form creates the order, so do not call create_order for them afterwards. If the user has already given the customer's email and exact product names, call create_order directly instead. Optionally pass customer_email to pre-select that customer. It only reads data.",
      inputSchema: z.object({
        customer_email: z
          .string()
          .trim()
          .toLowerCase()
          .max(200)
          .optional()
          .describe("A customer's email to pre-select in the form, e.g. orders@karachifoods.example"),
      }),
    },
    async () => {
      try {
        const { customers, products } = await forTenant(caller, async (db) => ({
          customers: (await db.query(FORM_OPTIONS.customers, [caller.orgId, FORM_OPTION_LIMIT + 1])).rows as Row[],
          products: (await db.query(FORM_OPTIONS.products, [caller.orgId, FORM_OPTION_LIMIT + 1])).rows as Row[],
        }));
        const customersTruncated = customers.length > FORM_OPTION_LIMIT;
        const productsTruncated = products.length > FORM_OPTION_LIMIT;
        const shownCustomers = customers.slice(0, FORM_OPTION_LIMIT);
        const shownProducts = products.slice(0, FORM_OPTION_LIMIT);
        // The text is for clients that show no screen, and for the model: it
        // says what is on screen and lists a few choices so it can still help.
        const preview = (rows: Row[]) => asLines(rows.slice(0, 25)) || "none";
        const text = [
          `The order form is on screen with ${shownCustomers.length} customer(s) and ${shownProducts.length} product(s). Wait for the user to fill it in and press Create order. Do not call create_order yourself unless the user says they cannot see the form.`,
          "",
          "Customers (email | name | city), first 25:",
          preview(shownCustomers),
          "",
          "Products (name | list price), first 25:",
          preview(shownProducts),
        ].join("\n");
        return ok(text, {
          customers: shownCustomers,
          products: shownProducts,
          customers_truncated: customersTruncated,
          products_truncated: productsTruncated,
        });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  // An admin-only tool, kept from step 4. The role was read from the database
  // for this request; checking it here, on every call, is what keeps a member
  // out. Hiding the tool from a list would not.
  server.registerTool(
    "list_company_members",
    {
      annotations: { title: "List company members", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({ total: z.number().int(), members: z.array(companyMember) }),
      description:
        "List the people in your company with their roles. Only company admins and owners may use this. Takes no input: it always lists the company you connected as.",
      inputSchema: z.object({}),
    },
    async () => {
      if (!caller.isAdmin) {
        return reply("403: only company admins can list the company's members.", true);
      }
      const { results } = await env.AUTH_DB.prepare(
        'SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role FROM member m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ?1 ORDER BY m.createdAt',
      )
        .bind(caller.orgId)
        .all<z.infer<typeof companyMember>>();
      const lines = results.map((m) => `${m.userId} | ${m.name} | ${m.email} | ${m.role}`);
      return ok(`${results.length} member(s):\n${lines.join("\n")}`, {
        total: results.length,
        members: results,
      });
    },
  );

  registerCompanyTools(server, caller);
  registerPolicyTools(server, caller);
  // The screens the tools above point to. They hold no company data.
  registerWidgetResources(server);
  registerSkills(server, caller);

  return server;
};
