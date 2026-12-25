import { forTenant } from "./db";
import { CREATE_ORDER, GET_ORDER } from "./queries";
import type { TenantContext } from "./tenant";

export type OrderInput = {
  customer_email: string;
  items: Array<{ product_name: string; quantity: number }>;
  order_date?: string;
  ship_city?: string;
};

export type PlacedOrder = {
  order_id: number;
  order_ref: string;
  order_date: string;
  total: number;
  lines: Array<{ product: string; quantity: number; unit_price: number }>;
};

export type PlaceResult = { error: string } | { ok: PlacedOrder; already_existed: boolean };

const money = (n: number) => Math.round(n * 100) / 100;

// Saves one order and all its lines in ONE transaction, for the signed-in
// company, priced at each product's current list price. It is the one place
// that makes an order: create_order and submit_draft both call it.
//
// With `ref`, the order gets that reference. The database allows each
// reference once per company (unique (org_id, order_ref)), so asking again
// with the same ref returns the order that already exists instead of making a
// second one. submit_draft uses the draft's own id for this.
export async function placeOrder(caller: TenantContext, input: OrderInput, ref?: string): Promise<PlaceResult> {
  const names = input.items.map((i) => i.product_name);
  if (new Set(names).size !== names.length) {
    return { error: "A product appears twice. List each product once and add the quantities together." };
  }
  const orderRef = ref ?? `WEB-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

  try {
    return await forTenant(
      caller,
      async (db): Promise<PlaceResult> => {
        const customer = (await db.query(CREATE_ORDER.customer, [caller.orgId, input.customer_email])).rows[0] as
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

        const order = (
          await db.query(CREATE_ORDER.order, [
            caller.orgId,
            orderRef,
            customer.id,
            input.order_date ?? null,
            input.ship_city ?? customer.city ?? null,
            caller.userId,
          ])
        ).rows[0] as { id: number; order_date: string };

        const products = input.items.map((i) => byName.get(i.product_name) as { id: number; list_price: number });
        await db.query(CREATE_ORDER.items, [
          caller.orgId,
          order.id,
          products.map((p) => p.id),
          input.items.map((i) => i.quantity),
          products.map((p) => p.list_price),
        ]);
        const lines = input.items.map((i, n) => ({
          product: i.product_name,
          quantity: i.quantity,
          unit_price: products[n].list_price,
        }));
        const total = money(lines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0));
        return {
          ok: { order_id: order.id, order_ref: orderRef, order_date: order.order_date, total, lines },
          already_existed: false,
        };
      },
      { write: true },
    );
  } catch (error) {
    // 23505 = unique violation: this reference was already used, so the order
    // exists. Only a call that passed its own ref can get here.
    if (ref !== undefined && (error as { code?: string }).code === "23505") {
      const existing = await findOrderByRef(caller, ref);
      if (existing) return { ok: existing, already_existed: true };
    }
    throw error;
  }
}

async function findOrderByRef(caller: TenantContext, ref: string): Promise<PlacedOrder | null> {
  return forTenant(caller, async (db) => {
    const found = (await db.query(CREATE_ORDER.byRef, [caller.orgId, ref])).rows[0] as { id: number } | undefined;
    if (!found) return null;
    const rows = (await db.query(GET_ORDER, [caller.orgId, found.id])).rows as Array<{
      id: number;
      order_ref: string;
      order_date: string;
      product: string;
      quantity: number;
      unit_price: number;
    }>;
    if (rows.length === 0) return null;
    const lines = rows.map((r) => ({ product: r.product, quantity: r.quantity, unit_price: r.unit_price }));
    return {
      order_id: rows[0].id,
      order_ref: rows[0].order_ref,
      order_date: rows[0].order_date,
      total: money(lines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0)),
      lines,
    };
  });
}
