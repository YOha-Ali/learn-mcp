import { env } from "cloudflare:workers";
import type { Client } from "pg";

// Tests point the server at a database the test run owns (a Neon branch made
// for tests). The deployed Worker never calls this: it always connects through
// Hyperdrive.
let urlOverride: string | undefined;
export function useDatabaseUrl(url: string | undefined) {
  urlOverride = url;
}

function connectionString(): string {
  if (urlOverride) return urlOverride;
  // Hyperdrive sits between the Worker and Neon: it keeps a pool of connections
  // open close to the database, so each request does not pay for a new TCP and
  // TLS handshake. Its connection string is only a local address. The real
  // database password never reaches the Worker.
  const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;
  if (!hyperdrive) throw new Error("The HYPERDRIVE binding is missing from wrangler.jsonc");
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
  companyId: string,
  run: (db: Client) => Promise<T>,
  options: { write?: boolean } = {},
): Promise<T> {
  if (!COMPANY_ID.test(companyId)) throw new Error("Invalid company id");

  // Loaded only when a query really runs, so code that never touches the
  // database (sign-in, the admin tool) never loads the driver.
  const { Client: PgClient } = await import("pg");
  const client = new PgClient({ connectionString: connectionString(), statement_timeout: 10_000 });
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
