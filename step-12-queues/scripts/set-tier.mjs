// Puts one company on a tier. Run by a person with the owner's connection
// string; the Worker itself can only read this table.
//
//   node scripts/set-tier.mjs --org <company id> --tier shared|enterprise
import pg from "pg";
import { connectionFor } from "./migrate.mjs";

const BINDINGS = { shared: "HYPERDRIVE", enterprise: "HYPERDRIVE_ENTERPRISE" };

async function main() {
  const args = process.argv.slice(2);
  const get = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const org = get("--org");
  const tier = get("--tier");
  if (!org || !/^[A-Za-z0-9_-]{1,64}$/.test(org) || !Object.hasOwn(BINDINGS, tier ?? "")) {
    throw new Error("Usage: node scripts/set-tier.mjs --org <company id> --tier shared|enterprise");
  }

  const client = new pg.Client({ connectionString: connectionFor("OWNER_DATABASE_URL") });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', $1, true)", [org]);
    await client.query(
      `insert into control.tenants (org_id, tier, db_binding) values ($1, $2, $3)
       on conflict (org_id) do update set tier = excluded.tier, db_binding = excluded.db_binding`,
      [org, tier, BINDINGS[tier]],
    );
    await client.query("commit");
    console.log(`Company ${org} is now on the ${tier} tier (${BINDINGS[tier]}).`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("FAILED:", error.message);
  process.exitCode = 1;
});
