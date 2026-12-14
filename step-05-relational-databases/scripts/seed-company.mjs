// Copies the sample sales data into ONE company, so your signed-in account sees it.
//
//   node scripts/seed-company.mjs --org <your company id> [--var DATABASE_URL]
//
// Find your company id with:
//   npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "SELECT id, name FROM organization"
import pg from "pg";
import { connectionFor } from "./migrate.mjs";

const args = process.argv.slice(2);
const get = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
const org = get("--org");
const varName = get("--var", "DATABASE_URL");

if (!org || !/^[A-Za-z0-9_-]{1,64}$/.test(org)) {
  console.error("Usage: node scripts/seed-company.mjs --org <company id> [--var DATABASE_URL]");
  process.exit(1);
}

const url = connectionFor(varName);
console.log(`Loading sample data for company ${org} into host ${new URL(url).host}`);
const client = new pg.Client({ connectionString: url });
client.on("error", (error) => console.error("postgres client error:", error.message));
await client.connect();
try {
  await client.query("select public.load_company_from_staging($1)", [org]);
  const { rows } = await client.query("select count(*)::int as orders from orders where org_id = $1", [org]);
  console.log(`Done. Company ${org} now has ${rows[0].orders} orders.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
