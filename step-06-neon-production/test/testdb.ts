/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { useDatabaseUrl } from "../src/db";

// The migration files, read as text at build time (a Worker has no file system).
const migrations = import.meta.glob("../db/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

// The test branch belongs to the tests: they wipe it. Never point this at a
// branch that holds anything you want to keep.
export function ownerUrl(): string {
  const url = env.TEST_DATABASE_URL;
  if (!url || url.includes("PASTE_YOUR")) {
    throw new Error("TEST_DATABASE_URL is not set in .dev.vars (use your Neon test branch).");
  }
  if (url === env.OWNER_DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL must be a different branch from OWNER_DATABASE_URL: the tests wipe it.");
  }
  return url;
}

// The same database, as the restricted role the deployed Worker uses.
export function connectorUrl(): string {
  const url = new URL(ownerUrl());
  url.username = "stockroom_connector";
  url.password = env.CONNECTOR_PASSWORD;
  return url.toString();
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  return client;
}

// One statement as the owner, in its own transaction. Row-level security is
// forced on the company tables, so name the company with `tenant`.
export async function asOwner<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
  tenant?: string,
): Promise<T[]> {
  const client = await connect(ownerUrl());
  try {
    await client.query("begin");
    if (tenant) await client.query("select set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await client.query(text, params);
    await client.query("commit");
    return result.rows as T[];
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

// Work as the restricted connector role, in a transaction that is always
// rolled back. `tenant` null means no company is named at all.
export async function asConnector<T>(tenant: string | null, run: (client: Client) => Promise<T>): Promise<T> {
  const client = await connect(connectorUrl());
  try {
    await client.query("begin");
    if (tenant) await client.query("select set_config('app.tenant_id', $1, true)", [tenant]);
    return await run(client);
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.end();
  }
}

// Wipes the test branch, applies every migration in order, sets the connector's
// password, and points the server at the database as the connector.
export async function resetAndMigrate(): Promise<void> {
  const client = await connect(ownerUrl());
  try {
    await client.query("drop schema if exists staging cascade");
    await client.query("drop schema public cascade");
    await client.query("create schema public");
    for (const name of Object.keys(migrations).sort()) {
      await client.query(migrations[name]);
    }
    await client.query(`alter role stockroom_connector with password ${client.escapeLiteral(env.CONNECTOR_PASSWORD)}`);
  } finally {
    await client.end();
  }
  useDatabaseUrl(connectorUrl());
}

export async function loadCompany(org: string): Promise<void> {
  await asOwner("select public.load_company_from_staging($1)", [org]);
}
