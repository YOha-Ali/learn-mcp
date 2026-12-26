import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { MAX_CSV_BYTES, MAX_ROWS, parseCsv } from "./csv";
import { forTenant } from "./db";
import { BATCH_ROWS, type ImportMessage } from "./import-message";
import { limited } from "./limits";
import { IMPORTS } from "./queries";
import { ok, reply, unavailable } from "./replies";
import { tenantEnvelope, type TenantContext } from "./tenant";

// Bulk order import (step 12). The tool only checks the file's shape, records
// the import and puts batches of rows on the queue, then answers. The rows are
// written later by the consumer (src/consumer.ts).

const FAILURES_SHOWN = 20;
const NOT_QUEUED = "The import could not be queued, so nothing was imported. Try again.";

const statusShape = z.object({
  import_id: z.string(),
  state: z.enum(["queued", "processing", "finished", "refused"]),
  finished: z.boolean(),
  total_rows: z.number().int(),
  rows_done: z.number().int(),
  rows_failed: z.number().int(),
  refused_reason: z.string().nullable(),
  failures: z.array(z.object({ row_number: z.number().int(), reason: z.string() })),
  failures_not_shown: z.number().int(),
});

export function registerImportTools(server: McpServer, caller: TenantContext) {
  server.registerTool(
    "bulk_import_orders",
    {
      annotations: { title: "Import orders from CSV", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      outputSchema: z.object({ import_id: z.string(), rows_queued: z.number().int() }),
      description: `Import many past orders at once from CSV text, in the background. Only company admins and owners may use this. The first line is the header: customer_email,product_name,quantity, and optionally order_date,ship_city. Each line after it becomes ONE order with one product, priced at today's list price. Limits: ${MAX_ROWS} rows and ${MAX_CSV_BYTES} bytes. It returns an import_id straight away, before the orders exist: call get_import_status to see the result. Never call this again for the same file to check on it, because that imports every order a second time. Pass the user's CSV as it is.`,
      inputSchema: z.object({
        csv: z.string().min(1).max(MAX_CSV_BYTES).describe("The CSV text, header line first"),
      }),
    },
    limited(caller, async ({ csv }) => {
      if (!caller.isAdmin) return reply("403: only company admins and owners can import orders.", true);
      const parsed = parseCsv(csv);
      if ("error" in parsed) return reply(`${parsed.error} Nothing was imported.`, true);

      const importId = crypto.randomUUID();
      try {
        await forTenant(
          caller,
          (db) => db.query(IMPORTS.create, [caller.orgId, importId, caller.userId, parsed.rows.length]),
          { write: true },
        );
      } catch (error) {
        return unavailable(error);
      }

      const messages: MessageSendRequest<ImportMessage>[] = [];
      for (let i = 0; i < parsed.rows.length; i += BATCH_ROWS) {
        messages.push({ body: { envelope: tenantEnvelope(caller), importId, rows: parsed.rows.slice(i, i + BATCH_ROWS) } });
      }
      try {
        await env.ORDER_IMPORTS.sendBatch(messages);
      } catch (error) {
        console.error("could not queue the import:", error instanceof Error ? error.message : String(error));
        await forTenant(caller, (db) => db.query(IMPORTS.refuse, [caller.orgId, importId, NOT_QUEUED]), { write: true }).catch(
          () => undefined,
        );
        return reply(NOT_QUEUED, true);
      }
      return ok(
        `Queued ${parsed.rows.length} row(s) as import ${importId}. They are being imported in the background: call get_import_status with this import_id.`,
        { import_id: importId, rows_queued: parsed.rows.length },
      );
    }),
  );

  server.registerTool(
    "get_import_status",
    {
      annotations: { title: "Check a bulk import", readOnlyHint: true, openWorldHint: false },
      outputSchema: statusShape,
      description: `Show how a bulk order import that YOU started is going: rows done, rows failed with the reason for each (first ${FAILURES_SHOWN}), and whether it is finished. Leave out import_id to see your newest import. Row numbers count the lines under the CSV header, starting at 1. If it is not finished, wait a little before asking again.`,
      inputSchema: z.object({ import_id: z.uuid().optional().describe("The id bulk_import_orders returned") }),
    },
    async ({ import_id }) => {
      try {
        const data = await forTenant(caller, async (db) => {
          const row = (await db.query(IMPORTS.status, [caller.orgId, caller.userId, import_id ?? null])).rows[0] as
            | { id: string; total_rows: number; refused_reason: string | null; done: number; failed: number }
            | undefined;
          if (!row) return null;
          const failures = (await db.query(IMPORTS.failures, [caller.orgId, row.id, FAILURES_SHOWN])).rows as Array<{
            row_number: number;
            reason: string;
          }>;
          return { row, failures };
        });
        if (!data) return reply("No such import of yours in this company.", true);

        const { row, failures } = data;
        const handled = row.done + row.failed;
        // An import that was never queued has a reason but no rows to wait for.
        const neverQueued = row.refused_reason === NOT_QUEUED;
        const finished = neverQueued || handled >= row.total_rows;
        const state = row.refused_reason ? "refused" : finished ? "finished" : handled === 0 ? "queued" : "processing";
        const lines = [
          `Import ${row.id}: ${state}. ${row.done} of ${row.total_rows} row(s) imported, ${row.failed} failed.`,
          ...(row.refused_reason ? [row.refused_reason] : []),
          ...failures.map((f) => `Row ${f.row_number}: ${f.reason}`),
          ...(row.failed > failures.length ? [`...and ${row.failed - failures.length} more failed row(s).`] : []),
          ...(finished ? [] : ["Not finished yet. Ask again in a few seconds."]),
        ];
        return ok(lines.join("\n"), {
          import_id: row.id,
          state,
          finished,
          total_rows: row.total_rows,
          rows_done: row.done,
          rows_failed: row.failed,
          refused_reason: row.refused_reason,
          failures,
          failures_not_shown: row.failed - failures.length,
        });
      } catch (error) {
        return unavailable(error);
      }
    },
  );
}
