import { forTenant } from "./db";
import { BATCH_ROWS, importMessage, type ImportMessage } from "./import-message";
import { IMPORTS, CREATE_ORDER } from "./queries";
import { currentRole, isAdminRole, lookupPlacement, type Placement } from "./tenant";
import { LINE_MAX_QUANTITY } from "./user-state";

// The queue's consumer (step 12). It runs in the background, maybe long after
// the tool call, and a message can arrive more than once. So it:
//   * reads the company and user only from the message's tenant envelope,
//   * checks that the import belongs to that company and that user,
//   * reads the user's role AGAIN right before writing,
//   * writes orders, lines and row results in ONE transaction per message, and
//     skips every row that already has a result.
//
// What is retried and what is not:
//   * a bad row is recorded as failed. Sending it again would not fix it.
//   * a message that is not ours, or cannot be read, is dropped with a log line.
//   * anything thrown (database or D1 unreachable) retries the message.

const RETRY_DELAY_SECONDS = 30;

const REFUSED = "Import stopped: the person who started it may no longer import orders for this company.";
const GAVE_UP = "Could not be processed after several tries. Check get_import_status later and import these rows again if needed.";

type Result = { n: number; outcome: "done" | "failed"; reason: string | null };
type Good = { n: number; email: string; product: string; quantity: number; date: string | null; city: string | null };

const failed = (n: number, reason: string): Result => ({ n, outcome: "failed", reason });

// Checks one row's values without the database. Reasons never repeat the file's
// text back: imported data is data, and a row number is enough to find it.
function checkRow(row: ImportMessage["rows"][number]): Good | Result {
  if (row.bad) return failed(row.n, "Wrong number of values on this line. Compare it with the header.");
  const [email = "", product = "", quantity = "", date = "", city = ""] = row.v;
  const problems: string[] = [];
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) problems.push("customer_email is not an email address");
  if (product.length < 1 || product.length > 100) problems.push("product_name is empty or too long");
  const q = /^\d{1,6}$/.test(quantity) ? Number(quantity) : 0;
  if (q < 1 || q > LINE_MAX_QUANTITY) problems.push(`quantity must be a whole number from 1 to ${LINE_MAX_QUANTITY}`);
  if (date !== "") {
    // 2025-02-30 must be refused here: the database would reject the whole batch.
    const parsed = new Date(`${date}T00:00:00Z`);
    const real = /^(19|20)\d{2}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
    if (!real) problems.push("order_date must be a real date like 2025-03-31");
  }
  if (city.length > 100) problems.push("ship_city is too long");
  if (/\u0000/.test(email + product + city)) problems.push("the line holds a character that cannot be stored");
  if (problems.length > 0) return failed(row.n, `${problems.join("; ")}.`);
  return { n: row.n, email: email.toLowerCase(), product, quantity: q, date: date || null, city: city || null };
}

// One message, one transaction. `deadLetter` means its tries ran out: nothing
// more is imported, and the rows without a result are marked failed.
export async function handleImportMessage(
  body: unknown,
  deadLetter = false,
  lookup: (orgId: string) => Promise<Placement> = lookupPlacement,
): Promise<void> {
  const parsed = importMessage.safeParse(body);
  if (!parsed.success) {
    console.error("import message dropped: it does not have the expected shape");
    return;
  }
  const { envelope, importId, rows } = parsed.data;
  const { orgId, userId } = envelope;
  const tenant = { orgId, ...(await lookup(orgId)) };

  await forTenant(
    tenant,
    async (db) => {
      const found = (await db.query(IMPORTS.lock, [orgId, importId])).rows[0] as
        | { created_by: string; refused_reason: string | null }
        | undefined;
      // Row-level security shows only this company's imports, so an import of
      // another company is simply not there.
      if (!found || found.created_by !== userId) {
        console.error(`org:${orgId} import message dropped: no such import for this user`);
        return;
      }

      const recorded = new Set(
        ((await db.query(IMPORTS.recorded, [orgId, importId, rows.map((r) => r.n)])).rows as Array<{ row_number: number }>).map(
          (r) => r.row_number,
        ),
      );
      const todo = rows.filter((r) => !recorded.has(r.n)).slice(0, BATCH_ROWS);
      if (todo.length === 0) return;

      const record = async (results: Result[]) => {
        await db.query(IMPORTS.record, [
          orgId,
          importId,
          results.map((r) => r.n),
          results.map((r) => r.outcome),
          results.map((r) => r.reason),
        ]);
      };

      if (deadLetter) return record(todo.map((r) => failed(r.n, GAVE_UP)));
      if (found.refused_reason) return record(todo.map((r) => failed(r.n, found.refused_reason as string)));

      // Authority at run time: the role is read from the membership table now,
      // right before writing, not remembered from when the import started.
      const role = await currentRole(orgId, userId);
      if (role === null || !isAdminRole(role)) {
        await db.query(IMPORTS.refuse, [orgId, importId, REFUSED]);
        return record(todo.map((r) => failed(r.n, REFUSED)));
      }

      const checked = todo.map(checkRow);
      const good = checked.filter((r): r is Good => !("outcome" in r));
      const results: Result[] = checked.filter((r): r is Result => "outcome" in r);

      const customers = new Map(
        (
          (await db.query(IMPORTS.customers, [orgId, good.map((r) => r.email)])).rows as Array<{
            id: number;
            email: string;
            city: string | null;
          }>
        ).map((c) => [c.email, c]),
      );
      const products = new Map(
        (
          (await db.query(CREATE_ORDER.products, [orgId, good.map((r) => r.product)])).rows as Array<{
            id: number;
            name: string;
            list_price: number;
          }>
        ).map((p) => [p.name, p]),
      );

      // The order reference is import id + row number. The database allows each
      // reference once per company, so a repeated delivery adds nothing.
      const orders = new Map<string, { row: Good; customer: { id: number; city: string | null }; product: { id: number; list_price: number } }>();
      for (const row of good) {
        const customer = customers.get(row.email);
        const product = products.get(row.product);
        if (!customer) results.push(failed(row.n, "No customer with this email in your company."));
        else if (!product) results.push(failed(row.n, "Unknown product name. Use the exact name from your product list."));
        else orders.set(`IMP-${importId}-${row.n}`, { row, customer, product });
      }

      const refs = [...orders.keys()];
      const list = [...orders.values()];
      const inserted = (
        await db.query(IMPORTS.orders, [
          orgId,
          refs,
          list.map((o) => o.customer.id),
          list.map((o) => o.row.date),
          list.map((o) => o.row.city ?? o.customer.city),
          userId,
        ])
      ).rows as Array<{ id: number; order_ref: string }>;
      const made = inserted.map((o) => ({ id: o.id, ...(orders.get(o.order_ref) as NonNullable<ReturnType<typeof orders.get>>) }));
      await db.query(IMPORTS.items, [
        orgId,
        made.map((o) => o.id),
        made.map((o) => o.product.id),
        made.map((o) => o.row.quantity),
        made.map((o) => o.product.list_price),
      ]);

      results.push(...list.map((o): Result => ({ n: o.row.n, outcome: "done", reason: null })));
      await record(results);
    },
    { write: true },
  );
}

// The Worker's queue() handler, for both queues. Each message is acknowledged
// or retried on its own, so one failure never redoes its neighbours.
export async function handleQueue(batch: MessageBatch<unknown>, handle = handleImportMessage): Promise<void> {
  const deadLetter = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    try {
      await handle(message.body, deadLetter);
      message.ack();
    } catch (error) {
      console.error(`import message will be retried (try ${message.attempts}):`, error instanceof Error ? error.message : String(error));
      message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
    }
  }
}
