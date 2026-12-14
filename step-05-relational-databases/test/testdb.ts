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

export function testUrl(): string {
  const url = env.TEST_DATABASE_URL;
  if (!url || url.includes("PASTE_YOUR")) {
    throw new Error("TEST_DATABASE_URL is not set in .dev.vars (use your Neon test branch).");
  }
  if (url === env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL must be a different branch from DATABASE_URL: the tests wipe it.");
  }
  return url;
}

export async function query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: testUrl() });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    return (await client.query(text, params)).rows as T[];
  } finally {
    await client.end();
  }
}

// Wipes the test branch, applies every migration in order, and points the
// server at it. The test branch belongs to the tests: never use a branch that
// holds anything you want to keep.
export async function resetAndMigrate(): Promise<void> {
  const url = testUrl();
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    await client.query("drop schema if exists staging cascade");
    await client.query("drop schema public cascade");
    await client.query("create schema public");
    for (const name of Object.keys(migrations).sort()) {
      await client.query(migrations[name]);
    }
  } finally {
    await client.end();
  }
  useDatabaseUrl(url);
}
