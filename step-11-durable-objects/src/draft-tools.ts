import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { limited, userStateFor } from "./limits";
import { placeOrder } from "./orders";
import { CREATE_ORDER } from "./queries";
import { ok, reply, unavailable } from "./replies";
import type { TenantContext } from "./tenant";
import { type Draft, DRAFT_MAX_LINES, LINE_MAX_QUANTITY } from "./user-state";

// A draft order built over several tool calls. It lives in the person's own
// Durable Object (src/user-state.ts), so it is still there on the next message,
// whichever copy of the Worker answers. The draft holds only WHAT was asked for
// (customer, product names, quantities): prices are looked up when the order is
// saved, never kept in the draft.

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .refine((v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "Use a full email address");

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2025-03-31")
  .refine((d) => !Number.isNaN(Date.parse(d)), "That is not a real date");

const productName = z.string().trim().min(1).max(100);

const draftShape = z.object({
  draft_id: z.string().nullable(),
  customer_email: z.string().nullable(),
  order_date: z.string().nullable(),
  ship_city: z.string().nullable(),
  lines: z.array(
    z.object({
      product_name: z.string(),
      quantity: z.number().int(),
      unit_price: z.number().nullable(),
      known: z.boolean(),
    }),
  ),
  estimated_total: z.number(),
  ready_to_submit: z.boolean(),
  problems: z.array(z.string()),
});

const money = (n: number) => Math.round(n * 100) / 100;

// Looks at the draft against the company's customers and products (read only):
// current list prices, and anything that would stop it being submitted.
async function describe(caller: TenantContext, draft: Draft | null) {
  const lines = draft?.lines ?? [];
  const prices = new Map<string, number>();
  let customerKnown = false;
  if (draft && (lines.length > 0 || draft.customer_email)) {
    await forTenant(caller, async (db) => {
      if (lines.length > 0) {
        const rows = (await db.query(CREATE_ORDER.products, [caller.orgId, lines.map((l) => l.product_name)])).rows as Array<{
          name: string;
          list_price: number;
        }>;
        for (const r of rows) prices.set(r.name, r.list_price);
      }
      if (draft.customer_email) {
        customerKnown = (await db.query(CREATE_ORDER.customer, [caller.orgId, draft.customer_email])).rows.length > 0;
      }
    });
  }

  const priced = lines.map((l) => {
    const price = prices.get(l.product_name);
    return { ...l, unit_price: price ?? null, known: price !== undefined };
  });
  const problems: string[] = [];
  if (!draft) problems.push("There is no draft yet.");
  else {
    if (lines.length === 0) problems.push("The draft has no products.");
    if (!draft.customer_email) problems.push("The draft has no customer email.");
    else if (!customerKnown) problems.push(`No customer with the email ${draft.customer_email} in your company.`);
    const unknown = priced.filter((l) => !l.known).map((l) => l.product_name);
    if (unknown.length > 0) problems.push(`Unknown product(s): ${unknown.join(", ")}. Remove them and add the exact names.`);
  }
  const estimated = money(priced.reduce((sum, l) => sum + (l.unit_price ?? 0) * l.quantity, 0));
  return {
    draft_id: draft?.draft_id ?? null,
    customer_email: draft?.customer_email ?? null,
    order_date: draft?.order_date ?? null,
    ship_city: draft?.ship_city ?? null,
    lines: priced,
    estimated_total: estimated,
    ready_to_submit: problems.length === 0,
    problems,
  };
}

function summary(d: Awaited<ReturnType<typeof describe>>): string {
  if (d.draft_id === null) return "There is no draft order. Use add_to_draft to start one.";
  const lines = d.lines.map((l) => `${l.quantity} x ${l.product_name}${l.known ? ` @ ${l.unit_price}` : " (unknown product)"}`);
  return [
    `Draft order for ${d.customer_email ?? "(no customer yet)"}:`,
    lines.length > 0 ? lines.join("\n") : "(no products yet)",
    `Estimated total at today's list prices: ${d.estimated_total}.`,
    d.ready_to_submit ? "Ready: call submit_draft to save it." : `Not ready: ${d.problems.join(" ")}`,
  ].join("\n");
}

export function registerDraftTools(server: McpServer, caller: TenantContext) {
  const state = () => userStateFor(caller);

  server.registerTool(
    "add_to_draft",
    {
      annotations: { title: "Add to the draft order", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      outputSchema: draftShape,
      description:
        "Build an order over several messages. Add products to your draft order, set or change the customer, the order date and the ship-to city, or remove products. Quantities are ADDED to a product that is already in the draft, so do not repeat a call to check; use view_draft to look. The draft is yours only and is kept until you submit it, clear it, or leave it alone for 24 hours. It saves nothing in the company's orders: call submit_draft for that. Use this when the user is still choosing; if they have given the customer and every product at once, create_order is quicker.",
      inputSchema: z.object({
        customer_email: email.optional().describe("The customer's email, e.g. orders@karachifoods.example. Sets or changes the customer"),
        items: z
          .array(
            z.object({
              product_name: productName.describe("The exact product name, e.g. A4 Paper Ream"),
              quantity: z.number().int().min(1).max(LINE_MAX_QUANTITY).describe(`Units to add, 1 to ${LINE_MAX_QUANTITY}`),
            }),
          )
          .max(20)
          .optional()
          .describe("Products to add, at most 20 per call, each product at most once in one call"),
        remove_products: z.array(productName).max(20).optional().describe("Exact names of products to take out of the draft"),
        order_date: isoDate.optional().describe("The order date; leave out for today"),
        ship_city: z.string().trim().min(1).max(100).optional().describe("Ship-to city; leave out to use the customer's city"),
      }),
    },
    limited(caller, async ({ customer_email, items, remove_products, order_date, ship_city }) => {
      const names = (items ?? []).map((i) => i.product_name);
      if (new Set(names).size !== names.length) {
        return reply("A product appears twice in this call. List each product once and add the quantities together.", true);
      }
      if (customer_email === undefined && !items?.length && !remove_products?.length && order_date === undefined && ship_city === undefined) {
        return reply("Nothing to change. Give a customer_email, items to add, remove_products, an order_date or a ship_city.", true);
      }
      try {
        const result = await state().changeDraft({
          customer_email,
          order_date,
          ship_city,
          add: items,
          remove: remove_products,
        });
        if (!result.ok) return reply(`${result.error} Nothing was changed.`, true);
        const described = await describe(caller, result.draft);
        return ok(summary(described), described);
      } catch (error) {
        return unavailable(error);
      }
    }),
  );

  server.registerTool(
    "view_draft",
    {
      annotations: { title: "View the draft order", readOnlyHint: true, openWorldHint: false },
      outputSchema: draftShape,
      description:
        "Show your draft order: the customer, each product with its quantity and today's list price, the estimated total, and anything that stops it being submitted (an unknown product, a missing customer). It only reads. Call it before submit_draft if you are not sure what the draft holds.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const described = await describe(caller, await state().getDraft());
        return ok(summary(described), described);
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      annotations: { title: "Clear the draft order", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      outputSchema: z.object({ cleared: z.boolean() }),
      description:
        "Throw away your whole draft order and start again. It does not touch any order that was already saved. Use it only when the user asks to start over or to cancel the draft.",
      inputSchema: z.object({}),
    },
    limited(caller, async () => {
      try {
        const { cleared } = await state().clearDraft();
        return ok(cleared ? "The draft order was cleared." : "There was no draft to clear.", { cleared });
      } catch (error) {
        return unavailable(error);
      }
    }),
  );

  server.registerTool(
    "submit_draft",
    {
      annotations: { title: "Submit the draft order", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      outputSchema: z.object({
        order_id: z.number().int(),
        order_ref: z.string(),
        order_date: z.string(),
        customer_email: z.string(),
        total: z.number(),
        items: z.array(z.record(z.string(), z.unknown())),
        already_submitted: z.boolean(),
        draft_cleared: z.boolean(),
      }),
      description:
        "Save your draft order as a real order for the company, priced at each product's current list price, and then clear the draft. Use it only when the user says to submit, place or save the draft. Repeating the call is safe: the same draft is never saved twice. If the customer or a product is not found, nothing is created, the draft is kept, and the error says what to fix with add_to_draft.",
      inputSchema: z.object({}),
    },
    limited(caller, async () => {
      try {
        const draft = await state().getDraft();
        if (!draft) return reply("There is no draft order to submit. Use add_to_draft first.", true);
        if (!draft.customer_email) return reply("The draft has no customer. Add one with add_to_draft (customer_email). Nothing was saved.", true);
        if (draft.lines.length === 0) return reply("The draft has no products. Add some with add_to_draft. Nothing was saved.", true);

        // The order reference comes from the draft's own id. The database
        // allows each reference once per company, so a repeated or crossing
        // submit finds the order that already exists instead of making another.
        const outcome = await placeOrder(
          caller,
          { customer_email: draft.customer_email, items: draft.lines, order_date: draft.order_date ?? undefined, ship_city: draft.ship_city ?? undefined },
          `DRAFT-${draft.draft_id}`,
        );
        if ("error" in outcome) return reply(`${outcome.error} The draft was kept. Nothing was saved.`, true);

        // Clear the draft only now that the order is saved, and only this draft.
        let draftCleared = true;
        try {
          await state().clearDraft(draft.draft_id);
        } catch (error) {
          draftCleared = false;
          console.error("could not clear the draft:", error instanceof Error ? error.message : String(error));
        }
        const o = outcome.ok;
        const note = outcome.already_existed
          ? `This draft was already saved as order ${o.order_ref}; no second order was made.`
          : `Created order ${o.order_ref} on ${o.order_date} for ${draft.customer_email}. Total ${o.total}.`;
        return ok(draftCleared ? note : `${note} The draft could not be cleared; submitting again will not make a second order.`, {
          order_id: o.order_id,
          order_ref: o.order_ref,
          order_date: o.order_date,
          customer_email: draft.customer_email,
          total: o.total,
          items: o.lines,
          already_submitted: outcome.already_existed,
          draft_cleared: draftCleared,
        });
      } catch (error) {
        return unavailable(error);
      }
    }),
  );
}
