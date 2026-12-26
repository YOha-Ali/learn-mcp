import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { embed, embedderKind } from "./embed";
import { limited } from "./limits";
import { ok, reply, unavailable } from "./replies";
import {
  MAX_DOCUMENT_CHARS,
  MAX_RULES,
  replaceDocument,
  searchPassages,
  searchProducts,
  SIMILARITY_THRESHOLD,
  splitRules,
} from "./retrieval-core";
import type { TenantContext } from "./tenant";

// Search by meaning. Every tool here reads or writes only the company in the
// token, inside the same transaction and the same row-level security as the
// sales tools. The model never supplies a company.

const passage = z.object({
  document: z.string(),
  line: z.number().int(),
  text: z.string(),
  similarity: z.number(),
});
const product = z.object({
  name: z.string(),
  category: z.string(),
  list_price: z.number(),
  description: z.string().nullable(),
  similarity: z.number(),
});

const round = (n: number) => Math.round(n * 1000) / 1000;

// The embeddings service failed (not the database). The model gets a plain
// message; the details go to the log.
function searchUnavailable(error: unknown) {
  console.error("embeddings error:", error instanceof Error ? error.message : String(error));
  return reply("Search by meaning is not available just now. Try again in a moment.", true);
}

export function registerPolicyTools(server: McpServer, caller: TenantContext) {
  server.registerTool(
    "search_sales_policy",
    {
      annotations: { title: "Search the sales policies", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string().optional(),
        passages: z.array(passage),
      }),
      description:
        "Search the signed-in company's own sales policies (discounts, returns, credit terms) by meaning and return up to three matching rules, each with its document, line number and similarity. Use this for any question about what the company's policy allows. Answer only from the returned rules and cite the document and line of each one you use. If the result says abstained, tell the user the company's policies do not cover the question and suggest asking a manager; never answer from general knowledge. It only reads data.",
      inputSchema: z.object({
        question: z
          .string()
          .trim()
          .min(3)
          .max(500)
          .describe("The question in the user's own words, e.g. Can I give a 15% discount to a new customer?"),
      }),
    },
    async ({ question }) => {
      try {
        const [vector] = await embed([question]);
        const hits = await forTenant(caller, (db) =>
          searchPassages(db, caller.orgId, vector, SIMILARITY_THRESHOLD[embedderKind()]),
        );
        if (hits.length === 0) {
          const message =
            "No policy of this company is close enough to the question. Say that the company's policies do not cover it, and suggest asking a manager. Do not answer from general knowledge.";
          return ok(message, { abstained: true, message, passages: [] });
        }
        const passages = hits.map((h) => ({ ...h, similarity: round(h.similarity) }));
        const lines = passages.map((p) => `[${p.document}, line ${p.line}] (similarity ${p.similarity}) ${p.text}`);
        return ok(`${passages.length} matching rule(s). Cite the document and line you use:\n${lines.join("\n")}`, {
          abstained: false,
          passages,
        });
      } catch (error) {
        return error instanceof Error && /embed|vector|numbers/i.test(error.message)
          ? searchUnavailable(error)
          : unavailable(error);
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      annotations: { title: "Find products by meaning", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string().optional(),
        products: z.array(product),
      }),
      description:
        "Find the company's products by what they are for, from their descriptions, for example 'something to protect fragile parcels'. Returns up to five products with name, category, list price, description and similarity. Cite the product name of each one you recommend. If it says abstained, tell the user no product matches and do not invent one. It only reads data.",
      inputSchema: z.object({
        description: z
          .string()
          .trim()
          .min(2)
          .max(300)
          .describe("What the customer needs, in their own words, or a size or code such as 5L or A5"),
        limit: z.number().int().min(1).max(5).default(3).describe("How many products to return, 1 to 5"),
      }),
    },
    async ({ description, limit }) => {
      try {
        const [vector] = await embed([description]);
        const hits = await forTenant(caller, (db) =>
          searchProducts(db, caller.orgId, vector, SIMILARITY_THRESHOLD[embedderKind()], limit, description),
        );
        if (hits.length === 0) {
          const message = "No product of this company matches that description. Say so; do not invent a product.";
          return ok(message, { abstained: true, message, products: [] });
        }
        const products = hits.map((h) => ({ ...h, similarity: round(h.similarity) }));
        const lines = products.map(
          (p) => `${p.name} | ${p.category} | ${p.list_price} | ${p.description ?? ""} (similarity ${p.similarity})`,
        );
        return ok(`${products.length} product(s):\n${lines.join("\n")}`, { abstained: false, products });
      } catch (error) {
        return error instanceof Error && /embed|vector|numbers/i.test(error.message)
          ? searchUnavailable(error)
          : unavailable(error);
      }
    },
  );

  // Admin only. The role was read from the database for this request; checking
  // it on every call is what keeps a member out.
  server.registerTool(
    "add_policy_document",
    {
      annotations: {
        title: "Add or replace a policy document",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: z.object({ document: z.string(), passages: z.number().int(), replaced: z.boolean() }),
      description: `Add a sales policy document to the signed-in company, or replace the earlier version with the same name. Only company admins and owners may use it. The text is split into one passage per numbered rule (a line such as "3. No order may be discounted by more than 20%.") and each rule is embedded so it can be found by meaning. Give the document a short lowercase name such as returns.md. At most ${MAX_RULES} rules and ${MAX_DOCUMENT_CHARS} characters. Replacing a document removes its earlier rules.`,
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "Use a short lowercase name such as returns.md")
          .describe("The document's name, e.g. returns.md"),
        text: z.string().min(1).describe("The whole document, with one numbered rule per line"),
      }),
    },
    limited(caller, async ({ name, text }) => {
      if (!caller.isAdmin) return reply("403: only company admins can add policy documents.", true);
      if (text.length > MAX_DOCUMENT_CHARS) {
        return reply(`The document is too large: ${text.length} characters. The limit is ${MAX_DOCUMENT_CHARS}.`, true);
      }
      const rules = splitRules(text);
      if (rules.length === 0) {
        return reply('No rules found. Put one numbered rule on each line, like "1. Returns are accepted within 30 days."', true);
      }
      if (rules.length > MAX_RULES) {
        return reply(`Too many rules: ${rules.length}. The limit is ${MAX_RULES} per document. Split it into two documents.`, true);
      }
      if (rules.some((r) => r.content.length > 1000)) {
        return reply("A rule is longer than 1,000 characters. Split it into shorter rules.", true);
      }
      try {
        const vectors = await embed(rules.map((r) => r.content));
        const replaced = await forTenant(
          caller,
          async (db) => {
            const before = await db.query("select 1 from policy_documents where org_id = $1 and name = $2", [
              caller.orgId,
              name,
            ]);
            await replaceDocument(db, caller.orgId, name, rules, vectors);
            return before.rows.length > 0;
          },
          { write: true },
        );
        return ok(`${replaced ? "Replaced" : "Added"} ${name} with ${rules.length} passage(s).`, {
          document: name,
          passages: rules.length,
          replaced,
        });
      } catch (error) {
        return error instanceof Error && /embed|vector|numbers/i.test(error.message)
          ? searchUnavailable(error)
          : unavailable(error);
      }
    }),
  );
}
