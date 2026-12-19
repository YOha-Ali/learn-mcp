import { env } from "cloudflare:workers";
import type { Client } from "pg";
import type { TenantContext } from "./tenant";

// Tests point each binding at a database the test run owns. The deployed
// Worker never calls this: it always connects through Hyperdrive.
const urlOverrides = new Map<string, string>();
export function useDatabaseUrl(url: string | undefined, binding = "HYPERDRIVE") {
  if (url) urlOverrides.set(binding, url);
  else urlOverrides.delete(binding);
}

// The tenant router: the one place that turns a company into a database. A
// binding that is missing is an error, never a fall back to the shared one.
function connectionString(binding: string): string {
  const override = urlOverrides.get(binding);
  if (override) return override;
  // Hyperdrive's connection string is only a local address. The real database
  // password never reaches the Worker.
  const hyperdrive = (env as unknown as Record<string, { connectionString?: string } | undefined>)[binding];
  if (!hyperdrive?.connectionString) throw new Error(`The ${binding} binding is missing from cloudflare.config.ts`);
  return hyperdrive.connectionString;
}

const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Runs one unit of work as ONE company, inside ONE transaction.
//
//   * set_config(..., true) sets app.tenant_id for this transaction only. When
//     the transaction ends, the setting ends with it, so a pooled connection
//     never carries one company's id into the next request. The row-level
//     security policies read that setting.
//   * Reads run in a READ ONLY transaction. Only a caller that passes
//     { write: true } can change data.
//   * The company id is checked first, and is bound as a parameter, never
//     pasted into SQL.
//   * One connection per call, always closed. The error listener matters: if
//     Neon drops the connection while it is idle, pg emits an "error" event,
//     and with no listener that is an unhandled error.
export async function forTenant<T>(
  tenant: Pick<TenantContext, "orgId" | "database">,
  run: (db: Client) => Promise<T>,
  options: { write?: boolean } = {},
): Promise<T> {
  const companyId = tenant.orgId;
  if (!COMPANY_ID.test(companyId)) throw new Error("Invalid company id");

  // Loaded only when a query really runs, so code that never touches the
  // database (sign-in, the admin tool) never loads the driver.
  const { Client: PgClient } = await import("pg");
  const client = new PgClient({ connectionString: connectionString(tenant.database), statement_timeout: 10_000 });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    await client.query(options.write ? "begin" : "begin read only");
    await client.query("select set_config('app.tenant_id', $1, true)", [companyId]);
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
