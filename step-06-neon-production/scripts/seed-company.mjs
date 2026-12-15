// Copies the sample sales data into ONE company, so your signed-in account sees it.
//
//   node scripts/seed-company.mjs --org <your company id> [--var OWNER_DATABASE_URL]
//
// Find your company id with:
//   npx wrangler d1 execute learn-mcp-step-06-auth --remote --command "SELECT id, name FROM organization"
import pg from "pg";
import { connectionFor } from "./migrate.mjs";

async function main() {
  const args = process.argv.slice(2);
  const get = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
  const org = get("--org");
  const varName = get("--var", "OWNER_DATABASE_URL");

  if (!org || !/^[A-Za-z0-9_-]{1,64}$/.test(org)) {
    throw new Error("Usage: node scripts/seed-company.mjs --org <company id> [--var OWNER_DATABASE_URL]");
  }

  const url = connectionFor(varName);
  console.log(`Loading sample data for company ${org} into host ${new URL(url).host}`);

  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    // One transaction: the loader names the company for the transaction itself
    // (row-level security is forced), and the count below sees the same company.
    await client.query("begin");
    try {
      await client.query("select public.load_company_from_staging($1)", [org]);
      console.log("Step 1: sample data loaded");
      const { rows } = await client.query("select count(*)::int as orders from orders where org_id = $1", [org]);
      await client.query("commit");
      console.log(`Step 2: company ${org} now has ${rows[0].orders} orders`);
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  } finally {
    await client.end();
  }
  console.log("Done.");
}

main().catch((error) => {
  console.error("FAILED:", error.message);
  process.exitCode = 1;
});
