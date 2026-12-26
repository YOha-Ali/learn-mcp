// Sets the password of the stockroom_connector role from CONNECTOR_PASSWORD in
// .dev.vars, then proves it worked by signing in as that role. The password is
// never printed and never written to a file that git tracks. Run it once after
// the migrations, and again if you change the password.
//
//   node scripts/set-connector-password.mjs [--var OWNER_DATABASE_URL]
import pg from "pg";
import { connectionFor, readVar } from "./migrate.mjs";

async function open(url) {
  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  return client;
}

async function main() {
  const args = process.argv.slice(2);
  const varName = args.includes("--var") ? args[args.indexOf("--var") + 1] : "OWNER_DATABASE_URL";
  const url = connectionFor(varName);
  const password = readVar("CONNECTOR_PASSWORD");
  if (!password || password.length < 20) {
    throw new Error("CONNECTOR_PASSWORD must be set in .dev.vars and be at least 20 characters.");
  }

  console.log(`Setting the connector password on host ${new URL(url).host}`);

  // 1. as the owner: set the password
  const owner = await open(url);
  try {
    // ALTER ROLE cannot take a bound parameter, so the value is quoted as a literal.
    await owner.query(`alter role stockroom_connector with password ${owner.escapeLiteral(password)}`);
  } finally {
    await owner.end();
  }
  console.log("Step 1: password set on the owner connection");

  // 2. as the connector: sign in with that password and look at its own flags
  const connectorUrl = new URL(url);
  connectorUrl.username = "stockroom_connector";
  connectorUrl.password = password;
  const connector = await open(connectorUrl.toString());
  try {
    const { rows } = await connector.query(
      "select current_user as who, r.rolbypassrls, r.rolsuper from pg_roles r where r.rolname = current_user",
    );
    const me = rows[0];
    console.log(`Step 2: connected as ${me.who}, bypassrls=${me.rolbypassrls}, superuser=${me.rolsuper}`);
    if (me.who !== "stockroom_connector" || me.rolbypassrls || me.rolsuper) {
      throw new Error("The connector role has more power than it should. Do not use it.");
    }
  } finally {
    await connector.end();
  }
  console.log("Done: the connector can sign in and cannot bypass row-level security.");
}

main().catch((error) => {
  console.error("FAILED:", error.message);
  process.exitCode = 1;
});
