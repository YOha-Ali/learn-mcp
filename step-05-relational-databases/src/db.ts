import { env } from "cloudflare:workers";
import type { Client } from "pg";

// Tests point the server at a database the test run owns (a Neon branch made
// for tests). The deployed Worker never calls this: it always uses the
// DATABASE_URL secret.
let urlOverride: string | undefined;
export function useDatabaseUrl(url: string | undefined) {
  urlOverride = url;
}

// One connection per request, always closed. The error listener matters: if
// Neon drops the connection while it is idle, pg emits an "error" event, and
// with no listener that becomes an unhandled error that can crash the request.
export async function withDb<T>(run: (db: Client) => Promise<T>): Promise<T> {
  // Loaded only when a query really runs, so code that never touches the
  // database (sign-in, the admin tool) never loads the driver.
  const { Client: PgClient } = await import("pg");
  const client = new PgClient({
    connectionString: urlOverride ?? env.DATABASE_URL,
    statement_timeout: 10_000,
  });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

// Every tool here only reads. A read-only transaction makes the database
// itself refuse a write, even if a query were ever written wrongly.
export function readOnly<T>(run: (db: Client) => Promise<T>): Promise<T> {
  return withDb(async (db) => {
    await db.query("begin read only");
    try {
      return await run(db);
    } finally {
      await db.query("rollback").catch(() => undefined);
    }
  });
}
