import { McpServer } from "@modelcontextprotocol/server";
import type { McpServerFactory } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { readOnly } from "./db";
import {
  ANOMALIES,
  COMPARABLE,
  COMPARABLE_IDS,
  QUESTION_IDS,
  QUESTIONS,
  ROW_COUNTS,
  SCHEMA_COLUMNS,
  SCHEMA_KEYS,
  TABLES,
} from "./queries";
import { callerFrom } from "./tenant";

type Row = Record<string, unknown>;

// An error the model can read and act on (no throwing).
function reply(text: string, isError?: boolean) {
  return { content: [{ type: "text" as const, text }], isError };
}

// A success: a short text summary plus machine-readable structured content.
function ok(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], structuredContent };
}

// Rows as plain lines: "value | value | value".
const asLines = (rows: Row[]) => rows.map((r) => Object.values(r).join(" | ")).join("\n");

const sum = (rows: Row[], column: string) =>
  Math.round(rows.reduce((total, r) => total + Number(r[column] ?? 0), 0) * 100) / 100;

// The database could not be reached or a query failed. The model gets a plain
// message; the details go to the Worker's log, not to the model.
function databaseDown(error: unknown) {
  console.error("database error:", error instanceof Error ? error.message : String(error));
  return reply("The sales database could not be reached just now. Try again in a moment.", true);
}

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
    name: "learn-mcp-step-05",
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
        const { columns, keys, counts } = await readOnly(async (db) => ({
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
        return databaseDown(error);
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
        const rows = (await readOnly((db) => db.query(chosen.sql, [caller.orgId]))).rows as Row[];
        if (rows.length === 0) {
          return ok(`${chosen.title}: no rows for your company.`, { question, title: chosen.title, rows: [] });
        }
        return ok(`${chosen.title}\n${asLines(rows)}`, { question, title: chosen.title, rows });
      } catch (error) {
        return databaseDown(error);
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
        const result = await readOnly(async (db) => ({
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
        return databaseDown(error);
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

  return server;
};
