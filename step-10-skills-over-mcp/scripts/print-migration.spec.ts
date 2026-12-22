import { getMigrations } from "better-auth/db/migration";
import { it } from "vitest";
import { getAuth } from "../src/auth";

// Prints the SQL for Better Auth's tables (with every plugin we use) between
// two marker lines, so it can be saved as migrations/0001_better_auth.sql.
it("prints the Better Auth migration SQL", async () => {
  const { compileMigrations } = await getMigrations(getAuth().options);
  const sql = await compileMigrations();
  console.log("-----BEGIN SQL-----\n" + sql + "\n-----END SQL-----");
}, 30_000);
